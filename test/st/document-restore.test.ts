import { join } from "node:path";
import { beforeEach, describe, expect, it } from "bun:test";
import {
  AIREQ_ROLE_ADMINISTRATOR,
  aireqMaterialPath,
  type AIReqProjectRole,
  type AIReqRestoreDocumentInput,
} from "@zcode/services/aireq";
import { connectRedST, connectST, unique, waitUntil, type STClient } from "./client.js";
import { config, requireConfig } from "./config.js";
import {
  setFreshTestProjectRepository,
  takeRequirement,
  withProjectRepository,
} from "./business.js";
import { openNative, requireAccepted, type NativeSession } from "./native.js";
import {
  completeBusinessMaterial,
  getMaterials,
  getProposal,
  grantProjectRole,
  proposalSelection,
  type ProposalTarget,
} from "./proposal-flow.js";
import { requireIsolatedRedZoneSync, submitSTHandoff, syncRequirementToRed } from "./zone-transfer.js";

// VidaiMock 的 03-delivery-scenario.j2 只对这两个完整提示词挂载对应场景。
const stopPrompt = "AIReq E2E stage material then wait: cancel";
const reviewV1Prompt = "请保存第一版需求。 E2E material review-v1";
const stagedHeading = "取消验收暂存正文";

async function expectRejection(operation: Promise<unknown>) {
  const outcome = await operation.then(
    () => ({ ok: true as const }),
    (error: unknown) => ({ ok: false as const, error }),
  );
  expect(outcome.ok, "拒绝路径不能返回成功").toBe(false);
  if (outcome.ok === false) {
    expect(outcome.error).toBeInstanceOf(Error);
    expect((outcome.error as Error).message).toMatch(/\S/);
  }
}

async function withClients(clients: STClient[], run: () => Promise<void>) {
  try {
    await run();
  } finally {
    await Promise.all(clients.map((client) => client.close()));
  }
}

async function configureRedStorage(red: STClient, target: ProposalTarget) {
  const selection = proposalSelection(target);
  await submitSTHandoff();
  const catalogue = await waitUntil(
    "Red receives the project catalogue",
    () => red.call("projects.refreshSnapshot", [{}]),
    (remote) => remote.view.projects.some(({ id }) => id === target.projectId),
  );
  const redProject = requireConfig(
    catalogue.view.projects.find(({ id }) => id === target.projectId),
    "红区项目",
  );
  if (!redProject.workDirectory) {
    await setFreshTestProjectRepository(red, target.projectId, {
      repositoryUrl: config.repositoryUrl,
      defaultBranch: config.branch,
      workDirectory: join(config.workDirectoryRoot, unique("st-red-restore")),
      expectedRevision: redProject.revision,
      operationId: unique("st-red-restore-repository"),
    });
  }
  expect(
    (await red.read(selection)).view.projects.find(({ id }) => id === target.projectId),
  ).toMatchObject({ workDirectory: expect.any(String) });
}

async function confirmV1(actor: STClient, target: ProposalTarget) {
  const selection = proposalSelection(target);
  const check = await actor.call("validateDocumentVersion", [selection]);
  expect(check.issues).toEqual([]);
  const action = {
    type: "confirmDocumentVersion",
    ...selection,
    snapshot: check.snapshot,
    expectedRevision: (await actor.read(selection)).view.revision,
    operationId: unique("restore-confirm-v1"),
  } as const;
  expect((await actor.command(action, selection)).receipt.status).toBe("completed");
}

/** 真实 OMP 写入文件后、回合仍在生成时停止，留下停止或失败可核对的写入基线。 */
async function stoppedWrite(
  c: STClient,
  target: ProposalTarget,
  path: string,
  heading: string,
): Promise<{ expected: string }> {
  const selection = proposalSelection(target);
  const remote = await c.read({ ...selection, discussionPhase: "requirements" });
  const native: NativeSession = await openNative(c, remote);
  try {
    const commandId = unique("restore-write");
    const accepted = await native.send("sendText", { text: stopPrompt }, { commandId });
    requireAccepted(accepted);
    // 公开投影按真实文件读取；模板固定标题出现才说明本轮确实写入磁盘。
    await waitUntil(
      "真实 OMP 回合写入材料",
      async () => {
        const view = await c.read(selection);
        return getMaterials(view, target).find((file) => file.path === path)?.content ?? "";
      },
      (content) => content.includes(heading),
    );
    const running = await native.snapshot();
    const foregroundExecutionId = running.control.activeWorks.find(
      (work) => work.kind === "primaryTurn" && work.sourceCommandId === commandId,
    )?.foregroundExecutionId;
    expect(foregroundExecutionId).toEqual(expect.any(String));
    requireAccepted(
      await native.send("stop", { expectedForegroundExecutionId: foregroundExecutionId }),
    );
    const stopped = await native.waitIdle();
    expect(stopped.control.phase).toBe("completedInterrupted");
    const after = await c.read(selection);
    const material = getMaterials(after, target).find((file) => file.path === path);
    expect(material?.content).toContain(heading);
    expect(getProposal(after, target).documentRestore?.files).toEqual([
      expect.objectContaining({ path, sha256: material!.sha256, size: material!.size }),
    ]);
    return { expected: material!.sha256 };
  } finally {
    await native.close();
  }
}

function restoreInput(
  selection: ReturnType<typeof proposalSelection>,
  path: string,
  version: number,
  expected: string,
  baselineId: string,
  overrides: Partial<AIReqRestoreDocumentInput> = {},
): [AIReqRestoreDocumentInput] {
  return [
    {
      ...selection,
      version,
      path,
      expected,
      baselineId,
      operationId: unique("restore-document"),
      ...overrides,
    },
  ];
}

async function expectRoleRestore(
  business: STClient,
  actor: STClient,
  administrator: STClient,
  role?: AIReqProjectRole,
) {
  const target = await takeRequirement(business, { requireRelease: true });
  const selection = proposalSelection(target);
  const path = aireqMaterialPath(target.irId, "requirements.md");
  await withProjectRepository(business, target.projectId, async () => {
    const revoke = role
      ? await grantProjectRole(administrator, selection, {
          projectId: target.projectId,
          employeeId: actor.identity.employeeId,
          role,
        })
      : async () => {};
    try {
      await completeBusinessMaterial(business, target);
      expect(getProposal(await business.read(selection), target).documentRestore).toBeUndefined();
      await confirmV1(administrator, target);
      const locked = getProposal(await business.read(selection), target);
      const v1Content = getMaterials(await business.read(selection), target).find(
        (file) => file.path === path,
      )?.content;
      expect(v1Content).toMatch(/\S/);
      const stopped = await stoppedWrite(business, target, path, stagedHeading);
      const before = getProposal(await actor.read(selection), target);
      expect(before.documentRestore?.files.find((file) => file.path === path)?.sha256).toBe(
        stopped.expected,
      );
      expect(
        await actor.call("documents.restore", restoreInput(selection, path, 1, stopped.expected, before.documentRestore!.baselineId)),
      ).toBeNull();
      const after = getProposal(await actor.read(selection), target);
      expect(
        getMaterials(await actor.read(selection), target).find((file) => file.path === path)
          ?.content,
      ).toBe(v1Content);
      expect(after.documentVersion).toEqual(locked.documentVersion);
      expect(after.documentHistory).toEqual(locked.documentHistory);
    } finally {
      await revoke();
    }
  });
}

describe("ST human document restore after a stopped team turn", () => {
  beforeEach(requireIsolatedRedZoneSync);

  it(
    "成功回合不留基线；停止后测试角色恢复所选文件，拒绝过期、越权和非本区目标",
    async () => {
      const business = await connectST();
      const tester = await connectST(config.testerEmployeeId);
      const administrator = await connectST(AIREQ_ROLE_ADMINISTRATOR);
      await withClients([business, tester, administrator], async () => {
        const target = await takeRequirement(business, { requireRelease: true });
        const selection = proposalSelection(target);
        const path = aireqMaterialPath(target.irId, "requirements.md");
        await withProjectRepository(business, target.projectId, async () => {
          const revoke = await grantProjectRole(administrator, selection, {
            projectId: target.projectId,
            employeeId: tester.identity.employeeId,
            role: "testing",
          });
          try {
            await completeBusinessMaterial(business, target);
            // 正常成功的讨论回合不产生可恢复基线。
            const completed = await tester.read(selection);
            expect(getProposal(completed, target).documentRestore).toBeUndefined();
            await confirmV1(tester, target);
            const lockedView = await business.read(selection);
            const locked = getProposal(lockedView, target);
            // 定版后 documentHistory 只保留更早的定版快照，不含当前 V1。
            const v1Content = getMaterials(lockedView, target).find(
              (file) => file.path === path,
            )?.content;
            expect(v1Content).toMatch(/\S/);
            expect(locked.documentVersion?.confirmation).toBeDefined();

            await stoppedWrite(business, target, path, stagedHeading);
            const written = await tester.read(selection);
            const group = getProposal(written, target);
            const expected = group.documentRestore!.files.find((file) => file.path === path)!.sha256;
            expect(group.documentRestore?.sessionId).toEqual(expect.any(String));
            expect(group.documentRestore?.capturedAt).toEqual(expect.any(String));
            const { baselineId } = group.documentRestore!;
            await expectRejection(tester.call("documents.restore", restoreInput(selection, path, 1, expected, unique("old-baseline"))));

            // 越权、过期基线、错误版本和非本区材料都在写盘前拒绝。
            await expectRejection(business.call("documents.restore", restoreInput(selection, path, 1, expected, baselineId)));
            await expectRejection(
              tester.call("documents.restore", restoreInput(selection, path, 1, "0".repeat(64), baselineId)),
            );
            await expectRejection(tester.call("documents.restore", restoreInput(selection, path, 999, expected, baselineId)));
            await expectRejection(
              tester.call(
                "documents.restore",
                restoreInput(selection, aireqMaterialPath(target.irId, "sr-dependencies.json"), 1, expected, baselineId),
              ),
            );
            expect((await tester.read(selection)).view.revision).toBe(written.view.revision);

            const operationId = unique("restore-success");
            expect(
              await tester.call(
                "documents.restore",
                restoreInput(selection, path, 1, expected, baselineId, { operationId }),
              ),
            ).toBeNull();
            expect(
              await tester.call(
                "documents.restore",
                restoreInput(selection, path, 1, expected, baselineId, { operationId }),
              ),
            ).toBeNull();
            await expectRejection(tester.call("documents.restore",
              restoreInput(selection, path, 1, expected, unique("other-baseline"), { operationId })));
            const restored = await tester.read(selection);
            const restoredGroup = getProposal(restored, target);
            expect(getMaterials(restored, target).find((file) => file.path === path)?.content).toBe(
              v1Content,
            );
            expect(restoredGroup.documentVersion).toEqual(locked.documentVersion);
            expect(restoredGroup.documentHistory).toEqual(locked.documentHistory);
            expect(restoredGroup.documentRestore).toBeUndefined();
            expect(restored.view.revision).toBeGreaterThan(written.view.revision);
            await expectRejection(tester.call("documents.restore", restoreInput(selection, path, 1, expected, baselineId)));
          } finally {
            await revoke();
          }
        });
      });
    },
  );

  it("管理员可恢复本区自有材料", async () => {
    const business = await connectST();
    const administrator = await connectST(AIREQ_ROLE_ADMINISTRATOR);
    await withClients([business, administrator], () =>
      expectRoleRestore(business, administrator, administrator),
    );
  });

  it("开发成员可恢复本区自有材料", async () => {
    const business = await connectST();
    const developer = await connectST(config.otherEmployeeId);
    const administrator = await connectST(AIREQ_ROLE_ADMINISTRATOR);
    await withClients([business, developer, administrator], () =>
      expectRoleRestore(business, developer, administrator, "development"),
    );
  });

  it(
    "红区需求正文即使开发角色也不可恢复，实际文件保持不变",
    async () => {
      const business = await connectST();
      const yellowAdministrator = await connectST(AIREQ_ROLE_ADMINISTRATOR);
      const redDeveloper = await connectRedST(config.otherEmployeeId);
      const redAdministrator = await connectRedST(AIREQ_ROLE_ADMINISTRATOR);
      await withClients([business, yellowAdministrator, redDeveloper, redAdministrator], async () => {
        const target = await takeRequirement(business, { requireRelease: true });
        const selection = proposalSelection(target);
        const path = aireqMaterialPath(target.irId, "requirements.md");
        await withProjectRepository(business, target.projectId, async () => {
          await configureRedStorage(redAdministrator, target);
          const revoke = await grantProjectRole(redAdministrator, selection, {
            projectId: target.projectId,
            employeeId: redDeveloper.identity.employeeId,
            role: "development",
          });
          try {
            await completeBusinessMaterial(business, target);
            // 草稿不交接：红区只能收到黄区管理员已定版的 V1 正文。
            await confirmV1(yellowAdministrator, target);
            const imported = await syncRequirementToRed(business, redDeveloper, target);
            const material = getMaterials(imported, target).find((file) => file.path === path);
            expect(material?.content).toMatch(/\S/);

            // 真实红区 solution 会话：VidaiMock 对 review-v1 发 write，SDK 门禁前置拒绝需求正文。
            const solutionRemote = await redDeveloper.read({
              ...selection,
              discussionPhase: "solution",
            });
            expect(solutionRemote.session?.phase).toBe("solution");
            const native: NativeSession = await openNative(redDeveloper, solutionRemote);
            try {
              const commandId = unique("red-solution-readonly");
              requireAccepted(
                await native.send("sendText", { text: reviewV1Prompt }, { commandId }),
              );
              const finished = await native.waitIdle();
              // 只读门禁拒绝真实写入，模型不会收到成功回执。
              expect(finished.control.phase).toBe("error");
              const write = finished.rows.window.find(
                (row) => row.kind === "toolCall" && row.toolName === "write",
              );
              expect(write).toMatchObject({
                input: { path },
                status: "error",
                error: { code: "fault.omp.toolFailed", message: "未提供具体失败原因" },
              });
            } finally {
              await native.close();
            }
            expect(
              getMaterials(await redDeveloper.read(selection), target).find(
                (file) => file.path === path,
              )?.content,
            ).toBe(material!.content);

            await expectRejection(
              redDeveloper.call("documents.restore", [
                {
                  ...selection,
                  version: 1,
                  path,
                  expected: material!.sha256,
                  baselineId: unique("no-red-basis"),
                  operationId: unique("restore-red-ir"),
                },
              ]),
            );
            expect(
              getMaterials(await redDeveloper.read(selection), target).find(
                (file) => file.path === path,
              )?.content,
            ).toBe(material!.content);
          } finally {
            await revoke();
          }
        });
      });
    },
  );
});
