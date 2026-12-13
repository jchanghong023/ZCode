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

test("宽表格支持键盘横滚和带链接的 Markdown 复制，超限图表说明原因 @desktop-chat-layout", async ({
  page,
  isMobile,
}) => {
  const workspace = await realpath(
    await mkdtemp(join(e2ePaths("yellow").workspace, "chat-markdown-table-")),
  );
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.goto("/chat");
  await chooseWorkspace(page, isMobile, workspace);
  await selectModel(page, isMobile, "zcode-chat");

  const main = page.getByRole("main");
  const timeline = main.getByTestId("v4-timeline");
  await main
    .getByRole("textbox", { name: "消息内容", exact: true })
    .fill("Chat E2E Markdown wide table and large diagram");
  await activate(main.getByRole("button", { name: "发送消息", exact: true }), isMobile);

  const copy = timeline.getByRole("button", { name: "复制 Markdown", exact: true });
  const preview = timeline.getByRole("button", { name: "预览表格", exact: true });
  const tableRegion = timeline.getByRole("region", { name: "表格滚动区", exact: true });
  await expect(tableRegion).toBeVisible({ timeout: 20_000 });
  await expect(main.getByRole("button", { name: "停止当前任务", exact: true })).toBeHidden();

  await copy.click();
  await expect
    .poll(() => page.evaluate(() => navigator.clipboard.readText()))
    .toContain("[外链](<https://example.test/a?x=1&y=2>)");
  const markdown = await page.evaluate(() => navigator.clipboard.readText());
  expect(markdown).toContain("[文件](<./src/report.txt:8>)");
  expect(markdown).toContain("![制品图](<zcode-artifact://examples/table.png>)");

  // 从工具栏顺序 Tab 到滚动视口，覆盖可达性及箭头键确实移动表格内容。
  await preview.focus();
  await page.keyboard.press("Tab");
  const expand = timeline.getByRole("button", { name: "展开表格滚动区域", exact: true });
  if (await expand.isVisible()) {
    await expect(expand).toBeFocused();
    await page.keyboard.press("Tab");
  }
  await expect(tableRegion).toBeFocused();
  const heading = tableRegion.getByRole("columnheader", { name: "链接", exact: true });
  const headingX = () => heading.evaluate((element) => element.getBoundingClientRect().x);
  const start = await headingX();
  await page.keyboard.press("ArrowRight");
  await expect.poll(headingX).toBeLessThan(start);
  await page.keyboard.press("ArrowLeft");
  await expect.poll(headingX).toBeCloseTo(start);

  const diagram = timeline.locator('[data-language="mermaid"]');
  await expect(diagram.getByText("图表过大，仅显示 Mermaid 源码。", { exact: true })).toBeVisible();
  await expect(diagram.getByRole("button", { name: "放大查看", exact: true })).toHaveCount(0);
});
