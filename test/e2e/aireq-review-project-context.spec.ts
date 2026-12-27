import { mkdir, readFile, readdir, realpath, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { expect, test } from "@playwright/test";
import {
  discussionModels,
  openDiscussion,
  requirementsModelId,
  startDiscussionProject,
} from "./aireq-discussion-browser.ts";
import { e2ePaths, type E2EZone } from "./runtime.ts";

const project = "工作台开发";
const ir = { id: "IR20990101000009", title: "LVS 差异归类" };
const materialText = "# AIReq E2E review project material\n\n核对版图路径的验收条件。\n";
const agentsText =
  "# 项目评审规则\n\n评审核对目录中定义的验收条件。AIREQ_E2E_REVIEW_RULE_FROM_AGENTS_MD\n";
const reviewReport = "独立评审已收到项目 AGENTS.md。";
const externalReviewModel = "zcode-review-reconfigured";
type JournalHeader = { type: string; cwd?: string; parentSession?: string };

function journalHeader(journal: string): JournalHeader | undefined {
  for (const line of journal.trimEnd().split(/\r?\n/)) {
    const entry = JSON.parse(line) as JournalHeader;
    if (entry.type === "session") return entry;
  }
  return undefined;
}

async function reviewJournals(zone: E2EZone, cwd: string) {
  const root = e2ePaths(zone).aireqSessions;
  const reviews: { parent: string; model: string }[] = [];
  for (const name of await readdir(root, { recursive: true })) {
    if (!/^review-.*\.jsonl$/.test(basename(name))) continue;
    const journal = await readFile(join(root, name), "utf8");
    if (!journal.includes(reviewReport)) continue;
    const child = journalHeader(journal);
    if (!child?.parentSession || child.cwd !== cwd) continue;
    const parent = journalHeader(await readFile(child.parentSession, "utf8"));
    const response = journal
      .trimEnd()
      .split(/\r?\n/)
      .map((line) => JSON.parse(line))
      .find((entry) => entry.type === "message" && entry.message?.role === "assistant");
    if (parent?.cwd === cwd && typeof response?.message.model === "string")
      reviews.push({ parent: child.parentSession, model: response.message.model });
  }
  return reviews;
}

async function configureExternalReviewModel(zone: E2EZone) {
  const agentDir = join(e2ePaths(zone).configRoot, "agent");
  const modelsPath = join(agentDir, "models.yml");
  const settingsPath = join(agentDir, "config.yml");
  const [originalModels, originalSettings] = await Promise.all([
    readFile(modelsPath, "utf8"),
    readFile(settingsPath, "utf8"),
  ]);
  const models = JSON.parse(originalModels);
  const settings = JSON.parse(originalSettings);
  const provider = "vidaimock-e2e";
  const baseline = models.providers[provider].models.find(
    ({ id }: { id: string }) => id === "zcode-requirements",
  );
  if (!baseline) throw new Error("评审验收配置缺少基准模型");
  const selector = `${provider}/${externalReviewModel}`;
  const restore = async () => {
    await writeFile(modelsPath, originalModels);
    await writeFile(settingsPath, originalSettings);
  };
  try {
    // 用启动时从未出现的真实模型标识区分重新读取与旧目录回退。
    models.providers[provider].models.push({ ...baseline, id: externalReviewModel });
    await writeFile(modelsPath, JSON.stringify(models));
    await writeFile(
      settingsPath,
      JSON.stringify({
        ...settings,
        enabledModels: [...settings.enabledModels, selector],
        modelRoles: { ...settings.modelRoles, slow: selector },
      }),
    );
    return restore;
  } catch (error) {
    await restore();
    throw error;
  }
}

for (const [zone, agent, action, filename] of [
  ["yellow", "需求", "评审需求", "requirements.md"],
  ["red", "方案", "审查方案", "SR-001/design.md"],
] as const) {
  test(`${zone} ${action}：独立子代理使用最新 SLOW 模型及项目 AGENTS.md`, async ({ page }) => {
    test.setTimeout(90_000);
    const workDirectory = join(e2ePaths(zone).workspace, "aireq-review-project-context");
    await mkdir(workDirectory, { recursive: true });
    await startDiscussionProject(page, zone, project, {
      workDirectory,
      requirements: zone === "red" ? [ir] : undefined,
    });
    const cwd = await realpath(workDirectory);
    const agents = join(cwd, "AGENTS.md");
    const material = join(cwd, "docs", "areq", ir.id, filename);
    await mkdir(dirname(material), { recursive: true });
    await writeFile(agents, agentsText, { flag: "wx" });
    await writeFile(material, materialText, { flag: "wx" });
    let restoreProfile: (() => Promise<void>) | undefined;
    try {
      const chat = await openDiscussion(page, agent, ir);
      const models = discussionModels(page, chat.composerGroup);
      const clear = chat.composerGroup.getByRole("button", { name: "清空聊天记录", exact: true });
      if (await clear.isEnabled()) {
        await clear.click();
        await page
          .getByRole("alertdialog", { name: "清空这场讨论的聊天记录？" })
          .getByRole("button", { name: "清空聊天记录", exact: true })
          .click();
        await expect(clear).toBeDisabled();
      }
      await models.trigger.click();
      await expect(models.row("slow")).toContainText("zcode-requirements");
      await models.choose("slow", "zcode-tools");
      await models.close();
      await chat.composer.fill("AIReq E2E check review project rules");
      await chat.send.click();
      await expect(
        chat.timeline.getByText("主会话已收到项目 AGENTS.md。", { exact: true }),
      ).toBeVisible({
        timeout: 30_000,
      });
      await expect(chat.stop).toBeHidden();
      const review = chat.workspace.getByRole("button", {
        name: new RegExp(`^${action} · 最新 V\\d+$`, "u"),
      });
      await expect(review).toBeEnabled();
      const version = /V(\d+)/.exec((await review.textContent()) ?? "")?.[1] ?? "1";
      const reviewTitle = zone === "yellow" ? "需求评审" : "方案审查";
      const queue = chat.workspace.locator('[data-testid="v4-queue"]');
      // 讨论运行中发起评审：先显示排队，不把正在运行的前台回合误报成正评审。
      await chat.composer.fill("AIReq E2E 停止前的进行中回合");
      await chat.send.click();
      await expect(
        chat.timeline.getByText("正在核对需求边界。", { exact: true }),
      ).toBeVisible({ timeout: 30_000 });
      await review.click();
      await expect(queue).toContainText(`已发起${reviewTitle} · V${version}`);
      await expect(
        chat.workspace.getByText(`已排队，等待评审 V${version}…`, { exact: true }),
      ).toBeVisible();
      const queuedReview = chat.workspace.getByRole("button", { name: "排队中…", exact: true });
      await expect(queuedReview).toHaveAttribute("aria-disabled", "true");
      await expect(
        chat.workspace.getByText(`正在评审 V${version}…`, { exact: true }),
      ).toBeVisible({ timeout: 30_000 });
      await expect(queue).toHaveCount(0);
      const strip = chat.workspace.getByRole("group", { name: "代理对话", exact: true });
      const initialRunningReview = strip.getByRole("button", {
        name: /^aireq-document-review · 执行中 ·/,
      });
      await expect(initialRunningReview).toBeVisible();
      await expect(chat.stop).toBeVisible();
      if (zone === "red") restoreProfile = await configureExternalReviewModel(zone);
      await models.trigger.click();
      await expect(models.row("slow")).toContainText("zcode-tools");
      const nextSlow = zone === "yellow" ? "zcode-agent" : externalReviewModel;
      if (zone === "yellow") await models.choose("slow", nextSlow);
      else await models.restore("slow", nextSlow);
      const otherRoles = [
        ["default", "zcode-agent", requirementsModelId],
        ["smol", "zcode-tools", "zcode-child"],
        ["task", "zcode-agent", "zcode-child"],
      ] as const;
      for (const [role, model] of otherRoles) await models.choose(role, model);
      await models.close();
      // 第一次独立评审保留启动时的模型；下一次读取刚提交的 slow（包括红区最新继承值）。
      await expect(chat.stop).toBeVisible();
      // 评审期间的普通聊天按随后运行的排队项提交，评审结束后自动处理。
      const queuedChat = "AIReq E2E 再确认一次范围";
      await chat.composer.fill(queuedChat);
      await chat.send.click();
      await expect(queue).toContainText(queuedChat);
      await expect(
        chat.timeline.locator("[data-v4-user-input-bubble]").getByText(queuedChat, { exact: true }),
      ).toHaveCount(0);
      const report = chat.timeline.getByText(reviewReport, { exact: true });
      await expect(report).toHaveCount(1, { timeout: 30_000 });
      await expect(
        chat.timeline.locator("[data-v4-user-input-bubble]").getByText(queuedChat, { exact: true }),
      ).toHaveCount(1, { timeout: 30_000 });
      await expect(
        chat.timeline.getByText("请继续核对需求范围。", { exact: true }),
      ).toBeVisible({ timeout: 30_000 });
      await expect(chat.stop).toBeHidden();
      await expect
        .poll(async () => (await reviewJournals(zone, cwd)).map(({ model }) => model))
        .toEqual(["zcode-tools"]);
      const [{ parent: journal }] = await reviewJournals(zone, cwd);
      await strip
        .getByRole("button", { name: /^aireq-document-review · 已执行 · zcode-tools$/ })
        .click();
      await expect(report).toHaveCount(1);
      await expect(chat.workspace.getByRole("textbox", { name: /^发给：/ })).toHaveCount(0);
      await expect(chat.workspace.getByRole("button", { name: /^发送给/ })).toHaveCount(0);
      await expect(
        chat.workspace.getByRole("button", { name: "模型", exact: true }),
      ).toHaveCount(0);
      await strip.getByRole("button", { name: "主代理", exact: true }).click();
      await expect(review).toBeEnabled();
      await review.click();
      await expect(report).toHaveCount(2, { timeout: 30_000 });
      await expect
        .poll(async () =>
          (await reviewJournals(zone, cwd)).sort((a, b) => a.model.localeCompare(b.model)),
        )
        .toEqual([nextSlow, "zcode-tools"].sort().map((model) => ({ parent: journal, model })));
      if (zone === "yellow") {
        const moved = journal + ".temporarily-unavailable";
        await expect(review).toBeEnabled();
        await rename(journal, moved);
        try {
          await review.click();
          await expect(
            chat.timeline.getByText("OMP 评审会话不可恢复。", { exact: true }),
          ).toBeVisible();
          await expect(review).toBeEnabled();
        } finally {
          await rename(moved, journal);
        }
      }
      await models.trigger.click();
      for (const [role, , inherited] of otherRoles) await models.restore(role, inherited);
      if (zone === "yellow") await models.restore("slow", "zcode-requirements");
      await models.close();
      expect(await readFile(agents, "utf8")).toBe(agentsText);
      expect(await readFile(material, "utf8")).toBe(materialText);
    } finally {
      try {
        await restoreProfile?.();
      } finally {
        await Promise.all([rm(agents, { force: true }), rm(material, { force: true })]);
      }
    }
  });
}
