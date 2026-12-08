import { Database } from "bun:sqlite";
import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import {
  configureDiscussionWorkspace,
  discussionControls,
  openDiscussion,
  openProject,
  signIn,
} from "./aireq-discussion-browser.ts";
import { e2ePaths } from "./runtime.ts";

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
    id: "90000100",
    // 云龙主键不是业务编号；原生写入回执按规范的 14 位 IR 编号匹配。
    businessNo: "IR20990101900100",
    domain: domain.id,
    name: title,
    description: "右侧文档默认展开与手动收起验收用原始需求。",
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
    ir: { id: record.businessNo, title },
    remove() {
      updateCatalogue((state) => {
        state.projects = state.projects.filter(({ id }) => id !== project.id);
        state.issues = state.issues.filter(({ projectId }) => projectId !== project.id);
      });
    },
  };
}

async function refreshToInclude(page: Page, project: string) {
  await expect
    .poll(
      async () => {
        const refresh = page.getByRole("button", { name: "刷新项目", exact: true });
        await refresh.click();
        await expect(refresh).toBeEnabled();
        await page.getByRole("combobox", { name: "项目", exact: true }).click();
        const published = await page
          .getByRole("option", { name: project, exact: true })
          .isVisible();
        await page.keyboard.press("Escape");
        return published;
      },
      { intervals: [3_000], timeout: 15_000 },
    )
    .toBe(true);
}

function sidePane(page: Page) {
  const pane = page.getByRole("complementary", { name: "右侧工作区", exact: true });
  const material = pane.getByRole("region", { name: "需求文档", exact: true });
  return {
    pane,
    material,
    collapse: pane.getByRole("button", { name: "收起文档", exact: true }),
  };
}

test("已有材料重进需求讨论默认展开，手动收起后聊天与保存文件不自动展开", async ({ page }) => {
  test.setTimeout(90_000);
  const fixture = addSourceProject("侧栏默认", "侧栏展开与收起验收");
  try {
    await page.goto("/");
    await signIn(page, "a00000001");
    await refreshToInclude(page, fixture.project.name);
    // 动态云龙项目没有预配工作目录，先通过真实设置为原生 write 提供目标。
    await configureDiscussionWorkspace(page, "yellow", fixture.project.name);
    await openProject(page, fixture.project.name);

    const chat = await openDiscussion(page, "需求", fixture.ir);
    await chat.composer.fill("AIReq E2E 写入导航验收正文");
    await chat.send.click();
    const first = sidePane(page);
    await expect(
      first.material.getByText("筛选后的列表位置必须在关闭文档后保留。", { exact: true }),
    ).toBeVisible({
      timeout: 30_000,
    });
    await expect(chat.workspace.getByText("导航验收正文已写入。", { exact: true })).toBeVisible();

    // A fresh entry to the same Agent must expand the pane when material already exists.
    await page.reload();
    const reopened = discussionControls(page, "需求");
    const expanded = sidePane(page);
    await expect(expanded.pane).toBeVisible();
    await expect(
      expanded.material.getByRole("heading", { name: "导航验收业务需求", exact: true }),
    ).toBeVisible();
    await expect(
      expanded.material.getByText("筛选后的列表位置必须在关闭文档后保留。", { exact: true }),
    ).toBeVisible();

    const documentWorkspace = page.locator("aside#aireq-document-workspace");
    await expanded.collapse.click();
    await expect(expanded.pane).toBeHidden();
    await expect(documentWorkspace).toHaveAttribute("data-open", "false");
    await reopened.composer.fill("请保存第一版需求。 E2E material review-v1");
    await reopened.send.click();
    await expect(
      reopened.workspace.getByText("已写入 E2E 需求正文。", { exact: true }),
    ).toBeVisible({
      timeout: 30_000,
    });
    await expect(reopened.stop).toBeHidden();
    await expect(documentWorkspace).toHaveAttribute("data-open", "false");

    // The file really changed; the pane only expands when the reader asks for it.
    await reopened.workspace.getByRole("button", { name: "查看文档", exact: true }).click();
    await expect(
      expanded.material.getByRole("heading", { name: "时序违例汇总初版", exact: true }),
    ).toBeVisible();
    await expanded.collapse.click();
    await expect(expanded.pane).toBeHidden();
  } finally {
    fixture.remove();
  }
});
