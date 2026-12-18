import { mkdtemp, realpath } from "node:fs/promises";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { BufferReader, deserialize, ProtocolMessageType, VSBuffer } from "@zcode/rpc";
import { webCommandAckSchema } from "@zcode/shared/zcode-protocol-v4";
import { RequestType, ResponseType } from "../../packages/rpc/src/channels.shared.ts";
import { HEADER_SIZE } from "../../packages/rpc/src/protocol.ts";
import {
  activate,
  chooseWorkspace,
  closeRecent,
  openRecent,
  revealByTouch,
  selectModel,
} from "./chat-browser.ts";
import { e2ePaths } from "./runtime.ts";

const command = "/team";
const firstTask = "E2E verify Team first task.";
const continuation = "E2E verify Team continuation.";
const workerTask = "E2E start a Team worker.";

function teamChat(page: Page, isMobile: boolean) {
  const main = page.getByRole("main");
  const timeline = main.getByTestId("v4-timeline");
  const composer = main.getByRole("textbox", { name: "消息内容", exact: true });
  const send = main.getByRole("button", { name: "发送消息", exact: true });
  return {
    main,
    timeline,
    composer,
    send,
    status: main.getByRole("status").filter({ hasText: /^团队模式$/u }),
    suggestion: page.getByRole("option", { name: /^\/team(?:\s|$)/u }),
    stop: main.getByRole("button", { name: "停止当前任务", exact: true }),
    userMessages: timeline.locator("[data-v4-user-input-bubble]"),
    line: (text: string) => timeline.getByText(text, { exact: true }),
    async submit(text: string) {
      await composer.fill(text);
      await activate(send, isMobile);
    },
  };
}

function recentWorkspace(page: Page, workspace: string) {
  return page
    .getByRole("navigation", { name: "最近会话", exact: true })
    .locator("section")
    .filter({ has: page.getByRole("heading", { name: workspace, level: 3, exact: true }) });
}

function readRpc(frame: string | Buffer) {
  if (
    typeof frame === "string" ||
    frame.length <= HEADER_SIZE ||
    frame[0] !== ProtocolMessageType.Regular ||
    frame.readUInt32BE(9) !== frame.length - HEADER_SIZE
  )
    return;
  return new BufferReader(VSBuffer.wrap(frame.subarray(HEADER_SIZE)));
}

/** Lose one genuine exit receipt, without fabricating any command, event or response. */
async function loseExitReceipt(page: Page) {
  const sent: string[] = [];
  const queried: string[] = [];
  let lost: string | undefined;
  await page.routeWebSocket(
    (url) => url.pathname === "/ws/chat",
    (browser) => {
      const server = browser.connectToServer();
      let exitRpc: number | undefined;
      let disconnected = false;
      browser.onMessage((frame) => {
        if (disconnected) return;
        const reader = readRpc(frame);
        const [tag, id, , method] = reader ? deserialize(reader) : [];
        if (reader && tag === RequestType.Promise) {
          if (method === "sendConversationCommandV4") {
            const [{ envelope }] = deserialize(reader);
            if (envelope.type === "sendText" && envelope.payload.text === command) {
              sent.push(envelope.commandId);
              if (!lost) exitRpc = id;
            }
          } else if (method === "queryConversationCommandsV4") {
            const [{ commands }] = deserialize(reader);
            for (const request of commands) queried.push(request.commandId);
          }
        }
        server.send(frame);
      });
      server.onMessage((frame) => {
        if (disconnected) return;
        const reader = exitRpc === undefined ? undefined : readRpc(frame);
        const [tag, id] = reader ? deserialize(reader) : [];
        if (reader && tag === ResponseType.PromiseSuccess && id === exitRpc) {
          const ack = webCommandAckSchema.parse(deserialize(reader));
          if (
            ack.status === "accepted" &&
            ack.result?.type === "localCommand" &&
            ack.result.name === "team"
          ) {
            lost = ack.commandId;
            disconnected = true;
            void browser.close();
            void server.close();
            return;
          }
        }
        browser.send(frame);
      });
    },
  );
  return { sent, queried, lost: () => lost };
}

async function startChat(page: Page, isMobile: boolean) {
  const workspace = await realpath(await mkdtemp(join(e2ePaths("yellow").workspace, "chat-team-")));
  await page.goto("/chat");
  await chooseWorkspace(page, isMobile, workspace);
  return workspace;
}

async function reopen(page: Page, isMobile: boolean, workspace: string, title: string) {
  await openRecent(page, isMobile);
  const session = recentWorkspace(page, workspace).getByRole("button", {
    name: title,
    exact: true,
  });
  if (isMobile)
    await revealByTouch(page.getByRole("navigation", { name: "最近会话", exact: true }), session);
  await activate(session, isMobile);
}

test("只补全 /team，显式发送才切换；没有任务的切换不产生回合或最近会话", async ({
  page,
  isMobile,
}) => {
  const workspace = await startChat(page, isMobile);
  const chat = teamChat(page, isMobile);
  const viewport = page.viewportSize()!;
  if (isMobile) {
    await activate(chat.composer, true);
    // Headless Chromium has no system keyboard. Exercise the same touch targets
    // in the smaller space a keyboard leaves, with the real chat backend.
    await page.setViewportSize({ ...viewport, height: 390 });
    await page.keyboard.insertText("/te");
    await activate(chat.suggestion, true);
  } else {
    await chat.composer.pressSequentially("/te");
    await expect(chat.suggestion).toBeVisible();
    await chat.composer.press("Enter");
  }
  await expect(chat.composer).toHaveText(command);
  await expect(chat.main.getByRole("heading", { name: "新会话", exact: true })).toBeVisible();
  await expect(chat.status).toBeHidden();
  await activate(chat.send, isMobile);
  await expect(chat.status).toBeVisible();
  await expect(chat.composer).toBeEmpty();
  await expect(chat.timeline.locator("[data-v4-turn-unit]")).toHaveCount(0);
  await expect(chat.stop).toBeHidden();
  if (isMobile) await page.setViewportSize(viewport);

  await openRecent(page, isMobile);
  await expect(recentWorkspace(page, workspace)).toHaveCount(0);
  await closeRecent(page, isMobile);
  await chat.submit(command);
  await expect(chat.status).toBeHidden();
  await expect(chat.composer).toBeEmpty();
  await expect(chat.timeline.locator("[data-v4-turn-unit]")).toHaveCount(0);

  await activate(chat.main.getByRole("button", { name: "添加", exact: true }), isMobile);
  const [chooser] = await Promise.all([
    page.waitForEvent("filechooser"),
    activate(page.getByRole("button", { name: "上传文件", exact: true }), isMobile),
  ]);
  await chooser.setFiles({
    name: "team-note.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("Keep this attachment."),
  });
  const attachment = chat.main.getByRole("button", {
    name: "移除附件：team-note.txt",
    exact: true,
  });
  await expect(attachment).toBeVisible();
  await chat.submit(`${command} ${firstTask}`);
  await expect(chat.main.getByRole("alert")).toContainText("附件");
  await expect(chat.composer).toHaveText(`${command} ${firstTask}`);
  await expect(attachment).toBeVisible();
  await expect(chat.status).toBeHidden();
  await expect(chat.userMessages).toHaveCount(0);
});

test("首发任务只交付一次，重开和丢失退出回执后仍同步实际团队状态", async ({
  page,
  context,
  isMobile,
}) => {
  test.setTimeout(45_000);
  const exit = await loseExitReceipt(page);
  const workspace = await startChat(page, isMobile);
  await selectModel(page, isMobile, "zcode-agent");
  const chat = teamChat(page, isMobile);
  await chat.submit(`${command} ${firstTask}`);
  await expect(chat.status).toBeVisible();
  await expect(chat.line("VidaiMock Team first task delivered.")).toBeVisible();
  await expect(chat.stop).toBeHidden();
  await expect(chat.userMessages).toHaveText([firstTask]);

  const peer = await context.newPage();
  await peer.goto("/chat");
  await reopen(peer, isMobile, workspace, firstTask);
  const peerChat = teamChat(peer, isMobile);
  await expect(peerChat.status).toBeVisible();
  await expect(peerChat.line("VidaiMock Team first task delivered.")).toBeVisible();

  const forbidden = `${command} ${continuation}`;
  await chat.submit(forbidden);
  await expect(chat.main.getByRole("alert")).toHaveText("团队模式已开启，请直接发送任务正文。");
  await expect(chat.composer).toHaveText(forbidden);
  await expect(chat.status).toBeVisible();
  await expect(chat.userMessages).toHaveText([firstTask]);

  // The model only gives this reply if it still sees Team tools and the exact
  // first-task body once in the same model context.
  await chat.submit(continuation);
  const continued = "VidaiMock Team continued with one initial task.";
  await expect(chat.line(continued)).toBeVisible();
  await expect(chat.stop).toBeHidden();
  await expect(peerChat.line(continued)).toBeVisible();

  await page.reload();
  await reopen(page, isMobile, workspace, firstTask);
  await expect(chat.status).toBeVisible();
  await expect(chat.userMessages).toHaveText([firstTask, continuation]);
  await chat.submit(command);
  await expect.poll(exit.lost).toBeDefined();
  const originalExit = exit.lost()!;
  await expect.poll(() => exit.queried).toContain(originalExit);
  await expect(chat.composer).toBeEmpty();
  await expect(chat.status).toBeHidden();
  await expect(peerChat.status).toBeHidden();
  await expect(peerChat.userMessages).toHaveText([firstTask, continuation]);
  expect(exit.sent).toEqual([originalExit]);
});

test("真实子代理运行时退出默认取消，再次明确确认才停止团队工作", async ({ page, isMobile }) => {
  test.setTimeout(45_000);
  await startChat(page, isMobile);
  const chat = teamChat(page, isMobile);
  await chat.submit(`${command} ${workerTask}`);
  await expect(chat.line("VidaiMock Team worker dispatched.")).toBeVisible({ timeout: 15_000 });
  await expect(chat.stop).toBeHidden();
  const agents = chat.main.getByRole("group", { name: "代理对话", exact: true });
  const parent = agents.getByRole("button", { name: "主代理", exact: true });
  await expect(parent).toHaveAccessibleDescription("1 个子代理在后台运行");
  const agentMenu = page.getByRole("dialog", { name: "代理对话", exact: true });
  const workerOption = { name: /(?:^| · )执行中(?: · |$)/u };
  const worker = agents
    .getByRole("button", workerOption)
    .or(agentMenu.getByRole("button", workerOption));
  if (!(await worker.isVisible()))
    await activate(agents.locator('button[aria-haspopup="dialog"]'), isMobile);
  await activate(worker, isMobile);
  await expect(
    chat.timeline.getByText("Hold the Team worker open for exit confirmation."),
  ).toBeVisible();
  const childComposer = chat.main.getByRole("textbox", { name: /^发给：/u });
  if ((await childComposer.isVisible()) && (await childComposer.isEditable()))
    await childComposer.pressSequentially("/te");
  await expect(chat.suggestion).toBeHidden();
  await activate(parent, isMobile);

  const dialog = page.getByRole("alertdialog", { name: "退出团队模式？", exact: true });
  const cancel = dialog.getByRole("button", { name: "取消", exact: true });
  const confirm = dialog.getByRole("button", { name: "停止工作并退出", exact: true });
  await chat.submit(command);
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("退出会停止运行中的子代理，并取消排队中的工作。");
  await expect(cancel).toBeFocused();
  await activate(cancel, isMobile);
  await expect(dialog).toBeHidden();
  await expect(chat.status).toBeVisible();
  await expect(parent).toHaveAccessibleDescription("1 个子代理在后台运行");

  await chat.submit(command);
  await expect(dialog).toBeVisible();
  await activate(confirm, isMobile);
  await expect(dialog).toBeHidden();
  await expect(chat.status).toBeHidden();
  await expect(parent).not.toHaveAccessibleDescription("1 个子代理在后台运行");
  await expect(chat.userMessages).toHaveText([workerTask]);
  await expect(chat.line("VidaiMock Team worker completed.")).toHaveCount(0);
});
