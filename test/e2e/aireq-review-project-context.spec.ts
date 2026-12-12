import { mkdir, readFile, readdir, realpath, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { expect, test } from "@playwright/test";
import { decodeCustomModelValue } from "@zcode/shared";
import { openDiscussion, startDiscussionProject } from "./aireq-discussion-browser.ts";
import { selectRoleModel } from "./chat-browser.ts";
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

async function reviewJournal(zone: E2EZone, cwd: string, model: string) {
  const root = e2ePaths(zone).aireqSessions;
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
    if (parent?.cwd === cwd && response?.message.model === model) return child.parentSession;
  }
  return null;
}

async function configureExternalReviewModel(zone: E2EZone) {
  const agentDir = join(e2ePaths(zone).configRoot, "agent");
  const modelsPath = join(agentDir, "models.json");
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
    await startDiscussionProject(page, zone, project, workDirectory);
    const cwd = await realpath(workDirectory);
    const agents = join(cwd, "AGENTS.md");
    const material = join(cwd, "docs", "areq", ir.id, filename);
    await mkdir(dirname(material), { recursive: true });
    await writeFile(agents, agentsText, { flag: "wx" });
    await writeFile(material, materialText, { flag: "wx" });
    let restoreProfile: (() => Promise<void>) | undefined;
    let restoreRoles: (() => Promise<void>) | undefined;
    try {
      const chat = await openDiscussion(page, agent, ir);
      const openRoles = chat.composerGroup.getByRole("button", {
        name: "配置角色模型",
        exact: true,
      });
      const dialog = page.getByRole("dialog", { name: "配置角色模型" });
      const slow = dialog.getByRole("button", { name: "SLOW", exact: true });
      const smol = dialog.getByRole("button", { name: "SMOL", exact: true });
      const apply = dialog.getByRole("button", { name: "应用", exact: true });
      const clear = chat.composerGroup.getByRole("button", { name: "清空聊天记录", exact: true });
      if (await clear.isEnabled()) {
        await clear.click();
        await page
          .getByRole("alertdialog", { name: "清空这场讨论的聊天记录？" })
          .getByRole("button", { name: "清空聊天记录", exact: true })
          .click();
        await expect(clear).toBeDisabled();
      }
      if (zone === "yellow") {
        await openRoles.click();
        const originalSlow = decodeCustomModelValue(
          (await slow.getAttribute("data-model-current-value")) ?? "",
        );
        const originalSmol = decodeCustomModelValue(
          (await smol.getAttribute("data-model-current-value")) ?? "",
        );
        await selectRoleModel(slow, false, "zcode-tools");
        await apply.click();
        await expect(dialog).toBeHidden();
        restoreRoles = async () => {
          await openRoles.click();
          await selectRoleModel(slow, false, originalSlow?.modelName, originalSlow?.providerId);
          await selectRoleModel(smol, false, originalSmol?.modelName, originalSmol?.providerId);
          await apply.click();
          await expect(dialog).toBeHidden();
        };
      }
      await chat.composer.fill("AIReq E2E check review project rules");
      await chat.send.click();
      await expect(
        chat.timeline.getByText("主会话已收到项目 AGENTS.md。", { exact: true }),
      ).toBeVisible({
        timeout: 30_000,
      });
      await expect(chat.stop).toBeHidden();
      const review = chat.workspace.getByRole("button", {
        name: `${action} · 最新 V1`,
        exact: true,
      });
      await expect(review).toBeEnabled();
      if (zone === "red") restoreProfile = await configureExternalReviewModel(zone);
      await review.click();
      if (zone === "yellow") {
        await expect(chat.stop).toBeVisible();
        await openRoles.click();
        await expect(slow).toBeDisabled();
        await expect(slow).toContainText("zcode-tools");
        await expect(smol).toBeEnabled();
        await selectRoleModel(smol, false, "zcode-child");
        await apply.click();
        await expect(dialog).toBeHidden();
        // 回读已提交值，同时验证评审并没有为了配置角色而提前结束。
        await expect(chat.stop).toBeVisible();
        await openRoles.click();
        await expect(smol).toContainText("zcode-child");
        await page.keyboard.press("Escape");
      }
      await expect(chat.timeline.getByText(reviewReport, { exact: true })).toBeVisible({
        timeout: 30_000,
      });
      const match: { parent?: string | null } = {};
      await expect
        .poll(async () => {
          match.parent = await reviewJournal(
            zone,
            cwd,
            zone === "yellow" ? "zcode-tools" : externalReviewModel,
          );
          return match.parent;
        })
        .not.toBeNull();
      if (zone === "yellow" && match.parent) {
        const journal = match.parent;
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
      expect(await readFile(agents, "utf8")).toBe(agentsText);
      expect(await readFile(material, "utf8")).toBe(materialText);
    } finally {
      try {
        await restoreRoles?.();
        await restoreProfile?.();
      } finally {
        await Promise.all([rm(agents, { force: true }), rm(material, { force: true })]);
      }
    }
  });
}
