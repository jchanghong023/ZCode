import { fixtureEmployeeNumber } from "../anonymous-allowlist.ts";
import { join } from "node:path";
import { expect, type Locator, type Page } from "@playwright/test";
import { e2eRoot, e2eWebOrigin, type E2EZone } from "./runtime.ts";

export const yellowEmployee = "a00000001";
export const redAdministrator = "g00000000";
export const requirementsModelId = "zcode-chat";

export type DiscussionAgent = "需求" | "方案";
export type DiscussionIR = { id: string; title: string };

export async function signIn(page: Page, employee: string) {
  await page.getByRole("textbox", { name: "账号", exact: true }).fill(employee);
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
    // The normal settings form supplies the online catalogue ID and CAS revision to projects.saveRepository.
    await card.getByRole("button", { name: "编辑配置", exact: true }).click();
    const form = page.getByRole("dialog", { name: "编辑项目配置", exact: true });
    if (zone === "red") {
      const repository = form.getByRole("textbox", { name: "仓库地址", exact: true });
      if (!(await repository.inputValue())) {
        await repository.fill("https://example.invalid/e2e/red-discussion.git");
      }
    }
    await form.getByRole("textbox", { name: "工作目录", exact: true }).fill(workDirectory);
    await form.getByRole("button", { name: "保存配置", exact: true }).click();
    await expect(
      settings.getByRole("status").filter({ hasText: "项目配置已保存。" }),
    ).toBeVisible();
    await expect(card.getByText(workDirectory, { exact: true })).toBeVisible();
  }
  await page.getByRole("button", { name: "返回工作区", exact: true }).click();
}

export function projectRequirementsEntry(scope: Page | Locator) {
  return scope.getByRole("button", { name: /^(?:查看)?项目全部需求$/ });
}

export async function openProject(page: Page, project: string) {
  await page.getByRole("combobox", { name: "项目", exact: true }).click();
  await page.getByRole("option", { name: project, exact: true }).click();
  await projectRequirementsEntry(page).click();
}

export async function openProjectRoles(page: Page) {
  await page.getByRole("button", { name: "权限管理", exact: true }).click();
  await page.getByRole("menuitem", { name: "项目角色", exact: true }).click();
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

export async function startDiscussionProject(
  page: Page,
  zone: E2EZone,
  project: string,
  workDirectory?: string,
) {
  await page.goto("/");
  await signIn(page, zone === "red" ? redAdministrator : yellowEmployee);
  if (zone === "red") {
    await openProject(page, project);
    await page.getByRole("button", { name: "项目交接", exact: true }).click();
    await page.getByRole("menuitem", { name: "同步全部项目到红区", exact: true }).click();
    await confirmRedZoneSync(page);
    await expect(page.getByText(/^已提交交接：/)).toBeVisible();
    await page.goto(e2eWebOrigin(zone));
    await signIn(page, redAdministrator);
  }
  await configureDiscussionWorkspace(page, zone, project, workDirectory);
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
