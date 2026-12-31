import { expect, test, type Locator, type Page } from "@playwright/test";
import { openDiscussion, startDiscussionProject } from "./aireq-discussion-browser.ts";

const project = "工作台开发";
const ir = { id: "IR20990101000009", title: "LVS 差异归类" };

async function addQuote(page: Page, source: Locator, excerpt?: string) {
  await source.scrollIntoViewIfNeeded();
  const selected = await source.evaluate(async (element, selectedText) => {
    await Promise.all(element.getAnimations().map((animation) => animation.finished));
    const range = document.createRange();
    if (selectedText) {
      const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) {
        const node = walker.currentNode as Text;
        const offset = node.data.indexOf(selectedText);
        if (offset === -1) continue;
        range.setStart(node, offset);
        range.setEnd(node, offset + selectedText.length);
        break;
      }
      if (range.collapsed) throw new Error("未找到要引用的原文");
      const timeline = element.closest("[data-v4-timeline-scroll]")!;
      const viewport = timeline.getBoundingClientRect();
      const start = range.getClientRects()[0];
      if (start.top < viewport.top || start.top > viewport.bottom) {
        timeline.scrollBy({ top: start.top - viewport.top - 64, behavior: "instant" });
        // 等待定位产生的滚动事件结束，再建立选区；滚动会关闭旧的引用浮层。
        await new Promise<void>((resolve) => {
          requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
        });
      }
    } else {
      range.selectNodeContents(element);
    }
    const selection = document.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    return selection.toString().trim();
  }, excerpt);
  if (excerpt) expect(selected).toBe(excerpt);
  // 用真实按键触发工具栏，不直接写草稿状态。
  await page.keyboard.press("Shift");
  await page.getByRole("button", { name: "添加到当前任务", exact: true }).click({ timeout: 5_000 });
}

test("讨论引用可用键盘移除，撤销提示有可见焦点并能恢复引用", async ({ page }) => {
  const prompt = "核对引用移除前后的标记";
  await startDiscussionProject(page, "yellow", project);
  const chat = await openDiscussion(page, "需求", ir);
  await chat.composer.fill(prompt);
  await chat.send.click();
  const source = chat.timeline
    .locator('[data-v4-user-input-bubble="true"]')
    .getByText(prompt, { exact: true })
    .last();
  // 待真实交付且流式回复结束再选字；自动跟随滚动会按产品规则关闭选区浮层。
  await expect(source).toBeVisible();
  await expect(chat.stop).toBeHidden();
  await addQuote(page, source);

  const chip = chat.composerGroup.getByRole("button", { name: "1 条引用", exact: true });
  await expect(chip).toBeVisible();
  await chip.press("Enter");
  const details = page.getByRole("dialog", { name: "1 条引用", exact: true });
  await expect(details.getByText(prompt, { exact: true })).toBeVisible();
  const remove = details.getByRole("button", { name: "移除引用", exact: true });
  await expect(remove).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(chip).toHaveCount(0);

  const undo = page.locator("#zcode-toast-host").getByRole("button", { name: "撤销", exact: true });
  await undo.press("Shift+Tab");
  await page.keyboard.press("Tab");
  await expect(undo).toBeFocused();
  await expect(undo).toHaveCSS("border-top-width", "1px");
  await expect(undo).not.toHaveCSS("border-top-color", "rgba(0, 0, 0, 0)");
  await page.keyboard.press("Enter");
  await expect(chip).toBeVisible();

  // 仅引用也是完整输入，必须交付到历史而非清空草稿后提示“内容为空”。
  const references = chat.timeline.getByRole("button", { name: "1 条引用", exact: true });
  const previous = await references.count();
  await expect(chat.composer).toHaveText("");
  await chat.send.click();
  await expect(references).toHaveCount(previous + 1);
  await expect(chip).toHaveCount(0);
  await expect(chat.stop).toBeHidden();
  await references.last().hover();
  await expect(page.getByTitle(prompt, { exact: true })).toBeVisible();
});

test("撤销移除成功后，讨论引用的旧超限提示消失", async ({ page }) => {
  const small = "保留这条短引用";
  const first = "原需求甲 ".repeat(1_580).trim();
  const second = "原需求乙 ".repeat(1_580).trim();
  const tooMuch = "超出总长 ".repeat(60).trim();
  await startDiscussionProject(page, "yellow", project);
  const chat = await openDiscussion(page, "需求", ir);
  await chat.composer.fill([small, first, second, tooMuch].join(" "));
  await chat.send.click();
  await expect(chat.stop).toBeHidden();

  const bubble = chat.timeline
    .locator("[data-v4-user-input-bubble]")
    .filter({ hasText: small })
    .last();
  await bubble.getByRole("button", { name: "展开", exact: true }).click();
  const source = bubble.locator("[data-v4-user-input-collapsible-content]");
  for (const excerpt of [first, second, small]) await addQuote(page, source, excerpt);

  const chip = chat.composerGroup.getByRole("button", { name: "3 条引用", exact: true });
  await chip.click();
  const details = page.getByRole("dialog", { name: "3 条引用", exact: true });
  await details.getByRole("button", { name: "移除引用", exact: true }).last().press("Enter");
  await page.keyboard.press("Escape");
  await expect(
    chat.composerGroup.getByRole("button", { name: "2 条引用", exact: true }),
  ).toBeVisible();
  await addQuote(page, source, tooMuch);
  const alert = chat.composerGroup.getByRole("alert").filter({ hasText: "原文总计最多" });
  await expect(alert).toBeVisible();

  await page.locator("#zcode-toast-host").getByRole("button", { name: "撤销", exact: true }).click();
  await expect(chip).toBeVisible();
  await expect(alert).toBeHidden();
});
