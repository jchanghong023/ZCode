import ExcelJS from "exceljs";
import { expect, test, type Page } from "@playwright/test";
import { appendedAdministrator, e2eWebOrigin } from "./runtime.ts";
import { openProjectRoles, signIn } from "./aireq-discussion-browser.ts";

const exact = (name: string) => ({ name, exact: true });

async function selectRoleProject(page: Page) {
  await page.getByRole("combobox", exact("项目")).click();
  await page.getByRole("option", exact("协作平台开发")).click();
}

test("启动追加管理员可管理白名单和项目角色，未配置的另一实例不授予权限", async ({
  page,
  browser,
}) => {
  test.setTimeout(60_000);
  await page.goto("/");
  await signIn(page, appendedAdministrator);
  await expect(page.getByRole("button", exact("项目全部需求"))).toBeVisible();
  await openProjectRoles(page);
  await selectRoleProject(page);
  await expect(page.getByRole("status").filter({ hasText: "我的项目角色：" })).toContainText(
    "管理员（拥有开发与测试权限）",
  );
  await expect(page.getByRole("button", exact("添加开发成员"))).toBeEnabled();
  await expect(page.getByRole("button", exact("添加测试成员"))).toBeEnabled();

  await page.getByRole("button", exact("权限管理")).click();
  await page.getByRole("menuitem", exact("系统白名单")).click();
  const downloading = page.waitForEvent("download");
  await page.getByRole("button", exact("导出 XLSX")).click();
  expect((await downloading).suggestedFilename()).toMatch(/\.xlsx$/);

  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet("追加管理员验收人员");
  sheet.addRow(["账号", "工号", "中文名", "英文名", "昵称", "部门"]);
  sheet.addRow(["g76543211", "76543211", "追加授权验收成员", "Startup Member", "", "验收"]);
  // 首次导入包含操作者本人：补录工号只算资料更新，不能断开当前管理员连接。
  sheet.addRow([appendedAdministrator, "76543210", "追加管理员验收", "Startup Admin", "", "验收"]);
  await page.getByRole("button", exact("导入 XLSX")).click();
  const importing = page.getByRole("dialog", exact("导入 XLSX"));
  await importing.getByLabel("成员表文件").setInputFiles({
    name: "startup-members.xlsx",
    mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    buffer: Buffer.from(await book.xlsx.writeBuffer()),
  });
  await importing.getByRole("button", exact("合并导入")).click();
  await expect(importing).toBeHidden();
  await expect(page.getByText("名单已导入。", { exact: true })).toBeVisible();
  await expect(
    page.getByRole("button", { name: "工号与界面菜单，追加管理员验收 76543210", exact: true }),
  ).toBeVisible();
  await page.getByRole("textbox", exact("搜索白名单")).fill("76543211");
  await expect(page.getByRole("row").filter({ hasText: "追加授权验收成员" })).toBeVisible();

  await openProjectRoles(page);
  await selectRoleProject(page);
  await page.getByRole("button", exact("添加开发成员")).click();
  const developers = page.getByRole("table", exact("开发名单"));
  await developers.getByRole("button", exact("选择成员")).click();
  await page.getByRole("combobox", exact("搜索人员")).fill("g76543211");
  await page.getByRole("option").filter({ hasText: "76543211" }).click();
  await developers.getByRole("button", exact("确认添加")).click();
  const remove = developers.getByRole("button", exact("从开发名单删除 76543211"));
  await expect(remove).toBeEnabled();
  await remove.click();
  await page
    .getByRole("dialog", exact("删除角色成员"))
    .getByRole("button", exact("确认删除"))
    .click();
  await expect(remove).toHaveCount(0);

  const ordinaryContext = await browser.newContext({
    baseURL: e2eWebOrigin("yellow"),
    locale: "zh-CN",
  });
  const unconfiguredContext = await browser.newContext({
    baseURL: e2eWebOrigin("red"),
    locale: "zh-CN",
  });
  try {
    const ordinary = await ordinaryContext.newPage();
    await ordinary.goto("/");
    await signIn(ordinary, "g76543211");
    await expect(ordinary.getByRole("button", exact("项目全部需求"))).toBeVisible();
    await openProjectRoles(ordinary);
    await selectRoleProject(ordinary);
    await expect(ordinary.getByRole("button", exact("添加开发成员"))).toBeDisabled();
    await ordinary.getByRole("button", exact("权限管理")).click();
    await expect(ordinary.getByRole("menuitem", exact("系统白名单"))).toHaveCount(0);

    const unconfigured = await unconfiguredContext.newPage();
    await unconfigured.goto("/");
    await signIn(unconfigured, appendedAdministrator);
    await expect(
      unconfigured.getByText("当前账号未加入系统白名单，请联系管理员，或在此输入其他账号。", {
        exact: true,
      }),
    ).toBeVisible();
    await signIn(unconfigured, "g00000000");
    await expect(
      unconfigured.getByRole("button", exact("工号与界面菜单，管理员 00000000")),
    ).toBeVisible();
    await unconfigured.getByRole("button", exact("权限管理")).click();
    await unconfigured.getByRole("menuitem", exact("系统白名单")).click();
    await expect(unconfigured.getByRole("button", exact("导出 XLSX"))).toBeEnabled();
  } finally {
    await ordinaryContext.close();
    await unconfiguredContext.close();
  }
});
