import { expect, test } from "@playwright/test";
import { openDiscussion, startDiscussionProject } from "./aireq-discussion-browser.ts";

const project = "工作台开发";
const ir = { id: "IR20990101000009", title: "LVS 差异归类" };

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
  await source.scrollIntoViewIfNeeded();
  await source.evaluate((element) => {
    const range = document.createRange();
    range.selectNodeContents(element);
    const selection = document.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
  });
  // 选区已建立；真实按键触发应用的选区工具栏，不直接写草稿状态。
  await page.keyboard.press("Shift");
  await page.getByRole("button", { name: "添加到当前任务", exact: true }).click();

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
});
