import { rm } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { describe, expect, it } from "bun:test";
import { aireqMaterialPath } from "@zcode/services/aireq";
import { fixtureEmployeeNumber } from "../anonymous-allowlist.js";
import { connectRedST, connectST, unique, waitUntil, type STClient } from "./client.js";
import { config, requireConfig } from "./config.js";
import { requireTestProject, takeRequirement } from "./business.js";
import {
  completeBusinessMaterial,
  completeSolutionMaterial,
  discuss,
  expectBusinessRejection,
  getMaterials,
  getProposal,
  grantProjectRole,
  proposalSelection,
  type ProposalTarget,
} from "./proposal-flow.js";
import {
  confirmedRequirementBodies,
  requireIsolatedRedZoneSync,
  submitSTHandoff,
  syncRequirementToRed,
} from "./zone-transfer.js";

async function withClient(run: (client: STClient) => Promise<void>) {
  requireIsolatedRedZoneSync();
  const client = await connectST();
  try {
    await run(client);
  } finally {
    await client.close();
  }
}

// 红区仓库由管理员连接配置；页内目录须先加载，saveRepository 才能找到项目。
async function configureRedRepository(
  red: STClient,
  projectId: string,
  workDirectory: string,
  expectedRevision: number,
) {
  await red.bootstrap();
  await red.call("projects.saveRepository", [
    {
      projectId,
      repositoryUrl: config.repositoryUrl,
      defaultBranch: config.branch,
      workDirectory,
      expectedRevision,
      operationId: unique("st-red-save-repository"),
    },
  ]);
}

async function configureRedStorage(red: STClient, target: ProposalTarget) {
  const selection = proposalSelection(target);
  // 交接先让红区从公开目录获得项目上下文；只验收公开回执，不等待磁盘材料。
  const handoff = await submitSTHandoff();
  expect(handoff).toMatchObject({ status: "confirmed", sequence: expect.any(Number) });
  const catalogue = await waitUntil(
    "Red receives the project catalogue",
    () => red.call("projects.refreshSnapshot", [{}]),
    (remote) => remote.view.projects.some(({ id }) => id === target.projectId),
  );
  const redProject = requireConfig(
    catalogue.view.projects.find(({ id }) => id === target.projectId),
    "红区项目",
  );
  // 红区必须通过自己的公开配置选择工作目录，不能沿用黄区目录。
  const workDirectory =
    redProject.workDirectory ?? join(config.workDirectoryRoot, unique("st-red-project"));
  if (!redProject.workDirectory) {
    await configureRedRepository(red, target.projectId, workDirectory, redProject.revision);
  }
  expect(
    (await red.read(selection)).view.projects.find(({ id }) => id === target.projectId),
  ).toMatchObject({ workDirectory });
}

describe("co-creation document versions through the public API", () => {
  it(
    "keeps Yellow requirements and Red solution confirmations and V1 histories independent",
    async () => {
      await withClient(async (business) => {
        const actors: STClient[] = [];
        const revocations: (() => Promise<void>)[] = [];
        const failures: unknown[] = [];
        const track = async (connection: Promise<STClient>) => {
          const client = await connection;
          actors.push(client);
          return client;
        };
        try {
          const [developer, tester, redBusiness, redAdmin, yellowTester, yellowAdmin] =
            await Promise.all([
              track(connectRedST(config.otherEmployeeId)),
              track(connectRedST(config.testerEmployeeId)),
              track(connectRedST()),
              track(connectRedST("g00000000")),
              track(connectST(config.testerEmployeeId)),
              track(connectST("g00000000")),
            ]);
          const ordinaryActors = new Set(
            [business, developer, tester].map(({ identity }) => identity.employeeId),
          );
          expect(new Set([...ordinaryActors, redAdmin.identity.employeeId]).size).toBe(4);
          const target = await takeRequirement(business, { requireRelease: true });
          const selection = proposalSelection(target);
          const requirementsPath = aireqMaterialPath(target.irId, "requirements.md");
          const dependencyPath = aireqMaterialPath(target.irId, "sr-dependencies.json");
          await configureRedStorage(redAdmin, target);
          const redEmpty = await syncRequirementToRed(business, tester, target);
          for (const baseline of [target.remote, redEmpty]) {
            expect(
              baseline.view.projectRoleMembers.filter(
                ({ projectId, employeeId }) =>
                  projectId === target.projectId && ordinaryActors.has(employeeId),
              ),
              "定版夹具项目的测试工号不得有预置项目角色",
            ).toEqual([]);
          }
          for (const [admin, actor, role] of [
            [yellowAdmin, yellowTester, "testing"],
            [redAdmin, developer, "development"],
            [redAdmin, tester, "testing"],
          ] as const) {
            revocations.push(
              await grantProjectRole(admin, selection, {
                projectId: target.projectId,
                employeeId: actor.identity.employeeId,
                role,
              }),
            );
          }
          const check = (actor: STClient) => actor.call("validateDocumentVersion", [selection]);
          const action = (snapshot: string, expectedRevision: number) =>
            ({
              type: "confirmDocumentVersion",
              ...selection,
              snapshot,
              expectedRevision,
              operationId: unique("confirm-document"),
            }) as const;
          const release = ({ view }: typeof target.remote) =>
            requireConfig(
              view.releases.find(
                ({ projectId, id }) => projectId === target.projectId && id === target.releaseId,
              ),
              "定版夹具的 Release",
            );
          const { originalText, documentVersion } = getProposal(target.remote, target);
          expect(documentVersion).toBeUndefined();
          expect(getProposal(redEmpty, target).documentVersion).toBeUndefined();
          // 无定版依据时交接只携带目录；此时尚未生成草稿，草稿排除由下方 V2 交接断言。
          expect(getProposal(redEmpty, target).irDocument).toBeUndefined();
          expect(getProposal(redEmpty, target).basis).toBeUndefined();
          expect((await developer.read({ ...selection, discussionPhase: "solution" })).session).toBeUndefined();
          const withoutBasis = await check(tester);
          expect(withoutBasis.issues).toContainEqual({
            kind: "invalid",
            path: requirementsPath,
            reason: expect.stringContaining("尚未收到正式需求依据"),
          });
          await expectBusinessRejection(tester.command(action(withoutBasis.snapshot, redEmpty.view.revision), selection));
          expect(getMaterials(redEmpty, target).filter(({ kind }) => kind === "ir")).toEqual([]);
          await expect(check(business)).rejects.toThrow();
          await expect(check(redBusiness)).rejects.toThrow();
          const emptyCheck = await check(yellowTester);
          expect(emptyCheck).toMatchObject({ scope: "requirements", fileCount: 0 });
          expect(emptyCheck.issues).toEqual([
            expect.objectContaining({
              kind: "missing",
              path: requirementsPath,
            }),
          ]);
          await expectBusinessRejection(
            yellowTester.command(
              action(emptyCheck.snapshot, target.remote.view.revision),
              selection,
            ),
          );

          const yellowV1 = await completeBusinessMaterial(business, target);
          const firstSave = getProposal(yellowV1, target).irDocument;
          expect(firstSave).toMatchObject({ version: 1, updatedAt: expect.any(String) });
          expect(Number.isFinite(Date.parse(firstSave!.updatedAt!))).toBe(true);
          const initialYellowCheck = await check(yellowTester);
          expect(initialYellowCheck).toMatchObject({
            scope: "requirements",
            version: 1,
            fileCount: 1,
            issues: [],
          });
          const confirm = async (actor: STClient, latest: typeof target.remote) => {
            const requested = action((await check(actor)).snapshot, latest.view.revision);
            const result = await actor.command(requested, selection);
            expect(result.receipt).toMatchObject({
              status: "completed",
              irId: target.irId,
              actorEmployeeId: actor.identity.employeeId,
            });
            expect(await actor.command(requested, selection)).toEqual(result);
            return requested;
          };
          // 草稿不参与交接；先真实定版，再核对红区收到的路径、时间和正文。
          const v1Addition = "## 验收补充\n下载错误后可重试，原始需求保持原样。";
          await discuss(business, target, v1Addition);
          const yellowLatest = await yellowTester.read(selection);
          // 在各区定版前检查同版编辑的过期快照；定版后禁止重复确认是另一条规则。
          const checkDraft = async (
            scope: "requirements" | "solution", ordinary: STClient, author: STClient,
            latest: typeof target.remote, initial: typeof initialYellowCheck, baseline: typeof target.remote,
          ) => {
            const group = getProposal(latest, target);
            expect(group.documentVersion).toEqual({ number: 1 });
            expect(group.documentHistory).toEqual([]);
            expect(group.documentReviews).toEqual([]);
            const files = getMaterials(latest, target);
            expect(files.find(({ kind }) => kind === "ir")?.content).toContain(v1Addition);
            expect(latest.view.revision).toBeGreaterThan(baseline.view.revision);
            await expect(
              author.command(action(initial.snapshot, baseline.view.revision), selection),
            ).rejects.toThrow("文档已变化");
            const validation = await check(author);
            expect(validation).toEqual({
              snapshot: expect.any(String),
              scope,
              files: expect.arrayContaining(
                files.map(({ path, sha256, size }) => ({ path, sha256, size })),
              ),
              version: 1,
              fileCount: files.length,
              issues: [],
            });
            await expectBusinessRejection(
              ordinary.command(action(validation.snapshot, latest.view.revision), selection),
              "此操作需要当前项目的开发或测试角色。",
            );
            expect((await author.read(selection)).view.revision).toBe(latest.view.revision);
          };
          await checkDraft("requirements", business, yellowTester, yellowLatest, initialYellowCheck, target.remote);
          const yellowV1Action = await confirm(yellowTester, yellowLatest);
          const yellowSaved = await business.read(selection);
          const v1Body = confirmedRequirementBodies(yellowSaved.view, target.projectId).get(
            target.irId,
          )!;
          expect(v1Body).toMatchObject({
            path: requirementsPath,
            version: 1,
            lastConfirmedVersion: 1,
            updatedAt: expect.any(String),
          });
          expect(Number.isFinite(Date.parse(v1Body!.updatedAt))).toBe(true);
          expect(v1Body!.content).toContain(v1Addition);
          const imported = await syncRequirementToRed(business, tester, target);
          const basisV1 = getProposal(imported, target).basis!;
          expect(basisV1).toMatchObject({ version: 1, landed: true, requiresAcknowledgement: false });
          expect(getProposal(imported, target)).toMatchObject({ documentPath: requirementsPath });
          expect(getProposal(imported, target).irDocument).toEqual({
            path: requirementsPath,
            version: 1,
            lastConfirmedVersion: 1,
            updatedAt: v1Body!.updatedAt,
          });
          expect(getMaterials(imported, target).find(({ kind }) => kind === "ir")?.content).toBe(
            v1Body!.content,
          );
          const beforeSolution = await check(tester);
          expect(beforeSolution).toMatchObject({
            scope: "solution",
            version: 1,
            fileCount: 1,
            issues: [{ kind: "missing", path: dependencyPath }],
          });
          const redV1 = await completeSolutionMaterial(developer, target);
          expect(getMaterials(redV1, target).length).toBeGreaterThan(
            getMaterials(yellowV1, target).length,
          );
          const initialRedCheck = await check(tester);
          expect(initialRedCheck.issues).toEqual([]);
          const redLatest = await syncRequirementToRed(business, tester, target);
          await checkDraft("solution", redBusiness, tester, redLatest, beforeSolution, redEmpty);
          const redAfterYellow = await syncRequirementToRed(business, tester, target);
          expect(getProposal(redAfterYellow, target).documentVersion).toEqual({ number: 1 });
          expect(getProposal(redAfterYellow, target).irDocument).toMatchObject({
            version: 1,
            lastConfirmedVersion: 1,
          });
          const redAction = await confirm(tester, redAfterYellow);
          const redSaved = await redBusiness.read(selection);
          expect(getProposal(await business.read(selection), target)).toEqual(
            getProposal(yellowSaved, target),
          );

          // 已有定版后再改草稿：交接仍携带 V1，红区既有正文与 SR 方案不改。
          const v2Addition = "## 新增验收\n高亮区分空数据和请求失败。";
          await discuss(business, target, v2Addition);
          const yellowV2 = await business.read(selection);
          const redDraft = await syncRequirementToRed(business, developer, target);
          const yellowDraft = getProposal(yellowV2, target);
          expect(yellowDraft.documentVersion).toEqual({ number: 2 });
          expect(yellowDraft.irDocument).toMatchObject({ version: 2, lastConfirmedVersion: 1 });
          expect(yellowDraft.documentHistory).toHaveLength(1);
          expect(getMaterials(yellowV2, target).find(({ kind }) => kind === "ir")?.content).toContain(
            v2Addition,
          );
          expect(getProposal(redDraft, target).irDocument).toMatchObject({
            version: 1,
            lastConfirmedVersion: 1,
          });
          expect(getMaterials(redDraft, target).find(({ kind }) => kind === "ir")?.content).toBe(
            v1Body!.content,
          );
          expect(getMaterials(redDraft, target).filter(({ kind }) => kind !== "ir")).toEqual(
            getMaterials(redSaved, target).filter(({ kind }) => kind !== "ir"),
          );

          // 更新定版后才把 V2 正文交给红区，并保留既有 SR 方案。
          await confirm(yellowTester, yellowV2);
          const yellowCurrent = await business.read(selection);
          const redV2 = await syncRequirementToRed(business, developer, target);
          const basisV2 = getProposal(redV2, target).basis!;
          expect(basisV2).toMatchObject({ version: 2, landed: true, requiresAcknowledgement: true });
          expect(basisV2.id).not.toBe(basisV1.id);
          await expect(tester.command(action(initialRedCheck.snapshot, redV2.view.revision), selection))
            .rejects.toThrow("文档已变化");
          const unread = await check(tester);
          expect(unread.issues).toContainEqual({
            kind: "invalid",
            path: requirementsPath,
            reason: expect.stringContaining("核对后再定版"),
          });
          const ack = { ...selection, basisId: basisV2.id, operationId: unique("acknowledge-basis") };
          await expect(tester.call("proposals.acknowledgeBasis", [ack])).rejects.toThrow("只有开发成员");
          await expect(developer.call("proposals.acknowledgeBasis", [{
            ...ack, basisId: basisV1.id,
          }])).rejects.toThrow("正式需求依据已变化");
          const acknowledged = await developer.call("proposals.acknowledgeBasis", [ack]);
          expect(acknowledged).toMatchObject({
            id: basisV2.id,
            requiresAcknowledgement: false,
            acknowledgedBy: fixtureEmployeeNumber(developer.identity.employeeId),
            acknowledgedAt: expect.any(Number),
          });
          expect(await developer.call("proposals.acknowledgeBasis", [ack])).toEqual(acknowledged);
          const confirmedBasis = await syncRequirementToRed(business, developer, target);
          expect(getProposal(confirmedBasis, target).basis).toEqual(acknowledged);
          await confirm(developer, confirmedBasis);
          const redCurrent = await redBusiness.read(selection);
          expect(getProposal(redCurrent, target).documentVersion?.basis).toEqual(acknowledged);
          expect(getProposal(redCurrent, target).documentHistory[0]?.basis).toEqual(basisV1);
          for (const [reader, nextAuthor, saved, latest, current, previous, expectedEmployee] of [
            [
              business,
              yellowTester,
              yellowSaved,
              yellowLatest,
              yellowCurrent,
              yellowV1Action,
              yellowTester.identity.employeeId,
            ],
            [
              redBusiness,
              developer,
              redSaved,
              redLatest,
              redCurrent,
              redAction,
              developer.identity.employeeId,
            ],
          ] as const) {
            const initialRelease = release(latest);
            expect(initialRelease.requirementCount).toBeGreaterThan(0);
            expect(release(saved)).toEqual({
              ...initialRelease,
              // 红区收到黄区定版时即计入，不因方案定版重复计数。
              confirmedRequirementCount: initialRelease.confirmedRequirementCount + (reader === business ? 1 : 0),
            });
            // V2 草稿不撤销「曾定版」，同一 IR 仍只计一次。
            expect(release(current)).toEqual(release(saved));
            const locked = getProposal(saved, target);
            const confirmation = locked.documentVersion?.confirmation;
            expect(locked.documentVersion).toMatchObject({
              number: 1,
              confirmation: {
                employeeId: tester.identity.employeeId,
                confirmedAt: expect.any(String),
              },
            });
            expect(Number.isFinite(Date.parse(confirmation!.confirmedAt))).toBe(true);
            expect(locked.irDocument).toMatchObject({ version: 1, lastConfirmedVersion: 1 });
            expect(locked.documentHistory).toEqual([]);
            expect(locked.documentReviews).toEqual([]);
            const files = getMaterials(saved, target);
            expect(files).toEqual(getMaterials(latest, target));
            const srs = saved.view.srs.filter(
              ({ projectId, irId }) => projectId === target.projectId && irId === target.irId,
            );

            const v2 = getProposal(current, target);
            expect(v2.documentVersion).toMatchObject({ number: 2 });
            expect(v2.irDocument).toMatchObject({ version: 2, lastConfirmedVersion: 2 });
            expect(Date.parse(v2.irDocument!.updatedAt!)).toBeGreaterThan(
              Date.parse(confirmation!.confirmedAt),
            );
            expect(v2.documentHistory).toHaveLength(1);
            expect(v2.documentHistory[0]).toMatchObject({
              number: 1,
              confirmation,
              materials: expect.arrayContaining(files),
              srs: expect.arrayContaining(srs),
            });
            expect(v2.documentHistory[0]?.materials).toHaveLength(files.length);
            expect(v2.documentHistory[0]?.srs).toHaveLength(srs.length);
            expect(
              getMaterials(current, target).find(({ kind }) => kind === "ir")?.content,
            ).toContain(v2Addition);
            expect(getMaterials(current, target).filter(({ kind }) => kind !== "ir")).toEqual(
              files.filter(({ kind }) => kind !== "ir"),
            );
            await expect(
              nextAuthor.command(action(previous.snapshot, current.view.revision), selection),
            ).rejects.toThrow("当前版本已定版");
            expect(getProposal(await nextAuthor.read(selection), target).documentVersion).toMatchObject({
              number: 2,
            });
            expect((await check(nextAuthor)).issues).toEqual([]);
            const reread = getProposal(await reader.read(selection), target);
            expect(reread.documentVersion).toMatchObject({
              number: 2,
              confirmation: {
                employeeId: expectedEmployee,
                confirmedAt: expect.any(String),
              },
            });
            expect(reread.originalText).toBe(originalText);
            expect(reread.documentHistory).toEqual(v2.documentHistory);
          }
        } catch (error) {
          failures.push(error);
        } finally {
          for (const revoke of revocations.reverse()) {
            try {
              await revoke();
            } catch (error) {
              failures.push(error);
            }
          }
          for (const result of await Promise.allSettled(actors.map((actor) => actor.close()))) {
            if (result.status === "rejected") failures.push(result.reason);
          }
        }
        if (failures.length === 1) throw failures[0];
        if (failures.length > 1)
          throw new AggregateError(failures, "ST 定版断言、角色回收或连接关闭失败");
      });
    },
    config.timeoutMs,
  );

  it(
    "reports missing Yellow requirements and missing and invalid Red solution files without altering V1",
    async () => {
      await withClient(async (client) => {
        const project = await requireTestProject(client);
        requireConfig(project.workDirectory, "缺失与无效材料验收要求服务端与 ST 共享工作目录");
        const target = await takeRequirement(client, { projectId: project.id });
        const selection = proposalSelection(target);
        const [admin, redAdmin] = await Promise.all([
          connectST("g00000000"),
          connectRedST("g00000000"),
        ]);
        try {
          {
            const configured = requireConfig(
              (await client.read({ projectId: target.projectId })).view.projects.find(
                ({ id }) => id === target.projectId,
              ),
              "公开配置中的测试项目",
            );
            const workDirectory = requireConfig(
              configured.workDirectory,
              "缺失与无效材料验收的隔离工作目录",
            );
            const isolatedRoot = requireConfig(
              config.workDirectoryRoot,
              "ST 隔离工作目录根",
            ).replace(/[\\/]+$/u, "");
            const relativeWorkDirectory = workDirectory.slice(isolatedRoot.length);
            expect(
              relativeWorkDirectory.length > 0 &&
                (relativeWorkDirectory.startsWith("/") || relativeWorkDirectory.startsWith("\\")),
              "缺失与无效材料验收只能在隔离测试工作目录内移除文件",
            ).toBe(true);
            await configureRedStorage(redAdmin, target);
            const removeRequirementsFile = async (documentPath: string) => {
              const expectedPath = aireqMaterialPath(target.irId, "requirements.md");
              expect(documentPath, "缺失与无效材料验收只移除当前 IR 的需求正文").toBe(expectedPath);
              const file = join(workDirectory, ...expectedPath.split("/"));
              expect(dirname(file), "缺失与无效材料验收只能移除隔离目录下当前 IR 的需求正文").toBe(
                join(workDirectory, "docs", "areq", target.irId),
              );
              expect(basename(file), "缺失与无效材料验收只能移除 requirements.md").toBe(
                "requirements.md",
              );
              await rm(file);
            };

            const saved = await completeBusinessMaterial(client, target);
            const { documentPath } = getProposal(saved, target);
            await removeRequirementsFile(documentPath);
            const empty = await client.read(selection);
            expect(getMaterials(empty, target)).toEqual([]);
            // 文件是最新版的唯一来源；没有材料且没有确认历史时不存在当前版本。
            expect(getProposal(empty, target).documentVersion).toBeUndefined();
            const verifyRejectedConfirmation = async (
              actor: STClient,
              before: typeof empty,
              scope: "requirements" | "solution",
              version: number | undefined,
              issues: unknown[],
            ) => {
              const validation = await actor.call("validateDocumentVersion", [selection]);
              expect(validation.scope).toBe(scope);
              expect(validation.version).toBe(version);
              expect(validation.issues).toHaveLength(issues.length);
              expect(validation.issues).toEqual(expect.arrayContaining(issues));
              const rejected = await actor.command(
                { type: "confirmDocumentVersion", ...selection, snapshot: validation.snapshot },
                selection,
              );
              expect(rejected.receipt.status).toBe("failed");
              expect(rejected.documentValidation).toEqual(validation);
              const unchanged = await actor.read(selection);
              expect(unchanged.view.revision).toBe(before.view.revision);
              expect(getProposal(unchanged, target).documentVersion).toEqual(
                version === undefined ? undefined : { number: version },
              );
              expect(getMaterials(unchanged, target)).toEqual(getMaterials(before, target));
            };
            await verifyRejectedConfirmation(admin, empty, "requirements", undefined, [
              expect.objectContaining({ kind: "missing", path: documentPath }),
            ]);
            await completeBusinessMaterial(client, target);
            // 草稿不参与交接；本例要让红区收到正文，必须先有黄区真实定版。
            const v1Validation = await admin.call("validateDocumentVersion", [selection]);
            expect(v1Validation).toMatchObject({ scope: "requirements", version: 1, issues: [] });
            const v1Confirmation = await admin.command(
              { type: "confirmDocumentVersion", ...selection, snapshot: v1Validation.snapshot },
              selection,
            );
            expect(v1Confirmation.receipt.status).toBe("completed");
            const imported = await syncRequirementToRed(client, redAdmin, target);
            const dependencyPath = aireqMaterialPath(target.irId, "sr-dependencies.json");
            await verifyRejectedConfirmation(redAdmin, imported, "solution", 1, [
              expect.objectContaining({ kind: "missing", path: dependencyPath }),
            ]);
            const withSolution = await completeSolutionMaterial(redAdmin, target);
            const materials = getMaterials(withSolution, target);
            await discuss(
              redAdmin,
              target,
              `请仅将 ${dependencyPath} 覆写为原样的 {}，作为定版检查的无效依赖清单。`,
              "solution",
            );
            await removeRequirementsFile(documentPath);
            const before = await syncRequirementToRed(client, redAdmin, target);
            expect(getMaterials(await client.read(selection), target)).toEqual([]);
            expect(getMaterials(before, target).find(({ kind }) => kind === "ir")).toEqual(
              materials.find(({ kind }) => kind === "ir"),
            );
            await verifyRejectedConfirmation(redAdmin, before, "solution", 1, [
              {
                kind: "invalid",
                path: dependencyPath,
                reason: expect.stringContaining("覆盖本 IR 的全部 SR"),
              },
            ]);

            await completeBusinessMaterial(client, target);
            const restoredYellow = await admin.call("validateDocumentVersion", [selection]);
            // 定版后又生成草稿：当前版本高于定版快照，但草稿不参与交接。
            expect(restoredYellow).toMatchObject({ scope: "requirements", issues: [] });
            expect(restoredYellow.version).toBeGreaterThan(1);
            await syncRequirementToRed(client, redAdmin, target);
            await completeSolutionMaterial(redAdmin, target);
            expect(await redAdmin.call("validateDocumentVersion", [selection])).toMatchObject({
              scope: "solution",
              version: 1,
              issues: [],
            });
          }
        } finally {
          await Promise.all([admin.close(), redAdmin.close()]);
        }
      });
    },
    config.timeoutMs,
  );
});
