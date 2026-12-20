import { readFile, rename } from "node:fs/promises";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import {
  discussionWorkDirectory,
  openDiscussion,
  openProject,
  redAdministrator,
  signIn,
  startDiscussionProject,
} from "./aireq-discussion-browser.ts";
import { e2eWebOrigin } from "./runtime.ts";

const project = "协作平台开发";
const target = { id: "IR20990101000002", title: "统一需求列表的空状态提示" };
const other = { id: "IR20990101000003", title: "明确需求延期的通知范围" };
const label = "清空聊天记录";
const oldInput = "这条已发送消息会随讨论记录清空。";
const otherInput = "这条消息属于另一个需求。";
const draft = "尚未发送的草稿需要保留。";
const materialPrompt = "AIReq E2E stage material then wait: late";
const freshPrompt = "AIReq E2E check discussion reset context";
const viewport = { width: 1100, height: 700 };

function confirmation(page: Page) {
  return page.getByRole("alertdialog", { name: "清空这场讨论的聊天记录？" });
}

for (const [zone, agent, reader, guide, file] of [
  [
    "yellow",
    "需求",
    "a00000002",
    "请举一次实际操作，说明输入是什么、预期得到什么结果。",
    "requirements.md",
  ],
  [
    "red",
    "方案",
    redAdministrator,
    "可让方案 Agent 基于当前需求和项目代码，起草或修改技术方案。",
    "sr-dependencies.json",
  ],
] as const) {
  test(`${zone} ${agent}讨论：清空共享聊天记录并从新的上下文开始`, async ({ page, browser }) => {
    test.setTimeout(120_000);
    await page.setViewportSize(viewport);
    await startDiscussionProject(page, zone, project, {
      requirements: zone === "red" ? [target, other] : undefined,
    });
    const otherChat = await openDiscussion(page, agent, other);
    await otherChat.composer.fill(otherInput);
    await otherChat.send.click();
    await expect(otherChat.timeline.getByText(otherInput, { exact: true })).toBeVisible();
    await expect(otherChat.stop).toBeHidden();
    await otherChat.back.click();

    const chat = await openDiscussion(page, agent, target);
    const clear = chat.composerGroup.getByRole("button", { name: label, exact: true });
    const capacity = chat.composerGroup.getByRole("button", { name: /^当前会话状态/ });
    const users = chat.timeline.locator("[data-v4-user-input-bubble]");
    await expect(clear).toHaveText("");
    await expect(clear.locator("svg")).toBeVisible();
    const assertToolbarPlacement = async () => {
      const [clearBox, capacityBox] = await Promise.all([
        clear.boundingBox(),
        capacity.boundingBox(),
      ]);
      expect(clearBox).not.toBeNull();
      expect(capacityBox).not.toBeNull();
      const gap = capacityBox!.x - (clearBox!.x + clearBox!.width);
      expect(gap).toBeGreaterThanOrEqual(0);
      expect(gap).toBeLessThanOrEqual(8);
      const centerOffset =
        clearBox!.y + clearBox!.height / 2 - (capacityBox!.y + capacityBox!.height / 2);
      expect(Math.abs(centerOffset)).toBeLessThanOrEqual(1);
    };
    await assertToolbarPlacement();

    await chat.composer.fill(materialPrompt);
    await chat.send.click();
    await expect(chat.stop).toBeVisible();
    await expect(clear).toBeDisabled();
    await expect(
      chat.timeline.getByText("讨论验收材料已写入。", { exact: true }).last(),
    ).toBeVisible({
      timeout: 30_000,
    });
    await expect(chat.stop).toBeHidden({ timeout: 15_000 });
    await expect(clear).toBeEnabled();
    await assertToolbarPlacement();
    const material = join(discussionWorkDirectory(zone, project), "docs", "areq", target.id, file);
    const saved = await readFile(material, "utf8");
    expect(saved).toContain(zone === "yellow" ? "切换验收暂存正文" : "{}");
    const review = chat.workspace.getByTestId("aireq-review-documents");
    await expect(review).toContainText("最新 V");
    const divider = page.getByRole("separator", { name: "调整讨论区与文档宽度" });
    const dividerBox = (await divider.boundingBox())!;
    const dividerY = dividerBox.y + dividerBox.height / 2;
    await page.mouse.move(dividerBox.x + dividerBox.width / 2, dividerY);
    await page.mouse.down();
    await page.mouse.move(260, dividerY, { steps: 5 });
    await page.mouse.up();
    await expect(review).toBeInViewport({ ratio: 0.99 });
    await expect(review).toHaveAccessibleName(/(?:评审需求|审查方案) · 最新 V\d+/);
    await assertToolbarPlacement();
    const reviewLabel = await review.innerText();
    const failedReview = page.getByRole("alert").filter({ hasText: "请先生成要评审的文档。" });
    if (zone === "yellow") {
      // 读取后暂时移走正式文件，让实际评审提交被服务端拒绝，而非伪造回执。
      const aside = `${material}.e2e-held`;
      await rename(material, aside);
      try {
        await review.click();
        await expect(failedReview).toBeVisible();
      } finally {
        await rename(aside, material);
      }
    }

    await chat.composer.fill(freshPrompt);
    await chat.send.click();
    await expect(
      chat.timeline.getByText("模型仍收到了旧聊天记录。", { exact: true }),
    ).toBeVisible();
    await expect(chat.stop).toBeHidden();
    if (zone === "yellow") {
      // 普通讨论的完成通知会重读业务数据，只有显式重试才清除提交错误。
      await expect(failedReview).toBeVisible();
      await failedReview.getByRole("button", { name: "重试", exact: true }).click();
      await expect(failedReview).toBeHidden();
      await expect(review).toBeEnabled();
      await expect(page.getByText("正在评审 V1…", { exact: true })).toHaveCount(0);
    }

    const peer = await browser.newContext({ locale: "zh-CN", viewport });
    try {
      const observerPage = await peer.newPage();
      await observerPage.goto(e2eWebOrigin(zone));
      await signIn(observerPage, reader);
      await openProject(observerPage, project);
      const observer = await openDiscussion(observerPage, agent, target);
      const observerClear = observer.composerGroup.getByRole("button", {
        name: label,
        exact: true,
      });
      await observerClear.click();

      await chat.composer.fill(oldInput);
      await chat.send.click();
      await expect(users.getByText(oldInput, { exact: true })).toBeVisible();
      await expect(chat.stop).toBeHidden();
      await expect(observer.timeline.getByText(oldInput, { exact: true })).toBeVisible();
      const staleDialog = confirmation(observerPage);
      await expect(staleDialog.getByRole("alert")).toContainText("讨论记录已更新");
      await expect(staleDialog.getByRole("button", { name: label, exact: true })).toBeDisabled();
      await staleDialog.getByRole("button", { name: "返回讨论", exact: true }).click();
      await expect(observer.timeline.getByText(oldInput, { exact: true })).toBeVisible();

      await chat.composer.press("ArrowUp");
      await expect(chat.composer).toHaveText(oldInput);
      await chat.composer.fill(draft);
      await clear.focus();
      await expect(page.getByRole("tooltip", { name: label })).toBeVisible();
      await clear.click();
      await confirmation(page).getByRole("button", { name: "取消", exact: true }).click();
      await expect(users.getByText(oldInput, { exact: true })).toBeVisible();
      await expect(chat.composer).toHaveText(draft);

      await observerClear.click();
      const reconfirm = staleDialog.getByRole("button", { name: label, exact: true });
      await expect(reconfirm).toBeEnabled();
      await reconfirm.click();
      await expect(staleDialog).toBeHidden();
      await expect(chat.timeline.getByText(guide, { exact: true })).toBeVisible();
      await expect(observer.timeline.getByText(guide, { exact: true })).toBeVisible();
      await expect(observer.timeline.getByText(oldInput, { exact: true })).toHaveCount(0);
      await expect(users).toHaveCount(0);
      await expect(clear).toBeDisabled();
      await expect(chat.composer).toHaveText(draft);
      await expect(review).toHaveText(reviewLabel);
      expect(await readFile(material, "utf8")).toBe(saved);

      await chat.back.click();
      await openDiscussion(page, agent, other);
      await expect(otherChat.timeline.getByText(otherInput, { exact: true })).toBeVisible();
      await otherChat.back.click();
      await openDiscussion(page, agent, target);
      await expect(chat.timeline.getByText(guide, { exact: true })).toBeVisible();
      await expect(chat.composer).toHaveText(draft);
      await page.reload();
      await expect(chat.timeline.getByText(guide, { exact: true })).toBeVisible();
      await expect(chat.composer).toBeEditable();
      await chat.composer.press("ArrowUp");
      await expect(chat.composer).toBeEmpty();

      await chat.composer.fill(freshPrompt);
      await chat.send.click();
      await expect(
        chat.timeline.getByText("已从新的对话上下文开始。", { exact: true }),
      ).toBeVisible({
        timeout: 30_000,
      });
      await expect(users).toHaveCount(1);
      await expect(users.getByText(freshPrompt, { exact: true })).toBeVisible();
      expect(await readFile(material, "utf8")).toBe(saved);
    } finally {
      await peer.close();
    }
  });
}
