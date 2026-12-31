import { confirmRedZoneSync } from "./aireq-discussion-browser.ts";
import { fixtureEmployeeNumber } from "../anonymous-allowlist.ts";
import {
  openProjectRoles as openRolesNavigation,
  pickDirectoryPerson,
  signIn as signInShared,
} from "./aireq-discussion-browser.ts";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { Database } from "bun:sqlite";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  configureDiscussionWorkspace,
  discussionControls,
  openProject,
  prepareRedRequirementBasis,
  projectRequirementsEntry,
} from "./aireq-discussion-browser.ts";
import { e2ePaths, e2eRoot, e2eWebOrigin } from "./runtime.ts";
import { USER_INSTRUCTIONS_MAX_BYTES } from "@zcode/shared";

import { holdAIReqReply } from "./aireq-navigation-transport.ts";

const project = "协作平台开发";
const administrator = "g00000000";
const member = "a00000273";
const exact = (name: string) => ({ name, exact: true });

async function signIn(page: Page, employee = administrator, url = "/") {
  await page.goto(url);
  // 同源账号会跨标签带入；不同账号由共享 helper 走换号流程。
  await signInShared(page, employee);
}

async function leaveSettings(page: Page) {
  // 设置页使工作台 inert，顶栏的「设置」「权限管理」入口在设置打开时不可见。
  if (await page.getByTestId("aireq-settings").isVisible()) {
    await page.getByRole("button", exact("返回工作区")).click();
  }
}

async function openSettings(page: Page, section: string) {
  await leaveSettings(page);
  const settings = page.getByTestId("aireq-settings");
  await page.getByRole("button", exact("设置")).click();
  await settings.getByRole("button", exact(section)).click();
}

type Catalogue = {
  projects: { id: string; name: string; domains: { id: string; name: string }[] }[];
  issues: {
    projectId: string;
    comments: unknown[];
    record: {
      id: string;
      businessNo: string;
      domain: string;
      name: string;
      description: string;
      pi: string | null;
      piName: string | null;
      process: string;
      creator: string;
      submitter: string;
      createDate: string;
    };
  }[];
  nextSequence: number;
};

function updateCatalogue(update: (state: Catalogue) => void) {
  const db = new Database(e2ePaths("yellow").cloudDragonDb, { create: false });
  try {
    db.exec("PRAGMA busy_timeout = 5000");
    db.transaction(() => {
      const row = db.query<{ data: string }, []>("SELECT data FROM catalogue WHERE id = 1").get();
      if (!row) throw new Error("离线云龙目录应由工作台启动初始化。");
      const state = JSON.parse(row.data) as Catalogue;
      update(state);
      db.query("UPDATE catalogue SET data = ? WHERE id = 1").run(JSON.stringify(state));
    }).immediate();
  } finally {
    db.close();
  }
}

function addSourceProject(name: string, title: string) {
  const suffix = randomUUID().slice(0, 8);
  const domain = { id: "990001", name };
  const project = { id: `e2e${suffix}`, name: `${name}开发 ${suffix}`, domains: [domain] };
  const record = {
    id: `${Math.floor(10_000_000 + Math.random() * 89_999_999)}`,
    businessNo: `IR20990101${Math.floor(100_000 + Math.random() * 900_000)}`,
    domain: domain.id,
    name: title,
    description: "设置刷新验收用原始需求。",
    pi: null,
    piName: null,
    process: "分析",
    creator: "a00000001",
    submitter: "a00000001",
    createDate: "2026-10-01 09:00:00",
  };
  updateCatalogue((state) => {
    state.projects.push(project);
    state.issues.push({ projectId: project.id, record, comments: [] });
  });
  return {
    project,
    remove() {
      updateCatalogue((state) => {
        state.projects = state.projects.filter(({ id }) => id !== project.id);
        state.issues = state.issues.filter(({ projectId }) => projectId !== project.id);
      });
    },
  };
}

async function withCleanup<T>(action: () => Promise<T>, cleanup: () => Promise<void>): Promise<T> {
  let result!: T;
  try {
    result = await action();
  } catch (error) {
    try {
      await cleanup();
    } catch {
      // 清理失败不能覆盖测试主体的原始异常。
    }
    throw error;
  }
  await cleanup();
  return result;
}

async function selectOption(page: Page, field: Locator, name: string | RegExp) {
  await field.click();
  await page.getByRole("option", { name, exact: true }).click();
}

async function withFreshAdmin(page: Page, action: (fresh: Page) => Promise<void>) {
  // 同源标签共享账号：管理员若与原页面身份不同，必须在独立 context，避免换号同步原页面。
  const browser = page.context().browser();
  if (!browser) throw new Error("独立管理员需要浏览器 context。");
  const context = await browser.newContext({
    baseURL: new URL(page.url()).origin,
    locale: "zh-CN",
  });
  return withCleanup(
    async () => {
      const fresh = await context.newPage();
      await signIn(fresh);
      await action(fresh);
    },
    () => context.close(),
  );
}

async function saveAndExpectReceipt(page: Page, button: string, receipt: string) {
  await page.getByRole("button", exact(button)).click();
  await expect(page.getByRole("status").filter({ hasText: receipt })).toBeVisible();
}

async function chooseProject(page: Page) {
  await selectOption(page, page.getByRole("combobox", exact("项目")), project);
}

async function openRoles(page: Page) {
  await leaveSettings(page);
  await openRolesNavigation(page);
  await chooseProject(page);
}

const developerList = (page: Page) => page.getByRole("table", exact("开发名单"));
const memberRow = (page: Page) =>
  developerList(page)
    .getByRole("row")
    .filter({ hasText: fixtureEmployeeNumber(member) });
const removeMember = (page: Page) =>
  memberRow(page).getByRole("button", exact(`从开发名单删除 ${fixtureEmployeeNumber(member)}`));
const addDeveloper = (page: Page) => page.getByRole("button", exact("添加开发成员"));
const roleSummary = (page: Page) => page.getByRole("status").filter({ hasText: "我的项目角色：" });

async function deleteDeveloper(page: Page) {
  await removeMember(page).click();
  const dialog = page.getByRole("dialog", exact("删除角色成员"));
  await dialog.getByRole("button", exact("确认删除")).click();
  // 模态弹窗会把名单移出无障碍树；先确认删除成功关闭，再查名单。
  await expect(dialog).toBeHidden();
  await expect(memberRow(page)).toHaveCount(0);
}

test("外观设置即时切换工作台主题，刷新后恢复钴蓝日间", async ({ page }) => {
  await signIn(page);
  await openSettings(page, "外观");
  const theme = page.getByRole("combobox", exact("界面主题"));
  await expect(page.getByText(/刷新后恢复钴蓝日间/)).toBeVisible();
  await selectOption(page, theme, "动效主题");
  await page.getByRole("button", exact("返回工作区")).click();
  const motion = page.getByRole("switch", exact("动效主题"));
  await expect(motion).toBeChecked();

  await page.reload();
  await expect(motion).not.toBeChecked();
});

test("红区项目配置拒绝无效分支，确认丢弃后恢复原配置", async ({ page }) => {
  await signIn(page);
  await openProject(page, project);
  await page.getByRole("button", exact("项目交接")).click();
  await page.getByRole("menuitem", exact("同步全部项目到红区")).click();
  await confirmRedZoneSync(page);
  await expect(page.getByText(/^已提交交接：/)).toBeVisible();
  await signIn(page, administrator, e2eWebOrigin("red"));
  await openSettings(page, "项目配置");
  await page.getByRole("textbox", exact("搜索项目")).fill(project);
  const card = page.getByRole("article").filter({ has: page.getByRole("heading", exact(project)) });
  const edit = card.getByRole("button", exact("编辑配置"));
  const form = page.getByRole("dialog", exact("编辑项目配置"));
  const branch = form.getByRole("textbox", exact("默认分支"));
  await edit.click();
  const originalBranch = await branch.inputValue();
  await form.getByRole("textbox", exact("仓库地址")).fill("https://example.invalid/e2e/branch.git");
  await form.getByRole("textbox", exact("工作目录")).fill(join(e2eRoot(), "invalid-branch-check"));
  await branch.fill("invalid branch");
  await form.getByRole("button", exact("保存配置")).click();
  await expect(form.getByRole("alert")).toHaveText("请输入有效的默认分支名称。");
  await expect(branch).toBeFocused();
  await expect(branch).toHaveValue("invalid branch");

  await branch.fill("another invalid branch");
  await branch.press("Escape");
  const gate = page.getByRole("dialog", exact("保存更改？"));
  await gate.getByRole("button", exact("保存并离开")).press("Enter");
  await expect(gate).toBeHidden();
  await expect(form.getByRole("alert")).toHaveText("请输入有效的默认分支名称。");
  await expect(branch).toBeFocused();
  await expect(branch).toHaveValue("another invalid branch");

  await form.getByRole("button", exact("取消")).click();
  await gate.getByRole("button", exact("丢弃")).click();
  await expect(form).toBeHidden();
  await expect(edit).toBeFocused();
  await edit.click();
  await expect(branch).toHaveValue(originalBranch);
});

test("黄区只编辑工作目录，保存失败时保留草稿，修正后保存", async ({ page }) => {
  const directory = await mkdtemp(join(e2eRoot(), "settings-repository-"));
  const blocked = join(directory, "regular-file");
  const working = join(directory, "actual-worktree");
  const name = "模型库开发";
  await writeFile(blocked, "not a work directory");
  try {
    await signIn(page);
    await openSettings(page, "项目配置");
    const picker = page.getByRole("textbox", exact("搜索项目"));
    const card = page.getByRole("article").filter({ has: page.getByRole("heading", exact(name)) });
    await picker.fill(name);
    await expect(card).toBeVisible();
    for (const text of ["仓库地址", "默认分支", "代码源待配置"]) {
      await expect(card.getByText(text, { exact: true })).toHaveCount(0);
    }
    const edit = card.getByRole("button", exact("编辑配置"));
    await edit.press("Enter");
    const form = page.getByRole("dialog", exact("编辑项目配置"));
    await expect(form.getByRole("textbox", exact("仓库地址"))).toHaveCount(0);
    await expect(form.getByRole("textbox", exact("默认分支"))).toHaveCount(0);
    const workDirectory = form.getByRole("textbox", exact("工作目录"));
    await workDirectory.fill(blocked);
    const cancel = form.getByRole("button", exact("取消"));
    await cancel.press("Enter");
    const gate = page.getByRole("dialog", exact("保存更改？"));
    await gate.getByRole("button", exact("保存并离开")).press("Enter");
    await expect(gate.getByRole("alert")).toContainText("保存失败");
    await gate.getByRole("button", exact("取消")).press("Enter");
    await expect(cancel).toBeFocused();
    await expect(form.getByRole("alert")).toContainText(/工作目录|路径/);
    await expect(workDirectory).toHaveValue(blocked);
    await expect(workDirectory).toBeEditable();
    await workDirectory.fill(working);
    await cancel.press("Enter");
    await gate.getByRole("button", exact("保存并离开")).press("Enter");
    await expect(gate).toBeHidden();
    await expect(form).toBeHidden();
    await expect(card).toContainText(working);
    await expect(edit).toBeFocused();
    await page.reload();
    await openSettings(page, "项目配置");
    await picker.fill("actual-worktree");
    await expect(page.getByRole("article")).toHaveCount(1);
    await expect(card).toContainText(working);
  } finally {
    await rm(blocked, { force: true });
    // Leave the configured worktree available to the real service until the isolated run is removed.
  }
});

test("项目配置编辑入口按本项目开发角色授权，普通成员只读且名单变更即时生效", async ({ page }) => {
  const editFor = (target: Page) =>
    target
      .getByRole("article")
      .filter({ has: target.getByRole("heading", exact(project)) })
      .getByRole("button", exact("编辑配置"));
  const openConfig = async (target: Page) => {
    await openSettings(target, "项目配置");
    await target.getByRole("textbox", exact("搜索项目")).fill(project);
    await expect(editFor(target)).toBeVisible();
  };
  await withCleanup(
    async () => {
      await signIn(page, member);
      await openConfig(page);
      await expect(editFor(page)).toBeDisabled();
      // 只读成员仍能看到项目配置事实，不因缺少开发角色丢失查阅能力。
      await expect(
        page
          .getByRole("article")
          .filter({ has: page.getByRole("heading", exact(project)) }),
      ).toContainText("工作目录");

      await withFreshAdmin(page, async (fresh) => {
        await openRoles(fresh);
        await addDeveloper(fresh).click();
        await pickDirectoryPerson(
          fresh,
          developerList(fresh).getByRole("button", exact("选择成员")),
          member,
        );
        await developerList(fresh).getByRole("button", exact("确认添加")).click();
        await expect(memberRow(fresh)).toBeVisible();
      });

      // 名单广播后原页面按当前工号重读角色，无需换号或重登。
      await openConfig(page);
      await expect(editFor(page)).toBeEnabled();

      await withFreshAdmin(page, async (fresh) => {
        await openRoles(fresh);
        await deleteDeveloper(fresh);
      });

      await openConfig(page);
      await expect(editFor(page)).toBeDisabled();
    },
    async () => {
      await withFreshAdmin(page, async (fresh) => {
        await openRoles(fresh);
        if (await memberRow(fresh).isVisible()) await deleteDeveloper(fresh);
      });
    },
  );
});

test("红区项目配置仅开发或管理员可编辑，仅测试成员只读", async ({ page, browser }) => {
  test.setTimeout(90_000);
  const actor = "a00000274";
  const red = e2eWebOrigin("red");
  const testerRow = (target: Page) =>
    target
      .getByRole("table", exact("测试名单"))
      .getByRole("row")
      .filter({ hasText: fixtureEmployeeNumber(actor) });
  const editFor = (target: Page) =>
    target
      .getByRole("article")
      .filter({ has: target.getByRole("heading", exact(project)) })
      .getByRole("button", exact("编辑配置"));

  await signIn(page);
  await openProject(page, project);
  await page.getByRole("button", exact("项目交接")).click();
  await page.getByRole("menuitem", exact("同步全部项目到红区")).click();
  await confirmRedZoneSync(page);
  await expect(page.getByText(/^已提交交接：/)).toBeVisible();

  await signIn(page, administrator, red);
  await openRolesNavigation(page);
  await chooseProject(page);
  await page.getByRole("button", exact("添加测试成员")).click();
  await pickDirectoryPerson(
    page,
    page.getByRole("table", exact("测试名单")).getByRole("button", exact("选择成员")),
    actor,
  );
  await page.getByRole("table", exact("测试名单")).getByRole("button", exact("确认添加")).click();
  await expect(testerRow(page)).toBeVisible();

  const testerContext = await browser.newContext({ baseURL: red, locale: "zh-CN" });
  const tester = await testerContext.newPage();
  await withCleanup(
    async () => {
      await openSettings(page, "项目配置");
      await page.getByRole("textbox", exact("搜索项目")).fill(project);
      await expect(editFor(page)).toBeEnabled();

      await signIn(tester, actor, red);
      await openSettings(tester, "项目配置");
      await tester.getByRole("textbox", exact("搜索项目")).fill(project);
      await expect(editFor(tester)).toBeDisabled();
    },
    async () => {
      await testerContext.close();
      await openRoles(page);
      if (await testerRow(page).isVisible()) {
        await testerRow(page)
          .getByRole("button", exact(`从测试名单删除 ${fixtureEmployeeNumber(actor)}`))
          .click();
        await page
          .getByRole("dialog", exact("删除角色成员"))
          .getByRole("button", exact("确认删除"))
          .click();
        await expect(testerRow(page)).toHaveCount(0);
      }
    },
  );
});

test("设置键盘入口使工作台 inert，历史取消保留草稿，保存后恢复入口焦点", async ({ page }) => {
  await signIn(page);
  const navigation = page.getByTestId("aireq-workflow-root");
  // 初始项目读完时会聚焦总览标题，设置键盘操作从已就绪的工作台开始。
  await expect(navigation.getByRole("button", exact("需求共创"))).toBeEnabled();
  const entry = navigation.getByRole("button", exact("设置"));
  await entry.press("Enter");
  const settings = page.getByTestId("aireq-settings");
  const back = settings.getByRole("button", exact("返回工作区"));
  await expect(back).toBeFocused();
  await expect(navigation).toBeAttached();
  await expect(navigation).toBeHidden();
  expect(await navigation.evaluate((element) => Boolean(element.closest("[inert]")))).toBe(true);
  await settings.getByRole("button", exact("AI 配置")).click();
  const editor = settings.getByRole("textbox", exact("追加指令"));
  const original = await editor.inputValue();
  const edited = "先说明验收范围，再写用例。";
  try {
    await editor.fill(edited);
    const help = settings.getByRole("button", exact("帮助"));
    await help.press("Enter");
    await expect(page.getByRole("dialog", exact("业务流程帮助"))).toBeVisible();
    await expect(page.getByRole("dialog", exact("保存更改？"))).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(help).toBeFocused();
    await expect(editor).toHaveValue(edited);
    await editor.focus();
    const beforeUnload = page.waitForEvent("dialog");
    await page.close({ runBeforeUnload: true });
    const native = await beforeUnload;
    expect(native.type()).toBe("beforeunload");
    await native.dismiss();
    await expect(editor).toHaveValue(edited);

    const gate = page.getByRole("dialog", exact("保存更改？"));
    const cancel = gate.getByRole("button", exact("取消"));
    await page.goBack();
    await expect(cancel).toBeFocused();
    await cancel.press("Escape");
    await expect(editor).toBeFocused();
    await expect(editor).toHaveValue(edited);
    await expect(navigation).toBeHidden();

    await page.goBack();
    await expect(gate).toBeVisible();
    await page.keyboard.press("ControlOrMeta+s");
    await expect(settings).toBeHidden();
    await expect(entry).toBeFocused();
    await expect(navigation).toBeVisible();
    await entry.press("Enter");
    await expect(settings.getByRole("heading", exact("Agent 指令"))).toBeAttached();
    await expect(editor).toHaveValue(edited);
  } finally {
    await withFreshAdmin(page, async (fresh) => {
      await openSettings(fresh, "AI 配置");
      const field = fresh.getByRole("textbox", exact("追加指令"));
      if ((await field.inputValue()) !== original) {
        await field.fill(original);
        await saveAndExpectReceipt(fresh, "保存", "追加指令已保存。");
      }
    });
  }
});

test("Agent 指令按 UTF-8 字节限制保存，超限保留草稿且上限值可持久化", async ({ page }) => {
  // 规格 Scenario 明确在 1100×700 下核对超限提示与吸底操作区可见。
  await page.setViewportSize({ width: 1100, height: 700 });
  await signIn(page);
  const openInstructions = (target: Page) => openSettings(target, "AI 配置");
  const instructions = (target: Page) => target.getByRole("textbox", exact("追加指令"));
  const saveInstructions = (target: Page) =>
    saveAndExpectReceipt(target, "保存", "追加指令已保存。");
  await openInstructions(page);
  const editor = instructions(page);
  const original = await editor.inputValue();
  const characters = Math.floor(USER_INSTRUCTIONS_MAX_BYTES / 3);
  const atLimit = "界".repeat(characters) + "!".repeat(USER_INSTRUCTIONS_MAX_BYTES % 3);
  const overLimit = `${atLimit}!!`;
  try {
    await editor.fill(overLimit);
    const warning = /需求 Agent（超出 2 字节）/;
    await expect(page.getByRole("alert")).toHaveText(warning);
    await expect(page.getByRole("button", exact("编辑超限指令"))).toBeInViewport({ ratio: 1 });
    await expect(page.getByRole("button", exact("保存"))).toBeDisabled();
    await page.getByRole("button", exact("返回工作区")).click();
    const gate = page.getByRole("dialog", exact("保存更改？"));
    await expect(gate.getByRole("alert")).toHaveText(warning);
    await expect(gate.getByRole("button", exact("保存并离开"))).toBeDisabled();
    await gate.getByRole("button", exact("取消")).click();
    expect(Buffer.byteLength(await editor.inputValue())).toBe(USER_INSTRUCTIONS_MAX_BYTES + 2);

    await editor.fill(atLimit);
    await saveInstructions(page);
    await page.reload();
    await openInstructions(page);
    const saved = await instructions(page).inputValue();
    expect(Buffer.byteLength(saved)).toBe(USER_INSTRUCTIONS_MAX_BYTES);
    expect(saved === atLimit, "刷新后应保留完整的多字节指令").toBe(true);

    // 显式保存空值后刷新仍为空，不用默认模板回填。
    await editor.fill("");
    await saveInstructions(page);
    await page.reload();
    await openInstructions(page);
    await expect(instructions(page)).toHaveValue("");
  } finally {
    await withFreshAdmin(page, async (fresh) => {
      await openInstructions(fresh);
      const field = instructions(fresh);
      if ((await field.inputValue()) === original) return;
      await field.fill(original);
      await saveInstructions(fresh);
    });
  }
});

test("Agent 指令跨角色保留独立草稿，键盘校验和放弃确认不会误保存", async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 700 });
  await signIn(page);
  await openSettings(page, "AI 配置");
  const agent = page.getByRole("combobox", exact("选择 Agent"));
  const editor = page.getByRole("textbox", exact("追加指令"));
  const historyRule = "禁止通过工具读取、搜索或引用任何 Agent 会话记录";
  const scoutBudget = "每个问题最多调用 2 次搜索工具、3 次读取工具";
  const firstOriginal = await editor.inputValue();
  expect(firstOriginal.match(/^## .+$/gm)).toEqual([
    "## 所有代理通用规则",
    "## 需求调研与 Scan 任务分配",
    "## Scan 调用额度与停止条件",
    "## 背景与目标",
    "## 需求范围",
    "## 需求详情",
    "## 验收标准",
  ]);
  expect(firstOriginal).toContain(historyRule);
  expect(firstOriginal).toContain(scoutBudget);
  expect(firstOriginal).toContain("已授权的知识库、公开网页搜索和当前项目工作目录内的文件");
  const detail = firstOriginal.slice(
    firstOriginal.indexOf("## 需求详情"),
    firstOriginal.indexOf("## 验收标准"),
  );
  expect(detail).toContain("业务场景");
  expect(detail).toContain("待确认事项");
  await selectOption(page, agent, "方案 Agent");
  const solutionDefault = await editor.inputValue();
  expect(solutionDefault.match(/^## .+$/gm)).toEqual([
    "## 所有代理通用规则",
    "## 方案调研与 Scout 任务分配",
    "## Scout 调用额度与停止条件",
  ]);
  expect(solutionDefault).toContain(historyRule);
  expect(solutionDefault).toContain(scoutBudget);
  await selectOption(page, agent, "方案评审 Agent");
  const solutionReviewDefault = await editor.inputValue();
  expect(solutionReviewDefault).toContain(historyRule);
  expect(solutionReviewDefault).not.toContain(scoutBudget);
  await selectOption(page, agent, "需求 Agent");
  const firstDraft =
    "界".repeat(Math.floor(USER_INSTRUCTIONS_MAX_BYTES / 3)) +
    "!".repeat((USER_INSTRUCTIONS_MAX_BYTES % 3) + 2);
  const secondDraft = "评审时分别引用需求与验收条目。";
  await editor.fill(firstDraft);
  await selectOption(page, agent, "需求评审 Agent");
  const secondOriginal = await editor.inputValue();
  expect(secondOriginal).toContain(historyRule);
  expect(secondOriginal).toContain("所在章节、具体问题、影响和修改建议");
  expect(secondOriginal).not.toContain("云龙原文");
  await editor.fill(secondDraft);
  await page.keyboard.press("ControlOrMeta+s");
  await expect(page.getByRole("alert")).toHaveText(
    "请缩短指令后再保存：需求 Agent（超出 2 字节）。",
  );
  await expect(page.getByRole("status").filter({ hasText: "保存适用于全部草稿" })).toContainText(
    "需求 Agent、需求评审 Agent",
  );
  await page.getByRole("button", exact("编辑超限指令")).press("Enter");
  await expect(editor).toBeFocused();
  await expect(editor).toHaveAccessibleDescription(/超出 2 字节/);
  expect(Buffer.byteLength(await editor.inputValue())).toBe(USER_INSTRUCTIONS_MAX_BYTES + 2);
  const firstValid = "请先说明业务边界。";
  await editor.fill(firstValid);
  const discard = page.getByRole("button", exact("放弃全部草稿"));
  await discard.press("Enter");
  const confirm = page.getByRole("alertdialog", exact("放弃全部草稿？"));
  const keep = confirm.getByRole("button", exact("继续编辑"));
  await expect(keep).toBeFocused();
  await keep.press("ControlOrMeta+s");
  await keep.press("Escape");
  await expect(discard).toBeFocused();
  await expect(editor).toHaveValue(firstValid);
  await selectOption(page, agent, "需求评审 Agent · 未保存");
  await expect(editor).toHaveValue(secondDraft);
  await discard.press("Enter");
  await confirm.getByRole("button", exact("放弃全部草稿")).press("Enter");
  await expect(agent).toBeFocused();
  await expect(editor).toHaveValue(secondOriginal);
  await selectOption(page, agent, "需求 Agent");
  await expect(editor).toHaveValue(firstOriginal);

  const saveInstructions = (target: Page) =>
    saveAndExpectReceipt(target, "保存", "追加指令已保存。");
  try {
    await editor.fill(firstValid);
    await selectOption(page, agent, "需求评审 Agent");
    await editor.fill(secondDraft);
    await page.keyboard.press("ControlOrMeta+s");
    await expect(page.getByRole("status").filter({ hasText: "追加指令已保存。" })).toBeVisible();
    await page.reload();
    await openSettings(page, "AI 配置");
    await expect(editor).toHaveValue(firstValid);
    await selectOption(page, agent, "需求评审 Agent");
    await expect(editor).toHaveValue(secondDraft);

    await editor.fill("");
    await saveInstructions(page);
    await page.reload();
    await openSettings(page, "AI 配置");
    await expect(editor).toHaveValue(firstValid);
    await selectOption(page, agent, "需求评审 Agent");
    await expect(editor).toHaveValue("");
  } finally {
    await withFreshAdmin(page, async (fresh) => {
      await openSettings(fresh, "AI 配置");
      const field = fresh.getByRole("textbox", exact("追加指令"));
      const role = fresh.getByRole("combobox", exact("选择 Agent"));
      await field.fill(firstOriginal);
      await selectOption(fresh, role, "需求评审 Agent");
      await field.fill(secondOriginal);
      if (await fresh.getByRole("button", exact("保存")).isEnabled()) await saveInstructions(fresh);
    });
  }
});

test("追加指令保存后回读到另一人的修改，下次保存不覆盖该角色", async ({ page }) => {
  test.setTimeout(60_000);
  const transport = await holdAIReqReply(page);
  await signIn(page);
  const field = (target: Page) => target.getByRole("textbox", exact("追加指令"));
  const select = (target: Page, name: string) =>
    selectOption(target, target.getByRole("combobox", exact("选择 Agent")), name);
  const save = (target: Page) => saveAndExpectReceipt(target, "保存", "追加指令已保存。");
  await openSettings(page, "AI 配置");
  const first = await field(page).inputValue();
  await select(page, "方案 Agent");
  const second = await field(page).inputValue();
  await select(page, "需求 Agent");
  try {
    await field(page).fill("先提交的需求指令");
    const committed = transport("prompts.save");
    await page.getByRole("button", exact("保存")).click();
    const receipt = await committed;
    try {
      await withFreshAdmin(page, async (other) => {
        await openSettings(other, "AI 配置");
        await expect(field(other)).toHaveValue("先提交的需求指令");
        await select(other, "方案 Agent");
        await field(other).fill("随后保存的方案指令");
        await save(other);
      });
    } finally {
      receipt.release();
    }
    await expect(field(page)).toBeEditable();
    await expect(page.getByRole("button", exact("保存"))).toBeDisabled();
    await field(page).fill(first);
    await save(page);
    await page.reload();
    await openSettings(page, "AI 配置");
    await select(page, "方案 Agent");
    await expect(field(page)).toHaveValue("随后保存的方案指令");
  } finally {
    await withFreshAdmin(page, async (fresh) => {
      await openSettings(fresh, "AI 配置");
      await field(fresh).fill(first);
      await select(fresh, "方案 Agent");
      await field(fresh).fill(second);
      if (await fresh.getByRole("button", exact("保存")).isEnabled()) await save(fresh);
    });
  }
});

test("Agent 指令版本冲突后重读新基线并保留草稿，显式重试才保存", async ({ page }) => {
  await signIn(page);
  const openInstructions = (target: Page) => openSettings(target, "AI 配置");
  const instructions = (target: Page) => target.getByRole("textbox", exact("追加指令"));
  const agent = (target: Page) => target.getByRole("combobox", exact("选择 Agent"));
  await openInstructions(page);
  const originalFirst = await instructions(page).inputValue();
  await selectOption(page, agent(page), "方案 Agent");
  const originalSecond = await instructions(page).inputValue();
  await selectOption(page, agent(page), "需求评审 Agent");
  const originalThird = await instructions(page).inputValue();
  await selectOption(page, agent(page), "需求 Agent");

  const firstDraft = "需求 Agent 的本地草稿。";
  const thirdDraft = "需求评审 Agent 的本地草稿。";
  const secondByOther = "另一实例修改的方案 Agent 指令。";
  const other = await page.context().newPage();
  try {
    await signIn(other);
    await openInstructions(other);
    // 两页挂载时读到同一 revision；另一页只改本页未编辑的角色。
    await selectOption(other, agent(other), "方案 Agent");
    await instructions(other).fill(secondByOther);
    await saveAndExpectReceipt(other, "保存", "追加指令已保存。");

    await instructions(page).fill(firstDraft);
    await selectOption(page, agent(page), "需求评审 Agent");
    await instructions(page).fill(thirdDraft);
    await page.getByRole("button", exact("保存")).click();
    await expect(page.getByRole("alert")).toContainText("追加指令版本已变化");

    // 重读只叠回本页真正编辑过的角色；他人改过的非编辑角色取远端值。
    await expect(instructions(page)).toHaveValue(thirdDraft);
    await selectOption(page, agent(page), "需求 Agent · 未保存");
    await expect(instructions(page)).toHaveValue(firstDraft);
    await selectOption(page, agent(page), "方案 Agent");
    await expect(instructions(page)).toHaveValue(secondByOther);
    // 自动重读成功后旧基线入口应消失，显式重试可保存。
    await expect(page.getByRole("button", exact("重读已保存指令"))).toHaveCount(0);
    await saveAndExpectReceipt(page, "保存", "追加指令已保存。");

    await page.reload();
    await openInstructions(page);
    await expect(instructions(page)).toHaveValue(firstDraft);
    await selectOption(page, agent(page), "方案 Agent");
    await expect(instructions(page)).toHaveValue(secondByOther);
    await selectOption(page, agent(page), "需求评审 Agent");
    await expect(instructions(page)).toHaveValue(thirdDraft);
  } finally {
    await withFreshAdmin(page, async (fresh) => {
      await openInstructions(fresh);
      const field = instructions(fresh);
      const roleField = agent(fresh);
      for (const [name, value] of [
        ["需求 Agent", originalFirst],
        ["方案 Agent", originalSecond],
        ["需求评审 Agent", originalThird],
      ] as const) {
        await selectOption(fresh, roleField, name);
        await field.fill(value);
      }
      const save = fresh.getByRole("button", exact("保存"));
      if (await save.isEnabled()) await saveAndExpectReceipt(fresh, "保存", "追加指令已保存。");
    });
    await other.close();
  }
});

test("普通准入成员保存团队指令后刷新仍保留，摘要列出改动角色", async ({ page }) => {
  await signIn(page, member);
  const openInstructions = (target: Page) => openSettings(target, "AI 配置");
  const instructions = (target: Page) => target.getByRole("textbox", exact("追加指令"));
  await openInstructions(page);
  const original = await instructions(page).inputValue();
  const edited = "普通成员追加的团队指令。";
  try {
    await instructions(page).fill(edited);
    await expect(
      page.getByRole("status").filter({ hasText: "保存适用于全部草稿" }),
    ).toContainText("需求 Agent");
    await saveAndExpectReceipt(page, "保存", "追加指令已保存。");
    await page.reload();
    await openInstructions(page);
    await expect(instructions(page)).toHaveValue(edited);
  } finally {
    await withFreshAdmin(page, async (fresh) => {
      await openInstructions(fresh);
      const field = instructions(fresh);
      if ((await field.inputValue()) === original) return;
      await field.fill(original);
      await saveAndExpectReceipt(fresh, "保存", "追加指令已保存。");
    });
  }
});

test("管理员添加和删除开发成员，普通成员看到本人角色且名单操作只读", async ({
  page,
  browser,
}) => {
  // 只暂扣一条真实的 bootstrap 回读；不断连接、不造错误回包。
  const transport = await holdAIReqReply(page);
  await signIn(page);
  await openRoles(page);
  await expect(roleSummary(page)).toContainText("我的项目角色：管理员（拥有开发与测试权限）");
  // 普通成员与管理员同时在线，必须独立 context；同源换号会同步管理员标签。
  const memberContext = await browser.newContext({
    baseURL: new URL(page.url()).origin,
    locale: "zh-CN",
  });
  const memberPage = await memberContext.newPage();
  let deleted = false;
  await withCleanup(
    async () => {
      await addDeveloper(page).click();
      await pickDirectoryPerson(
        page,
        developerList(page).getByRole("button", exact("选择成员")),
        member,
      );
      const heldBootstrap = transport("bootstrap");
      await developerList(page).getByRole("button", exact("确认添加")).click();
      const bootstrap = await heldBootstrap;
      // 命令真实回执已交付，原表单按成功收起且无提交失败提示。
      await expect(developerList(page).getByRole("button", exact("选择成员"))).toHaveCount(0);
      await expect(page.locator("#role-member-error")).toHaveCount(0);
      bootstrap.release();
      await expect(memberRow(page)).toBeVisible();
      await expect(developerList(page).getByRole("columnheader")).toHaveText(["名称", "工号"]);
      await expect(memberRow(page).getByRole("cell").first()).toHaveText("测试成员 31");
      await expect(memberRow(page).getByRole("cell").nth(1)).toContainText(
        fixtureEmployeeNumber(member),
      );

      await signIn(memberPage, member);
      await openRoles(memberPage);
      await expect(
        roleSummary(memberPage).getByText("我的项目角色：开发", { exact: true }),
      ).toBeVisible();
      await expect(memberRow(memberPage).getByText("本人", { exact: true })).toBeVisible();
      await expect(addDeveloper(memberPage)).toBeDisabled();
      await expect(removeMember(memberPage)).toBeDisabled();

      // 普通成员在独立页面载入云龙目录后，管理员重新读取删除所用的工作流版本。
      await page.reload();
      await openRoles(page);
      const remove = removeMember(page);
      const dialog = page.getByRole("dialog", exact("删除角色成员"));
      await remove.press("Enter");
      await dialog.getByRole("button", exact("取消")).click();
      await expect(remove).toBeFocused();
      await remove.press("Enter");
      await expect(dialog).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(remove).toBeFocused();
      await deleteDeveloper(page);
      deleted = true;
      await expect(addDeveloper(page)).toBeFocused();
      await memberPage.reload();
      await openRoles(memberPage);
      await expect(roleSummary(memberPage)).toContainText("我的项目角色：未加入开发或测试名单");
      await expect(memberPage.getByText(/向项目负责人提供工号和所需角色/)).toBeVisible();
      await expect(memberRow(memberPage)).toHaveCount(0);
    },
    async () => {
      await memberContext.close();
      if (!deleted) {
        await withFreshAdmin(page, async (fresh) => {
          await openRoles(fresh);
          if (await memberRow(fresh).isVisible()) await deleteDeveloper(fresh);
        });
      }
    },
  );
});

test("需求讨论从画布添加 PNG 到现有草稿，不自动发送", async ({ page }) => {
  await signIn(page, member);
  await chooseProject(page);
  await projectRequirementsEntry(page).click();
  // Use another IR so opening this draft cannot lock the requirements-mode fixture's model binding.
  await page.getByRole("button", exact("讨论需求 · 统一需求列表的空状态提示")).click();
  const workspace = page.getByTestId("aireq-agent-workspace");
  const composer = workspace.getByRole("textbox", exact("需求 Agent 消息"));
  const draft = "说明草图中的操作顺序。";
  await expect(composer).toBeEditable();
  await composer.fill(draft);
  await workspace.getByRole("button", exact("添加")).click();
  await page.getByRole("button", exact("画图")).click();
  const dialog = page.getByRole("dialog", exact("Sketch 画图"));
  const board = dialog.frameLocator('iframe[title="Sketch 画图"]');
  const canvas = board.getByLabel("绘图画布", { exact: true });
  await canvas.hover({ position: { x: 80, y: 80 } });
  await page.mouse.down();
  await canvas.hover({ position: { x: 140, y: 110 } });
  await page.mouse.up();
  await board.getByRole("button", exact("添加附件")).click();
  await expect(dialog).toBeHidden();

  const thumbnail = workspace.getByAltText(/^sketch-\d+\.png$/);
  await expect(thumbnail).toBeVisible();
  await expect
    .poll(() => thumbnail.evaluate((image: HTMLImageElement) => image.naturalWidth))
    .toBeGreaterThan(0);
  await expect(composer).toHaveText(draft);
  const renderedUserMessages = workspace
    .getByTestId("v4-timeline")
    .locator("[data-v4-user-input-bubble]");
  await expect(renderedUserMessages.getByText(draft, { exact: true })).toHaveCount(0);
  await workspace.getByRole("button", exact("移除附件")).click();
  await expect(thumbnail).toHaveCount(0);
  await composer.fill("");
});

test("红区角色名单实时更新，方案讨论不受项目角色变更影响", async ({ page, browser }) => {
  test.setTimeout(90_000);
  const actor = "a00000274";
  const otherProject = "工作台开发";
  const title = "定位版图差异";
  const red = e2eWebOrigin("red");
  await signIn(page, administrator, red);
  await prepareRedRequirementBasis(page, otherProject, [
    { id: "IR20990101000010", title },
  ]);
  await openRolesNavigation(page);
  const picker = (target: Page) => target.getByRole("combobox", exact("项目"));
  await selectOption(page, picker(page), otherProject);

  const applicantContext = await browser.newContext({ baseURL: red, locale: "zh-CN" });
  const applicant = await applicantContext.newPage();
  const table = (target: Page, role: string) => target.getByRole("table", exact(`${role}名单`));
  const row = (target: Page, role: string) =>
    table(target, role)
      .getByRole("row")
      .filter({ hasText: fixtureEmployeeNumber(actor) });
  const add = (target: Page, role: string) => target.getByRole("button", exact(`添加${role}成员`));
  const remove = (target: Page, role: string) =>
    row(target, role).getByRole(
      "button",
      exact(`从${role}名单删除 ${fixtureEmployeeNumber(actor)}`),
    );
  const openEntry = (target: Page) => target.getByRole("button", exact(`讨论方案 · ${title}`));
  const summary = (role: string) =>
    roleSummary(applicant).getByText(`我的项目角色：${role}`, { exact: true });
  const openLists = async () => {
    await openRolesNavigation(applicant);
    await selectOption(applicant, picker(applicant), otherProject);
  };
  async function addActor(role: string) {
    await add(page, role).click();
    const field = table(page, role).getByRole("button", exact("选择成员"));
    await expect(field).toBeFocused();
    await pickDirectoryPerson(page, field, actor);
    await table(page, role).getByRole("button", exact("确认添加")).click();
    return field;
  }
  async function deleteActor(role: string) {
    await remove(page, role).click();
    await page
      .getByRole("dialog", exact("删除角色成员"))
      .getByRole("button", exact("确认删除"))
      .click();
    await expect(row(page, role)).toHaveCount(0);
  }
  try {
    await signIn(applicant, actor, red);
    await openLists();
    await expect(summary("未加入开发或测试名单")).toBeVisible();
    await expect(add(applicant, "测试")).toBeDisabled();
    await expect(row(page, "测试")).toHaveCount(0);
    await expect(row(page, "开发")).toHaveCount(0);

    await addActor("测试");
    await expect(summary("测试")).toBeVisible();
    await expect(table(page, "测试").getByRole("columnheader")).toHaveText(["名称", "工号"]);
    await expect(row(page, "测试").getByRole("cell").first()).toHaveText("测试成员 32");
    await expect(row(page, "测试").getByRole("cell").nth(1)).toContainText(
      fixtureEmployeeNumber(actor),
    );
    await expect(row(applicant, "测试").getByText("本人", { exact: true })).toBeVisible();
    await expect(remove(applicant, "测试")).toBeDisabled();
    await expect(row(applicant, "开发")).toHaveCount(0);
    await expect(add(page, "测试")).toBeFocused();
    const duplicate = await addActor("测试");
    await expect(table(page, "测试").getByRole("alert")).toHaveText("该工号已在当前角色名单中。");
    await expect(duplicate).not.toHaveText("选择人员");
    // The inline edit's draft is not a list member.
    await table(page, "测试").getByRole("button", exact("取消")).click();
    await expect(row(page, "测试")).toHaveCount(1);
    await expect(add(page, "测试")).toBeFocused();

    await addActor("开发");
    await expect(summary("开发、测试")).toBeVisible();
    await expect(row(applicant, "开发").getByText("本人", { exact: true })).toBeVisible();
    await selectOption(applicant, picker(applicant), project);
    await expect(summary("未加入开发或测试名单")).toBeVisible();
    await expect(row(applicant, "测试")).toHaveCount(0);
    await expect(row(applicant, "开发")).toHaveCount(0);
    await selectOption(applicant, picker(applicant), otherProject);
    await expect(summary("开发、测试")).toBeVisible();

    await deleteActor("开发");
    await expect(summary("测试")).toBeVisible();
    await applicant.getByRole("button", exact("项目总览")).click();
    await openProject(applicant, otherProject);
    await openEntry(applicant).click();
    const chat = discussionControls(applicant, "方案");
    await expect(chat.composer).toBeEditable();
    await expect(applicant).toHaveURL((url) => url.searchParams.get("aireqAgent") === "solution");
    await deleteActor("测试");
    await expect(chat.composer).toBeEditable();
    await chat.back.click();
    await expect(openEntry(applicant)).toBeVisible();
    await openEntry(applicant).click();
    await expect(chat.composer).toBeEditable();
    await chat.back.click();
    await expect(applicant.getByRole("button", exact(`查看文档 · ${title}`))).toBeVisible();
    await openLists();
    await expect(summary("未加入开发或测试名单")).toBeVisible();
  } finally {
    await applicantContext.close();
    for (const role of ["开发", "测试"])
      if (await remove(page, role).isVisible()) await deleteActor(role);
  }
});

test("实际代码块跨色系显示且保持对比度，链接键盘可达且复制失败可重试", async ({
  page,
}, testInfo) => {
  test.setTimeout(90_000);
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await signIn(page);
  const workbench = "工作台开发";
  await configureDiscussionWorkspace(page, "yellow", workbench);
  const back = page.getByRole("button", exact("返回工作区"));
  const light = page.getByRole("combobox", exact("浅色代码主题"));
  const dark = page.getByRole("combobox", exact("深色代码主题"));
  const lineNumbers = page.getByRole("switch", exact("显示行号"));
  const uiFont = page.getByRole("spinbutton", exact("界面字号"));
  await openSettings(page, "外观");
  const originals = [(await light.innerText()).trim(), (await dark.innerText()).trim()];
  const originalUiFont = await uiFont.inputValue();
  const setUiFont = async (value: string) => {
    await uiFont.fill(value);
    await uiFont.press("Enter");
  };
  const originalNumbers = (await lineNumbers.getAttribute("aria-checked")) === "true";
  const activePreview = async (label: string) => {
    const preview = page.getByText(label, { exact: true });
    await expect(
      preview.locator("xpath=../..").getByText("当前生效", { exact: true }),
    ).toBeVisible();
  };
  try {
    await selectOption(page, light, "GitHub Dark");
    await selectOption(page, dark, "GitHub Light");
    if (!originalNumbers) await lineNumbers.click();
    await setUiFont("18");
    await activePreview("浅色预览");
    await back.click();
    await openProject(page, workbench);
    await page.getByRole("button", exact("讨论需求 · 定位版图差异")).click();
    const chat = discussionControls(page, "需求");
    await chat.composer.fill("AIReq E2E render fenced code");
    await chat.send.click();
    const rendered = chat.timeline
      .locator('[data-language="python"] [data-line="1"]')
      .filter({ hasText: "slack" })
      .last();
    await expect(rendered).toHaveText("slack = -0.02", { timeout: 30_000 });
    const code = rendered.locator("xpath=ancestor::pre").first();
    await expect(code).not.toHaveAttribute("data-disable-line-numbers", /.*/);
    const link = chat.timeline.getByRole("link", exact("时序裕量参考")).last();
    const copyCode = chat.timeline.getByRole("button", exact("复制代码")).last();
    const copyLink = async () => {
      await link.click({ button: "right" });
      await page.getByRole("menuitem", exact("复制链接")).click();
    };
    const codeCopied = page.getByRole("status").filter({ hasText: /^代码已复制$/ });
    const linkCopied = page.getByRole("status").filter({ hasText: /^链接已复制$/ });
    const context = page.context();
    const origin = new URL(page.url()).origin;
    // Chromium 只允许明确授予的能力；先禁用剪贴板，再恢复权限点击同一入口。
    await context.grantPermissions([], { origin });
    await copyCode.click();
    const codeFailure = page
      .getByRole("alert")
      .getByText("复制代码失败，请重试。", { exact: true });
    await expect(codeFailure).toBeVisible();
    await expect(codeFailure).toHaveCSS("font-size", "18px");
    await expect(codeCopied).toHaveCount(0);
    await copyLink();
    await expect(
      page.getByRole("alert").filter({ hasText: "复制链接失败，请重试。" }),
    ).toBeVisible();
    await expect(linkCopied).toHaveCount(0);
    await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin });
    const quoted = chat.timeline.locator("blockquote").filter({ hasText: "echo" }).last();
    await expect(quoted.locator("pre")).toContainText("echo $HOME $PATH");
    await quoted.getByRole("button", exact("复制代码")).click();
    await expect.poll(() => page.evaluate(async () => (await navigator.clipboard.readText()).trim()))
      .toBe("echo $HOME $PATH");
    await copyCode.click();
    await expect(codeCopied).toBeVisible();
    await expect
      .poll(() =>
        page.evaluate(async () =>
          (await navigator.clipboard.readText()).trim().split(/\r?\n/).map((line) => line.trim()),
        ),
      )
      .toEqual(["slack = -0.02", "print(slack)"]);
    await copyLink();
    await expect(linkCopied).toBeVisible();
    const reference = "https://example.com/sta-reference";
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(reference);
    await link.focus();
    await page.keyboard.press("Tab");
    await page.keyboard.press("Shift+Tab");
    await expect(link).toBeFocused();
    await expect(link).not.toHaveCSS("box-shadow", "none");
    await testInfo.attach("message-link-keyboard-focus", {
      body: await link.locator("..").screenshot(),
      contentType: "image/png",
    });
    await context.route(reference, (route) =>
      route.fulfill({ body: "STA reference", contentType: "text/plain" }),
    );
    const [opened] = await Promise.all([
      context.waitForEvent("page"),
      page.keyboard.press("Enter"),
    ]);
    await expect(opened.getByText("STA reference", { exact: true })).toBeVisible();
    await opened.close();
    await rendered.scrollIntoViewIfNeeded();
    const paint = () =>
      rendered.evaluate((element) => {
        const sample = document.createElement("canvas");
        sample.width = sample.height = 1;
        const ctx = sample.getContext("2d", { willReadFrequently: true })!;
        const channels = (css: string) => {
          ctx.clearRect(0, 0, 1, 1);
          ctx.fillStyle = css;
          ctx.fillRect(0, 0, 1, 1);
          return ctx.getImageData(0, 0, 1, 1).data;
        };
        const luminance = (rgba: Uint8ClampedArray) =>
          [0.2126, 0.7152, 0.0722].reduce((sum, weight, index) => {
            const color = rgba[index]! / 255;
            return (
              sum + weight * (color <= 0.04045 ? color / 12.92 : ((color + 0.055) / 1.055) ** 2.4)
            );
          }, 0);
        let background: number | null = null;
        for (let node: Element | null = element; node; ) {
          const rgba = channels(getComputedStyle(node).backgroundColor);
          if (rgba[3] === 255) {
            background = luminance(rgba);
            break;
          }
          const root = node.getRootNode();
          node = node.parentElement ?? (root instanceof ShadowRoot ? root.host : null);
        }
        const bg = background;
        if (bg === null) throw new Error("Code line has no painted background");
        const tokens = [...element.querySelectorAll("span")].filter(
          (span) => !span.childElementCount && span.textContent?.trim(),
        );
        const contrast = Math.min(
          ...(tokens.length ? tokens : [element]).map((token) => {
            const fg = luminance(channels(getComputedStyle(token).color));
            return (Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05);
          }),
        );
        return { background: bg, contrast };
      });

    const nav = page.getByTestId("aireq-workflow-root");
    const navColor = () => nav.evaluate((element) => getComputedStyle(element).backgroundColor);
    const dayColor = await navColor();
    await expect.poll(async () => (await paint()).background).toBeLessThan(0.2);
    expect((await paint()).contrast).toBeGreaterThanOrEqual(4.5);
    const toggle = page.getByRole("switch", exact("动效主题"));
    const effects = page.locator("[data-aireq-motion-active]");
    await page.setViewportSize({ width: 1100, height: 700 });
    await toggle.press("Space");
    await expect(toggle).toBeChecked();
    await expect(effects).toBeAttached();
    const nightColor = await navColor();
    expect(nightColor).not.toBe(dayColor);
    await expect.poll(async () => (await paint()).background).toBeGreaterThan(0.65);
    expect((await paint()).contrast).toBeGreaterThanOrEqual(4.5);

    await page.emulateMedia({ reducedMotion: "reduce" });
    await expect(effects).toHaveCount(0);
    await expect(toggle).toBeChecked();
    expect(await navColor()).toBe(nightColor);
    expect((await paint()).background).toBeGreaterThan(0.65);
    await chat.composer.fill("调整代码颜色不应丢失此草稿。");
    const gear = page.getByRole("button", exact("设置"));
    await gear.press("Enter");
    await expect(back).toBeFocused();
    await expect(chat.composerGroup).toBeHidden();
    await expect(chat.composerGroup).toBeAttached();
    await activePreview("深色预览");
    await back.press("Enter");
    await expect(gear).toBeFocused();
    await expect(chat.composer).toHaveText("调整代码颜色不应丢失此草稿。");
    await chat.composer.fill("");
  } finally {
    await openSettings(page, "外观");
    await selectOption(page, light, originals[0]!);
    await selectOption(page, dark, originals[1]!);
    await setUiFont(originalUiFont);
    if (!originalNumbers) await lineNumbers.click();
    await back.click();
  }
});

async function refreshUntilProjectVisible(settings: Locator, name: string) {
  await expect
    .poll(
      async () => {
        const refresh = settings.getByRole("button", exact("刷新项目"));
        await refresh.click();
        await expect(refresh).toBeEnabled();
        return settings.getByRole("heading", exact(name)).isVisible();
      },
      { intervals: [3_000], timeout: 15_000 },
    )
    .toBe(true);
}

test("首次打开需求时没有可用模型，恢复配置后在原讨论重新连接", async ({ page }) => {
  test.setTimeout(60_000);
  const title = "首次绑定恢复验收";
  const fixture = addSourceProject("模型恢复", title);
  try {
    await signIn(page);
    await openSettings(page, "项目配置");
    await refreshUntilProjectVisible(page.getByTestId("aireq-settings"), fixture.project.name);
    await leaveSettings(page);
    await configureDiscussionWorkspace(page, "yellow", fixture.project.name);
    await openProject(page, fixture.project.name);
    const path = join(e2ePaths("yellow").configRoot, "agent", "models.yml");
    const models = await readFile(path, "utf8");
    const chat = discussionControls(page, "需求");
    const reconnect = chat.workspace.getByTestId("v4-retry-subscribe");
    try {
      await writeFile(path, JSON.stringify({ providers: {} }));
      await page.getByRole("button", exact(`讨论需求 · ${title}`)).click();
      await expect(reconnect).toBeVisible();
      await expect(
        chat.workspace.getByRole("alert").filter({ has: page.getByTestId("v4-retry-subscribe") }),
      ).toContainText("模型");
    } finally {
      await writeFile(path, models);
    }
    await reconnect.click();
    await expect(reconnect).toBeHidden();
    await expect(chat.composer).toBeEditable();
    await expect(chat.workspace.getByRole("heading", exact(title))).toBeVisible();
  } finally {
    fixture.remove();
  }
});

test("设置里的刷新项目重新读取云龙目录", async ({ page }) => {
  test.setTimeout(45_000);
  await signIn(page);
  await expect(page.getByTestId("aireq-project-progress")).toBeVisible();
  const fixture = addSourceProject("设置刷新", "设置刷新新增需求");
  try {
    await openSettings(page, "项目配置");
    const settings = page.getByTestId("aireq-settings");
    await settings.getByRole("textbox", exact("搜索项目")).fill(fixture.project.name);
    await expect(settings.getByRole("heading", exact(fixture.project.name))).toHaveCount(0);
    await refreshUntilProjectVisible(settings, fixture.project.name);
  } finally {
    fixture.remove();
  }
});

test("浏览器后退离开设置时关闭设置所属弹层", async ({ page }) => {
  await signIn(page);
  await openSettings(page, "项目配置");
  const settings = page.getByTestId("aireq-settings");
  const card = page.getByRole("article").filter({ has: page.getByRole("heading", exact(project)) });
  const form = page.getByRole("dialog", exact("编辑项目配置"));
  await card.getByRole("button", exact("编辑配置")).click();
  await expect(form).toBeVisible();
  await page.goBack();
  await expect(form).toHaveCount(0);
  await expect(settings).toBeHidden();

  await openSettings(page, "项目配置");
  await settings.getByTestId("settings-search-open").click();
  const search = page.getByTestId("settings-search-dialog");
  await expect(search).toBeVisible();
  await search.getByTestId("settings-search-input").fill("工作目录");
  await page.goBack();
  await expect(search).toHaveCount(0);
  await expect(settings).toBeHidden();

  await openSettings(page, "项目配置");
  await settings.getByRole("button", exact("帮助")).click();
  const help = page.getByRole("dialog", exact("业务流程帮助"));
  await expect(help).toBeVisible();
  await page.goBack();
  await expect(help).toHaveCount(0);
  await expect(settings).toBeHidden();

  await openSettings(page, "AI 配置");
  await settings.getByRole("textbox", exact("追加指令")).fill("退出设置时放弃的草稿");
  await settings.getByRole("button", exact("放弃全部草稿")).click();
  const discard = page.getByRole("alertdialog", exact("放弃全部草稿？"));
  await expect(discard).toBeVisible();
  await page.goBack();
  const leave = page.getByRole("dialog", exact("保存更改？"));
  await leave.getByRole("button", exact("丢弃")).click();
  await expect(discard).toHaveCount(0);
  await expect(settings).toBeHidden();
});

test("设置搜索跳转遇草稿取消后焦点回到搜索入口", async ({ page }) => {
  await signIn(page);
  await openSettings(page, "AI 配置");
  const settings = page.getByTestId("aireq-settings");
  const editor = settings.getByRole("textbox", exact("追加指令"));
  const original = await editor.inputValue();
  await editor.fill("搜索取消保留的草稿");
  const trigger = settings.getByTestId("settings-search-open");
  await trigger.click();
  const search = page.getByTestId("settings-search-dialog");
  await search.getByTestId("settings-search-input").fill("界面主题");
  await search.getByRole("option").filter({ hasText: "界面主题" }).click();
  const gate = page.getByRole("dialog", exact("保存更改？"));
  await expect(gate).toBeVisible();
  await gate.getByRole("button", exact("取消")).click();
  await expect(gate).toBeHidden();
  await expect(trigger).toBeFocused();
  await expect(editor).toHaveValue("搜索取消保留的草稿");
  await editor.fill(original);
});

test("重新进入团队模型设置不重放旧搜索定位与焦点", async ({ page }) => {
  await signIn(page);
  await openSettings(page, "AI 配置");
  const settings = page.getByTestId("aireq-settings");
  await settings.getByTestId("settings-search-open").click();
  const search = page.getByTestId("settings-search-dialog");
  await search.getByTestId("settings-search-input").fill("团队模型");
  await search
    .getByRole("option")
    .filter({ hasText: "团队模型" })
    .click();
  const target = settings.locator("[data-settings-search-id='aireq.team-models']");
  await expect(target).toBeFocused();
  await settings.getByRole("button", exact("返回工作区")).click();
  await expect(settings).toBeHidden();
  await page.getByRole("button", exact("设置")).click();
  await expect(settings.getByRole("button", exact("返回工作区"))).toBeFocused();
  await expect(target).not.toBeFocused();
});
