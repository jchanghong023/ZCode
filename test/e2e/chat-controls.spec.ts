import { expect, test, type Page, type WebSocketRoute } from "@playwright/test";
import { mkdir, mkdtemp, realpath, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import {
  connectWebChatAgent,
  type WebChatAgent,
  type ModelLevelsView,
} from "@zcode/client/agent";
import { IModelSelectionService } from "@zcode/services/model-selection";
import { BufferReader, deserialize, ProtocolMessageType, VSBuffer } from "@zcode/rpc";
import { RequestType, ResponseType } from "../../packages/rpc/src/channels.shared.ts";
import { HEADER_SIZE } from "../../packages/rpc/src/protocol.ts";
import {
  activate,
  chatModelRoles,
  chooseWorkspace,
  closeRecent,
  closeSessionModelRow,
  modelRow,
  newChatContext,
  openModelRow,
  openRecent,
  openSessionModelRow,
  pickModel,
  revealByTouch,
  selectModel,
  sessionModels,
} from "./chat-browser.ts";
import { deferSend } from "./aireq-navigation-transport.ts";
import { e2ePaths } from "./runtime.ts";

const defaultModel = "zcode-chat";
const defaultReply = "VidaiMock E2E response.";
const slowPrompt = "Chat E2E controls slow turn";
const finiteStreamPrompt = "Chat E2E controls finite stream";
const partialReplyPrefix = /^Chat controls(?:\s|$)/;
const terminalReply = "Chat controls terminal reply.";

function controls(page: Page, isMobile: boolean) {
  const main = page.getByRole("main");
  const timeline = main.getByTestId("v4-timeline");
  const turns = timeline.locator("[data-v4-turn-unit]");
  return {
    page,
    isMobile,
    main,
    timeline,
    turns,
    composer: main.getByRole("textbox", { name: "消息内容", exact: true }),
    send: main.getByRole("button", { name: "发送消息", exact: true }),
    stop: main.getByRole("button", { name: "停止当前任务", exact: true }),
    model: main.getByRole("button", { name: "模型", exact: true }),
    drawer: page.getByRole("complementary", { name: "会话列表", exact: true }),
    recent: page.getByRole("navigation", { name: "最近会话", exact: true }),
    turn: (prompt: string) => turns.filter({ has: page.getByText(prompt, { exact: true }) }),
    pending: timeline.locator("[data-v4-pending-guide-list]"),
  };
}

type Chat = ReturnType<typeof controls>;

async function clearDraft(chat: Chat) {
  // fill("") 直接改 DOM 选区再发 Delete，Lexical 可能仍按编辑前的光标删除单字。
  await chat.composer.press("ControlOrMeta+a");
  await chat.composer.press("Backspace");
  await expect(chat.composer).toBeEmpty();
}

async function chooseModel(chat: Chat, id: string) {
  await selectModel(chat.page, chat.isMobile, id);
  await expect(chat.model).toContainText(id);
  await expect(chat.model).toBeEnabled();
}

async function startChat(page: Page, isMobile: boolean) {
  await page.goto("/chat");
  const chat = controls(page, isMobile);
  await expect(chat.main.getByRole("heading", { name: "新会话", exact: true })).toBeVisible();
  await chooseModel(chat, defaultModel);
  return chat;
}

async function send(chat: Chat, text: string, desktopEnter = false) {
  await chat.composer.fill(text);
  await expect(chat.send).toBeEnabled();
  if (desktopEnter && !chat.isMobile) await chat.composer.press("Enter");
  else await activate(chat.send, chat.isMobile);
}

async function waitForReply(chat: Chat, prompt: string, reply = defaultReply) {
  await expect(chat.turn(prompt).getByText(reply, { exact: true })).toBeVisible({
    timeout: 30_000,
  });
  await expect(chat.stop).toBeHidden();
  await expect(chat.model).toBeEnabled();
}

test("不支持的二进制附件不会生成消息，移除后可原样重发正文", async ({ page, isMobile }) => {
  const chat = await startChat(page, isMobile);
  await expect(chat.main.getByRole("button", { name: "语音输入", exact: true })).toHaveCount(0);
  const setup = "Chat binary attachment setup";
  await send(chat, setup);
  await waitForReply(chat, setup);

  await activate(chat.main.getByRole("button", { name: "添加", exact: true }), isMobile, 48);
  const [chooser] = await Promise.all([
    page.waitForEvent("filechooser"),
    activate(page.getByRole("button", { name: "上传文件", exact: true }), isMobile),
  ]);
  await chooser.setFiles({
    name: "sample.bin",
    mimeType: "application/octet-stream",
    buffer: Buffer.from([0xff, 0xfe, 0x00, 0x80]),
  });
  const prompt = "Chat keep this draft";
  await send(chat, prompt);
  await expect(chat.main.getByRole("alert")).toContainText(/附件|二进制|UTF-8/);
  await expect(chat.composer).toHaveText(prompt);
  await expect(chat.turn(prompt)).toHaveCount(0);
  await activate(chat.main.getByRole("button", { name: "移除附件：sample.bin" }), isMobile);
  await activate(chat.send, isMobile);
  await waitForReply(chat, prompt);
  await expect(chat.turn(prompt)).toHaveCount(1);
});

test("多附件上传失败释放本次副本，重发丢回执时保留已接纳附件", async ({ page, isMobile }) => {
  test.setTimeout(60_000);
  type Upload = Parameters<WebChatAgent["attachmentCommitV4"]>[0];
  type Send = Parameters<WebChatAgent["sendConversationCommandV4"]>[0];
  const prompt = "Chat retries an attachment draft";
  const uploads: Upload[] = [];
  const committed = new Map<string, string>();
  const reconnect = Promise.withResolvers<void>();
  let browserUrl: string | undefined;
  let interrupted = false;
  await page.routeWebSocket(
    (url) => url.pathname === "/ws/chat",
    async (browser) => {
      browserUrl ??= browser.url();
      if (interrupted) await reconnect.promise;
      const server = browser.connectToServer();
      const commitRequests = new Map<number, string>();
      let outgoingRpc: number | undefined;
      browser.onMessage((message) => {
        const rpc = rpcFrame(message);
        if (rpc?.header[0] === RequestType.Promise) {
          if (rpc.header[3] === "attachmentCommitV4") {
            const [upload] = deserialize(rpc.reader) as [Upload];
            uploads.push(upload);
            commitRequests.set(rpc.header[1], upload.uploadId);
          } else if (rpc.header[3] === "sendConversationCommandV4") {
            const [request] = deserialize(rpc.reader) as [Send];
            const payload = request.envelope.payload as { text?: string } | undefined;
            if (request.envelope.type === "sendText" && payload?.text === prompt)
              outgoingRpc = rpc.header[1];
          }
        }
        server.send(message);
      });
      server.onMessage((message) => {
        const rpc = rpcFrame(message);
        if (rpc?.header[0] === ResponseType.PromiseSuccess) {
          const id = rpc.header[1];
          const uploadId = commitRequests.get(id);
          if (uploadId) {
            const { ref } = deserialize(rpc.reader) as { ref: string };
            committed.set(uploadId, ref);
            commitRequests.delete(id);
          } else if (!interrupted && id === outgoingRpc) {
            const ack = deserialize(rpc.reader) as { status: string };
            if (ack.status === "accepted") {
              // 服务已真实接纳，只丢浏览器回执；原上传不能以此判定为失败。
              interrupted = true;
              void browser.close();
              void server.close();
              return;
            }
          }
        }
        browser.send(message);
      });
    },
  );

  const lifetime = new AbortController();
  try {
    const chat = await startChat(page, isMobile);
    const directory = await realpath(
      await mkdtemp(join(e2ePaths("yellow").workspace, "attach-retry-")),
    );
    await chooseWorkspace(page, isMobile, directory);
    await send(chat, "Chat attachment batch setup");
    await waitForReply(chat, "Chat attachment batch setup");

    await activate(chat.main.getByRole("button", { name: "添加", exact: true }), isMobile, 48);
    const [chooser] = await Promise.all([
      page.waitForEvent("filechooser"),
      activate(page.getByRole("button", { name: "上传文件", exact: true }), isMobile),
    ]);
    await chooser.setFiles([
      { name: "context.txt", mimeType: "text/plain", buffer: Buffer.from("Retryable context") },
      // MIME 含参数不符合真实上传入口的类型约束，第二个文件在 begin 被服务拒绝。
      {
        name: "invalid.txt",
        mimeType: "text/plain;charset=utf-8",
        buffer: Buffer.from("Rejected MIME"),
      },
    ]);
    await send(chat, prompt);
    await expect(chat.main.getByRole("alert")).toBeVisible();
    await expect(chat.composer).toHaveText(prompt);
    await expect(chat.turn(prompt)).toHaveCount(0);
    const original = chat.main.getByRole("button", { name: "移除附件：context.txt" });
    const invalid = chat.main.getByRole("button", { name: "移除附件：invalid.txt" });
    await expect(original).toBeVisible();
    await expect(invalid).toBeVisible();
    expect(uploads).toHaveLength(1);

    const { agent } = await connectWebChatAgent(browserUrl!, { signal: lifetime.signal });
    const clientId = new URL(browserUrl!).searchParams.get("clientId")!;
    const hello = await agent.helloConversationV4();
    await agent.initializeConversationV4({
      kind: "clientHello",
      protocolVersion: hello.protocolVersion,
      clientId,
    });
    const first = uploads[0]!;
    await expect(async () => {
      await expect(agent.attachmentCommitV4(first)).rejects.toThrow();
    }).toPass({ timeout: 5_000 });
    const { uploadId, sessionId, ...workspace } = first;
    const unused = committed.get(uploadId);
    expect(unused).toEqual(expect.any(String));
    // 已释放的附件引用必须收到业务拒绝回执，而不是中断 RPC。
    await expect(
      agent.sendConversationCommandV4({
        ...workspace,
        envelope: {
          commandId: crypto.randomUUID(),
          clientId,
          issuedAt: Date.now(),
          sessionId,
          type: "sendText",
          payload: {
            text: "Unused attachment reference must not send",
            attachments: [
              {
                ref: unused,
                fileName: "context.txt",
                mime: "text/plain",
                bytes: Buffer.byteLength("Retryable context"),
              },
            ],
          },
        },
      }),
    ).resolves.toMatchObject({ status: "rejected", reasonCode: "fault.command.invalidAttachment" });

    await activate(invalid, isMobile);
    await activate(chat.send, isMobile);
    await expect.poll(() => interrupted).toBe(true);
    expect(uploads).toHaveLength(2);
    const adopted = await agent.attachmentCommitV4(uploads[1]!);
    reconnect.resolve();
    await waitForReply(chat, prompt);
    await expect(chat.composer).toBeEmpty();
    await expect(original).toBeHidden();
    await expect(chat.turn(prompt)).toHaveCount(1);
    const { uploadId: _uploadId, ...target } = uploads[1]!;
    const history = await agent.conversationRowsRangeV4({ ...target, limit: 15 });
    expect(history.rows).toContainEqual(
      expect.objectContaining({
        kind: "userInput",
        text: prompt,
        attachments: [expect.objectContaining({ ref: adopted.ref, fileName: "context.txt" })],
      }),
    );
  } finally {
    reconnect.resolve();
    lifetime.abort();
  }
});

test("OMP 下一条消息建议只填入草稿，手机点按只聚焦且空格才接受", async ({ page, isMobile }) => {
  const chat = await startChat(page, isMobile);
  const prompt = `Help me plan the ${isMobile ? "mobile" : "desktop"} release checklist.`;
  const suggested = "Draft the staging checklist.";
  const edited = "Draft the staging checklist with rollback steps.";
  const group = page.getByRole("group", { name: "下一条消息建议" });
  const suggestion = group.getByText(suggested, { exact: true });
  const tapEmptyComposer = async () => {
    await chat.composer.blur();
    const box = await suggestion.boundingBox();
    if (!box) throw new Error("建议文字不可见，无法点按其显示位置");
    await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
    await expect(chat.composer).toBeFocused();
    await expect(chat.composer).toHaveText("");
    await expect(suggestion).toBeVisible();
  };

  await expect(group).toBeHidden();
  await send(chat, prompt);
  await waitForReply(chat, prompt);
  await expect(suggestion).toBeVisible({ timeout: 20_000 });
  await expect(chat.composer).toHaveText("");
  await expect(chat.send).toBeDisabled();

  // Bugfix 验收：建议只属于空草稿；仅附件、正文为空时不得显示，移除附件后恢复。
  await activate(chat.main.getByRole("button", { name: "添加", exact: true }), isMobile, 48);
  const [chooser] = await Promise.all([
    page.waitForEvent("filechooser"),
    activate(page.getByRole("button", { name: "上传文件", exact: true }), isMobile),
  ]);
  await chooser.setFiles({
    name: "prediction-context.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("prediction attachment"),
  });
  await expect(group).toBeHidden();
  await activate(
    chat.main.getByRole("button", { name: "移除附件：prediction-context.txt" }),
    isMobile,
  );
  await expect(suggestion).toBeVisible();

  if (isMobile) {
    await tapEmptyComposer();
    await page.keyboard.insertText("My own draft");
  } else {
    await chat.composer.fill("My own draft");
  }
  await chat.composer.press("Home");
  await chat.composer.press("ArrowRight");
  await page.keyboard.insertText(isMobile ? " " : "!");
  await expect(group).toBeHidden();
  await expect(chat.composer).toHaveText(isMobile ? "M y own draft" : "M!y own draft");
  await clearDraft(chat);
  await expect(suggestion).toBeVisible();

  await openRecent(page, isMobile);
  const current = chat.recent.getByRole("button", { name: prompt, exact: true });
  await expect(current).toHaveAttribute("aria-current", "true");
  await activate(page.getByRole("button", { name: "新建会话", exact: true }), isMobile);
  await expect(group).toBeHidden();
  await expect(chat.composer).toHaveText("");
  await reopenConversation(chat, prompt);
  await expect(suggestion).toBeVisible();

  const viewport = page.viewportSize()!;
  const acceptOnMobile = async () => {
    await tapEmptyComposer();
    // 手机只接受空格：桌面快捷键不得填入建议，点按提示文字也只聚焦。
    await chat.composer.press("ArrowRight");
    await expect(chat.composer).toHaveText("");
    await expect(suggestion).toBeVisible();
    await chat.composer.press("Tab");
    await expect(chat.composer).toHaveText("");
    await expect(suggestion).toBeVisible();
    await chat.composer.focus();
    // insertText 走浏览器 beforeinput，不依赖软键盘发出 keydown。
    await page.keyboard.insertText(" ");
  };
  const acceptWith = isMobile
    ? [
        acceptOnMobile,
        async () => {
          await page.setViewportSize({ width: viewport.height, height: viewport.width });
          await acceptOnMobile();
          await page.setViewportSize(viewport);
        },
      ]
    : [
        () => chat.composer.press("ArrowRight"),
        () => chat.composer.press("Tab"),
        () => suggestion.click(),
      ];
  for (const accept of acceptWith) {
    await clearDraft(chat);
    await expect(suggestion).toBeVisible();
    if (!isMobile) await chat.composer.focus();
    await accept();
    await expect(chat.composer).toBeFocused();
    await expect(chat.composer).toHaveText(suggested);
    await expect(group).toBeHidden();
    await expect(chat.turn(suggested)).toHaveCount(0);
    await expect(chat.turns).toHaveCount(1);
  }

  await send(chat, edited);
  await waitForReply(chat, edited);
  await expect(group).toBeHidden();
  await expect(chat.timeline.getByText("NO_PREDICTION")).toHaveCount(0);
  await expect(chat.turns).toHaveCount(2);
});

async function expectRecentSelected(chat: Chat, title: string) {
  await openRecent(chat.page, chat.isMobile);
  const item = chat.recent.getByRole("button", { name: title, exact: true });
  await expect(item).toHaveAttribute("aria-current", "true");
  await closeRecent(chat.page, chat.isMobile);
}

async function reopenConversation(chat: Chat, title: string) {
  await openRecent(chat.page, chat.isMobile);
  const item = chat.recent.getByRole("button", { name: title, exact: true });
  await activate(item, chat.isMobile);
  if (chat.isMobile) await expect(chat.drawer).toBeHidden();
  await expectRecentSelected(chat, title);
  await expect(chat.model).toBeEnabled();
}

test("长回合翻页加载的回合头在实时结算后停止计时", async ({
  page,
  browser,
  isMobile,
}, testInfo) => {
  test.setTimeout(60_000);
  // 复用 VidaiMock 的两批原生 read 和分段报告，让回合头落在实时尾页之外。
  const workspace = await mkdtemp(join(e2ePaths("yellow").workspace, "chat-turn-pages-"));
  await Promise.all(
    ["a", "b"].flatMap((batch) =>
      Array.from({ length: 32 }, (_, index) =>
        writeFile(
          join(workspace, `scout-volume-${batch}-${index}.txt`),
          "AIREQ_SCOUT_INITIAL_PROOF\n",
        ),
      ),
    ),
  );
  const prompt = "AIReq E2E long Scout assignment";
  // 原生历史重读会从首条消息生成短标题；编号保持在标题长度内。
  const title = `Paged turn ${isMobile ? "touch" : "desktop"}`;
  const replyStart = "Scout 长报告开始";
  const replyEnd = "Scout 长报告结束";
  const chat = await startChat(page, isMobile);
  await chooseWorkspace(page, isMobile, workspace);
  await send(chat, title);
  await waitForReply(chat, title);
  await chooseModel(chat, "zcode-child");

  const observer = await newChatContext(browser, testInfo);
  try {
    const observerPage = await observer.newPage();
    let requestedOlder = false;
    observerPage.on("websocket", (socket) => {
      socket.on("framesent", ({ payload }) => {
        const { header } = rpcFrame(payload) ?? {};
        if (header?.[0] === RequestType.Promise && header[3] === "conversationRowsRangeV4")
          requestedOlder = true;
      });
    });
    await observerPage.goto("/chat");
    const view = controls(observerPage, isMobile);
    await openRecent(observerPage, isMobile);
    const recent = view.recent.getByRole("button", { name: title, exact: true });
    await expect(recent).toBeVisible();
    await send(chat, prompt);
    await expect(chat.timeline.getByText(replyStart, { exact: true })).toBeVisible({
      timeout: 20_000,
    });
    await activate(recent, isMobile);
    if (isMobile) await expect(view.drawer).toBeHidden();
    await expect(view.timeline.getByText(replyStart, { exact: true })).toBeVisible();

    await view.timeline.evaluate((element) => {
      element.scrollTop = 0;
    });
    const turn = view.turn(prompt);
    await expect(turn).toBeVisible();
    expect(requestedOlder).toBe(true);
    await expect(turn.getByTestId("chat-loading")).toBeVisible();
    await expect(view.timeline.getByText(replyEnd, { exact: true })).toBeVisible({
      timeout: 15_000,
    });
    await expect(view.stop).toBeHidden();
    await expect(turn.getByTestId("chat-loading")).toHaveCount(0);
    await expect(turn.getByRole("button", { name: /^工作过程 · / })).toBeVisible();
  } finally {
    await observer.close();
  }
});

async function waitForStream(chat: Chat, prompt: string) {
  // The live renderer may expose only a prefix of the first SSE chunk until more text arrives.
  await expect(chat.turn(prompt).getByText(partialReplyPrefix)).toBeVisible({
    timeout: 30_000,
  });
  await expect(chat.stop).toBeEnabled();
  await expect(chat.model).toBeEnabled();
}

function rpcFrame(frame: string | Buffer) {
  if (
    typeof frame === "string" ||
    frame.length <= HEADER_SIZE ||
    frame[0] !== ProtocolMessageType.Regular ||
    frame.readUInt32BE(9) !== frame.length - HEADER_SIZE
  )
    return;
  const reader = new BufferReader(VSBuffer.wrap(frame.subarray(HEADER_SIZE)));
  return { header: deserialize(reader), reader };
}

test("触控发送或桌面发送与 Enter 依次接纳忙时引导；停止按序回填并可主动续发", async ({
  page,
  isMobile,
}, testInfo) => {
  test.setTimeout(60_000);
  const title = `Chat stop ${testInfo.project.name}`;
  const first = "Chat E2E controls return first";
  const second = "Chat E2E controls return second";
  const originalDraft = "Chat E2E controls original draft";
  const chat = await startChat(page, isMobile);
  await send(chat, title);
  await waitForReply(chat, title);
  await send(chat, slowPrompt);
  await waitForStream(chat, slowPrompt);
  const picker = await openSessionModelRow(page, isMobile, "task");
  await expect(picker.getByRole("button", { name: "vidaimock-e2e/zcode-tools" })).toBeEnabled();
  await closeSessionModelRow(picker, isMobile);
  await expect(chat.stop).toBeEnabled();

  await send(chat, first);
  await expect(chat.pending.getByText(first, { exact: true })).toBeVisible();
  await expect(chat.composer).toBeEmpty();
  await send(chat, second, true);
  await expect(chat.pending.getByText(second, { exact: true })).toBeVisible();
  await expect(chat.composer).toBeEmpty();
  const pendingMessages = chat.pending
    .getByText(first, { exact: true })
    .or(chat.pending.getByText(second, { exact: true }));
  await expect(pendingMessages).toHaveText([first, second]);
  await expect(chat.stop).toBeVisible();
  await expect(chat.send).toBeHidden();
  const stopBox = await chat.stop.boundingBox();
  await chat.composer.fill(originalDraft);
  await expect(chat.send).toBeEnabled();
  await expect(chat.stop).toBeHidden();
  expect(await chat.send.boundingBox()).toEqual(stopBox);
  await chat.composer.fill("   ");
  await expect(chat.stop).toBeVisible();
  await expect(chat.send).toBeHidden();
  await chat.composer.fill("");
  await expect(chat.composer).toBeEmpty();
  await expect(chat.stop).toBeEnabled();

  await activate(chat.stop, isMobile);
  await expect(chat.stop).toBeHidden();
  await expect(chat.model).toBeEnabled();
  await expect(chat.pending).toHaveCount(0);
  await expect(chat.composer.locator("p")).toHaveText([first, second]);
  await expect(chat.turns).toHaveCount(2);
  await expect(chat.timeline.getByText(terminalReply)).toHaveCount(0);
  const sentBubbles = chat.turns.locator("[data-v4-user-input-bubble]");
  await expect(sentBubbles.filter({ hasText: first })).toHaveCount(0);
  await expect(sentBubbles.filter({ hasText: second })).toHaveCount(0);

  const resumedPrompt = [first, second, originalDraft].join("\n\n");
  await chat.composer.fill(resumedPrompt);
  await activate(chat.send, isMobile);
  await waitForReply(chat, resumedPrompt);
  await expect(chat.composer).toBeEmpty();
  await expect(chat.turns).toHaveCount(3);
  await expect(chat.timeline.getByText(terminalReply)).toHaveCount(0);
});

test("引导丢失回执后从另一端停止；重连保留新草稿，且只在主动续发时发送一次", async ({
  page,
  browser,
  isMobile,
}, testInfo) => {
  test.setTimeout(60_000);
  const title = `Chat reconnect after stop ${testInfo.project.name}`;
  const first = "Chat guide before disconnect";
  const second = "Chat guide with lost receipt";
  const edit = "Chat draft edited before reconnect";
  const resumed = [first, second, edit].join("\n\n");
  const restoredLink = Promise.withResolvers<void>();
  const lostReceipt = Promise.withResolvers<string>();
  const sends: string[] = [];
  let disconnected = false;
  let connection: WebSocketRoute | undefined;
  type Send = Parameters<WebChatAgent["sendConversationCommandV4"]>[0];
  await page.routeWebSocket(/\/ws\/chat\?/, async (client) => {
    if (disconnected) await restoredLink.promise;
    connection = client;
    const server = client.connectToServer();
    let guideRpc: number | undefined;
    client.onMessage((message) => {
      const frame = rpcFrame(message);
      if (frame?.header[0] === RequestType.Promise && frame.header[3] === "sendConversationCommandV4") {
        const [request] = deserialize(frame.reader) as [Send];
        if (request.envelope.type === "sendText") {
          const { text } = request.envelope.payload as { text: string };
          sends.push(text);
          if (text === second) guideRpc = frame.header[1];
        }
      }
      server.send(message);
    });
    server.onMessage((message) => {
      const frame = rpcFrame(message);
      if (frame?.header[0] === ResponseType.PromiseSuccess && frame.header[1] === guideRpc) {
        // 只丢真实接纳回执，不替换 SDK、发送命令或任何会话状态。
        const { status } = deserialize(frame.reader) as { status: string };
        lostReceipt.resolve(status);
        return;
      }
      client.send(message);
    });
  });

  const peerContext = await newChatContext(browser, testInfo);
  try {
    const chat = await startChat(page, isMobile);
    await send(chat, title);
    await waitForReply(chat, title);
    const peerPage = await peerContext.newPage();
    const stopRequest = Promise.withResolvers<() => void>();
    await peerPage.routeWebSocket(/\/ws\/chat\?/, (client) => {
      const server = client.connectToServer();
      client.onMessage((message) => {
        const frame = rpcFrame(message);
        if (
          frame?.header[0] === RequestType.Promise &&
          frame.header[3] === "sendConversationCommandV4"
        ) {
          const [request] = deserialize(frame.reader) as [Send];
          if (request.envelope.type === "stop") {
            stopRequest.resolve(() => server.send(message));
            return;
          }
        }
        server.send(message);
      });
    });
    await peerPage.goto("/chat");
    const peer = controls(peerPage, isMobile);
    await reopenConversation(peer, title);

    await send(chat, slowPrompt);
    await waitForStream(chat, slowPrompt);
    await send(chat, first);
    await expect(chat.pending.getByText(first, { exact: true })).toBeVisible();
    await expect(chat.composer).toBeEmpty();
    await send(chat, second);
    expect(await lostReceipt.promise).toBe("accepted");
    await expect(peer.pending.getByText(second, { exact: true })).toBeVisible();
    await chat.composer.fill(edit);
    disconnected = true;
    await connection!.close({ code: 1013 });

    await activate(peer.stop, isMobile);
    const forwardStop = await stopRequest.promise;
    await expect(peer.main.getByRole("status").filter({ hasText: "正在停止当前任务…" })).toBeVisible();
    await peer.composer.fill("另一端自己的草稿");
    await expect(peer.send).toBeDisabled();
    forwardStop();
    await expect(peer.pending).toHaveCount(0);
    await expect(peer.turn(slowPrompt).getByText(terminalReply)).toHaveCount(0);
    await expect(peer.send).toBeEnabled();
    await expect(peer.composer).toHaveText("另一端自己的草稿");
    restoredLink.resolve();

    await expect(chat.pending).toHaveCount(0);
    await expect(chat.composer.locator("p")).toHaveText([first, second, edit]);
    await expect(chat.send).toBeEnabled();
    expect(sends).toEqual([slowPrompt, first, second]);
    expect(await chat.turns.count()).toBe(2);
    await activate(chat.send, isMobile);
    await expect(chat.turns).toHaveCount(3);
    await expect(chat.turns.last().getByText(defaultReply, { exact: true })).toBeVisible();
    await expect(chat.composer).toBeEmpty();
    expect(sends).toEqual([slowPrompt, first, second, resumed]);
  } finally {
    restoredLink.resolve();
    await peerContext.close();
  }
});

test("两个匿名客户端同时发送时，后接纳的普通消息排队，在活跃回合之后另起一轮", async ({
  page,
  browser,
  isMobile,
}, testInfo) => {
  test.setTimeout(75_000);
  const title = `Chat queue ${testInfo.project.name}`;
  const queuedPrompt = "Chat E2E controls queue";
  const queuedReply = "Chat controls queued reply.";
  const chat = await startChat(page, isMobile);
  await send(chat, title);
  await waitForReply(chat, title);

  const peerContext = await newChatContext(browser, testInfo);
  try {
    const peerPage = await peerContext.newPage();
    const deferred = await deferSend(peerPage, queuedPrompt);
    await peerPage.goto("/chat");
    const peer = controls(peerPage, isMobile);
    await reopenConversation(peer, title);
    await waitForReply(peer, title);

    await send(peer, queuedPrompt);
    const release = await deferred.promise;
    await send(chat, finiteStreamPrompt);
    await expect(chat.stop).toBeVisible();
    release();
    // The draft is only cleared by the real admission ACK; delivery has not happened yet.
    await expect(peer.composer).toBeEmpty();
    await expect(peer.stop).toBeVisible();
    await expect(peer.timeline.getByText(queuedPrompt, { exact: true })).toHaveCount(0);
    await waitForStream(chat, finiteStreamPrompt);

    await waitForReply(peer, queuedPrompt, queuedReply);
    await expect(chat.turn(queuedPrompt).getByText(queuedReply, { exact: true })).toBeVisible();
    await expect(chat.turn(finiteStreamPrompt).getByText(terminalReply)).toBeVisible();
    await expect(chat.turn(finiteStreamPrompt).or(chat.turn(queuedPrompt))).toHaveText([
      /Chat E2E controls finite stream.*Chat controls terminal reply\./s,
      /Chat E2E controls queue.*Chat controls queued reply\./s,
    ]);
    await expect(chat.timeline.getByText(queuedPrompt, { exact: true })).toHaveCount(1);
  } finally {
    await peerContext.close();
  }
});

test("触控选项或桌面 Enter 只补全；显式发送斜杠命令后获得真实执行回执", async ({
  page,
  isMobile,
}, testInfo) => {
  test.setTimeout(60_000);
  const title = `Chat slash ${testInfo.project.name}`;
  const renamed = `Slash renamed ${testInfo.project.name}`;
  const temporaryTitle = `Temporary ${renamed}`;
  const unknown = "/e2e-unknown-command";
  const followUp = "Chat slash command follow-up";
  await page.clock.install();
  const chat = await startChat(page, isMobile);
  await send(chat, title);
  await waitForReply(chat, title);
  const heading = chat.main.getByRole("heading", { level: 1 });
  // The generated title can be shorter than the first prompt; completion must not change it.
  const originalTitle = await heading.innerText();

  await chat.composer.pressSequentially("/ren");
  const completion = page.getByRole("option", { name: /^\/rename(?:\s|$)/ });
  await expect(completion).toBeVisible();
  if (isMobile) {
    await activate(completion, isMobile);
  } else {
    await page.keyboard.press("Shift+Tab");
    await expect(chat.composer).not.toBeFocused();
    await expect(chat.composer).toHaveText("/ren");
    await clearDraft(chat);
    await chat.composer.pressSequentially("/ren");
    await expect(completion).toBeVisible();
    await chat.composer.press("Enter");
  }
  await expect(completion).toBeHidden();
  await expect(chat.composer).toHaveText("/rename");
  await expect(heading).toHaveText(originalTitle);
  await expect(chat.turns).toHaveCount(1);

  const renameReceipt = chat.main.getByRole("status").filter({ hasText: "/rename" });
  await send(chat, `/rename ${temporaryTitle}`);
  await expect(renameReceipt).toContainText(`会话已重命名为「${temporaryTitle}」。`);
  await expect(chat.composer).toBeEmpty();
  await send(chat, "/rename");
  const renameError = chat.main.getByRole("alert").filter({ hasText: "用法：/rename <title>。" });
  await expect(renameError).toBeVisible();
  await page.clock.fastForward(5_000);
  await expect(renameReceipt).toBeHidden();
  await expect(renameError).toBeVisible();
  await expect(chat.composer).toHaveText("/rename");
  await expect(heading).toHaveText(temporaryTitle);

  await send(chat, `/rename ${renamed}`);
  await expect(renameReceipt).toContainText(`会话已重命名为「${renamed}」。`);
  await expect(chat.composer).toBeEmpty();
  await send(chat, "/session info");
  const infoReceipt = chat.main.getByRole("status").filter({ hasText: "/session" });
  await expect(infoReceipt).toContainText(`会话：${renamed}`);
  await expect(infoReceipt).toContainText(/会话 ID：\S+/);
  await expect(infoReceipt).toContainText(`模型：${defaultModel}`);
  await expect(chat.composer).toBeEmpty();
  await expect(chat.stop).toBeHidden();
  await expect(chat.turns).toHaveCount(1);

  // 旧的重命名提示到期，不能清除后来返回的查询结果。
  await page.clock.fastForward(5_000);
  await expect(infoReceipt).toContainText(`会话：${renamed}`);
  const closeInfo = chat.main.getByRole("button", { name: "关闭会话查询结果", exact: true });
  await chat.composer.fill("Unsent chat draft");
  if (isMobile) await activate(closeInfo, isMobile);
  else {
    await closeInfo.press("Enter");
    await expect(chat.composer).toBeFocused();
  }
  await expect(infoReceipt).toBeHidden();
  await expect(chat.composer).toHaveText("Unsent chat draft");

  await send(chat, "/session");
  await expect(infoReceipt).toContainText(`会话：${renamed}`);
  await send(chat, unknown);
  await expect(chat.main.getByRole("alert")).toHaveText("当前服务不支持此命令。");
  await expect(infoReceipt).toBeHidden();
  await expect(chat.composer).toHaveText(unknown);
  await expect(chat.send).toBeEnabled();
  await expect(chat.stop).toBeHidden();
  await expect(chat.turns).toHaveCount(1);

  await send(chat, "/session info");
  await expect(infoReceipt).toContainText(`会话：${renamed}`);
  await send(chat, followUp);
  await expect(infoReceipt).toBeHidden();
  await waitForReply(chat, followUp);
  await expectRecentSelected(chat, renamed);

  await page.reload();
  await reopenConversation(chat, renamed);
  await expect(chat.main.getByRole("heading", { name: renamed, exact: true })).toBeVisible();
  await waitForReply(chat, title);
  await waitForReply(chat, followUp);
  await expect(chat.turns).toHaveCount(2);
});

test("全局默认模型按 OMP 角色展示，浏览不写入，型号和思考档位立即保存", async ({
  page,
  isMobile,
}) => {
  let submitted = 0;
  const chatSocket = Promise.withResolvers<string>();
  page.on("websocket", (socket) => {
    if (new URL(socket.url()).pathname !== "/ws/chat") return;
    chatSocket.resolve(socket.url());
    socket.on("framesent", ({ payload }) => {
      const header = rpcFrame(payload)?.header;
      if (
        header?.[0] === RequestType.Promise &&
        header[2] === IModelSelectionService.channelName &&
        header[3] === "setModelLevel"
      ) {
        submitted++;
      }
    });
  });
  await page.goto("/chat");
  const lifetime = new AbortController();
  try {
    const { models } = await connectWebChatAgent(await chatSocket.promise, {
      signal: lifetime.signal,
    });
    const before = await models.getModelLevels();
    const original = before.levels.task!;
    const gear = page.getByRole("button", { name: "设置", exact: true });
    const settings = page.getByRole("dialog", { name: "默认模型", exact: true });
    await activate(gear, isMobile);
    await expect(settings.getByText(/写入所连电脑的 OMP 配置.*运行账号共享/)).toBeVisible();
    await expect(settings.getByRole("button", { name: "服务器设置", exact: true })).toHaveCount(0);
    const core = settings.getByRole("button", { name: /^(default|smol|slow|task)$/ });
    await expect(core).toHaveCount(4);
    for (const [index, role] of chatModelRoles.entries()) {
      const value = before.levels[role]!;
      await expect(core.nth(index)).toHaveAccessibleName(role);
      await expect(core.nth(index)).toContainText(value.modelId);
      await expect(core.nth(index)).toContainText(value.providerId);
      await expect(core.nth(index)).toContainText(/无思考|关闭|自动|默认|最低|低|中|高/);
    }
    const otherRoles = before.roles.filter((role) => !chatModelRoles.some((core) => core === role));
    for (const role of otherRoles) await expect(modelRow(settings, role)).toHaveCount(1);
    await expect(modelRow(settings, "image")).toBeAttached();
    await expect(modelRow(settings, "summarize")).toContainText("zcode-child");
    await expect(modelRow(settings, "summarize")).toContainText("高");

    const picker = await openModelRow(settings, isMobile, "task");
    const search = picker.getByRole("searchbox", { name: "搜索模型或供应商" });
    const provider = picker.getByRole("button", { name: "供应商 vidaimock-e2e", exact: true });
    await activate(provider, isMobile);
    await search.fill("zcode-tools");
    await expect(
      picker.getByRole("button", { name: "vidaimock-e2e-alternate/zcode-tools", exact: true }),
    ).toHaveCount(0);
    expect(submitted).toBe(0);
    expect((await models.getModelLevels()).revision).toBe(before.revision);

    try {
      await pickModel(picker, isMobile, "zcode-tools");
      const high = picker.getByRole("group", { name: "思考强度" }).getByRole("button", {
        name: "高",
        exact: true,
      });
      await activate(high, isMobile);
      await expect(high).toHaveAttribute("aria-pressed", "true");
      await expect(picker.getByRole("button", { name: /恢复默认模型|^保存$/ })).toHaveCount(0);
      expect(submitted).toBe(2);
      const savedLevels = (await models.getModelLevels()).levels;
      expect(savedLevels.task).toEqual({
        providerId: "vidaimock-e2e",
        modelId: "zcode-tools",
        thought: "high",
      });
      for (const role of ["default", "smol", "slow", "summarize"]) {
        expect(savedLevels[role]).toEqual(before.levels[role]);
      }
      await activate(picker.getByRole("button", { name: "返回", exact: true }), isMobile);
      const closeSettings = settings.getByRole("button", { name: "关闭", exact: true });
      await activate(closeSettings, isMobile);
      await expect(settings).toBeHidden();
      await activate(gear, isMobile);
      await expect(modelRow(settings, "task")).toContainText("zcode-tools");
      await expect(modelRow(settings, "task")).toContainText("高");

      const image = modelRow(settings, "image");
      if (isMobile) await revealByTouch(settings.locator(".level-body"), image);
      const imagePicker = await openModelRow(settings, isMobile, "image");
      await expect(imagePicker.getByRole("button", { name: "vidaimock-e2e/zcode-image", exact: true })).toBeVisible();
      await expect(imagePicker.getByRole("button", { name: "vidaimock-e2e/zcode-chat", exact: true })).toHaveCount(0);
      await activate(imagePicker.getByRole("button", { name: "返回", exact: true }), isMobile);
      const speech = modelRow(settings, "speech");
      if (isMobile) await revealByTouch(settings.locator(".level-body"), speech);
      const speechPicker = await openModelRow(settings, isMobile, "speech");
      await expect(speechPicker.getByText(/暂无可用模型/)).toBeVisible();
      await expect(speechPicker.getByRole("button", { name: /^vidaimock-e2e\// })).toHaveCount(0);
      await activate(speechPicker.getByRole("button", { name: "返回", exact: true }), isMobile);
      await activate(closeSettings, isMobile);

      await activate(controls(page, isMobile).model, isMobile);
      const panel = sessionModels(page);
      const inherited = modelRow(panel, "task");
      await expect(inherited).toContainText("zcode-tools");
      await expect(inherited.getByRole("img", { name: "本次会话已修改" })).toHaveCount(0);
      await expect(modelRow(panel, "summarize")).toHaveCount(0);
    } finally {
      const latest = await models.getModelLevels();
      if (latest.revision !== before.revision) {
        await models.setModelLevel({ revision: latest.revision, role: "task", selection: original });
      }
    }
  } finally {
    lifetime.abort();
  }
});

test("会话模型四行显示项目实际值与不可用提示，不将主模型误作角色模型", async ({
  page,
  isMobile,
}) => {
  const workspace = await realpath(
    await mkdtemp(join(e2ePaths("yellow").workspace, "role-resolution-")),
  );
  const omp = join(workspace, ".omp");
  await mkdir(omp);
  await writeFile(
    join(omp, "config.yml"),
    JSON.stringify({
      modelRoles: {
        task: "vidaimock-e2e/zcode-tools:high",
        slow: "vidaimock-e2e/nonexistent-model",
      },
    }),
  );
  await page.goto("/chat");
  await chooseWorkspace(page, isMobile, workspace);
  const chat = controls(page, isMobile);
  await expect(chat.model).toHaveCount(1);
  await expect(chat.main.getByRole("button", { name: "配置角色模型", exact: true })).toHaveCount(0);
  await activate(chat.model, isMobile, 48);
  const panel = sessionModels(page);
  const rows = panel.getByRole("button", { name: /^(default|smol|slow|task)$/ });
  await expect(rows).toHaveCount(4);
  for (const [index, role] of chatModelRoles.entries()) {
    await expect(rows.nth(index)).toHaveAccessibleName(role);
  }
  await expect(modelRow(panel, "default")).toContainText(defaultModel);
  await expect(modelRow(panel, "smol")).toContainText("zcode-child");
  await expect(modelRow(panel, "task")).toContainText("vidaimock-e2e");
  await expect(modelRow(panel, "task")).toContainText("zcode-tools");
  await expect(modelRow(panel, "task")).toContainText("高");
  await expect(modelRow(panel, "slow")).toContainText("不可用");
  await expect(modelRow(panel, "slow")).not.toContainText(defaultModel);
  await expect(panel.getByRole("button", { name: "批量选择", exact: true })).toHaveCount(0);
  await expect(panel.getByRole("img", { name: "本次会话已修改" })).toHaveCount(0);
});

test("会话模型草稿首发生效，回复中提交、重开保留并可恢复", async ({
  page,
  isMobile,
}, testInfo) => {
  test.setTimeout(60_000);
  const title = `Live model ${testInfo.project.name}`;
  const probe = "Chat E2E controls selected model";
  const projectDefault = "zcode-agent";
  const workspace = await realpath(
    await mkdtemp(join(e2ePaths("yellow").workspace, "live-model-")),
  );
  const omp = join(workspace, ".omp");
  await mkdir(omp);
  await writeFile(
    join(omp, "config.yml"),
    JSON.stringify({ modelRoles: { default: `vidaimock-e2e/${projectDefault}` } }),
  );
  await page.goto("/chat");
  await chooseWorkspace(page, isMobile, workspace);
  const chat = controls(page, isMobile);
  await expect(chat.model).toContainText(projectDefault);
  await chooseModel(chat, defaultModel);
  await send(chat, probe);
  await waitForReply(chat, probe, "Chat controls selected model: zcode-chat.");
  await send(chat, `/rename ${title}`);
  await expect(chat.main.getByRole("heading", { name: title, exact: true })).toBeVisible();

  await send(chat, slowPrompt);
  await waitForStream(chat, slowPrompt);
  await chooseModel(chat, "zcode-tools");
  await expect(chat.stop).toBeEnabled();
  await expect(chat.turn(slowPrompt)).toHaveCount(1);
  await activate(chat.stop, isMobile);
  await expect(chat.stop).toBeHidden();

  await send(chat, probe);
  await waitForReply(chat, probe, "Chat controls selected model: zcode-tools.");
  await page.reload();
  await reopenConversation(chat, title);
  await activate(chat.model, isMobile);
  const panel = sessionModels(page);
  const primary = modelRow(panel, "default");
  await expect(primary).toContainText("zcode-tools");
  await expect(primary.getByRole("img", { name: "本次会话已修改" })).toBeVisible();
  const row = await openModelRow(panel, isMobile, "default");
  const restore = row.getByRole("button", { name: "恢复默认模型", exact: true });
  await expect(restore).toContainText(projectDefault);
  await activate(restore, isMobile);
  await expect(restore).toBeHidden();
  await activate(row.getByRole("button", { name: "返回", exact: true }), isMobile);
  await expect(primary).toContainText(projectDefault);
  await expect(primary.getByRole("img", { name: "本次会话已修改" })).toHaveCount(0);
  await activate(panel.getByRole("button", { name: "关闭", exact: true }), isMobile);
  await expect(chat.turn(slowPrompt)).toHaveCount(1);
  await expect(chat.turn(probe)).toHaveText([
    /Chat controls selected model: zcode-chat\./,
    /Chat controls selected model: zcode-tools\./,
  ]);
});

test("真实开发模型目录缺省 API 元数据时仍可首发，并可切换模型及重开续聊", async ({
  page,
  isMobile,
}, testInfo) => {
  test.setTimeout(60_000);
  const title = `Chat model ${testInfo.project.name}`;
  const prompt = "Chat E2E controls selected model";
  const nextModel = "zcode-tools";
  const initialReply = `Chat controls selected model: ${defaultModel}.`;
  const nextReply = `Chat controls selected model: ${nextModel}.`;
  // Observe the actual catalog used by this page, without intercepting or changing transport.
  const catalog = Promise.withResolvers<ModelLevelsView>();
  page.on("websocket", (socket) => {
    if (new URL(socket.url()).pathname !== "/ws/chat") return;
    const requests = new Set<number>();
    socket.on("framesent", ({ payload }) => {
      const header = rpcFrame(payload)?.header;
      if (
        header?.[0] === RequestType.Promise &&
        header[2] === IModelSelectionService.channelName &&
        header[3] === "getModelLevels"
      ) {
        requests.add(header[1]);
      }
    });
    socket.on("framereceived", ({ payload }) => {
      const rpc = rpcFrame(payload);
      if (rpc?.header?.[0] === ResponseType.PromiseSuccess && requests.delete(rpc.header[1])) {
        catalog.resolve(deserialize(rpc.reader) as ModelLevelsView);
      }
    });
  });
  const chat = await startChat(page, isMobile);
  const model = (await catalog.promise).models.find(
    ({ providerId, modelId }) => providerId === "vidaimock-e2e" && modelId === defaultModel,
  );
  expect(model?.roles).toContain("default");
  expect(model).not.toHaveProperty("api");
  await send(chat, prompt);
  await waitForReply(chat, prompt, initialReply);
  const picker = await openSessionModelRow(page, isMobile);
  const filters = picker.getByRole("group", { name: "供应商筛选", exact: true });
  const alternate = filters.getByRole("button", {
    name: "供应商 vidaimock-e2e-alternate",
    exact: true,
  });
  if (isMobile) await revealByTouch(filters, alternate, "horizontal");
  await activate(alternate, isMobile);
  await expect(
    picker.getByRole("button", { name: `vidaimock-e2e-alternate/${nextModel}`, exact: true }),
  ).toBeVisible();
  await closeSessionModelRow(picker, isMobile);
  await expect(chat.model).toContainText(defaultModel);
  await expect(chat.timeline.getByText(/模型已切换/)).toHaveCount(0);
  await chooseModel(chat, nextModel);
  const modelChange = chat.timeline
    .locator('[data-marker-type="modelChange"]')
    .filter({ hasText: /模型已切换 .*zcode-tools/ });
  await expect(modelChange).toBeVisible();
  // 纯标记轮不应被空操作栏撑高；扣除轮次原有内边距后，标记应落在轮末。
  const trailingSpace = await modelChange.evaluate((marker) => {
    const turn = marker.closest<HTMLElement>("[data-turn-key]")!;
    const paddedBottom =
      turn.getBoundingClientRect().bottom - Number.parseFloat(getComputedStyle(turn).paddingBottom);
    return paddedBottom - marker.getBoundingClientRect().bottom;
  });
  expect(Math.abs(trailingSpace)).toBeLessThanOrEqual(1);
  await send(chat, prompt);
  await waitForReply(chat, prompt, nextReply);
  await expect(chat.turn(prompt)).toHaveText([
    /Chat controls selected model: zcode-chat\./,
    /Chat controls selected model: zcode-tools\./,
  ]);

  // Keep the provider's exact model-probe prompt while giving each project its own recent item.
  await send(chat, `/rename ${title}`);
  await expect(chat.main.getByRole("heading", { name: title, exact: true })).toBeVisible();
  await expect(chat.composer).toBeEmpty();

  await page.reload();
  await reopenConversation(chat, title);
  await expect(chat.model).toContainText(nextModel);
  await expect(chat.turn(prompt).getByText(initialReply, { exact: true })).toBeVisible();
  await expect(chat.turn(prompt).getByText(nextReply, { exact: true })).toBeVisible();
  await send(chat, prompt);
  await expect(chat.turn(prompt).getByText(nextReply, { exact: true })).toHaveCount(2, {
    timeout: 30_000,
  });
  await expect(chat.turn(prompt).getByText(initialReply, { exact: true })).toHaveCount(1);
  await expect(chat.stop).toBeHidden();
});

test("Shift+Enter 换行；无效目录拒绝首发，改正后原样发送多行草稿", async ({ page, isMobile }) => {
  const workspace = await realpath(
    await mkdtemp(join(e2ePaths("yellow").workspace, "draft-path-")),
  );
  const invalid = join(workspace, "missing");
  const firstLine = "Chat draft first line";
  const secondLine = "Chat draft second line";
  const text = `${firstLine}\n${secondLine}`;
  const submitted: string[] = [];
  page.on("websocket", (socket) => {
    if (new URL(socket.url()).pathname !== "/ws/chat") return;
    socket.on("framesent", ({ payload }) => {
      const frame = rpcFrame(payload);
      if (
        frame?.header?.[0] !== RequestType.Promise ||
        frame.header[3] !== "sendConversationCommandV4"
      )
        return;
      const envelope = deserialize(frame.reader)?.[0]?.envelope;
      if (envelope?.type === "createSession") submitted.push(envelope.payload.firstInput.text);
    });
  });
  const chat = await startChat(page, isMobile);
  await chooseWorkspace(page, isMobile, invalid);
  await chat.composer.fill(firstLine);
  await chat.composer.press("Shift+Enter");
  await page.keyboard.insertText(secondLine);
  await expect(chat.composer).toHaveJSProperty("innerText", text);
  await expect(chat.turns).toHaveCount(0);
  expect(submitted).toEqual([]);
  await activate(chat.send, isMobile);
  await expect(chat.main.getByRole("alert")).toHaveText(
    "工作目录不可用，请输入服务端工作目录根下已有的目录。",
  );
  await expect(chat.main.getByRole("heading", { name: "新会话", exact: true })).toBeVisible();
  await expect(chat.composer).toHaveJSProperty("innerText", text);
  await expect(chat.turns).toHaveCount(0);
  await chooseWorkspace(page, isMobile, workspace);
  if (isMobile) {
    const directory = chat.main.getByRole("button", { name: "查看工作目录" });
    await expect(directory).toHaveText(basename(workspace));
    await activate(directory, true, 48);
    const current = page.getByRole("dialog", { name: "当前工作目录" });
    await expect(current).toHaveText(workspace);
    await page.keyboard.press("Escape");
    await expect(current).toBeHidden();
  } else {
    await expect(chat.main.getByRole("button", { name: `选择项目：${workspace}` })).toBeVisible();
  }
  await expect(chat.composer).toHaveJSProperty("innerText", text);
  await activate(chat.send, isMobile);
  await expect(chat.turns.getByText(defaultReply, { exact: true })).toBeVisible();
  expect(submitted).toEqual([text, text]);
  await expect(
    chat.main.locator(":scope > header").getByText(workspace, { exact: true }),
  ).toBeVisible();
  await expect(chat.composer).toBeEmpty();
});

test("真实项目 Skill 补全不发送，同一 SDK 命令可首发及继续讨论", async ({ page, isMobile }) => {
  test.setTimeout(60_000);
  const name = "chat-command-proof";
  const workspace = await realpath(
    await mkdtemp(join(e2ePaths("yellow").workspace, "skill-command-")),
  );
  const skillDir = join(workspace, ".omp", "skills", name);
  await mkdir(skillDir, { recursive: true });
  await writeFile(
    join(skillDir, "SKILL.md"),
    `---\nname: ${name}\ndescription: Verify native Chat command activation.\n---\nZCODE_CHAT_E2E_ACTIVATED_SKILL_BODY\n`,
  );
  const duplicateSkillDir = join(workspace, ".agents", "skills", name);
  await mkdir(duplicateSkillDir, { recursive: true });
  await writeFile(
    join(duplicateSkillDir, "SKILL.md"),
    `---\nname: ${name}\ndescription: Another skill with the same name.\n---\nNamespaced Skill.\n`,
  );
  const chat = await startChat(page, isMobile);
  const anySkill = page.getByRole("option", { name: /^\/skill:/ }).first();
  await chat.composer.pressSequentially("/");
  await expect(anySkill).toBeVisible();
  await clearDraft(chat);
  await chooseWorkspace(page, isMobile, workspace);
  const command = `/skill:${name}`;
  const namespacedCommand = `/skill:agents/${name}`;
  const option = page.getByRole("option", { name: /^\/skill:chat-command-proof(?:\s|$)/ });
  const namespacedOption = page.getByRole("option", {
    name: /^\/skill:agents\/chat-command-proof(?:\s|$)/,
  });
  await chat.composer.pressSequentially("/");
  await expect(option).toBeVisible();
  await expect(namespacedOption).toBeVisible();
  await expect(page.getByRole("option", { name: /^\/team(?:\s|$)/ })).toBeVisible();
  await chat.composer.pressSequentially("no-such-skill");
  await expect(page.getByText("没有匹配的技能", { exact: true })).toBeVisible();
  await clearDraft(chat);
  await chat.composer.pressSequentially("/skill:chat-command");
  await expect(option).toBeVisible();
  if (isMobile) await activate(option, isMobile);
  else await chat.composer.press("Tab");
  await expect(chat.composer).toHaveText(command);
  await expect(option).toBeHidden();
  await expect(chat.turns).toHaveCount(0);
  await expect(chat.main.getByRole("heading", { name: "新会话", exact: true })).toBeVisible();

  // The dev provider emits these replies only for the SDK-expanded Skill body and exact arguments.
  const initial = `${command} initial-activation`;
  const later = `${command} later-activation`;
  await send(chat, initial);
  await waitForReply(chat, initial, "Chat Skill first activation verified.");
  await send(chat, later);
  await waitForReply(chat, later, "Chat Skill later activation verified.");
  await expect(chat.turns).toHaveCount(2);
  await expect(chat.composer).toBeEmpty();
  await chat.composer.focus();
  await page.keyboard.insertText("、");
  await expect(chat.composer).toHaveText("/");
  await expect(option).toBeVisible();
  await expect(namespacedOption).toBeVisible();
  await expect(page.getByRole("option", { name: /^\/session(?:\s|$)/ })).toBeVisible();
  await expect(page.getByRole("option", { name: /^\/rename(?:\s|$)/ })).toBeVisible();
  if (isMobile) await revealByTouch(page.getByRole("listbox"), namespacedOption);
  await activate(namespacedOption, isMobile);
  await expect(chat.composer).toHaveText(namespacedCommand);
  await expect(chat.turns).toHaveCount(2);

  const unavailable = "/skill:chat-command-unlisted";
  await send(chat, unavailable);
  await expect(chat.main.getByRole("alert")).toHaveText("此会话未启用该技能。");
  await expect(chat.composer).toHaveText(unavailable);
  await expect(chat.turns).toHaveCount(2);
});

test("原生 Todo 从执行中更新到完成，聊天时间线保留两次工具记录", async ({ page, isMobile }) => {
  // 扣掉会话列表后，主区仍须越过原先触发侧栏偏移的 1280px 断点。
  if (!isMobile) await page.setViewportSize({ width: 1728, height: 870 });
  const chat = await startChat(page, isMobile);
  const prompt = "Chat E2E native Todo updates";
  const task = "Verify isolated chat workspace";
  const result = "Chat Todo verification finished.";
  const turn = chat.turn(prompt);
  const todoCards = turn.getByTestId(/^chat-tool-call-block-/);
  await send(chat, prompt);
  await expect(todoCards.getByText(task, { exact: true })).toBeVisible({ timeout: 15_000 });
  await expect(todoCards.getByText(/0\/1/)).toBeVisible();
  await expect(chat.stop).toBeEnabled();
  await expect(turn.getByText(result, { exact: true })).toHaveCount(0);
  await waitForReply(chat, prompt, result);
  const summary = chat.main.getByTestId("chat-summary-panel");
  const expand = summary.getByRole("button", { name: "展开状态", exact: true });
  const expectAligned = async () => {
    await expect
      .poll(
        async () => {
          const [panel, history, main, message, editor] = await Promise.all([
            summary.boundingBox(),
            chat.timeline.boundingBox(),
            chat.main.boundingBox(),
            turn.boundingBox(),
            chat.composer.boundingBox(),
          ]);
          if (!panel || !history || !main || !message || !editor) return Infinity;
          const center = main.x + main.width / 2;
          return Math.max(
            panel.y + panel.height - history.y,
            Math.abs(message.x + message.width / 2 - center),
            Math.abs(editor.x + editor.width / 2 - center),
          );
        },
        { message: "进度卡在历史上方，消息和输入区不为右侧卡片偏移" },
      )
      .toBeLessThanOrEqual(1);
  };
  await expect(summary).toHaveAttribute("data-state", "collapsed");
  await expectAligned();
  await activate(expand, isMobile, 48);
  await expect(summary).toHaveAttribute("data-state", "expanded");
  await expect(summary.getByText(task, { exact: true }).filter({ visible: true })).toBeVisible();
  await expectAligned();
  const collapse = summary.getByRole("button", { name: "收起为胶囊", exact: true });
  if (isMobile) await activate(collapse, true, 48);
  else await collapse.press("Escape");
  await expect(summary).toHaveAttribute("data-state", "collapsed");
  await expect(expand).toBeFocused();
  await expectAligned();
  const work = turn.getByRole("button", { name: /^工作过程(?: · .+)?$/ });
  await expect(work).toBeVisible();
  if ((await work.getAttribute("aria-expanded")) === "false") await activate(work, isMobile);
  await expect(todoCards.getByText(/1\/1/)).toBeVisible();
  await expect(todoCards.getByText(/0\/1/)).toBeVisible();
  const completedTodo = todoCards.filter({ hasText: /1\/1/ });
  await activate(
    completedTodo.getByRole("button", { name: "展开工具详情", exact: true }),
    isMobile,
  );
  await expect(
    completedTodo.getByRole("button", { name: "收起工具详情", exact: true }),
  ).toBeVisible();
  await expect(completedTodo.getByText(task, { exact: true }).last()).toBeVisible();
});

test("连接不可用时可以在当前界面重试，草稿不会丢失", async ({ page, isMobile }) => {
  let interrupted = false;
  let transport: WebSocketRoute | undefined;
  await page.routeWebSocket(/\/ws\/chat\?/, (route) => {
    if (interrupted) {
      void route.close({ code: 1013 });
      return;
    }
    transport = route;
    route.connectToServer();
  });
  const chat = await startChat(page, isMobile);
  const draft = "Chat E2E keeps draft during manual reconnect";
  await chat.composer.fill(draft);
  interrupted = true;
  await transport!.close({ code: 1013 });
  const surface = isMobile ? chat.main : chat.drawer;
  const retry = surface.getByRole("button", { name: "重试", exact: true });
  await expect(retry).toBeVisible({ timeout: 24_000 });
  interrupted = false;
  await activate(retry, isMobile);
  await expect(retry).toBeHidden();
  await expect(chat.send).toBeEnabled();
  await expect(chat.composer).toHaveText(draft);
});
