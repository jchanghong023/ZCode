import { Database } from "bun:sqlite";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { fixtureEmployeeNumber } from "../anonymous-allowlist.ts";
import { interruptOfflineYunlong } from "../offline-yunlong.ts";
import {
  configureDiscussionWorkspace,
  discussionControls,
  projectRequirementsEntry,
} from "./aireq-discussion-browser.ts";
import { e2ePaths, e2eWebOrigin } from "./runtime.ts";
import {
  invalidateYunlongComments,
  invalidateYunlongProjectRequirements,
} from "./yunlong-edge-fixture.ts";
import { holdAIReqReply } from "./aireq-navigation-transport.ts";
import { employeeAvatarOrigin, stubEmployeeAvatars } from "./employee-avatar-fixture.ts";

const lander = "Lander开发";
const release2 = "2026release2";
const release3 = "2026release3";
const employee = "a00000001";
const overviewViewports = [
  { width: 1100, height: 700 },
  { width: 1280, height: 800 },
];

function textContrast(label: Locator, pseudo?: "::placeholder") {
  return label.evaluate((element, pseudo) => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 1;
    const ctx = canvas.getContext("2d")!;
    const surfaces: string[] = [];
    for (let node: Element | null = element; node; node = node.parentElement) {
      surfaces.push(getComputedStyle(node).backgroundColor);
    }
    const luminance = () => {
      const [r, g, b] = [...ctx.getImageData(0, 0, 1, 1).data].map((channel) => {
        const value = channel / 255;
        return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
    };
    // 深色选中项使用半透明表面，先合成祖先背景再计算文字对比度。
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, 1, 1);
    for (const color of surfaces.reverse()) {
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, 1, 1);
    }
    const bg = luminance();
    ctx.fillStyle = getComputedStyle(element, pseudo).color;
    ctx.fillRect(0, 0, 1, 1);
    const fg = luminance();
    return (Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05);
  }, pseudo);
}

const projectPicker = (page: Page) => page.getByRole("combobox", { name: "项目", exact: true });
const releasePicker = (page: Page) => page.getByRole("combobox", { name: "版本范围", exact: true });
const search = (page: Page) =>
  page.getByRole("combobox", { name: "搜索标题、编号或原文", exact: true });
const pager = (page: Page) => page.getByRole("navigation", { name: "需求分页", exact: true });
const removeChip = (page: Page, summary: string) =>
  page.getByRole("button", { name: `移除 ${summary}`, exact: true });
const requirement = (page: Page, title: string) =>
  page.getByRole("button", { name: `${title} · 查看需求详情`, exact: true });
const total = (page: Page, text: string) =>
  page.getByRole("region", { name: "需求列表", exact: true }).getByRole("status").filter({
    hasText: text,
  });

async function enterWorkbench(page: Page, identity = employee) {
  await page.goto("/");
  await page.getByRole("textbox", { name: "账号", exact: true }).fill(identity);
  await page.getByRole("button", { name: "进入工作台", exact: true }).click();
  await expect(page.getByTestId("aireq-project-progress")).toBeVisible();
  await expect(projectPicker(page)).toBeEnabled();
}

async function chooseProject(page: Page, name: string) {
  await projectPicker(page).click();
  await page.getByRole("option", { name, exact: true }).click();
}

async function openProjectRequirements(page: Page, project: string) {
  await chooseProject(page, project);
  await projectRequirementsEntry(page).click();
  await expect(releasePicker(page)).toHaveText("全部需求");
}

async function chooseRelease(page: Page, name: string) {
  await releasePicker(page).click();
  await page.getByRole("option", { name, exact: true }).click();
  await expect(releasePicker(page)).toHaveText(name);
}

async function setKeyword(page: Page, value: string) {
  await search(page).fill(value);
  await search(page).press("Enter");
  await expect(removeChip(page, `关键词：${value}`)).toBeVisible();
}

async function applyFilter(page: Page, name: string, ...options: string[]) {
  await search(page).press("ArrowDown");
  const dialog = page.getByRole("dialog", { name: "添加筛选条件", exact: true });
  await dialog.getByRole("button", { name, exact: true }).click();
  for (const option of options) {
    await dialog.getByRole("checkbox", { name: option, exact: true }).check();
  }
  await dialog.getByRole("button", { name: "确定", exact: true }).click();
}

async function expectPage(page: Page, number: number) {
  await expect(pager(page).getByRole("status")).toContainText(`第 ${number} 页，共`);
}

async function nextPage(page: Page) {
  await pager(page).getByRole("button", { name: "下一页", exact: true }).press("Enter");
  await expectPage(page, 2);
}

function report(release: string, number: number) {
  return `${release} · 归档验收报告（用例 ${number}）`;
}

test("关键词与多列筛选取交集，变更筛选回到首页且可逐项移除", async ({ page }) => {
  await enterWorkbench(page);
  await openProjectRequirements(page, lander);
  await setKeyword(page, "验收报告");
  await expect(total(page, "匹配 76 条 · 当前范围共 316 条")).toBeVisible();
  await applyFilter(page, "PI", release2, release3);
  await expect(total(page, "匹配 23 条 · 当前范围共 316 条")).toBeVisible();
  await expect(requirement(page, report(release3, 16))).toBeVisible();
  await nextPage(page);
  await expect(requirement(page, report(release2, 4))).toBeVisible();

  await applyFilter(page, "进展", "完成");
  await expectPage(page, 1);
  await expect(total(page, "匹配 22 条 · 当前范围共 316 条")).toBeVisible();
  await expect(requirement(page, report(release3, 12))).toBeVisible();
  await expect(requirement(page, report(release3, 16))).toHaveCount(0);

  await page.getByRole("button", { name: /^移除 PI：/ }).click();
  await expect(total(page, "匹配 59 条 · 当前范围共 316 条")).toBeVisible();
  await expect(removeChip(page, "进展：完成")).toBeVisible();
  await expect(removeChip(page, "关键词：验收报告")).toBeVisible();
  await removeChip(page, "关键词：验收报告").click();
  await expect(total(page, "匹配 253 条 · 当前范围共 316 条")).toBeVisible();
  await removeChip(page, "进展：完成").click();
  await expect(total(page, "共 316 条需求")).toBeVisible();
  await expect(releasePicker(page)).toHaveText("全部需求");
});

test("自由讨论返回需求共创和项目总览时保留原项目与共创版本", async ({ page }) => {
  await enterWorkbench(page);
  await openProjectRequirements(page, lander);
  await chooseRelease(page, release2);
  const top = page.getByRole("navigation", { name: "AIReq 工作台导航", exact: true });
  const discussion = top.getByRole("button", { name: "自由讨论", exact: true });
  const fresh = page.getByRole("heading", { name: "新会话", exact: true });
  await discussion.click();
  await expect(fresh).toBeVisible();
  await top.getByRole("button", { name: "需求共创", exact: true }).click();
  await expect(projectPicker(page)).toHaveText(lander);
  await expect(releasePicker(page)).toHaveText(release2);
  await expect(requirement(page, report(release2, 76))).toBeVisible();

  await discussion.click();
  await expect(fresh).toBeVisible();
  await top.getByRole("button", { name: "项目总览", exact: true }).click();
  await expect(projectPicker(page)).toHaveText(lander);
});

test("历史前进后退恢复各范围的关键词和列筛选，但不恢复页码", async ({ page }) => {
  await enterWorkbench(page);
  await openProjectRequirements(page, lander);
  await setKeyword(page, "记录构建参数");
  await applyFilter(page, "进展", "完成");
  await expect(total(page, "匹配 66 条 · 当前范围共 316 条")).toBeVisible();
  await nextPage(page);

  await chooseRelease(page, release2);
  await expect(total(page, "匹配 19 条 · 当前范围共 76 条")).toBeVisible();
  await expect(removeChip(page, "关键词：记录构建参数")).toBeVisible();
  await expect(removeChip(page, "进展：完成")).toBeVisible();
  await removeChip(page, "关键词：记录构建参数").click();
  await removeChip(page, "进展：完成").click();
  await setKeyword(page, release2);
  await applyFilter(page, "PI", release2);
  await expect(total(page, "匹配 76 条 · 当前范围共 76 条")).toBeVisible();
  await nextPage(page);

  await page.goBack();
  await expect(releasePicker(page)).toHaveText("全部需求");
  await expect(removeChip(page, "关键词：记录构建参数")).toBeVisible();
  await expect(removeChip(page, "进展：完成")).toBeVisible();
  await expect(removeChip(page, `PI：${release2}`)).toHaveCount(0);
  await expect(total(page, "匹配 66 条 · 当前范围共 316 条")).toBeVisible();
  await expectPage(page, 1);

  await page.goForward();
  await expect(releasePicker(page)).toHaveText(release2);
  await expect(removeChip(page, `关键词：${release2}`)).toBeVisible();
  await expect(removeChip(page, `PI：${release2}`)).toBeVisible();
  await expect(removeChip(page, "进展：完成")).toHaveCount(0);
  await expect(total(page, "匹配 76 条 · 当前范围共 76 条")).toBeVisible();
  await expectPage(page, 1);
  await expect(requirement(page, report(release2, 76))).toBeVisible();

  await nextPage(page);
  await chooseProject(page, "Sailor开发");
  await expect(releasePicker(page)).toHaveText("全部需求");
  await expect(page.getByRole("button", { name: "清除筛选", exact: true })).toHaveCount(0);
  await expect(total(page, "共 84 条需求")).toBeVisible();
  await expectPage(page, 1);
});

type CatalogueProject = {
  id: string;
  name: string;
  domains: { id: string; name: string }[];
};
type CatalogueIssue = {
  projectId: string;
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
    delivererOwner?: string;
    de?: string;
    te?: string;
    iterateId?: string;
    iterateName?: string;
    turnAnalysisTime?: string;
    labels?: ({ name: string } | { id: string; title: string; category: string })[];
    priority?: string;
    isRelatedDoc?: boolean;
    comments?: unknown[];
    sourceContext?: unknown;
  };
  comments: unknown[];
};

type Catalogue = {
  projects: CatalogueProject[];
  issues: CatalogueIssue[];
  nextSequence: number;
};

function updateCatalogue(update: (state: Catalogue) => void) {
  // The supported offline CLI owns this sandbox database. Edit only the fixture's source
  // records; the browser still goes through the real refresh, projection and transport.
  const db = new Database(e2ePaths("yellow").cloudDragonDb, {
    create: false,
  });
  try {
    db.exec("PRAGMA busy_timeout = 5000");
    db.transaction(() => {
      const row = db.query<{ data: string }, []>("SELECT data FROM catalogue WHERE id = 1").get();
      if (!row) throw new Error("The CloudDragon source was not initialized by the workbench.");
      const state: Catalogue = JSON.parse(row.data);
      update(state);
      db.query("UPDATE catalogue SET data = ? WHERE id = 1").run(JSON.stringify(state));
    }).immediate();
  } finally {
    db.close();
  }
}

async function withSourceProject(
  name: string,
  rows: {
    title: string;
    original: string;
    release?: { id: string; name: string };
    fields?: Partial<CatalogueIssue["record"]>;
    comments?: unknown[];
  }[],
  runWithProject: (project: CatalogueProject, records: CatalogueIssue["record"][]) => Promise<void>,
) {
  const suffix = randomUUID().slice(0, 8);
  const domain = { id: "990001", name };
  const project = { id: `e2e${suffix}`, name: `${name}开发 ${suffix}`, domains: [domain] };
  const records: CatalogueIssue["record"][] = [];
  updateCatalogue((state) => {
    state.projects.push(project);
    for (const [index, row] of rows.entries()) {
      const sequence = state.nextSequence++;
      const record = {
        id: String(9000000100 + sequence),
        businessNo: `IR20990101${String(sequence).padStart(6, "0")}`,
        domain: domain.id,
        name: row.title,
        description: row.original,
        pi: row.release?.id ?? null,
        piName: row.release?.name ?? null,
        process: "分析",
        creator: employee,
        submitter: employee,
        createDate: `2026-10-${String(index + 1).padStart(2, "0")} 09:00:00`,
        ...row.fields,
      };
      records.push(record);
      state.issues.push({ projectId: project.id, record, comments: row.comments ?? [] });
    }
  });
  try {
    await runWithProject(project, records);
  } finally {
    removeSourceProject(project);
  }
}

function removeSourceProject(project: CatalogueProject) {
  updateCatalogue((state) => {
    state.projects = state.projects.filter(({ id }) => id !== project.id);
    state.issues = state.issues.filter(({ projectId }) => projectId !== project.id);
  });
}

async function refreshProjects(page: Page) {
  const refresh = page.getByRole("button", { name: "刷新项目", exact: true });
  await refresh.click();
  await expect(refresh).toBeEnabled();
}

const catalogueRefresh = { intervals: [3_000], timeout: 15_000 };

async function refreshToInclude(page: Page, project: string) {
  // Explicit refresh can reuse the real server's three-second catalogue read cache.
  await expect
    .poll(async () => {
      await refreshProjects(page);
      await projectPicker(page).click();
      const published = await page.getByRole("option", { name: project, exact: true }).isVisible();
      await page.keyboard.press("Escape");
      return published;
    }, catalogueRefresh)
    .toBe(true);
}

test("刷新移除当前阅读的 IR 后，文档原位退出可操作状态", async ({ page }) => {
  await enterWorkbench(page);
  const title = "刷新前打开的文档";
  await withSourceProject("活跃文档", [{ title, original: title }], async (project) => {
    await refreshToInclude(page, project.name);
    await openProjectRequirements(page, project.name);
    await openDocument(page, title).click();
    const pane = sideWorkspace(page);
    await expect(pane.getByText("暂无文档", { exact: true })).toBeVisible();
    updateCatalogue((state) => {
      state.issues = state.issues.filter((issue) => issue.projectId !== project.id);
    });
    await refreshProjects(page);
    await expect(documentTab(page, title)).toHaveAttribute("aria-selected", "true");
    await expect(pane.getByRole("alert")).toContainText("这条需求已不可用。");
    await expect(pane.getByText("暂无文档", { exact: true })).toHaveCount(0);
  });
});

test("讨论进入期间 IR 迁移到另一 PI，返回列表跟随新归属", async ({ page }) => {
  const hold = await holdAIReqReply(page);
  await enterWorkbench(page);
  const release = { id: "99001", name: "原归属" };
  const title = "转版中的需求";
  await withSourceProject(
    "讨论转版",
    [{ title, original: title, release }, { title: "原版仍在", original: "保留", release }],
    async (project, records) => {
      await refreshToInclude(page, project.name);
      await openProjectRequirements(page, project.name);
      await chooseRelease(page, release.name);
      updateCatalogue(({ issues }) => {
        const row = issues.find(({ record }) => record.businessNo === records[0].businessNo)!;
        row.record.pi = "99002";
        row.record.piName = "新归属";
      });
      const reply = hold("projects.refreshSnapshot");
      await page.getByRole("button", { name: "刷新项目", exact: true }).click();
      const held = await reply;
      try {
        await page.getByRole("button", { name: `讨论需求 · ${title}`, exact: true }).click();
        await expect(page).toHaveURL((url) => url.searchParams.get("aireqRelease") === release.id);
      } finally {
        held.release();
      }
      await expect(page).toHaveURL((url) => url.searchParams.get("aireqRelease") === "99002");
      await page.getByRole("button", { name: "返回需求共创", exact: true }).click();
      await expect(releasePicker(page)).toHaveText("新归属");
      await expect(requirement(page, title)).toBeVisible();
    },
  );
});

test("刷新回执迟到且原项目下线时保留自由讨论草稿", async ({ page }) => {
  const hold = await holdAIReqReply(page);
  await enterWorkbench(page);
  const title = "下线前的目录记录";
  await withSourceProject("离开前的项目", [{ title, original: "待下线" }], async (project) => {
    await refreshToInclude(page, project.name);
    await openProjectRequirements(page, project.name);
    const row = page.getByRole("button", {
      name: `${title} · 查看需求详情`,
      exact: true,
      includeHidden: true,
    });
    await expect(row).toBeVisible();
    removeSourceProject(project);
    const reply = hold("projects.refreshSnapshot");
    await page.getByRole("button", { name: "刷新项目", exact: true }).click();
    const held = await reply;
    const editor = page.getByRole("textbox", { name: "消息内容", exact: true });
    try {
      await page.getByRole("button", { name: "自由讨论", exact: true }).click();
      await editor.fill("不绑定已下线项目");
      await expect(row).toHaveCount(1);
    } finally {
      held.release();
    }
    // 后台列表收到新目录后再断言，避免只检查回执尚在传输时的草稿。
    await expect(row).toHaveCount(0);
    await expect(editor).toBeVisible();
    await expect(editor).toContainText("不绑定已下线项目");
  });
});

test("源项目刷新后失效版本回到全部需求，项目移除后回到总览", async ({ page }) => {
  test.setTimeout(60_000);
  await enterWorkbench(page);
  await projectPicker(page).click();
  const firstProject = await page.getByRole("option").first().innerText();
  await page.keyboard.press("Escape");
  const rows = [
    {
      title: "已撤回版本中的接入需求",
      original: "接入请求",
      release: { id: "99001", name: "即将撤回" },
    },
    {
      title: "保留版本中的报表需求",
      original: "报表请求",
      release: { id: "99002", name: "继续交付" },
    },
  ];
  await withSourceProject("范围回退", rows, async (project) => {
    await refreshToInclude(page, project.name);
    await openProjectRequirements(page, project.name);
    await chooseRelease(page, "即将撤回");
    await expect(total(page, "共 1 条需求")).toBeVisible();
    await expect(requirement(page, "已撤回版本中的接入需求")).toBeVisible();
    await expect(requirement(page, "保留版本中的报表需求")).toHaveCount(0);

    updateCatalogue(({ issues }) => {
      const moved = issues.find(
        ({ projectId, record }) => projectId === project.id && record.pi === "99001",
      )!;
      moved.record.pi = null;
      moved.record.piName = null;
      moved.record.name = "迁到未分配范围的接入需求";
    });
    await expect(async () => {
      await refreshProjects(page);
      await expect(releasePicker(page)).toHaveText("全部需求", { timeout: 1_000 });
    }).toPass(catalogueRefresh);
    await expect(page.getByText("已更新项目和需求。", { exact: true })).toBeVisible();
    await expect(projectPicker(page)).toHaveText(project.name);
    await expect(total(page, "共 2 条需求")).toBeVisible();
    await expect(requirement(page, "迁到未分配范围的接入需求")).toBeVisible();
    await expect(requirement(page, "保留版本中的报表需求")).toBeVisible();
    await expect(requirement(page, "已撤回版本中的接入需求")).toHaveCount(0);

    removeSourceProject(project);
    await expect(async () => {
      await refreshProjects(page);
      await expect(page.getByTestId("aireq-project-progress")).toBeVisible({ timeout: 1_000 });
    }).toPass(catalogueRefresh);
    await expect(page.getByRole("region", { name: "需求列表", exact: true })).toHaveCount(0);
    await expect(projectPicker(page)).toHaveText(firstProject);
    await openProjectRequirements(page, lander);
    await expect(total(page, "共 316 条需求")).toBeVisible();
    await expect(requirement(page, "迁到未分配范围的接入需求")).toHaveCount(0);
  });
});

test.describe("1100 × 700 文档键盘阅读", () => {
  test.use({ viewport: { width: 1100, height: 700 } });

  test("空文档与真实草稿可从分页列表键盘阅读，收起后回到打开位置", async ({ page }) => {
    test.setTimeout(90_000);
    const keyword = "文档导航用例";
    const title = `${keyword} 1`;
    const original = "云龙原文仍单独保留给读者核对。";
    const content = "筛选后的列表位置必须在关闭文档后保留。";
    await enterWorkbench(page);
    const rows = Array.from({ length: 21 }, (_, index) => ({
      title: `${keyword} ${index + 1}`,
      original: index === 0 ? original : "供文档定位分页使用的另一条原始需求。",
      fields: { delivererOwner: employee },
    }));
    rows.push({
      title: "不在筛选中的列表项",
      original: "本条只用于验证关键词排除。",
      fields: { delivererOwner: employee },
    });
    await withSourceProject("文档导航", rows, async (project, records) => {
      await refreshToInclude(page, project.name);
      // 随机云龙项目只有目录记录，原生需求 Agent 写文件前必须走项目设置绑定工作目录。
      await configureDiscussionWorkspace(page, "yellow", project.name);
      await openProjectRequirements(page, project.name);
      await setKeyword(page, keyword);
      await expect(total(page, "匹配 21 条 · 当前范围共 22 条")).toBeVisible();
      await nextPage(page);

      const pane = page.getByRole("complementary", { name: "右侧工作区", exact: true });
      const tab = pane.getByRole("tab", { name: `${title} · 需求文档`, exact: true });
      const materials = pane.getByRole("region", { name: "需求文档", exact: true });
      const collapse = pane.getByRole("button", { name: "收起文档", exact: true });
      const opener = page.getByRole("button", { name: `查看文档 · ${title}`, exact: true });
      await opener.press("Enter");
      await expect(tab).toBeFocused();
      await expect(materials.getByRole("status").filter({ hasText: "暂无文档" })).toBeVisible();
      await expect(materials.getByRole("button", { name: "讨论需求", exact: true })).toBeVisible();
      await collapse.press("Enter");
      await expect(pane).toBeHidden();
      await expect(opener).toBeFocused();
      await expectPage(page, 2);

      const chat = discussionControls(page, "需求");
      await page.getByRole("button", { name: `讨论需求 · ${title}`, exact: true }).press("Enter");
      await chat.composer.fill("AIReq E2E 写入导航验收正文");
      await chat.send.click();
      await expect(chat.workspace.getByText("导航验收正文已写入。", { exact: true })).toBeVisible({
        timeout: 30_000,
      });
      await expect(materials.getByText(content, { exact: true })).toBeVisible({ timeout: 15_000 });
      await chat.back.click();
      await expect(removeChip(page, `关键词：${keyword}`)).toBeVisible();
      await nextPage(page);

      const draft = page.getByRole("button", { name: `V1 · 草稿 · ${title}`, exact: true });
      await draft.press("Enter");
      await expect(tab).toBeFocused();
      const selectedRow = page.getByRole("row").filter({ has: requirement(page, title) });
      await expect(selectedRow).toHaveAttribute("aria-current", "true");
      await expect(selectedRow.getByText(records[0].businessNo, { exact: true })).toBeInViewport({
        ratio: 1,
      });
      await expect(selectedRow.getByText(new RegExp(`${employee.slice(-8)}$`))).toBeInViewport({
        ratio: 1,
      });
      await expect(draft).toBeInViewport({ ratio: 1 });
      await expect(
        materials.getByRole("heading", { name: "导航验收业务需求", exact: true }),
      ).toBeVisible();
      await expect(materials.getByText(content, { exact: true })).toBeVisible();

      const fullView = pane.getByRole("button", { name: "完整视图", exact: true });
      const exit = pane.getByRole("button", { name: /^退出完整视图/ });
      const directory = materials.getByRole("combobox", { name: "文档目录", exact: true });
      await fullView.press("Enter");
      await expect(exit).toBeFocused();
      await directory.press("Space");
      await expect(page.getByRole("option", { name: "云龙原文", exact: true })).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(directory).toBeFocused();
      await expect(exit).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(fullView).toBeFocused();

      await directory.press("Space");
      await page.keyboard.press("Home");
      await expect(page.getByRole("option", { name: "云龙原文", exact: true })).toBeFocused();
      await page.keyboard.press("Enter");
      const originalTab = pane.getByRole("tab", { name: `${title} · 云龙原文`, exact: true });
      const originalPanel = pane.getByRole("tabpanel", { name: `${title} · 云龙原文`, exact: true });
      await expect(originalTab).toHaveAttribute("aria-selected", "true");
      await expect(originalPanel.getByText(original, { exact: true })).toBeVisible();
      const updated = "云龙上已经修改的正文。";
      updateCatalogue(({ issues }) => {
        issues.find(({ record }) => record.id === records[0].id)!.record.description = updated;
      });
      await expect(async () => {
        await refreshProjects(page);
        await expect(originalPanel.getByText(updated, { exact: true })).toBeVisible({ timeout: 1_000 });
      }).toPass(catalogueRefresh);
      await expect(originalTab).toHaveAttribute("aria-selected", "true");
      await expect(originalPanel.getByText(original, { exact: true })).toHaveCount(0);
      await originalTab.press("ArrowLeft");
      await expect(tab).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(materials.getByText(content, { exact: true })).toBeVisible();

      await collapse.press("Enter");
      await expect(pane).toBeHidden();
      await expect(draft).toBeFocused();
      await expect(removeChip(page, `关键词：${keyword}`)).toBeVisible();
      await expect(total(page, "匹配 21 条 · 当前范围共 22 条")).toBeVisible();
      await expectPage(page, 2);
      await expect(requirement(page, title)).toBeInViewport();
    });
  });
});

const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();

test("总览原位切换版本并更新四项指标，历史版本和未分配仍可进入", async ({ page }) => {
  test.setTimeout(90_000);
  await enterWorkbench(page, "g00000000");
  const recent = { id: "99001", name: "近期验证" };
  const next = { id: "99002", name: "交付验证" };
  const historic = { id: "99003", name: "历史验证" };
  const rows = [
    {
      title: `${recent.name} · 持续分析`,
      original: "先核对阶段",
      release: recent,
      fields: { createDate: daysAgo(10), turnAnalysisTime: daysAgo(45), delivererOwner: employee },
    },
    {
      title: `${recent.name} · 补录日期`,
      original: "缺少阶段起点",
      release: recent,
      fields: { createDate: "", delivererOwner: "" },
    },
    {
      title: `${recent.name} · 旧条目也计入`,
      original: "已经完成",
      release: recent,
      fields: { createDate: daysAgo(510), process: "完成" },
    },
    {
      title: "已交付的唯一需求",
      original: "第二组",
      release: next,
      fields: { createDate: daysAgo(2), process: "完成" },
    },
    {
      title: "只有历史版本",
      original: "不显示在近期",
      release: historic,
      fields: { createDate: daysAgo(540) },
    },
    { title: "未分配版本的接入", original: "不属于任何版本", fields: { createDate: "" } },
  ];
  await withSourceProject("版本总览", rows, async (project, records) => {
    await refreshToInclude(page, project.name);
    await configureDiscussionWorkspace(page, "yellow", project.name);
    await chooseProject(page, project.name);
    const overview = page.getByTestId("aireq-project-progress");
    const internalKeys = [
      project.id,
      recent.id,
      next.id,
      historic.id,
      ...records.map(({ id }) => id),
    ];
    const expectBusinessDisplay = async (surface: ReturnType<Page["locator"]>) => {
      const visibleText = await surface.innerText();
      const accessibleTree = await surface.ariaSnapshot();
      for (const key of internalKeys) {
        expect(visibleText, `Visible business surface leaked ${key}`).not.toContain(key);
        expect(accessibleTree, `Accessible business surface leaked ${key}`).not.toContain(key);
      }
    };
    const choices = overview.getByRole("region", { name: "近期版本", exact: true });
    const metric = (label: string) =>
      overview
        .locator("dl > div")
        .filter({
          has: page.getByText(label, { exact: true }),
        })
        .locator("dd");
    await expect(choices.getByRole("button", { name: /交付验证/ })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(metric("需求总数")).toHaveText("1");
    await expect(metric("已完成")).toHaveText(/(?=.*100%)(?=.*1\s*条)/);
    await expect(metric("曾定版")).toHaveText("0");
    await expect(metric("停留 ≥30 天")).toHaveText("0");
    await expect(choices.getByRole("button", { name: /历史验证/ })).toHaveCount(0);

    const recentChoice = choices.getByRole("button", { name: /近期验证/ });
    await recentChoice.press("Enter");
    await expect(overview.getByRole("heading", { name: recent.name, exact: true })).toBeVisible();
    await expect(recentChoice).toHaveAttribute("aria-pressed", "true");
    await expect(metric("需求总数")).toHaveText("3");
    await expect(metric("已完成")).toHaveText(/(?=.*33\.3%)(?=.*1\s*条)/);
    await expect(metric("曾定版")).toHaveText("0");
    await expect(metric("停留 ≥30 天")).toHaveText("1");
    const stayEntry = overview.locator(`[data-aireq-overview-entry="${records[0].businessNo}"]`);
    await expect(stayEntry).toHaveAccessibleName(/分析.*00000001.*\d+ 天/);
    await expect(overview.getByRole("button", { name: /补录日期/ })).toHaveAccessibleName(
      /当前责任人\s*—.*停留时间\s*—/,
    );
    await expect(overview.getByRole("button", { name: /旧条目也计入/ })).toHaveCount(0);
    await expect(
      overview.getByRole("heading", { name: project.name, level: 1, exact: true }),
    ).toBeVisible();
    await expectBusinessDisplay(overview);

    const theme = page.getByRole("switch", { name: "动效主题", exact: true });
    const done = metric("已完成");
    const aged = metric("停留 ≥30 天");
    const agedRow = stayEntry.locator('[data-stay-band="30-90"]');
    const recentDate = recentChoice.getByText(/^\d{2}\/\d{2}$/);
    const recentProgress = recentChoice.getByText("已完成 1 / 3", { exact: true });
    for (const viewport of overviewViewports) {
      await page.setViewportSize(viewport);
      await expect(choices.getByRole("heading", { name: "近期版本", exact: true })).toBeVisible();
      await expect(stayEntry.locator("svg.lucide-chevron-right")).toBeInViewport({ ratio: 1 });
      await expect(stayEntry).toHaveAccessibleName(/查看需求详情$/);
      await stayEntry.press("Enter");
      await expect(requirementDetails(page, rows[0].title)).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(stayEntry).toBeFocused();
      await expect(projectPicker(page)).toHaveAttribute("data-variant", "input");
      await expect(projectPicker(page)).toBeInViewport({ ratio: 1 });
      await expect(projectPicker(page)).toHaveCSS("border-left-width", "1px");
      await projectPicker(page).press("Enter");
      await expect(page.getByRole("option", { name: project.name, exact: true })).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(projectPicker(page)).toBeFocused();
      for (const isDark of [false, true]) {
        if (isDark) await theme.press("Enter");
        await expect(done.locator("span").first()).toHaveText("33.3%");
        await expect(done.locator("span").last()).toHaveText("1 条");
        await expect
          .poll(async () => {
            const color = await aged.evaluate((el) => getComputedStyle(el).color);
            const warning = await agedRow.evaluate((el) => getComputedStyle(el).color);
            const ordinary = await metric("需求总数").evaluate((el) => getComputedStyle(el).color);
            return color === warning && color !== ordinary;
          })
          .toBe(true);
        if (isDark) {
          const expectContrast = async () => {
            await expect.poll(() => textContrast(recentDate)).toBeGreaterThanOrEqual(4.5);
            await expect.poll(() => textContrast(recentProgress)).toBeGreaterThanOrEqual(4.5);
          };
          await expectContrast();
          await recentChoice.hover();
          await expectContrast();
          await theme.hover();
          await page.keyboard.press("Tab");
          await recentChoice.focus();
          await expect
            .poll(() => recentChoice.evaluate((el) => el.matches(":focus-visible")))
            .toBe(true);
          await expectContrast();
          await theme.press("Enter");
        }
      }
    }

    // Confirm real saved content from the overview stay entry, not a seeded metric.
    await stayEntry.press("Enter");
    await requirementDetails(page, rows[0].title)
      .getByRole("button", { name: "讨论此需求", exact: true })
      .press("Enter");
    await expect(
      page.getByRole("heading", { name: "持续分析", level: 1, exact: true }),
    ).toBeFocused();
    await sendReaderDocument(page, "请保存第一版需求。 E2E material review-v1", "时序违例汇总初版");
    const materials = sideWorkspace(page).getByRole("region", { name: "需求文档", exact: true });
    await materials.getByRole("button", { name: "检查定版条件", exact: true }).click();
    await materials
      .getByRole("button", { name: "确认需求 V1 定版（1 个文件）", exact: true })
      .click();
    await expect(materials.getByText("确认人 00000000", { exact: true })).toBeVisible();
    await sideWorkspace(page).getByRole("button", { name: "收起文档", exact: true }).click();
    await page.getByRole("button", { name: "项目总览", exact: true }).press("Enter");
    await expect(stayEntry).toBeFocused();
    await expect(metric("曾定版")).toHaveText("1");
    await expect(
      overview.getByRole("heading", { name: "最近文档更新", exact: true }),
    ).toBeVisible();
    await page.setViewportSize({ width: 1100, height: 700 });
    await expect(metric("需求总数")).toBeVisible();
    await expect(metric("已完成")).toBeVisible();
    await expect(metric("曾定版")).toBeVisible();
    await expect(metric("停留 ≥30 天")).toBeVisible();

    await overview
      .getByRole("button", { name: "查看本版本的 3 条需求", exact: true })
      .press("Enter");
    await expect(page.getByRole("heading", { name: "需求共创", exact: true })).toBeFocused();
    await expect(releasePicker(page)).toHaveText(recent.name);
    await expect(total(page, "共 3 条需求")).toBeVisible();
    await expect(requirement(page, rows[2].title)).toBeVisible();
    const list = page.getByRole("main", { name: "需求共创", exact: true });
    const tableRegion = list.getByRole("region", { name: "需求表格", exact: true });
    // 首次进入默认优先显示进展和开发、测试分工，窄窗不隐藏这些列。
    // 这些列带筛选入口：按钮的可访问名称是“筛选 <列名>”，列名字段只是按钮正文；
    // 标题列本身没有筛选按钮，不能用列名直接匹配按钮来证明进展列存在。
    for (const label of ["进展", "开发责任人", "测试责任人", "文档版本"]) {
      await expect(
        tableRegion.getByRole("button", { name: `筛选 ${label}`, exact: true }),
      ).toBeVisible();
    }
    // 精简列默认只优先展示分工列，编号与当前责任人按宽度补充；显式启用全部字段后核对真实值。
    await list.getByRole("button", { name: "列配置", exact: true }).click();
    const columns = page.getByRole("dialog", { name: "列配置", exact: true });
    await columns.getByRole("button", { name: "全部字段", exact: true }).click();
    await page.keyboard.press("Escape");
    await expect(columns).toBeHidden();
    const businessRow = list.getByRole("row").filter({ has: requirement(page, rows[0].title) });
    await expect(
      businessRow.getByRole("cell", { name: records[0].businessNo, exact: true }),
    ).toBeVisible();
    // 人员列显示去掉账号前缀后的工号，责任人单元格的按钮承载可访问名称。
    await expect(
      businessRow.getByRole("button", { name: "编辑当前责任人", exact: true }),
    ).toHaveText(employee.slice(1));
    await expect(
      businessRow.getByRole("button", { name: `V1 · 已定版 · ${rows[0].title}`, exact: true }),
    ).toBeVisible();
    await expectBusinessDisplay(list);
    await page.goBack();
    await overview.getByRole("button", { name: "未分配到版本 · 1 条需求", exact: true }).click();
    await expect(releasePicker(page)).toHaveText("全部需求");
    await expect(total(page, "匹配 1 条 · 当前范围共 6 条")).toBeVisible();
    await expect(requirement(page, rows[5].title)).toBeVisible();
    await page.goBack();
    await projectRequirementsEntry(overview).click();
    await expect(total(page, "共 6 条需求")).toBeVisible();
    await expect(requirement(page, rows[4].title)).toBeVisible();
  });
});

test("总览查看全部未完成需求时，滚轮只滚动需求行，到底也不带动页面", async ({ page }) => {
  test.setTimeout(45_000);
  await enterWorkbench(page);
  const release = { id: "99005", name: "停留滚动验证" };
  const stays = Array.from({ length: 24 }, (_, i) => ({
    title: `待处理需求 ${String(i + 1).padStart(2, "0")}`,
    original: "核对当前阶段停留时间。",
    release,
    fields: { createDate: daysAgo(i + 1), turnAnalysisTime: daysAgo(30 - i) },
  }));
  // 让左列足够长，使页面本身可滚动，验证列表到底后也不会把滚轮交给外层。
  const otherReleases = Array.from({ length: 15 }, (_, i) => ({
    title: `另一版本的需求 ${i + 1}`,
    original: "用于填充近期版本列表。",
    release: { id: String(99100 + i), name: `其他近期版本 ${i + 1}` },
    fields: { createDate: daysAgo(10 + i) },
  }));
  await withSourceProject("停留滚动", [...stays, ...otherReleases], async (project) => {
    await refreshToInclude(page, project.name);
    await chooseProject(page, project.name);
    const overview = page.getByTestId("aireq-project-progress");
    const heading = overview.getByRole("heading", {
      name: "未完成需求 · 当前阶段停留时间",
      exact: true,
    });
    const section = heading.locator("..");
    const firstRow = section.getByRole("button", { name: /^待处理需求 01 / });
    const lastRow = section.getByRole("button", { name: /^待处理需求 24 / });
    const expand = section.getByRole("button", { name: "查看全部 24 条", exact: true });
    const collapse = section.getByRole("button", { name: "收起", exact: true });
    const readScroll = () => overview.evaluate((el) => el.scrollTop);
    const top = (locator: Locator) => locator.evaluate((el) => el.getBoundingClientRect().top);

    for (const viewport of overviewViewports) {
      await page.setViewportSize(viewport);
      await expect(lastRow).toHaveCount(0);
      await expand.click();
      await expect(collapse).toHaveAttribute("aria-expanded", "true");
      await firstRow.hover();
      const pageTop = await readScroll();
      const headingTop = await top(heading);
      const firstRowTop = await top(firstRow);
      const header = section.getByText("当前责任人", { exact: true }).first();
      const headerTop = await top(header);
      await page.mouse.wheel(0, 150);
      await expect.poll(() => top(firstRow)).toBeLessThan(firstRowTop);
      expect(await readScroll()).toBe(pageTop);
      expect(await top(heading)).toBe(headingTop);
      expect(await top(header)).toBe(headerTop);

      const scrollArea = section.getByRole("region", {
        name: await heading.innerText(),
        exact: true,
      });
      await scrollArea.hover();
      await page.mouse.wheel(0, 2500);
      await expect
        .poll(() => scrollArea.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop))
        .toBeLessThanOrEqual(1);
      await expect(lastRow).toBeInViewport({ ratio: 0.99 });
      expect(await readScroll()).toBe(pageTop);
      await expect
        .poll(() => overview.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop))
        .toBeGreaterThan(100);
      await page.mouse.wheel(0, 450);
      // 鼠标滚轮由浏览器异步处理，等合成帧结束再读取页面位置。
      await page.evaluate(
        () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
      );
      expect(await readScroll()).toBe(pageTop);
      expect(await top(heading)).toBe(headingTop);
      await expect(collapse).toBeInViewport({ ratio: 1 });
      await scrollArea.press("Home");
      await expect(scrollArea).toBeFocused();
      await expect.poll(() => scrollArea.evaluate((el) => el.scrollTop)).toBe(0);
      await collapse.press("Enter");
      await expect(expand).toBeFocused();
      await expect(firstRow).toBeInViewport({ ratio: 1 });
      await expect(lastRow).toHaveCount(0);
    }
  });
});

test("没有 Release 的项目仍可从总览和未分配入口读取全部 IR", async ({ page }) => {
  test.setTimeout(45_000);
  await enterWorkbench(page);
  const title = "没有版本也要排入需求台账";
  await withSourceProject(
    "无版本",
    [{ title, original: "尚未排期", fields: { createDate: "" } }],
    async (project) => {
      await refreshToInclude(page, project.name);
      await chooseProject(page, project.name);
      for (const viewport of overviewViewports) {
        await page.setViewportSize(viewport);
        const empty = page.getByRole("region", { name: "暂无近期版本", exact: true });
        await expect(
          empty.getByText("近 12 个月没有版本新增需求。", { exact: true }),
        ).toBeVisible();
        await expect(page.locator("[data-aireq-release-summary]")).toHaveCount(0);
        const all = empty.getByRole("button", { name: "查看项目全部需求", exact: true });
        await expect(all).toBeInViewport({ ratio: 1 });
        await all.press("Enter");
        await expect(total(page, "共 1 条需求")).toBeVisible();
        await expect(requirement(page, title)).toBeVisible();
        await page.goBack();
        const unassigned = page.getByRole("button", {
          name: "未分配到版本 · 1 条需求",
          exact: true,
        });
        await expect(unassigned).toBeInViewport({ ratio: 1 });
        await unassigned.press("Enter");
        await expect(total(page, "匹配 1 条 · 当前范围共 1 条")).toBeVisible();
        await expect(requirement(page, title)).toBeVisible();
        await page.goBack();
      }
    },
  );
});

for (const viewport of [
  { width: 1280, height: 800 },
  { width: 1100, height: 700 },
]) {
  test(`工号键盘焦点与设置主内容跳转（${viewport.width}×${viewport.height}）`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await enterWorkbench(page);
    const navigation = page.getByRole("navigation", { name: "AIReq 工作台导航" });
    const recent = navigation.getByRole("button", { name: "最近讨论", exact: true });
    const free = navigation.getByRole("button", { name: "自由讨论", exact: true });
    await expect(recent).toBeInViewport({ ratio: 1 });
    await expect(free).toBeInViewport({ ratio: 1 });
    await recent.focus();
    await page.keyboard.press("Tab");
    await expect(free).toBeFocused();
    const profile = navigation.getByRole("button", { name: /^工号与界面菜单/ });
    await expect(profile.locator("svg.lucide-chevron-down")).toBeVisible();
    const theme = navigation.getByRole("switch", { name: "动效主题", exact: true });
    await theme.click();
    await expect(theme).toHaveAttribute("aria-checked", "true");
    for (const button of [
      recent,
      navigation.getByRole("button", { name: "帮助", exact: true }),
      navigation.getByRole("button", { name: "设置", exact: true }),
    ]) {
      await expect(button).toHaveCSS("transition-property", "--aireq-control-wash, transform");
    }
    const unfocusedShadow = await profile.evaluate(
      (element) => getComputedStyle(element).boxShadow,
    );
    await theme.focus();
    await page.keyboard.press("Tab");
    await expect(profile).toBeFocused();
    await expect
      .poll(() => profile.evaluate((element) => getComputedStyle(element).boxShadow))
      .not.toBe(unfocusedShadow);
    await page.keyboard.press("Enter");
    const employeeMenu = page.getByRole("menu").filter({
      has: page.getByRole("menuitem", { name: "切换账号", exact: true }),
    });
    await expect(employeeMenu).toBeVisible();
    await expect(page.getByTestId("login-trigger")).toHaveAttribute("aria-expanded", "true");
    await employeeMenu.getByRole("menuitem", { name: "界面缩放", exact: true }).press("ArrowRight");
    const shortcuts = page.locator(
      '[data-slot="dropdown-menu-sub-content"] [data-slot="dropdown-menu-shortcut"]',
    );
    await expect(shortcuts).toHaveCount(3);
    for (const shortcut of await shortcuts.all()) {
      await expect(shortcut).toBeVisible();
      await expect(shortcut).toHaveCSS("font-size", "12px");
    }
    await page.keyboard.press("ArrowLeft");
    await page.keyboard.press("Escape");
    await expect(profile).toBeFocused();

    const settings = navigation.getByRole("button", { name: "设置", exact: true });
    await page.keyboard.press("Tab");
    await expect(settings).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("button", { name: "返回工作区", exact: true })).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    const skip = page.getByRole("link", { name: "跳到主内容", exact: true });
    await expect(skip).toBeFocused();
    await expect(skip).toBeInViewport();
    await page.keyboard.press("Enter");
    const settingsMain = page.getByTestId("aireq-settings").getByRole("main");
    await expect(settingsMain).toBeFocused();
    await expect(settingsMain).toBeInViewport();
    await page.getByRole("button", { name: "返回工作区", exact: true }).click();

    const help = navigation.getByRole("button", { name: "帮助", exact: true });
    await help.press("Enter");
    const helpDialog = page.getByRole("dialog", { name: "业务流程帮助", exact: true });
    const workflow = helpDialog.getByLabel("完整业务流程", { exact: true });
    await expect(workflow).toBeFocused();
    await expect(workflow).toHaveCSS("box-shadow", /inset/);
    await expect(workflow).toContainText("IR（云龙中的原始需求）");
    await expect(workflow).toContainText("SR（从需求拆出的方案条目）");
    await expect(workflow).toContainText("可从顶栏「最近讨论」继续之前的讨论");
    await expect(workflow).toContainText("从未定版的需求只交接目录");
    await expect(workflow).toContainText("只交接最近一次已定版正文，草稿不进入交接");
    await expect(workflow).toContainText("已定版文档作为评论追加到云龙对应需求");
    await expect(workflow).toContainText("至少确认过一次");
    await page.keyboard.press("Escape");
    await expect(help).toBeFocused();
  });
}

test("跳过链接、帮助、列表与会话之间恢复键盘焦点", async ({ page }) => {
  test.setTimeout(45_000);
  await enterWorkbench(page);
  const skip = page.getByRole("link", { name: "跳到主内容", exact: true });
  // The workbench initially focuses its heading; re-enter the document by real tab order.
  await page
    .getByRole("navigation", { name: "AIReq 工作台导航" })
    .getByRole("button", { name: "项目总览", exact: true })
    .focus();
  for (
    let index = 0;
    index < 4 && !(await skip.evaluate((element) => element === document.activeElement));
    index++
  ) {
    await page.keyboard.press("Shift+Tab");
  }
  await expect(skip).toBeFocused();
  await expect(skip).toBeInViewport();
  await page.keyboard.press("Enter");
  await expect(page.locator("#aireq-main")).toBeFocused();

  const help = page.getByRole("button", { name: "帮助", exact: true });
  await help.press("Enter");
  const helpDialog = page.getByRole("dialog", { name: "业务流程帮助", exact: true });
  const handoff = helpDialog.getByRole("listitem").filter({
    has: page.getByRole("heading", { name: "将需求交接到红区", exact: true }),
  });
  await expect(handoff).toContainText("全部项目的 IR 目录单向交接给红区");
  await expect(handoff).toContainText("作为评论追加到云龙对应需求，不覆盖原评论");
  const confirmation = helpDialog.getByRole("listitem").filter({
    has: page.getByRole("heading", { name: "在本区核对并定版", exact: true }),
  });
  await expect(confirmation).toContainText("在右侧点击「检查定版条件」");
  await expect(confirmation).toContainText("黄区核对需求正文，红区核对需求依据和各 SR 材料");
  await page.keyboard.press("Escape");
  await expect(helpDialog).toBeHidden();
  await expect(help).toBeFocused();

  const title = "列表往返焦点";
  await withSourceProject(
    "焦点导航",
    [{ title, original: "先定位，再打开会话。" }],
    async (project) => {
      await refreshToInclude(page, project.name);
      await openProjectRequirements(page, project.name);
      await expect(page.getByRole("heading", { name: "需求共创", exact: true })).toBeFocused();
      const discuss = page.getByRole("button", { name: `讨论需求 · ${title}`, exact: true });
      for (const viewport of overviewViewports) {
        await page.setViewportSize(viewport);
        await openDocument(page, title).press("Enter");
        await expect(documentTab(page, title)).toBeFocused();
        await expect(discuss).toBeInViewport({ ratio: 1 });
        if (viewport.width === 1100) {
          await expect(discuss.locator("svg.lucide-messages-square")).toBeVisible();
        }
        await discuss.press("Enter");
        await expect(
          page.getByRole("heading", { name: title, level: 1, exact: true }),
        ).toBeFocused();
        await page.getByRole("button", { name: "返回需求共创", exact: true }).press("Enter");
        await expect(discuss).toBeFocused();
      }
    },
  );
});

test("分享链接未带版本或版本过期时，返回需求共创使用 IR 实际版本", async ({ page }) => {
  await enterWorkbench(page);
  const link = new URL(e2eWebOrigin("yellow"));
  link.searchParams.set("aireqProject", "gmockdev01");
  link.searchParams.set("aireqIr", "IR20990101000005");
  for (const previous of [undefined, "103"]) {
    if (previous) link.searchParams.set("aireqRelease", previous);
    await page.goto(link.href);
    await expect(page).toHaveURL((url) => url.searchParams.get("aireqRelease") === "102");
    await page.getByRole("button", { name: "返回需求共创", exact: true }).click();
    await expect(releasePicker(page)).toHaveText("时序签核");
    await expect(requirement(page, "批量汇总时序违例")).toBeVisible();
  }
});

test("缺少标识、归属错误和不存在的 IR 链接明确报错", async ({ page }) => {
  await enterWorkbench(page);
  const known = { aireqProject: "gmockdev01", aireqIr: "IR20990101000005" };
  for (const { params, message } of [
    { params: { aireqProject: known.aireqProject }, message: "需求链接无效：缺少项目或需求标识。" },
    {
      params: { ...known, aireqProject: "gmockdev02" },
      message: "需求链接无效或目标已不存在，请核对项目和需求归属。",
    },
    {
      params: { ...known, aireqIr: "IR209901019999999" },
      message: "需求链接无效或目标已不存在，请核对项目和需求归属。",
    },
  ]) {
    const url = new URL(e2eWebOrigin("yellow"));
    for (const [key, value] of Object.entries(params)) if (value) url.searchParams.set(key, value);
    await page.goto(url.href);
    const alert = page.getByRole("alert").filter({ hasText: message });
    await expect(alert).toBeVisible();
    await expect(page.getByTestId("aireq-agent-workspace")).toHaveCount(0);
    await alert.getByRole("button", { name: "关闭", exact: true }).click();
    await expect(alert).toHaveCount(0);
  }
});

test("首载默认项目读取失败时仍能切换到其他项目并打开需求", async ({ page }) => {
  await enterWorkbench(page);
  const originalProject = await projectPicker(page).innerText();
  // 新项目没有可用旧快照，必须先让离线目录在首次发现它时就读取失败。
  const first = { id: `e2e${randomUUID().slice(0, 8)}`, name: "首载故障开发", domains: [] };
  updateCatalogue((state) => state.projects.unshift(first));
  const restore = invalidateYunlongProjectRequirements(first.id);
  try {
    await expect(async () => {
      await page.reload();
      await expect(
        page.getByRole("alert").filter({ hasText: "当前项目的云龙需求暂未读取" }),
      ).toBeVisible({ timeout: 2_000 });
    }).toPass(catalogueRefresh);
    await openProjectRequirements(page, "协作平台开发");
    await expect(requirement(page, "批量汇总时序违例")).toBeVisible();
  } finally {
    restore();
    removeSourceProject(first);
  }
  // 不让后续页面命中本例的部分失败缓存。
  await expect(async () => {
    await page.reload();
    await expect(projectPicker(page)).toHaveText(originalProject, { timeout: 2_000 });
  }).toPass(catalogueRefresh);
});

test("共创首读项目失败后重试刷新目录并显示恢复的需求", async ({ page }) => {
  await enterWorkbench(page);
  const title = "恢复后首次读到";
  await withSourceProject("共创重试", [{ title, original: title }], async (project) => {
    const restore = invalidateYunlongProjectRequirements(project.id);
    try {
      await expect(async () => {
        await page.reload();
        await openProjectRequirements(page, lander);
        await projectPicker(page).click();
        await expect(page.getByRole("option", { name: project.name, exact: true })).toBeVisible({
          timeout: 1_000,
        });
      }).toPass(catalogueRefresh);
      await page.getByRole("option", { name: project.name, exact: true }).click();
      await expect(page.getByText("需求尚未读取，请重试。", { exact: true })).toBeVisible();
    } finally {
      restore();
    }
    await page.getByRole("status").filter({ hasText: "需求尚未读取" }).getByRole("button").click();
    await expect(requirement(page, title)).toBeVisible();
    await expect(page.getByRole("alert").filter({ hasText: "暂未读取" })).toHaveCount(0);
  });
});

test("保存目录尚无分享目标时保留链接，恢复后打开目标讨论", async ({ page }) => {
  await enterWorkbench(page);
  await withSourceProject("待恢复链接", [{ title: "待恢复需求", original: "原文" }], async (project, records) => {
    const url = new URL(e2eWebOrigin("yellow"));
    url.searchParams.set("aireqProject", project.id);
    url.searchParams.set("aireqIr", records[0].businessNo);
    const restore = interruptOfflineYunlong(e2ePaths("yellow").cloudDragonDb);
    try {
      await refreshProjects(page);
      await expect(page.getByRole("alert").filter({ hasText: "云龙读取失败" })).toBeVisible();
      await page.goto(url.href);
      await expect(page.getByRole("button", { name: "重新读取云龙目录" })).toBeVisible();
      await expect(page).toHaveURL(url.href);
      await expect(page.getByText(/需求链接无效/)).toHaveCount(0);
    } finally {
      restore();
    }
    await page.getByRole("button", { name: "重新读取云龙目录" }).click();
    await expect(page.getByTestId("aireq-agent-workspace")).toBeVisible();
    await expect(page.getByRole("heading", { name: "待恢复需求", exact: true })).toBeVisible();
  });
});

test("云龙刷新失败保留版本、筛选和旧数据；真实恢复后更新当前列表", async ({ page }) => {
  test.setTimeout(60_000);
  await enterWorkbench(page);
  const release = { id: "99001", name: "保留范围" };
  await withSourceProject(
    "故障恢复",
    [{ title: "电路旧标题", original: "同一筛选查询", release }],
    async (project) => {
      await refreshToInclude(page, project.name);
      await openProjectRequirements(page, project.name);
      await chooseRelease(page, release.name);
      await setKeyword(page, "电路");
      await expect(requirement(page, "电路旧标题")).toBeVisible();
      const restore = invalidateYunlongProjectRequirements(project.id);
      try {
        await expect(async () => {
          await refreshProjects(page);
          await expect(
            page.getByRole("alert").filter({ hasText: "部分云龙项目读取失败" }),
          ).toBeVisible({ timeout: 1_000 });
        }).toPass(catalogueRefresh);
        await expect(projectPicker(page)).toHaveText(project.name);
        await expect(releasePicker(page)).toHaveText(release.name);
        await expect(removeChip(page, "关键词：电路")).toBeVisible();
        await expect(total(page, "匹配 1 条 · 当前范围共 1 条")).toBeVisible();
        await expect(requirement(page, "电路旧标题")).toBeVisible();
      } finally {
        restore();
      }
      updateCatalogue(({ issues }) => {
        issues.find((row) => row.projectId === project.id)!.record.name = "电路恢复后新标题";
      });
      await expect(async () => {
        await refreshProjects(page);
        await expect(requirement(page, "电路恢复后新标题")).toBeVisible({ timeout: 1_000 });
      }).toPass(catalogueRefresh);
      await expect(releasePicker(page)).toHaveText(release.name);
      await expect(removeChip(page, "关键词：电路")).toBeVisible();
      await expect(requirement(page, "电路旧标题")).toHaveCount(0);
      await expect(page.getByRole("alert")).toHaveCount(0);
    },
  );
});

test("云龙项目目录故障时新页面显示保存的资料，显式刷新后恢复", async ({ page, browser }) => {
  await enterWorkbench(page);
  await withSourceProject("冷读恢复", [{ title: "仍可阅读全文", original: "保存的云龙原始说明" }], async (project) => {
    await refreshToInclude(page, project.name);
    await openProjectRequirements(page, project.name);
    await expect(requirement(page, "仍可阅读全文")).toBeVisible();

    const context = await browser.newContext({
      baseURL: e2eWebOrigin("yellow"), viewport: { width: 1100, height: 700 }, locale: "zh-CN",
    });
    const visitor = await context.newPage();
    const restore = interruptOfflineYunlong(e2ePaths("yellow").cloudDragonDb);
    let restored = false;
    try {
      // 先由真实刷新观察故障；新页面不应复用最近一次成功的三秒读缓存。
      await refreshProjects(page);
      await expect(page.getByRole("alert").filter({ hasText: "云龙读取失败" })).toBeVisible();
      await enterWorkbench(visitor, "g00000000");
      const warning = visitor.getByRole("alert").filter({ hasText: "云龙目录暂不可用" });
      await expect(warning).toBeVisible();
      await openProjectRequirements(visitor, project.name);
      await requirement(visitor, "仍可阅读全文").click();
      await expect(visitor.getByText("保存的云龙原始说明", { exact: true }).first()).toBeVisible();
      await visitor.keyboard.press("Escape");
      await visitor.getByRole("button", { name: "项目交接", exact: true }).click();
      await expect(visitor.getByRole("menuitem", { name: "同步全部项目到红区", exact: true })).toBeDisabled();
      await visitor.keyboard.press("Escape");

      restore();
      restored = true;
      await warning.getByRole("button", { name: "重新读取云龙目录" }).click();
      await expect(warning).toHaveCount(0);
      await expect(requirement(visitor, "仍可阅读全文")).toBeVisible();
    } finally {
      if (!restored) restore();
      await context.close();
    }
  });
});

test("原范围的真实刷新回执迟到时不能恢复旧范围或筛选", async ({ page }) => {
  test.setTimeout(60_000);
  const hold = await holdAIReqReply(page);
  await enterWorkbench(page);
  const release = { id: "99001", name: "刷新发起版本" };
  await withSourceProject(
    "迟到刷新",
    [{ title: "只在原项目", original: "原范围内容", release }],
    async (project) => {
      await refreshToInclude(page, project.name);
      await openProjectRequirements(page, project.name);
      await chooseRelease(page, release.name);
      await setKeyword(page, "只在原项目");
      await expect(requirement(page, "只在原项目")).toBeVisible();

      const result = hold("projects.refreshSnapshot");
      await page.getByRole("button", { name: "刷新项目", exact: true }).click();
      const captured = await result;
      try {
        await expect(page.getByRole("button", { name: "刷新中…", exact: true })).toBeDisabled();
        await chooseProject(page, lander);
        await expect(projectPicker(page)).toHaveText(lander);
      } finally {
        captured.release();
      }
      await expect(page.getByText("已更新项目和需求。", { exact: true })).toBeVisible();
      await expect(releasePicker(page)).toHaveText("全部需求");
      await expect(total(page, "共 316 条需求")).toBeVisible();
      await expect(removeChip(page, "关键词：只在原项目")).toHaveCount(0);
      await expect(requirement(page, "只在原项目")).toHaveCount(0);
    },
  );
});

test("标签筛选只全选搜索命中，未设置、清空草稿、取消与无结果恢复不改变版本", async ({ page }) => {
  test.setTimeout(45_000);
  await enterWorkbench(page);
  const release = { id: "99001", name: "筛选版本" };
  const rows = [
    {
      title: "读端校验",
      original: "回归验证",
      release,
      fields: { labels: [{ name: "布局回归" }, { name: "跨列验证" }] },
    },
    {
      title: "写端校验",
      original: "覆盖回归",
      release,
      fields: { labels: [{ id: "900001", title: "布局冒烟", category: "domain" }] },
    },
    {
      title: "另一类校验",
      original: "不是布局",
      release,
      fields: { labels: [{ name: "其他场景" }] },
    },
    { title: "未设标签校验", original: "没有分类", release, fields: { labels: [] } },
    {
      title: "另一个版本的布局校验",
      original: "跨版本排除",
      fields: { labels: [{ name: "布局回归" }] },
    },
  ];
  await withSourceProject("筛选边界", rows, async (project) => {
    await refreshToInclude(page, project.name);
    await openProjectRequirements(page, project.name);
    await chooseRelease(page, release.name);
    const dialog = page.getByRole("dialog", { name: "添加筛选条件", exact: true });
    const openTags = async () => {
      await search(page).press("ArrowDown");
      await dialog.getByRole("searchbox", { name: "搜索筛选字段", exact: true }).fill("标签");
      await dialog.getByRole("button", { name: "标签", exact: true }).click();
    };
    const options = dialog.getByRole("searchbox", { name: "搜索筛选选项", exact: true });
    const apply = dialog.getByRole("button", { name: "确定", exact: true });
    await openTags();
    await options.fill("布局");
    await expect(dialog.getByRole("checkbox", { name: "布局冒烟", exact: true })).toBeVisible();
    await dialog.getByRole("checkbox", { name: "全选", exact: true }).check();
    await expect(dialog.getByRole("checkbox", { name: "其他场景", exact: true })).toHaveCount(0);
    await apply.click();
    await expect(total(page, "匹配 2 条 · 当前范围共 4 条")).toBeVisible();
    await expect(requirement(page, rows[0].title)).toBeVisible();
    await expect(requirement(page, rows[1].title)).toBeVisible();
    await expect(requirement(page, rows[4].title)).toHaveCount(0);

    await openTags();
    await dialog.getByRole("button", { name: "清空", exact: true }).click();
    await dialog.getByRole("checkbox", { name: "未设置", exact: true }).check();
    await page.keyboard.press("Escape");
    await expect(total(page, "匹配 2 条 · 当前范围共 4 条")).toBeVisible();
    await expect(requirement(page, rows[3].title)).toHaveCount(0);
    await openTags();
    await dialog.getByRole("button", { name: "清空", exact: true }).click();
    await dialog.getByRole("checkbox", { name: "未设置", exact: true }).check();
    await apply.click();
    await expect(total(page, "匹配 1 条 · 当前范围共 4 条")).toBeVisible();
    await expect(requirement(page, rows[3].title)).toBeVisible();
    await search(page).fill("这个即时输入没有匹配");
    await expect(page.getByText("没有符合筛选条件的需求。", { exact: true })).toBeInViewport();
    await expect(total(page, "匹配 0 条 · 当前范围共 4 条")).toBeVisible();
    const clear = page.getByRole("button", { name: "清除筛选", exact: true }).last();
    await expect(clear).toBeInViewport();
    await clear.click();
    await expect(search(page)).toBeFocused();
    await expect(releasePicker(page)).toHaveText(release.name);
    await expect(total(page, "共 4 条需求")).toBeVisible();
    await expect(requirement(page, rows[2].title)).toBeVisible();
  });
});

test("列预设、显隐、键盘重排和空值后置排序按工号跨项目和新浏览器保存", async ({
  page,
  browser,
}) => {
  test.setTimeout(70_000);
  const owner = "a00000464";
  await enterWorkbench(page, owner);
  const rows = [
    { title: "创建时间早", original: "先创建", fields: { createDate: daysAgo(8) } },
    { title: "创建时间晚", original: "后创建", fields: { createDate: daysAgo(2) } },
    { title: "创建时间缺失", original: "没有时间戳", fields: { createDate: "" } },
  ];
  await withSourceProject("列首选项", rows, async (project, records) => {
    await refreshToInclude(page, project.name);
    await openProjectRequirements(page, project.name);
    const config = (target: Page) => target.getByRole("button", { name: "列配置", exact: true });
    const table = (target: Page) => target.getByRole("region", { name: "需求表格", exact: true });
    const dialog = page.getByRole("dialog", { name: "列配置", exact: true });
    const headers = (target: Page) => table(target).getByRole("columnheader");
    const selected = dialog
      .getByRole("list", { name: "已选字段顺序", exact: true })
      .getByRole("listitem");
    await config(page).click();
    await expect(dialog.getByRole("button", { name: "精简", exact: true })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await dialog.getByRole("button", { name: "责任分工", exact: true }).click();
    await expect(selected.filter({ hasText: "测试责任人" })).toBeVisible();
    await expect(selected.filter({ hasText: "文档版本" })).toHaveCount(0);
    await dialog.getByRole("button", { name: "全部字段", exact: true }).click();
    await expect(selected.filter({ hasText: "创建时间" })).toBeVisible();
    await expect(selected.filter({ hasText: "标签" })).toBeVisible();
    await dialog.getByRole("button", { name: "精简", exact: true }).click();
    const fields = dialog.getByRole("searchbox", { name: "搜索字段", exact: true });
    await fields.fill("不存在的字段");
    await expect(dialog.getByText("没有匹配的字段。", { exact: true })).toBeVisible();
    await fields.fill("创建时间");
    await dialog.getByRole("checkbox", { name: "创建时间", exact: true }).check();
    for (const label of [
      "标题",
      "当前责任人",
      "进展",
      "停留时间",
      "预估|卷积工作量",
      "开发责任人",
      "测试责任人",
      "文档版本",
    ]) {
      await dialog.getByRole("button", { name: `隐藏 ${label}`, exact: true }).press("Enter");
    }
    await expect(selected).toHaveCount(2);
    await expect(selected.first()).toContainText("需求编号");
    await expect(dialog.getByText("正在保存列配置…", { exact: true })).toBeHidden();
    const handle = dialog.getByRole("button", { name: "拖动 创建时间", exact: true });
    await handle.focus();
    await expect(handle).toBeFocused();
    await page.keyboard.press("Space");
    await expect(handle).toHaveAttribute("aria-pressed", "true");
    const dragStatus = dialog.getByRole("status").filter({ hasText: /创建时间/ });
    await expect(dragStatus).toHaveText("创建时间已移到创建时间的上方。");
    // aria-pressed only signals pickup; the keyboard sensor attaches keydown on a later task.
    await page.evaluate(
      () =>
        new Promise<void>((resolve) => {
          requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
        }),
    );
    await page.keyboard.press("ArrowUp");
    await expect(dragStatus).toHaveText("创建时间已移到需求编号的上方。");
    await page.keyboard.press("Space");
    await expect(selected.first()).toContainText("创建时间");
    await dialog.getByRole("button", { name: "下移 创建时间", exact: true }).press("Enter");
    await expect(selected.first()).toContainText("需求编号");
    await dialog.getByRole("button", { name: "上移 创建时间", exact: true }).press("Enter");
    await expect(dialog.getByText("正在保存列配置…", { exact: true })).toBeHidden();
    await expect(dialog.getByRole("alert")).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(headers(page)).toHaveText(["创建时间", "需求编号", "操作"]);
    const ids = (target: Page) => table(target).locator("tbody tr td:nth-child(2)");
    const created = table(page).getByRole("button", { name: "创建时间", exact: true });
    await expect(ids(page)).toHaveText([
      records[1].businessNo,
      records[0].businessNo,
      records[2].businessNo,
    ]);
    await created.press("Enter");
    await expect(headers(page).first()).toHaveAttribute("aria-sort", "ascending");
    await expect(ids(page)).toHaveText([
      records[0].businessNo,
      records[1].businessNo,
      records[2].businessNo,
    ]);
    await created.press("Space");
    await expect(headers(page).first()).toHaveAttribute("aria-sort", "descending");
    await expect(ids(page)).toHaveText([
      records[1].businessNo,
      records[0].businessNo,
      records[2].businessNo,
    ]);
    await created.press("Enter");
    const titleless = table(page).getByRole("button", {
      name: `查看需求详情 · ${rows[0].title}`,
      exact: true,
    });
    await titleless.click();
    await expect(
      page.getByRole("dialog").getByRole("heading", { name: rows[0].title, exact: true }),
    ).toBeVisible();
    await page.keyboard.press("Escape");
    await config(page).click();
    await expect(dialog.getByText("正在保存列配置…", { exact: true })).toBeHidden();
    await expect(dialog.getByRole("alert")).toHaveCount(0);
    await page.keyboard.press("Escape");
    await chooseProject(page, lander);
    await expect(headers(page)).toHaveText(["创建时间", "需求编号", "操作"]);
    await expect(headers(page).first()).toHaveAttribute("aria-sort", "ascending");

    const fresh = await browser.newContext({
      baseURL: e2eWebOrigin("yellow"),
      locale: "zh-CN",
      viewport: { width: 1440, height: 900 },
    });
    try {
      const other = await fresh.newPage();
      await enterWorkbench(other, owner);
      await openProjectRequirements(other, project.name);
      await expect(headers(other)).toHaveText(["创建时间", "需求编号", "操作"]);
      await expect(headers(other).first()).toHaveAttribute("aria-sort", "ascending");
      await expect(ids(other)).toHaveText([
        records[0].businessNo,
        records[1].businessNo,
        records[2].businessNo,
      ]);
      await config(other).click();
      const otherDialog = other.getByRole("dialog", { name: "列配置", exact: true });
      await otherDialog.getByRole("button", { name: "恢复默认", exact: true }).click();
      await expect(otherDialog.getByRole("button", { name: "精简", exact: true })).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      await expect(otherDialog.getByText("正在保存列配置…", { exact: true })).toBeHidden();
      await other.keyboard.press("Escape");
      for (const label of ["进展", "开发责任人", "测试责任人"]) {
        await expect(
          table(other).getByRole("button", { name: `筛选 ${label}`, exact: true }),
        ).toBeVisible();
      }
      await expect(table(other).locator("tbody tr").first()).toContainText(rows[1].title);
    } finally {
      await fresh.close();
    }
  });
});

function requirementDetails(page: Page, title: string) {
  return page.getByRole("dialog", { name: title, exact: true });
}

function scrollTop(locator: ReturnType<Page["locator"]>) {
  return locator.evaluate((element) => element.scrollTop);
}

test.describe("1100 × 700 分层阅读和文档状态", () => {
  test.use({ viewport: { width: 1100, height: 700 } });

  test("长原文命中、多个长评论、独立字段和图片预览逐层回焦", async ({ page }) => {
    test.setTimeout(60_000);
    await enterWorkbench(page);
    const imageUrl = await page
      .getByRole("navigation", { name: "AIReq 工作台导航" })
      .locator('img[src*="aireq-mark"]')
      .evaluate((element) => (element as HTMLImageElement).src);
    const paragraphs = (label: string) =>
      Array.from({ length: 28 }, (_, index) =>
        `${label}第 ${index + 1} 段：说明输入与反馈如何关联。`.repeat(4),
      ).join("\n\n");
    const title = "跨阶段说明和讨论";
    const query = "命中位于原文末部";
    const descriptionEnd = "描述结束：原文未被列表摘要截断。";
    const steps = "执行检查\n  保留原始输出";
    const original = `${paragraphs("描述")}\n\n这是${query}附近的完整上下文。\n\n<pre>${steps}</pre>\n\n![描述图](${imageUrl})\n\n${descriptionEnd}`;
    const makeComment = (text: string) => ({
      id: randomUUID(),
      type: "comment",
      detail: text,
      display_author: employee,
      createDate: daysAgo(1),
    });
    await withSourceProject(
      "完整原文",
      [
        {
          title,
          original,
          comments: [
            makeComment(`${paragraphs("首条")}\n\n![评论图](${imageUrl})\n\n首条评论末句`),
            makeComment(`${paragraphs("次条")}\n\n次条评论末句`),
          ],
          fields: {
            labels: [{ name: "验收" }, { id: "900001", title: "跨阶段", category: "domain" }],
            submitter: "",
            isRelatedDoc: true,
            comments: ["不得呈现的内嵌评论"],
            sourceContext: { lane: ["设计", null], required: false },
          },
        },
        { title: "没有评论的另一条需求", original: "无评论正文" },
      ],
      async (project) => {
        await refreshToInclude(page, project.name);
        await openProjectRequirements(page, project.name);
        await setKeyword(page, query);
        const hit = page
          .getByRole("row")
          .filter({ has: requirement(page, title) })
          .locator("mark");
        await expect(hit).toHaveText(query);
        await expect(hit).toBeInViewport();
        await expect(hit.locator("..")).toHaveText(
          new RegExp(`^….*这是${query}附近的完整上下文`, "s"),
        );
        const opener = requirement(page, title);
        await opener.press("Enter");
        const detail = requirementDetails(page, title);
        const body = detail.getByRole("region", { name: "描述和评论", exact: true });
        const fields = detail.getByRole("complementary", { name: "需求信息", exact: true });
        const description = body.getByRole("region", { name: "描述", exact: true });
        const comments = body.getByRole("region", { name: "评论", exact: true });
        await expect(description.getByText(descriptionEnd, { exact: true })).toHaveCount(1);
        await expect(description.locator("pre")).toHaveText(steps, { useInnerText: false });
        await expect(comments.getByText("2 条", { exact: true })).toBeVisible();
        await expect(fields.getByText("验收、跨阶段", { exact: true })).toBeVisible();
        await fields.getByText("更多业务字段", { exact: true }).click();
        const fieldValue = (name: string) =>
          fields.getByText(name, { exact: true }).locator("..").locator("dd");
        await expect(fieldValue("需求空间")).toHaveText("完整原文");
        await expect(fieldValue("提交人")).toHaveText("00000001");
        await expect(
          fields
            .getByText("是否需要关联文档", { exact: true })
            .locator("..")
            .getByText("是", { exact: true }),
        ).toBeVisible();
        await fields.getByText("原始字段", { exact: true }).click();
        await expect(fieldValue("domain")).toHaveText("990001");
        await expect(fieldValue("submitter")).toHaveText('""');
        await expect(fieldValue("labels")).toContainText('"title": "跨阶段"');
        await expect(
          fields.getByText("sourceContext", { exact: true }).locator(".."),
        ).toContainText(/设计.*null.*false/s);
        await expect(fields.getByText(/^(description|comments)$/)).toHaveCount(0);
        await expect(await scrollTop(body)).toBe(0);

        const verifyImage = async (container: ReturnType<Page["locator"]>, alt: string) => {
          const thumbnail = container.getByRole("button", { name: "打开图片预览", exact: true });
          await expect(thumbnail.getByRole("img", { name: alt, exact: true })).toBeVisible();
          await thumbnail.press("Enter");
          const preview = page.getByRole("dialog", { name: alt, exact: true });
          const image = preview.getByRole("img", { name: alt, exact: true });
          await expect(image).toBeVisible();
          const imageWidth = () =>
            image.evaluate((element) => element.getBoundingClientRect().width);
          await expect.poll(imageWidth).toBeGreaterThan(0);
          // 弹窗进场时图片已有宽度但仍在缩放，等布局稳定后再记录复位基线。
          await image.hover({ trial: true });
          const originalWidth = await imageWidth();
          await preview.getByRole("button", { name: "放大", exact: true }).click();
          const resetZoom = preview.getByRole("button", { name: "150%", exact: true });
          await expect(resetZoom).toBeVisible();
          await expect.poll(imageWidth).toBeGreaterThan(originalWidth);
          await resetZoom.click();
          await expect.poll(imageWidth).toBeCloseTo(originalWidth);
          await expect(preview.getByRole("button", { name: "关闭", exact: true })).toBeInViewport();
          await page.keyboard.press("Escape");
          await expect(preview).toBeHidden();
          await expect(thumbnail).toBeFocused();
        };
        await verifyImage(description, "描述图");
        const descriptionThumbnail = description.getByRole("button", {
          name: "打开图片预览",
          exact: true,
        });
        await descriptionThumbnail.press("Enter");
        const editPreview = page.getByRole("dialog", { name: "描述图", exact: true });
        const editImage = editPreview.getByRole("img", { name: "描述图", exact: true });
        await editPreview.getByRole("button", { name: "圈画", exact: true }).click();
        await editPreview.getByRole("button", { name: "矩形", exact: true }).click();
        const imageBox = (await editImage.boundingBox())!;
        await page.mouse.move(
          imageBox.x + imageBox.width * 0.2,
          imageBox.y + imageBox.height * 0.2,
        );
        await page.mouse.down();
        await page.mouse.move(
          imageBox.x + imageBox.width * 0.8,
          imageBox.y + imageBox.height * 0.8,
        );
        await page.mouse.up();
        // 独立只读预览没有接收方，完成按钮和离开确认都须明确是下载。
        await expect(editPreview.getByRole("button", { name: "下载标注图片" })).toBeVisible();
        await page.keyboard.press("Escape");
        const unsaved = page.getByRole("alertdialog", { name: "标注尚未保存" });
        const [download] = await Promise.all([
          page.waitForEvent("download"),
          unsaved.getByRole("button", { name: "下载标注图片" }).click(),
        ]);
        expect(download.suggestedFilename()).toMatch(/-edited\.png$/);
        expect([...(await readFile(await download.path())).subarray(0, 8)]).toEqual([
          137, 80, 78, 71, 13, 10, 26, 10,
        ]);
        await expect(editPreview).toBeHidden();
        const descriptionFull = description.getByRole("button", {
          name: "全屏阅读 · 描述",
          exact: true,
        });
        await descriptionFull.scrollIntoViewIfNeeded();
        const position = await scrollTop(body);
        await descriptionFull.press("Enter");
        const fullscreen = page.getByRole("dialog", { name: "描述", exact: true });
        const end = fullscreen.getByText(descriptionEnd, { exact: true });
        await end.scrollIntoViewIfNeeded();
        await expect(end).toBeInViewport();
        await verifyImage(fullscreen, "描述图");
        await page.keyboard.press("Escape");
        await expect(descriptionFull).toBeFocused();
        await expect.poll(() => scrollTop(body)).toBe(position);

        await detail.getByRole("button", { name: "跳至评论", exact: true }).press("Enter");
        await expect(comments).toBeFocused();
        const commentFull = comments.getByRole("button", {
          name: "全屏阅读 · 评论 1",
          exact: true,
        });
        await verifyImage(comments.getByRole("region", { name: "评论 1", exact: true }), "评论图");
        await commentFull.press("Enter");
        const firstComment = page.getByRole("dialog", { name: "评论 1", exact: true });
        await verifyImage(firstComment, "评论图");
        await firstComment.getByText("首条评论末句", { exact: true }).scrollIntoViewIfNeeded();
        await expect(firstComment.getByText("首条评论末句", { exact: true })).toBeInViewport();
        await page.keyboard.press("Escape");
        await expect(commentFull).toBeFocused();
        const secondFull = comments.getByRole("button", { name: "全屏阅读 · 评论 2", exact: true });
        await secondFull.press("Enter");
        const secondComment = page.getByRole("dialog", { name: "评论 2", exact: true });
        await secondComment.getByText("次条评论末句", { exact: true }).scrollIntoViewIfNeeded();
        await expect(secondComment.getByText("次条评论末句", { exact: true })).toBeInViewport();
        await expect(secondComment.getByText("首条评论末句", { exact: true })).toHaveCount(0);
        await page.keyboard.press("Escape");
        await expect(secondFull).toBeFocused();
        await page.keyboard.press("Escape");
        await expect(opener).toBeFocused();
        await expect(removeChip(page, `关键词：${query}`)).toBeVisible();
        await removeChip(page, `关键词：${query}`).click();
        await requirement(page, "没有评论的另一条需求").click();
        await expect(
          requirementDetails(page, "没有评论的另一条需求").getByText("暂无评论", { exact: true }),
        ).toBeVisible();
      },
    );
  });

  test("详情读取迟到不串 IR，评论真实读取故障独立恢复且不丢草稿", async ({ page }) => {
    test.setTimeout(55_000);
    const hold = await holdAIReqReply(page);
    await enterWorkbench(page);
    const titles = ["延迟的源需求", "当前的源需求"];
    await withSourceProject(
      "读取恢复",
      titles.map((title, index) => ({
        title,
        original: `${title}正文`,
        comments: [
          {
            id: randomUUID(),
            type: "comment",
            detail: `${title}的独有评论`,
            display_author: employee,
            createDate: daysAgo(index + 1),
          },
        ],
      })),
      async (project, records) => {
        await refreshToInclude(page, project.name);
        await openProjectRequirements(page, project.name);
        const oldResponse = hold("readRequirementDetails");
        await requirement(page, titles[0]).click();
        const old = await oldResponse;
        try {
          await expect(
            requirementDetails(page, titles[0]).getByText("正在加载需求详情…", { exact: true }),
          ).toBeVisible();
          await page.keyboard.press("Escape");
          const recover = invalidateYunlongComments({
            projectId: project.id,
            irId: records[1].businessNo,
          });
          const current = requirementDetails(page, titles[1]);
          const comments = current.getByRole("region", { name: "评论", exact: true });
          const draft = comments.getByRole("textbox", { name: "评论内容", exact: true });
          try {
            await requirement(page, titles[1]).click();
            await expect(current.getByText(`${titles[1]}正文`, { exact: true })).toBeVisible();
            await expect(comments.getByRole("alert")).toBeVisible();
            await draft.fill("读取失败期间的当前工号草稿");
            await expect(
              comments.getByRole("button", { name: "发表评论", exact: true }),
            ).toBeDisabled();
          } finally {
            recover();
          }
          await comments.getByRole("button", { name: "重新加载评论", exact: true }).click();
          await expect(comments.getByText(`${titles[1]}的独有评论`, { exact: true })).toBeVisible();
          await expect(draft).toHaveValue("读取失败期间的当前工号草稿");
        } finally {
          old.release();
        }
        const current = requirementDetails(page, titles[1]);
        await expect(current.getByText(`${titles[1]}正文`, { exact: true })).toBeVisible();
        await expect(current.getByText(`${titles[0]}正文`, { exact: true })).toHaveCount(0);
        await expect(current.getByText(`${titles[0]}的独有评论`, { exact: true })).toHaveCount(0);
        await expect(current.getByRole("textbox", { name: "评论内容", exact: true })).toHaveValue(
          "读取失败期间的当前工号草稿",
        );
      },
    );
  });
});

async function publishReaderDocument(page: Page, title: string, prompt: string, heading: string) {
  await page.getByRole("button", { name: `讨论需求 · ${title}`, exact: true }).click();
  const chat = discussionControls(page, "需求");
  await sendReaderDocument(page, prompt, heading);
  await chat.back.click();
}

async function sendReaderDocument(page: Page, prompt: string, heading: string) {
  const chat = discussionControls(page, "需求");
  await chat.composer.fill(prompt);
  await chat.send.click();
  await expect(page.getByRole("heading", { name: heading, exact: true })).toBeVisible({
    timeout: 30_000,
  });
  await expect(chat.stop).toBeHidden();
}

const sideWorkspace = (page: Page) =>
  page.getByRole("complementary", { name: "右侧工作区", exact: true });
const documentTab = (page: Page, title: string) =>
  sideWorkspace(page).getByRole("tab", { name: `${title} · 需求文档`, exact: true });
const openDocument = (page: Page, title: string) =>
  page.getByRole("button", { name: `查看文档 · ${title}`, exact: true });

test("需求共创显示当前排序与精简列状态，深色无匹配时筛选标签和搜索提示仍清晰", async ({ page }) => {
  await enterWorkbench(page, "a00000008");
  await openProjectRequirements(page, "Lander开发");
  const theme = page.getByRole("switch", { name: "动效主题", exact: true });
  const list = page.getByRole("main", { name: "需求共创", exact: true });
  const marker = list.getByText(/^排序：/);
  await expect(marker).toHaveText("排序：创建时间 · 降序");
  const idSort = list.getByRole("button", { name: "需求编号", exact: true });
  await idSort.press("Enter");
  await expect(marker).toHaveText("排序：需求编号 · 升序");
  await expect(idSort).toHaveAccessibleDescription("排序：需求编号 · 升序");
  await theme.press("Enter");
  await applyFilter(page, "进展", "完成");
  await setKeyword(page, "无匹配验收关键词99999");
  await expect(total(page, "匹配 0 条 · 当前范围共 316 条")).toBeVisible();
  for (const viewport of overviewViewports) {
    await page.setViewportSize(viewport);
    await search(page).focus();
    await expect
      .poll(() => textContrast(search(page), "::placeholder"))
      .toBeGreaterThanOrEqual(4.5);
    const keyword = list
      .getByRole("button", { name: "编辑关键词", exact: true })
      .getByText("关键词：", { exact: true });
    await expect.poll(() => textContrast(keyword)).toBeGreaterThanOrEqual(4.5);
    const progress = list.getByText("进展：", { exact: true });
    await expect(progress).toBeVisible();
    await expect.poll(() => textContrast(progress)).toBeGreaterThanOrEqual(4.5);
    await expect.poll(() => textContrast(idSort)).toBeGreaterThanOrEqual(4.5);

    await list.getByRole("button", { name: "列配置", exact: true }).click();
    const fields = page.getByRole("list", { name: "已选字段顺序", exact: true });
    await expect(fields.getByRole("listitem").filter({ hasText: "标题" })).toContainText("独立列");
    // 精简布局在这两个桌面宽度优先保留测试责任人。
    await expect(fields.getByRole("listitem").filter({ hasText: "测试责任人" })).toContainText(
      "独立列",
    );
    await page.keyboard.press("Escape");
  }
});

test("两条 IR 独立文档、真实分栏拖动、滚动和路径经标签切换及设置往返保留", async ({ page }) => {
  test.setTimeout(90_000);
  await enterWorkbench(page);
  const titles = ["分栏阅读甲", "分栏阅读乙"];
  const headings = ["工艺角报告逐条验收", "时序违例汇总初版"];
  await withSourceProject(
    "两条文档",
    titles.map((title) => ({ title, original: `${title}原文` })),
    async (project, records) => {
      await refreshToInclude(page, project.name);
      await configureDiscussionWorkspace(page, "yellow", project.name);
      await openProjectRequirements(page, project.name);
      await publishReaderDocument(
        page,
        titles[0],
        "请保存可分条发送的验收说明。 E2E material comment-long",
        headings[0],
      );
      await publishReaderDocument(
        page,
        titles[1],
        "请保存第一版需求。 E2E material review-v1",
        headings[1],
      );
      await setKeyword(page, "分栏阅读");
      const pane = sideWorkspace(page);
      const tab = (index: number) => documentTab(page, titles[index]);
      const body = (index: number) =>
        pane
          .getByRole("tabpanel", { name: `${titles[index]} · 需求文档`, exact: true })
          .getByTestId("material");
      const left = page.getByRole("region", { name: "需求列表", exact: true });
      const table = page.getByRole("region", { name: "需求表格", exact: true });
      // The panel library replaces the group's test ID; the split state still scopes its handle.
      const divider = page.getByRole("separator", { name: "调整需求列表与文档宽度", exact: true });
      const box = async (locator: ReturnType<Page["locator"]>) => {
        await expect(locator).toBeVisible();
        const result = await locator.boundingBox();
        if (!result) throw new Error("Expected a visible browser layout box");
        return result;
      };
      await openDocument(page, titles[0]).click();
      await expect(tab(0)).toBeFocused();
      await expect(body(0).getByRole("heading", { name: headings[0], exact: true })).toBeVisible();
      await expect(requirement(page, titles[0])).toBeInViewport();
      const initialViewport = page.viewportSize()!;
      for (const viewport of overviewViewports) {
        await page.setViewportSize(viewport);
        const narrow = viewport.width === 1100;
        const discuss = table.getByRole("button", { name: `讨论需求 · ${titles[0]}`, exact: true });
        await expect(discuss).toBeInViewport({ ratio: 1 });
        if (narrow) await expect(discuss.locator("svg.lucide-messages-square")).toBeVisible();
        else await expect(discuss.getByText("讨论需求", { exact: true })).toBeVisible();
        await expect(divider).toHaveCSS("cursor", "col-resize");
        await expect
          .poll(() => divider.evaluate((el) => getComputedStyle(el, "::before").height))
          .toBe("32px");
        const start = Number(await divider.getAttribute("aria-valuenow"));
        await divider.press("ArrowLeft");
        await expect
          .poll(async () => Number(await divider.getAttribute("aria-valuenow")))
          .toBeLessThan(start);
        await divider.press("ArrowRight");
        await expect
          .poll(async () => Number(await divider.getAttribute("aria-valuenow")))
          .toBeCloseTo(start, 1);
        const ownIdColumn = await table
          .getByRole("columnheader", { name: /^需求编号/ })
          .isVisible();
        await page.getByRole("button", { name: "列配置", exact: true }).click();
        const fields = page.getByRole("list", { name: "已选字段顺序", exact: true });
        await expect(fields.getByRole("listitem").filter({ hasText: "需求编号" })).toContainText(
          ownIdColumn ? "独立列" : "并入标题",
        );
        await page.keyboard.press("Escape");
        if (narrow) {
          const idSort = table.getByRole("button", { name: "需求编号", exact: true });
          await idSort.press("Enter");
          await expect(idSort).toHaveAccessibleDescription("排序：需求编号 · 升序");
        }
      }
      await page.setViewportSize(initialViewport);
      const leftBox = await box(left);
      const paneBox = await box(pane);
      const handleBox = await box(divider);
      const ratio = leftBox.width / (leftBox.width + paneBox.width);
      expect(ratio).toBeGreaterThan(0.52);
      expect(ratio).toBeLessThan(0.64);
      expect(Math.abs(paneBox.y - leftBox.y)).toBeLessThan(3);
      expect(Math.abs(paneBox.y + paneBox.height - (leftBox.y + leftBox.height))).toBeLessThan(3);
      expect(handleBox.width).toBeGreaterThanOrEqual(7);
      expect(Math.abs(handleBox.height - paneBox.height)).toBeLessThan(3);
      const tabsBox = await box(pane.getByTestId("aireq-side-pane-tabs"));
      expect(Math.abs(tabsBox.y + tabsBox.height - (await box(table)).y)).toBeLessThan(5);
      await page.mouse.move(handleBox.x + handleBox.width / 2, handleBox.y + handleBox.height / 2);
      await page.mouse.down();
      await page.mouse.move(handleBox.x - 75, handleBox.y + handleBox.height / 2, { steps: 5 });
      await page.mouse.up();
      await expect.poll(async () => (await box(pane)).width).toBeGreaterThan(paneBox.width + 35);
      await expect(requirement(page, titles[0])).toBeInViewport();

      const expandedDivider = await box(divider);
      const dividerCenterY = expandedDivider.y + expandedDivider.height / 2;
      await page.mouse.move(expandedDivider.x + expandedDivider.width / 2, dividerCenterY);
      await page.mouse.down();
      await page.mouse.move(leftBox.x + 360, dividerCenterY, { steps: 5 });
      await page.mouse.up();
      const progressFilter = table.getByRole("button", { name: "筛选 进展", exact: true });
      const titleHeading = table
        .getByRole("columnheader")
        .filter({ has: page.getByRole("button", { name: "标题", exact: true }) });
      const foldedProgressFilter = titleHeading.getByRole("button", {
        name: "筛选 进展",
        exact: true,
      });
      await expect(foldedProgressFilter).toBeVisible();
      const firstRow = table.getByRole("row").filter({ has: requirement(page, titles[0]) });
      const titleCell = firstRow.getByRole("rowheader");
      await expect(titleCell.getByText("分析", { exact: true })).toBeVisible();
      await expect(titleCell.getByText("停留时间", { exact: true })).toBeAttached();

      const narrowDivider = await box(divider);
      await page.mouse.move(narrowDivider.x + narrowDivider.width / 2, dividerCenterY);
      await page.mouse.down();
      await page.mouse.move(expandedDivider.x + expandedDivider.width / 2, dividerCenterY, {
        steps: 5,
      });
      await page.mouse.up();
      await expect(progressFilter).toBeVisible();
      await expect(foldedProgressFilter).toHaveCount(0);

      const materialPath = `docs/areq/${records[0].businessNo}/requirements.md`;
      const path = pane.getByRole("button", { name: "文件路径", exact: true });
      await path.click();
      await expect(page.getByTestId("material-full-path")).toHaveText(materialPath);
      await page.keyboard.press("Escape");
      await body(0).press("End");
      await expect.poll(() => scrollTop(body(0))).toBeGreaterThan(100);
      await expect
        .poll(() =>
          body(0).evaluate((element) =>
            Math.abs(element.scrollHeight - element.clientHeight - element.scrollTop),
          ),
        )
        .toBeLessThanOrEqual(1);
      // Use an interior reading position so a small viewport change cannot clamp it.
      const pageUp = await body(0).evaluateHandle((element) => {
        const state = { settled: false };
        function onScrollEnd() {
          if (
            element.scrollTop <= 100 ||
            element.scrollHeight - element.clientHeight - element.scrollTop <= 100
          )
            return;
          state.settled = true;
          element.removeEventListener("scrollend", onScrollEnd);
        }
        element.addEventListener("scrollend", onScrollEnd);
        return state;
      });
      try {
        await body(0).press("PageUp");
        await expect.poll(() => pageUp.evaluate(({ settled }) => settled)).toBe(true);
      } finally {
        await pageUp.dispose();
      }
      // The locator is hidden while the other tab is active; its retained scroll is checked on reactivation.
      const position = await scrollTop(body(0));
      await openDocument(page, titles[1]).click();
      await expect(tab(1)).toBeFocused();
      await expect(body(1).getByRole("heading", { name: headings[1], exact: true })).toBeVisible();
      await expect(body(1).getByRole("heading", { name: headings[0], exact: true })).toHaveCount(0);
      await tab(1).press("ArrowLeft");
      await expect(tab(0)).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(tab(0)).toHaveAttribute("aria-selected", "true");
      await expect.poll(() => scrollTop(body(0))).toBe(position);
      await expect(body(0)).toHaveAttribute("data-material-path", materialPath);

      const settings = page.getByRole("button", { name: "设置", exact: true });
      await settings.press("Enter");
      await expect(page.getByRole("button", { name: "返回工作区", exact: true })).toBeVisible();
      await expect(
        page.getByRole("tab", { name: `${titles[0]} · 需求文档`, exact: true }),
      ).toHaveCount(0);
      await expect(pane).toBeHidden();
      await page.getByRole("button", { name: "返回工作区", exact: true }).press("Enter");
      await expect(settings).toBeFocused();
      await expect(tab(0)).toHaveAttribute("aria-selected", "true");
      await expect.poll(() => scrollTop(body(0))).toBe(position);
      await expect(body(0)).toHaveAttribute("data-material-path", materialPath);

      await pane
        .getByRole("button", { name: `关闭 ${titles[0]} · 需求文档`, exact: true })
        .press("Enter");
      await expect(tab(1)).toBeFocused();
      await expect(tab(0)).toHaveCount(0);
      const overview = pane.getByRole("button", { name: "标签总览", exact: true });
      await overview.press("Enter");
      const search = page.getByPlaceholder("搜索标签…", { exact: true });
      await search.fill(titles[0]);
      const closed = page.getByRole("group", { name: "最近关闭", exact: true });
      await closed.getByRole("option", { name: `文档 · ${titles[0]}`, exact: true }).click();
      await expect(tab(0)).toHaveAttribute("aria-selected", "true");
      await overview.press("Enter");
      await expect(search).toHaveValue("");
      await expect(
        page.getByRole("option", { name: `文档 · ${titles[1]}`, exact: true }),
      ).toBeVisible();
      await search.press("Escape");
      await expect(body(0).getByRole("heading", { name: headings[0], exact: true })).toBeVisible();
      await expect(body(0)).toHaveAttribute("data-material-path", materialPath);
      await expect(removeChip(page, "关键词：分栏阅读")).toBeVisible();
      await expect(total(page, "匹配 2 条 · 当前范围共 2 条")).toBeVisible();
    },
  );
});

test("已关闭文档的迟到响应不接管活跃 IR；云龙原文读取失败后可在原标签重试", async ({ page }) => {
  test.setTimeout(75_000);
  const hold = await holdAIReqReply(page);
  await enterWorkbench(page);
  const titles = ["待关闭的阅读标签", "仍然活跃的阅读标签"];
  await withSourceProject(
    "文档可读性",
    titles.map((title) => ({ title, original: `${title}原文` })),
    async (project, records) => {
      await refreshToInclude(page, project.name);
      await openProjectRequirements(page, project.name);
      await page.getByRole("button", { name: `讨论需求 · ${titles[0]}`, exact: true }).click();
      const workspace = page.getByTestId("aireq-agent-workspace");
      await workspace.getByRole("button", { name: "查看云龙原文", exact: true }).click();
      const originalName = `${titles[0]} · 云龙原文`;
      const originalTab = sideWorkspace(page).getByRole("tab", { name: originalName, exact: true });
      const originalTabPanel = sideWorkspace(page).getByRole("tabpanel", {
        name: originalName,
        exact: true,
      });
      await expect(originalTabPanel.getByText(`${titles[0]}原文`, { exact: true })).toBeVisible();
      const divider = page.getByRole("separator", { name: "调整讨论区与文档宽度", exact: true });
      await divider.focus();
      await expect(divider).toBeFocused();
      await workspace.getByRole("button", { name: "返回需求共创", exact: true }).click();
      await expect(total(page, "共 2 条需求")).toBeVisible();
      const read = hold("readWorkflow");
      await openDocument(page, titles[0]).click();
      const old = await read;
      try {
        await expect(sideWorkspace(page).getByText("正在读取文档…", { exact: true })).toBeVisible();
        await openDocument(page, titles[1]).click();
        const activeTab = documentTab(page, titles[1]);
        const inactiveTab = documentTab(page, titles[0]);
        await expect(activeTab).toHaveAttribute("aria-selected", "true");
        await expect(sideWorkspace(page).getByText("暂无文档", { exact: true })).toBeVisible();
        // 未选中标签的关闭按钮在悬停或聚焦后才可用；移动焦点不激活该标签。
        await expect(activeTab).toBeFocused();
        await page.keyboard.press("ArrowLeft");
        await expect(inactiveTab).toBeFocused();
        const close = inactiveTab.getByRole("button", {
          name: `关闭 ${titles[0]} · 需求文档`,
          exact: true,
        });
        await page.keyboard.press("Tab");
        await expect(close).toBeFocused();
        await page.keyboard.press("Enter");
        await expect(inactiveTab).toHaveCount(0);
        await expect(activeTab).toHaveAttribute("aria-selected", "true");
      } finally {
        old.release();
      }
      const removed = records[0].businessNo;
      updateCatalogue(({ issues }) => {
        issues.splice(
          issues.findIndex(({ record }) => record.businessNo === removed),
          1,
        );
      });
      await expect(async () => {
        await refreshProjects(page);
        await expect(total(page, "共 1 条需求")).toBeVisible({ timeout: 1_000 });
      }).toPass(catalogueRefresh);
      await expect(documentTab(page, titles[1])).toHaveAttribute("aria-selected", "true");
      await expect(documentTab(page, titles[0])).toHaveCount(0);

      await sideWorkspace(page).getByRole("button", { name: "标签总览", exact: true }).click();
      await page.getByRole("option", { name: `文档 · ${titles[0]}`, exact: true }).click();
      const active = sideWorkspace(page).getByRole("tabpanel", {
        name: `${titles[0]} · 需求文档`,
        exact: true,
      });
      await expect(active.getByRole("alert")).toContainText("这条需求已不可用。");
      await expect(active.getByText("暂无文档", { exact: true })).toHaveCount(0);

      // The original tab calls readRequirementDetails, distinct from the official
      // document projection above and from the comment-list call in the dialog.
      await originalTab.press("Enter");
      await expect(originalTabPanel.getByRole("alert")).toHaveText("当前项目不存在该需求。");
      await expect(originalTabPanel.getByText(`${titles[0]}原文`, { exact: true })).toHaveCount(0);
      const retry = originalTabPanel.getByRole("button", { name: "重试", exact: true });
      await expect(retry).toBeVisible();
      const retryRead = hold("readRequirementDetails");
      await retry.press("Enter");
      const retriedDetails = await retryRead;
      try {
        await expect(
          originalTabPanel.getByText("正在加载需求详情…", { exact: true }),
        ).toBeVisible();
      } finally {
        retriedDetails.release();
      }
      await expect(originalTabPanel.getByRole("alert")).toHaveText("当前项目不存在该需求。");
      updateCatalogue(({ issues }) =>
        issues.push({ projectId: project.id, record: records[0], comments: [] }),
      );
      await expect(async () => {
        await refreshProjects(page);
        await expect(total(page, "共 2 条需求")).toBeVisible({ timeout: 1_000 });
      }).toPass(catalogueRefresh);
      await expect(originalTabPanel.getByRole("alert")).toHaveCount(0);
      await expect(originalTabPanel.getByText(`${titles[0]}原文`, { exact: true })).toBeVisible();
      await expect(originalTab).toHaveAttribute("aria-selected", "true");
      await documentTab(page, titles[0]).press("Enter");
      await expect(active.getByRole("alert")).toHaveCount(0);
      await expect(active.getByText("暂无文档", { exact: true })).toBeVisible();
      await expect(documentTab(page, titles[0])).toHaveAttribute("aria-selected", "true");
    },
  );
});

test("列配置保存真实断线保留本次编辑，手动重试后新浏览器读取服务端配置", async ({
  page,
  browser,
}) => {
  test.setTimeout(55_000);
  const owner = "a00000465";
  const transport = await holdAIReqReply(page);
  await enterWorkbench(page, owner);
  await openProjectRequirements(page, lander);
  const columnConfig = (target: Page) =>
    target.getByRole("button", { name: "列配置", exact: true });
  const dialogFor = (target: Page) => target.getByRole("dialog", { name: "列配置", exact: true });
  const compact = (target: Page) =>
    dialogFor(target).getByRole("button", { name: "精简", exact: true });
  const selectedField = (target: Page) =>
    dialogFor(target).getByRole("checkbox", { name: "创建时间", exact: true });
  const dialog = dialogFor(page);
  await columnConfig(page).click();
  await expect(compact(page)).toHaveAttribute("aria-pressed", "true");
  await expect(selectedField(page)).not.toBeChecked();

  // Cut the original socket before forwarding the write. Unlike losing the ACK,
  // this guarantees the old persisted state is real, without replacing a server reply.
  const write = "proposalTable.savePreferences";
  const fresh = await browser.newContext({ baseURL: e2eWebOrigin("yellow"), locale: "zh-CN" });
  try {
    const other = await fresh.newPage();
    const [restore] = await Promise.all([
      transport.interruptBefore(write),
      selectedField(page).check(),
    ]);
    try {
      await expect(dialog.getByRole("alert")).toContainText(/列配置尚未保存|连接已中断/);
      await expect(selectedField(page)).toBeChecked();
    } finally {
      restore();
    }

    // 列配置弹窗打开时顶栏不在可访问树中；先确认原浏览器已经重连，再让同工号的另一实例上线。
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    // 表格只按上次已提交配置显示；本次编辑留在弹层供显式重试。
    const tableHeaders = page
      .getByRole("region", { name: "需求表格", exact: true })
      .getByRole("columnheader");
    await expect(tableHeaders.filter({ hasText: "创建时间" })).toHaveCount(0);
    const presence = page.getByRole("button", { name: /^在线人数\s*\d+ 人$/ });
    await expect(presence).toBeVisible({ timeout: 15_000 });
    await presence.click();
    const roster = page.getByRole("dialog", { name: /^当前在线 · \d+ 人$/ });
    // 在线名单按系统白名单工号显示，而不是登录账号；直连回环地址为 127.0.0.1。
    const ownerRow = roster.getByRole("row").filter({
      has: page.getByRole("cell", { name: fixtureEmployeeNumber(owner), exact: true }),
    });
    await expect(ownerRow.getByRole("cell", { name: "127.0.0.1", exact: true })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(roster).toBeHidden();
    await columnConfig(page).click();
    await enterWorkbench(other, owner);
    await openProjectRequirements(other, lander);
    await columnConfig(other).click();
    await expect(compact(other)).toHaveAttribute("aria-pressed", "true");
    await expect(selectedField(other)).not.toBeChecked();
    await expect(selectedField(page)).toBeChecked();
    const retried = transport(write);
    await dialog.getByRole("button", { name: "重试", exact: true }).click();
    const receiptA = await retried;
    // A 的真实回执仍挂起时先登记 B，再安排 B 写前断线。
    const interruptedB = transport.interruptBefore(write);
    await selectedField(page).uncheck();
    try {
      await expect(dialog.getByText("正在保存列配置…", { exact: true })).toBeVisible();
    } finally {
      receiptA.release();
    }
    const restoreB = await interruptedB;
    try {
      await expect(dialog.getByRole("alert")).toContainText(/列配置尚未保存|连接已中断/);
      await expect(dialog.getByText("正在保存列配置…", { exact: true })).toBeHidden();
      await expect(selectedField(page)).not.toBeChecked();
    } finally {
      restoreB();
    }
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(tableHeaders.filter({ hasText: "创建时间" })).toBeVisible();
    await columnConfig(page).click();
    await expect(selectedField(page)).not.toBeChecked();
    await other.reload();
    await expect(other.getByTestId("aireq-project-progress")).toBeVisible();
    await openProjectRequirements(other, lander);
    await columnConfig(other).click();
    await expect(selectedField(other)).toBeChecked();
    await expect(other.getByRole("button", { name: "精简", exact: true })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
  } finally {
    await fresh.close();
  }
});

test("表头漏斗筛选跟随自定义横滚，清掉该列不影响当前版本", async ({ page }) => {
  test.setTimeout(45_000);
  await enterWorkbench(page, "a00000466");
  const release = { id: "99001", name: "表头筛选范围" };
  const rows = [
    {
      title: "带标签的回归",
      original: "来自当前版本",
      release,
      fields: { labels: [{ name: "并排验证" }] },
    },
    { title: "未带标签的回归", original: "来自当前版本", release },
    {
      title: "不在当前版本的回归",
      original: "不能因表头筛选进入范围",
      fields: { labels: [{ name: "并排验证" }] },
    },
  ];
  await withSourceProject("表头条件", rows, async (project) => {
    await refreshToInclude(page, project.name);
    await openProjectRequirements(page, project.name);
    await chooseRelease(page, release.name);
    await page.getByRole("button", { name: "列配置", exact: true }).click();
    const columns = page.getByRole("dialog", { name: "列配置", exact: true });
    await columns.getByRole("button", { name: "全部字段", exact: true }).click();
    await page.keyboard.press("Escape");
    const table = page.getByRole("region", { name: "需求表格", exact: true });
    const labels = table.getByRole("button", { name: "筛选 标签", exact: true });
    await labels.scrollIntoViewIfNeeded();
    await expect.poll(() => table.evaluate((element) => element.scrollLeft)).toBeGreaterThan(0);
    await expect(labels).toBeInViewport();
    await labels.press("Enter");
    const popup = page.getByRole("dialog", { name: "筛选 标签", exact: true });
    await popup.getByRole("checkbox", { name: "并排验证", exact: true }).check();
    await page.keyboard.press("Escape");
    await expect(total(page, "匹配 1 条 · 当前范围共 2 条")).toBeVisible();
    await expect(requirement(page, rows[0].title)).toBeVisible();
    await expect(requirement(page, rows[1].title)).toHaveCount(0);
    await expect(requirement(page, rows[2].title)).toHaveCount(0);
    await removeChip(page, "标签：并排验证").click();
    await expect(total(page, "共 2 条需求")).toBeVisible();
    await expect(releasePicker(page)).toHaveText(release.name);
  });
});

test("设置与需求会话往返保留筛选，从总览重进全部需求清空旧条件", async ({ page }) => {
  test.setTimeout(60_000);
  await enterWorkbench(page);
  const keyword = "往返筛选";
  const rows = ["甲", "乙", "丙"].map((name) => ({
    title: `${keyword} ${name}`,
    original: `${name} 的真实原文。`,
  }));
  await withSourceProject("筛选往返", rows, async (project) => {
    await refreshToInclude(page, project.name);
    await openProjectRequirements(page, project.name);
    await setKeyword(page, keyword);
    await applyFilter(page, "进展", "分析");
    await expect(total(page, "匹配 3 条 · 当前范围共 3 条")).toBeVisible();

    const settings = page.getByRole("button", { name: "设置", exact: true });
    await settings.click();
    await expect(page.getByRole("button", { name: "返回工作区", exact: true })).toBeVisible();
    await page.getByRole("button", { name: "返回工作区", exact: true }).click();
    await expect(settings).toBeVisible();
    await expect(removeChip(page, `关键词：${keyword}`)).toBeVisible();
    await expect(removeChip(page, "进展：分析")).toBeVisible();
    await expect(total(page, "匹配 3 条 · 当前范围共 3 条")).toBeVisible();

    await page.getByRole("button", { name: `讨论需求 · ${rows[0].title}`, exact: true }).click();
    await expect(
      page.getByRole("heading", { name: rows[0].title, level: 1, exact: true }),
    ).toBeFocused();
    await page.getByRole("button", { name: "返回需求共创", exact: true }).click();
    await expect(removeChip(page, `关键词：${keyword}`)).toBeVisible();
    await expect(removeChip(page, "进展：分析")).toBeVisible();
    await expect(total(page, "匹配 3 条 · 当前范围共 3 条")).toBeVisible();
    await expect(requirement(page, rows[2].title)).toBeVisible();

    await page.getByRole("button", { name: "项目总览", exact: true }).click();
    await expect(page.getByTestId("aireq-project-progress")).toBeVisible();
    await projectRequirementsEntry(page).click();
    await expect(releasePicker(page)).toHaveText("全部需求");
    await expect(removeChip(page, `关键词：${keyword}`)).toHaveCount(0);
    await expect(removeChip(page, "进展：分析")).toHaveCount(0);
    await expect(total(page, "共 3 条需求")).toBeVisible();
    for (const row of rows) await expect(requirement(page, row.title)).toBeVisible();
  });
});

test("未分配数为零的总览只给出全部需求入口，进入后仍在该项目", async ({ page }) => {
  test.setTimeout(45_000);
  await enterWorkbench(page);
  const release = { id: "99004", name: "全部已分配" };
  const rows = ["甲", "乙"].map((name) => ({
    title: `已分配需求 ${name}`,
    original: `${name} 的真实原文。`,
    release,
  }));
  await withSourceProject("无未分配", rows, async (project) => {
    await refreshToInclude(page, project.name);
    await chooseProject(page, project.name);
    const overview = page.getByTestId("aireq-project-progress");
    await expect(overview.getByRole("region", { name: "近期版本", exact: true })).toBeVisible();
    await expect(overview.getByRole("button", { name: /未分配到版本/ })).toHaveCount(0);
    const all = overview.getByRole("button", { name: "项目全部需求", exact: true });
    await expect(all).toBeVisible();
    await all.click();
    await expect(projectPicker(page)).toHaveText(project.name);
    await expect(releasePicker(page)).toHaveText("全部需求");
    await expect(total(page, "共 2 条需求")).toBeVisible();
    for (const row of rows) await expect(requirement(page, row.title)).toBeVisible();
  });
});

test("IR 字段使用同步后的 PI 和迭代选项，重连保留本页字段草稿且不补发写入", async ({ page }) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 1100, height: 700 });
  const transport = await holdAIReqReply(page);
  const owner = "g00000000";
  await enterWorkbench(page, owner);
  const title = "演示控件验收";
  await withSourceProject(
    "编辑控件",
    [
      {
        title,
        original: [
          "## 虚构描述",
          "演示正文",
          ...Array(18).fill("用于验证编辑空间的虚构长段落。"),
        ].join("\n\n"),
        release: { id: "99021", name: "演示 PI 甲" },
        fields: { iterateId: "99101", iterateName: "演示迭代甲" },
      },
      {
        title: "演示参考需求",
        original: "虚构资料",
        release: { id: "99022", name: "演示 PI 乙" },
        fields: { iterateId: "99102", iterateName: "演示迭代乙" },
      },
    ],
    async (project) => {
      await refreshToInclude(page, project.name);
      await openProjectRequirements(page, project.name);
      await requirement(page, title).click();
      const details = page.getByRole("dialog", { name: title, exact: true });
      await details.getByRole("button", { name: "编辑字段", exact: true }).click();
      const editor = details.getByRole("complementary", { name: "编辑字段", exact: true });
      const field = (name: string) =>
        editor.getByRole("button", { name: `编辑${name}`, exact: true });
      const control = (name: string) => editor.getByRole("combobox", { name, exact: true });
      const save = () => editor.getByRole("button", { name: "保存", exact: true }).click();
      const fieldSearch = editor.getByRole("textbox", { name: "搜索字段", exact: true });

      await fieldSearch.fill("版本");
      await field("PI").click();
      await control("PI").click();
      await page.getByRole("option", { name: "演示 PI 乙", exact: true }).click();
      await save();
      await expect(field("PI")).toHaveText("演示 PI 乙");
      await fieldSearch.clear();

      await field("迭代").click();
      await expect(editor.getByText("原迭代不在当前 PI 的选项中，请重新选择。")).toBeVisible();
      await control("迭代").click();
      await expect(page.getByRole("option", { name: "演示迭代甲", exact: true })).toHaveCount(0);
      await page.getByRole("option", { name: "演示迭代乙", exact: true }).click();
      await save();
      await expect(field("迭代")).toHaveText("演示迭代乙");

      await field("健康状态").click();
      await control("健康状态").click();
      await page.getByRole("option", { name: "风险", exact: true }).click();
      await save();
      await expect(field("健康状态")).toHaveText("风险");

      await field("是否需要代码开发").click();
      await expect(control("是否需要代码开发")).toBeVisible();
      await field("用户期望交付时间").click();
      await editor.locator('input[type="date"]').fill("2099-03-12");
      await save();
      await expect(field("用户期望交付时间")).toHaveText("2099-03-12");

      await fieldSearch.fill("无此字段");
      await editor.getByRole("button", { name: "清空搜索", exact: true }).click();
      await expect(fieldSearch).toBeFocused();
      await fieldSearch.fill("描述");
      await field("描述").click();
      const description = editor.getByRole("textbox", { name: "描述", exact: true });
      await expect(description.getByRole("heading", { name: "虚构描述" })).toBeVisible();
      const paragraph = description.getByRole("paragraph").first();
      await description.focus();
      const selectParagraph = () =>
        paragraph.evaluate((element) => {
          const text = document.createRange();
          text.selectNodeContents(element);
          document.getSelection()?.removeAllRanges();
          document.getSelection()?.addRange(text);
        });
      await selectParagraph();
      await page.keyboard.insertText("演示富文本");
      await expect(paragraph).toHaveText("演示富文本");
      await selectParagraph();
      await editor.getByRole("button", { name: "加粗", exact: true }).click();
      await expect(description.locator("b, strong")).toHaveText("演示富文本");
      await expect(editor.getByRole("button", { name: "保存", exact: true })).toBeInViewport({
        ratio: 1,
      });
      await description.press("ControlOrMeta+End");
      await expect(editor.getByRole("button", { name: "保存", exact: true })).toBeInViewport({
        ratio: 1,
      });
      await editor.getByRole("button", { name: "返回字段", exact: true }).click();
      await expect(field("描述")).toBeFocused();
      await expect(editor.getByText("草稿保留在当前页面，刷新会清除。")).toBeVisible();
      await fieldSearch.clear();
      await field("用户期望交付时间").click();
      const date = editor.locator('input[type="date"]');
      await date.fill("2099-03-13");
      // 在写入到达服务端前断开；同工号自动重连只回读，不得提交这次修改。
      const [restore] = await Promise.all([
        transport.interruptBefore("requirements.editField"),
        save(),
      ]);
      const reconnecting = page.getByText("正在重新连接…", { exact: true });
      try {
        await expect(reconnecting).toBeVisible();
      } finally {
        restore();
      }
      await expect(reconnecting).toBeHidden({ timeout: 15_000 });
      await page.keyboard.press("Escape");
      await expect(details).toBeHidden();
      await requirement(page, title).click();
      await details.getByRole("button", { name: "编辑字段", exact: true }).click();
      await field("用户期望交付时间").click();
      const comparison = editor.locator('dl[aria-label="比较云龙值与草稿"]');
      await expect(comparison).toContainText("云龙当前值2099-03-12");
      await expect(date).toHaveValue("2099-03-13");
      await expect(editor.getByRole("button", { name: "重试保存", exact: true })).toBeEnabled();

      const second = await page.context().newPage();
      try {
        await second.goto("/");
        await expect(second.getByTestId("aireq-project-progress")).toBeVisible();
        await openProjectRequirements(second, project.name);
        await requirement(second, title).click();
        const secondDetails = requirementDetails(second, title);
        await secondDetails.getByRole("button", { name: "编辑字段", exact: true }).click();
        const secondEditor = secondDetails.getByRole("complementary", { name: "编辑字段" });
        await secondEditor
          .getByRole("button", { name: "编辑用户期望交付时间", exact: true })
          .click();
        await expect(secondEditor.locator('input[type="date"]')).toHaveValue("2099-03-12");
        await secondEditor.getByRole("button", { name: "编辑描述", exact: true }).click();
        await expect(secondEditor.getByRole("textbox", { name: "描述" })).not.toContainText(
          "演示富文本",
        );
      } finally {
        await second.close();
      }

      // 旧面板的真实确认回执挂起时重开编辑器；后来输入不由它结算。
      const oldReply = transport("requirements.editField");
      await editor.getByRole("button", { name: "重试保存", exact: true }).click();
      const receipt = await oldReply;
      try {
        await editor.getByRole("button", { name: "返回需求信息", exact: true }).click();
        await details.getByRole("button", { name: "编辑字段", exact: true }).click();
        await field("用户期望交付时间").click();
        await expect(date).toHaveValue("2099-03-13");
        await date.fill("2099-03-14");
      } finally {
        receipt.release();
      }
      await field("描述").click();
      await expect(description.locator("b, strong")).toHaveText("演示富文本");
      await save();
      await expect(field("描述")).toContainText("演示富文本");
      await field("用户期望交付时间").click();
      await expect(date).toHaveValue("2099-03-14");

      // 切换账号结束这次登录；不刷新页面，换回原工号也不得恢复旧草稿。
      await page.keyboard.press("Escape");
      await expect(details).toBeHidden();
      const operator = page.getByRole("button", { name: /^工号与界面菜单，/ });
      async function switchAccount(account: string) {
        await operator.click();
        await page.getByRole("menuitem", { name: "切换账号", exact: true }).click();
        await page.getByRole("textbox", { name: "账号", exact: true }).fill(account);
        await page.getByRole("button", { name: "进入工作台", exact: true }).click();
        await expect(operator).toBeVisible();
      }
      await switchAccount(employee);
      await switchAccount(owner);
      await page.getByRole("button", { name: "项目总览", exact: true }).click();
      await openProjectRequirements(page, project.name);
      await requirement(page, title).click();
      await details.getByRole("button", { name: "编辑字段", exact: true }).click();
      await field("用户期望交付时间").click();
      await expect(date).toHaveValue("2099-03-13");
    },
  );
});

test("窄桌面列表等列就绪再显示，字段目录返回前后保持布局且可快改", async ({ page }) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 1100, height: 700 });
  const hold = await holdAIReqReply(page);
  await enterWorkbench(page, "g00000000");
  const title = "虚构长需求标题用于检验编辑入口出现前后的标题宽度与换行保持稳定";
  await withSourceProject("布局稳定", [{ title, original: "虚构需求正文" }], async (project) => {
    await refreshToInclude(page, project.name);
    const preferences = hold("proposalTable.readPreferences");
    await openProjectRequirements(page, project.name);
    const heldPreferences = await preferences;
    const list = page.getByRole("region", { name: "需求列表", exact: true });
    const table = list.getByRole("table");
    await expect(list.getByText("正在准备需求表格…", { exact: true })).toBeVisible();
    await expect(table).toBeHidden();

    const firstVisibleHeaders = list.evaluate(
      (element) =>
        new Promise<string[]>((resolve) => {
          function measure() {
            const table = element.querySelector("table");
            if (table?.getBoundingClientRect().width) {
              resolve(
                [...table.querySelectorAll("thead th")].map(
                  (cell) => cell.textContent?.trim() ?? "",
                ),
              );
            } else requestAnimationFrame(measure);
          }
          requestAnimationFrame(measure);
        }),
    );
    const fields = hold("requirements.editableFields");
    heldPreferences.release();
    const heldFields = await fields;
    const row = table.getByRole("row").filter({ has: requirement(page, title) });
    const progress = row.getByRole("combobox", { name: "编辑进展", exact: true });
    const geometry = () =>
      row.evaluate((element) => {
        const dimensions = (node: Element) => {
          const { x, y, width, height } = node.getBoundingClientRect();
          return [x, y, width, height];
        };
        return [
          dimensions(element),
          ...Array.from(element.children, dimensions),
          dimensions(element.querySelector("[data-aireq-control-label]")!),
        ];
      });
    let before: number[][];
    try {
      expect(await firstVisibleHeaders).toEqual(
        expect.arrayContaining(["标题", "进展", "开发责任人", "测试责任人", "文档版本", "操作"]),
      );
      await expect(progress).toHaveCount(0);
      before = await geometry();
    } finally {
      heldFields.release();
    }
    await expect(progress).toHaveText("分析");
    await expect(row.getByRole("button", { name: "编辑标题", exact: true })).toBeVisible();
    expect(await geometry()).toEqual(before);
    const developerColumn = table.getByRole("columnheader", { name: /开发责任人/ });
    // 精简布局在窄桌面仍优先保留开发责任人的分工列。
    await expect(developerColumn).toBeVisible();
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect(developerColumn).toBeVisible();
    await page.setViewportSize({ width: 1100, height: 700 });
    await expect(developerColumn).toBeVisible();
    await progress.click();
    await page.getByRole("option", { name: "开发", exact: true }).click();
    await expect(progress).toHaveText("开发");
  });
});

test("列表快改遇到外部冲突时保留选择，核对后由用户重试", async ({ page }) => {
  await enterWorkbench(page, "g00000000");
  const title = "虚构快改冲突验收";
  await withSourceProject(
    "快改核对",
    [{ title, original: "演示原文" }],
    async (project, [record]) => {
      await refreshToInclude(page, project.name);
      await openProjectRequirements(page, project.name);
      const row = page.getByRole("row").filter({ has: requirement(page, title) });
      const progress = row.getByRole("combobox", { name: "编辑进展", exact: true });
      await expect(progress).toHaveText("分析");

      updateCatalogue((state) => {
        const issue = state.issues.find(
          ({ projectId, record: item }) =>
            projectId === project.id && item.businessNo === record!.businessNo,
        );
        issue!.record.process = "开发";
      });
      await progress.click();
      await page.getByRole("option", { name: "测试", exact: true }).click();
      await row.getByRole("button", { name: "核对进展", exact: true }).click();
      const review = page.getByRole("dialog", { name: "核对进展", exact: true });
      const comparison = review.locator('dl[aria-label="比较云龙值与草稿"]');
      await expect(comparison).toContainText("云龙当前值开发");
      await expect(comparison).toContainText("你填写的值测试");
      await expect(progress).toHaveText("开发");
      await review.getByRole("button", { name: "重试保存", exact: true }).click();
      await expect(review).toBeHidden();
      await expect(progress).toHaveText("测试");
      await expect(row.getByRole("button", { name: "核对进展", exact: true })).toHaveCount(0);
    },
  );
});

test("项目总览及 IR 列表显示头像，宽表格的责任人姓名和工号同排", async ({ page }) => {
  test.setTimeout(45_000);
  await page.setViewportSize({ width: 1920, height: 900 });
  await stubEmployeeAvatars(page);
  await enterWorkbench(page);
  const title = "头像验收需求";
  await withSourceProject(
    "头像验收",
    [
      {
        title,
        original: "虚构头像验收需求。",
        release: { id: "99006", name: "头像验收版本" },
        fields: {
          createDate: daysAgo(3),
          turnAnalysisTime: daysAgo(35),
          delivererOwner: "演示责任人 00001234",
          creator: "演示创建人 HWX0000427",
          de: "演示甲 00001235",
          te: "演示乙 wx0000428",
        },
      },
    ],
    async (project) => {
      await refreshToInclude(page, project.name);
      await chooseProject(page, project.name);
      const stay = page.locator("[data-aireq-overview-entry]").filter({ hasText: title });
      const owner = stay.locator('[data-slot="avatar-image"]');
      await expect(stay).toContainText("演示责任人 00001234");
      await expect(owner).toHaveAttribute("src", `${employeeAvatarOrigin}/00001234/120`);
      await expect(owner).toBeVisible();

      await page.getByRole("button", { name: "查看本版本的 1 条需求", exact: true }).click();
      await page.getByRole("button", { name: "列配置", exact: true }).click();
      const columns = page.getByRole("dialog", { name: "列配置", exact: true });
      await columns.getByRole("searchbox", { name: "搜索字段" }).fill("创建人");
      await columns.getByRole("checkbox", { name: "创建人", exact: true }).check();
      await expect(columns.getByText("正在保存列配置…", { exact: true })).toBeHidden();
      await page.keyboard.press("Escape");
      const creatorCell = page.getByRole("cell", { name: "演示创建人 wx0000427", exact: true });
      await creatorCell.scrollIntoViewIfNeeded();
      const creator = creatorCell.locator('[data-slot="avatar-image"]');
      await expect(creator).toHaveAttribute("src", `${employeeAvatarOrigin}/wx0000427/120`);
      await expect(creator).toBeVisible();
      for (const label of ["演示甲 00001235", "演示乙 wx0000428"]) {
        const person = page.getByText(label, { exact: true });
        await expect(person).toBeInViewport({ ratio: 1 });
        expect(
          await person.evaluate((element) => {
            const text = document.createRange();
            text.selectNodeContents(element);
            return text.getClientRects().length;
          }),
        ).toBe(1);
      }
    },
  );
});

test("停留与文档更新列表在宽窄桌面按上限显示并可展开，更新入口打开对应 IR 文档", async ({
  page,
}) => {
  test.setTimeout(90_000);
  await enterWorkbench(page);
  const release = { id: "99005", name: "停留与更新" };
  const keyword = "更新入口";
  const rows = Array.from({ length: 6 }, (_, index) => ({
    title: `${keyword} ${index + 1}`,
    original: `第 ${index + 1} 条真实原文。`,
    release,
    fields: {
      createDate: daysAgo(3 + index),
      turnAnalysisTime: daysAgo(35 + index),
      delivererOwner: employee,
    },
  }));
  const heading = "时序违例汇总初版";
  await withSourceProject("分组上限", rows, async (project) => {
    await refreshToInclude(page, project.name);
    await configureDiscussionWorkspace(page, "yellow", project.name);
    await openProjectRequirements(page, project.name);
    for (const row of rows.slice(0, 4)) {
      await publishReaderDocument(
        page,
        row.title,
        "请保存第一版需求。 E2E material review-v1",
        heading,
      );
    }
    await page.getByRole("button", { name: "项目总览", exact: true }).click();
    const overview = page.getByTestId("aireq-project-progress");
    await expect(overview).toBeVisible();
    const stays = overview.locator("[data-aireq-overview-entry]");
    const updatesHeading = overview.getByRole("heading", { name: "最近文档更新", exact: true });
    const updatesSection = updatesHeading.locator("..");
    await expect(overview.locator("[data-aireq-release-summary]")).toBeVisible();
    await expect(updatesHeading).toBeVisible();
    await expect(stays).toHaveCount(5);
    await expect(updatesSection.getByRole("listitem")).toHaveCount(4);
    const stayMore = overview.getByRole("button", { name: "查看全部 6 条", exact: true });
    await expect(stayMore).toBeVisible();
    await expect(overview.getByRole("button", { name: "查看全部 4 条", exact: true })).toBeHidden();
    await stayMore.click();
    await expect(stays).toHaveCount(6);
    await overview.getByRole("button", { name: "收起", exact: true }).click();
    await expect(stays).toHaveCount(5);

    await page.setViewportSize({ width: 1100, height: 700 });
    await expect(overview.locator("[data-aireq-overview-entry]:visible")).toHaveCount(3);
    await expect(updatesSection.locator("li:visible")).toHaveCount(3);
    const stayMoreNarrow = overview.getByRole("button", { name: "查看全部 6 条", exact: true });
    const updateMoreNarrow = overview.getByRole("button", { name: "查看全部 4 条", exact: true });
    await expect(stayMoreNarrow).toBeVisible();
    await expect(updateMoreNarrow).toBeVisible();
    await stayMoreNarrow.click();
    await updateMoreNarrow.click();
    await expect(overview.locator("[data-aireq-overview-entry]:visible")).toHaveCount(6);
    await expect(updatesSection.locator("li:visible")).toHaveCount(4);

    await updatesSection.getByRole("button").filter({ hasText: rows[0].title }).click();
    await expect(documentTab(page, rows[0].title)).toHaveAttribute("aria-selected", "true");
    await expect(
      sideWorkspace(page)
        .getByRole("tabpanel", { name: `${rows[0].title} · 需求文档`, exact: true })
        .getByRole("heading", { name: heading, exact: true }),
    ).toBeVisible();
    await expect(releasePicker(page)).toHaveText(release.name);
    await expect(total(page, "共 6 条需求")).toBeVisible();
  });
});

test("同项目各 Release、全部及未分配隔离侧栏，旧版本的迟到回执不接管当前文档", async ({ page }) => {
  test.setTimeout(90_000);
  const hold = await holdAIReqReply(page);
  await enterWorkbench(page);
  const first = { id: "99101", name: "侧栏隔离甲版本" };
  const second = { id: "99102", name: "侧栏隔离乙版本" };
  const [firstTitle, secondTitle, unassignedTitle] = ["版本甲文档", "版本乙文档", "未分配文档"];
  const heading = "时序违例汇总初版";
  await withSourceProject(
    "同项目侧栏隔离",
    [
      { title: firstTitle, original: "甲版本原文", release: first },
      { title: secondTitle, original: "乙版本原文", release: second },
      { title: unassignedTitle, original: "未分配范围原文" },
    ],
    async (project) => {
      await refreshToInclude(page, project.name);
      await configureDiscussionWorkspace(page, "yellow", project.name);
      await openProjectRequirements(page, project.name);
      await publishReaderDocument(
        page,
        firstTitle,
        "请保存第一版需求。 E2E material review-v1",
        heading,
      );

      const pane = sideWorkspace(page);
      const tabs = pane.getByRole("tab");
      const activeTab = (title: string) => documentTab(page, title);
      const collapse = pane.getByRole("button", { name: "收起文档", exact: true });
      await openDocument(page, unassignedTitle).click();
      await expect(activeTab(unassignedTitle)).toHaveAttribute("aria-selected", "true");
      await expect(activeTab(firstTitle)).toBeVisible();

      await chooseRelease(page, first.name);
      await expect(pane).toBeHidden();
      const read = hold("readWorkflow");
      await openDocument(page, firstTitle).click();
      const old = await read;
      let current: Awaited<ReturnType<typeof hold>> | undefined;
      try {
        await expect(pane.getByText("正在读取文档…", { exact: true })).toBeVisible();
        await chooseRelease(page, second.name);
        await expect(pane).toBeHidden();
        const nextRead = hold("readWorkflow");
        await openDocument(page, secondTitle).click();
        current = await nextRead;
        await expect(activeTab(secondTitle)).toHaveAttribute("aria-selected", "true");
      } finally {
        old.release();
        current?.release();
      }
      await expect(
        pane
          .getByRole("tabpanel", { name: `${secondTitle} · 需求文档`, exact: true })
          .getByText("暂无文档", { exact: true }),
      ).toBeVisible();
      await expect(tabs).toHaveCount(1);
      await expect(activeTab(secondTitle)).toHaveAttribute("aria-selected", "true");
      await expect(pane.getByRole("heading", { name: heading, exact: true })).toHaveCount(0);

      await collapse.click();
      await chooseRelease(page, first.name);
      await expect(tabs).toHaveCount(1);
      await expect(activeTab(firstTitle)).toHaveAttribute("aria-selected", "true");
      await expect(pane.getByRole("heading", { name: heading, exact: true })).toBeVisible();
      await chooseRelease(page, second.name);
      await expect(pane).toBeHidden();
      await chooseRelease(page, "全部需求");
      await expect(tabs).toHaveCount(2);
      await expect(activeTab(unassignedTitle)).toHaveAttribute("aria-selected", "true");

      await page.getByRole("button", { name: "项目总览", exact: true }).click();
      await page.getByRole("button", { name: "未分配到版本 · 1 条需求", exact: true }).click();
      await expect(requirement(page, unassignedTitle)).toBeVisible();
      await expect(pane).toBeHidden();
      await openDocument(page, unassignedTitle).click();
      await expect(tabs).toHaveCount(1);
      await expect(activeTab(unassignedTitle)).toHaveAttribute("aria-selected", "true");

      await page
        .getByRole("button", { name: `讨论需求 · ${unassignedTitle}`, exact: true })
        .click();
      const discussion = page.getByTestId("aireq-agent-workspace");
      await discussion.getByRole("button", { name: "查看云龙原文", exact: true }).click();
      await expect(tabs).toHaveCount(2);
      await expect(activeTab(unassignedTitle)).toBeVisible();
      await expect(pane.getByText("未分配范围原文", { exact: true })).toBeVisible();
      await discussion.getByRole("button", { name: "返回需求共创", exact: true }).click();
      await expect(pane).toBeHidden();

      await page.getByRole("button", { name: "项目总览", exact: true }).click();
      await projectRequirementsEntry(page).click();
      await expect(tabs).toHaveCount(2);
      await expect(activeTab(unassignedTitle)).toHaveAttribute("aria-selected", "true");
      await expect(activeTab(firstTitle)).toBeVisible();
    },
  );
});

test("旧项目文档读取回执迟到时切换项目与版本不接管当前侧栏", async ({ page }) => {
  test.setTimeout(90_000);
  const hold = await holdAIReqReply(page);
  await enterWorkbench(page);
  const heading = "时序违例汇总初版";
  const oldTitle = "迟到范围甲文档";
  const newTitle = "迟到范围乙文档";
  const oldRelease = { id: "99011", name: "旧范围版本" };
  const newRelease = { id: "99012", name: "新范围版本" };
  await withSourceProject(
    "迟到范围甲",
    [{ title: oldTitle, original: "旧范围原文用于核对。", release: oldRelease }],
    async (oldProject) => {
      await refreshToInclude(page, oldProject.name);
      await configureDiscussionWorkspace(page, "yellow", oldProject.name);
      await openProjectRequirements(page, oldProject.name);
      await publishReaderDocument(
        page,
        oldTitle,
        "请保存第一版需求。 E2E material review-v1",
        heading,
      );
      await expect(releasePicker(page)).toHaveText("全部需求");
      await chooseRelease(page, oldRelease.name);
      const read = hold("readWorkflow");
      await openDocument(page, oldTitle).click();
      const old = await read;
      let released = false;
      const releaseOld = () => {
        if (released) return;
        released = true;
        old.release();
      };
      try {
        await withSourceProject(
          "迟到范围乙",
          [{ title: newTitle, original: "新范围暂无文档。", release: newRelease }],
          async (newProject) => {
            await refreshToInclude(page, newProject.name);
            await chooseProject(page, newProject.name);
            await expect(projectPicker(page)).toHaveText(newProject.name);
            await chooseRelease(page, newRelease.name);
            await openDocument(page, newTitle).click();
            const currentTab = documentTab(page, newTitle);
            await expect(currentTab).toHaveAttribute("aria-selected", "true");
            await expect(
              sideWorkspace(page)
                .getByRole("tabpanel", { name: `${newTitle} · 需求文档`, exact: true })
                .getByText("暂无文档", { exact: true }),
            ).toBeVisible();

            releaseOld();
            await expect(projectPicker(page)).toHaveText(newProject.name);
            await expect(releasePicker(page)).toHaveText(newRelease.name);
            await expect(documentTab(page, oldTitle)).toHaveCount(0);
            await expect(currentTab).toHaveAttribute("aria-selected", "true");
            await expect(
              sideWorkspace(page).getByRole("heading", { name: heading, exact: true }),
            ).toHaveCount(0);
            await expect(
              sideWorkspace(page)
                .getByRole("tabpanel", { name: `${newTitle} · 需求文档`, exact: true })
                .getByText("暂无文档", { exact: true }),
            ).toBeVisible();
          },
        );
      } finally {
        releaseOld();
      }
    },
  );
});
