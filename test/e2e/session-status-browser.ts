import { expect, type Locator, type Page } from "@playwright/test";

type SessionStatus =
  | { context: "absent" }
  | { context: "known" | "unknown"; model: string; mode?: string; cache?: string };

export function sessionStatusTrigger(scope: Locator) {
  return scope.getByTestId("chat-context-usage-trigger");
}

export async function expectSessionStatus(
  page: Page,
  scope: Locator,
  isMobile: boolean,
  expected: SessionStatus,
  send?: Locator,
) {
  const ring = sessionStatusTrigger(scope);
  if (expected.context === "absent") {
    await expect(ring).toBeHidden();
    return;
  }

  // Native context is not a sum of provider token totals; only the model window is fixed.
  await expect(ring).toHaveAccessibleName(
    expected.context === "known"
      ? /^当前会话状态：上下文已用 [1-9][\d,]* \/ 总量 32,768$/
      : "当前会话状态：上下文未知",
  );
  if (send) {
    const [ringBox, sendBox] = await Promise.all([ring.boundingBox(), send.boundingBox()]);
    if (!ringBox || !sendBox) throw new Error("会话状态和发送按钮必须在输入工具栏可见。");
    const center = ringBox.y + ringBox.height / 2;
    expect(center, "会话状态应和发送按钮在同一行").toBeGreaterThanOrEqual(sendBox.y);
    expect(center, "会话状态应和发送按钮在同一行").toBeLessThanOrEqual(sendBox.y + sendBox.height);
  }
  if (isMobile) await ring.tap();
  else await ring.hover();

  const capacity = page.getByText("上下文容量", { exact: true });
  const panel = page.locator('[data-slot="hover-card-content"]').filter({ has: capacity });
  await expect(panel).toBeVisible();
  if (expected.context === "known") await expect(panel.getByRole("progressbar")).toBeVisible();
  else {
    await expect(panel.getByText("未知", { exact: true })).toBeVisible();
    await expect(panel.getByRole("progressbar")).toHaveCount(0);
  }

  async function expectDetail(label: string, value?: string) {
    const term = panel.getByText(label, { exact: true });
    if (value === undefined) await expect(term).toBeHidden();
    else await expect(term.locator("xpath=following-sibling::*[1]")).toHaveText(value);
  }
  await expectDetail("模型", expected.model);
  await expectDetail("工作模式", expected.mode);
  await expectDetail("缓存命中率", expected.cache);

  await page.keyboard.press("Escape");
  await expect(panel).toBeHidden();
}
