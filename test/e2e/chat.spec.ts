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

test("匿名发送聊天消息，刷新后从最近会话恢复同一轮消息", async ({ page, isMobile }) => {
  test.setTimeout(60_000);
  const workspace = await realpath(await mkdtemp(join(e2ePaths("yellow").workspace, "chat-")));
  await page.goto("/chat");

  const chat = page.getByRole("main");
  const toolbar = chat.locator("[data-composer-shell] [data-composer-trailing-actions]");
  const newChat = chat.getByRole("heading", { name: "新会话", exact: true });
  const composer = chat.getByRole("textbox", { name: "消息内容", exact: true });
  const modelPicker = toolbar.getByRole("button", { name: /^选择模型(?: |$)/ });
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
  await activate(timeline.getByRole("button", { name: "复制", exact: true }).last(), isMobile, 48);
  await expect(timeline.getByRole("status").filter({ hasText: "已复制" })).toHaveText("已复制");
  await expect
    .poll(() => page.evaluate(async () => (await navigator.clipboard.readText()).trim()))
    .toBe(assistantMessage);
  await expect(modelPicker).toBeEnabled();
  await expectSessionStatus(page, toolbar, isMobile, status, send);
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
