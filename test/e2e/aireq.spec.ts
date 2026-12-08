import { randomUUID } from "node:crypto";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { holdAIReqReply } from "./aireq-delivery-transport.ts";
import { openProject } from "./aireq-discussion-browser.ts";
import { invalidateYunlongComments } from "./yunlong-edge-fixture.ts";

const projectName = "协作平台开发";
const developmentId = "IR20990101000001";
const developmentTitle = "按需求域筛选需求列表";
const completedTitle = "统一需求列表的空状态提示";
const analysisTitle = "明确需求延期的通知范围";

async function openProjectRequirements(page: Page, { signIn = true } = {}) {
  if (signIn) {
    await page.goto("/");
    await page.getByRole("textbox", { name: "工号", exact: true }).fill("a00000001");
    await page.getByRole("button", { name: "进入工作台", exact: true }).click();
  }
  await openProject(page, projectName);
}

function requirementButton(page: Page, title: string) {
  return page.getByRole("button", { name: `${title} · 查看需求详情`, exact: true });
}

async function openRequirementDetails(page: Page) {
  await requirementButton(page, developmentTitle).click();
  const details = page.getByRole("dialog", { name: developmentTitle, exact: true });
  await expect(
    details.locator('[data-slot="dialog-header"]').getByText(developmentId, { exact: true }),
  ).toBeVisible();
  return details;
}

test("工号入口在失焦或粘贴后提示格式，修正后可回车进入工作台", async ({ page, context }) => {
  await page.setViewportSize({ width: 1100, height: 700 });
  await page.goto("/");
  const field = page.getByRole("textbox", { name: "工号", exact: true });
  const enter = page.getByRole("button", { name: "进入工作台", exact: true });
  const formatError = page.getByRole("alert").filter({ hasText: "请输入 1 个小写字母和 8 位数字。" });

  await expect(field).toBeFocused();
  await expect(field).toHaveAccessibleDescription("1 个小写字母 + 8 位数字，无需密码。");
  await expect(enter).toBeDisabled();
  await field.press("x");
  await expect(enter).toBeDisabled();
  await expect(formatError).toHaveCount(0);
  await field.press("Tab");
  await expect(formatError).toBeVisible();
  await expect(field).toHaveAttribute("aria-invalid", "true");

  await field.clear();
  await expect(formatError).toHaveCount(0);
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.evaluate(() => navigator.clipboard.writeText("A00000001"));
  await field.press("ControlOrMeta+v");
  await expect(field).toHaveValue("A00000001");
  await expect(field).toBeFocused();
  await expect(formatError).toBeVisible();
  await expect(enter).toBeDisabled();

  await field.fill(" a00000001 ");
  await expect(formatError).toHaveCount(0);
  await expect(field).toHaveAttribute("aria-invalid", "false");
  await expect(enter).toBeEnabled();
  await field.press("Enter");
  await expect(page.getByRole("combobox", { name: "项目", exact: true })).toBeVisible();
});

test("打开指定 IR 并显示完整的 Markdown 描述", async ({ page }) => {
  await openProjectRequirements(page);
  const details = await openRequirementDetails(page);
  await expect(details.getByRole("heading", { name: developmentTitle, exact: true })).toBeVisible();

  const description = details.getByRole("region", { name: "描述", exact: true });
  const renderedDescription = description
    .getByRole("heading", { name: /^(背景|验收场景 \d+)$/ })
    .or(description.getByRole("paragraph"));
  const scenarioBody =
    "从项目总览进入需求列表，选择需求域并设置进展筛选。返回列表时，仍可查看筛选结果和打开过的需求。无匹配项时可以清空筛选条件，再次查看全部需求。";
  await expect(renderedDescription).toHaveText([
    "背景",
    "项目成员需要快速定位自己负责的需求。切换需求域后保留已选择的进展筛选。",
    ...Array.from({ length: 12 }, (_, index) => [`验收场景 ${index + 1}`, scenarioBody]).flat(),
  ]);
  const lastParagraph = renderedDescription.last();
  await lastParagraph.scrollIntoViewIfNeeded();
  await expect(lastParagraph).toBeInViewport();
});

test("切换进展筛选并清除以恢复需求列表", async ({ page }) => {
  await openProjectRequirements(page);
  const rowFor = (title: string) =>
    page.getByRole("row").filter({ has: requirementButton(page, title) });
  const development = rowFor(developmentTitle);
  const completed = rowFor(completedTitle);
  const analysis = rowFor(analysisTitle);
  for (const row of [development, completed, analysis]) await expect(row).toBeVisible();

  const filterInput = page.getByRole("combobox", { name: "搜索标题、编号或原文", exact: true });
  const filter = page.getByRole("dialog", { name: "添加筛选条件", exact: true });
  const progress = filter.getByRole("button", { name: "进展", exact: true });
  const developmentOption = filter.getByRole("checkbox", { name: "开发", exact: true });
  const completedOption = filter.getByRole("checkbox", { name: "完成", exact: true });
  const apply = filter.getByRole("button", { name: "确定", exact: true });

  await filterInput.press("ArrowDown");
  await progress.click();
  await developmentOption.check();
  await apply.click();
  await expect(development).toBeVisible();
  await expect(completed).toHaveCount(0);
  await expect(analysis).toHaveCount(0);

  await filterInput.press("ArrowDown");
  await progress.click();
  await developmentOption.uncheck();
  await completedOption.check();
  await apply.click();
  await expect(completed).toBeVisible();
  await expect(development).toHaveCount(0);
  await expect(analysis).toHaveCount(0);

  await page.getByRole("button", { name: "清除筛选", exact: true }).click();
  for (const row of [development, completed, analysis]) await expect(row).toBeVisible();
});

test("发表评论后刷新并重新打开同一 IR，评论仍只显示一次", async ({ page }) => {
  const body = `需求讨论：请保留已选择的进展筛选。${randomUUID()}`;
  await openProjectRequirements(page);
  const details = await openRequirementDetails(page);
  const comments = details.getByRole("region", { name: "评论", exact: true });
  await comments.getByRole("textbox", { name: "评论内容", exact: true }).fill(body);
  await comments.getByRole("button", { name: "发表评论", exact: true }).click();
  await expect(comments.getByText(body, { exact: true })).toBeVisible();

  await page.reload();
  await openProjectRequirements(page, { signIn: false });
  const reopened = await openRequirementDetails(page);
  const persistedComment = reopened
    .getByRole("region", { name: "评论", exact: true })
    .getByText(body, { exact: true });
  await expect(persistedComment).toHaveCount(1);
  await expect(persistedComment).toBeVisible();
});

test("普通评论禁止空白，限制一万字符，取消或确认删除分别保留或移除原评论", async ({ page }) => {
  await openProjectRequirements(page);
  const details = await openRequirementDetails(page);
  const comments = details.getByRole("region", { name: "评论", exact: true });
  const composer = comments.getByRole("textbox", { name: "评论内容", exact: true });
  const publish = comments.getByRole("button", { name: "发表评论", exact: true });
  await expect(comments.getByRole("button", { name: "将本需求正文发到云龙评论" })).toBeEnabled();
  await composer.fill(" \n   ");
  await expect(publish).toBeDisabled();

  const unique = `边界评论 ${randomUUID()}`;
  const end = "最后一行，保留。";
  const prefix = `${unique}\n\n`;
  const body = `${prefix}${"界".repeat(10_000 - prefix.length - 2 - end.length)}\n\n${end}`;
  await composer.clear();
  await composer.focus();
  await page.keyboard.insertText(`${body}这部分超过一万字符`);
  await expect(composer).toHaveValue(body);
  await publish.click();
  const posted = comments
    .getByRole("listitem")
    .filter({ has: page.getByText(unique, { exact: true }) });
  await expect(posted.getByText(end, { exact: true })).toBeVisible();
  const deleteComment = posted.getByRole("button", { name: /^删除评论 \d+$/ });
  const confirm = page.getByRole("alertdialog", { name: "删除评论？", exact: true });
  await deleteComment.click();
  await confirm.getByRole("button", { name: "取消", exact: true }).click();
  await expect(deleteComment).toBeFocused();
  await expect(posted.getByText(end, { exact: true })).toBeVisible();
  await deleteComment.click();
  await confirm.getByRole("button", { name: "确认删除", exact: true }).click();
  await expect(posted).toHaveCount(0);
  await expect(composer).toBeFocused();

  await page.reload();
  await openProjectRequirements(page, { signIn: false });
  const reopened = await openRequirementDetails(page);
  const reread = reopened.getByRole("region", { name: "评论", exact: true });
  await expect(reread.getByRole("button", { name: "将本需求正文发到云龙评论" })).toBeEnabled();
  await expect(reread.getByText(unique, { exact: true })).toHaveCount(0);
});

for (const operation of ["add", "delete"] as const) {
  test(`云龙评论${operation === "add" ? "新增" : "删除"}迟到回执不影响另一 IR 的评论与草稿`, async ({
    page,
  }) => {
    const gate = await holdAIReqReply(page, `requirementComments.${operation}`);
    await openProjectRequirements(page);
    const otherProject = "工作台开发";
    const otherTitle = operation === "delete" ? "展示最近访问的项目" : completedTitle;
    const projectPicker = page.getByRole("combobox", { name: "项目", exact: true });
    const chooseProject = async (name: string) => {
      await projectPicker.click();
      await page.getByRole("option", { name, exact: true }).click();
      await expect(projectPicker).toHaveText(name);
    };
    if (operation === "delete") {
      await chooseProject(otherProject);
      await expect(requirementButton(page, otherTitle)).toBeVisible();
      await chooseProject(projectName);
    }
    const aText = `范围 A：${randomUUID()}`;
    const bText = `范围 B：${randomUUID()}`;
    const documentAction = { name: "将本需求正文发到云龙评论", exact: true };
    const composer = { name: "评论内容", exact: true };
    const publish = { name: "发表评论", exact: true };
    const commentRegion = { name: "评论", exact: true };
    const failedRead =
      operation === "add"
        ? invalidateYunlongComments({ projectId: "gmockdev01", irId: developmentId })
        : undefined;
    let a: Locator;
    try {
      a = (await openRequirementDetails(page)).getByRole("region", commentRegion);
      await a.getByRole("textbox", composer).fill(aText);
      if (failedRead) {
        await expect(a.getByRole("alert")).toHaveText("云龙返回了无法读取的数据。");
        await expect(a.getByRole("button", publish)).toBeDisabled();
        await expect(a.getByRole("button", documentAction)).toBeHidden();
      }
    } finally {
      failedRead?.();
    }
    if (failedRead) {
      await a.getByRole("button", { name: "重新加载评论", exact: true }).click();
      await expect(a.getByRole("alert")).toBeHidden();
      await expect(a.getByRole("textbox", composer)).toHaveValue(aText);
    }
    await expect(a.getByRole("button", documentAction)).toBeEnabled();
    await a.getByRole("button", publish).click();
    if (operation === "delete") {
      const posted = a.getByRole("listitem").filter({ hasText: aText });
      await expect(posted).toBeVisible();
      await expect(a.getByRole("button", documentAction)).toBeEnabled();
      await posted.getByRole("button", { name: /^删除评论 \d+$/ }).click();
      await page
        .getByRole("alertdialog", { name: "删除评论？", exact: true })
        .getByRole("button", { name: "确认删除", exact: true })
        .click();
    }

    try {
      // The real CLI transaction has finished; only A's reply to this page is delayed.
      await gate.captured;
      if (operation === "add")
        await expect(a.getByRole("button", { name: "发布中…", exact: true })).toBeDisabled();
      else
        await expect(
          page.getByRole("alertdialog", { name: "删除评论？", exact: true }),
        ).toBeVisible();
      // The pending delete prompt is modal. Browser history can still navigate to another
      // project, which leaves A's detail without bypassing the disabled Cancel button.
      if (operation === "delete") {
        await page.goBack();
        await expect(projectPicker).toHaveText(otherProject);
      } else {
        await page.keyboard.press("Escape");
      }
      await expect(page.getByRole("dialog", { name: developmentTitle, exact: true })).toBeHidden();
      await requirementButton(page, otherTitle).click();
      const b = page
        .getByRole("dialog", { name: otherTitle, exact: true })
        .getByRole("region", commentRegion);
      await expect(b.getByRole("button", documentAction)).toBeEnabled();
      await b.getByRole("textbox", composer).fill(bText);
      await expect(b.getByText(aText, { exact: true })).toHaveCount(0);
      gate.release();
      await expect(b.getByRole("textbox", composer)).toHaveValue(bText);
      await b.getByRole("button", publish).click();
      await expect(b.getByText(bText, { exact: true })).toHaveCount(1);
      await expect(b.getByText(aText, { exact: true })).toHaveCount(0);
      await expect(b.getByText("评论已删除。", { exact: true })).toHaveCount(0);
      await page.keyboard.press("Escape");
      if (operation === "delete") await chooseProject(projectName);

      const rereadA = (await openRequirementDetails(page)).getByRole("region", commentRegion);
      await expect(rereadA.getByRole("button", documentAction)).toBeEnabled();
      await expect(rereadA.getByText(aText, { exact: true })).toHaveCount(
        operation === "add" ? 1 : 0,
      );
      await expect(rereadA.getByText(bText, { exact: true })).toHaveCount(0);
    } finally {
      gate.release();
    }
  });
}
