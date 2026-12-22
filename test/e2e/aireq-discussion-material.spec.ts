import { fixtureEmployeeNumber } from "../anonymous-allowlist.ts";
import {
  openProjectRoles as openRolesNavigation,
  pickDirectoryPerson,
} from "./aireq-discussion-browser.ts";
import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import {
  discussionControls,
  discussionWorkDirectory,
  openDiscussion,
  openProject,
  redAdministrator,
  showAllProjectRequirements,
  signIn,
  startDiscussionProject,
} from "./aireq-discussion-browser.ts";
import { e2ePaths, e2eWebOrigin, type E2EZone } from "./runtime.ts";

const project = "协作平台开发";
const original = { id: "IR20990101000002", title: "统一需求列表的空状态提示" };
const other = { id: "IR20990101000003", title: "明确需求延期的通知范围" };
const cancelled = "AIReq E2E stage material then wait: cancel";
const late = "AIReq E2E stage material then wait: late";
const waitingForCompletion = "文件已写入，正在等待当前回合结束。";
const writtenReply = "讨论验收材料已写入。";
const cancelledTitle = "取消验收暂存正文";
const lateTitle = "切换验收暂存正文";
const dependencyFile = "sr-dependencies.json";
const requirementsFile = "requirements.md";

type Entry = {
  type: string;
  message?: {
    role: string;
    toolName?: string;
    isError?: boolean;
    content: string | Array<{ type: string; text?: string }>;
  };
};
async function materialToolCompleted(zone: E2EZone, prompt: string, irId: string) {
  const path = `docs/areq/${irId}`;
  const file = zone === "yellow" ? requirementsFile : dependencyFile;
  const dir = e2ePaths(zone).aireqSessions;
  const names = await readdir(dir).catch((error: NodeJS.ErrnoException) => {
    // 首条消息创建原生日志目录；轮询早于创建时，本轮尚无已完成的工具结果。
    if (error.code === "ENOENT") return [];
    throw error;
  });
  for (const name of names) {
    if (!name.endsWith(".jsonl")) continue;
    let inputMatched = false;
    const source = await readFile(join(dir, name), "utf8");
    for (const line of source.slice(0, source.lastIndexOf("\n") + 1).split(/\r?\n/)) {
      if (!line) continue;
      const { type, message } = JSON.parse(line) as Entry;
      if (type !== "message" || !message) continue;
      const text =
        typeof message.content === "string"
          ? message.content
          : message.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("");
      if (message.role === "user") {
        inputMatched = text === prompt;
        continue;
      }
      if (!inputMatched || message.role !== "toolResult" || message.isError !== false) continue;
      if (
        message.toolName === "write" &&
        text.replaceAll("\\", "/").includes(`bytes to ${path}/${file}`)
      )
        return true;
    }
  }
  return false;
}

function nativePath(zone: E2EZone, project: string, irId: string, filename: string) {
  return join(discussionWorkDirectory(zone, project), "docs", "areq", irId, filename);
}

function nativeFile(zone: E2EZone, project: string, irId: string, filename: string) {
  return readFile(nativePath(zone, project, irId, filename), "utf8");
}

async function expectInitialDocuments(page: Page, zone: E2EZone, project: string, irId: string) {
  const agent = zone === "yellow" ? "需求" : "方案";
  const { workspace } = discussionControls(page, agent);
  const pane = page.getByRole("complementary", { name: "右侧工作区", exact: true });
  const review = workspace.getByTestId("aireq-review-documents");
  // 同一轮套件可能已经在黄区保存正文，并通过正式交接送达红区。
  if (existsSync(nativePath(zone, project, irId, requirementsFile))) {
    await expect(pane).toBeVisible();
    await expect(pane.getByRole("tabpanel").getByTestId("material")).toHaveAttribute(
      "data-material-path",
      `docs/areq/${irId}/${requirementsFile}`,
    );
    await expect(review).toContainText("最新 V1");
  } else {
    // 空文档状态是标题旁的提示，不再是带有「暂无」的文档按钮。
    await expect(workspace.getByText("暂无文档", { exact: true })).toBeVisible();
    await expect(pane).toBeHidden();
    await expect(review).toBeDisabled();
  }
}

async function expectSavedDependencies(page: Page, irId: string) {
  const pane = page.getByRole("complementary", { name: "右侧工作区", exact: true });
  await pane.getByRole("combobox", { name: "文档目录", exact: true }).click();
  await page.getByRole("option", { name: "SR 依赖", exact: true }).click();
  const material = pane.getByRole("tabpanel").getByTestId("material");
  await expect(material).toHaveAttribute(
    "data-material-path",
    `docs/areq/${irId}/${dependencyFile}`,
  );
  await expect(material.getByText("此材料未记录 SR。", { exact: true })).toBeVisible();
}

async function expectSavedRequirements(page: Page, irId: string, title: string) {
  const pane = page.getByRole("complementary", { name: "右侧工作区", exact: true });
  const material = pane.getByRole("tabpanel").getByTestId("material");
  await expect(material).toHaveAttribute(
    "data-material-path",
    `docs/areq/${irId}/${requirementsFile}`,
  );
  await expect(material.getByRole("heading", { name: title, exact: true })).toBeVisible();
}

async function expectNativeMaterial(zone: E2EZone, project: string, irId: string, title: string) {
  if (zone === "red") {
    expect(await nativeFile(zone, project, irId, dependencyFile)).toBe("{}");
  } else {
    expect(
      (await nativeFile(zone, project, irId, requirementsFile)).replaceAll("\r\n", "\n"),
    ).toContain(`# ${title}\n\n## 目标与范围\n`);
  }
}

async function expectMaterialTurnRunning(
  { timeline, stop }: ReturnType<typeof discussionControls>,
  prompt: string,
) {
  const turn = timeline.locator('[data-v4-running-live-tail="true"]').filter({ hasText: prompt });
  await expect(turn.getByText(waitingForCompletion, { exact: true })).toBeVisible();
  await expect(stop).toBeEnabled();
}

for (const [zone, agent, employee, behavior] of [
  ["yellow", "需求", "a00000001", "停止后已写入文件仍可读；切换 IR 后迟到结果只留在原 IR"],
  ["red", "方案", redAdministrator, "停止后仍可读原生已保存材料；切换 IR 后迟到结果只留在原 IR"],
] as const) {
  test(`${zone} ${agent}讨论：${behavior}`, async ({ page, browser }) => {
    test.setTimeout(90_000);
    await page.setViewportSize({ width: 1100, height: 700 });
    await startDiscussionProject(page, zone, project, {
      requirements: zone === "red" ? [original, other] : undefined,
    });
    const a = await openDiscussion(page, agent, original);
    const reply = writtenReply;
    const review = a.workspace.getByTestId("aireq-review-documents");
    const documents = page.getByRole("complementary", { name: "右侧工作区", exact: true });
    const readOtherMaterials = () =>
      Promise.all(
        [requirementsFile, dependencyFile].map((file) =>
          nativeFile(zone, project, other.id, file).catch((error: NodeJS.ErrnoException) => {
            if (error.code === "ENOENT") return undefined;
            throw error;
          }),
        ),
      );
    const otherMaterials = await readOtherMaterials();
    const post = async (prompt: string, title: string) => {
      await a.composer.fill(prompt);
      await a.send.click();
      await expect
        .poll(() => materialToolCompleted(zone, prompt, original.id), { timeout: 30_000 })
        .toBe(true);
      await expectNativeMaterial(zone, project, original.id, title);
      // 只在本轮真实写入且模型仍在继续生成时触发停止或切换。
      await expectMaterialTurnRunning(a, prompt);
    };

    await expectInitialDocuments(page, zone, project, original.id);
    await post(cancelled, cancelledTitle);
    await a.stop.click();
    await expect(a.stop).toBeHidden();
    await expectNativeMaterial(zone, project, original.id, cancelledTitle);
    await expect(a.timeline.getByText(reply, { exact: true })).toHaveCount(0);
    await page.reload();
    await expect(a.timeline.getByText(cancelled, { exact: true })).toBeVisible();
    await expect(documents).toBeVisible();
    await expect(review).toContainText("最新 V1");
    if (zone === "yellow") await expectSavedRequirements(page, original.id, cancelledTitle);
    else await expectSavedDependencies(page, original.id);

    const peer = await browser.newContext({
      locale: "zh-CN",
      viewport: { width: 1100, height: 700 },
    });
    try {
      const observerPage = await peer.newPage();
      await observerPage.goto(e2eWebOrigin(zone));
      await signIn(observerPage, employee);
      await openProject(observerPage, project);
      const observer = await openDiscussion(observerPage, agent, original);
      const observedDocuments = observerPage.getByRole("complementary", {
        name: "右侧工作区",
        exact: true,
      });
      await expect(observedDocuments).toBeVisible();
      if (zone === "yellow")
        await expectSavedRequirements(observerPage, original.id, cancelledTitle);
      else await expectSavedDependencies(observerPage, original.id);
      await observedDocuments.getByRole("button", { name: "收起文档", exact: true }).click();
      await expect(observedDocuments).toBeHidden();
      await post(late, lateTitle);
      await expect(observer.timeline.getByText(late, { exact: true })).toBeVisible();
      await expect(observedDocuments).toBeHidden();
      await a.back.click();
      await showAllProjectRequirements(page);
      const b = await openDiscussion(page, agent, other);
      const draft = "此草稿只属于另一个 IR。";
      await b.composer.fill(draft);
      await expect(observer.stop).toBeEnabled();
      await expect(observer.timeline.getByText(reply, { exact: true })).toBeVisible({
        timeout: 30_000,
      });
      await expect(observer.stop).toBeHidden();
      await expect(observer.workspace.getByTestId("aireq-review-documents")).toContainText(
        "最新 V1",
      );
      await expect(observedDocuments).toBeHidden();
      await expect(
        observer.workspace.getByRole("button", { name: "查看文档", exact: true }),
      ).toBeVisible();
      await expect(b.timeline.getByText(late, { exact: true })).toHaveCount(0);
      await expect(b.timeline.getByText(reply, { exact: true })).toHaveCount(0);
      await expect(b.composer).toHaveText(draft);
      expect(await readOtherMaterials()).toEqual(otherMaterials);
      await expectInitialDocuments(page, zone, project, other.id);
      for (const title of [cancelledTitle, lateTitle]) {
        await expect(documents.getByRole("heading", { name: title, exact: true })).toHaveCount(0);
      }

      await b.back.click();
      await openDiscussion(page, agent, original);
      await expect(a.timeline.getByText(late, { exact: true })).toHaveCount(1);
      await expect(a.timeline.getByText(reply, { exact: true })).toHaveCount(1);
      await expect(review).toContainText("最新 V1");
      await expect(documents).toBeVisible();
      await expect(a.workspace.getByRole("button", { name: "查看文档", exact: true })).toBeHidden();
      if (zone === "yellow") await expectSavedRequirements(page, original.id, lateTitle);
      else await expectSavedDependencies(page, original.id);
    } finally {
      await peer.close();
    }
  });
}

test("红区方案讨论：原生写入后撤销作者测试角色，原回合仍完成且已保存材料仍可读", async ({
  page,
  browser,
}) => {
  test.setTimeout(90_000);
  const project = "工作台开发";
  const target = { id: "IR20990101000004", title: "展示最近访问的项目" };
  const other = { id: "IR20990101000008", title: "导出 DRC 分类摘要" };
  const employee = "a00000275";
  const denied = "此操作需要当前项目的开发或测试角色。";
  const red = e2eWebOrigin("red");
  await startDiscussionProject(page, "red", project, {
    requirements: [target, other],
  });
  const observerContext = await browser.newContext({ locale: "zh-CN" });
  const authorContext = await browser.newContext({ locale: "zh-CN" });
  const member = page
    .getByRole("table", { name: "测试名单", exact: true })
    .getByRole("row")
    .filter({ hasText: fixtureEmployeeNumber(employee) });
  const remove = page.getByRole("button", {
    name: `从测试名单删除 ${fixtureEmployeeNumber(employee)}`,
    exact: true,
  });
  const confirm = page
    .getByRole("dialog", { name: "删除角色成员", exact: true })
    .getByRole("button", { name: "确认删除", exact: true });

  async function revoke() {
    if (!(await confirm.isVisible())) await remove.click();
    await confirm.click();
    await expect(member).toHaveCount(0);
  }

  try {
    await openRolesNavigation(page);
    await page.getByRole("combobox", { name: "项目", exact: true }).click();
    await page.getByRole("option", { name: project, exact: true }).click();
    await expect(member).toHaveCount(0);
    await page.getByRole("button", { name: "添加测试成员", exact: true }).click();
    await pickDirectoryPerson(
      page,
      page.getByRole("button", { name: "选择成员", exact: true }),
      employee,
    );
    await page.getByRole("button", { name: "确认添加", exact: true }).click();
    await expect(member).toBeVisible();

    const observer = await observerContext.newPage();
    await observer.goto(red);
    await signIn(observer, redAdministrator);
    await openProject(observer, project);
    const observing = await openDiscussion(observer, "方案", target);
    await expectInitialDocuments(observer, "red", project, target.id);

    const author = await authorContext.newPage();
    await author.goto(red);
    await signIn(author, employee);
    await openProject(author, project);
    const editing = await openDiscussion(author, "方案", target);
    // Prepare the confirmation, then revoke only after OMP has written the real file.
    await remove.click();
    await expect(confirm).toBeVisible();
    await editing.composer.fill(late);
    await editing.send.click();
    await expect
      .poll(() => materialToolCompleted("red", late, target.id), {
        timeout: 30_000,
      })
      .toBe(true);
    await expectNativeMaterial("red", project, target.id, lateTitle);
    await expectMaterialTurnRunning(editing, late);
    await expect(observing.stop).toBeEnabled();
    await revoke();

    // 另一 IR 保持独立草稿；已撤角色的作者仍在原 IR 等到实际回合结束。
    await observing.back.click();
    const elsewhere = await openDiscussion(observer, "方案", other);
    const draft = "撤销角色不得覆盖另一个 IR 的草稿。";
    await elsewhere.composer.fill(draft);
    await page.getByRole("button", { name: "项目总览", exact: true }).click();
    await openProject(page, project);
    const verifying = await openDiscussion(page, "方案", target);
    await expect(editing.timeline.getByText(writtenReply, { exact: true })).toBeVisible({
      timeout: 30_000,
    });
    await expect(editing.stop).toBeHidden();
    await expect(editing.composer).toBeEditable();
    await expect(editing.timeline.getByText(denied, { exact: true })).toHaveCount(0);
    await expect(verifying.timeline.getByText(writtenReply, { exact: true })).toBeVisible();
    await expect(verifying.stop).toBeHidden();
    await expect(verifying.timeline.getByText(late, { exact: true })).toHaveCount(1);
    await expectNativeMaterial("red", project, target.id, lateTitle);
    await expectSavedDependencies(page, target.id);
    await expect(verifying.workspace.getByTestId("aireq-review-documents")).toContainText(
      "最新 V1",
    );
    await expect(elsewhere.composer).toHaveText(draft);
    await expect(elsewhere.timeline.getByText(writtenReply, { exact: true })).toHaveCount(0);
    await expect(elsewhere.timeline.getByText(late, { exact: true })).toHaveCount(0);
    await expectInitialDocuments(observer, "red", project, other.id);
  } finally {
    await observerContext.close();
    await authorContext.close();
    if (await remove.isVisible()) await revoke();
  }
});
