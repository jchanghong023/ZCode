import { execFile } from "node:child_process";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { expect, test, type Page } from "@playwright/test";
import {
  configureDiscussionWorkspace,
  discussionControls,
  discussionWorkDirectory,
  openDiscussion,
  openProject,
  redAdministrator,
  signIn,
  startDiscussionProject,
  type DiscussionIR,
} from "./aireq-discussion-browser.ts";
import { e2ePaths, e2eRoot } from "./runtime.ts";
import { interruptOfflineYunlong } from "../offline-yunlong.ts";
import { ResponseType } from "../../packages/rpc/src/channels.shared.ts";
import { delayAIReqRequestAcrossDisconnect } from "./aireq-delivery-transport.ts";
import { holdAIReqReply } from "./aireq-navigation-transport.ts";
import {
  invalidateYunlongComments,
  rejectYunlongCommentAddsAfter,
} from "./yunlong-edge-fixture.ts";

const collaborativeProject = "协作平台开发";
const workbenchProject = "工作台开发";
const reviewIr = { id: "IR20990101000005", title: "批量汇总时序违例" };
const commentIr = { id: "IR20990101000006", title: "比较不同工艺角的时序报告" };
const noDocumentIr = { id: "IR20990101000010", title: "定位版图差异" };
const commentTitle = "工艺角报告逐条验收";
const longBody = `# ${commentTitle}\n\n## 目标与范围\n\n第一段${"甲".repeat(5500)}\n\n## 业务验收标准\n\n第二段${"乙".repeat(5500)}\n`;
const sendDocument = "将本需求正文发到云龙评论";
const execute = promisify(execFile);

function documentSendConfirmation(page: Page) {
  return page.getByRole("alertdialog", { name: "将需求正文发到云龙评论？", exact: true });
}

async function confirmDocumentSend(page: Page) {
  await documentSendConfirmation(page)
    .getByRole("button", { name: "确认发送", exact: true })
    .click();
}

async function signInAsAdministrator(page: Page) {
  await page.goto("/");
  await signIn(page, redAdministrator);
}

function documentPane(page: Page) {
  return page.getByRole("region", { name: "需求文档", exact: true });
}

function versionCheck(page: Page) {
  return documentPane(page).getByRole("region", { name: "定版核对", exact: true });
}

function confirmButton(page: Page, version: number) {
  return versionCheck(page).getByRole("button", {
    name: `确认需求 V${version} 定版（1 个文件）`,
    exact: true,
  });
}

async function openRequirementsDiscussion(page: Page, ir: DiscussionIR) {
  await signInAsAdministrator(page);
  await configureDiscussionWorkspace(page, "yellow", collaborativeProject);
  await openProject(page, collaborativeProject);
  await openDiscussion(page, "需求", ir);
}

async function saveDocument(page: Page, prompt: string, heading: string) {
  const chat = discussionControls(page, "需求");
  await chat.composer.fill(prompt);
  await chat.send.click();
  await expect(documentPane(page).getByRole("heading", { name: heading, exact: true })).toBeVisible(
    {
      timeout: 30_000,
    },
  );
  await expect(chat.stop).toBeHidden();
}

async function checkVersion(page: Page, version: number) {
  const preview = versionCheck(page);
  const action = preview.getByRole("button", { name: "检查定版条件", exact: true });
  await expect(action).toBeEnabled();
  await action.click();
  await expect(preview.getByRole("status")).toHaveText(`需求 V${version} · 1 个文件`);
  await expect(preview.getByRole("button", { name: "取消", exact: true })).toBeFocused();
  return preview;
}

async function verifyConfirmedByAdministrator(page: Page) {
  await expect(documentPane(page).getByText("确认人 00000000", { exact: true })).toBeVisible();
}

// 同一 IR 可能已由前置红区用例在黄区定版；按当前草稿版本确认，不假定必为 V1。
async function confirmCurrentRequirementVersion(page: Page) {
  const preview = versionCheck(page);
  const action = preview.getByRole("button", { name: "检查定版条件", exact: true });
  await expect(action).toBeEnabled();
  await action.click();
  const status = preview.getByRole("status");
  await expect(status).toHaveText(/^需求 V\d+ · 1 个文件$/u);
  const version = Number(/V(\d+)/u.exec(await status.innerText())![1]);
  const confirm = preview.getByRole("button", {
    name: `确认需求 V${version} 定版（1 个文件）`,
    exact: true,
  });
  await expect(confirm).toBeEnabled();
  await confirm.click();
  await verifyConfirmedByAdministrator(page);
  return version;
}

test("阅读历史版时评审使用最新材料，同版再编辑使报告和定版预览过期", async ({ page }) => {
  test.setTimeout(90_000);
  await openRequirementsDiscussion(page, reviewIr);
  await saveDocument(page, "请保存第一版需求。 E2E material review-v1", "时序违例汇总初版");
  const path = join(
    discussionWorkDirectory("yellow", collaborativeProject),
    "docs", "areq", reviewIr.id, "requirements.md",
  );
  const original = await readFile(path);
  const check = versionCheck(page);
  try {
    await writeFile(path, "# 非空需求\n\n含有\0不可交接字符\n");
    await check.getByRole("button", { name: "检查定版条件", exact: true }).click();
    const issues = check.getByTestId("document-validation-issues");
    await expect(issues).toContainText("NUL");
    await expect(issues).toContainText(`docs/areq/${reviewIr.id}/requirements.md`);
    await expect(check.getByRole("button", { name: /确认需求 V\d+ 定版/ })).toHaveCount(0);
    await issues.getByRole("button", { name: "业务需求", exact: true }).click();
    await expect(documentPane(page).getByTestId("material")).toContainText("非空需求");
  } finally {
    await writeFile(path, original);
  }
  await check.getByRole("button", { name: "重新检查", exact: true }).click();
  await expect(documentPane(page).getByTestId("material")).toContainText("时序违例汇总初版");
  await check.getByRole("button", { name: "取消", exact: true }).click();
  const firstVersion = await confirmCurrentRequirementVersion(page);
  const nextVersion = firstVersion + 1;

  await saveDocument(
    page,
    "请按工艺角更新已定版需求。 E2E material review-v2",
    "按工艺角汇总时序违例",
  );
  const docs = documentPane(page);
  const version = docs.getByRole("combobox", { name: "选择文档版本", exact: true });
  await expect(version).toHaveText(`V${nextVersion} · 草稿`);
  await version.click();
  await page
    .getByRole("option", { name: `V${firstVersion} · 已定版`, exact: true })
    .click();
  await expect(docs.getByRole("heading", { name: "时序违例汇总初版", exact: true })).toBeVisible();
  await expect(versionCheck(page)).toBeHidden();

  const chat = discussionControls(page, "需求");
  const review = chat.workspace.getByRole("button", {
    name: `评审需求 · 最新 V${nextVersion}`,
    exact: true,
  });
  for (const [width, height] of [
    [1280, 800],
    [1100, 700],
  ] as const) {
    await page.setViewportSize({ width, height });
    await expect(review).toHaveText(`评审需求 · 最新 V${nextVersion}`);
    await expect(review).toBeInViewport({ ratio: 0.99 });
  }
  const status = chat.composerGroup.getByRole("button", { name: /^当前会话状态/ });
  await expect
    .poll(async () => {
      const [reviewBox, statusBox, sendBox] = await Promise.all([
        review.boundingBox(),
        status.boundingBox(),
        chat.send.boundingBox(),
      ]);
      if (!reviewBox || !statusBox || !sendBox) return Infinity;
      return Math.max(
        ...[statusBox, sendBox].map((other) =>
          Math.min(
            reviewBox.x + reviewBox.width - other.x,
            reviewBox.y + reviewBox.height - other.y,
          ),
        ),
      );
    })
    .toBeLessThanOrEqual(0);
  await status.hover();
  const capacity = page.getByText("上下文容量", { exact: true });
  await expect(capacity).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(capacity).toBeHidden();
  const initialReport = chat.timeline.getByText("评审 V2：需说明工艺角的显示顺序。", {
    exact: true,
  });
  const unsentDraft = "待补充：请核对控制台的默认排序。";
  await chat.composer.fill(unsentDraft);
  await review.click();
  await expect(initialReport).toBeVisible({ timeout: 30_000 });
  await expect(chat.composer).toHaveText(unsentDraft);
  await expect(version).toHaveText(`V${firstVersion} · 已定版 · 历史版本`);

  await version.click();
  await page
    .getByRole("option", { name: `最新版本 · V${nextVersion} · 草稿`, exact: true })
    .click();
  const preview = await checkVersion(page, nextVersion);
  await expect(
    preview.getByText(`${reviewIr.title} · ${reviewIr.id}`, { exact: true }),
  ).toBeVisible();
  await preview.getByText("本次定版文件", { exact: true }).click();
  await preview.getByRole("button", { name: "业务需求", exact: true }).click();
  await expect(docs.getByRole("region", { name: "业务需求", exact: true })).toBeFocused();
  await expect(confirmButton(page, nextVersion)).toBeEnabled();

  await saveDocument(
    page,
    "请补充零违例工艺角的展示。 E2E material review-v2-edit",
    "列出零违例工艺角",
  );
  await expect(version).toHaveText(`V${nextVersion} · 草稿`);
  const staleReport = page.getByText(`最近一次评审对应 V${nextVersion} 修改前的内容。`, {
    exact: true,
  });
  await expect(staleReport).toBeVisible();
  await expect(preview.getByRole("alert")).toHaveText("文档已变化，请重新检查。");
  await expect(confirmButton(page, nextVersion)).toBeHidden();

  await review.click();
  await expect(
    chat.timeline.getByText("评审 V2：零违例工艺角应保持可见。", { exact: true }),
  ).toBeVisible({
    timeout: 30_000,
  });
  await expect(staleReport).toBeHidden();
  await expect(confirmButton(page, nextVersion)).toBeHidden();
  await preview.getByRole("button", { name: "重新检查", exact: true }).click();
  await confirmButton(page, nextVersion).click();
  await verifyConfirmedByAdministrator(page);
  await expect(version).toHaveText(`V${nextVersion} · 已定版`);

  await chat.back.click();
  await page.getByRole("button", { name: `${reviewIr.title} · 查看需求详情`, exact: true }).click();
  const details = page.getByRole("dialog", { name: reviewIr.title, exact: true });
  await details.getByRole("button", { name: "操作历史", exact: true }).click();
  const history = details.getByRole("region", { name: "操作历史", exact: true });
  const operations = history.locator("ol > li");
  await expect(operations).toHaveCount(nextVersion);
  await expect(operations.first().getByRole("heading")).toHaveText(
    `需求文档定版 · V${nextVersion}`,
  );
  await expect(operations.first()).toContainText("管理员 00000000");
  await expect(operations.last().getByRole("heading")).toHaveText("需求文档定版 · V1");
});

async function readDeliveredComments() {
  const cli = fileURLToPath(new URL("../../scripts/mock-clouddragon/cli.mjs", import.meta.url));
  const { stdout } = await execute(
    process.execPath,
    [
      "--no-env-file",
      cli,
      "comment",
      "list",
      commentIr.id,
      "--project",
      "gmockdev01",
      "--domain",
      "900003",
    ],
    { env: { ...process.env, ZCODE_CLOUDDRAGON_MOCK_DB: e2ePaths("yellow").cloudDragonDb } },
  );
  const { data } = JSON.parse(stdout) as { data: { items: { detail: string }[] } };
  return data.items
    .map(({ detail }) => detail)
    .filter((text) => text.startsWith(`【${commentIr.id} · V`));
}

async function readIrComments(irId: string, projectId: string, domain: string) {
  const cli = fileURLToPath(new URL("../../scripts/mock-clouddragon/cli.mjs", import.meta.url));
  const { stdout } = await execute(
    process.execPath,
    ["--no-env-file", cli, "comment", "list", irId, "--project", projectId, "--domain", domain],
    { env: { ...process.env, ZCODE_CLOUDDRAGON_MOCK_DB: e2ePaths("yellow").cloudDragonDb } },
  );
  const { data } = JSON.parse(stdout) as { data: { items: { detail: string }[] } };
  return data.items.map(({ detail }) => detail);
}

async function openComments(page: Page) {
  await page
    .getByRole("button", { name: `${commentIr.title} · 查看需求详情`, exact: true })
    .click();
  return page
    .getByRole("dialog", { name: commentIr.title, exact: true })
    .getByRole("region", { name: "评论", exact: true });
}

async function openCommentsWithSavedDocument(page: Page) {
  const workspace = discussionWorkDirectory("yellow", collaborativeProject);
  const directory = join(workspace, "docs", "areq", commentIr.id);
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, "requirements.md"), longBody);
  await signInAsAdministrator(page);
  await configureDiscussionWorkspace(page, "yellow", collaborativeProject, workspace);
  await openProject(page, collaborativeProject);
  return openComments(page);
}

async function confirmCommentDocumentV1IfNeeded(page: Page) {
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: `查看文档 · ${commentIr.title}`, exact: true }).click();
  const docs = documentPane(page);
  await expect(docs.getByRole("heading", { name: commentTitle, exact: true })).toBeVisible();
  // 同文件其他用例可能已定版 V1，单独运行时才需要确认。
  if (!(await docs.getByText("确认人 00000000", { exact: true }).isVisible())) {
    await checkVersion(page, 1);
    await confirmButton(page, 1).click();
    await verifyConfirmedByAdministrator(page);
  }
  await page.keyboard.press("Escape");
}

function batchIdOf(comment: string) {
  const title = comment.split("\n\n", 1)[0]!;
  return title.slice(title.lastIndexOf(" · ") + 3, -1);
}

function verifyDeliveredBatch(comments: string[], state?: "草稿" | "已确认") {
  expect(comments).toHaveLength(2);
  const [first, second] = comments.map((comment) => comment.split("\n\n", 1)[0]!);
  const versionState = state ?? (first!.includes(" · 已确认 · ") ? "已确认" : "草稿");
  const prefix = `【${commentIr.id} · V1 · ${versionState} · `;
  expect(first).toMatch(new RegExp(`^${prefix}第1条／共2条 · [\\da-f-]+】$`));
  const batch = batchIdOf(first!);
  expect(second).toBe(`${prefix}第2条／共2条 · ${batch}】`);
  expect(comments.map((comment) => comment.slice(comment.indexOf("\n\n") + 2)).join("")).toBe(
    longBody,
  );
  return batch;
}

test("草稿不能发送；定版后按版本与批次写入真实云龙，部分失败只补发剩余原文", async ({
  page,
}) => {
  test.setTimeout(90_000);
  const previous = await readDeliveredComments();
  const previousBatches = new Set(previous.map(batchIdOf));
  // 按实际批次标题识别本次新增评论，避免依赖其他用例留下的回读位置。
  const freshComments = async () =>
    (await readDeliveredComments()).filter((comment) => !previousBatches.has(batchIdOf(comment)));
  let comments = await openCommentsWithSavedDocument(page);
  expect(await readDeliveredComments()).toEqual(previous);
  const send = comments.getByRole("button", { name: sendDocument, exact: true });
  const confirmation = documentSendConfirmation(page);
  const cancel = confirmation.getByRole("button", { name: "取消", exact: true });

  // 普通评论在草稿期照常可用，且不会被定版全文发送覆盖。
  const ordinary = `草稿期普通评论 ${Date.now()}`;
  await comments.getByRole("textbox", { name: "评论内容", exact: true }).fill(ordinary);
  await comments.getByRole("button", { name: "发表评论", exact: true }).click();
  await expect(comments.getByText(ordinary, { exact: true })).toBeVisible();
  expect(await readDeliveredComments()).toEqual(previous);

  // 草稿没有可读定版快照：确认框说明原因且确认按钮不可用。
  await send.click();
  await expect(cancel).toBeFocused();
  await expect(
    confirmation.getByText("此 IR 尚无已定版的需求正文，不能发送。", { exact: true }),
  ).toBeVisible();
  await expect(
    confirmation.getByRole("button", { name: "确认发送", exact: true }),
  ).toBeDisabled();
  await cancel.click();
  await expect(confirmation).toBeHidden();
  await expect(send).toBeFocused();
  expect(await readDeliveredComments()).toEqual(previous);

  await send.click();
  await page.keyboard.press("Escape");
  await expect(confirmation).toBeHidden();
  expect(await readDeliveredComments()).toEqual(previous);

  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: `查看文档 · ${commentIr.title}`, exact: true }).click();
  const reader = documentPane(page).getByRole("region", { name: "业务需求", exact: true });
  const acceptance = reader.getByRole("heading", { name: "业务验收标准", exact: true });
  await acceptance.scrollIntoViewIfNeeded();
  const position = await reader.evaluate((element) => element.scrollTop);
  expect(position).toBeGreaterThan(0);
  await checkVersion(page, 1);
  await expect(acceptance).toBeInViewport();
  await expect.poll(() => reader.evaluate((element) => element.scrollTop)).toBe(position);
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
  await confirmButton(page, 1).click();
  await verifyConfirmedByAdministrator(page);
  expect(await readDeliveredComments()).toEqual(previous);

  // 从列表重开必须显示真实回读，不能沿用发送成功的本地提示。
  comments = await openComments(page);
  await expect(comments.getByText(ordinary, { exact: true })).toBeVisible();
  await comments.getByRole("button", { name: sendDocument, exact: true }).click();
  await expect(
    confirmation.getByText("将本需求已定版 V1 的正文全文发送为云龙评论。", { exact: false }),
  ).toBeVisible();
  await confirmDocumentSend(page);
  await expect(
    comments.getByText("需求文档 V1 已发送，共 2 条评论。", { exact: true }),
  ).toBeVisible();
  await expect.poll(async () => (await freshComments()).length, { timeout: 20_000 }).toBe(2);
  const firstBatch = await freshComments();
  const firstBatchId = verifyDeliveredBatch(firstBatch, "已确认");

  // 同版本再次发送创建新批次，原评论保留且只追加。
  await comments.getByRole("button", { name: sendDocument, exact: true }).click();
  await expect(
    confirmation.getByText("将本需求已定版 V1 的正文全文发送为云龙评论。", { exact: false }),
  ).toBeVisible();
  await confirmDocumentSend(page);
  await expect.poll(async () => (await freshComments()).length, { timeout: 20_000 }).toBe(4);
  const secondBatch = (await freshComments()).slice(firstBatch.length);
  const secondBatchId = verifyDeliveredBatch(secondBatch, "已确认");
  expect(secondBatchId).not.toBe(firstBatchId);

  const target = { projectId: "gmockdev01", irId: commentIr.id };
  const delivered = previous.length + firstBatch.length + secondBatch.length;
  // 只允许本批第一条写入：第二条由离线云龙明确拒绝，才能验证按批次补发。
  const restoreWrites = rejectYunlongCommentAddsAfter(target, 1);
  try {
    await comments.getByRole("button", { name: sendDocument, exact: true }).click();
    await confirmDocumentSend(page);
    await expect(comments.getByRole("alert")).toHaveText("V1 已发送 1/2 条，剩余部分等待补发。");
  } finally {
    restoreWrites();
  }
  const partial = (await readDeliveredComments()).slice(delivered);
  expect(partial).toHaveLength(1);
  const confirmedPrefix = `【${commentIr.id} · V1 · 已确认 · 第1条／共2条 · `;
  expect(partial[0]).toContain(confirmedPrefix);
  // 同版本已有多批「第1条／第2条」，按本批唯一批次号精确定位补发前后的评论。
  const partialBatchId = batchIdOf(partial[0]!);
  const partialFirstTitle = `【${commentIr.id} · V1 · 已确认 · 第1条／共2条 · ${partialBatchId}】`;
  const partialSecondTitle = `【${commentIr.id} · V1 · 已确认 · 第2条／共2条 · ${partialBatchId}】`;
  await page.keyboard.press("Escape");

  await page.getByRole("button", { name: `${reviewIr.title} · 查看需求详情`, exact: true }).click();
  const other = page.getByRole("dialog", { name: reviewIr.title, exact: true });
  await expect(other.getByRole("button", { name: sendDocument, exact: true })).toBeEnabled();
  await expect(other.getByRole("button", { name: /^补发剩余/ })).toHaveCount(0);
  await page.keyboard.press("Escape");
  const restoreReads = invalidateYunlongComments(target);
  try {
    comments = await openComments(page);
    await expect(
      comments.getByRole("alert").filter({ hasText: "云龙返回了无法读取的数据。" }),
    ).toBeVisible();
    await expect(comments.getByRole("button", { name: "补发剩余 1 条", exact: true })).toBeHidden();
    await comments
      .getByRole("textbox", { name: "评论内容", exact: true })
      .fill("未读回时不能写入。");
    await expect(comments.getByRole("button", { name: "发表评论", exact: true })).toBeDisabled();
  } finally {
    restoreReads();
  }

  await comments.getByRole("button", { name: "重新加载评论", exact: true }).click();
  const firstConfirmed = comments.getByText(partialFirstTitle, { exact: false });
  await expect(firstConfirmed).toHaveCount(1);
  await comments.getByRole("button", { name: "补发剩余 1 条", exact: true }).click();
  await expect(
    comments.getByText("需求文档 V1 已发送，共 2 条评论。", { exact: true }),
  ).toBeVisible();
  await expect(firstConfirmed).toHaveCount(1);
  await expect(comments.getByText(partialSecondTitle, { exact: false })).toHaveCount(1);
  const sent = await freshComments();
  expect(sent.slice(0, 5)).toEqual([...firstBatch, ...secondBatch, ...partial]);
  // 补发沿用原批次的第二条，不创建新批次，也不改变同版本早先的两批评论。
  expect(sent.slice(5)).toHaveLength(1);
  expect(sent[5]).toContain(partialSecondTitle);
  expect(
    partial[0]!.slice(partial[0]!.indexOf("\n\n") + 2) +
      sent[5]!.slice(sent[5]!.indexOf("\n\n") + 2),
  ).toBe(longBody);
  expect(partialBatchId).not.toBe(secondBatchId);
});

test("分条评论写入前目录读取失败，恢复后可手动补发尚未写入的整批", async ({ page, context }) => {
  const previous = await readDeliveredComments();
  await openCommentsWithSavedDocument(page);
  await confirmCommentDocumentV1IfNeeded(page);
  const comments = await openComments(page);
  await comments.getByRole("button", { name: sendDocument, exact: true }).click();
  await expect(documentSendConfirmation(page)).toContainText("已定版 V1");
  const peer = await context.newPage();
  try {
    await signInAsAdministrator(peer);
    await openProject(peer, collaborativeProject);
    // 另一页真实刷新失败，当前页已有的确认窗口仍可操作，提交在云龙写端口前被拒绝。
    const refresh = peer.getByRole("button", { name: "刷新项目", exact: true });
    const restore = interruptOfflineYunlong(e2ePaths("yellow").cloudDragonDb);
    try {
      await refresh.click();
      await expect(peer.getByRole("alert").filter({ hasText: "云龙读取失败" })).toBeVisible();
      await confirmDocumentSend(page);
      await expect(comments.getByRole("alert").filter({ hasText: "第 1 条写入未确认" })).toBeVisible();
    } finally {
      restore();
    }
    await refresh.click();
    await expect(peer.getByRole("status").filter({ hasText: "已更新项目和需求" })).toBeVisible();
  } finally {
    await peer.close();
  }
  await comments.getByRole("button", { name: "重新加载评论", exact: true }).click();
  const retry = comments.getByRole("button", { name: "补发剩余 2 条", exact: true });
  await expect(retry).toBeEnabled();
  expect(await readDeliveredComments()).toEqual(previous);
  await retry.click();
  await expect(comments.getByText("需求文档 V1 已发送，共 2 条评论。", { exact: true })).toBeVisible();
  verifyDeliveredBatch((await readDeliveredComments()).slice(previous.length), "已确认");
});

test("云龙分条回执丢失且原写入迟到：同页重连空回读不补发，命中后只发送后续分条", async ({
  page,
}) => {
  test.setTimeout(90_000);
  const transport = await delayAIReqRequestAcrossDisconnect(
    page,
    "requirementComments.addDocumentPart",
  );
  const previous = await readDeliveredComments();
  await openCommentsWithSavedDocument(page);
  await confirmCommentDocumentV1IfNeeded(page);
  const comments = await openComments(page);
  const send = comments.getByRole("button", { name: sendDocument, exact: true });
  await send.click();
  await confirmDocumentSend(page);
  const deliver = await transport.captured;
  const reload = comments.getByRole("button", { name: "重新加载评论", exact: true });
  const unconfirmed = comments
    .getByRole("alert")
    .filter({ hasText: "第 1 条写入未确认，暂不能补发" });
  await expect(unconfirmed).toBeVisible();
  await expect(reload).toBeEnabled();
  await reload.click();
  await transport.checked;
  await expect(comments.getByText("正在加载评论…", { exact: true })).toBeHidden();
  await expect(unconfirmed).toBeVisible();
  await expect(send).toBeDisabled();
  await expect(comments.getByRole("button", { name: /^补发剩余/ })).toHaveCount(0);
  expect(await readDeliveredComments()).toEqual(previous);
  expect(transport.requests()).toBe(1);

  deliver();
  expect(await transport.resumed).toBe(ResponseType.PromiseSuccess);
  await reload.click();
  await comments.getByRole("button", { name: "补发剩余 1 条", exact: true }).click();
  await expect(
    comments.getByText("需求文档 V1 已发送，共 2 条评论。", { exact: true }),
  ).toBeVisible();
  expect(transport.requests()).toBe(2);
  verifyDeliveredBatch((await readDeliveredComments()).slice(previous.length));
});

test("首条发送前定版变化：未写入旧批次，重新确认后只发送新定版", async ({ page, context }) => {
  test.setTimeout(90_000);
  const hold = await holdAIReqReply(page);
  await openCommentsWithSavedDocument(page);
  await confirmCommentDocumentV1IfNeeded(page);
  const workspace = discussionWorkDirectory("yellow", collaborativeProject);
  const updatedTitle = "工艺角报告更新定版";
  const updatedBody = `# ${updatedTitle}\n\n## 目标与范围\n\n核对工艺角差异。\n\n## 业务验收标准\n\n对比各角的时序结果。\n`;
  // V2 尚为草稿时只可确认发送 V1；打开和确认均不得触发 IR 讨论绑定。
  await writeFile(join(workspace, "docs", "areq", commentIr.id, "requirements.md"), updatedBody);
  const comments = await openComments(page);
  const send = comments.getByRole("button", { name: sendDocument, exact: true });
  const projectOnly = (args: unknown) =>
    Array.isArray(args) && args[0]?.projectId === "gmockdev01" && !args[0].irId && !args[0].discussionPhase;
  const prepared = hold("readWorkflow", projectOnly);
  await send.click();
  (await prepared).release();
  const confirmation = documentSendConfirmation(page);
  await expect(confirmation.getByText(/已定版 V1 的正文全文/)).toBeVisible();

  const before = await readDeliveredComments();
  const second = await context.newPage();
  try {
    await signInAsAdministrator(second);
    await openProject(second, collaborativeProject);
    const checkedV1 = hold("readWorkflow", projectOnly);
    await confirmDocumentSend(page);
    const stale = await checkedV1;
    // 另一页提交真实 V2，再放行先前已读取的 V1 回执，触发服务端写入前的定版门禁。
    await second.getByRole("button", { name: `查看文档 · ${commentIr.title}`, exact: true }).click();
    const docs = documentPane(second);
    await expect(docs.getByRole("heading", { name: updatedTitle, exact: true })).toBeVisible();
    await checkVersion(second, 2);
    await confirmButton(second, 2).click();
    await expect(docs.getByRole("combobox", { name: "选择文档版本", exact: true })).toHaveText(
      "V2 · 已定版",
    );
    const rejected = hold("requirementComments.addDocumentPart");
    stale.release();
    (await rejected).release();
  } finally {
    await second.close();
  }

  await expect(comments.getByRole("alert")).toHaveText("定版版本已变化，请重新核对后再发送。");
  await expect(comments.getByRole("button", { name: /^补发剩余/ })).toHaveCount(0);
  expect(await readDeliveredComments()).toEqual(before);

  await send.click();
  await expect(confirmation.getByText(/已定版 V2 的正文全文/)).toBeVisible();
  expect(await readDeliveredComments()).toEqual(before);
  await confirmDocumentSend(page);
  await expect(comments.getByText("需求文档 V2 已发送，共 1 条评论。", { exact: true })).toBeVisible();
  const sent = await readDeliveredComments();
  expect(sent.slice(0, before.length)).toEqual(before);
  const [newComment, ...extra] = sent.slice(before.length);
  expect(extra).toEqual([]);
  expect(newComment).toMatch(
    new RegExp(`^【${commentIr.id} · V2 · 已确认 · 第1条／共1条 · [\\da-f-]+】\\n\\n`),
  );
  expect(newComment?.slice(newComment.indexOf("\n\n") + 2)).toBe(updatedBody);
});

test("同项目两行预览并复制同一条共享文档命令，复制后播报结果", async ({ page, context }) => {
  const workDirectory = join(e2eRoot(), "document-link-project");
  const rows = ["展示最近访问的项目", "导出 DRC 分类摘要"];
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await signInAsAdministrator(page);
  await page.getByRole("button", { name: "设置", exact: true }).click();
  await page.getByRole("button", { name: "项目配置", exact: true }).click();
  await page
    .getByRole("article")
    .filter({ has: page.getByRole("heading", { name: workbenchProject, exact: true }) })
    .getByRole("button", { name: "编辑配置", exact: true })
    .click();
  const settings = page.getByRole("dialog", { name: "编辑项目配置", exact: true });
  await settings.getByRole("textbox", { name: "工作目录", exact: true }).fill(workDirectory);
  await settings.getByRole("button", { name: "保存配置", exact: true }).click();
  await expect(page.getByText("项目配置已保存。", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "返回工作区", exact: true }).click();
  await openProject(page, workbenchProject);

  const windows = process.platform === "win32";
  const label = windows ? "复制目录联接命令" : "复制软链接命令";
  const commandPrefix = windows ? "New-Item -ItemType Junction" : "ln -s ";
  const sharedDirectory = join(workDirectory, "docs", "areq");
  const commands: string[] = [];
  for (const title of rows) {
    const more = page.getByRole("button", { name: `更多操作 · ${title}`, exact: true });
    await more.click();
    const menu = page.getByRole("dialog", { name: "更多操作", exact: true });
    const copy = menu.getByRole("button", { name: `${label} · ${title}`, exact: true });
    await copy.hover();
    const preview = page.getByTestId("document-link-command-preview");
    await expect(preview).toBeVisible();
    const command = await preview.innerText();
    expect(command.startsWith(commandPrefix)).toBe(true);
    expect(command).toContain(sharedDirectory);
    commands.push(command);
    await copy.click();
    await expect(menu.getByRole("status")).toHaveText("已复制");
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(command);
    await more.click();
  }
  expect(commands[1]).toBe(commands[0]);
});

test("没有可读需求正文时说明原因且不提交空评论", async ({ page }) => {
  test.setTimeout(60_000);
  const before = await readIrComments(noDocumentIr.id, "gmockdev02", "900004");
  await signInAsAdministrator(page);
  await configureDiscussionWorkspace(page, "yellow", workbenchProject);
  await openProject(page, workbenchProject);
  await openDiscussion(page, "需求", noDocumentIr);
  await expect(page.getByRole("button", { name: "查看文档", exact: true })).toBeVisible();
  await discussionControls(page, "需求").back.click();

  await page
    .getByRole("button", { name: `${noDocumentIr.title} · 查看需求详情`, exact: true })
    .click();
  const comments = page
    .getByRole("dialog", { name: noDocumentIr.title, exact: true })
    .getByRole("region", { name: "评论", exact: true });
  const post = comments.getByRole("button", { name: "发表评论", exact: true });
  const composer = comments.getByRole("textbox", { name: "评论内容", exact: true });
  await expect(post).toBeDisabled();
  await composer.fill("   ");
  await expect(post).toBeDisabled();
  await composer.fill("");
  const send = comments.getByRole("button", { name: sendDocument, exact: true });
  await expect(send).toBeEnabled();
  await expect(comments.getByText("暂无评论", { exact: true })).toBeVisible();
  await send.click();
  await expect(
    documentSendConfirmation(page).getByText("此 IR 尚无已定版的需求正文，不能发送。", {
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    documentSendConfirmation(page).getByRole("button", { name: "确认发送", exact: true }),
  ).toBeDisabled();
  // 确认框提示只在弹窗内可读；关闭弹窗后同一原因以内联 alert 呈现。
  await page.keyboard.press("Escape");
  await expect(documentSendConfirmation(page)).toBeHidden();
  await expect(
    comments.getByRole("alert").filter({ hasText: "此 IR 尚无已定版的需求正文，不能发送。" }),
  ).toHaveText("此 IR 尚无已定版的需求正文，不能发送。", { timeout: 30_000 });
  await expect(comments.getByText("评论已发布。", { exact: true })).toHaveCount(0);
  await expect(comments.getByText("暂无评论", { exact: true })).toBeVisible();
  await expect(post).toBeDisabled();
  expect(await readIrComments(noDocumentIr.id, "gmockdev02", "900004")).toEqual(before);
});

test("红区单份坏 UTF-8 材料按路径报错、同 IR 好材料仍可读且不误定版", async ({ page }) => {
  test.setTimeout(90_000);
  const workDirectory = join(e2ePaths("red").workspace, "aireq-invalid-material");
  const irRoot = join(workDirectory, "docs", "areq", noDocumentIr.id);
  const srRoot = join(irRoot, "SR-001");
  const partialRoot = join(irRoot, "SR-002");
  // 红区需求正文现由黄区真实定版落地且只读；坏 UTF-8 材料放在同 IR 的可写 SR 材料中。
  const badPath = join(srRoot, "design.md");
  const goodBody = "# SR 需求正文\n\nE2E invalid-material readable file\n";
  const otherMaterials = ["proposal.md", "tasks.md", "test-plan.md"];
  const dependencyPath = join(irRoot, "sr-dependencies.json");
  await mkdir(srRoot, { recursive: true });
  await writeFile(badPath, Buffer.from([0xff, 0xfe, 0xfd, 0x80]));
  await writeFile(dependencyPath, '{"SR-001":[]}');
  await writeFile(join(srRoot, "spec.md"), goodBody);
  for (const name of otherMaterials)
    await writeFile(join(srRoot, name), `# ${name}\n\nE2E 完整方案材料。\n`);
  try {
    await startDiscussionProject(page, "red", workbenchProject, {
      workDirectory,
      requirements: [noDocumentIr],
    });
    await openDiscussion(page, "方案", noDocumentIr);
    const docs = documentPane(page);
    const reader = docs.getByTestId("material");
    const directory = docs.getByRole("combobox", { name: "文档目录", exact: true });

    await directory.click();
    await page.getByRole("option", { name: "技术方案", exact: true }).click();
    await expect(reader).toHaveAttribute(
      "data-material-path",
      `docs/areq/${noDocumentIr.id}/SR-001/design.md`,
      { timeout: 30_000 },
    );
    await expect(reader).toHaveAttribute("data-material-valid", "false");
    await expect(reader.getByRole("alert")).toContainText("无法读取材料", { timeout: 30_000 });
    await expect(reader.getByRole("alert")).toContainText("UTF-8");

    await directory.click();
    await page.getByRole("option", { name: "SR 需求", exact: true }).click();
    await expect(reader).toHaveAttribute("data-material-valid", "true");
    await expect(reader).toContainText("E2E invalid-material readable file");
    await expect(reader.getByRole("alert")).toHaveCount(0);

    await directory.click();
    await page.getByRole("option", { name: "业务需求", exact: true }).click();
    await expect(reader).toHaveAttribute("data-material-valid", "true");
    await expect(reader).toContainText(noDocumentIr.title);

    const preview = versionCheck(page);
    await preview.getByRole("button", { name: "检查定版条件", exact: true }).click();
    const issues = preview.getByTestId("document-validation-issues");
    await expect(issues).toBeVisible();
    await expect(issues).toContainText("不合法的文件 · 1");
    await expect(issues).toContainText("技术方案");
    await expect(issues).toContainText("无法读取材料");
    await expect(issues.getByText(/缺失文件/)).toHaveCount(0);
    await expect(preview.getByRole("button", { name: /确认方案 V\d+ 定版/ })).toHaveCount(0);

    // 恢复同一路径后先用材料区的真实重读刷新投影，再重查确认按钮。
    await writeFile(badPath, "# 已恢复技术方案\n\nE2E invalid-material restored file\n");
    await directory.click();
    await page.getByRole("option", { name: "技术方案", exact: true }).click();
    await expect(reader).toHaveAttribute(
      "data-material-path",
      `docs/areq/${noDocumentIr.id}/SR-001/design.md`,
    );
    const retry = docs.getByTestId("material-retry");
    await expect(retry).toBeVisible();
    await retry.click();
    await expect(reader).toHaveAttribute("data-material-valid", "true", { timeout: 30_000 });
    await expect(reader).toContainText("E2E invalid-material restored file");
    await expect(reader.getByRole("alert")).toHaveCount(0);
    await preview.getByRole("button", { name: "重新检查", exact: true }).click();
    await expect(preview.getByTestId("document-validation-issues")).toHaveCount(0);
    await expect(preview.getByRole("button", { name: /确认方案 V\d+ 定版/ })).toHaveCount(1);

    // 磁盘同版替换不会触发工作流通知；首次检查应重读，但不可直接签署未读过的正文。
    await preview.getByRole("button", { name: "取消", exact: true }).click();
    await writeFile(badPath, "# 新技术方案\n\nE2E replaced before preflight\n");
    await expect(reader).toContainText("E2E invalid-material restored file");
    await preview.getByRole("button", { name: "检查定版条件", exact: true }).click();
    await expect(reader).toContainText("E2E replaced before preflight");
    await expect(preview.getByRole("alert")).toHaveText("文档已变化，请重新检查。");
    await expect(preview.getByRole("button", { name: /确认方案 V\d+ 定版/ })).toHaveCount(0);
    await preview.getByRole("button", { name: "重新检查", exact: true }).click();
    await expect(preview.getByRole("button", { name: /确认方案 V\d+ 定版/ })).toBeEnabled();

    await mkdir(partialRoot, { recursive: true });
    await writeFile(join(partialRoot, "tasks.md"), "# 第二项开发任务\n");
    const link = new URL("/", page.url());
    link.searchParams.set("aireqProject", "gmockdev02");
    link.searchParams.set("aireqIr", noDocumentIr.id);
    link.searchParams.set("aireqSr", "SR-002");
    link.searchParams.set("aireqAgent", "solution");
    await page.goto(link.href);
    await expect(reader).toHaveAttribute(
      "data-material-path",
      `docs/areq/${noDocumentIr.id}/SR-002/tasks.md`,
    );
    await expect(reader).toContainText("第二项开发任务");
  } finally {
    await Promise.all([
      ...otherMaterials.map((name) => rm(join(srRoot, name), { force: true })),
      rm(join(partialRoot, "tasks.md"), { force: true }),
      rm(join(srRoot, "spec.md"), { force: true }),
      rm(badPath, { force: true }),
      rm(dependencyPath, { force: true }),
    ]);
  }
});
