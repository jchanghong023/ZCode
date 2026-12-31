import { confirmRedZoneSync } from "./aireq-discussion-browser.ts";
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { holdAIReqReply } from "./aireq-delivery-transport.ts";
import { holdAIReqReply as holdNavigationReply } from "./aireq-navigation-transport.ts";
import {
  openProject,
  openProjectRoles,
  pickDirectoryPerson,
  redAdministrator,
  signIn,
} from "./aireq-discussion-browser.ts";
import { fixtureEmployeeNumber } from "../anonymous-allowlist.ts";
import { invalidateYunlongComments } from "./yunlong-edge-fixture.ts";
import { e2ePaths, e2eWebOrigin } from "./runtime.ts";

const projectName = "协作平台开发";
const developmentId = "IR20990101000001";
const developmentTitle = "按需求域筛选需求列表";
const completedTitle = "统一需求列表的空状态提示";
const analysisTitle = "明确需求延期的通知范围";

async function openProjectRequirements(page: Page, { signIn = true } = {}) {
  if (signIn) {
    await page.goto("/");
    await page.getByRole("textbox", { name: "账号", exact: true }).fill("a00000001");
    await page.getByRole("button", { name: "进入工作台", exact: true }).click();
  }
  await openProject(page, projectName);
}

function requirementButton(page: Page, title: string) {
  return page.getByRole("button", { name: `${title} · 查看需求详情`, exact: true });
}

async function openRequirementDetails(
  page: Page,
  { id, title } = { id: developmentId, title: developmentTitle },
) {
  await requirementButton(page, title).click();
  const details = page.getByRole("dialog", { name: title, exact: true });
  await expect(
    details.locator('[data-slot="dialog-header"]').getByText(id, { exact: true }),
  ).toBeVisible();
  return details;
}

for (const recovery of ["更多操作重读", "完整编辑器读取"] as const) {
  test(`首次读取快捷字段失败后可通过${recovery}恢复`, async ({ page }) => {
    const hold = await holdNavigationReply(page);
    const firstRead = hold(
      "requirements.editableFields",
      (args) => Array.isArray(args) && args[0]?.irId === developmentId,
    );
    await page.goto("/");
    await signIn(page, redAdministrator);
    await openProjectRequirements(page, { signIn: false });
    const row = page.getByRole("row").filter({ has: requirementButton(page, developmentTitle) });
    const progress = row.getByRole("combobox", { name: "编辑进展", exact: true });
    await row.scrollIntoViewIfNeeded();
    (await firstRead).fail();

    const menu = row.getByRole("button", {
      name: `更多操作 · ${developmentTitle}`,
      exact: true,
    });
    const reload = page.getByRole("button", { name: "重新读取快捷编辑字段", exact: true });
    await menu.click();
    await expect(reload).toBeVisible();
    await expect(progress).toHaveCount(0);
    if (recovery === "更多操作重读") {
      await reload.click();
    } else {
      await page.getByRole("button", { name: "编辑字段", exact: true }).click();
      const editor = page.getByRole("region", {
        name: `编辑字段 · ${developmentTitle}`,
        exact: true,
      });
      await expect(editor.getByRole("button", { name: "编辑进展", exact: true })).toBeVisible();
      await editor.getByRole("button", { name: "收起字段编辑", exact: true }).click();
    }
    await progress.click();
    await expect(page.getByRole("listbox").getByText("选择后立即保存到云龙")).toBeVisible();
    await expect(page.getByRole("option", { name: "完成", exact: true })).toBeVisible();
    await page.keyboard.press("Escape");
    await menu.click();
    await expect(reload).toHaveCount(0);
  });
}

const historyTester = "a00000009";
const testWithFreshHistory = test.extend<{
  historyFixture: {
    edited: { id: string; title: string };
    other: { id: string; title: string };
    updateOutsidePage: (...args: string[]) => void;
  };
}>({
  historyFixture: async ({ page }, provideHistoryFixture) => {
    const cli = fileURLToPath(new URL("../../scripts/mock-clouddragon/cli.mjs", import.meta.url));
    const offlineIr = (...args: string[]) =>
      execFileSync(process.execPath, [cli, "ir", ...args, "--project", "gmockdev01"], {
        encoding: "utf8",
        env: { ...process.env, ZCODE_CLOUDDRAGON_MOCK_DB: e2ePaths("yellow").cloudDragonDb },
      });
    const ids: string[] = [];
    const readIrField = (key: "business_no" | "domain", ...args: string[]) => {
      const reply: unknown = JSON.parse(offlineIr(...args));
      const data = reply && typeof reply === "object" && "data" in reply ? reply.data : null;
      const value = data && typeof data === "object" && key in data ? Reflect.get(data, key) : null;
      if (typeof value !== "string") {
        throw new Error(`离线云龙 ir ${args[0]} 未返回 ${key}。`);
      }
      return value;
    };
    const create = (title: string, ...args: string[]) => {
      const id = readIrField("business_no", "create", "--domain", "900001", "--name", title, ...args);
      ids.push(id);
      return { id, title };
    };
    try {
      // 目录样例 IR 会被其他用例定版；用新 IR 才能独立核对空历史与精确的新增记录。
      const description = Array.from(
        { length: 12 },
        (_, index) =>
          `### 验收场景 ${index + 1}\n\n打开原始需求后切换到操作历史，再返回同一段需求说明。`,
      ).join("\n\n");
      const edited = create(
        "字段与操作历史验收",
        "--description",
        description,
        "--priority",
        "高",
        "--current-owner",
        "a00000003",
      );
      offlineIr("update", edited.id, "--process", "开发");
      offlineIr("update", edited.id, "--field", "pi=101", "--field", "estimatedWorkloadManday=3");
      const other = create("无操作历史的验收需求");
      await page.goto("/");
      await signIn(page, historyTester);
      await provideHistoryFixture({
        edited,
        other,
        updateOutsidePage: (...args) => {
          offlineIr("update", edited.id, ...args);
        },
      });
    } finally {
      // 用例会迁移需求空间，删除必须使用此时的实际需求域。
      for (const id of ids) offlineIr("delete", id, "--domain", readIrField("domain", "show", id));
    }
  },
});

testWithFreshHistory("IR 字段可从表格和详情编辑并回读，外部变更与未确认均如实显示", async ({
  page,
  browser,
  baseURL,
  historyFixture: { edited, other, updateOutsidePage },
}) => {
  test.setTimeout(90_000);
  const tester = historyTester;
  await openProjectRequirements(page, { signIn: false });
  await page.getByRole("button", { name: "刷新项目", exact: true }).click();
  await expect(page.getByText("已更新项目和需求。", { exact: true })).toBeVisible();
  const row = page.getByRole("row").filter({ has: requirementButton(page, edited.title) });
  const status = row.getByRole("combobox", { name: "编辑进展", exact: true });
  const rowMenu = row.getByRole("button", { name: `更多操作 · ${edited.title}`, exact: true });
  const instantSaveHint = "选择后立即保存到云龙";
  const existingRelatedPerson = { account: "a00000005", name: "演示关联人员" };
  const readonlyDetails = await openRequirementDetails(page, edited);
  await expect(readonlyDetails.getByRole("button", { name: "编辑字段", exact: true })).toHaveCount(
    0,
  );
  await expect(readonlyDetails.getByRole("complementary", { name: "需求信息" })).toBeVisible();
  const history = page.getByRole("region", { name: "操作历史", exact: true });
  const historyButton = page.getByRole("button", { name: "操作历史", exact: true });
  await expect(page.getByRole("tab", { name: "操作历史", exact: true })).toHaveCount(0);
  await expect(history).toHaveCount(0);
  const descriptionScroller = readonlyDetails.getByRole("region", {
    name: "描述和评论",
    exact: true,
  });
  const initialScroll = await descriptionScroller.evaluate((element) => {
    element.scrollTop = 180;
    return element.scrollTop;
  });
  expect(initialScroll).toBeGreaterThan(0);
  // 只比较入场动效结束后，切换描述和历史时的实际布局。
  await readonlyDetails.evaluate(async (element) => {
    await Promise.all(element.getAnimations().map(({ finished }) => finished));
  });
  const dialogBounds = await readonlyDetails.boundingBox();
  const header = readonlyDetails.locator('[data-slot="dialog-header"]');
  const headerBounds = await header.boundingBox();
  await historyButton.press("Enter");
  await expect(historyButton).toBeFocused();
  await expect(historyButton).toHaveAttribute("aria-pressed", "true");
  await expect(
    readonlyDetails.getByRole("heading", { name: edited.title, exact: true }),
  ).toBeVisible();
  await expect(readonlyDetails.getByRole("button", { name: "关闭", exact: true })).toBeVisible();
  await expect(
    readonlyDetails.getByRole("button", { name: "返回需求详情", exact: true }),
  ).toHaveCount(0);
  await expect.poll(() => readonlyDetails.boundingBox()).toEqual(dialogBounds);
  await expect.poll(() => header.boundingBox()).toEqual(headerBounds);
  await expect(history.getByText("暂无平台操作记录", { exact: true })).toBeVisible();
  await expect(descriptionScroller).toHaveCount(0);
  await expect(
    readonlyDetails.getByRole("complementary", { name: "需求信息", exact: true }),
  ).toHaveCount(0);
  await historyButton.click();
  await expect(historyButton).toHaveAttribute("aria-pressed", "false");
  await expect
    .poll(() => descriptionScroller.evaluate((element) => element.scrollTop))
    .toBe(initialScroll);
  await historyButton.click();
  await readonlyDetails.getByRole("button", { name: "跳至描述", exact: true }).click();
  await expect(history).toHaveCount(0);
  await expect(readonlyDetails.getByRole("region", { name: "描述", exact: true })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(status).toHaveCount(0);
  await rowMenu.click();
  await expect(page.getByRole("button", { name: "编辑字段", exact: true })).toHaveCount(0);
  await page.keyboard.press("Escape");

  // 同源账号跨标签共享；管理员必须是独立 context，换号不能同步测试员的身份。
  const administratorContext = await browser.newContext({ baseURL, locale: "zh-CN" });
  const administrator = await administratorContext.newPage();
  const openTestRoles = async () => {
    await openProjectRoles(administrator);
    await administrator.getByRole("combobox", { name: "项目", exact: true }).click();
    await administrator.getByRole("option", { name: projectName, exact: true }).click();
  };
  await administrator.goto("/");
  await signIn(administrator, redAdministrator);
  await openTestRoles();
  const testing = administrator.getByRole("table", { name: "测试名单", exact: true });
  await administrator.getByRole("button", { name: "添加测试成员", exact: true }).click();
  await pickDirectoryPerson(
    administrator,
    testing.getByRole("button", { name: "选择成员", exact: true }),
    tester,
  );
  await testing.getByRole("button", { name: "确认添加", exact: true }).click();
  const removeTester = testing.getByRole("button", {
    name: `从测试名单删除 ${fixtureEmployeeNumber(tester)}`,
    exact: true,
  });

  try {
    updateOutsidePage("--field-json", `relatedOwner=${JSON.stringify([existingRelatedPerson])}`);
    await expect(status).toHaveText("开发");
    await expect(status).toHaveAccessibleDescription(instantSaveHint);
    await status.press("Enter");
    await expect(
      page.getByRole("listbox").getByText(instantSaveHint, { exact: true }),
    ).toBeVisible();
    await expect(page.getByRole("option", { name: "完成", exact: true })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(status).toBeFocused();
    await expect(status).toHaveText("开发");
    await status.click();
    await page.getByRole("option", { name: "测试", exact: true }).click();
    await expect(page.getByText("已将进展保存为「测试」", { exact: true })).toBeVisible();
    await expect(status).toHaveText("测试");

    await page.getByRole("button", { name: "列配置", exact: true }).click();
    const columnDialog = page.getByRole("dialog", { name: "列配置", exact: true });
    await columnDialog.getByRole("searchbox", { name: "搜索字段", exact: true }).fill("优先级");
    await columnDialog.getByRole("checkbox", { name: "优先级", exact: true }).check();
    await columnDialog.getByRole("searchbox", { name: "搜索字段", exact: true }).fill("分解状态");
    await columnDialog.getByRole("checkbox", { name: "分解状态", exact: true }).check();
    await expect(columnDialog.getByText("正在保存列配置…", { exact: true })).toBeHidden();
    await page.keyboard.press("Escape");
    const priority = row.getByRole("combobox", { name: "编辑优先级", exact: true });
    await expect(priority).toHaveText("高");
    await expect(page.getByRole("columnheader").filter({ hasText: "分解状态" })).toHaveCount(1);
    await expect(row.getByRole("button", { name: "编辑分解状态", exact: true })).toHaveCount(0);
    await priority.click();
    await expect(
      page.getByRole("listbox").getByText(instantSaveHint, { exact: true }),
    ).toBeVisible();
    await page.getByRole("option", { name: "低", exact: true }).click();
    await expect(page.getByText("已将优先级保存为「低」", { exact: true })).toBeVisible();
    await expect(priority).toHaveText("低");

    const ownerCell = row.getByRole("button", { name: "编辑当前责任人", exact: true });
    await ownerCell.click();
    const ownerEditor = page.getByRole("dialog", { name: "编辑当前责任人", exact: true });
    await ownerEditor.getByRole("button", { name: "当前责任人", exact: true }).click();
    const ownerSearch = page.getByRole("combobox", { name: "搜索人员", exact: true });
    await expect(ownerSearch).toHaveAccessibleDescription(
      "可用 8 位数字或 wx 加 7 位数字搜索工号。",
    );
    await ownerSearch.fill("00000008");
    await page
      .getByRole("option")
      .filter({ has: page.getByText("00000008", { exact: true }) })
      .click();
    await ownerEditor.getByRole("button", { name: "保存", exact: true }).click();
    await expect(ownerEditor).toBeHidden();
    await expect(ownerCell).toHaveText("00000008");

    await rowMenu.click();
    await page.getByRole("button", { name: "编辑字段", exact: true }).click();
    const tableEditor = page.getByRole("region", {
      name: `编辑字段 · ${edited.title}`,
      exact: true,
    });
    const fieldSearch = tableEditor.getByRole("textbox", { name: "搜索字段" });
    await fieldSearch.fill("mkscustfield1");
    await expect(tableEditor.getByText("没有匹配字段。")).toBeVisible();
    await fieldSearch.fill("微服务");
    const serviceDraft = tableEditor.getByRole("textbox", { name: "微服务", exact: true });
    await tableEditor.getByRole("button", { name: "编辑微服务", exact: true }).click();
    await serviceDraft.fill("待保存微服务");
    await tableEditor.getByText("高级格式", { exact: true }).click();
    await tableEditor.getByRole("button", { name: "JSON", exact: true }).click();
    await expect(serviceDraft).toHaveValue('"待保存微服务"');
    // JSON 编辑框要在指针进入前就能与填充色区分，并像同页的普通输入框一样提示悬停。
    const border = () => serviceDraft.evaluate((el) => getComputedStyle(el).borderTopColor);
    await fieldSearch.hover();
    const fill = await serviceDraft.evaluate((el) => getComputedStyle(el).backgroundColor);
    await expect.poll(border).not.toBe(fill);
    const restingBorder = await border();
    await serviceDraft.hover();
    await expect.poll(border).not.toBe(restingBorder);
    await tableEditor.getByRole("button", { name: "JSON", exact: true }).click();
    await expect(serviceDraft).toHaveValue("待保存微服务");
    // 非法 JSON 只是尚未格式化的文本，切回文本时要保留输入而不是拒绝切换。
    await tableEditor.getByRole("button", { name: "JSON", exact: true }).click();
    await serviceDraft.fill("非法 JSON 文本");
    await tableEditor.getByRole("button", { name: "JSON", exact: true }).click();
    await expect(serviceDraft).toHaveValue("非法 JSON 文本");
    await serviceDraft.fill("待保存微服务");
    await fieldSearch.fill("PI");
    await tableEditor.getByRole("button", { name: "编辑PI", exact: true }).click();
    await fieldSearch.fill("微服务");
    await tableEditor.getByRole("button", { name: "编辑微服务", exact: true }).click();
    await expect(serviceDraft).toHaveValue("待保存微服务");
    await tableEditor.getByRole("button", { name: "收起字段编辑", exact: true }).click();
    await expect(rowMenu).toBeFocused();

    const detail = await openRequirementDetails(page, edited);
    const fieldsPanel = detail.getByRole("complementary", { name: "需求信息", exact: true });
    const editDetails = fieldsPanel.getByRole("button", { name: "编辑字段", exact: true });
    await expect(editDetails).toBeVisible();
    await expect(
      detail.locator('[data-slot="dialog-header"]').getByRole("button", { name: "编辑字段" }),
    ).toHaveCount(0);
    const descriptionPanel = detail.getByRole("region", { name: "描述和评论", exact: true });
    expect((await fieldsPanel.boundingBox())!.x).toBeGreaterThan(
      (await descriptionPanel.boundingBox())!.x,
    );
    const operations = history.locator("ol > li");
    await historyButton.press("Enter");
    await expect(historyButton).toBeFocused();
    await expect(editDetails).toBeHidden();
    await expect(operations).toHaveCount(3);
    const statusOperation = operations.last();
    await expect(statusOperation).toContainText("属性编辑");
    await expect(statusOperation).toContainText(`测试成员 9 ${fixtureEmployeeNumber(tester)}`);
    await expect(statusOperation).toContainText("开发 → 测试");
    await expect(statusOperation.locator("time")).toHaveAttribute("datetime", /^\d{4}-/);
    await expect(history).not.toContainText("演示关联人员");
    await historyButton.click();
    await expect(historyButton).toHaveAttribute("aria-pressed", "false");
    await editDetails.press("Enter");
    const detailEditor = detail.getByRole("complementary", { name: "编辑字段", exact: true });
    await expect(detailEditor.getByRole("textbox", { name: "搜索字段" })).toBeFocused();
    await expect(
      detailEditor.getByRole("heading", { name: "责任分工", exact: true }),
    ).toBeVisible();
    await expect(detailEditor.locator("dt")).toContainText([
      "需求空间",
      "PI",
      "迭代",
      "预估工作量",
      "卷积工作量",
      "进展",
      "优先级",
    ]);
    await expect(
      detailEditor.getByRole("button", { name: "编辑卷积工作量", exact: true }),
    ).toHaveCount(0);
    await expect(detailEditor.getByRole("button", { name: "编辑进展", exact: true })).toHaveText(
      "测试",
    );
    await detailEditor.getByRole("button", { name: "编辑预估工作量", exact: true }).click();
    await detailEditor.getByRole("textbox", { name: "预估工作量", exact: true }).fill("[]");
    await detailEditor.getByRole("button", { name: "保存", exact: true }).click();
    await expect(detailEditor.getByRole("alert")).toHaveText("请输入数字，例如 2.5。");
    await detailEditor.getByRole("button", { name: "放弃草稿", exact: true }).click();
    await expect(
      detailEditor.getByRole("button", { name: "编辑当前责任人", exact: true }),
    ).toHaveText("00000008");
    await detailEditor.getByRole("textbox", { name: "搜索字段" }).fill("关联责任人");
    const related = detailEditor.getByRole("button", { name: "编辑关联责任人", exact: true });
    await related.click();
    const peoplePicker = detailEditor.getByRole("button", { name: "关联责任人", exact: true });
    await pickDirectoryPerson(page, peoplePicker, "a00000008");
    await page.keyboard.press("Escape");
    await detailEditor.getByRole("button", { name: "保存", exact: true }).click();
    await expect(related).toHaveText(
      JSON.stringify([{ ...existingRelatedPerson, account: "00000005" }, "00000008"]),
    );
    await related.click();
    await peoplePicker.click();
    await page.getByRole("option").filter({ hasText: "演示关联人员" }).click();
    await page.keyboard.press("Escape");
    await detailEditor.getByRole("button", { name: "保存", exact: true }).click();
    await expect(related).toHaveText('["00000008"]');
    await detailEditor.getByRole("textbox", { name: "搜索字段" }).fill("");
    await detailEditor.getByRole("button", { name: "编辑微服务", exact: true }).click();
    const serviceValue = detailEditor.getByRole("textbox", { name: "微服务", exact: true });
    await expect(serviceValue).toHaveValue("待保存微服务");
    updateOutsidePage("--field", "serviceName=另一处的修改");
    await detailEditor.getByRole("button", { name: "保存", exact: true }).click();
    await expect(detailEditor.getByRole("alert")).toHaveText("云龙中的值已变化，已保留你的草稿。");
    const comparison = detailEditor.locator('dl[aria-label="比较云龙值与草稿"]');
    await expect(comparison).toContainText("云龙当前值另一处的修改");
    await expect(comparison).toContainText("你填写的值待保存微服务");
    await expect(serviceValue).toHaveValue("待保存微服务");
    await historyButton.click();
    await expect(operations).toHaveCount(5);
    await expect(history).not.toContainText("另一处的修改");
    await historyButton.click();
    await expect(serviceValue).toHaveValue("待保存微服务");
    await detailEditor.getByRole("button", { name: "重试保存", exact: true }).click();
    await expect(detailEditor.getByRole("button", { name: "编辑微服务", exact: true })).toHaveText(
      "待保存微服务",
    );

    await detailEditor.getByRole("button", { name: "编辑需求开发跟踪状态", exact: true }).click();
    await detailEditor.getByRole("combobox", { name: "需求开发跟踪状态", exact: true }).click();
    await page.getByRole("option", { name: "开发进行中", exact: true }).click();
    await detailEditor.getByRole("button", { name: "保存", exact: true }).click();
    await expect(detailEditor.getByRole("alert")).toHaveText(
      "云龙未确认本次修改，已保留你的草稿。",
    );
    await expect(comparison).toContainText("你填写的值开发进行中");
    await historyButton.click();
    await expect(operations).toHaveCount(6);
    await expect(operations.first()).toContainText("另一处的修改 → 待保存微服务");
    await historyButton.click();
    await detailEditor.getByRole("button", { name: "采用当前值", exact: true }).click();

    await detailEditor.getByRole("button", { name: "返回需求信息", exact: true }).click();
    await expect(editDetails).toBeFocused();
    await editDetails.click();

    await detailEditor.getByRole("button", { name: "编辑优先级", exact: true }).click();
    await expect(detailEditor.getByRole("combobox", { name: "优先级", exact: true })).toHaveText(
      "低",
    );
    await detailEditor.getByRole("combobox", { name: "优先级", exact: true }).click();
    await page.getByRole("option", { name: "中", exact: true }).click();
    await detailEditor.getByRole("button", { name: "保存", exact: true }).click();
    await expect(detailEditor.getByText("优先级已保存到云龙。", { exact: true })).toBeVisible();

    const commentDraft = detail.getByRole("textbox", { name: "评论内容", exact: true });
    await commentDraft.fill("换需求空间时保留的未发评论");
    await detailEditor.getByRole("button", { name: "编辑需求空间", exact: true }).click();
    await detailEditor.getByRole("combobox", { name: "需求空间", exact: true }).click();
    await page.getByRole("option", { name: "时序分析", exact: true }).click();
    await detailEditor.getByRole("button", { name: "保存", exact: true }).click();
    await expect(
      detailEditor.getByRole("button", { name: "编辑需求空间", exact: true }),
    ).toHaveText("时序分析");
    await expect(commentDraft).toHaveValue("换需求空间时保留的未发评论");
    await page.reload();
    await openProjectRequirements(page, { signIn: false });
    await expect(status).toHaveText("测试");
    await expect(priority).toHaveText("中");
    const persisted = await openRequirementDetails(page, edited);
    await expect(persisted.getByRole("complementary", { name: "需求信息" })).toContainText("中");
    await historyButton.click();
    await expect(operations).toHaveCount(8);
    await expect(operations.nth(1)).toContainText("低 → 中");
    await historyButton.click();
    await page.setViewportSize({ width: 1100, height: 700 });
    const longValue = "演示微服务负责把虚构的需求状态和交付检查结果汇总到同一份摘要。".repeat(5);
    await persisted.getByRole("button", { name: "编辑字段", exact: true }).click();
    const persistedEditor = persisted.getByRole("complementary", { name: "编辑字段", exact: true });
    await persistedEditor.getByRole("textbox", { name: "搜索字段" }).fill("微服务");
    await persistedEditor.getByRole("button", { name: "编辑微服务", exact: true }).click();
    await persistedEditor.getByRole("textbox", { name: "微服务", exact: true }).fill(longValue);
    await persistedEditor.getByRole("button", { name: "保存", exact: true }).click();
    await expect(
      persistedEditor.getByRole("button", { name: "编辑微服务", exact: true }),
    ).toHaveText(longValue);
    await persisted.getByRole("button", { name: "返回需求信息", exact: true }).click();
    await historyButton.press("Enter");
    await expect(historyButton).toBeFocused();
    await expect(operations).toHaveCount(9);
    const change = operations.first();
    await expect(change.getByText("修改前", { exact: true })).toBeVisible();
    await expect(change.getByText("修改后", { exact: true })).toBeVisible();
    await expect(change.getByText("待保存微服务", { exact: true })).toBeVisible();
    const text = change.getByText(longValue, { exact: true });
    const toggle = change.getByRole("button", { name: "展开全文（微服务）", exact: true });
    await expect(text).toHaveCSS("-webkit-line-clamp", "2");
    await toggle.press("Enter");
    const collapse = change.getByRole("button", { name: "收起全文（微服务）", exact: true });
    await expect(collapse).toHaveAttribute("aria-expanded", "true");
    await expect(text).toHaveCSS("-webkit-line-clamp", "none");
    await collapse.press("Enter");
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(text).toHaveCSS("-webkit-line-clamp", "2");

    await page.keyboard.press("Escape");
    await expect(requirementButton(page, edited.title)).toBeFocused();
    await openRequirementDetails(page, other);
    await historyButton.click();
    await expect(history.getByText("暂无平台操作记录", { exact: true })).toBeVisible();
  } finally {
    try {
      // 测试员修改 IR 会推进工作流版本；管理员删除测试角色前必须重新读取。
      await administrator.reload();
      await openTestRoles();
      await removeTester.click();
      const dialog = administrator.getByRole("dialog", { name: "删除角色成员", exact: true });
      await dialog.getByRole("button", { name: "确认删除", exact: true }).click();
      await expect(dialog).toBeHidden();
      await expect(removeTester).toHaveCount(0);
    } finally {
      await administratorContext.close();
    }
  }
});

test("红区 IR 字段从交接读取，详情和表格均无编辑入口", async ({ page, context }) => {
  await page.goto("/");
  await signIn(page, redAdministrator);
  await openProjectRequirements(page, { signIn: false });
  await page.getByRole("button", { name: "项目交接", exact: true }).click();
  await page.getByRole("menuitem", { name: "同步全部项目到红区", exact: true }).click();
  await confirmRedZoneSync(page);
  await expect(page.getByText(/^已提交交接：/)).toBeVisible();

  const red = await context.newPage();
  await red.goto(e2eWebOrigin("red"));
  await signIn(red, redAdministrator);
  await openProjectRequirements(red, { signIn: false });
  const row = red.getByRole("row").filter({ has: requirementButton(red, developmentTitle) });
  await expect(row.getByRole("combobox", { name: "编辑进展", exact: true })).toHaveCount(0);
  await expect(row.getByRole("button", { name: "编辑当前责任人", exact: true })).toHaveCount(0);
  await row.getByRole("button", { name: `更多操作 · ${developmentTitle}`, exact: true }).click();
  await expect(red.getByRole("button", { name: "编辑字段", exact: true })).toHaveCount(0);
  await red.keyboard.press("Escape");
  const details = await openRequirementDetails(red);
  await details.getByRole("button", { name: "操作历史", exact: true }).click();
  const history = details.getByRole("region", { name: "操作历史", exact: true });
  await expect(history.getByText("暂无平台操作记录", { exact: true })).toBeVisible();
  await details.getByRole("button", { name: "操作历史", exact: true }).click();
  await expect(details.getByRole("button", { name: "编辑字段", exact: true })).toHaveCount(0);
  await expect(details.getByRole("complementary", { name: "需求信息" })).toBeVisible();
});

test("工号入口在失焦或粘贴后提示格式，修正后可回车进入工作台", async ({ page, context }) => {
  await page.setViewportSize({ width: 1100, height: 700 });
  await page.goto("/");
  const field = page.getByRole("textbox", { name: "账号", exact: true });
  const enter = page.getByRole("button", { name: "进入工作台", exact: true });
  const formatError = page.getByRole("alert").filter({
    hasText:
      "账号格式不正确。账号为 1 个英文字母加工号，或 9 位纯数字。工号为 8 位数字或 wx 加 7 位数字。",
  });

  await expect(page.getByText("AIReq", { exact: true })).toBeVisible();
  await expect(field).toBeFocused();
  await expect(field).toHaveAccessibleDescription(
    "账号为 1 个英文字母加工号，或 9 位纯数字。工号为 8 位数字或 wx 加 7 位数字。",
  );
  await expect(enter).toBeDisabled();
  await field.press("x");
  await expect(enter).toBeDisabled();
  await expect(formatError).toHaveCount(0);
  await field.press("Tab");
  await expect(formatError).toBeVisible();
  await expect(field).toHaveAccessibleDescription(await formatError.innerText());
  await expect(field).toHaveAttribute("aria-invalid", "true");

  await field.clear();
  await expect(formatError).toHaveCount(0);
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.evaluate(() => navigator.clipboard.writeText("AA00000001"));
  await field.press("ControlOrMeta+v");
  await expect(field).toHaveValue("AA00000001");
  await expect(field).toBeFocused();
  await expect(formatError).toBeVisible();
  await expect(enter).toBeDisabled();

  await field.fill(" A00000001 ");
  await expect(formatError).toHaveCount(0);
  await expect(field).toHaveAttribute("aria-invalid", "false");
  await expect(enter).toBeEnabled();
  await field.press("Enter");
  await expect(page.getByRole("combobox", { name: "项目", exact: true })).toBeVisible();
});

test("旧登录缓存清理失败不提示会话存储错误，刷新仍恢复账号", async ({ page }) => {
  await page.addInitScript(() => {
    const removeItem = Storage.prototype.removeItem;
    Storage.prototype.removeItem = function (this: Storage, key) {
      if (key === "oauth:active_provider" && this === localStorage) {
        throw new DOMException("Legacy storage is blocked", "SecurityError");
      }
      removeItem.call(this, key);
    };
  });

  await page.goto("/");
  const account = page.getByRole("textbox", { name: "账号", exact: true });
  await expect(account).toBeEditable();
  await expect(page.getByRole("alert")).toHaveCount(0);
  await signIn(page, "a00000001");

  const project = page.getByRole("combobox", { name: "项目", exact: true });
  await expect(project).toBeVisible();
  await page.reload();
  await expect(project).toBeVisible();
  const storageError = page.getByRole("alert").filter({ hasText: /浏览器存储|浏览器保存|无法保存当前账号/ });
  await expect(storageError).toHaveCount(0);
});

test("同源账号读取、保存和清除失败各有提示，存储恢复后撤下旧提示", async ({ page }) => {
  await page.addInitScript(() => {
    // 只模拟账号键的同源存储故障，不拦截应用请求或伪造准入结果。
    const accountKey = "zcode:employee-number";
    const { getItem, setItem, removeItem } = Storage.prototype;
    let failRead = true;
    let failWrite = true;
    let clearAttempts = 0;
    Storage.prototype.getItem = function (this: Storage, key) {
      if (key === accountKey && this === localStorage && failRead) {
        failRead = false;
        throw new DOMException("Local storage is blocked", "SecurityError");
      }
      return getItem.call(this, key);
    };
    Storage.prototype.setItem = function (this: Storage, key, value) {
      if (key === accountKey && this === localStorage && failWrite) {
        failWrite = false;
        throw new DOMException("Local storage is full", "QuotaExceededError");
      }
      setItem.call(this, key, value);
    };
    Storage.prototype.removeItem = function (this: Storage, key) {
      if (key === accountKey && this === localStorage && ++clearAttempts === 2) {
        throw new DOMException("Local storage is blocked", "SecurityError");
      }
      removeItem.call(this, key);
    };
  });

  await page.goto("/");
  const account = page.getByRole("textbox", { name: "账号", exact: true });
  const readError = page.getByRole("alert").filter({
    hasText: "无法读取浏览器保存的账号，请手动输入账号。",
  });
  const saveError = page.getByRole("alert").filter({
    hasText: "无法保存当前账号，刷新后可能需要重新输入。",
  });
  const clearError = page.getByRole("alert").filter({
    hasText: "无法清除浏览器保存的账号，请在浏览器设置中清除本站本地存储。",
  });
  const project = page.getByRole("combobox", { name: "项目", exact: true });
  const switchAccount = async () => {
    await page.getByRole("button", { name: /^工号与界面菜单，/ }).click();
    await page.getByRole("menuitem", { name: "切换账号", exact: true }).click();
    await expect(account).toBeFocused();
    await expect(account).toHaveValue("");
  };

  await expect(readError).toBeVisible();
  await signIn(page, "a00000001");
  await expect(project).toBeVisible();
  await expect(saveError).toBeVisible();
  await expect(readError).toHaveCount(0);

  await switchAccount();
  await expect(saveError).toHaveCount(0);
  await signIn(page, "a00000001");
  await expect(project).toBeVisible();

  await switchAccount();
  await expect(clearError).toBeVisible();
  await signIn(page, "a00000001");
  await expect(project).toBeVisible();
  await expect(clearError).toHaveCount(0);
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
  test.setTimeout(60_000);
  await openProjectRequirements(page);
  const details = await openRequirementDetails(page);
  const comments = details.getByRole("region", { name: "评论", exact: true });
  const composer = comments.getByRole("textbox", { name: "评论内容", exact: true });
  const publish = comments.getByRole("button", { name: "发表评论", exact: true });
  await expect(comments.getByRole("button", { name: "将本需求正文发到云龙评论" })).toBeDisabled();
  await expect(
    comments.getByText("只有本项目开发成员可以发送需求正文。", { exact: true }),
  ).toBeVisible();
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
  await expect(reread.getByRole("button", { name: "将本需求正文发到云龙评论" })).toBeDisabled();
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
    await expect(a.getByRole("button", documentAction)).toBeDisabled();
    await a.getByRole("button", publish).click();
    if (operation === "delete") {
      const posted = a.getByRole("listitem").filter({ hasText: aText });
      await expect(posted).toBeVisible();
      await expect(a.getByRole("button", documentAction)).toBeDisabled();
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
      await expect(b.getByRole("button", documentAction)).toBeDisabled();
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
      await expect(rereadA.getByRole("button", documentAction)).toBeDisabled();
      await expect(rereadA.getByText(aText, { exact: true })).toHaveCount(
        operation === "add" ? 1 : 0,
      );
      await expect(rereadA.getByText(bText, { exact: true })).toHaveCount(0);
    } finally {
      gate.release();
    }
  });
}
