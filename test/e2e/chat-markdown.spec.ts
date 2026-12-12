import { mkdtemp, realpath } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { activate, chooseWorkspace, selectModel } from "./chat-browser.ts";
import { e2ePaths } from "./runtime.ts";

test("助手 Markdown 保留代码中的制品图片示例，只处理真正的图片", async ({ page, isMobile }) => {
  const workspace = await realpath(
    await mkdtemp(join(e2ePaths("yellow").workspace, "chat-markdown-")),
  );
  await page.goto("/chat");
  await chooseWorkspace(page, isMobile, workspace);
  await selectModel(page, isMobile, "zcode-chat");

  const main = page.getByRole("main");
  const timeline = main.getByTestId("v4-timeline");
  await main
    .getByRole("textbox", { name: "消息内容", exact: true })
    .fill("Chat E2E Markdown artifact examples");
  await activate(main.getByRole("button", { name: "发送消息", exact: true }), isMobile);

  const image = timeline.getByRole("img", { name: "暂时无法显示这张图片。", exact: true });
  // 地址没有对应的制品；真实的 Markdown 图片进入图片加载流程，而代码示例不会。
  await expect(image).toBeVisible({ timeout: 30_000 });
  await expect(main.getByRole("button", { name: "停止当前任务", exact: true })).toBeHidden();
  for (const text of [
    "![单个](zcode-artifact://examples/single.png)",
    "![不同长度](zcode-artifact://examples/mixed.png) ` 保留",
    "![代码块](zcode-artifact://examples/fence.png)",
  ]) {
    await expect(timeline.getByText(text, { exact: true })).toBeVisible();
  }
  await expect(image).toHaveCount(1);
});
