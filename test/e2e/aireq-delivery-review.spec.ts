import { confirmRedZoneSync } from "./aireq-discussion-browser.ts";
import { fixtureEmployeeNumber } from "../anonymous-allowlist.ts";
import { connectViaWebSocket } from "@zcode/client/aireq";
import { pickDirectoryPerson } from "./aireq-discussion-browser.ts";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import {
  configureDiscussionWorkspace,
  discussionControls,
  discussionWorkDirectory,
  openDiscussion,
  openProject,
  openProjectRoles as openRolesNavigation,
  redAdministrator,
  signIn,
  type DiscussionAgent,
} from "./aireq-discussion-browser.ts";
import { e2eWebOrigin, type E2EZone } from "./runtime.ts";

const project = "协作平台开发";
const ir = { id: "IR20990101000007", title: "记录 STA 运行参数" };
const developer = "a00000471";
const tester = "a00000472";
const ordinary = "a00000473";
const exact = (name: string) => ({ name, exact: true });
const docs = (page: Page) => page.getByRole("region", exact("需求文档"));
const check = (page: Page) => docs(page).getByRole("region", exact("定版核对"));
const currentBasis = (page: Page) => docs(page).getByRole("region", exact("当前需求依据"));
const historicalBasis = (page: Page) => docs(page).getByRole("region", exact("定版采用的需求依据"));
const button = (page: Page, name: string) => page.getByRole("button", exact(name));
const irRoot = `docs/areq/${ir.id}`;
const requirementPath = `${irRoot}/requirements.md`;
const dependencyPath = `${irRoot}/sr-dependencies.json`;
const collectId = "SR-001";
const reportId = "SR-002";
const reportSpecPath = `${irRoot}/${reportId}/spec.md`;
const confirmedSpec = "时序报告生成 · 规格";
const latestSpec = "时序报告定版后修订";
const modifiedSpec = "时序报告同版修订";

async function settings(page: Page, section: string) {
  await button(page, "设置").click();
  await button(page, section).click();
}

async function saveSetting(page: Page, name: string, receipt: string, restore = false) {
  const save = button(page, name);
  if (restore && !(await save.isEnabled())) {
    // 只有恢复原内容时草稿可能已无差异、保存按钮合法禁用；其余路径按钮禁用即是回归，必须失败而不是静默跳过。
    await button(page, "返回工作区").click();
    return;
  }
  await expect(save).toBeEnabled();
  await save.click();
  await expect(page.getByRole("status").filter({ hasText: receipt })).toBeVisible();
  await button(page, "返回工作区").click();
}

async function openProjectRoles(page: Page) {
  await openRolesNavigation(page);
  await page.getByRole("combobox", exact("项目")).click();
  await page.getByRole("option", exact(project)).click();
}

async function role(page: Page, member: string, name: "开发" | "测试", add: boolean) {
  const table = page.getByRole("table", exact(`${name}名单`));
  const row = table.getByRole("row").filter({ hasText: fixtureEmployeeNumber(member) });
  if (add) {
    await button(page, `添加${name}成员`).click();
    await pickDirectoryPerson(page, table.getByRole("button", exact("选择成员")), member);
    await table.getByRole("button", exact("确认添加")).click();
    await expect(row).toBeVisible();
  } else {
    await row
      .getByRole("button", exact(`从${name}名单删除 ${fixtureEmployeeNumber(member)}`))
      .click();
    await page
      .getByRole("dialog", exact("删除角色成员"))
      .getByRole("button", exact("确认删除"))
      .click();
    await expect(row).toHaveCount(0);
  }
}

async function sendMaterial(page: Page, agent: DiscussionAgent, prompt: string, receipt: string) {
  // 评审者与编辑者是独立浏览器页面，每次提交都使用当前操作方。
  await page.bringToFront();
  const chat = discussionControls(page, agent);
  const turn = chat.timeline
    .locator("[data-v4-turn-unit]")
    .filter({ has: page.getByText(prompt, exactOptions) })
    .last();
  await chat.composer.fill(prompt);
  await chat.send.click();
  await expect(turn.getByText(prompt, exactOptions)).toBeVisible();
  // 活跃回合切换会卸载部分历史行，不能用整个时间线的重复回执数判断新写入。
  await expect(turn.getByText(receipt, exactOptions)).toBeVisible({ timeout: 30_000 });
  await expect(chat.stop).toBeHidden();
}

function deliver(page: Page, agent: DiscussionAgent, suffix: string) {
  return sendMaterial(page, agent, `AIReq E2E delivery ${suffix}`, "交付验收材料已写入。");
}

async function signedInPage(context: BrowserContext, zone: E2EZone, employee: string) {
  const page = await context.newPage();
  await page.goto(e2eWebOrigin(zone));
  await signIn(page, employee);
  return page;
}

const exactOptions = { exact: true };
const heading = (page: Page, name: string) => docs(page).getByRole("heading", exact(name));
const confirm = (page: Page, scope: "需求" | "方案", version: number, files: number) =>
  check(page).getByRole("button", exact(`确认${scope} V${version} 定版（${files} 个文件）`));

async function preview(page: Page, summary: string, recheck = false) {
  const footer = check(page);
  const action = footer.getByRole("button", exact(recheck ? "重新检查" : "检查定版条件"));
  await expect(action).toBeEnabled();
  await action.click();
  await expect(footer.getByRole("status")).toHaveText(summary);
  await expect(footer.getByText(`${ir.title} · ${ir.id}`, exactOptions)).toBeVisible();
  if (!recheck) await expect(footer.getByRole("button", exact("取消"))).toBeFocused();
  return footer;
}

function documentConfirmationTime(page: Page, employeeNumber: string) {
  return docs(page)
    .getByRole("status")
    .filter({
      has: page.getByText(`确认人 ${employeeNumber}`, exactOptions),
      // 定版核对区也能显示同一确认人；只有核对区的回执把版本和确认人放在同一条状态里。
      hasNot: page.getByText(/^V\d+ · 已定版$/u),
    })
    .locator("time[datetime]");
}

async function confirmAs(
  page: Page,
  scope: "需求" | "方案",
  version: number,
  files: number,
  employeeNumber: string,
) {
  const before = Date.now();
  await confirm(page, scope, version, files).click();
  const time = documentConfirmationTime(page, employeeNumber);
  await expect(time).toBeVisible();
  const signedVersion = docs(page).locator("[data-aireq-version-status]");
  await expect(signedVersion).toHaveText(`V${version} · 已定版`);
  await expect(signedVersion).toBeFocused();
  await expect(time).toHaveText(/\d{4}.*\d{1,2}:\d{2}/);
  const signedAt = Date.parse((await time.getAttribute("datetime")) ?? "");
  expect(signedAt).toBeGreaterThanOrEqual(before);
  expect(signedAt).toBeLessThanOrEqual(Date.now());
}

async function expectPeerConfirmation(peer: Page, signer: Page, employeeNumber: string) {
  const panel = check(peer);
  const signed = panel.getByRole("status").filter({
    has: peer.getByText("V1 · 已定版", exactOptions),
  });
  await expect(signed.getByText("V1 · 已定版", exactOptions)).toBeVisible();
  await expect(signed.getByText(`确认人 ${employeeNumber}`, exactOptions)).toBeVisible();
  const signedTime = documentConfirmationTime(signer, employeeNumber);
  const recordTime = signed.locator("time[datetime]");
  await expect(recordTime).toHaveAttribute(
    "datetime",
    (await signedTime.getAttribute("datetime")) ?? "",
  );
  await expect(recordTime).toHaveText(await signedTime.innerText());
  await expect(panel.getByRole("alert")).toBeHidden();
  await expect(panel.getByRole("button", exact("重新检查"))).toBeHidden();
}

async function readManifestFile(page: Page, path: string) {
  const footer = check(page);
  await footer.getByText("本次定版文件", exactOptions).click();
  const entry = footer.getByRole("button").and(footer.getByTitle(path, exactOptions));
  await entry.press("Enter");
  const reader = docs(page).getByTestId("material");
  await expect(reader).toHaveAttribute("data-material-path", path);
  await expect(reader).toBeFocused();
  await expect(entry).toBeHidden();
}

async function openInstruction(page: Page) {
  await settings(page, "AI 配置");
  await page.getByRole("combobox", exact("选择 Agent")).click();
  await page.getByRole("option", exact("方案评审 Agent")).click();
  return page.getByRole("textbox", exact("追加指令"));
}

async function reviewLatestFromHistory(page: Page, editor: Page) {
  await deliver(editor, "方案", "red edit confirmed");
  await preview(page, "方案 V2 · 12 个文件");
  await readManifestFile(page, reportSpecPath);
  await expect(heading(page, latestSpec)).toBeVisible();
  const version = docs(page).getByRole("combobox", exact("选择文档版本"));
  await version.click();
  await page.getByRole("option", exact("V1 · 已定版")).click();
  await expect(check(page)).toBeHidden();
  await expect(docs(page).getByTestId("material")).toHaveAttribute(
    "data-material-path",
    reportSpecPath,
  );
  await expect(heading(page, confirmedSpec)).toBeVisible();

  const draft = "待补充的方案讨论，不随审查发送。";
  const chat = discussionControls(page, "方案");
  await page
    .context()
    .grantPermissions(["clipboard-read", "clipboard-write"], { origin: e2eWebOrigin("red") });
  await page.bringToFront();
  // 剪贴板正文至少有 15 Ki 个字符才会转成附件；短文本会直接插进草稿。
  const clipboardText = "第一行：原始时序参数。\n".repeat(1600);
  await page.evaluate((text) => navigator.clipboard.writeText(text), clipboardText);
  await chat.composer.fill(draft);
  await chat.composer.press("ControlOrMeta+v");
  // 1,600 个换行加末尾空行，中文界面会显示千分位。
  const attachment = chat.composerGroup.getByText("粘贴文本 · 1,601 行", exactOptions);
  await expect(attachment).toBeVisible();
  const expectDraftAndHistory = async () => {
    await expect(attachment).toBeVisible();
    await expect(chat.composer).toHaveText(draft);
    // 时间线容器也包含输入区；只检查实际送达的用户消息，不把当前草稿当成已发送。
    await expect(
      chat.timeline.locator("[data-v4-user-input-bubble]").getByText(draft, exactOptions),
    ).toHaveCount(0);
    await expect(version).toHaveText("V1 · 已定版 · 历史版本");
    await expect(heading(page, confirmedSpec)).toBeVisible();
  };

  const review = button(page, "审查方案 · 最新 V2");
  await review.click();
  await expect(page.getByText("正在评审 V2…", exactOptions)).toBeVisible();
  await expect(
    chat.timeline.getByText(`审查已读取快照：${latestSpec}。`, exactOptions),
  ).toBeVisible({ timeout: 45_000 });
  await expect(review).toBeEnabled();
  // 同一方案会话的评审占用执行槽；先接纳报告，再验证同版编辑使它过时。
  await deliver(editor, "方案", "red edit draft");
  const stale = page.getByText("最近一次评审对应 V2 修改前的内容。", exactOptions);
  await expect(stale).toBeVisible();
  await expectDraftAndHistory();

  const instructions = await openInstruction(editor);
  const original = await instructions.inputValue();
  try {
    await instructions.fill(`${original}\nE2E review provider failure`);
    // 改动角色清单列出本次涉及的角色，保存后才影响随后接纳的评审。
    await expect(
      editor.getByRole("status").filter({ hasText: "保存适用于全部草稿" }),
    ).toContainText("方案评审 Agent");
    // 放弃确认也列出本次涉及的角色；取消后草稿仍在，才交给保存流程。
    const discardDialog = editor.getByRole("alertdialog", exact("放弃全部草稿？"));
    await button(editor, "放弃全部草稿").click();
    await expect(discardDialog).toContainText("方案评审 Agent");
    await discardDialog.getByRole("button", exact("继续编辑")).click();
    await saveSetting(editor, "保存", "追加指令已保存。");
    await review.click();
    await expect(page.getByText("V2 的评审失败，可重新发起。", exactOptions)).toBeVisible({
      timeout: 45_000,
    });
    await expect(
      chat.timeline.getByText(`审查已读取快照：${modifiedSpec}。`, exactOptions),
    ).toHaveCount(0);
    await expectDraftAndHistory();
  } finally {
    const restore = await openInstruction(editor);
    await restore.fill(original);
    await saveSetting(editor, "保存", "追加指令已保存。", true);
  }
  await review.click();
  await expect(
    chat.timeline.getByText(`审查已读取快照：${modifiedSpec}。`, exactOptions),
  ).toBeVisible({ timeout: 45_000 });
  await expect(stale).toBeHidden();
  await expectDraftAndHistory();
  await version.click();
  await page.getByRole("option", exact("最新版本 · V2 · 草稿")).click();
  await expect(heading(page, modifiedSpec)).toBeVisible();
  await expect(check(page).getByRole("button", exact("检查定版条件"))).toBeEnabled();
  await expect(confirm(page, "方案", 2, 12)).toBeHidden();
}

test("黄区真实角色复核缺失需求、定版后交接，红区双 SR 定版及历史审查失败可重试", async ({
  page: yellow,
  browser,
}) => {
  test.setTimeout(120_000);
  await yellow.goto("/");
  await signIn(yellow, redAdministrator);
  await configureDiscussionWorkspace(yellow, "yellow", project);
  const [others, guest, testingContext] = await Promise.all([
    browser.newContext({ locale: "zh-CN" }),
    browser.newContext({ locale: "zh-CN" }),
    browser.newContext({ locale: "zh-CN" }),
  ]);
  let devAdded = false;
  let testAdded = false;
  try {
    await openProjectRoles(yellow);
    await role(yellow, developer, "开发", true);
    devAdded = true;
    await role(yellow, tester, "测试", true);
    testAdded = true;
    await button(yellow, "项目总览").click();
    await openProject(yellow, project);
    await openDiscussion(yellow, "需求", ir);
    // 没有文件也没有确认历史时不会生成 V1；实际缺文件的预检和拒绝定版由 proposal ST 的公开 RPC 验收。
    await button(yellow, "查看文档").click();
    await expect(docs(yellow).getByRole("status").filter({ hasText: "暂无文档" })).toBeVisible();
    await expect(check(yellow)).toBeHidden();
    await sendMaterial(
      yellow,
      "需求",
      "请保存第一版需求。 E2E material review-v1",
      "已写入 E2E 需求正文。",
    );
    await expect(heading(yellow, "时序违例汇总初版")).toBeVisible();

    const [member, visitor, signer] = await Promise.all(
      [
        signedInPage(others, "yellow", developer),
        signedInPage(guest, "yellow", ordinary),
        signedInPage(testingContext, "yellow", tester),
      ].map(async (opening) => {
        const actor = await opening;
        await openProject(actor, project);
        return actor;
      }),
    );
    await button(member, `查看文档 · ${ir.title}`).click();
    const devCheck = await preview(member, "需求 V1 · 1 个文件");
    await expect(confirm(member, "需求", 1, 1)).toBeEnabled();
    await devCheck.getByRole("button", exact("取消")).click();
    await expect(devCheck.getByRole("button", exact("检查定版条件"))).toBeFocused();
    await expect(docs(member).getByRole("status").filter({ hasText: "V1 · 草稿" })).toBeVisible();

    await openDiscussion(visitor, "需求", ir);
    await expect(heading(visitor, "时序违例汇总初版")).toBeVisible();
    await expect(check(visitor)).toBeHidden();
    await button(signer, `查看文档 · ${ir.title}`).click();
    const signerCheck = await preview(signer, "需求 V1 · 1 个文件");
    await readManifestFile(signer, requirementPath);
    await expect(heading(signer, "时序违例汇总初版")).toBeVisible();
    await expect(confirm(signer, "需求", 1, 1)).toBeEnabled();

    // 另一位作者改写同一路径，版本号和文件数均不变；签字人必须重新核对实际的新正文。
    await sendMaterial(
      yellow,
      "需求",
      "请按工艺角更新已定版需求。 E2E material review-v2",
      "已写入 E2E 需求正文。",
    );
    await expect(signerCheck.getByRole("alert")).toHaveText("文档已变化，请重新检查。");
    await expect(confirm(signer, "需求", 1, 1)).toBeHidden();
    await expect(heading(signer, "按工艺角汇总时序违例")).toBeVisible();
    await preview(signer, "需求 V1 · 1 个文件", true);
    await expect(signerCheck.getByRole("alert")).toBeHidden();
    await expect(docs(signer).getByText("V1 · 草稿", exactOptions)).toBeVisible();
    await readManifestFile(signer, requirementPath);
    await expect(docs(signer).getByRole("article")).toContainText("每个工艺角单独展示违例及裕量。");
    await preview(member, "需求 V1 · 1 个文件");
    await expect(confirm(member, "需求", 1, 1)).toBeEnabled();
    await confirmAs(signer, "需求", 1, 1, fixtureEmployeeNumber(tester));
    await expectPeerConfirmation(member, signer, fixtureEmployeeNumber(tester));
    await expect(confirm(member, "需求", 1, 1)).toBeHidden();
    await devCheck.getByRole("button", exact("关闭")).click();
    await expect(devCheck).toBeHidden();
    await expect(docs(member).getByRole("article")).toContainText("每个工艺角单独展示违例及裕量。");

    // 先验证 V1 自动交接并落地，避免红区跳过中间包后把 V2 当作首份依据。
    const page = await signedInPage(yellow.context(), "red", redAdministrator);
    await openProject(page, project);
    await expect(button(page, "项目交接")).toBeHidden();
    await button(page, `${ir.title} · 查看需求详情`).click();
    const redDetails = page.getByRole("dialog", exact(ir.title));
    await expect(redDetails.getByRole("region", exact("描述"))).toBeVisible();
    await expect(redDetails.getByRole("region", exact("评论"))).toBeHidden();
    await expect(redDetails.getByRole("button", exact("将本需求正文发到云龙评论"))).toBeHidden();
    await page.keyboard.press("Escape");
    await configureDiscussionWorkspace(page, "red", project);
    await button(page, `查看文档 · ${ir.title}`).click();
    const initialBasis = currentBasis(page);
    await expect(initialBasis).toContainText("当前需求依据 V1");
    await expect(initialBasis).toContainText("正式需求正文只读");
    await expect(initialBasis.getByRole("button")).toBeHidden();
    await expect(heading(page, "按工艺角汇总时序违例")).toBeVisible();

    // 改回与上次确认相同的正文仍是 V1；使用另一份真实正文才能开启 V2。
    await deliver(yellow, "需求", "yellow valid");
    await expect(heading(yellow, "时序审查需求")).toBeVisible();
    await preview(member, "需求 V2 · 1 个文件");
    await confirmAs(member, "需求", 2, 1, fixtureEmployeeNumber(developer));
    // Confirmation snapshots the same files; it must not rewrite the disk copy.
    const onDisk = join(
      discussionWorkDirectory("yellow", project),
      "docs",
      "areq",
      ir.id,
      "requirements.md",
    );
    expect(await readFile(onDisk, "utf8")).toContain("# 时序审查需求");
    const yellowReader = docs(member).getByRole("region", exact("业务需求"));
    const confirmedBasis = await yellowReader.getByRole("article").innerText();
    await discussionControls(yellow, "需求").back.click();
    await button(yellow, "项目交接").click();
    await yellow.getByRole("menuitem", exact("同步全部项目到红区")).click();
    await confirmRedZoneSync(yellow);
    await expect(yellow.getByRole("status").filter({ hasText: /^已提交交接：/ })).toBeVisible();

    await openDiscussion(page, "方案", ir);
    await expect(heading(page, "时序审查需求")).toBeVisible();
    await expect(heading(page, "目标与范围")).toBeVisible();
    await expect(heading(page, "业务验收标准")).toBeVisible();
    await expect(docs(page).getByRole("region", exact("业务需求")).getByRole("article")).toHaveText(
      confirmedBasis,
    );
    const updatedBasis = currentBasis(page);
    await expect(updatedBasis).toContainText("当前需求依据 V2");
    await expect(updatedBasis).toContainText("需求已变化，须由开发核对后才可定版。");
    await expect(check(page)).toBeHidden();
    const acknowledgeV2 = updatedBasis.getByRole("button", exact("确认已核对需求 V2"));
    await acknowledgeV2.click();
    await expect(updatedBasis).toContainText("核对人 00000000");
    await expect(acknowledgeV2).toBeHidden();
    const redCheck = await preview(page, "方案 V1 · 1 个文件");
    const missing = redCheck.getByRole("listitem").filter({ hasText: dependencyPath });
    await expect(missing).toContainText("SR 依赖");
    await expect(missing).toContainText("请通过方案 Agent 生成至少一个 SR 及其依赖清单。");
    await expect(redCheck.getByRole("button", exact("前往方案 Agent"))).toBeEnabled();
    await expect(confirm(page, "方案", 1, 1)).toBeHidden();
    await redCheck.getByRole("button", exact("取消")).click();
    await deliver(page, "方案", "red generate");
    await preview(page, "方案 V1 · 12 个文件");
    const invalidDependency = redCheck.getByRole("listitem").filter({ hasText: dependencyPath });
    const cycle = "SR 依赖存在循环，请修正 sr-dependencies.json。";
    await expect(invalidDependency).toContainText(cycle);
    await expect(confirm(page, "方案", 1, 12)).toBeHidden();
    await invalidDependency.getByRole("button", exact("SR 依赖")).click();
    const raw = docs(page).getByRole("region", exact("SR 依赖原文件"));
    await expect(raw.getByRole("alert")).toContainText(cycle);
    await expect(raw).toContainText(collectId);
    await expect(raw).toContainText(reportId);
    await deliver(page, "方案", "red cross-IR dependency");
    await preview(page, "方案 V1 · 12 个文件", true);
    const outside = `${reportId} 引用了不存在或不属于本 IR 的前置 SR。`;
    await expect(invalidDependency).toContainText(outside);
    await expect(confirm(page, "方案", 1, 12)).toBeHidden();
    await invalidDependency.getByRole("button", exact("SR 依赖")).click();
    await expect(raw.getByRole("alert")).toContainText(outside);
    await deliver(page, "方案", "red fix dependencies");
    await preview(page, "方案 V1 · 12 个文件", true);
    await readManifestFile(page, dependencyPath);
    const graph = docs(page).getByRole("region", exact("SR 依赖图"));
    const relationship = `${reportId} 依赖 ${collectId}`;
    await expect(graph.getByText("时序数据采集 · 规格", exactOptions)).toBeVisible();
    await expect(graph.getByText(confirmedSpec, exactOptions)).toBeVisible();
    await graph.getByLabel(relationship, exactOptions).press("Enter");
    await expect(graph.getByRole("status", exact("SR 依赖关系"))).toHaveText(relationship);
    await readManifestFile(page, requirementPath);
    await expect(heading(page, "时序审查需求")).toBeVisible();
    for (const [srId, title] of [
      [collectId, "时序数据采集"],
      [reportId, "时序报告生成"],
    ]) {
      for (const [file, kind] of [
        ["proposal.md", "提案"],
        ["design.md", "设计"],
        ["tasks.md", "开发任务"],
        ["test-plan.md", "测试方案"],
        ["spec.md", "规格"],
      ]) {
        await readManifestFile(page, `${irRoot}/${srId}/${file}`);
        await expect(heading(page, `${title} · ${kind}`)).toBeVisible();
      }
    }
    const editor = await signedInPage(others, "red", redAdministrator);
    // 由真实测试角色审查方案 Agent 写入的 V1，不以管理员权限代替验收。
    await openProjectRoles(editor);
    await role(editor, tester, "测试", true);
    try {
      const reviewer = await signedInPage(testingContext, "red", tester);
      await openProjectRoles(reviewer);
      await expect(reviewer.getByText("我的项目角色：测试", exactOptions)).toBeVisible();
      await button(reviewer, "项目总览").click();
      await openProject(reviewer, project);
      const chat = await openDiscussion(reviewer, "方案", ir);
      const report = chat.timeline.getByText(`审查已读取快照：${confirmedSpec}。`, exactOptions);
      await expect(report).toHaveCount(0);
      const request = chat.workspace.getByRole("button", exact("审查方案 · 最新 V1"));
      for (const [width, height] of [
        [1280, 800],
        [1100, 700],
      ] as const) {
        await reviewer.setViewportSize({ width, height });
        await expect(request).toHaveText("审查方案 · 最新 V1");
        await expect(request).toBeInViewport({ ratio: 0.99 });
      }
      await expect(request).toBeEnabled();
      await request.press("Enter");
      await expect(reviewer.getByText("正在评审 V1…", exactOptions)).toBeVisible();
      await expect(report).toBeVisible({ timeout: 30_000 });
      await expect(
        docs(reviewer).getByRole("status").filter({ hasText: "V1 · 草稿" }),
      ).toBeVisible();
      await expect(request).toBeEnabled();
    } finally {
      await role(editor, tester, "测试", false);
    }
    await button(editor, "项目总览").click();
    await openProject(editor, project);
    await openDiscussion(editor, "方案", ir);
    await preview(editor, "方案 V1 · 12 个文件");
    await confirmAs(editor, "方案", 1, 12, "00000000");

    await test.step("定版并评审后清空原讨论，不发送普通消息即可再次评审", async () => {
      const chat = discussionControls(editor, "方案");
      const label = "清空聊天记录";
      const clear = chat.composerGroup.getByRole("button", exact(label));
      const review = chat.workspace.getByRole("button", exact("审查方案 · 最新 V1"));
      const report = `审查已读取快照：${confirmedSpec}。`;
      const result = chat.timeline.getByText(report, exactOptions);
      const projectId = new URL(editor.url()).searchParams.get("aireqProject")!;
      const identity = { employeeId: redAdministrator, clientId: crypto.randomUUID() };
      const url = new URL("/ws", e2eWebOrigin("red"));
      url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
      for (const [key, value] of Object.entries(identity)) url.searchParams.set(key, value);
      const lifetime = new AbortController();
      try {
        const { aiReqService } = await connectViaWebSocket(url.href, { signal: lifetime.signal });
        const readReviews = async () => {
          const { view } = await aiReqService.call(identity, "readWorkflow", [{ projectId }]);
          return view.requirements.find(({ id }) => id === ir.id)!.documentReviews;
        };
        async function clearAndReview() {
          await clear.click();
          await editor
            .getByRole("alertdialog", exact("清空这场讨论的聊天记录？"))
            .getByRole("button", exact(label))
            .click();
          await expect(clear).toBeDisabled();
          await expect(result).toHaveCount(0);
          await expect(docs(editor).locator("[data-aireq-version-status]")).toHaveText(
            "V1 · 已定版",
          );
          await expect(review).toBeEnabled();
          await review.click();
          await expect(result).toBeVisible({ timeout: 30_000 });
          await expect(review).toBeEnabled();
        }

        // 第一次由评审创建空讨论的父日志，第二次覆盖清空该关联后的接纳。
        await clearAndReview();
        const first = (await readReviews()).at(-1)!;
        const completed = {
          status: "completed",
          version: 1,
          report: expect.stringContaining(report),
        };
        expect(first).toMatchObject(completed);
        await clearAndReview();
        const records = await readReviews();
        expect(records.find(({ id }) => id === first.id)).toMatchObject(first);
        expect(records.at(-1)).toMatchObject(completed);
        expect(records.at(-1)?.id).not.toBe(first.id);
      } finally {
        lifetime.abort();
      }
    });

    // 同一方案已由另一个窗口定版，应显示实际回执，而不是要求重新检查。
    await expectPeerConfirmation(page, editor, "00000000");
    await expect(confirm(page, "方案", 1, 12)).toBeHidden();
    await redCheck.getByRole("button", exact("关闭")).click();
    await expect(redCheck).toBeHidden();
    await reviewLatestFromHistory(page, editor);

    await test.step("需求变化撤销旧预检；开发重新核对后，不改 SR 文件也可定版且旧版依据不漂移", async () => {
      await preview(page, "方案 V2 · 12 个文件");
      await confirmAs(page, "方案", 2, 12, "00000000");
      const designOnDisk = join(discussionWorkDirectory("red", project), reportSpecPath);
      const adoptedPlan = await readFile(designOnDisk, "utf8");
      await openDiscussion(yellow, "需求", ir);

      // V3 黄区定版立即触发交接，不点手动发送。
      await sendMaterial(
        yellow,
        "需求",
        "请保存第一版需求。 E2E material review-v1",
        "已写入 E2E 需求正文。",
      );
      await preview(member, "需求 V3 · 1 个文件");
      await confirmAs(member, "需求", 3, 1, fixtureEmployeeNumber(developer));
      const basis = currentBasis(page);
      await expect(basis).toContainText("当前需求依据 V3");
      await expect(basis).toContainText("需求已变化，须由开发核对后才可定版。");
      await expect(basis).not.toContainText("核对人");
      await expect(check(page)).toBeHidden();

      await openProjectRoles(editor);
      await role(editor, tester, "测试", true);
      const lifetime = new AbortController();
      try {
        const reviewer = await signedInPage(testingContext, "red", tester);
        await openProject(reviewer, project);
        await button(reviewer, `查看文档 · ${ir.title}`).click();
        await expect(currentBasis(reviewer)).toContainText("当前需求依据 V3");
        await expect(currentBasis(reviewer).getByRole("button")).toBeHidden();
        await expect(check(reviewer)).toBeHidden();

        const projectId = new URL(page.url()).searchParams.get("aireqProject")!;
        const url = new URL("/ws", e2eWebOrigin("red"));
        url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
        const admin = { employeeId: redAdministrator, clientId: crypto.randomUUID() };
        for (const [key, value] of Object.entries(admin)) url.searchParams.set(key, value);
        const { aiReqService } = await connectViaWebSocket(url.href, { signal: lifetime.signal });
        const { view } = await aiReqService.call(admin, "readWorkflow", [{ projectId }]);
        const basisId = view.requirements.find(({ id }) => id === ir.id)?.basis?.id;
        expect(basisId).toBeDefined();

        await basis.getByRole("button", exact("确认已核对需求 V3")).click();
        await expect(basis).toContainText("核对人 00000000");
        await preview(page, "方案 V3 · 12 个文件");
        await readManifestFile(page, reportSpecPath);
        await expect(heading(page, modifiedSpec)).toBeVisible();
        await expect(confirm(page, "方案", 3, 12)).toBeEnabled();
        const target = { projectId, irId: ir.id };
        const oldCheck = await aiReqService.call(admin, "validateDocumentVersion", [target]);
        expect(oldCheck.issues).toEqual([]);

        await sendMaterial(
          yellow,
          "需求",
          "请按工艺角更新已定版需求。 E2E material review-v2",
          "已写入 E2E 需求正文。",
        );
        await preview(member, "需求 V4 · 1 个文件");
        await confirmAs(member, "需求", 4, 1, fixtureEmployeeNumber(developer));
        await expect(basis).toContainText("当前需求依据 V4");
        await expect(basis).not.toContainText("核对人");
        await expect(check(page).getByRole("alert")).toContainText("本次检查已失效");
        await expect(confirm(page, "方案", 3, 12)).toBeHidden();
        await expect(check(page).getByRole("button", exact("重新检查"))).toBeHidden();
        await expect(docs(page).getByTestId("material")).toHaveAttribute("data-material-path", reportSpecPath);
        await expect(heading(page, modifiedSpec)).toBeVisible();

        // 新操作号提交的迟到核对必须按旧依据 ID 拒绝，不解除新版门禁。
        await expect(aiReqService.call(admin, "proposals.acknowledgeBasis", [{
          projectId, irId: ir.id, basisId: basisId!, operationId: crypto.randomUUID(),
        }])).rejects.toThrow();
        await expect(basis).not.toContainText("核对人");
        await basis.getByRole("button", exact("确认已核对需求 V4")).click();
        await expect(basis).toContainText("核对人 00000000");
        await expect(currentBasis(reviewer)).toContainText("核对人 00000000");
        await expect(confirm(page, "方案", 3, 12)).toBeHidden();
        const afterAcknowledgement = await aiReqService.call(admin, "readWorkflow", [{ projectId }]);
        await expect(aiReqService.call(admin, "command", [
          { ...target, type: "confirmDocumentVersion", snapshot: oldCheck.snapshot, operationId: crypto.randomUUID() },
          target,
          afterAcknowledgement.view.revision,
        ])).rejects.toThrow("文档已变化，请重新检查当前版本。");
        await preview(page, "方案 V3 · 12 个文件", true);
        await confirmAs(page, "方案", 3, 12, "00000000");
        expect(await readFile(designOnDisk, "utf8")).toBe(adoptedPlan);

        const versions = docs(page).getByRole("combobox", exact("选择文档版本"));
        await versions.click();
        await page.getByRole("option", exact("V2 · 已定版")).click();
        await expect(historicalBasis(page)).toContainText("定版采用的需求依据 V2");
        const directory = docs(page).getByRole("combobox", exact("文档目录"));
        await directory.click();
        await page.getByRole("option", exact("业务需求")).click();
        await expect(docs(page).getByRole("region", exact("业务需求")).getByRole("article")).toHaveText(confirmedBasis);
        await versions.click();
        await page.getByRole("option", exact("最新版本 · V3 · 已定版")).click();
        await expect(basis).toContainText("当前需求依据 V4");
        await expect(heading(page, "按工艺角汇总时序违例")).toBeVisible();
      } finally {
        lifetime.abort();
        await role(editor, tester, "测试", false);
      }
    });
  } finally {
    await Promise.all([others.close(), guest.close(), testingContext.close()]);
    if (testAdded || devAdded) {
      await openProjectRoles(yellow);
      if (testAdded) await role(yellow, tester, "测试", false);
      if (devAdded) await role(yellow, developer, "开发", false);
    }
  }
});
