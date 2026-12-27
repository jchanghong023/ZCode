import { Database } from "bun:sqlite";
import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import {
  discussionControls,
  openDiscussion,
  projectRequirementsEntry,
  startDiscussionProject,
} from "./aireq-discussion-browser.ts";
import { e2eWebOrigin, e2ePaths } from "./runtime.ts";

const employee = "a00000001";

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

function addFixture(name: string, title: string, releaseName: string) {
  const suffix = randomUUID().slice(0, 8);
  const domain = { id: "990001", name };
  const project = { id: `e2e${suffix}`, name: `${name}开发 ${suffix}`, domains: [domain] };
  const record = {
    id: `900000${Math.floor(Math.random() * 1_000_000)}`,
    businessNo: `IR20990101${Math.floor(10_000_000 + Math.random() * 89_999_999)}`,
    domain: domain.id,
    name: title,
    description: "默认列表与版本卡片只展示业务标识。",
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
    record,
    remove() {
      updateCatalogue((state) => {
        state.projects = state.projects.filter(({ id }) => id !== project.id);
        state.issues = state.issues.filter(({ projectId }) => projectId !== project.id);
      });
    },
  };
}

async function chooseProject(page: Page, name: string) {
  await page.getByRole("combobox", { name: "项目", exact: true }).click();
  await page.getByRole("option", { name, exact: true }).click();
}

async function refreshToInclude(page: Page, name: string) {
  await expect
    .poll(
      async () => {
        const refresh = page.getByRole("button", { name: "刷新项目", exact: true });
        await refresh.click();
        await expect(refresh).toBeEnabled();
        await page.getByRole("combobox", { name: "项目", exact: true }).click();
        const visible = await page.getByRole("option", { name, exact: true }).isVisible();
        await page.keyboard.press("Escape");
        return visible;
      },
      { intervals: [3_000], timeout: 15_000 },
    )
    .toBe(true);
}

test("默认需求列表与近期版本卡片不展示云龙内部 ID，业务编号仍可检索", async ({ page }) => {
  test.setTimeout(90_000);
  const release = "标识展示版本";
  const title = "内部标识不应出现在主页面";
  const fixture = addFixture("标识展示", title, release);
  try {
    await page.goto("/");
    await page.getByRole("textbox", { name: "账号", exact: true }).fill(employee);
    await page.getByRole("button", { name: "进入工作台", exact: true }).click();
    await refreshToInclude(page, fixture.project.name);
    await chooseProject(page, fixture.project.name);
    const internalIds = [fixture.project.id, fixture.record.pi, fixture.record.id];
    const expectNoInternalIds = async (surface: ReturnType<Page["locator"]>) => {
      const visibleText = await surface.innerText();
      const accessibleTree = await surface.ariaSnapshot();
      for (const id of internalIds) {
        expect(visibleText, `Visible business surface leaked ${id}`).not.toContain(id);
        expect(accessibleTree, `Accessible business surface leaked ${id}`).not.toContain(id);
      }
    };

    const card = page.locator("[data-aireq-release-choice]").filter({ hasText: release });
    await expect(card).toBeVisible();
    const summary = page.locator("[data-aireq-release-summary]").first();
    await expect(summary).toBeVisible();
    await expectNoInternalIds(page.getByTestId("aireq-project-progress"));

    await projectRequirementsEntry(page).click();
    const table = page.getByRole("region", { name: "需求表格", exact: true });
    await expect(
      page.getByRole("button", { name: `${title} · 查看需求详情`, exact: true }),
    ).toBeVisible();
    await expect(table).toBeVisible();
    await expectNoInternalIds(page.getByRole("region", { name: "需求列表", exact: true }));

    const search = page.getByRole("combobox", { name: "搜索标题、编号或原文", exact: true });
    await search.fill(fixture.record.businessNo);
    await search.press("Enter");
    await expect(
      page.getByRole("button", { name: `${title} · 查看需求详情`, exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("region", { name: "需求列表", exact: true }).getByRole("status").filter({
        hasText: "匹配 1 条 · 当前范围共 1 条",
      }),
    ).toBeVisible();
  } finally {
    fixture.remove();
  }
});

test("SR 对象链接定位对应文档，筛选、展开和详情仍指向原 IR", async ({ page }) => {
  test.setTimeout(90_000);
  const projectName = "协作平台开发";
  const projectId = "gmockdev01";
  const ir = { id: "IR20990101000007", title: "记录 STA 运行参数" };
  const srId = "SR-001";
  const designPath = `docs/areq/${ir.id}/${srId}/design.md`;
  const exact = (name: string) => ({ name, exact: true });
  const sidePane = page.getByRole("complementary", { name: "右侧工作区", exact: true });

  // 方案 Agent 真实写入 SR 材料，不注入业务数据或伪造页面状态。
  await startDiscussionProject(page, "red", projectName, { requirements: [ir] });
  await openDiscussion(page, "方案", ir);
  const chat = discussionControls(page, "方案");
  const prompt = "AIReq E2E delivery red generate";
  const turn = chat.timeline
    .locator("[data-v4-turn-unit]")
    .filter({ has: page.getByText(prompt, exact(prompt)) });
  await chat.composer.fill(prompt);
  await chat.send.click();
  await expect(turn.getByText(prompt, exact(prompt))).toBeVisible();
  await expect(turn.getByText("交付验收材料已写入。", exact("交付验收材料已写入。"))).toBeVisible({
    timeout: 30_000,
  });
  await expect(chat.stop).toBeHidden();

  // 显式对象链接（项目 / IR / SR）应定位到该 IR 的 SR 文档。
  const link = new URL(e2eWebOrigin("red"));
  link.searchParams.set("aireqProject", projectId);
  link.searchParams.set("aireqIr", ir.id);
  link.searchParams.set("aireqSr", srId);
  link.searchParams.set("aireqAgent", "solution");
  await page.goto(link.href);
  const material = sidePane.getByTestId("material");
  await expect(material).toHaveAttribute("data-material-path", designPath);
  await expect(
    material.getByRole("heading", { name: "时序数据采集 · 设计", exact: true }),
  ).toBeVisible();
  await expect(sidePane.getByRole("combobox", exact("文档目录"))).toHaveText(
    "时序数据采集 · 规格 · 技术方案",
  );

  // 旧链接省略 Agent 时仍进入红区方案讨论，并保留 SR 定位。
  link.searchParams.delete("aireqAgent");
  await page.goto(link.href);
  await expect(chat.composer).toBeEditable();
  await expect(page).toHaveURL((url) => url.searchParams.get("aireqAgent") === "solution");
  await expect(material).toHaveAttribute("data-material-path", designPath);

  // 展开完整视图仍定位同一对象文档。
  await page.getByRole("button", exact("完整视图")).click();
  await expect(material).toHaveAttribute("data-material-path", designPath);
  await page.getByTestId("aireq-exit-full-view").click();

  await page.getByRole("button", exact("返回需求共创")).click();
  const detailEntry = page.getByRole("button", exact(`${ir.title} · 查看需求详情`));
  await expect(detailEntry).toBeVisible();

  // 筛选仍指向原 IR：按业务编号检索只留下这条需求。
  const search = page.getByRole("combobox", exact("搜索标题、编号或原文"));
  await search.fill(ir.id);
  await search.press("Enter");
  await expect(detailEntry).toBeVisible();
  await expect(
    page
      .getByRole("region", exact("需求列表"))
      .getByRole("status")
      .filter({ hasText: "匹配 1 条" }),
  ).toBeVisible();

  // 详情仍指向原 IR。
  await detailEntry.click();
  const detail = page.getByRole("dialog", exact(ir.title));
  await expect(detail).toBeVisible();
  await expect(detail).toContainText(ir.id);
  await page.keyboard.press("Escape");

  // 从列表打开同一 IR 复用 SR 分享链接的文档标签，并保留 SR 阅读定位。
  await page.getByRole("button", exact(`查看文档 · ${ir.title}`)).click();
  await expect(sidePane.getByRole("tab")).toHaveCount(1);
  await expect(material).toHaveAttribute("data-material-path", designPath);
  await expect(material.last()).toHaveAttribute(
    "data-material-path",
    new RegExp(`^docs/areq/${ir.id}/`),
  );
});
