import { Database } from "bun:sqlite";
import { mkdir, readFile, rename, rm, rmdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { AIREQ_ROLE_ADMINISTRATOR, aireqMaterialPath } from "@zcode/services/aireq";
import { expect, it } from "bun:test";
import { createTransferPackage, transferPackageFilename } from "../../packages/server/src/aireq/file-exchange.js";
import type { RequirementListSnapshot } from "../../packages/server/src/aireq/requirement-list-transfer.js";
import { fixtureEmployeeNumber } from "../anonymous-allowlist.js";
import { sdkFixture } from "./chat-file-fixture.js";
import { connectSTAt, unique, waitUntil, type STClient } from "./client.js";
import { config } from "./config.js";
import { withManagedStSessionHost } from "./launcher/backend.js";
import { openNative, requireAccepted } from "./native.js";
import { getMaterials, getProposal, grantProjectRole } from "./proposal-flow.js";

const projectId = "project-receiver";
const irId = "IR900100";
const delayedId = "IR900101";
const directoryOnlyId = "IR900102";
const target = { projectId, irId, releaseId: "" };
const selection = { projectId, irId };
const discussion = { ...selection, discussionPhase: "solution" } as const;
const requirementsPath = aireqMaterialPath(irId, "requirements.md");
const basisText = "# 正式需求正文\n";
const staleText = "# 赶在补投前到达的旧正文\n";
const latestText = "# 取代旧待投递项的最新正文\n";
const actor = "s00000001";
const tester = "s00000002";
const sr = "SR-001";

type TransferEntry = RequirementListSnapshot["projects"][number]["requirements"][number];

function entry(businessNo: string, version?: number, markdown = basisText): TransferEntry {
  return {
    source: { businessNo, name: businessNo, description: "交接说明", creator: actor, submitter: actor,
      createDate: "2026-01-01", domain: "1" },
    ...(version === undefined ? {} : {
      requirementsMarkdown: markdown,
      irDocument: { version, lastConfirmedVersion: version, updatedAt: "2026-01-01T00:00:00Z" },
    }),
  };
}

it("recovers complete Red handoffs across real service restarts and enforces landed basis on native writing and confirmation", async () => {
  await withManagedStSessionHost("red", sdkFixture, async ({ dataRoot, workspace, stop, restart }) => {
    const inbox = join(dataRoot, "inbox");
    const acceptedFile = join(dataRoot, "aireq-transfer-accepted.json");
    const pendingFile = join(dataRoot, "aireq-transfer-pending.json");
    const database = join(dataRoot, "aireq.sqlite");
    const requirements = join(workspace, requirementsPath);
    const delayed = join(workspace, aireqMaterialPath(delayedId, "requirements.md"));
    const residual = join(workspace, aireqMaterialPath(directoryOnlyId, "requirements.md"));
    const design = join(workspace, aireqMaterialPath(irId, "design.md", sr));
    const available = entry(irId, 1);
    const notReady = entry(delayedId, 1, staleText);
    const directoryOnly = entry(directoryOnlyId);
    const input = async (sequence: number, requirements: TransferEntry[], privateBytes?: string) => {
      const packet = createTransferPackage({ projects: [{ projectId, projectName: "隔离交接项目", requirements }] }, sequence, "manual");
      const file = join(inbox, transferPackageFilename(packet));
      const temporary = file + ".tmp";
      await writeFile(temporary, privateBytes ?? JSON.stringify(packet));
      await rename(temporary, file);
      return file;
    };
    const boot = async () => (await restart({})).origin;
    let origin = await boot();
    let admin = await connectSTAt(origin, AIREQ_ROLE_ADMINISTRATOR);
    const status = () => admin.call("handoff.readStatus", []);
    const refresh = () => admin.call("projects.refreshSnapshot", [selection]);
    const waitStatus = (sequence: number, expected: string) => waitUntil(
      `red ${expected} #${sequence}`, status, (value) => value.sequence === sequence && value.status === expected,
    );
    let developer: STClient | undefined;
    let testing: STClient | undefined;
    try {
      expect(await status()).toMatchObject({ zone: "red", status: "idle" });
      await input(1, [available, notReady, directoryOnly]);
      const unconfigured = await refresh();
      expect(getProposal(unconfigured, target).basis).toMatchObject({ landed: false, version: 1 });
      expect(await status()).toMatchObject({ sequence: 1, status: "accepted", pendingProjects: [projectId] });
      expect((await admin.read(discussion)).session).toBeUndefined();
      await mkdir(delayed, { recursive: true });
      await mkdir(dirname(residual), { recursive: true });
      await writeFile(residual, "# 不能作为依据的磁盘残留\n");
      await admin.call("projects.saveRepository", [{ projectId, repositoryUrl: "https://example.invalid/team.git",
        defaultBranch: "main", workDirectory: workspace, expectedRevision: 0, operationId: unique("repository") }]);
      const missingTarget = { projectId, irId: directoryOnlyId };
      expect((await admin.read({ ...missingTarget, discussionPhase: "solution" })).session).toBeUndefined();
      expect((await admin.call("validateDocumentVersion", [missingTarget])).issues).toContainEqual(
        expect.objectContaining({ reason: expect.stringContaining("尚未收到正式需求依据") }),
      );
      expect(await readFile(requirements, "utf8")).toBe(basisText);
      expect(await status()).toMatchObject({ sequence: 1, status: "accepted", pendingProjects: [projectId] });

      // 真 OMP 回合先验证依据可写，同时建立能在故障后重开的历史。
      const opened = await admin.read(discussion);
      const native = await openNative(admin, opened);
      try {
        const prompt = "Chat E2E controls selected model";
        requireAccepted(await native.send("sendText", { text: prompt }));
        const result = await native.waitIdle();
        expect(result.control.phase).toBe("completedSuccess");
        expect(result.rows.window).toContainEqual(expect.objectContaining({ kind: "userInput", text: prompt }));

        await writeFile(join(workspace, "e2e-aireq-scout-proof.txt"), "AIREQ_SCOUT_INITIAL_PROOF\n");
        await writeFile(join(workspace, "e2e-aireq-scout-second-proof.txt"), "AIREQ_SCOUT_INITIAL_PROOF\n");
        requireAccepted(await native.send("switchRoleModels", { roleModels: { smol: "vidaimock-e2e/zcode-child" } }));
        requireAccepted(await native.send("sendText", { text: "AIReq E2E native Scout inspection" }));
        const parent = { ...native.workspace, sessionId: native.sessionId };
        const agent = admin.services.zcodeAgentService;
        const dispatch = await native.waitIdle();
        expect(dispatch.rows.window.flatMap((row) =>
          row.kind === "assistantText" && row.state === "complete" ? [row.text.trim()] : [],
        )).toContain("AIReq Scout dispatch verified.");
        const reports = await Promise.all(
          (await agent.listConversationSubagentsV4(parent))
            .filter(({ status }) => status === "success")
            .map(async ({ id }) => {
              const range = { ...parent, agentId: id, limit: 50 };
              return { range, transcript: await agent.conversationSubagentRowsRangeV4(range) };
            }),
        );
        const firstReport = reports.find(({ transcript }) =>
          transcript?.rows.some(
            (row) => row.kind === "assistantText" && row.text.trim() === "AIReq Scout inspection verified.",
          ),
        );
        if (!firstReport) throw new Error("OMP Scout 未留下首个已完成的调研报告。");
        // 工作文件被外部写坏后，主会话不能开始新回合，子线程的已完成历史仍可读取。
        await writeFile(requirements, "# 非交接的外部改写，不是正式依据\n");
        try {
          const refusal = await native.send("sendText", { text: "不得基于外部改写继续写入" });
          expect(refusal).toMatchObject({
            status: "rejected", reasonCode: "guard.command.businessRule", message: expect.stringContaining("尚未落地"),
          });
          const key = { sessionId: native.sessionId, commandId: refusal.commandId };
          expect(await agent.queryConversationCommandsV4({ ...native.workspace, commands: [key] }))
            .toEqual({ results: [{ key, result: refusal }] });
          const warnings = await waitUntil(
            "原生输入拒绝日志定位到正式正文未落地",
            () => readFile(join(dataRoot, "logs", "warn_aireq.log"), "utf8"),
            (lines) => lines.includes('"causeReason":"requirement-basis-not-landed"'),
          );
          expect(warnings).toContain('"operation":"admit-input","stage":"prepare-native-input"');
          expect(warnings).not.toContain("不得基于外部改写继续写入");
          const preserved = await agent.conversationSubagentRowsRangeV4(firstReport.range);
          expect(preserved?.rows).toEqual(firstReport.transcript?.rows);
        } finally {
          await writeFile(requirements, basisText);
        }
      } finally {
        await native.close();
      }
      await mkdir(dirname(design), { recursive: true });
      for (const name of ["proposal.md", "spec.md", "design.md", "tasks.md", "test-plan.md"])
        await writeFile(join(workspace, aireqMaterialPath(irId, name, sr)), "# 方案材料不受交接覆盖\n");
      await writeFile(join(workspace, aireqMaterialPath(irId, "sr-dependencies.json")), JSON.stringify({ [sr]: [] }));
      const basisV1 = getProposal(await admin.read(selection), target).basis!;
      const checkV1 = await admin.call("validateDocumentVersion", [selection]);
      expect(checkV1.issues).toEqual([]);
      expect((await admin.command({ ...selection, type: "confirmDocumentVersion", snapshot: checkV1.snapshot }, selection)).receipt.status).toBe("completed");

      // 停机设置真实 SQLite 故障；暂存写成功后，业务事务被 SQLite 触发器回滚。
      await admin.close();
      await stop();
      {
        using db = new Database(database);
        db.exec(`CREATE TRIGGER reject_workflow BEFORE INSERT ON records WHEN NEW.name = 'workflow'
          BEGIN SELECT RAISE(ABORT, 'isolated transfer failure'); END`);
      }
      const next = [entry(irId, 2), entry(delayedId, 4, latestText), directoryOnly];
      const interrupted = await input(4, next);
      origin = await boot();
      admin = await connectSTAt(origin, AIREQ_ROLE_ADMINISTRATOR);
      expect(await waitStatus(4, "failed")).toMatchObject({ pendingProjects: [projectId] });
      expect(getProposal(await admin.read(selection), target).basis?.id).toBe(basisV1.id);
      expect(await readFile(pendingFile, "utf8")).toContain(latestText.trim());
      await admin.close();
      await stop();
      await rm(interrupted);
      {
        using db = new Database(database);
        db.exec("DROP TRIGGER reject_workflow");
      }
      await rm(requirements);
      await mkdir(requirements);
      await input(3, [entry(irId, 1), notReady, directoryOnly]);
      origin = await boot();
      admin = await connectSTAt(origin, AIREQ_ROLE_ADMINISTRATOR);
      expect(await waitStatus(4, "accepted")).toMatchObject({ pendingProjects: [projectId] });
      const pending = await admin.read(discussion);
      const basisV2 = getProposal(pending, target).basis!;
      expect(basisV2).toMatchObject({ version: 2, landed: false, requiresAcknowledgement: true });
      expect(pending.session?.sessionId).toBe(opened.session?.sessionId);
      const existing = await openNative(admin, pending);
      try {
        expect((await existing.snapshot()).rows.window.some(({ kind }) => kind === "userInput")).toBe(true);
        expect(await existing.send("sendText", { text: "不得基于旧文件继续写入" })).toMatchObject({
          status: "rejected", reasonCode: "guard.command.businessRule", message: expect.stringContaining("尚未落地"),
        });
      } finally {
        await existing.close();
      }
      const oldAck = { ...selection, basisId: basisV1.id, operationId: unique("old-ack") };
      await expect(admin.call("proposals.acknowledgeBasis", [oldAck])).rejects.toThrow("正式需求依据已变化");
      await expect(admin.call("proposals.acknowledgeBasis", [{ ...oldAck, basisId: basisV2.id }])).rejects.toThrow("尚未落地");
      await rmdir(requirements);
      await rmdir(delayed);
      await refresh();
      expect(await waitStatus(4, "landed")).toMatchObject({ pendingProjects: [] });
      expect(await readFile(delayed, "utf8")).toBe(latestText);
      await input(4, next); // 同包重新送达不能推进版本或倒写正文。
      expect(getProposal(await refresh(), target).basis?.id).toBe(basisV2.id);
      const staleCheck = await admin.call("validateDocumentVersion", [selection]);
      expect(staleCheck.files).toEqual(checkV1.files);
      expect(staleCheck.issues).toContainEqual(expect.objectContaining({ reason: expect.stringContaining("核对后再定版") }));
      await expect(admin.command({ ...selection, type: "confirmDocumentVersion", snapshot: checkV1.snapshot }, selection)).rejects.toThrow("文档已变化");

      developer = await connectSTAt(origin, actor);
      testing = await connectSTAt(origin, tester);
      await grantProjectRole(admin, selection, { projectId, employeeId: actor, role: "development" });
      await grantProjectRole(admin, selection, { projectId, employeeId: tester, role: "testing" });
      const acknowledgement = { ...selection, basisId: basisV2.id, operationId: unique("acknowledgement") };
      await expect(testing.call("proposals.acknowledgeBasis", [acknowledgement])).rejects.toThrow("只有开发成员");
      const acknowledged = await developer.call("proposals.acknowledgeBasis", [acknowledgement]);
      expect(acknowledged).toMatchObject({
        id: basisV2.id,
        acknowledgedBy: fixtureEmployeeNumber(actor),
        acknowledgedAt: expect.any(Number),
        requiresAcknowledgement: false,
      });
      expect(await developer.call("proposals.acknowledgeBasis", [acknowledgement])).toEqual(acknowledged);
      const checkV2 = await testing.call("validateDocumentVersion", [selection]);
      expect(checkV2).toMatchObject({ version: 2, issues: [], files: checkV1.files });
      expect((await testing.command({ ...selection, type: "confirmDocumentVersion", snapshot: checkV2.snapshot }, selection)).receipt.status).toBe("completed");
      const history = getProposal(await admin.read(selection), target);
      expect(history.documentVersion?.basis).toEqual(acknowledged);
      expect(history.documentHistory[0]?.basis).toEqual(basisV1);
      expect(history.documentHistory[0]?.materials.find(({ kind }) => kind === "ir")?.content).toBe(basisText);
      await Promise.all([developer.close(), testing.close()]);
      developer = undefined;
      testing = undefined;

      const sameNumber = await input(4, [entry(irId, 2)]);
      await expect(refresh()).rejects.toThrow("同一交接序号的内容冲突");
      await rm(sameNumber);
      const bad = await input(5, next, "不完整的交接包");
      await expect(refresh()).rejects.toThrow("交接包数据格式无效");
      expect(await waitStatus(5, "failed")).not.toHaveProperty("documentCount");
      await rm(bad);

      // 已提交而本地暂存更名失败，再次重启并清空该入站文件；被删除 IR 的方案不动。
      await rename(acceptedFile, acceptedFile + ".old");
      await mkdir(acceptedFile);
      const deletion = await input(6, [entry(delayedId, 4, latestText)]);
      await expect(refresh()).rejects.toThrow();
      expect(await waitStatus(6, "failed")).toMatchObject({ pendingProjects: [] });
      expect((await admin.read(selection)).view.requirements.map(({ id }) => id)).toEqual([delayedId]);
      await admin.close();
      await stop();
      await rmdir(acceptedFile);
      await rm(deletion);
      origin = await boot();
      admin = await connectSTAt(origin, AIREQ_ROLE_ADMINISTRATOR);
      expect(await waitStatus(6, "landed")).toMatchObject({ count: 1, pendingProjects: [] });
      const afterDeletion = await admin.read(selection);
      expect(afterDeletion.view.requirements.map(({ id }) => id)).toEqual([delayedId]);
      expect(getMaterials(afterDeletion, target)).toEqual([]);
      expect(await readFile(requirements, "utf8")).toBe(basisText);
      expect(await readFile(design, "utf8")).toBe("# 方案材料不受交接覆盖\n");
    } finally {
      await Promise.all([admin.close(), developer?.close(), testing?.close()]);
    }
  });
}, config.timeoutMs);
