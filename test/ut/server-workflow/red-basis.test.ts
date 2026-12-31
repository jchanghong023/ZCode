import { mkdir, readFile, rename, rmdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { aireqMaterialPath } from "@zcode/services/aireq";
import { expect, it } from "bun:test";
import type { AIReqNativeReviewWork } from "../../../packages/server/src/aireq/document-review.js";
import { createTransferPackage, transferPackageFilename } from "../../../packages/server/src/aireq/file-exchange.js";
import { withAIReqIdentity } from "../../../packages/server/src/aireq/identity.js";
import { AIReqService } from "../../../packages/server/src/aireq/service.js";
import { sessionRef } from "../../../packages/server/src/aireq/session-refs.js";
import {
  ADMIN, createHarness, DEV, DEV_NUMBER, IR, PROJECT, PROJECT_NAME,
  REQUIREMENTS_PATH, storedRequirement, TESTER, TESTER_NUMBER,
} from "./harness.js";

it("blocks native and confirmation writes against residual or pending text, then binds same-text updates to their own acknowledgements and snapshots", async () => {
  const markdown = "# 正式正文相同\n";
  const sr = "SR-001";
  const harness = await createHarness({
    zone: "red",
    files: {
      [REQUIREMENTS_PATH]: markdown,
      [aireqMaterialPath(IR, "sr-dependencies.json")]: JSON.stringify({ [sr]: [] }),
      ...Object.fromEntries(["proposal.md", "spec.md", "design.md", "tasks.md", "test-plan.md"]
        .map((name) => [aireqMaterialPath(IR, name, sr), "# 方案材料不变\n"])),
    },
    projectRoleMembers: [
      { projectId: PROJECT, role: "development", employeeNumber: DEV_NUMBER },
      { projectId: PROJECT, role: "testing", employeeNumber: TESTER_NUMBER },
    ],
  });
  const service = new AIReqService({
    publish: async () => ({ status: "confirmed", sequence: 1, projectCount: 0, count: 0, documentCount: 0 }),
  });
  const target = { projectId: PROJECT, irId: IR };
  const requirementFile = join(harness.workspace, REQUIREMENTS_PATH);
  const { sessionId } = sessionRef(PROJECT, IR, "solution");
  try {
    const arrive = async (sequence: number, version?: number, body = markdown) => {
      const packet = createTransferPackage({
        projects: [{
          projectId: PROJECT,
          projectName: PROJECT_NAME,
          requirements: [{
            source: { businessNo: IR, name: "需求标题", description: "", domain: "1",
              creator: "", submitter: "", createDate: "", pi: "release-1" },
            ...(version === undefined ? {} : {
              requirementsMarkdown: body,
              irDocument: { version, lastConfirmedVersion: version, updatedAt: "2099-01-01T00:00:00Z" },
            }),
          }],
        }],
      }, sequence, "manual");
      await writeFile(join(harness.store.exchange, transferPackageFilename(packet)), JSON.stringify(packet));
      return service.call(ADMIN, "projects.refreshSnapshot", [target]);
    };
    const confirm = async (snapshot: string, operationId: string) => service.call(TESTER, "command", [
      { ...target, type: "confirmDocumentVersion", operationId, snapshot }, target, 1,
    ]);
    const inspect = () => service.call(TESTER, "validateDocumentVersion", [target]);
    const startNative = () => withAIReqIdentity(DEV, () => service.prepareNativeInput(sessionId));
    const beginNativeTurn = () => withAIReqIdentity(DEV, () => service.prepareOmpTurn(sessionId, "方案"));

    const directoryOnly = await arrive(1);
    expect(directoryOnly.view.requirements[0]?.basis).toBeUndefined();
    expect(directoryOnly.view.requirements[0]?.sessions).not.toContainEqual(expect.objectContaining({ sessionId }));
    expect(startNative).toThrow("尚未收到正式需求依据");
    await expect(beginNativeTurn()).rejects.toThrow("尚未收到正式需求依据");
    expect((await confirm((await inspect()).snapshot, "confirm-residual")).receipt.status).toBe("failed");

    await rename(requirementFile, requirementFile + ".old");
    await mkdir(requirementFile);
    const pending = await arrive(2, 1);
    expect(pending.view.requirements[0]?.basis).toMatchObject({ version: 1, landed: false });
    expect(await service.call(DEV, "handoff.readStatus", [])).toMatchObject({
      status: "accepted", sequence: 2, pendingProjects: [PROJECT],
    });
    expect(startNative).toThrow("尚未落地");
    expect((await inspect()).issues).toContainEqual(expect.objectContaining({ reason: expect.stringContaining("尚未落地") }));

    await rmdir(requirementFile);
    const first = await arrive(2, 1);
    const basisV1 = first.view.requirements[0]?.basis;
    expect(basisV1).toMatchObject({ version: 1, landed: true, requiresAcknowledgement: false });
    await writeFile(requirementFile, "# 其他正文\n");
    await expect(beginNativeTurn()).rejects.toThrow("尚未落地");
    await writeFile(requirementFile, markdown);
    const turn = await beginNativeTurn();
    expect(turn.prompt).toBe("方案");
    turn.commit?.();
    await turn.dispose();

    const v1 = await inspect();
    expect(v1.issues).toEqual([]);
    expect((await confirm(v1.snapshot, "confirm-v1")).receipt.status).toBe("completed");
    const next = await arrive(5, 2);
    const basisV2 = next.view.requirements[0]!.basis!;
    expect(basisV2).toMatchObject({ version: 2, landed: true, requiresAcknowledgement: true });
    expect(basisV2.id).not.toBe(basisV1!.id);
    await expect(confirm(v1.snapshot, "confirm-stale")).rejects.toThrow("文档已变化");
    const unacknowledged = await inspect();
    expect(unacknowledged.files).toEqual(v1.files);
    expect(unacknowledged.issues).toContainEqual(expect.objectContaining({ reason: expect.stringContaining("核对后再定版") }));
    expect((await confirm(unacknowledged.snapshot, "confirm-unacknowledged")).receipt.status).toBe("failed");

    const ack = { ...target, basisId: basisV2.id, operationId: "ack-v2" };
    await expect(service.call(TESTER, "proposals.acknowledgeBasis", [ack])).rejects.toThrow("只有开发成员");
    await expect(service.call(DEV, "proposals.acknowledgeBasis", [{ ...ack, basisId: basisV1!.id }])).rejects.toThrow("依据已变化");
    const accepted = await service.call(DEV, "proposals.acknowledgeBasis", [ack]);
    expect(accepted.acknowledgedBy).toBe(DEV_NUMBER);
    if (typeof accepted.acknowledgedAt !== "number") throw new Error("需求依据核对成功后缺少确认时间");
    expect(storedRequirement(harness.store, IR).redBasis?.acknowledgement).toEqual({
      basisId: basisV2.id,
      employeeId: DEV.employeeId,
      employeeNumber: DEV_NUMBER,
      at: accepted.acknowledgedAt,
    });
    expect(await service.call(DEV, "proposals.acknowledgeBasis", [ack])).toEqual(accepted);
    expect((await arrive(6, 2)).view.requirements[0]?.basis).toEqual(accepted);
    await expect(confirm(unacknowledged.snapshot, "confirm-pre-ack-check")).rejects.toThrow("文档已变化");
    const v2 = await inspect();
    expect(v2).toMatchObject({ version: 2, issues: [], files: v1.files });
    expect((await confirm(v2.snapshot, "confirm-v2")).receipt.status).toBe("completed");
    await arrive(7, 3);

    // 未再次定版时方案仍是同一草稿版本，只有正式需求依据改变。
    const reviews: AIReqNativeReviewWork[] = [];
    service.bindReviewRuntime((work) => { reviews.push(work); });
    await service.call(DEV, "command", [
      { ...target, type: "reviewDocuments", agent: "solution", operationId: "review-v3" }, target, 1,
    ]);
    const work = reviews[0]!;
    const initial = await service.call(DEV, "readWorkflow", [target]);
    expect(initial.view.requirements[0]?.documentReviews[0]).toMatchObject({ version: 3, stale: false });
    await arrive(8, 4);
    const changed = (await service.call(DEV, "readWorkflow", [target])).view.requirements[0]!;
    expect(changed.documentVersion?.number).toBe(3);
    expect(changed.documentReviews[0]).toMatchObject({ status: "running", stale: true });
    expect(storedRequirement(harness.store, IR).documentReviews[0]?.stale).toBe(false);
    expect(work.settle("completed", "方案可实施。")).toBe("方案可实施。\n\n对应修改前的文件内容。");
    expect(storedRequirement(harness.store, IR).documentReviews[0]).toMatchObject({
      status: "completed", report: "方案可实施。", stale: true,
    });
    await expect(service.call(DEV, "proposals.acknowledgeBasis", [ack])).rejects.toThrow("依据已变化");
    expect(storedRequirement(harness.store, IR).documentHistory).toMatchObject([
      { number: 1, basis: basisV1, materials: expect.arrayContaining([expect.objectContaining({ content: markdown })]) },
      { number: 2, basis: accepted, materials: expect.arrayContaining([expect.objectContaining({ content: markdown })]) },
    ]);

    // 恢复后传输编号继续增长，但个别正式版本可能落后；不能撤销已核对的依据。
    const current = await service.call(DEV, "proposals.acknowledgeBasis", [{
      ...target, basisId: changed.basis!.id, operationId: "ack-v4",
    }]);
    for (const [sequence, incomingVersion] of [[9, 1], [10, 4]] as const) {
      const conflict = await arrive(sequence, incomingVersion, "# 旧备份中的不同正文\n");
      expect(conflict.view.requirements[0]?.basis).toEqual(current);
      expect(await readFile(requirementFile, "utf8")).toBe(markdown);
      expect(await service.call(DEV, "handoff.readStatus", [])).toMatchObject({
        acceptedSequence: sequence,
        basisConflicts: [{ ...target, acceptedVersion: 4, incomingVersion }],
      });
    }
    await writeFile(requirementFile, "# 外部目录恢复后的旧文件\n");
    expect(startNative).toThrow("尚未落地");
    const repaired = await arrive(11, 4);
    expect(repaired.view.requirements[0]?.basis).toEqual(current);
    expect(await readFile(requirementFile, "utf8")).toBe(markdown);
    const status = await service.call(DEV, "handoff.readStatus", []);
    expect(status.basisConflicts ?? []).toEqual([]);
    expect(status.pendingProjects).toEqual([]);
    expect((await inspect()).issues).toEqual([]);
  } finally {
    await harness.cleanup();
  }
});
