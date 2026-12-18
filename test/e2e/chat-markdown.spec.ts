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

test("宽表格独立横滚并避让输入区，图表预览打开即适应窗口 @desktop-chat-layout", async ({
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
  // 等最后一行进入表格，再验证复制与长表格几何，不把可见的首批流式行当成完整表格。
  await expect(tableRegion.getByText("第 25 行", { exact: true })).toBeAttached();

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

  const frame = timeline.locator("[data-markdown-table-frame]");
  const track = frame.locator("[data-markdown-table-virtual-scroll-track]");
  const timelineTop = () => timeline.evaluate((element) => element.scrollTop);
  const startTop = await timelineTop();
  const followingBeforeWheel = await timeline.getAttribute("data-following");
  // 同时携带横纵分量的触控板输入应被滑轨消耗，不能滚动消息或解除贴底。
  expect(
    await track.evaluate((element) =>
      element.dispatchEvent(
        new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaX: 120, deltaY: -80 }),
      ),
    ),
  ).toBe(false);
  await expect.poll(headingX).toBeLessThan(start - 40);
  await expect.poll(timelineTop).toBe(startTop);
  await expect(timeline).toHaveAttribute("data-following", followingBeforeWheel!);

  const backToBottom = timeline.getByTestId("v4-timeline-bottom");
  await expect(frame).toHaveAttribute("data-markdown-table-virtual-scroll-sticky", "true");
  await tableRegion.evaluate((element) => {
    element.scrollIntoView({ block: "center" });
  });
  const trackBottom = async () => {
    const box = (await track.boundingBox())!;
    return box.y + box.height;
  };
  // 真实纵滚应解除贴底；有按钮时吸底滑轨必须留出整条按钮带。
  const { x, y, width, height } = (await timeline.boundingBox())!;
  await page.mouse.move(x + width / 2, y + height / 2);
  await page.mouse.wheel(0, -180);
  await expect(backToBottom).toBeVisible();
  await expect
    .poll(async () => (await trackBottom()) - (await backToBottom.boundingBox())!.y)
    .toBeLessThanOrEqual(1);
  await backToBottom.click();
  await expect(backToBottom).toBeHidden();
  await expect
    .poll(() =>
      timeline.evaluate((element) => element.scrollHeight - element.clientHeight - element.scrollTop),
    )
    .toBeLessThanOrEqual(1);
  await timeline.evaluate((element) => element.scrollBy(0, -46));
  await expect(backToBottom).toBeHidden();
  // 接近底部且没有回底按钮时，只按表格自然底边和输入区上沿定位，不多扣一层按钮。
  await expect
    .poll(() =>
      frame.evaluate((element) => {
        const viewport = element.closest('[data-testid="v4-timeline"]')!;
        const dock = viewport.querySelector("[data-v4-composer-dock]")!;
        const wrapper = element.querySelector("[data-markdown-table-virtual-scroll-visible]")!;
        const expectedBottom = Math.min(
          element.getBoundingClientRect().bottom,
          dock.getBoundingClientRect().top,
        );
        return Math.abs(wrapper.getBoundingClientRect().bottom - expectedBottom);
      }),
    )
    .toBeLessThanOrEqual(1);

  const diagrams = timeline.locator('[data-language="mermaid"]');
  const oversized = diagrams.filter({ hasText: "图表过大，仅显示 Mermaid 源码。" });
  await expect(oversized).toBeVisible();
  await expect(oversized.getByRole("button", { name: "放大查看", exact: true })).toHaveCount(0);

  // 拉长真实入场动画，让首次 fit 必定发生在弹窗缩放尚未完成时。
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.addStyleTag({
    content:
      '[data-slot="dialog-content"][data-state="open"] { animation-duration: 800ms !important; }',
  });
  await diagrams.getByRole("button", { name: "放大查看", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Mermaid 图表", exact: true });
  const graphic = dialog.getByRole("img", { name: "Mermaid 图表", exact: true });
  await expect(graphic).toBeVisible();
  await dialog.evaluate(async (node) => {
    await Promise.all(node.getAnimations().map((animation) => animation.finished));
  });
  const transform = () => graphic.evaluate((element) => getComputedStyle(element).transform);
  const initialFit = await transform();
  const readScale = () => graphic.evaluate((el) => new DOMMatrix(getComputedStyle(el).transform).a);
  const fittedScale = await readScale();
  expect(
    await graphic.evaluate((element) => {
      const event = new WheelEvent("wheel", {
        bubbles: true,
        cancelable: true,
        ctrlKey: true,
        deltaY: 32,
      });
      // 在预览内读取取消状态，不把弹窗外层的滚动锁当成预览成功接管手势。
      let preventedInViewport = false;
      element.parentElement!.addEventListener(
        "wheel",
        () => {
          preventedInViewport = event.defaultPrevented;
        },
        { once: true },
      );
      element.dispatchEvent(event);
      return preventedInViewport;
    }),
  ).toBe(true);
  await expect.poll(readScale).toBeLessThan(fittedScale);

  const verticalPosition = () =>
    graphic.evaluate((el) => new DOMMatrix(getComputedStyle(el).transform).f);
  const beforePan = await verticalPosition();
  const bounds = (await dialog.boundingBox())!;
  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
  await page.mouse.wheel(0, 48);
  await expect.poll(verticalPosition).toBeLessThan(beforePan);

  await dialog.getByRole("button", { name: "缩放比例", exact: true }).click();
  await page.getByRole("menuitem", { name: "适应窗口", exact: true }).click();
  await expect.poll(transform).toBe(initialFit);
});
