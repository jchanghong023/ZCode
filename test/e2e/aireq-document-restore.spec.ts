import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { e2eWebOrigin } from "./runtime.ts";
import { expect, test, type Page } from "@playwright/test";
import {
  configureDiscussionWorkspace,
  discussionControls,
  discussionWorkDirectory,
  openDiscussion,
  openProject,
  prepareRedRequirementBasis,
  redAdministrator,
  showAllProjectRequirements,
  signIn,
} from "./aireq-discussion-browser.ts";

const project = "协作平台开发";
const ir = { id: "IR20990101000002", title: "统一需求列表的空状态提示" };
const otherIr = { id: "IR20990101000003", title: "明确需求延期的通知范围" };
const firstHeading = "时序违例汇总初版";
const secondHeading = "按工艺角汇总时序违例";
const stoppedHeading = "取消验收暂存正文";
const stopPrompt = "AIReq E2E stage material then wait: cancel";
const waitingForCompletion = "文件已写入，正在等待当前回合结束。";
const requirementPath = `docs/areq/${ir.id}/requirements.md`;

function documentPane(page: Page) {
  return page.getByRole("region", { name: "需求文档", exact: true });
}

function restoreRegion(page: Page) {
  return documentPane(page).getByRole("region", { name: "人工核对与恢复", exact: true });
}

function restoreTrigger(page: Page) {
  return documentPane(page).getByRole("button", { name: "对照旧版并恢复", exact: true });
}

async function openWorkbench(page: Page, target = ir) {
  await page.setViewportSize({ width: 1100, height: 700 });
  await page.goto("/");
  await signIn(page, redAdministrator);
  await configureDiscussionWorkspace(page, "yellow", project);
  await openProject(page, project);
  await openDiscussion(page, "需求", target);
}

async function writeDocument(page: Page, prompt: string, heading: string, stop: boolean) {
  const chat = discussionControls(page, "需求");
  await chat.composer.fill(prompt);
  await chat.send.click();
  if (stop) {
    // 真实写入后模型仍在生成时才停止，留下可核对的写入基线。
    const turn = chat.timeline.locator('[data-v4-running-live-tail="true"]').filter({ hasText: prompt });
    const arrivedText = turn.getByText(waitingForCompletion, { exact: true });
    await expect(arrivedText).toBeVisible({ timeout: 30_000 });
    const columnWidth = await arrivedText.evaluate((element) =>
      element.closest<HTMLElement>('[class~="@container/conversation"]')?.clientWidth,
    );
    expect(columnWidth).toBeLessThanOrEqual(767);
    await expect(arrivedText.locator("[data-zcode-reveal]")).toHaveCount(0);
    await expect(chat.stop).toBeEnabled();
    await chat.stop.click();
    await expect(chat.stop).toBeHidden();
    // 重开页面让工作流投影带上本次实际写入和停止后的恢复证据。
    await page.reload();
  }
  await expect(
    documentPane(page).getByRole("heading", { name: heading, exact: true }),
  ).toBeVisible({ timeout: 30_000 });
  await expect(chat.stop).toBeHidden();
}

// 同一 IR 可能已由前置红区用例定版；按当前草稿版本确认，不假定必为 V1。
async function confirmVersion(page: Page) {
  const check = documentPane(page).getByRole("region", { name: "定版核对", exact: true });
  await check.getByRole("button", { name: "检查定版条件", exact: true }).click();
  const status = check.getByRole("status");
  await expect(status).toHaveText(/^需求 V\d+ · 1 个文件$/u);
  const version = Number(/V(\d+)/u.exec(await status.innerText())![1]);
  const confirm = check.getByRole("button", {
    name: `确认需求 V${version} 定版（1 个文件）`,
    exact: true,
  });
  await expect(confirm).toBeEnabled();
  await confirm.click();
  await expect(documentPane(page).getByText("确认人 00000000", { exact: true })).toBeVisible();
  return version;
}

async function chooseVersion(page: Page, version: number) {
  await restoreRegion(page).getByTestId("restore-version-select").click();
  await page.getByRole("option", { name: `V${version} · 已定版`, exact: true }).click();
}

test("黄区人工核对：取消不写入、选择历史版本恢复后重读且不自动定版，聊天工具卡不提供撤销", async ({
  page,
}) => {
  test.setTimeout(180_000);
  await openWorkbench(page);
  await writeDocument(page, "请保存第一版需求。 E2E material review-v1", firstHeading, false);
  // 正常成功回合不产生写入基线，不显示恢复入口。
  await expect(restoreTrigger(page)).toHaveCount(0);
  const firstVersion = await confirmVersion(page);
  await writeDocument(
    page,
    "请按工艺角更新已定版需求。 E2E material review-v2",
    secondHeading,
    false,
  );
  await expect(restoreTrigger(page)).toHaveCount(0);
  await confirmVersion(page);
  await writeDocument(page, stopPrompt, stoppedHeading, true);

  const docs = documentPane(page);
  const trigger = restoreTrigger(page);
  await expect(trigger).toBeVisible();

  // 取消只收起核对区，文件保持停止时的实际写入。
  await trigger.click();
  const restore = restoreRegion(page);
  await expect(restore).toBeVisible();
  await expect(restore.getByTestId("restore-target")).toContainText(requirementPath);
  await expect(restore.getByTestId("restore-current")).toContainText(stoppedHeading);
  await expect(restore.getByTestId("restore-historical")).toContainText(secondHeading);
  await restore.getByTestId("restore-cancel").click();
  await expect(restore).toBeHidden();
  await expect(trigger).toBeFocused();
  await expect(docs.getByRole("heading", { name: stoppedHeading, exact: true })).toBeVisible();

  // 聊天工具卡只读：时间线不出现恢复／撤销入口。
  const chat = discussionControls(page, "需求");
  await expect(chat.timeline.getByRole("button", { name: /恢复|撤销|还原/ })).toHaveCount(0);

  // 切换历史版本时对照正文随版本变化。
  await trigger.click();
  await chooseVersion(page, firstVersion);
  await expect(restore.getByTestId("restore-historical")).toContainText(firstHeading);
  await restore.getByTestId("restore-cancel").click();
  await expect(trigger).toBeFocused();

  // 换目标后旧核对与旧确认都不保留。
  await trigger.click();
  await expect(restore).toBeVisible();
  await chat.back.click();
  await expect(restore).toHaveCount(0);
  await showAllProjectRequirements(page);
  await openDiscussion(page, "需求", otherIr);
  await expect(restore).toHaveCount(0);
  await discussionControls(page, "需求").back.click();
  await openDiscussion(page, "需求", ir);
  await expect(restore).toHaveCount(0);
  await expect(restoreTrigger(page)).toBeVisible();

  // 显式确认后重读旧版正文；恢复不改写定版历史，也不自动定版。
  await restoreTrigger(page).click();
  await chooseVersion(page, firstVersion);
  await restore.getByTestId("restore-submit").click();
  const confirm = page.getByRole("alertdialog", { name: "确认恢复旧版？", exact: true });
  await expect(confirm).toBeVisible();
  await expect(confirm).toContainText("不会修改定版历史，也不会自动定版");
  await confirm.getByTestId("restore-confirm").click();
  await expect(restore).toBeHidden();
  await expect(docs.getByRole("status").filter({ hasText: "已恢复" })).toBeVisible();
  await expect(docs.getByRole("heading", { name: firstHeading, exact: true })).toBeVisible();
  await expect(docs.getByText(/确认人/)).toHaveCount(0);
});

test("停止后到确认期间文件另有修改：提示重新核对且不允许恢复", async ({ page }) => {
  test.setTimeout(120_000);
  await openWorkbench(page, otherIr);
  await writeDocument(page, "请保存第一版需求。 E2E material review-v1", firstHeading, false);
  // 普通成功回合没有基线，即使文件已保存也不提供恢复入口。
  await expect(restoreTrigger(page)).toHaveCount(0);
  await confirmVersion(page);
  await writeDocument(page, stopPrompt, stoppedHeading, true);

  const native = join(
    discussionWorkDirectory("yellow", project),
    "docs",
    "areq",
    otherIr.id,
    "requirements.md",
  );
  await writeFile(native, "# 期间另有修改\n\n## 范围\n\n后续成果应保留。\n");
  await discussionControls(page, "需求").back.click();
  await openDiscussion(page, "需求", otherIr);

  await expect(restoreTrigger(page)).toBeVisible();
  await restoreTrigger(page).click();
  const restore = restoreRegion(page);
  await expect(restore.getByTestId("restore-current")).toContainText("期间另有修改");
  await expect(restore.getByText("文件已有后续修改，请重新核对。", { exact: true })).toBeVisible();
  await expect(restore.getByTestId("restore-submit")).toBeDisabled();

  // 新目录的文件即使是同一 IR 的草稿，也不能使用上一目录的恢复凭据。
  const next = discussionWorkDirectory("yellow", `${project}-restore-switch`);
  const nextFile = join(next, "docs", "areq", otherIr.id, "requirements.md");
  await mkdir(dirname(nextFile), { recursive: true });
  await writeFile(nextFile, "# 新目录的草稿\n");
  await discussionControls(page, "需求").back.click();
  try {
    await configureDiscussionWorkspace(page, "yellow", project, next);
    await page.goto("/");
    await openProject(page, project);
    await openDiscussion(page, "需求", otherIr);
    await expect(documentPane(page).getByRole("heading", { name: "新目录的草稿" })).toBeVisible();
    await expect(restoreTrigger(page)).toHaveCount(0);
  } finally {
    await page.goto("/");
    await configureDiscussionWorkspace(page, "yellow", project);
  }
});

test("家庭红区保存黄区工作目录会被拒绝，黄区草稿保持原样", async ({ page }) => {
  test.setTimeout(120_000);
  await openWorkbench(page);
  const work = discussionWorkDirectory("yellow", project);
  const file = join(work, requirementPath);
  await mkdir(dirname(file), { recursive: true });
  const draft = "# 黄区独立草稿\n";
  await writeFile(file, draft);
  await page.goto(e2eWebOrigin("red"));
  await signIn(page, redAdministrator);
  await prepareRedRequirementBasis(page, project, []);
  await page.getByRole("button", { name: "设置", exact: true }).click();
  const settings = page.getByTestId("aireq-settings");
  await settings.getByRole("button", { name: "项目配置", exact: true }).click();
  await settings.getByRole("textbox", { name: "搜索项目", exact: true }).fill(project);
  const card = settings.getByRole("article").filter({ has: page.getByRole("heading", { name: project, exact: true }) });
  await card.getByRole("button", { name: "编辑配置", exact: true }).click();
  const form = page.getByRole("dialog", { name: "编辑项目配置", exact: true });
  await form.getByRole("textbox", { name: "工作目录", exact: true }).fill(work);
  await form.getByRole("button", { name: "保存配置", exact: true }).click();
  await expect(form.getByRole("alert")).toContainText("另一区");
  expect(await readFile(file, "utf8")).toBe(draft);
});
