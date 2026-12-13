import { Database } from "bun:sqlite";
import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { signIn } from "./aireq-discussion-browser.ts";
import { holdAIReqReply } from "./aireq-navigation-transport.ts";
import { e2ePaths } from "./runtime.ts";

const employee = "a00000001";
const administrator = "g00000000";

// 首次打开黄区才会建立独立云龙目录；单独运行本文件时不依赖其他用例预热。
test.beforeAll(async ({ browser, baseURL }) => {
  const page = await browser.newPage({ baseURL, locale: "zh-CN" });
  try {
    await page.goto("/");
    await signIn(page, administrator);
    await expect(projectPicker(page)).toBeEnabled();
  } finally {
    await page.close();
  }
});

type Catalogue = {
  projects: { id: string; name: string; domains: { id: string; name: string }[] }[];
  issues: {
    projectId: string;
    comments: unknown[];
    record: {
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
};

type Fixture = {
  project: { id: string; name: string };
  populatedDomain: { id: string; name: string };
  emptyDomain: { id: string; name: string };
  releaseName: string;
  seededTitle: string;
  remove(): void;
  count(title: string): number;
  ids(title: string): string[];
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

function addFixture(label: string, seededTitle: string): Fixture {
  const suffix = randomUUID().slice(0, 8);
  const populatedDomain = { id: "990001", name: `${label}已有需求域` };
  const emptyDomain = { id: "990002", name: `${label}空需求域` };
  const project = { id: `e2e${suffix}`, name: `${label}开发 ${suffix}`, domains: [populatedDomain, emptyDomain] };
  const releaseName = `${label}版本`;
  const record = {
    id: String(parseInt(suffix, 16)),
    businessNo: `IR20990101${String(parseInt(suffix, 16) % 1000000).padStart(6, "0")}`,
    domain: populatedDomain.id,
    name: seededTitle,
    description: "<p>云龙原有需求描述，不应与讨论消息混写。</p>",
    pi: "99001",
    piName: releaseName,
    process: "分析",
    creator: employee,
    submitter: employee,
    createDate: "2026-11-20 09:00:00",
  };
  updateCatalogue((state) => {
    state.projects.push(project);
    state.issues.push({ projectId: project.id, record, comments: [] });
  });
  return {
    project,
    populatedDomain,
    emptyDomain,
    releaseName,
    seededTitle,
    remove() {
      updateCatalogue((state) => {
        state.projects = state.projects.filter(({ id }) => id !== project.id);
        state.issues = state.issues.filter(({ projectId }) => projectId !== project.id);
      });
    },
    count(title) {
      let count = 0;
      updateCatalogue((state) => {
        count = state.issues.filter(
          ({ projectId, record: row }) => projectId === project.id && row.name === title,
        ).length;
      });
      return count;
    },
    ids(title) {
      let ids: string[] = [];
      updateCatalogue((state) => {
        ids = state.issues
          .filter(({ projectId, record: row }) => projectId === project.id && row.name === title)
          .map(({ record: row }) => row.businessNo);
      });
      return ids;
    },
  };
}

const projectPicker = (page: Page) => page.getByRole("combobox", { name: "项目", exact: true });
const releasePicker = (page: Page) => page.getByRole("combobox", { name: "版本范围", exact: true });
const projectRequirementsEntry = (page: Page) =>
  page.getByRole("button", { name: /^(?:查看)?项目全部需求$/ });
const requirement = (page: Page, title: string) =>
  page.getByRole("button", { name: `${title} · 查看需求详情`, exact: true });
const total = (page: Page, text: string) =>
  page.getByRole("region", { name: "需求列表", exact: true }).getByRole("status").filter({
    hasText: text,
  });
const createButton = (page: Page) => page.getByRole("button", { name: "新建需求", exact: true });
const createDialog = (page: Page) =>
  page.getByRole("dialog", { name: "新建云龙需求", exact: true });

async function chooseProject(page: Page, name: string) {
  await projectPicker(page).click();
  await page.getByRole("option", { name, exact: true }).click();
}

async function refreshToInclude(page: Page, name: string) {
  await expect
    .poll(
      async () => {
        const refresh = page.getByRole("button", { name: "刷新项目", exact: true });
        await refresh.click();
        await expect(refresh).toBeEnabled();
        await projectPicker(page).click();
        const visible = await page.getByRole("option", { name, exact: true }).isVisible();
        await page.keyboard.press("Escape");
        return visible;
      },
      { intervals: [3_000], timeout: 15_000 },
    )
    .toBe(true);
}

async function openFixtureRequirements(page: Page, fixture: Fixture) {
  await page.goto("/");
  await signIn(page, administrator);
  await refreshToInclude(page, fixture.project.name);
  await chooseProject(page, fixture.project.name);
  await projectRequirementsEntry(page).click();
  await expect(releasePicker(page)).toHaveText("全部需求");
  await expect(requirement(page, fixture.seededTitle)).toBeVisible();
  await expect(total(page, "共 1 条需求")).toBeVisible();
}

async function fillCreate(page: Page, fixture: Fixture, title: string) {
  await createButton(page).click();
  const dialog = createDialog(page);
  await expect(dialog).toBeVisible();
  await dialog.getByRole("combobox", { name: "需求空间", exact: true }).click();
  await expect(
    page.getByRole("option", { name: fixture.emptyDomain.name, exact: true }),
  ).toBeVisible();
  await page.getByRole("option", { name: fixture.emptyDomain.name, exact: true }).click();
  await dialog.getByRole("textbox", { name: "需求标题", exact: true }).fill(title);
  return dialog;
}

test("黄区可从列表新建云龙需求，取消不写入，成功后本页刷新并归入未分配", async ({ page }) => {
  test.setTimeout(120_000);
  const fixture = addFixture("新增", "原有需求保留在列表");
  const title = "在空需求域新建的需求";
  try {
    await openFixtureRequirements(page, fixture);
    const url = page.url();

    const cancelled = await fillCreate(page, fixture, title);
    await cancelled.getByRole("button", { name: "取消", exact: true }).click();
    await expect(cancelled).toHaveCount(0);
    expect(fixture.count(title)).toBe(0);
    await expect(total(page, "共 1 条需求")).toBeVisible();

    const dialog = await fillCreate(page, fixture, title);
    await dialog.getByRole("button", { name: "确认创建", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page).toHaveURL(url);
    await expect(requirement(page, title)).toBeVisible();
    await expect(total(page, "共 2 条需求")).toBeVisible();
    expect(fixture.count(title)).toBe(1);

    await requirement(page, title).click();
    const details = page.getByRole("dialog", { name: title, exact: true });
    await expect(details.getByRole("region", { name: "描述", exact: true })).toBeVisible();
    await expect(details.getByRole("region", { name: "描述和评论", exact: true })).toContainText(
      "暂无评论",
    );
    await expect(details.getByRole("region", { name: "描述和评论", exact: true })).not.toContainText(
      "讨论消息不应进入原文",
    );
    await page.keyboard.press("Escape");

    await page.getByRole("button", { name: "项目总览", exact: true }).click();
    await expect(
      page.getByRole("button", { name: "未分配到版本 · 1 条需求", exact: true }),
    ).toBeVisible();
    await page.getByRole("button", { name: "未分配到版本 · 1 条需求", exact: true }).click();
    await expect(requirement(page, title)).toBeVisible();
  } finally {
    fixture.remove();
  }
});

test("删除云龙需求先核对归属，取消无变化，确认后本页移出并保留本地材料", async ({ page }) => {
  test.setTimeout(120_000);
  const fixture = addFixture("删除", "删除后仍保留的需求");
  const title = "准备删除的需求";
  try {
    await openFixtureRequirements(page, fixture);
    const dialog = await fillCreate(page, fixture, title);
    await dialog.getByRole("button", { name: "确认创建", exact: true }).click();
    await expect(requirement(page, title)).toBeVisible();
    const irId = fixture.ids(title)[0]!;
    const url = page.url();

    const row = page.getByRole("row").filter({ has: requirement(page, title) });
    await row.getByRole("button", { name: `更多操作 · ${title}`, exact: true }).click();
    const remove = page.getByRole("button", { name: "删除云龙需求", exact: true });
    await expect(remove).toBeEnabled();
    await remove.click();
    const confirm = page.getByRole("alertdialog", { name: "删除云龙需求？", exact: true });
    await expect(confirm).toContainText(fixture.project.name);
    await expect(confirm).toContainText(irId);
    await expect(confirm).toContainText(title);
    await expect(confirm).toContainText("仍保留");
    await confirm.getByRole("button", { name: "取消", exact: true }).click();
    await expect(confirm).toHaveCount(0);
    expect(fixture.count(title)).toBe(1);
    await expect(requirement(page, title)).toBeVisible();

    await row.getByRole("button", { name: `更多操作 · ${title}`, exact: true }).click();
    await remove.click();
    await confirm.getByRole("button", { name: "确认删除", exact: true }).click();
    await expect(confirm).toHaveCount(0);
    await expect(page).toHaveURL(url);
    await expect(requirement(page, title)).toHaveCount(0);
    await expect(total(page, "共 1 条需求")).toBeVisible();
    expect(fixture.count(title)).toBe(0);
    await expect(requirement(page, fixture.seededTitle)).toBeVisible();
  } finally {
    fixture.remove();
  }
});

test("创建回执失败时保留输入，用户核对后重试不重复创建", async ({ page }) => {
  test.setTimeout(120_000);
  const fixture = addFixture("重试", "失败重试保留的需求");
  const title = "回执失败后手动重试的需求";
  try {
    const hold = await holdAIReqReply(page);
    await openFixtureRequirements(page, fixture);
    const held = hold("requirements.create", (args) => {
      const input = Array.isArray(args) ? args[0] : undefined;
      return !!input && typeof input === "object" && (input as { title?: string }).title === title;
    });
    const dialog = await fillCreate(page, fixture, title);
    await dialog.getByRole("button", { name: "确认创建", exact: true }).click();
    const reply = await held;
    await expect(
      dialog.getByRole("button", { name: "提交中…", exact: true }),
    ).toBeDisabled();
    reply.fail();
    await expect(dialog.getByRole("alert")).toBeVisible();
    await expect(dialog.getByRole("textbox", { name: "需求标题", exact: true })).toHaveValue(title);
    await dialog.getByRole("button", { name: "取消", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await createButton(page).click();
    await expect(dialog.getByRole("textbox", { name: "需求标题", exact: true })).toHaveValue(title);

    await dialog.getByRole("button", { name: "确认创建", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(requirement(page, title)).toBeVisible();
    expect(fixture.count(title)).toBe(1);
  } finally {
    fixture.remove();
  }
});

test("云龙增删已成功但列表刷新失败时，重开后只允许刷新核对", async ({ page }) => {
  test.setTimeout(120_000);
  const fixture = addFixture("刷新回执", "原有需求");
  const title = "确认写入但未刷新列表的需求";
  try {
    const hold = await holdAIReqReply(page);
    await openFixtureRequirements(page, fixture);
    const dialog = await fillCreate(page, fixture, title);
    const createRefresh = hold("projects.refreshSnapshot");
    await dialog.getByRole("button", { name: "确认创建", exact: true }).click();
    (await createRefresh).fail();
    await expect(dialog.getByRole("status")).toContainText("已创建云龙需求，但列表未更新");
    expect(fixture.count(title)).toBe(1);
    await dialog.press("Escape");
    await expect(dialog).toHaveCount(0);
    await createButton(page).click();
    await expect(dialog.getByRole("textbox", { name: "需求标题", exact: true })).toHaveValue(title);
    await dialog.getByRole("button", { name: "刷新项目", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(requirement(page, title)).toBeVisible();
    expect(fixture.count(title)).toBe(1);

    const row = page.getByRole("row").filter({ has: requirement(page, title) });
    const openDelete = async () => {
      await row.getByRole("button", { name: `更多操作 · ${title}`, exact: true }).click();
      await page.getByRole("button", { name: "删除云龙需求", exact: true }).click();
    };
    await openDelete();
    const confirm = page.getByRole("alertdialog", { name: "删除云龙需求？", exact: true });
    const deleteRefresh = hold("projects.refreshSnapshot");
    await confirm.getByRole("button", { name: "确认删除", exact: true }).click();
    (await deleteRefresh).fail();
    await expect(confirm.getByRole("status")).toContainText("已删除云龙需求，但列表未更新");
    expect(fixture.count(title)).toBe(0);
    await confirm.getByRole("button", { name: "关闭", exact: true }).click();
    await openDelete();
    await confirm.getByRole("button", { name: "刷新项目", exact: true }).click();
    await expect(confirm).toHaveCount(0);
    await expect(requirement(page, title)).toHaveCount(0);
  } finally {
    fixture.remove();
  }
});

test("无项目角色成员看不到可执行的增删云龙需求入口", async ({ page }) => {
  test.setTimeout(90_000);
  const fixture = addFixture("权限", "无角色成员仍可查看的需求");
  try {
    await page.goto("/");
    await signIn(page, employee);
    await refreshToInclude(page, fixture.project.name);
    await chooseProject(page, fixture.project.name);
    await projectRequirementsEntry(page).click();
    await expect(requirement(page, fixture.seededTitle)).toBeVisible();
    await expect(createButton(page)).toBeDisabled();
    const row = page.getByRole("row").filter({ has: requirement(page, fixture.seededTitle) });
    await row
      .getByRole("button", { name: `更多操作 · ${fixture.seededTitle}`, exact: true })
      .click();
    await expect(page.getByRole("button", { name: "删除云龙需求", exact: true })).toHaveCount(0);
  } finally {
    fixture.remove();
  }
});

test("项目之间增删互不影响，其他页面不展示另一项目的需求", async ({ page }) => {
  test.setTimeout(120_000);
  const first = addFixture("甲", "甲项目原有需求");
  const second = addFixture("乙", "乙项目原有需求");
  const firstTitle = "甲项目新建需求";
  const secondTitle = "乙项目新建需求";
  try {
    await openFixtureRequirements(page, first);
    let dialog = await fillCreate(page, first, firstTitle);
    await dialog.getByRole("button", { name: "确认创建", exact: true }).click();
    await expect(requirement(page, firstTitle)).toBeVisible();
    await expect(requirement(page, secondTitle)).toHaveCount(0);

    await page.getByRole("button", { name: "项目总览", exact: true }).click();
    await refreshToInclude(page, second.project.name);
    await chooseProject(page, second.project.name);
    await projectRequirementsEntry(page).click();
    await expect(releasePicker(page)).toHaveText("全部需求");
    await expect(requirement(page, second.seededTitle)).toBeVisible();
    await expect(requirement(page, firstTitle)).toHaveCount(0);
    dialog = await fillCreate(page, second, secondTitle);
    await dialog.getByRole("button", { name: "确认创建", exact: true }).click();
    await expect(requirement(page, secondTitle)).toBeVisible();
    await expect(requirement(page, firstTitle)).toHaveCount(0);
    await expect(total(page, "共 2 条需求")).toBeVisible();

    await page.getByRole("button", { name: "项目总览", exact: true }).click();
    await chooseProject(page, first.project.name);
    await projectRequirementsEntry(page).click();
    await expect(requirement(page, firstTitle)).toBeVisible();
    await expect(requirement(page, secondTitle)).toHaveCount(0);
    await expect(total(page, "共 2 条需求")).toBeVisible();
  } finally {
    first.remove();
    second.remove();
  }
});
