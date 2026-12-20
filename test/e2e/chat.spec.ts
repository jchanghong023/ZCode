import { mkdtemp, realpath } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import {
  activate,
  chooseWorkspace,
  closeRecent,
  openRecent,
  projectPicker,
  revealByTouch,
  selectModel,
} from "./chat-browser.ts";
import { e2ePaths } from "./runtime.ts";
import { expectSessionStatus } from "./session-status-browser.ts";

const model = "zcode-chat";
const userMessage = "Chat E2E restore anonymous conversation 01";
const assistantMessage = "VidaiMock E2E response.";
// VidaiMock's first response for this prompt reports 19 prompt tokens, including one
// cached token, and 8 output tokens. Native input is 18; output is not in the denominator.
const status = { context: "known", model, cache: "5.26%" } as const;

test("个人根页匿名可用，不包含工作台入口或旧聊天地址", async ({ page, request }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "新会话", exact: true })).toBeVisible();
  await expect(page.getByRole("textbox", { name: "消息内容", exact: true })).toBeEditable();
  await expect(page.getByRole("navigation", { name: "AIReq 工作台导航" })).toHaveCount(0);
  await expect(page.getByRole("textbox", { name: /工号/ })).toHaveCount(0);
  for (const path of ["/chat", "/chat/", "/ws"]) {
    expect((await request.get(path, { maxRedirects: 0 })).status()).toBe(404);
  }
});

test("浏览器缺少 AbortSignal.any 时仍可重试并连接聊天", async ({ page, isMobile }) => {
  await page.addInitScript(() => Reflect.deleteProperty(AbortSignal, "any"));
  let first = true;
  await page.routeWebSocket(/\/ws\/chat(?:\?|$)/, async (socket) => {
    if (first) {
      first = false;
      await socket.close({ code: 1011 });
    } else {
      socket.connectToServer();
    }
  });
  await page.goto("/");

  await openRecent(page, isMobile);
  const sidebar = page.getByRole("complementary", { name: "会话列表", exact: true });
  await expect(sidebar.getByRole("status")).toHaveText("已连接");
});

test("匿名发送聊天消息，刷新后从最近会话恢复同一轮消息", async ({ page, isMobile }) => {
  test.setTimeout(60_000);
  const workspace = await realpath(await mkdtemp(join(e2ePaths("chat").workspace, "chat-")));
  await page.goto("/");

  const chat = page.getByRole("main");
  const toolbar = chat.locator("[data-composer-shell] [data-composer-trailing-actions]");
  const newChat = chat.getByRole("heading", { name: "新会话", exact: true });
  const composer = chat.getByRole("textbox", { name: "消息内容", exact: true });
  const modelPicker = toolbar.getByRole("button", { name: "模型", exact: true });
  const send = toolbar.getByRole("button", { name: "发送消息", exact: true });
  const stop = toolbar.getByRole("button", { name: "停止当前任务", exact: true });
  const recent = page.getByRole("navigation", { name: "最近会话", exact: true });
  const conversation = recent
    .locator("section")
    .filter({ has: page.getByRole("heading", { name: workspace, level: 3, exact: true }) })
    .getByRole("button", { name: userMessage, exact: true });
  // The conversation header can repeat the first prompt; verify the messages in the timeline.
  const timeline = chat.getByTestId("v4-timeline");
  const prompt = timeline.getByText(userMessage, { exact: true });
  const reply = timeline.getByText(assistantMessage, { exact: true });

  await expect(newChat).toBeVisible();
  await chooseWorkspace(page, isMobile, workspace);
  await selectModel(page, isMobile, model);
  await expect(modelPicker).toContainText(model);

  await composer.fill(userMessage);
  await activate(send, isMobile);
  await expect(prompt).toBeVisible();
  await expect(reply).toBeVisible({ timeout: 30_000 });
  await expect(stop).toBeHidden();
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  const copy = timeline.getByRole("button", { name: "复制", exact: true });
  if (isMobile) {
    // Playwright 的可见性断言允许 opacity: 0，不能据此判断触屏用户能找到复制入口。
    for (const action of [copy.first(), copy.last()]) {
      await expect
        .poll(() => action.evaluate((node) => node.checkVisibility({ opacityProperty: true })))
        .toBe(true);
    }
  }
  await activate(copy.last(), isMobile, 48);
  await expect(timeline.getByRole("status").filter({ hasText: "已复制" })).toHaveText("已复制");
  await expect
    .poll(() => page.evaluate(async () => (await navigator.clipboard.readText()).trim()))
    .toBe(assistantMessage);
  await expect(modelPicker).toBeEnabled();
  await expectSessionStatus(page, toolbar, isMobile, status, send);
  if (isMobile) {
    const ring = toolbar.getByRole("button", { name: /^当前会话状态/ });
    const used = Number(
      (await ring.getAttribute("aria-label"))?.match(/已用 ([\d,]+)/)?.[1]?.replaceAll(",", ""),
    );
    expect(used).toBeGreaterThan(0);
    const label = used < 327.68 ? "<1%" : Math.round((100 * used) / 32768) + "%";
    await expect(ring).toHaveCSS("content", JSON.stringify(label), { pseudo: "after" });
  }
  await openRecent(page, isMobile);
  await expect(conversation).toHaveAttribute("aria-current", "true");

  await page.reload();
  await expect(newChat).toBeVisible();
  await openRecent(page, isMobile);
  if (isMobile) await revealByTouch(recent, conversation);
  await activate(conversation, isMobile);
  await openRecent(page, isMobile);
  await expect(conversation).toHaveAttribute("aria-current", "true");
  await closeRecent(page, isMobile);
  await expect(prompt).toBeVisible();
  await expect(reply).toBeVisible();
  if (isMobile) {
    const directory = chat.getByRole("button", { name: "查看工作目录" });
    const details = page.getByRole("dialog", { name: "当前工作目录" });
    await composer.fill("核对目录时保留的草稿");
    await activate(directory, true, 48);
    await expect(details).toHaveText(workspace);
    await activate(directory, true, 48);
    await expect(details).toBeHidden();
    await expect(composer).toHaveText("核对目录时保留的草稿");
    // 纯文字回复没有可展开的工具记录；展开与收起在 chat-tools 的实际工具回合中核对。
    const work = timeline.getByText(/^工作过程(?: · |$)/);
    await expect(work).toBeVisible();
    await expect(timeline.getByRole("button", { name: /^工作过程/ })).toHaveCount(0);
    const statusBox = await work.boundingBox();
    const copyBox = await copy.first().boundingBox();
    expect(statusBox!.x + statusBox!.width).toBeLessThanOrEqual(copyBox!.x);
    expect(
      Math.abs(statusBox!.y + statusBox!.height / 2 - copyBox!.y - copyBox!.height / 2),
    ).toBeLessThan(2);
  }
  await expectSessionStatus(page, toolbar, isMobile, status, send);

  await openRecent(page, isMobile);
  const sidebar = page.getByRole("complementary", { name: "会话列表", exact: true });
  await activate(sidebar.getByRole("button", { name: "新建会话", exact: true }), isMobile);
  await expect(newChat).toBeVisible();
  await expect(reply).toBeHidden();
  await expectSessionStatus(page, chat, isMobile, { context: "absent" });
  if (isMobile) await expect(projectPicker(page, false)).toBeHidden();
  else await expect(projectPicker(page, false)).toBeVisible();
  await expect(modelPicker).toBeEnabled();
});
