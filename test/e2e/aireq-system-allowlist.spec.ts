import { readFile } from "node:fs/promises";
import ExcelJS from "exceljs";
import JSZip from "jszip";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { fixtureEmployeeNumber } from "../anonymous-allowlist.ts";
import {
  openProjectRoles,
  pickDirectoryPerson,
  redAdministrator,
  signIn,
} from "./aireq-discussion-browser.ts";
import { employeeAvatarOrigin, stubEmployeeAvatars } from "./employee-avatar-fixture.ts";
import { holdAIReqReply } from "./aireq-delivery-transport.ts";
import { holdAIReqReply as monitorConnection } from "./aireq-navigation-transport.ts";
import { appendedAdministrator } from "./runtime.ts";

const exact = (name: string) => ({ name, exact: true });
const account = "100001002";
const personName = "演示成员甲";
const prefixedAccount = "hwx0000427";
const prefixedNumber = "wx0000427";
const prefixedName = "演示前缀成员";
const denied = "当前账号未加入系统白名单，请联系管理员，或在此输入其他账号。";

async function openAllowlist(page: Page) {
  await page.getByRole("button", exact("权限管理")).click();
  await page.getByRole("menuitem", exact("系统白名单")).click();
}

async function openColumns(page: Page) {
  await page.getByRole("button", exact("需求共创")).click();
  await page.getByRole("button", exact("列配置")).click();
  return page.getByRole("dialog", exact("列配置"));
}

async function workbook({
  duplicate = false,
  incomplete = false,
  members = [[Number(account), 1002, personName]],
}: {
  duplicate?: boolean;
  incomplete?: boolean;
  members?: [string | number, string | number, string, string?][];
} = {}) {
  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet("虚构公司成员表");
  sheet.addRow(["群组", "账号", "工号", "中文名", "英文名", "昵称", "部门"]);
  for (const [login, number, name, department = "虚构部门"] of members)
    sheet.addRow(["演示群组", login, number, name, "Demo Member", "", department]);
  if (incomplete) {
    book.addWorksheet("缺列成员").addRow(["账号", "工号", "中文名", "英文名", "部门"]);
  }
  if (duplicate)
    sheet.addRow(["演示群组", "t00001002", "00001002", "演示成员乙", "", "", "虚构部门"]);
  return Buffer.from(await book.xlsx.writeBuffer());
}

async function importFile(page: Page, buffer: Buffer, replace = false) {
  await page.getByRole("button", exact("导入 XLSX")).click();
  const dialog = page.getByRole("dialog", exact("导入 XLSX"));
  await dialog.getByLabel("成员表文件").setInputFiles({
    name: "虚构成员表.xlsx",
    mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    buffer,
  });
  if (replace) await dialog.getByRole("checkbox", exact("替换整份名单")).check();
  await dialog.getByRole("button", exact(replace ? "确认替换" : "合并导入")).click();
  return dialog;
}

async function download(page: Page) {
  const event = page.waitForEvent("download");
  await page.getByRole("button", exact("导出 XLSX")).click();
  const file = await event;
  expect(file.suggestedFilename()).toBe("system-allowlist.xlsx");
  return readFile(await file.path());
}

async function importRoleFile(page: Page, title: string, buffer: Buffer) {
  await page.getByRole("button", exact(`导入${title}`)).click();
  const dialog = page.getByRole("dialog", exact(`导入${title}`));
  await dialog.getByLabel("成员表文件").setInputFiles({
    name: "虚构成员表.xlsx",
    mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    buffer,
  });
  await dialog.getByRole("button", exact("确认导入")).click();
  return dialog;
}

test("项目角色按白名单 XLSX 批量导入，分名单去重，并拒绝账号与工号不匹配的整批文件", async ({
  page,
}) => {
  test.setTimeout(60_000);
  const pendingImport = await holdAIReqReply(page, "projectRoles.import");
  const first = "a00000480";
  const second = "a00000481";
  const firstNumber = fixtureEmployeeNumber(first);
  const secondNumber = fixtureEmployeeNumber(second);
  const firstMember = [first.toUpperCase(), Number(firstNumber), "演示项目成员甲"] as const;
  const secondMember = [second, secondNumber, "演示项目成员乙"] as const;
  await page.goto("/");
  await signIn(page, redAdministrator);
  await openProjectRoles(page);
  const developers = page.getByRole("table", exact("开发名单"));
  const testers = page.getByRole("table", exact("测试名单"));
  const developerSearch = page.getByRole("searchbox", exact("搜索开发名单"));
  const testerSearch = page.getByRole("searchbox", exact("搜索测试名单"));
  const developer = developers.getByRole("button", exact(`从开发名单删除 ${firstNumber}`));
  const secondDeveloper = developers.getByRole("button", exact(`从开发名单删除 ${secondNumber}`));
  const tester = testers.getByRole("button", exact(`从测试名单删除 ${firstNumber}`));
  try {
    const invalid = await importRoleFile(
      page,
      "开发名单",
      await workbook({ members: [[...firstMember], ["q99999999", secondNumber, "演示不匹配"]] }),
    );
    await pendingImport.captured;
    const projectPicker = page.locator("#role-project");
    try {
      await expect(projectPicker).toBeDisabled();
      await page.keyboard.press("Escape");
      await expect(invalid).toBeVisible();
    } finally {
      pendingImport.release();
    }
    await expect(invalid.getByRole("alert")).toContainText("第 3 行的账号和工号与系统白名单不匹配");
    await expect(projectPicker).toBeEnabled();

    const previousProject = await projectPicker.innerText();
    // 模态框拦截背景输入；直接分发选择器的键盘事件，覆盖项目上下文变化时的草稿销毁。
    await projectPicker.dispatchEvent("keydown", { key: "Enter" });
    await page
      .locator('[role="option"][data-state="unchecked"]')
      .first()
      .dispatchEvent("keydown", { key: "Enter" });
    await expect(projectPicker).not.toHaveText(previousProject);
    await expect(invalid).toHaveCount(0);
    await page.getByRole("button", exact("导入开发名单")).click();
    await expect(invalid.getByLabel("成员表文件")).toHaveValue("");
    await expect(invalid.getByRole("button", exact("确认导入"))).toBeDisabled();
    await invalid.getByRole("button", exact("取消")).click();
    await projectPicker.click();
    await page.getByRole("option", exact(previousProject)).click();
    await expect(developer).toHaveCount(0);

    const development = await workbook({ members: [[...firstMember], [...secondMember]] });
    await importRoleFile(page, "开发名单", development);
    await expect(developer).toBeVisible();
    await expect(secondDeveloper).toBeVisible();
    await expect(tester).toHaveCount(0);
    await importRoleFile(page, "开发名单", development);
    await expect(page.getByText("开发名单已新增 0 人，跳过已在名单中的 2 人。")).toBeVisible();
    await expect(developer).toHaveCount(1);

    await importRoleFile(page, "测试名单", await workbook({ members: [[...firstMember]] }));
    await expect(tester).toBeVisible();
    await expect(developer).toBeVisible();
    await expect(testers.getByRole("button", exact(`从测试名单删除 ${secondNumber}`))).toHaveCount(
      0,
    );

    await developerSearch.fill(`测试成员 ${Number(secondNumber)}`);
    await expect(secondDeveloper).toBeVisible();
    await expect(developer).toHaveCount(0);
    await expect(tester).toBeVisible();

    await testerSearch.fill("虚构无匹配成员");
    await expect(testers.getByText("没有匹配的成员。")).toBeVisible();
    await expect(secondDeveloper).toBeVisible();
    await developerSearch.fill(` ${first.toUpperCase()} `);
    await expect(developer).toBeVisible();
    await expect(secondDeveloper).toHaveCount(0);
    await expect(tester).toHaveCount(0);

    await testerSearch.fill(firstNumber);
    await expect(tester).toBeVisible();
    await expect(developer).toBeVisible();
    await developerSearch.clear();
    await expect(secondDeveloper).toBeVisible();
    await expect(testerSearch).toHaveValue(firstNumber);
  } finally {
    await developerSearch.clear();
    await testerSearch.clear();
    for (const remove of [developer, secondDeveloper, tester]) {
      if (!(await remove.count())) continue;
      await remove.click();
      await page
        .getByRole("dialog", exact("删除角色成员"))
        .getByRole("button", exact("确认删除"))
        .click();
      await expect(remove).toHaveCount(0);
    }
  }
});

test("白名单内的启动管理员不能单独或批量写入项目角色名单", async ({ page }) => {
  await page.goto("/");
  // 用内置管理员准备含启动管理员工号的白名单，再核对其项目角色限制。
  await signIn(page, redAdministrator);
  await openAllowlist(page);
  const baseline = await download(page);
  const administratorNumber = "76543210";
  const administratorName = "角色导入验收管理员";
  const member = "a00000482";
  const memberNumber = fixtureEmployeeNumber(member);
  const administrator = [appendedAdministrator, administratorNumber, administratorName] as const;

  try {
    const allowlist = await importFile(page, await workbook({ members: [[...administrator]] }));
    await expect(allowlist).toBeHidden();
    await openProjectRoles(page);
    const developers = page.getByRole("table", exact("开发名单"));
    await page.getByRole("button", exact("添加开发成员")).click();
    await developers.getByRole("button", exact("选择成员")).click();
    await page.getByRole("combobox", exact("搜索人员")).fill(appendedAdministrator);
    await page.getByRole("option").filter({ hasText: administratorName }).click();
    await developers.getByRole("button", exact("确认添加")).click();
    const reason = "管理员已拥有所有项目的开发和测试权限。";
    await expect(developers.getByText(reason, { exact: true })).toBeVisible();
    await developers.getByRole("button", exact("取消")).click();

    const bulk = await importRoleFile(
      page,
      "开发名单",
      await workbook({ members: [[member, memberNumber, "验收成员"], [...administrator]] }),
    );
    await expect(bulk.getByRole("alert")).toContainText(`第 3 行：${reason}`);
    await bulk.getByRole("button", exact("取消")).click();
    await expect(bulk).toBeHidden();

    const mismatched = await importRoleFile(
      page,
      "开发名单",
      await workbook({ members: [[appendedAdministrator, memberNumber, administratorName]] }),
    );
    await expect(mismatched.getByRole("alert")).toContainText(
      "第 2 行的账号和工号与系统白名单不匹配",
    );
    await mismatched.getByRole("button", exact("取消")).click();
    await expect(mismatched).toBeHidden();
    for (const number of [memberNumber, administratorNumber]) {
      await expect(
        developers.getByRole("button", exact(`从开发名单删除 ${number}`)),
      ).toHaveCount(0);
    }
  } finally {
    const pending = page.getByRole("dialog", { name: /^导入/ });
    if (await pending.isVisible()) {
      await page.keyboard.press("Escape");
      await expect(pending).toBeHidden();
    }
    const title = page.getByRole("heading", exact("系统白名单"));
    if (!(await title.isVisible())) await openAllowlist(page);
    const restore = await importFile(page, baseline, true);
    await expect(restore).toBeHidden();
  }
});

async function verticalPositions(elements: Locator[]) {
  return Promise.all(
    elements.map(async (element) => {
      await expect(element).toBeInViewport();
      return (await element.boundingBox())!.y;
    }),
  );
}

test("长白名单滚动和翻页时保持页头、搜索、表头和分页位置", async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 700 });
  await page.goto("/");
  await signIn(page, redAdministrator);
  await openAllowlist(page);

  const members = page.getByRole("region", exact("白名单成员"));
  const pagination = page.getByRole("navigation", exact("白名单分页"));
  const firstRow = members.getByRole("row").nth(1);
  const firstEmployee = await firstRow.getByRole("cell").first().innerText();
  const fixed = [
    page.getByRole("heading", exact("系统白名单")),
    page.getByRole("button", exact("导入 XLSX")),
    page.getByRole("textbox", exact("搜索白名单")),
    members.getByRole("columnheader", exact("工号")),
    pagination.getByRole("button", exact("下一页")),
  ];
  const positions = await verticalPositions(fixed);
  const scrollTop = () => members.evaluate((element) => element.scrollTop);
  await members.press("End");
  await expect.poll(scrollTop).toBeGreaterThan(100);
  expect(await verticalPositions(fixed)).toEqual(positions);

  await pagination.getByRole("button", exact("下一页")).click();
  await expect(pagination).toContainText(/2\s*\/\s*2/);
  await expect.poll(scrollTop).toBe(0);
  await expect(firstRow.getByRole("cell").first()).not.toHaveText(firstEmployee);
  expect(await verticalPositions(fixed)).toEqual(positions);
});

test("项目角色长名单独立滚动且保留项目选择器、添加入口和表头", async ({ page }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1100, height: 600 });
  await page.goto("/");
  await signIn(page, redAdministrator);
  await openProjectRoles(page);

  const developers = page.getByRole("region", exact("开发名单成员"));
  const testers = page.getByRole("region", exact("测试名单成员"));
  const add = page.getByRole("button", exact("添加开发成员"));
  const added: string[] = [];
  try {
    for (let index = 470; index < 480; index += 1) {
      const candidate = `a${String(index).padStart(8, "0")}`;
      const number = fixtureEmployeeNumber(candidate);
      const cell = developers.getByRole("cell", { name: number, exact: false });
      if (await cell.count()) continue;
      await add.click();
      await pickDirectoryPerson(page, page.getByRole("button", exact("选择成员")), candidate);
      await page.getByRole("button", exact("确认添加")).click();
      await expect(cell).toBeAttached();
      added.push(number);
    }
    const fixed = [
      page.getByRole("heading", exact("项目角色")),
      page.getByRole("combobox", exact("项目")),
      page.getByRole("status").filter({ hasText: "我的项目角色" }),
      add,
      page.getByRole("searchbox", exact("搜索开发名单")),
      page.getByRole("searchbox", exact("搜索测试名单")),
      developers.getByRole("columnheader", exact("工号")),
      testers.getByRole("columnheader", exact("工号")),
    ];
    const positions = await verticalPositions(fixed);
    const scrollTop = () => developers.evaluate((element) => element.scrollTop);
    await developers.press("End");
    await expect.poll(scrollTop).toBeGreaterThan(100);
    expect(await verticalPositions(fixed)).toEqual(positions);
    expect(await testers.evaluate((element) => element.scrollTop)).toBe(0);
  } finally {
    for (const number of added) {
      const remove = developers.getByRole("button", exact(`从开发名单删除 ${number}`));
      await remove.click();
      await page
        .getByRole("dialog", exact("删除角色成员"))
        .getByRole("button", exact("确认删除"))
        .click();
      await expect(remove).toHaveCount(0);
    }
  }
});

test("浏览器缺少中止信号快捷接口时，首次连接失败后可重新连接", async ({ page }) => {
  await page.addInitScript(() => {
    Reflect.deleteProperty(AbortSignal, "any");
    Reflect.deleteProperty(AbortSignal, "timeout");
  });
  let rejectUpgrade = true;
  await page.routeWebSocket(/\/ws\?/, (socket) => {
    if (rejectUpgrade) return socket.close({ code: 1011 });
    socket.connectToServer();
  });
  await page.route(/\/ws\?/, (route) => route.abort());

  await page.goto("/");
  // 覆盖依赖快捷接口确实缺失；删除被浏览器拒绝时显式失败，避免回退路径静默失效。
  expect(
    await page.evaluate(() => [typeof AbortSignal.any, typeof AbortSignal.timeout]),
  ).toEqual(["undefined", "undefined"]);
  await signIn(page, redAdministrator);
  await expect(page.getByRole("alert")).toContainText("暂时无法连接工作台");
  const retry = page.getByRole("button", exact("重新连接"));
  await expect(retry).toBeFocused();

  rejectUpgrade = false;
  await retry.click();
  await expect(page.getByRole("button", exact("工号与界面菜单，管理员 00000000"))).toBeVisible();
});

test("白名单拒绝后可直接修改刚提交或缓存的账号", async ({ page }) => {
  const unlistedAccount = "q99999999";
  const input = page.getByRole("textbox", exact("账号"));
  await page.goto("/");
  await signIn(page, unlistedAccount);
  await expect(page.getByRole("alert")).toContainText(denied);
  await expect(input).toBeEditable();
  await expect(input).toBeFocused();
  await expect(input).toHaveValue(unlistedAccount);

  await page.reload();
  await expect(page.getByRole("alert")).toContainText(denied);
  await expect(input).toBeEditable();
  await expect(input).toBeFocused();
  await expect(input).toHaveValue(unlistedAccount);
  await input.press("ControlOrMeta+a");
  await input.pressSequentially(redAdministrator);
  await expect(input).toHaveValue(redAdministrator);
  await expect(page.getByRole("button", exact("进入工作台"))).toBeEnabled();
  await expect(page.getByText(denied, { exact: true })).toHaveCount(0);
  await input.press("Enter");
  await expect(page.getByRole("button", exact("工号与界面菜单，管理员 00000000"))).toBeVisible();
});

test("白名单并发冲突时保留表格和替换选项，重新读取后须再次确认", async ({ page }) => {
  const transport = await monitorConnection(page);
  const other = await page.context().newPage();
  for (const tab of [page, other]) {
    await tab.goto("/");
    await signIn(tab, redAdministrator);
    await openAllowlist(tab);
    await expect(tab.getByRole("button", exact("导入 XLSX"))).toBeEnabled();
  }
  const original = await download(page);
  await page.getByRole("textbox", exact("搜索白名单")).fill(personName);
  await expect(page.getByText("没有匹配人员。")).toBeVisible();
  await expect(await importFile(other, await workbook())).toBeHidden();
  const dialog = await importFile(page, original, true);
  await expect(dialog.getByRole("alert")).toContainText("名单已更新");
  // 恢复连接时后台表格已经读到他人的新增行，未重读的弹窗仍不能替换该版本。
  const restore = await transport.disconnect();
  restore();
  await expect(page.getByText(personName, { exact: true })).toBeVisible({ timeout: 15_000 });
  await expect(dialog.getByRole("checkbox")).toBeChecked();
  await dialog.getByRole("button", exact("确认替换")).click();
  await expect(dialog.getByRole("alert")).toContainText("名单已更新");
  await dialog.getByRole("button", exact("重新读取名单")).click();
  await expect(dialog.getByRole("alert")).toHaveCount(0);
  await expect(dialog.getByRole("checkbox")).toBeChecked();
  await expect(dialog.getByLabel("成员表文件")).toHaveValue(/虚构成员表\.xlsx$/);
  await other.reload();
  await openAllowlist(other);
  await other.getByRole("textbox", exact("搜索白名单")).fill(personName);
  await expect(other.getByRole("row").filter({ hasText: personName })).toBeVisible();
  await dialog.getByRole("button", exact("确认替换")).click();
  await expect(dialog).toBeHidden();
  await page.getByRole("textbox", exact("搜索白名单")).fill(personName);
  await expect(page.getByText("没有匹配人员。")).toBeVisible();
});

test("系统白名单导入导出、人员查询和准入使用同一份名单", async ({ page, browser, baseURL }) => {
  test.setTimeout(60_000);
  await stubEmployeeAvatars(page);
  await page.goto("/");
  await signIn(page, redAdministrator);
  await expect(page.getByRole("button", exact("工号与界面菜单，管理员 00000000"))).toHaveText(
    "管理员 00000000",
  );
  await openAllowlist(page);
  const baseline = await download(page);
  const memberContext = await browser.newContext({ baseURL, locale: "zh-CN" });
  // 两个身份必须处于不同 context：同源 localStorage 会把换号同步到另一标签，
  // 使仍被白名单拒绝的成员页提前变成另一账号的已登录工作台。
  const prefixedContext = await browser.newContext({ baseURL, locale: "zh-CN" });
  await stubEmployeeAvatars(memberContext);
  await stubEmployeeAvatars(prefixedContext);
  const member = await memberContext.newPage();
  try {
    await member.goto("/");
    await member.getByRole("textbox", exact("账号")).fill(account);
    await member.getByRole("button", exact("进入工作台")).click();
    await expect(member.getByRole("alert")).toContainText(denied);

    const invalid = await importFile(page, await workbook({ duplicate: true }));
    await expect(invalid.getByRole("alert")).toContainText("第 3 行的工号在导入文件中重复");
    await invalid.getByRole("button", exact("取消")).click();
    await page.getByRole("textbox", exact("搜索白名单")).fill(personName);
    await expect(page.getByText("没有匹配人员。")).toBeVisible();

    const duplicatePrefix = await importFile(
      page,
      await workbook({
        members: [
          [prefixedAccount, prefixedNumber, prefixedName],
          ["cwx0000427", ` ${prefixedNumber.toUpperCase()} `, "演示冲突成员"],
        ],
      }),
    );
    await expect(duplicatePrefix.getByRole("alert")).toContainText(
      "第 3 行的工号在导入文件中重复",
    );
    await duplicatePrefix.getByRole("button", exact("取消")).click();

    const incomplete = await importFile(page, await workbook({ incomplete: true }), true);
    await expect(incomplete.getByRole("alert")).toContainText("缺列成员」缺少必需列：昵称");
    await incomplete.getByRole("button", exact("取消")).click();

    const withoutDepartment = await importFile(
      page,
      await workbook({ members: [["t60000099", 60000099, "演示无部门成员", ""]] }),
      true,
    );
    await expect(withoutDepartment.getByRole("alert")).toContainText("表格没有可导入的成员。");
    await withoutDepartment.getByRole("button", exact("取消")).click();

    const invalidAccount = await importFile(
      page,
      await workbook({ members: [["abwx0000427", prefixedNumber, prefixedName]] }),
    );
    await expect(invalidAccount.getByRole("alert")).toContainText("第 2 行账号格式不正确");
    await invalidAccount.getByRole("button", exact("取消")).click();
    const invalidNumber = await importFile(
      page,
      await workbook({ members: [[prefixedAccount, "wx000042", prefixedName]] }),
    );
    await expect(invalidNumber.getByRole("alert")).toContainText("第 2 行工号格式不正确");
    await invalidNumber.getByRole("button", exact("取消")).click();

    const zip = await JSZip.loadAsync(await workbook());
    zip.file("xl/media/oversized.txt", "x".repeat(49 * 1024 * 1024));
    const oversized = await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
    const limited = await importFile(page, oversized);
    await expect(limited.getByRole("alert")).toContainText("解压大小或文件项数量超过限制");
    await limited.getByRole("button", exact("取消")).click();

    await importFile(
      page,
      await workbook({
        members: [
          [Number(account), 1002, personName],
          ["t60000042", 60000042, "演示数字成员甲"],
          ["300000042", 30000042, "演示数字成员乙"],
          [prefixedAccount.toUpperCase(), ` ${prefixedNumber.toUpperCase()} `, prefixedName],
          ["cwx0000429", "wx0000429", "演示前缀成员乙"],
          ["t60000099", 60000099, "演示无部门成员", ""],
          ["无效账号", "无效工号", "演示空白部门成员", "  "],
        ],
      }),
    );
    const personRow = page.getByRole("row").filter({ hasText: personName });
    await expect(personRow).toContainText("00001002");
    await expect(personRow).not.toContainText(account);
    const exported = new ExcelJS.Workbook();
    await exported.xlsx.load(Uint8Array.from(await download(page)).buffer);
    const sheet = exported.worksheets[0]!;
    expect(Array.from({ length: 6 }, (_, index) => sheet.getCell(1, index + 1).value)).toEqual([
      "账号",
      "工号",
      "中文名",
      "英文名",
      "昵称",
      "部门",
    ]);
    const imported = sheet.getColumn(1).values.indexOf(account);
    expect(sheet.getCell(imported, 2).value).toBe("00001002");
    expect(sheet.getCell(sheet.getColumn(1).values.indexOf("t60000042"), 2).value).toBe("60000042");
    expect(sheet.getCell(sheet.getColumn(1).values.indexOf("300000042"), 2).value).toBe("30000042");
    expect(sheet.getColumn(1).values).not.toContain("t60000099");
    expect(sheet.getColumn(3).values).not.toContain("演示空白部门成员");
    const prefixed = sheet.getColumn(1).values.indexOf(prefixedAccount);
    expect(sheet.getCell(prefixed, 2).value).toBe(prefixedNumber);
    expect(sheet.getCell(sheet.getColumn(1).values.indexOf("cwx0000429"), 2).value).toBe(
      "wx0000429",
    );
    await page.getByRole("textbox", exact("搜索白名单")).fill(prefixedNumber);
    const prefixedRow = page.getByRole("row").filter({ hasText: prefixedName });
    await expect(prefixedRow).toContainText(prefixedNumber);
    const avatarSrc = `${employeeAvatarOrigin}/${prefixedNumber}/120`;
    const allowlistAvatar = prefixedRow.locator('[data-slot="avatar-image"]');
    await expect(allowlistAvatar).toHaveAttribute("src", avatarSrc);
    await expect(allowlistAvatar).toBeVisible();

    const prefixedMember = await prefixedContext.newPage();
    await prefixedMember.goto("/");
    await signIn(prefixedMember, prefixedAccount.toUpperCase());
    const prefixedMenu = prefixedMember.getByRole(
      "button",
      exact(`工号与界面菜单，${prefixedName} ${prefixedNumber}`),
    );
    await expect(prefixedMenu).toBeVisible();
    const profileAvatar = prefixedMenu.locator('[data-slot="avatar-image"]');
    await expect(profileAvatar).toHaveAttribute("src", avatarSrc);
    await expect(profileAvatar).toBeVisible();
    await prefixedMember.route(avatarSrc, (route) => route.fulfill({ status: 404 }));
    const failedAvatar = prefixedMember.waitForResponse(avatarSrc);
    await prefixedMember.reload();
    expect((await failedAvatar).status()).toBe(404);
    await expect(prefixedMenu.locator('[data-slot="avatar-fallback"]')).toBeVisible();
    await expect(profileAvatar).toBeHidden();
    await prefixedMember.getByRole("button", { name: /^在线人数/ }).click();
    const prefixedRoster = prefixedMember.getByRole("dialog", { name: /^当前在线/ });
    await expect(prefixedRoster.getByRole("row").filter({ hasText: prefixedName })).toContainText(
      prefixedNumber,
    );
    await prefixedMember.close();

    await member.getByRole("button", exact("重新连接")).click();
    await expect(
      member.getByRole("button", exact(`工号与界面菜单，${personName} 00001002`)),
    ).toHaveText(`${personName} 00001002`);
    await member.getByRole("button", { name: /^在线人数/ }).click();
    const roster = member.getByRole("dialog", { name: /^当前在线/ });
    await expect(roster.getByRole("cell", exact(personName))).toBeVisible();
    const renamed = "演示成员丁";
    await importFile(page, await workbook({ members: [[Number(account), 1002, renamed]] }));
    await expect(roster.getByRole("cell", exact(renamed))).toBeVisible();
    await expect(roster.getByRole("cell", exact(personName))).toHaveCount(0);
    await importFile(page, await workbook());
    await expect(roster.getByRole("cell", exact(personName))).toBeVisible();
    await member.keyboard.press("Escape");
    await member.getByRole("button", exact("权限管理")).click();
    await expect(member.getByRole("menuitem", exact("系统白名单"))).toHaveCount(0);
    await member.keyboard.press("Escape");

    await openProjectRoles(page);
    await page.getByRole("button", exact("添加开发成员")).click();
    await page.getByRole("button", exact("选择成员")).click();
    await page.getByRole("combobox", exact("搜索人员")).fill(personName);
    await expect(page.getByRole("option").filter({ hasText: personName })).toContainText(
      "00001002",
    );
    await page.getByRole("option").filter({ hasText: personName }).click();
    await page.getByRole("button", exact("确认添加")).click();
    const roleTable = page.getByRole("table", exact("开发名单"));
    const roleRow = roleTable.getByRole("row").filter({ hasText: "00001002" });
    await expect(roleRow).toContainText(personName);
    const roleAvatar = roleRow.locator('[data-slot="avatar-image"]');
    await expect(roleAvatar).toHaveAttribute("src", `${employeeAvatarOrigin}/00001002/120`);
    await expect(roleAvatar).toBeVisible();
    await openProjectRoles(member);
    await expect(member.getByRole("button", exact("导入开发名单"))).toBeDisabled();
    await expect(member.getByRole("button", exact("导入测试名单"))).toBeDisabled();
    const summary = member.getByRole("status").filter({ hasText: "我的项目角色：" });
    await expect(summary.getByText("我的项目角色：开发", { exact: true })).toBeVisible();
    const oldColumns = await openColumns(member);
    await oldColumns.getByRole("button", exact("责任分工")).click();
    await expect(oldColumns.getByText("正在保存列配置…", { exact: true })).toBeHidden();
    await expect(oldColumns.getByRole("alert")).toHaveCount(0);
    await member.keyboard.press("Escape");
    // 模拟升级前留下的账号级本机记录；它不能替新工号初始化列配置。
    await member.evaluate((account) => {
      localStorage.setItem(
        `aireq.proposal-columns:${JSON.stringify(["aireq-service", account])}`,
        JSON.stringify({ columns: ["date", "id"], sort: { column: "id", direction: "ascending" } }),
      );
    }, account);

    // 工号 1002 换账号，旧账号同时分给新工号。旧连接失效，角色和列配置随工号 1002。
    const newAccount = "t00001002";
    await openAllowlist(page);
    await importFile(
      page,
      await workbook({
        members: [
          [newAccount, 1002, personName],
          [account, 1003, "演示成员丙"],
        ],
      }),
    );
    await expect(member.getByRole("alert")).toContainText(denied);
    await openProjectRoles(page);
    await expect(roleTable.getByRole("row").filter({ hasText: "00001002" })).toContainText(
      personName,
    );
    await expect(roleTable.getByRole("row").filter({ hasText: "00001003" })).toHaveCount(0);
    await member.getByRole("button", exact("重新连接")).click();
    await openProjectRoles(member);
    await expect(summary).toContainText("未加入开发或测试名单");
    const reusedAccountColumns = await openColumns(member);
    await expect(reusedAccountColumns.getByRole("button", exact("精简"))).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await member.keyboard.press("Escape");

    const renamedMember = await prefixedContext.newPage();
    await renamedMember.goto("/");
    await signIn(renamedMember, newAccount);
    await expect(
      renamedMember.getByRole("button", exact(`工号与界面菜单，${personName} 00001002`)),
    ).toBeVisible();
    const keptColumns = await openColumns(renamedMember);
    await expect(keptColumns.getByRole("button", exact("责任分工"))).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await renamedMember.close();
    await roleTable.getByRole("button", exact("从开发名单删除 00001002")).click();
    await page
      .getByRole("dialog", exact("删除角色成员"))
      .getByRole("button", exact("确认删除"))
      .click();
    await expect(roleTable.getByRole("row").filter({ hasText: "00001002" })).toHaveCount(0);

    await openAllowlist(page);
    await importFile(page, baseline, true);
    await expect(member.getByRole("alert")).toContainText(denied);
  } finally {
    await prefixedContext.close();
    await memberContext.close();
    // 用实际导入接口恢复共享的隔离测试目录。
    const allowlistTitle = page.getByRole("heading", exact("系统白名单"));
    if (!(await allowlistTitle.isVisible())) await openAllowlist(page);
    const openImport = page.getByRole("dialog", exact("导入 XLSX"));
    if (await openImport.isVisible()) await openImport.getByRole("button", exact("取消")).click();
    await importFile(page, baseline, true);
    await expect(page.getByText("名单已导入。", { exact: true })).toBeVisible();
  }
});
