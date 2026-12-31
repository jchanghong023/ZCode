import { join } from "node:path";
import { beforeEach, describe, expect, it } from "bun:test";
import {
  readRoleMemberDirectory,
  requireTestProject,
  setFreshTestProjectRepository,
  takeRequirement,
} from "./business.js";
import {
  filePlainReply,
  fileScopeAbsent,
  fileScopeProbe,
  publishPrompt,
  publishedFiles,
  sendFileTurn,
} from "./chat-file-fixture.js";
import { connectRedST, connectST, unique, waitUntil } from "./client.js";
import { config, requireConfig } from "./config.js";
import { openNative, requireAccepted } from "./native.js";
import {
  completeBusinessMaterial,
  completeSolutionMaterial,
  discuss,
  expectBusinessRejection,
  getMaterials,
  getProposal,
  grantProjectRole,
  proposalSelection,
  reviewDocuments,
  reviewInvocation,
} from "./proposal-flow.js";

import { requireIsolatedRedZoneSync, submitSTHandoff, syncRequirementToRed } from "./zone-transfer.js";

describe("co-creation agents through the public API", () => {
  beforeEach(requireIsolatedRedZoneSync);

  it(
    "isolates native discussion history by zone and IR without requiring Red project membership",
    async () => {
      const [business, yellowTester, tester, redBusiness, admin, yellowAdmin] = await Promise.all([
        connectST(),
        connectST(config.testerEmployeeId),
        connectRedST(config.testerEmployeeId),
        connectRedST(),
        connectRedST("g00000000"),
        connectST("g00000000"),
      ]);
      let revoke: (() => Promise<void>) | undefined;
      try {
        expect(
          new Set([business, tester, admin].map(({ identity }) => identity.employeeId)).size,
        ).toBe(3);
        const target = await takeRequirement(business, {
          requireRelease: true,
          requireSibling: true,
        });
        // 云龙目录不能由 ST 新建 IR；同版本隔离必须占用两条已预备的不同 IR。
        const sibling = await takeRequirement(business, {
          projectId: target.projectId,
          releaseId: target.releaseId,
        });
        expect(sibling.irId).not.toBe(target.irId);
        expect(getProposal(sibling.remote, sibling).releaseId).toBe(target.releaseId);
        // 仅这套已存在的离线种子 IR11/IR12（gmocklander/Release 301）能复用已部署写场景：
        // 实测中文 prompt 在 managed 隔离下只得到 plain-reply，红区无 design.md，:154 的
        // documentVersion 为 undefined。默认 VidaiMock 中写 SR-001/design.md 的精确 prompt
        // 「AIReq E2E sync write red files」只 gate IR11（03-delivery-scenario.j2:38-42,108-110），
        // 已在 test/e2e/aireq-sync.spec.ts:252 的真实 SDK 场景验证；黄区正文用动态
        // 「AIReq E2E review Write and Edit. [yellow] …」按当前 IR 写 requirements.md
        // （aireq-requirements-scenario.j2:48-54,85-90），已由
        // test/e2e/aireq-requirements-mode.spec.ts:262 验证。外部 ST 的两轮独立业务夹具
        // 不是这套 ID，仍用原有中文 prompt，不把通用场景绑死到固定 mock ID。
        const usesOfflineWriteSeed =
          target.projectId === "gmocklander" &&
          target.irId === "IR20990101000011" &&
          target.releaseId === "301" &&
          sibling.projectId === target.projectId &&
          sibling.irId === "IR20990101000012" &&
          sibling.releaseId === target.releaseId;
        // 另一项目只做错配读取，不占用其 IR，也不修改其配置。
        const hasOtherFixture = config.fixtures.projects?.some(
          ({ projectId }) => projectId !== target.projectId,
        );
        const other = hasOtherFixture
          ? await requireTestProject(business, target.projectId)
          : requireConfig(
              target.remote.view.projects.find(({ id }) => id !== target.projectId),
              "用于会话错配读取的另一云龙项目",
            );
        const selection = proposalSelection(target);
        const requirements = { ...selection, discussionPhase: "requirements" } as const;
        const solution = { ...selection, discussionPhase: "solution" } as const;
        const projectRoles = (remote: typeof target.remote) =>
          remote.view.projectRoleMembers.filter(({ projectId }) => projectId === target.projectId);
        const imported = await syncRequirementToRed(business, tester, target);
        const baselineRoles = projectRoles(imported);
        // 使用无角色的工号观察讨论，并验证发放和撤回角色不会改变会话归属。
        if (
          baselineRoles.some(
            ({ employeeId }) =>
              employeeId === business.identity.employeeId ||
              employeeId === tester.identity.employeeId,
          )
        ) {
          throw new Error("ST 前置阻塞：会话隔离夹具项目的业务及测试工号必须没有预置项目角色");
        }
        // 红区先获得公开项目目录，再通过自己的公开配置选择工作目录；
        // 后续方案讨论与交接材料都依赖这个已归属红区的物理目录。
        // 独立测试连接写配置前先读目录：服务端只接受当前页面已加载的项目，
        // 交接后项目可能已变化，revision 也必须用重读值。
        const redProject = requireConfig(
          (await tester.read({ projectId: target.projectId })).view.projects.find(
            ({ id }) => id === target.projectId,
          ),
          "红区项目",
        );
        const redWorkDirectory =
          redProject.workDirectory ?? join(config.workDirectoryRoot, unique("st-red-project"));
        if (!redProject.workDirectory) {
          await setFreshTestProjectRepository(tester, target.projectId, {
            repositoryUrl: config.repositoryUrl,
            defaultBranch: config.branch,
            workDirectory: redWorkDirectory,
            expectedRevision: redProject.revision,
            operationId: unique("st-red-save-repository"),
          });
        }
        // managed 隔离黄区的新项目没有工作目录，而本例黄区两次 Write/Edit 必须落盘到真实目录；
        // 仍走公开配置 helper，只为本轮已声明的专用项目建独占目录，不改共享配置或通用外部夹具。
        const yellowProject = requireConfig(
          (await business.read()).view.projects.find(({ id }) => id === target.projectId),
          "黄区项目",
        );
        if (usesOfflineWriteSeed && !yellowProject.workDirectory) {
          await setFreshTestProjectRepository(business, target.projectId, {
            repositoryUrl: "",
            defaultBranch: "",
            workDirectory: join(config.workDirectoryRoot, unique("st-yellow-project")),
            expectedRevision: yellowProject.revision,
            operationId: unique("st-yellow-save-repository"),
          });
        }
        const initial = await business.read(requirements);
        const irSession = requireConfig(initial.session, "需求讨论会话");
        expect(irSession.phase).toBe("requirements");
        await expect(business.read(solution)).rejects.toThrow("该会话不属于当前部署区。");
        await expect(tester.read(requirements)).rejects.toThrow("该会话不属于当前部署区。");
        expect((await redBusiness.read(solution)).session).toBeUndefined();
        if (usesOfflineWriteSeed)
          await discuss(business, target, unique("AIReq E2E review Write and Edit. [yellow] 首次正式依据"));
        else await completeBusinessMaterial(business, target);
        await yellowAdmin.read(selection);
        const preflight = await yellowAdmin.call("validateDocumentVersion", [selection]);
        expect(preflight).toMatchObject({ scope: "requirements", version: 1, issues: [] });
        const confirmation = await yellowAdmin.command(
          { type: "confirmDocumentVersion", ...selection, snapshot: preflight.snapshot },
          selection,
        );
        expect(confirmation.receipt.status).toBe("completed");
        const withBasis = await syncRequirementToRed(business, redBusiness, target);
        expect(getProposal(withBasis, target).basis).toMatchObject({ landed: true, version: 1, requiresAcknowledgement: false });
        const beforeRole = await redBusiness.read(solution);
        expect(beforeRole.session?.phase).toBe("solution");
        expect((await tester.read(solution)).session).toEqual(beforeRole.session);

        const member = {
          projectId: target.projectId,
          employeeId: tester.identity.employeeId,
          role: "testing",
        } as const;
        const directory = await readRoleMemberDirectory(admin, member.employeeId);
        revoke = await grantProjectRole(admin, selection, member);
        const allowed = await tester.read(solution);
        expect(projectRoles(allowed)).toEqual([...baselineRoles, { ...member, ...directory }]);
        const srSession = requireConfig(allowed.session, "测试成员的方案讨论会话");
        expect(srSession).toMatchObject({
          projectId: target.projectId,
          irId: target.irId,
          phase: "solution",
        });
        expect(srSession.sessionId).not.toBe(irSession.sessionId);
        const otherProject = await tester.read({ ...solution, projectId: other.id });
        expect(otherProject.session).toBeUndefined();
        for (const [client, remote] of [[business, initial], [redBusiness, beforeRole]] as const) {
          const native = await openNative(client, remote);
          try {
            await sendFileTurn(native, fileScopeProbe, fileScopeAbsent);
            const rows = await sendFileTurn(native, publishPrompt("普通路径.bin"), filePlainReply);
            expect(rows.some((row) => row.kind === "toolCall" && row.toolName === "publish_file")).toBe(false);
            expect(publishedFiles(rows)).toEqual([]);
          } finally {
            await native.close();
          }
        }
        const shared = await openNative(redBusiness, beforeRole);
        try {
          const before = await shared.snapshot();
          const current = await redBusiness.services.modelSelectionService.getSessionModelLevels({
            ...shared.workspace,
            sessionId: shared.sessionId,
          });
          expect(current.roles).toEqual(["default", "smol", "slow", "task"]);
          expect(current.levels.default?.modelId).toBe(before.config.model);
          expect(current.levels).not.toHaveProperty("summarize");
          await expect(
            shared.send(
              "switchModelConfig",
              { provider: "", model: "", thought: "default", restoreDefault: true },
              { sessionId: irSession.sessionId, baseRevision: before.revision },
            ),
          ).rejects.toThrow();
          await expect(
            redBusiness.services.zcodeAgentService.sendConversationCommandV4({
              workspacePath: requireConfig(otherProject.workspace.path, "different project workspace"),
              workspaceIdentity: otherProject.workspace.identity,
              envelope: {
                commandId: unique("foreign-project-model-switch"),
                clientId: redBusiness.identity.clientId,
                sessionId: srSession.sessionId,
                issuedAt: Date.now(),
                type: "switchRoleModels",
                baseRevision: before.revision,
                payload: { roleModels: { slow: "vidaimock-e2e/zcode-tools" } },
              },
            }),
          ).rejects.toThrow();
          expect((await shared.snapshot()).config).toEqual(before.config);
        } finally {
          await shared.close();
        }
        expect((await redBusiness.read(solution)).session).toEqual(srSession);

        const reqText = usesOfflineWriteSeed
          ? unique("AIReq E2E review Write and Edit. [yellow] 登录前验收条件")
          : unique("请补充登录前不可导出的验收条件");
        const solutionText = usesOfflineWriteSeed
          ? "AIReq E2E sync write red files"
          : unique(
              `请在 docs/areq/${target.irId}/SR-001/design.md 写入方案，说明服务端测试数据隔离`,
            );
        const siblingText = usesOfflineWriteSeed
          ? unique("AIReq E2E review Write and Edit. [yellow] 旁路需求")
          : unique("请补充审计追踪的验收条件");
        const redSiblingBefore = await tester.read(sibling.selection);
        await discuss(redBusiness, target, solutionText, "solution");
        const solutionFirst = await tester.read(solution);
        const srsFor = (remote: typeof target.remote, { projectId, irId }: typeof selection) =>
          remote.view.srs.filter((sr) => sr.projectId === projectId && sr.irId === irId);
        const solutionGroup = getProposal(solutionFirst, target);
        expect(solutionGroup.documentVersion).toEqual({ number: 1 });
        expect(solutionGroup.srIds).toContain("SR-001");
        expect(
          srsFor(solutionFirst, target)
            .map(({ id }) => id)
            .sort(),
        ).toEqual([...solutionGroup.srIds].sort());
        const solutionMaterials = getMaterials(solutionFirst, target);
        expect(solutionMaterials).toContainEqual(expect.objectContaining({ srId: "SR-001" }));
        expect(solutionMaterials.some((file) => file.kind === "solution")).toBe(true);
        const siblingAfterSolution = await business.read(sibling.selection);
        expect(siblingAfterSolution.session).toEqual(sibling.remote.session);
        expect(getProposal(siblingAfterSolution, sibling)).toEqual(
          getProposal(sibling.remote, sibling),
        );
        expect(getMaterials(siblingAfterSolution, sibling)).toEqual(
          getMaterials(sibling.remote, sibling),
        );
        expect(srsFor(siblingAfterSolution, sibling)).toEqual(srsFor(sibling.remote, sibling));
        const redSiblingAfter = await tester.read(sibling.selection);
        expect(redSiblingAfter.session).toEqual(redSiblingBefore.session);
        expect(getProposal(redSiblingAfter, sibling)).toEqual(
          getProposal(redSiblingBefore, sibling),
        );
        expect(getMaterials(redSiblingAfter, sibling)).toEqual(
          getMaterials(redSiblingBefore, sibling),
        );
        expect(srsFor(redSiblingAfter, sibling)).toEqual(srsFor(redSiblingBefore, sibling));
        expect(getProposal(await business.read(requirements), target).srIds).toEqual([]);
        await discuss(business, target, reqText);
        const beforeSiblingEdit = await business.read(requirements);
        await discuss(business, sibling, siblingText);
        if (usesOfflineWriteSeed) {
          for (const [actor, targetSelection] of [
            [business, requirements],
            [redBusiness, solution],
          ] as const) {
            const active = await openNative(actor, await actor.read(targetSelection));
            try {
              const provider = "vidaimock-e2e";
              const model = "zcode-tools";
              const prompt = "AIReq E2E 停止前的进行中回合";
              const commandId = unique("in-flight-model-switch");
              requireAccepted(await active.send("sendText", { text: prompt }, { commandId }));
              const running = await waitUntil(
                "VidaiMock in-flight discussion",
                active.snapshot,
                ({ rows }) =>
                  rows.window.some(
                    (row) => row.kind === "assistantText" && row.text.includes("正在核对需求边界。"),
                  ),
              );
              const work = requireConfig(
                running.control.activeWorks[0]?.foregroundExecutionId,
                "native in-flight discussion",
              );
              requireAccepted(await active.send("switchModelConfig", { provider, model, thought: "high" }));
              requireAccepted(
                await active.send("switchRoleModels", { roleModels: { slow: `${provider}/${model}:high` } }),
              );
              const switched = await active.snapshot();
              expect(switched.usage.activeModel?.modelId).toBe(model);
              expect(switched.usage.effectiveThinkingLevel).toBe("high");
              expect(
                switched.control.activeWorks.map(({ foregroundExecutionId }) => foregroundExecutionId),
              ).toEqual([work]);
              expect(
                switched.rows.window.filter(
                  (row) => row.kind === "userInput" && row.sourceCommandId === commandId,
                ),
              ).toHaveLength(1);
              requireAccepted(await active.send("stop", { expectedForegroundExecutionId: work }));
              expect((await active.waitIdle()).control.phase).toBe("completedInterrupted");
              requireAccepted(await active.send("sendText", { text: "Chat E2E controls selected model" }));
              expect((await active.waitIdle()).rows.window).toContainEqual(
                expect.objectContaining({
                  kind: "assistantText",
                  text: `Chat controls selected model: ${model}.`,
                }),
              );
              requireAccepted(await active.send("switchRoleModels", { roleModels: {} }));
              requireAccepted(
                await active.send("switchModelConfig", { provider, model, thought: "high", restoreDefault: true }),
              );
            } finally {
              await active.close();
            }
          }
        }
        const readHistory = async (actor: typeof business, remote: typeof initial) => {
          const native = await openNative(actor, remote);
          try {
            const { control, rows } = await native.snapshot();
            return { phase: control.phase, rows: rows.window };
          } finally {
            await native.close();
          }
        };
        const inputs = ({ rows }: Awaited<ReturnType<typeof readHistory>>) =>
          rows.filter((row) => row.kind === "userInput").map((row) => row.text);
        const requirementsRemote = await business.read(requirements);
        const solutionRemote = await tester.read(solution);
        const siblingRemote = await business.read(sibling.selection);
        expect(getMaterials(siblingRemote, sibling).length).toBeGreaterThan(0);
        expect(getMaterials(requirementsRemote, target)).toEqual(
          getMaterials(beforeSiblingEdit, target),
        );
        expect(srsFor(requirementsRemote, target)).toEqual(srsFor(beforeSiblingEdit, target));
        expect(siblingRemote.session).toMatchObject({
          ...sibling.selection,
          phase: "requirements",
        });
        const siblingSession = requireConfig(siblingRemote.session, "旁路需求讨论会话");
        expect(
          new Set([irSession.sessionId, srSession.sessionId, siblingSession.sessionId]).size,
        ).toBe(3);
        const businessInputs = inputs(await readHistory(business, requirementsRemote));
        expect(businessInputs).toContain(reqText);
        expect(businessInputs).not.toContain(solutionText);
        expect(businessInputs).not.toContain(siblingText);
        const solutionHistory = await readHistory(tester, solutionRemote);
        const solutionInputs = inputs(solutionHistory);
        expect(solutionInputs).toContain(solutionText);
        expect(solutionInputs).not.toContain(reqText);
        expect(solutionInputs).not.toContain(siblingText);
        const siblingInputs = inputs(await readHistory(business, siblingRemote));
        expect(siblingInputs).toContain(siblingText);
        expect(siblingInputs).not.toContain(reqText);
        expect(siblingInputs).not.toContain(solutionText);

        const testerRequirements = await yellowTester.read(requirements);
        expect(testerRequirements.session?.sessionId).toBe(irSession.sessionId);
        const beforeRetry = await readHistory(yellowTester, testerRequirements);
        expect(inputs(beforeRetry)).toEqual(businessInputs);
        expect(
          await yellowTester.call("retrySession", [requirements, irSession.sessionId]),
        ).toBeNull();
        for (const mismatchedId of [srSession.sessionId, siblingSession.sessionId]) {
          await expect(
            yellowTester.call("retrySession", [requirements, mismatchedId]),
          ).rejects.toThrow("会话已切换或不存在。");
        }
        const repaired = await yellowTester.read(requirements);
        expect(repaired).toEqual(testerRequirements);
        expect(await readHistory(yellowTester, repaired)).toEqual(beforeRetry);
        expect(await readHistory(tester, await tester.read(solution))).toEqual(solutionHistory);

        await revoke();
        revoke = undefined;
        const afterRevoke = await tester.read(solution);
        expect(afterRevoke.session).toEqual(srSession);
        expect(await readHistory(tester, afterRevoke)).toEqual(solutionHistory);
        expect(projectRoles(afterRevoke)).toEqual(baselineRoles);
        const stillReadable = await yellowTester.read(requirements);
        expect(stillReadable.session?.sessionId).toBe(irSession.sessionId);
        expect(getMaterials(stillReadable, target).length).toBeGreaterThan(0);
      } finally {
        try {
          await revoke?.();
        } finally {
          await Promise.all([
            business.close(),
            yellowTester.close(),
            tester.close(),
            redBusiness.close(),
            admin.close(),
            yellowAdmin.close(),
          ]);
        }
      }
    },
    config.timeoutMs,
  );

  it(
    "keeps V1 reviews and marks them stale when a V2 draft is saved",
    async () => {
      const [business, redBusiness, developer, admin, yellowAdmin] = await Promise.all([
        connectST(),
        connectRedST(),
        connectRedST(config.otherEmployeeId),
        connectRedST("g00000000"),
        connectST("g00000000"),
      ]);
      let revoke: (() => Promise<void>) | undefined;
      try {
        expect(
          new Set([business, developer, admin].map(({ identity }) => identity.employeeId)).size,
        ).toBe(3);
        const target = await takeRequirement(business);
        const selection = proposalSelection(target);
        await completeBusinessMaterial(business, target);
        // 独立管理员连接写前显式读目录，避免服务端拒绝未加载的项目。
        await yellowAdmin.read(selection);
        // 草稿不参与交接；本例红区方案讨论需要正文，必须先有黄区真实定版。
        const validation = await yellowAdmin.call("validateDocumentVersion", [selection]);
        expect(validation).toMatchObject({ scope: "requirements", version: 1, issues: [] });
        const confirmation = await yellowAdmin.command(
          { type: "confirmDocumentVersion", ...selection, snapshot: validation.snapshot },
          selection,
        );
        expect(confirmation.receipt.status).toBe("completed");
        const withRequirements = await business.read(selection);
        // 交接先只投递公开目录；红区配置好工作目录后再等待正文材料，
        // 否则材料等待会因为红区没有可写入仓库而一直挂住。
        const handoff = await submitSTHandoff();
        expect(handoff).toMatchObject({ status: "confirmed", sequence: expect.any(Number) });
        const catalogue = await waitUntil(
          "Red receives the project catalogue",
          () => redBusiness.call("projects.refreshSnapshot", [{}]),
          (remote) => remote.view.projects.some(({ id }) => id === target.projectId),
        );
        const redProject = requireConfig(
          catalogue.view.projects.find(({ id }) => id === target.projectId),
          "红区项目",
        );
        const redWorkDirectory =
          redProject.workDirectory ?? join(config.workDirectoryRoot, unique("st-red-project"));
        if (!redProject.workDirectory) {
          await setFreshTestProjectRepository(redBusiness, target.projectId, {
            repositoryUrl: config.repositoryUrl,
            defaultBranch: config.branch,
            workDirectory: redWorkDirectory,
            expectedRevision: redProject.revision,
            operationId: unique("st-red-save-repository"),
          });
        }
        const imported = await syncRequirementToRed(business, redBusiness, target);
        // 评审需要业务工号没有方案权限，并由本例授予开发角色后执行独立评审。
        if (
          imported.view.projectRoleMembers.some(
            ({ projectId, employeeId }) =>
              projectId === target.projectId &&
              (employeeId === business.identity.employeeId ||
                employeeId === developer.identity.employeeId),
          )
        ) {
          throw new Error("ST 前置阻塞：评审夹具项目的业务及开发工号必须没有预置项目角色");
        }
        revoke = await grantProjectRole(admin, selection, {
          projectId: target.projectId,
          employeeId: developer.identity.employeeId,
          role: "development",
        });
        const withSolution = await completeSolutionMaterial(developer, target);
        const initial = getProposal(withSolution, target);
        expect(initial.documentVersion).toEqual({ number: 1 });
        expect(initial.documentReviews).toEqual([]);
        const initialMaterials = getMaterials(withSolution, target);
        await expect(
          business.command({ type: "reviewDocuments", ...selection, agent: "solution" }, selection),
        ).rejects.toThrow("该评审不属于当前部署区。");
        await expectBusinessRejection(
          redBusiness.command(
            { type: "reviewDocuments", ...selection, agent: "solution" },
            selection,
          ),
          "此操作需要当前项目的开发或测试角色。",
        );

        const {
          remote: reviewedRequirements,
          review: requirementsReview,
          action,
          result,
        } = await reviewDocuments(business, target, "requirements", {
          expectedRevision: target.remote.view.revision,
        });
        expect(await business.command(action, selection)).toEqual(result);
        const { remote, review: solutionReview } = await reviewDocuments(
          developer,
          target,
          "solution",
        );
        expect(requirementsReview.version).toBe(1);
        expect(solutionReview.version).toBe(1);
        // 两个独立区内的工作流只保证本区评审 ID 唯一；以请求人核对确为两次独立评审。
        expect(solutionReview.requestedBy).not.toBe(requirementsReview.requestedBy);
        for (const invocation of [
          await reviewInvocation(business, target, requirementsReview),
          await reviewInvocation(developer, target, solutionReview),
        ]) {
          expect(invocation.prompt).not.toContain("publish_file");
          expect(invocation.prompt).not.toContain("需要向用户交付生成的文件时");
          expect(invocation.prompt).not.toContain("先将所有交付文件打成一个 ZIP");
          expect(invocation.prompt).not.toContain("不要用服务器本地路径或临时服务代替下载");
        }
        for (const [before, after, review] of [
          [withRequirements, reviewedRequirements, requirementsReview],
          [withSolution, remote, solutionReview],
        ] as const) {
          const baseline = getProposal(before, target);
          const reviewed = getProposal(after, target);
          expect(reviewed.documentReviews).toEqual([review]);
          expect(reviewed.documentVersion).toEqual(baseline.documentVersion);
          expect(reviewed.documentHistory).toEqual([]);
          expect(reviewed.sessions).toEqual(baseline.sessions);
          expect(getMaterials(after, target)).toEqual(getMaterials(before, target));
        }

        for (const [actor, report, otherReport] of [
          [business, requirementsReview, solutionReview],
          [developer, solutionReview, requirementsReview],
        ] as const) {
          const discussion = await actor.read({ ...selection, discussionPhase: report.agent });
          const native = await openNative(actor, discussion);
          try {
            type Row = Awaited<ReturnType<typeof native.snapshot>>["rows"]["window"][number];
            const includesReport = (row: Row, text: string) => {
              const output =
                row.kind === "assistantText"
                  ? row.text
                  : row.kind === "subagent"
                    ? row.summaryText
                    : undefined;
              return output?.includes(text) ?? false;
            };
            const snapshot = await waitUntil(
              `the ${report.agent} review returns to its own discussion`,
              () => native.snapshot(),
              (value) => value.rows.window.some((row) => includesReport(row, report.report!)),
            );
            if (otherReport.report !== report.report)
              expect(
                snapshot.rows.window.some((row) => includesReport(row, otherReport.report!)),
              ).toBe(false);
            expect(snapshot.rows.window).toContainEqual(
              expect.objectContaining({
                kind: "userInput",
                sourceCommandId: report.id,
                text: `已发起${report.agent === "requirements" ? "需求评审" : "方案审查"} · V${report.version}`,
              }),
            );
            expect(
              snapshot.rows.window.some(
                (row) => row.kind === "toolCall" && row.toolName === "publish_file",
              ),
            ).toBe(false);
            expect(publishedFiles(snapshot.rows.window)).toEqual([]);
          } finally {
            await native.close();
          }
        }

        const edit = "## 最新验收补充\n导出文件必须保留字段中的换行。";
        await discuss(business, target, edit);
        const changed = await business.read(selection);
        expect(getProposal(changed, target).documentVersion).toEqual({ number: 2 });
        expect(getMaterials(changed, target)).not.toEqual(getMaterials(withRequirements, target));
        expect(getProposal(changed, target).documentReviews).toContainEqual({
          ...requirementsReview,
          stale: true,
        });
        const { review: refreshed, remote: reviewed } = await reviewDocuments(
          business,
          target,
          "requirements",
        );
        expect(refreshed.version).toBe(2);
        expect(refreshed.id).not.toBe(requirementsReview.id);
        expect(getProposal(reviewed, target).documentReviews).toContainEqual({
          ...requirementsReview,
          stale: true,
        });
        expect(getMaterials(reviewed, target)).toEqual(getMaterials(changed, target));

        const changedRed = await syncRequirementToRed(business, developer, target);
        // V2 草稿不交接：红区仍持 V1 定版正文，既有方案和方案评审不变。
        expect(getProposal(changedRed, target).documentVersion).toEqual({ number: 1 });
        expect(getMaterials(changedRed, target).find(({ kind }) => kind === "ir")?.content).toBe(
          getMaterials(withRequirements, target).find(({ kind }) => kind === "ir")?.content,
        );
        expect(getProposal(changedRed, target).documentReviews).toEqual([solutionReview]);
        const solutionFiles = (value: typeof changedRed) =>
          getMaterials(value, target).filter(({ kind }) => kind !== "ir");
        expect(solutionFiles(changedRed)).toEqual(
          initialMaterials.filter(({ kind }) => kind !== "ir"),
        );
        const refreshedRed = await reviewDocuments(developer, target, "solution");
        expect(refreshedRed.review.version).toBe(solutionReview.version);
        expect(getProposal(refreshedRed.remote, target).documentReviews).toEqual([
          solutionReview,
          refreshedRed.review,
        ]);
        expect(getMaterials(refreshedRed.remote, target)).toEqual(getMaterials(changedRed, target));
      } finally {
        try {
          await revoke?.();
        } finally {
          await Promise.all([
            business.close(),
            redBusiness.close(),
            developer.close(),
            admin.close(),
            yellowAdmin.close(),
          ]);
        }
      }
    },
    config.timeoutMs,
  );
});
