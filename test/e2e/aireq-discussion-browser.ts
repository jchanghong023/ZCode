import { fixtureEmployeeNumber } from "../anonymous-allowlist.ts";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { expect, type Locator, type Page } from "@playwright/test";
import { e2eRoot, e2eWebOrigin, type E2EZone } from "./runtime.ts";

export const yellowEmployee = "a00000001";
export const redAdministrator = "g00000000";
export const requirementsModelId = "zcode-chat";

export const discussionModelRoles = ["default", "smol", "slow", "task"] as const;
type DiscussionModelRole = (typeof discussionModelRoles)[number];

export function discussionModels(page: Page, composer: Locator) {
  const trigger = composer.getByRole("button", { name: "模型", exact: true });
  const dialog = page.getByRole("dialog", { name: "会话模型", exact: true });
  const row = (role: DiscussionModelRole) => dialog.getByRole("button", { name: role, exact: true });
  const openRole = async (role: DiscussionModelRole) => {
    await row(role).click();
    return page.getByRole("dialog", { name: `${role}模型`, exact: true });
  };
  const back = async (details: Locator) => {
    await details.getByRole("button", { name: "返回", exact: true }).click();
    await expect(dialog).toBeVisible();
  };
  const filterProvider = (details: Locator, provider: string) =>
    details.getByRole("button", { name: `供应商 ${provider}`, exact: true }).click();
  const choose = async (
    role: DiscussionModelRole,
    model: string,
    provider = "vidaimock-e2e",
  ) => {
    const details = await openRole(role);
    await filterProvider(details, provider);
    const option = details.getByRole("button", { name: `${provider}/${model}`, exact: true });
    await option.click();
    await expect(option).toHaveAttribute("aria-pressed", "true");
    await back(details);
    await expect(row(role)).toContainText(model);
    await expect(row(role)).toHaveAccessibleDescription(/本次会话已修改$/);
  };
  const restore = async (role: DiscussionModelRole, inheritedModel: string) => {
    const details = await openRole(role);
    const reset = details.getByRole("button", { name: "恢复默认模型", exact: true });
    await reset.click();
    await expect(reset).toHaveCount(0);
    await back(details);
    await expect(row(role)).toContainText(inheritedModel);
    await expect(row(role).getByRole("img", { name: "本次会话已修改", exact: true })).toHaveCount(0);
  };
  const close = async () => {
    await dialog.getByRole("button", { name: "关闭", exact: true }).click();
    await expect(dialog).toBeHidden();
  };
  return { trigger, dialog, row, openRole, back, filterProvider, choose, restore, close };
}

export type DiscussionAgent = "需求" | "方案";
export type DiscussionIR = { id: string; title: string };

export async function signIn(page: Page, employee: string) {
  const field = page.getByRole("textbox", { name: "账号", exact: true });
  const menu = page.getByRole("button", { name: /^工号与界面菜单，/ });
  await field.or(menu).first().waitFor();
  // 同源账号会跨标签带入：可能是正在连接、已连接，或被拒后重新可编辑。
  await expect
    .poll(async () => (await menu.count()) > 0 || (await field.isEditable()), {
      timeout: 30_000,
    })
    .toBe(true);
  if ((await menu.count()) > 0) {
    const stored = await page.evaluate(() => localStorage.getItem("zcode:employee-number"));
    if (stored === employee.toLowerCase()) return;
    // 同源换号会同步所有标签；需要两个不同身份时必须用独立浏览器 context。
    await menu.click();
    await page.getByRole("menuitem", { name: "切换账号", exact: true }).click();
  }
  await field.fill(employee);
  await page.getByRole("button", { name: "进入工作台", exact: true }).click();
}

export function discussionWorkDirectory(zone: E2EZone, project: string) {
  return join(e2eRoot(), `${zone}-discussion`, encodeURIComponent(project));
}

export async function configureDiscussionWorkspace(
  page: Page,
  zone: E2EZone,
  project: string,
  workDirectory = discussionWorkDirectory(zone, project),
): Promise<void> {
  await expect(page).toHaveURL((url) => url.origin === e2eWebOrigin(zone));
  await page.getByRole("button", { name: "设置", exact: true }).click();
  const settings = page.getByTestId("aireq-settings");
  await settings.getByRole("button", { name: "项目配置", exact: true }).click();
  await settings.getByRole("textbox", { name: "搜索项目", exact: true }).fill(project);
  const card = settings
    .getByRole("article")
    .filter({ has: page.getByRole("heading", { name: project, exact: true }) });
  await expect(card).toBeVisible();
  if (!(await card.getByText(workDirectory, { exact: true }).isVisible())) {
    // 配置写入只由固定管理员执行；独立 context 避免同源跨标签账号同步改写原页面身份。
    const origin = e2eWebOrigin(zone);
    const context = await page.context().browser()!.newContext({
      baseURL: origin,
      locale: "zh-CN",
    });
    const admin = await context.newPage();
    try {
      await admin.goto(origin);
      await signIn(admin, redAdministrator);
      await admin.getByRole("button", { name: "设置", exact: true }).click();
      const adminSettings = admin.getByTestId("aireq-settings");
      await adminSettings.getByRole("button", { name: "项目配置", exact: true }).click();
      await adminSettings.getByRole("textbox", { name: "搜索项目", exact: true }).fill(project);
      const adminCard = adminSettings
        .getByRole("article")
        .filter({ has: admin.getByRole("heading", { name: project, exact: true }) });
      await expect(adminCard).toBeVisible();
      await adminCard.getByRole("button", { name: "编辑配置", exact: true }).click();
      const form = admin.getByRole("dialog", { name: "编辑项目配置", exact: true });
      if (zone === "red") {
        const repository = form.getByRole("textbox", { name: "仓库地址", exact: true });
        if (!(await repository.inputValue())) {
          await repository.fill("https://example.invalid/e2e/red-discussion.git");
        }
      }
      await form.getByRole("textbox", { name: "工作目录", exact: true }).fill(workDirectory);
      await form.getByRole("button", { name: "保存配置", exact: true }).click();
      await expect(
        adminSettings.getByRole("status").filter({ hasText: "项目配置已保存。" }),
      ).toBeVisible();
      await expect(adminCard.getByText(workDirectory, { exact: true })).toBeVisible();
    } finally {
      await context.close();
    }
    // 原页面按当前身份重读共享配置，不继承管理员会话。
    await settings.getByRole("button", { name: "刷新项目", exact: true }).click();
    await expect(card.getByText(workDirectory, { exact: true })).toBeVisible();
  }
  await page.getByRole("button", { name: "返回工作区", exact: true }).click();
}

export function projectRequirementsEntry(scope: Page | Locator) {
  return scope.getByRole("button", { name: /^(?:查看)?项目全部需求$/ });
}

export async function showAllProjectRequirements(page: Page) {
  // 讨论链接重载后，返回列表会落在该 IR 的版本范围，而不是整个项目。
  await page.getByRole("combobox", { name: "版本范围", exact: true }).click();
  await page.getByRole("option", { name: "全部需求", exact: true }).click();
}

export async function openProject(page: Page, project: string) {
  await page.getByRole("combobox", { name: "项目", exact: true }).click();
  await page.getByRole("option", { name: project, exact: true }).click();
  await projectRequirementsEntry(page).click();
}

export async function openProjectRoles(page: Page) {
  // 顶栏早于项目目录显示；等首屏就绪，避免目录提交时标题的初始聚焦抢走 Enter。
  await expect(page.getByRole("button", { name: "需求共创", exact: true })).toBeEnabled();
  const permissions = page.getByRole("button", { name: "权限管理", exact: true });
  await permissions.press("Enter");
  await expect(permissions).toHaveAttribute("aria-expanded", "true");
  await page.getByRole("menuitem", { name: "项目角色", exact: true }).press("Enter");
  await expect(permissions).toHaveAttribute("aria-expanded", "false");
  await expect(page.getByRole("heading", { name: "项目角色", exact: true })).toBeVisible();
}

export async function pickDirectoryPerson(page: Page, trigger: Locator, account: string) {
  await trigger.click();
  await page.getByRole("combobox", { name: "搜索人员", exact: true }).fill(account);
  await page
    .getByRole("option")
    .filter({ has: page.getByText(fixtureEmployeeNumber(account), { exact: true }) })
    .click();
}

export async function confirmRedZoneSync(page: Page) {
  await page
    .getByRole("alertdialog", { name: "同步全部项目到红区？", exact: true })
    .getByRole("button", { name: "确认同步", exact: true })
    .click();
}

export interface StartDiscussionProjectOptions {
  workDirectory?: string;
  /**
   * 红区正式方案所依据的需求。只准备所选 IR：保留黄区已有正文或已定版版本，
   * 不批量改写其他 IR，也不改动其他测试项目。
   */
  requirements?: readonly DiscussionIR[];
}

async function yellowWorkDirectory(page: Page, project: string) {
  await page.getByRole("button", { name: "设置", exact: true }).click();
  const settings = page.getByTestId("aireq-settings");
  await settings.getByRole("button", { name: "项目配置", exact: true }).click();
  await settings.getByRole("textbox", { name: "搜索项目", exact: true }).fill(project);
  const card = settings
    .getByRole("article")
    .filter({ has: page.getByRole("heading", { name: project, exact: true }) });
  await expect(card).toBeVisible();
  const shown = (
    await card
      .locator("dt", { hasText: "工作目录" })
      .locator("xpath=following-sibling::dd[1]")
      .innerText()
  ).trim();
  await page.getByRole("button", { name: "返回工作区", exact: true }).click();
  if (shown && shown !== "尚未配置" && shown !== "Not configured") return shown;
  const fallback = discussionWorkDirectory("yellow", project);
  await configureDiscussionWorkspace(page, "yellow", project, fallback);
  return fallback;
}

async function collapseDiscussionDocuments(page: Page) {
  const pane = page.getByRole("complementary", { name: "右侧工作区", exact: true });
  const collapse = pane.getByRole("button", { name: "收起文档", exact: true });
  if (await collapse.isVisible()) await collapse.click();
  await expect(pane).toBeHidden();
}

async function confirmYellowRequirement(
  page: Page,
  project: string,
  ir: DiscussionIR,
  workDirectory: string,
) {
  const file = join(workDirectory, "docs", "areq", ir.id, "requirements.md");
  await mkdir(dirname(file), { recursive: true });
  const existing = existsSync(file) ? await readFile(file, "utf8").catch(() => "") : "";
  if (!existing.trim())
    await writeFile(
      file,
      `# ${ir.title}\n\n## 目标与范围\n\n${ir.title}的正式需求正文。\n\n## 业务验收标准\n\n完成${ir.title}的验收。\n`,
      "utf8",
    );

  await page.goto(e2eWebOrigin("yellow"));
  await signIn(page, redAdministrator);
  await openProject(page, project);
  await page.getByRole("button", { name: `查看文档 · ${ir.title}`, exact: true }).click();
  const docs = page.getByRole("region", { name: "需求文档", exact: true });
  await expect(docs).toBeVisible();
  const status = docs.locator("[data-aireq-version-status]");
  await expect(status).toHaveText(/V\d+ · (?:草稿|已定版)/u, { timeout: 10_000 });
  if (!(await status.innerText()).includes("已定版")) {
    const versionSelect = docs.getByRole("combobox", { name: "选择文档版本", exact: true });
    let previouslyConfirmed = false;
    if (await versionSelect.count()) {
      await versionSelect.click();
      previouslyConfirmed = (await page.getByRole("option").filter({ hasText: "已定版" }).count()) > 0;
      await page.keyboard.press("Escape");
    }
    if (!previouslyConfirmed) {
      const check = docs.getByRole("region", { name: "定版核对", exact: true });
      await check.getByRole("button", { name: "检查定版条件", exact: true }).click();
      const summary = check.getByRole("status");
      await expect(summary).toHaveText(/^需求 V\d+ · \d+ 个文件$/u);
      const [, version, files] = /^需求 V(\d+) · (\d+) 个文件$/u.exec(
        (await summary.innerText()).trim(),
      )!;
      await check
        .getByRole("button", {
          name: `确认需求 V${version} 定版（${files} 个文件）`,
          exact: true,
        })
        .click();
      await expect(docs).toContainText(`V${version} · 已定版`);
      await expect(docs).toContainText("确认人 00000000");
    }
  }
  await collapseDiscussionDocuments(page);
}

async function submitFullHandoff(page: Page, project: string) {
  await page.goto(e2eWebOrigin("yellow"));
  await signIn(page, redAdministrator);
  await openProject(page, project);
  await page.getByRole("button", { name: "项目交接", exact: true }).click();
  await page.getByRole("menuitem", { name: "同步全部项目到红区", exact: true }).click();
  await confirmRedZoneSync(page);
  await expect(page.getByText(/^已提交交接：/)).toBeVisible();
  await expect(
    page.getByRole("status", { name: "本次手动交接", exact: true }),
  ).toContainText(/发送已确认|发送已提交/, { timeout: 15_000 });
}

async function waitRedRequirementLanded(page: Page, ir: DiscussionIR) {
  if (
    await page
      .getByRole("button", { name: `讨论方案 · ${ir.title}`, exact: true })
      .isVisible()
  )
    return;
  await expect
    .poll(
      async () => {
        const refresh = page.getByRole("button", { name: "刷新项目", exact: true });
        await refresh.click();
        await expect(refresh).toBeEnabled();
        return page
          .getByRole("button", { name: `讨论方案 · ${ir.title}`, exact: true })
          .isVisible();
      },
      { timeout: 30_000, intervals: [500, 1_000] },
    )
    .toBe(true);
}

/**
 * 当前页面必须已在红区并登录。通过黄区真实定版、手动交接与红区落地，
 * 只准备调用方明确选择的 IR。
 */
export async function prepareRedRequirementBasis(
  page: Page,
  project: string,
  requirements: readonly DiscussionIR[],
  workDirectory = discussionWorkDirectory("red", project),
) {
  await expect(page).toHaveURL((url) => url.origin === e2eWebOrigin("red"));
  const browser = page.context().browser();
  if (!browser) throw new Error("准备红区需求依据需要浏览器 context。");
  const context = await browser.newContext({ locale: "zh-CN" });
  try {
    const yellow = await context.newPage();
    await yellow.goto(e2eWebOrigin("yellow"));
    await signIn(yellow, redAdministrator);
    if (requirements.length) {
      const directory = await yellowWorkDirectory(yellow, project);
      for (const ir of requirements) await confirmYellowRequirement(yellow, project, ir, directory);
    }
    await submitFullHandoff(yellow, project);
  } finally {
    await context.close();
  }
  await configureDiscussionWorkspace(page, "red", project, workDirectory);
  await openProject(page, project);
  for (const ir of requirements) await waitRedRequirementLanded(page, ir);
}

export async function startDiscussionProject(
  page: Page,
  zone: E2EZone,
  project: string,
  options: StartDiscussionProjectOptions = {},
) {
  if (zone === "red") {
    await page.goto(e2eWebOrigin("red"));
    await signIn(page, redAdministrator);
    await prepareRedRequirementBasis(
      page,
      project,
      options.requirements ?? [],
      options.workDirectory,
    );
    return;
  }
  await page.goto("/");
  await signIn(page, yellowEmployee);
  await configureDiscussionWorkspace(page, zone, project, options.workDirectory);
  await openProject(page, project);
}

export function discussionControls(page: Page, agent: DiscussionAgent) {
  const workspace = page.getByTestId("aireq-agent-workspace");
  return {
    workspace,
    timeline: workspace.getByTestId("v4-timeline"),
    composer: workspace.getByRole("textbox", { name: `${agent} Agent 消息`, exact: true }),
    composerGroup: workspace.getByTestId("v4-composer"),
    send: workspace.getByRole("button", { name: "发送", exact: true }),
    stop: workspace.getByRole("button", { name: "停止生成", exact: true }),
    back: workspace.getByRole("button", { name: "返回需求共创", exact: true }),
  };
}

export async function openDiscussion(page: Page, agent: DiscussionAgent, ir: DiscussionIR) {
  await page
    .getByRole("button", { name: `讨论${agent} · ${ir.title}`, exact: true })
    .press("Enter");
  await expect(page).toHaveURL((url) => url.searchParams.get("aireqIr") === ir.id);
  const chat = discussionControls(page, agent);
  await expect(chat.workspace.getByRole("heading", { name: ir.title, exact: true })).toBeFocused();
  await expect(chat.composer).toBeEditable();
  return chat;
}
