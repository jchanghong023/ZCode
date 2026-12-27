import { expect, test, type Page } from "@playwright/test";
import { openProject, signIn } from "./aireq-discussion-browser.ts";
import { e2eWebOrigin } from "./runtime.ts";

const entry = "aireq-entry";
const accountField = (page: Page) =>
  page.getByRole("textbox", { name: "账号", exact: true });
const projectPicker = (page: Page) =>
  page.getByRole("combobox", { name: "项目", exact: true });
const operatorMenu = (page: Page) =>
  page.getByRole("button", { name: /^工号与界面菜单，/ });

test("同源跨标签记住账号，换号与退出同步结束旧身份且新标签不带旧账号", async ({
  page,
  context,
}) => {
  await page.goto("/");
  await signIn(page, "a00000001");
  await expect(projectPicker(page)).toBeVisible();
  await projectPicker(page).click();
  await page.getByRole("option", { name: "协作平台开发", exact: true }).click();

  const second = await context.newPage();
  await second.goto("/");
  // 打开 B 与重开浏览器都带入已保存账号，但目录选择按页面独立。
  await expect(projectPicker(second)).toBeVisible();
  await expect(operatorMenu(second)).toContainText("00000001");
  await projectPicker(second).click();
  await second.getByRole("option", { name: "工作台开发", exact: true }).click();
  await expect(projectPicker(page)).toContainText("协作平台开发");
  await expect(projectPicker(second)).toContainText("工作台开发");
  await second.reload();
  await expect(projectPicker(second)).toBeVisible();

  // 在 B 换号：A 必须结束旧身份并卸载本页目录与草稿，而不是沿用旧连接。
  await operatorMenu(second).click();
  await second.getByRole("menuitem", { name: "切换账号", exact: true }).click();
  await expect(page.getByTestId(entry)).toBeVisible();
  await expect(accountField(page)).toBeVisible();
  await expect(accountField(second)).toBeFocused();
  await expect(accountField(second)).toHaveValue("");
  await signIn(second, "a00000002");
  await expect(projectPicker(second)).toBeVisible();
  await expect(operatorMenu(second)).toContainText("00000002");

  const third = await context.newPage();
  await third.goto("/");
  await expect(projectPicker(third)).toBeVisible();
  await expect(operatorMenu(third)).toContainText("00000002");
  // 同源换号同步到所有已打开标签：A 也切到新账号，而不是留在入口。
  await expect(projectPicker(page)).toBeVisible();
  await expect(operatorMenu(page)).toContainText("00000002");

  // 任一标签退出：所有标签回到入口，再开新标签不带入旧账号。
  await operatorMenu(third).click();
  await third.getByRole("menuitem", { name: "切换账号", exact: true }).click();
  await expect(second.getByTestId(entry)).toBeVisible();
  await expect(page.getByTestId(entry)).toBeVisible();
  const fourth = await context.newPage();
  await fourth.goto("/");
  await expect(fourth.getByTestId(entry)).toBeVisible();
  await expect(accountField(fourth)).toHaveValue("");
});

test("跨标签换号或退出清理旧需求定位，未登录的显式分享链接仍可进入", async ({
  page,
  context,
  browser,
}) => {
  test.setTimeout(60_000);
  const title = "按需求域筛选需求列表";
  const irId = "IR20990101000001";
  await page.goto("/");
  await signIn(page, "a00000001");
  await openProject(page, "协作平台开发");
  await page.getByRole("button", { name: `讨论需求 · ${title}`, exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`[?&]aireqIr=${irId}(?:&|$)`));
  await expect(page.getByTestId("aireq-agent-workspace")).toBeVisible();
  const shared = new URL(page.url());

  // 标签 B 换号：A 跟随新身份，但旧需求地址不能被新账号当成分享链接打开。
  const second = await context.newPage();
  await second.goto("/");
  await expect(projectPicker(second)).toBeVisible();
  await operatorMenu(second).click();
  await second.getByRole("menuitem", { name: "切换账号", exact: true }).click();
  await signIn(second, "a00000002");
  await expect(operatorMenu(second)).toContainText("00000002");
  await expect(operatorMenu(page)).toContainText("00000002");
  await expect(page).not.toHaveURL(/aireqIr=/);
  await expect(page.getByTestId("aireq-project-progress")).toBeVisible();

  // 再次进入需求讨论后由 B 退出：A 回到入口，地址同样不保留旧对象定位。
  await openProject(page, "协作平台开发");
  await page.getByRole("button", { name: `讨论需求 · ${title}`, exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`[?&]aireqIr=${irId}(?:&|$)`));
  await operatorMenu(second).click();
  await second.getByRole("menuitem", { name: "切换账号", exact: true }).click();
  await expect(page.getByTestId(entry)).toBeVisible();
  await expect(page).not.toHaveURL(/aireqIr=/);

  // 未登录时主动打开的显式分享链接仍按目标需求进入工作台。
  const anonymousContext = await browser.newContext({
    baseURL: e2eWebOrigin("yellow"),
    locale: "zh-CN",
  });
  try {
    const share = await anonymousContext.newPage();
    await share.goto(shared.href);
    await expect(share.getByTestId(entry)).toBeVisible();
    await expect(share).toHaveURL(new RegExp(`[?&]aireqIr=${irId}(?:&|$)`));
    await signIn(share, "a00000001");
    await expect(share.getByRole("button", { name: "返回需求共创", exact: true })).toBeVisible();
    await expect(share).toHaveURL(new RegExp(`[?&]aireqIr=${irId}(?:&|$)`));
  } finally {
    await anonymousContext.close();
  }
});

test("同源带入的账号每次进入都重新核对名单，被拒账号可原地换成准入账号", async ({
  page,
  context,
}) => {
  const denied = "当前账号未加入系统白名单，请联系管理员，或在此输入其他账号。";
  await page.goto("/");
  await signIn(page, "q99999999");
  await expect(page.getByRole("alert")).toContainText(denied);

  const second = await context.newPage();
  await second.goto("/");
  await expect(second.getByRole("alert")).toContainText(denied);
  await expect(accountField(second)).toBeEditable();
  await expect(accountField(second)).toHaveValue("q99999999");

  await accountField(second).fill("a00000001");
  await second.getByRole("button", { name: "进入工作台", exact: true }).click();
  await expect(projectPicker(second)).toBeVisible();
  // 同源换号会同步到旧标签，并重新按名单核对新账号。
  await expect(projectPicker(page)).toBeVisible();
  await expect(operatorMenu(page)).toContainText("00000001");

  const third = await context.newPage();
  await third.goto("/");
  await expect(projectPicker(third)).toBeVisible();
  await expect(operatorMenu(third)).toContainText("00000001");
});
