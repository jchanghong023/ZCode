import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import {
  configureDiscussionWorkspace,
  confirmRedZoneSync,
  discussionControls,
  discussionWorkDirectory,
  openProject,
  redAdministrator,
  signIn,
  yellowEmployee,
} from "./aireq-discussion-browser.ts";
import { holdAIReqReply } from "./aireq-delivery-transport.ts";
import { e2ePaths, e2eWebOrigin } from "./runtime.ts";
import { blockRedZoneTransfer, readRedZoneTransferPacket } from "./yunlong-edge-fixture.ts";

const exact = (name: string) => ({ name, exact: true });
const collaborative = "协作平台开发";
const workbench = "工作台开发";
const lander = "Lander开发";
const syncRelease = "20250630";
const syncTitle = "记录构建参数（用例 1）";
const syncIr = { id: "IR20990101000011", title: `${syncRelease} · ${syncTitle}` };
const irRoot = `docs/areq/${syncIr.id}`;
const syncSrId = "SR-001";
const first = {
  title: "时序违例汇总初版",
  scope: "汇总 STA 报告中的端点和违例。",
  acceptance: "按端点列出违例及裕量。",
};
const updated = {
  title: "按工艺角汇总时序违例",
  scope: "在 STA 汇总中标识用于对比的工艺角。",
  acceptance: "每个工艺角单独展示违例及裕量。",
};
const redFiles = [
  ["技术方案", "design.md", "红区同步保留设计", "重复同步云龙目录后保留红区设计。"],
  ["测试方案", "test-plan.md", "红区同步保留测试方案", "重复同步后核对红区测试方案仍完整。"],
] as const;
const handoff = (page: Page) => page.getByRole("button", exact("项目交接"));
const send = (page: Page) => page.getByRole("menuitem", exact("同步全部项目到红区"));
const releasePicker = (page: Page) => page.getByRole("combobox", exact("版本范围"));
const requirement = (page: Page, title: string) =>
  page.getByRole("button", exact(`${title} · 查看需求详情`));
const documents = (page: Page) => page.getByRole("region", exact("需求文档"));
async function progress(page: Page) {
  const trigger = page.getByRole("button", exact("本区交接进度"));
  if ((await trigger.getAttribute("aria-expanded")) !== "true") await trigger.click();
  return page.getByRole("status", exact("本区交接进度"));
}

async function closeProgress(page: Page) {
  const trigger = page.getByRole("button", exact("本区交接进度"));
  if ((await trigger.getAttribute("aria-expanded")) === "true") await trigger.click();
}
const manualResult = (page: Page) => page.getByRole("status", exact("本次手动交接"));
const markdown = (doc: typeof first) =>
  `# ${doc.title}\n\n## 目标与范围\n\n${doc.scope}\n\n## 业务验收标准\n\n${doc.acceptance}\n`;

async function chooseRelease(page: Page, name: string) {
  await releasePicker(page).click();
  await page.getByRole("option", exact(name)).click();
  await expect(releasePicker(page)).toHaveText(name);
}

async function chooseProject(page: Page, name: string) {
  const projectPicker = page.getByRole("combobox", exact("项目"));
  await projectPicker.click();
  await page.getByRole("option", exact(name)).click();
  await expect(projectPicker).toHaveText(name);
}

async function openSyncDiscussion(page: Page, agent: "需求" | "方案") {
  await chooseRelease(page, syncRelease);
  await page.getByRole("button", exact(`讨论${agent} · ${syncIr.title}`)).press("Enter");
  await expect(page).toHaveURL((url) => url.searchParams.get("aireqIr") === syncIr.id);
  const chat = discussionControls(page, agent);
  // 行入口保留云龙原题；会话标题按规格省略与当前 Release 完全匹配的前缀。
  await expect(chat.workspace.getByRole("heading", exact(syncTitle))).toBeFocused();
  await expect(chat.composer).toBeEditable();
  return chat;
}

async function readDocument(page: Page, name: string, path: string, fileCount?: number) {
  const directory = documents(page).getByRole("combobox", exact("文档目录"));
  await directory.click();
  const list = page.getByRole("listbox");
  if (fileCount !== undefined) {
    await expect(list.getByRole("option")).toHaveCount(fileCount + 1); // Includes the source text.
  }
  await list.getByRole("option", exact(name)).click();
  await expect(documents(page).getByTestId("material")).toHaveAttribute("data-material-path", path);
  return documents(page).getByRole("article");
}

async function expectRequirementDocument(page: Page, doc: typeof first, fileCount = 1) {
  const body = await readDocument(page, "业务需求", `${irRoot}/requirements.md`, fileCount);
  await expect(body).toHaveText(
    `${doc.title} 目标与范围 ${doc.scope} 业务验收标准 ${doc.acceptance}`,
    { useInnerText: true },
  );
}

async function expectRedFiles(page: Page) {
  for (const [label, file, title, text] of redFiles) {
    const body = await readDocument(page, label, `${irRoot}/${syncSrId}/${file}`);
    await expect(body.getByRole("heading", exact(title))).toBeVisible();
    await expect(body.getByText(text, { exact: true })).toBeVisible();
  }
}

async function submitHandoff(page: Page) {
  await handoff(page).click();
  await send(page).click();
  await confirmRedZoneSync(page);
}

async function confirmRequirementVersion(page: Page, version: number) {
  const preview = documents(page).getByRole("region", { name: "定版核对", exact: true });
  await preview.getByRole("button", { name: "检查定版条件", exact: true }).click();
  await expect(preview.getByRole("status")).toHaveText(`需求 V${version} · 1 个文件`);
  await preview
    .getByRole("button", { name: `确认需求 V${version} 定版（1 个文件）`, exact: true })
    .click();
  // 定版核对区会卸载，历史版本出现后版本选择器取代单一版本标签。
  await expect(documents(page)).toContainText(`V${version} · 已定版`);
  await expect(documents(page)).toContainText("确认人 00000000");
}

type Source = { businessNo: string; pi: string | null; description: string };
type Catalogue = {
  projects: { id: string; name: string }[];
  issues: { projectId: string; record: Source; comments: unknown[] }[];
};
type Transfer = {
  sequence: number;
  projects: {
    id: string;
    requirements: {
      source: Source;
      markdown?: string;
      irDocument?: { version: number; lastConfirmedVersion: number; updatedAt: string };
    }[];
  }[];
};

async function manualPacket(page: Page): Promise<Transfer> {
  await expect(manualResult(page)).toContainText(/#\d+ · 发送已确认/);
  const sequence = Number(/#(\d+)/.exec(await manualResult(page).innerText())?.[1]);
  const packet = await readRedZoneTransferPacket<Transfer>(sequence);
  expect(packet?.sequence).toBe(sequence);
  return packet!;
}

function transferredEntry(packet: Transfer) {
  const project = packet.projects.find(({ id }) => id === "gmocklander");
  return project?.requirements.find(({ source }) => source.businessNo === syncIr.id);
}

function transferredMarkdown(packet: Transfer) {
  return transferredEntry(packet)?.markdown;
}

function catalogue(): Catalogue {
  const db = new Database(e2ePaths("yellow").cloudDragonDb, { readonly: true });
  try {
    const row = db.query<{ data: string }, []>("SELECT data FROM catalogue WHERE id = 1").get();
    if (!row) throw new Error("Yunlong catalogue was not initialized by project discovery");
    return JSON.parse(row.data) as Catalogue;
  } finally {
    db.close();
  }
}

test("手动交接权限与取消；发送后断线按本区结果核对，不重放请求", async ({ page, browser, baseURL }) => {
  await page.goto("/");
  await signIn(page, yellowEmployee);
  await openProject(page, collaborative);
  await handoff(page).click();
  await expect(send(page)).toBeDisabled();
  await expect(page.getByText("只有开发成员可以手动同步。", { exact: true })).toBeVisible();

  // 管理员与页面同源，必须用独立 context，否则登录状态被共享；失败时也要回收，避免泄漏到后续用例。
  const administratorContext = await browser.newContext({ baseURL, locale: "zh-CN" });
  try {
    const administrator = await administratorContext.newPage();
    const rpc = await holdAIReqReply(administrator, "proposals.syncToRedZone");
    await administrator.goto("/");
    await signIn(administrator, redAdministrator);
    await openProject(administrator, collaborative);
    await handoff(administrator).click();
    await send(administrator).click();
    const confirmation = administrator.getByRole("alertdialog", exact("同步全部项目到红区？"));
    const cancel = confirmation.getByRole("button", exact("取消"));
    await expect(cancel).toBeFocused();
    await cancel.click();
    await expect(confirmation).toBeHidden();
    await expect(handoff(administrator)).toBeFocused();
    expect(rpc.requests()).toBe(0);

    await submitHandoff(administrator);
    await rpc.captured;
    const packet = await readRedZoneTransferPacket<Transfer>();
    expect(packet).toBeDefined();
    const readsBefore = rpc.requests("handoff.readStatus");
    await rpc.disconnect();
    await expect(administrator.getByRole("alert").filter({ hasText: "手动交接结果未知" })).toBeVisible();
    await expect.poll(() => rpc.requests("handoff.readStatus")).toBeGreaterThan(readsBefore);
    const sentProgress = await progress(administrator);
    await expect(sentProgress).toContainText(`黄区发送 #${packet!.sequence} · 发送已确认`);
    await expect(sentProgress.locator("time")).toHaveAttribute("datetime", /^\d{4}-\d\d-\d\dT/);
    await expect(sentProgress).not.toContainText("红区接收");
    await closeProgress(administrator);
    expect(rpc.requests()).toBe(1);
  } finally {
    await administratorContext.close();
  }
});

test("从指定 Release 交接全项目及未分配 IR；切换范围保持待定、拒绝重复并保留失败，不新增评论", async ({
  page,
  context,
}) => {
  test.setTimeout(90_000);
  const reply = await holdAIReqReply(page, "proposals.syncToRedZone");
  await page.goto("/");
  await signIn(page, redAdministrator);
  const yellowDirectory = join(discussionWorkDirectory("yellow", lander), irRoot);
  await mkdir(yellowDirectory, { recursive: true });
  const sourceDocument = join(yellowDirectory, "requirements.md");
  await writeFile(sourceDocument, markdown(first));
  await configureDiscussionWorkspace(page, "yellow", lander);
  await openProject(page, lander);
  const yellowChat = await openSyncDiscussion(page, "需求");
  await expectRequirementDocument(page, first);
  // 另一页手动交接仅有草稿的 IR，验证目录可读，但没有正式方案入口。
  const draftSender = await context.newPage();
  await draftSender.goto("/");
  await signIn(draftSender, redAdministrator);
  await openProject(draftSender, lander);
  await submitHandoff(draftSender);
  const draftOnly = await manualPacket(draftSender);
  expect(transferredEntry(draftOnly)).toBeDefined();
  expect(transferredMarkdown(draftOnly)).toBeUndefined();
  await draftSender.close();

  const red = await context.newPage();
  await red.goto(e2eWebOrigin("red"));
  await signIn(red, redAdministrator);
  await openProject(red, lander);
  await chooseRelease(red, syncRelease);
  await expect(requirement(red, syncIr.title)).toBeVisible();
  await expect(red.getByRole("button", exact(`讨论方案 · ${syncIr.title}`))).toBeHidden();
  await red.getByRole("button", exact(`查看文档 · ${syncIr.title}`)).click();
  await expect(documents(red)).toContainText("尚无正式需求正文，仅可查阅已有材料。");
  const receivedProgress = await progress(red);
  await expect(receivedProgress).toContainText(`红区接收 #${draftOnly.sequence} · 已接纳`);
  await closeProgress(red);
  await expect(documents(red).getByRole("button", exact("检查定版条件"))).toBeHidden();
  await confirmRequirementVersion(page, 1);
  await yellowChat.back.click();
  await chooseProject(page, collaborative);
  await chooseRelease(page, "体验优化");
  await expect(requirement(page, "按需求域筛选需求列表")).toBeVisible();
  await expect(requirement(page, "明确需求延期的通知范围")).toHaveCount(0);
  const before = catalogue();
  await expect.poll(async () =>
    transferredEntry((await readRedZoneTransferPacket<Transfer>()) ?? draftOnly)?.irDocument?.version,
  ).toBe(1);
  const sequenceBefore = (await readRedZoneTransferPacket<Transfer>())!.sequence;
  const restore = await blockRedZoneTransfer();
  const failure = page.getByRole("alert", exact("本次手动交接"));
  let failedSequence: number;
  try {
    await submitHandoff(page);
    // The real staging-file rename has already failed when the RPC reply is held.
    // This only delays what the browser observes; it cannot pause server publication.
    await reply.captured;
    await expect(handoff(page)).toHaveAttribute("aria-busy", "true");
    await chooseRelease(page, "时序签核");
    await expect(requirement(page, "批量汇总时序违例")).toBeVisible();
    await chooseProject(page, workbench);
    await chooseRelease(page, "工作台导航");
    await expect(requirement(page, "展示最近访问的项目")).toBeVisible();
    await expect(handoff(page)).toHaveAttribute("aria-busy", "true");
    await handoff(page).click();
    await expect(send(page)).toBeDisabled();
    await page.keyboard.press("Escape");
    expect(reply.requests()).toBe(1);
    await expect(failure).toBeHidden();
    reply.release();
    await expect(failure).toContainText(/红区同步失败。 #\d+ · 发送失败/);
    await expect(failure).toContainText("无法写入交接包。");
    failedSequence = Number(/#(\d+)/.exec(await failure.innerText())?.[1]);
    await expect(handoff(page)).toHaveAttribute("aria-busy", "false");
    await chooseProject(page, collaborative);
    await chooseRelease(page, "体验优化");
    await expect(failure).toBeVisible();
  } finally {
    reply.release();
    await restore();
  }
  expect(failedSequence).toBeGreaterThan(sequenceBefore);
  expect(await readRedZoneTransferPacket<Transfer>(failedSequence)).toBeUndefined();

  await submitHandoff(page);
  const receipt = page.getByRole("status").filter({ hasText: /^已提交交接：/ });
  await expect(receipt).toBeVisible();
  await expect(failure).toBeHidden();
  expect(reply.requests()).toBe(2);
  const data = await manualPacket(page);
  expect(data.sequence).toBeGreaterThan(sequenceBefore);
  const projectIds = before.projects
    .filter(({ name }) => name.includes("开发"))
    .map(({ id }) => id)
    .sort();
  expect(data.projects.map(({ id }) => id).sort()).toEqual(projectIds);
  const actual = data.projects.flatMap(({ id, requirements }) =>
    requirements.map(
      ({ source }) => [id, source.businessNo, source.pi ?? null, source.description] as const,
    ),
  );
  const expected = before.issues
    .filter(({ projectId }) => projectIds.includes(projectId))
    .map(
      ({ projectId, record }) =>
        [projectId, record.businessNo, record.pi ?? null, record.description] as const,
    );
  expect(actual.sort()).toEqual(expected.sort());
  expect(actual).toContainEqual([
    "gmockdev01",
    "IR20990101000003",
    null,
    "<p>梳理延期时需要通知的项目角色。</p>",
  ]);
  expect(transferredMarkdown(data)).toBe(markdown(first));
  expect(transferredEntry(data)?.irDocument).toMatchObject({
    version: 1,
    lastConfirmedVersion: 1,
    updatedAt: expect.any(String),
  });
  // This case independently created one real source document; other cases may already
  // have added documents, so assert the observed lower bound, not a packet-derived count.
  await expect(receipt).toHaveText(
    new RegExp(
      `^已提交交接：${projectIds.length} 个项目，${expected.length} 条需求，[1-9]\\d* 份文档。$`,
    ),
  );
  const firstReceipt = await receipt.innerText();

  await chooseProject(red, collaborative);
  const redProgress = await progress(red);
  await expect(redProgress).toContainText(/红区接收 #\d+ · 已接纳，正文待落地/);
  await expect(redProgress.getByRole("listitem").filter({ hasText: lander })).toContainText(
    "尚未配置项目工作目录。",
  );
  await expect(redProgress).toContainText("部分项目的正式需求尚未投递完成");
  await expect(redProgress).not.toContainText("发送已确认");
  await closeProgress(red);
  await red.getByRole("button", exact("刷新项目")).click();
  await expect(red.getByRole("status").filter({ hasText: "已更新项目和需求。" })).toBeVisible();
  await expect(await progress(red)).toContainText(lander);
  await closeProgress(red);
  await requirement(red, "明确需求延期的通知范围").click();
  const imported = red.getByRole("dialog", exact("明确需求延期的通知范围"));
  await expect(imported.getByText("梳理延期时需要通知的项目角色。", { exact: true })).toBeVisible();
  await red.keyboard.press("Escape");
  await chooseProject(red, workbench);
  await expect(requirement(red, "展示最近访问的项目")).toBeVisible();
  await chooseProject(red, lander);
  await configureDiscussionWorkspace(red, "red", lander);
  await expect(await progress(red)).not.toContainText(lander);
  await closeProgress(red);
  const redDirectory = join(discussionWorkDirectory("red", lander), irRoot, syncSrId);
  await mkdir(redDirectory, { recursive: true });
  for (const [, file, title, text] of redFiles)
    await writeFile(join(redDirectory, file), `# ${title}\n\n${text}\n`);
  await openSyncDiscussion(red, "方案");
  await expectRequirementDocument(red, first, 1 + redFiles.length);
  await expectRedFiles(red);

  // V2 草稿尚未定版：交接仍携带 V1 的定版正文，红区已有正文与方案不被草稿覆盖。
  await chooseProject(page, lander);
  await writeFile(sourceDocument, markdown(updated));
  await openSyncDiscussion(page, "需求");
  await expectRequirementDocument(page, updated);
  await yellowChat.back.click();
  await chooseProject(page, collaborative);
  await chooseRelease(page, "体验优化");
  await submitHandoff(page);
  await expect(receipt).toHaveText(firstReceipt);
  expect(reply.requests()).toBe(3);
  const draftPacket = await manualPacket(page);
  expect(draftPacket.sequence).toBeGreaterThan(data.sequence);
  expect(transferredMarkdown(draftPacket)).toBe(markdown(first));
  expect(transferredEntry(draftPacket)?.irDocument).toMatchObject({
    version: 1,
    lastConfirmedVersion: 1,
  });
  await expectRequirementDocument(red, first, 1 + redFiles.length);
  await expectRedFiles(red);

  // 确认 V2 后再次交接，红区才收到新正文；已有方案仍保留。
  await chooseProject(page, lander);
  await openSyncDiscussion(page, "需求");
  await confirmRequirementVersion(page, 2);
  await yellowChat.back.click();
  await chooseProject(page, collaborative);
  await chooseRelease(page, "体验优化");
  await submitHandoff(page);
  const repeated = await manualPacket(page);
  expect(repeated.sequence).toBeGreaterThan(draftPacket.sequence);
  expect(transferredMarkdown(repeated)).toBe(markdown(updated));
  expect(transferredEntry(repeated)?.irDocument).toMatchObject({
    version: 2,
    lastConfirmedVersion: 2,
  });
  expect(reply.requests()).toBe(4);
  expect(catalogue().issues.map(({ comments }) => comments)).toEqual(
    before.issues.map(({ comments }) => comments),
  );

  await red.reload();
  await expectRequirementDocument(red, updated, 1 + redFiles.length);
  const basis = documents(red).getByRole("region", exact("当前需求依据"));
  await expect(basis).toContainText("当前需求依据 V2");
  await expect(basis).toContainText("需求已变化，须由开发核对后才可定版。");
  await expect(basis).not.toContainText("核对人");
  const notice = discussionControls(red, "方案").workspace.getByRole("status").filter({
    hasText: "需求依据已变更为 V2，须由开发核对后才可定版。",
  });
  await red.getByRole("button", exact("收起文档")).click();
  await expect(basis).toBeHidden();
  await expect(notice).toBeVisible();
  await red.getByRole("button", exact("查看文档")).click();
  await basis.getByRole("button", exact("确认已核对需求 V2")).click();
  await expect(notice).toBeHidden();
  await expect(basis).toContainText("核对人 00000000");
  const reviewedAt = basis.locator("time");
  await expect(reviewedAt).toHaveAttribute("datetime", /^\d{4}-\d\d-\d\dT/);
  const reviewedStamp = (await reviewedAt.getAttribute("datetime"))!;
  await expectRedFiles(red);

  // 用真实发送失败留下的空号投递旧备份，避免测试包推进水位超过黄区发送序号。
  await discussionControls(red, "方案").back.click();
  const restoreExchange = await blockRedZoneTransfer();
  let restoredSequence: number;
  try {
    await submitHandoff(page);
    await expect(failure).toContainText(/#\d+ · 发送失败/);
    restoredSequence = Number(/#(\d+)/.exec(await failure.innerText())?.[1]);
    expect(restoredSequence).toBeGreaterThan(repeated.sequence);
  } finally {
    await restoreExchange();
  }
  const restoredData = { ...draftPacket, sequence: restoredSequence };
  const canonical = JSON.stringify(restoredData, (_, value) =>
    value && typeof value === "object" && !Array.isArray(value)
      ? Object.fromEntries(Object.keys(value).sort().map((key) => [key, value[key]]))
      : value,
  );
  const digest = createHash("sha256").update(canonical).digest("hex");
  const restoredPath = join(e2ePaths("yellow").exchange, `aireq-transfer-${restoredSequence}-${digest}.json`);
  await writeFile(restoredPath, JSON.stringify({ data: restoredData, digest }), { flag: "wx" });
  try {
    const conflict = await progress(red);
    await expect(conflict).toContainText(`红区接收 #${restoredSequence} · 已接纳`, { timeout: 20_000 });
    await expect(conflict).toContainText("需求依据冲突");
    await expect(conflict.getByRole("listitem").filter({ hasText: syncIr.id })).toContainText(
      "红区保留 V2，收到 V1",
    );
    await closeProgress(red);
    await openSyncDiscussion(red, "方案");
    await expectRequirementDocument(red, updated, 1 + redFiles.length);
    await expect(reviewedAt).toHaveAttribute("datetime", reviewedStamp);
  } finally {
    await rm(restoredPath, { force: true });
  }

  // 同版新包应修复受损的工作文件，且不能撤销已核对的正式依据。
  await writeFile(join(discussionWorkDirectory("red", lander), irRoot, "requirements.md"), "# 红区文件受损\n");
  await submitHandoff(page);
  const duplicate = await manualPacket(page);
  expect(duplicate.sequence).toBeGreaterThan(repeated.sequence);
  expect(transferredEntry(duplicate)?.irDocument?.version).toBe(2);
  await discussionControls(red, "方案").back.click();
  const duplicateProgress = await progress(red);
  await expect(duplicateProgress).toContainText(`红区接收 #${duplicate.sequence} · 已接纳`);
  await expect(duplicateProgress).not.toContainText("需求依据冲突");
  await closeProgress(red);
  await openSyncDiscussion(red, "方案");
  await expectRequirementDocument(red, updated, 1 + redFiles.length);
  await expect(basis).toContainText("核对人 00000000");
  await expect(reviewedAt).toHaveAttribute("datetime", reviewedStamp);
  await expect(basis.getByRole("button")).toBeHidden();
  await expectRedFiles(red);
});
