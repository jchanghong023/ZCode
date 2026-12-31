import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rename,
  rm,
  rmdir,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "bun:test";
import { AIREQ_ROLE_ADMINISTRATOR, aireqIrRoot, aireqMaterialPath } from "@zcode/services/aireq";
import { connectRedST, connectST, unique, waitUntil, type STClient } from "./client.js";
import { config, requireConfig } from "./config.js";
import { requireTestProject, takeRequirement } from "./business.js";
import { readOccupiedRequirements, requirementKey } from "./resources.js";
import {
  completeBusinessMaterial,
  completeSolutionMaterial,
  discuss,
  getMaterials,
  getProposal,
} from "./proposal-flow.js";
import { requireIsolatedRedZoneSync, syncRequirementToRed } from "./zone-transfer.js";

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

it(
  "publishes Yellow requirements and Red solution files through each project's directory link",
  async () => {
    requireIsolatedRedZoneSync();
    const [client, red] = await Promise.all([
      connectST(AIREQ_ROLE_ADMINISTRATOR),
      connectRedST(AIREQ_ROLE_ADMINISTRATOR),
    ]);
    try {
      const project = await requireTestProject(client);
      requireConfig(project.workDirectory, "目录软链验收要求服务端与 ST 共享工作目录");
      const target = await takeRequirement(client, { projectId: project.id });
      {
        const configured = requireConfig(
          (await client.read({ projectId: target.projectId })).view.projects.find(
            ({ id }) => id === target.projectId,
          ),
          "公开配置中的测试项目",
        );
        const workDirectory = requireConfig(configured.workDirectory, "公开配置中的工作目录");
        expect(configured.name).toBe(project.name);
        const developer = await mkdtemp(join(tmpdir(), "aireq-developer-"));
        try {
          const sharedDirectory = join(workDirectory, "docs", "areq");
          const link = join(developer, "docs", "areq");
          await mkdir(join(developer, "docs"));
          const windows = process.platform === "win32";
          await symlink(sharedDirectory, link, windows ? "junction" : "dir");
          const irDirectory = join(link, target.irId);
          const requirements = join(irDirectory, "requirements.md");
          // IR 已经在云龙目录中，但尚未生成材料；开发端始终使用同一个共享目录链接。
          await expect(stat(requirements)).rejects.toMatchObject({ code: "ENOENT" });
          const initial = await completeBusinessMaterial(client, target);
          expect<string | undefined>(await readFile(requirements, "utf8")).toBe(
            getMaterials(initial, target).find((file) => file.kind === "ir")?.content,
          );
          expect((await stat(irDirectory)).isDirectory()).toBe(true);
          if (!windows) {
            expect((await stat(irDirectory)).mode & 0o005).toBe(0o005);
            expect((await stat(requirements)).mode & 0o004).toBe(0o004);
          }
          // 草稿不交接；首次正文投递前必须显式定版，红区只收定版快照。
          const initialValidation = await client.call("validateDocumentVersion", [target.selection]);
          expect(initialValidation).toMatchObject({ scope: "requirements", version: 1, issues: [] });
          const initialConfirm = await client.command(
            {
              type: "confirmDocumentVersion",
              ...target.selection,
              snapshot: initialValidation.snapshot,
            },
            target.selection,
          );
          expect(initialConfirm.receipt.status).toBe("completed");
          // 交接先让红区从公开目录获得项目上下文；只验收公开回执，不等待磁盘材料。
          const handoff = await client.call("proposals.syncToRedZone", []);
          expect(handoff).toMatchObject({ status: "confirmed", sequence: expect.any(Number) });
          const catalogue = await waitUntil(
            "Red receives the project catalogue",
            () => red.call("projects.refreshSnapshot", [{}]),
            (remote) => remote.view.projects.some(({ id }) => id === project.id),
          );
          const redProject = requireConfig(
            catalogue.view.projects.find(({ id }) => id === project.id),
            "红区项目",
          );
          // 交接只导入项目目录；红区必须通过自己的公开配置选择工作目录。
          expect(redProject.workDirectory).not.toBe(workDirectory);
          const redWorkDirectory =
            redProject.workDirectory ?? join(config.workDirectoryRoot, unique("st-red-project"));
          if (!redProject.workDirectory) {
            const pending = await red.call("handoff.readStatus", []);
            expect(pending).toMatchObject({
              zone: "red", status: "accepted", pendingProjects: expect.arrayContaining([project.id]),
            });
            expect(pending.sequence).toBeGreaterThanOrEqual(handoff.sequence);
            await configureRedRepository(red, project.id, redWorkDirectory, redProject.revision);
          }
          expect(
            (await red.read(target.selection)).view.projects.find(({ id }) => id === project.id),
          ).toMatchObject({ workDirectory: redWorkDirectory });
          // 工作目录就绪后再等待首次正文投递，交接验收与磁盘读取分开。
          const imported = await syncRequirementToRed(client, red, target);
          expect(getProposal(imported, target).basis).toMatchObject({
            version: 1, landed: true, requiresAcknowledgement: false,
          });
          const redSharedDirectory = join(redWorkDirectory, "docs", "areq");
          const redLink = join(developer, "docs", "areq-red");
          await symlink(redSharedDirectory, redLink, windows ? "junction" : "dir");
          const redIrDirectory = join(redLink, target.irId);
          const redRequirements = join(redIrDirectory, "requirements.md");
          expect(await readFile(redRequirements, "utf8")).toBe(
            await readFile(requirements, "utf8"),
          );

          const solution = await completeSolutionMaterial(red, target);
          const [srId] = getProposal(solution, target).srIds;
          const srDirectory = join(redIrDirectory, srId!);
          const requirementsLink = "../requirements.md";
          expect(await readFile(join(srDirectory, "proposal.md"), "utf8")).toContain(
            `](${requirementsLink})`,
          );
          expect(await realpath(join(srDirectory, requirementsLink))).toBe(
            await realpath(redRequirements),
          );
          expect((await stat(join(srDirectory, "spec.md"))).isFile()).toBe(true);
          await expect(stat(join(srDirectory, "specs"))).rejects.toMatchObject({
            code: "ENOENT",
          });
          expect((await stat(join(redIrDirectory, "sr-dependencies.json"))).isFile()).toBe(true);
          await expect(stat(join(irDirectory, "sr-dependencies.json"))).rejects.toMatchObject({
            code: "ENOENT",
          });
          const previous = await readFile(requirements, "utf8");
          const added = unique("补充一个需即时发布的验收条件");
          await discuss(client, target, added);
          const updated = await readFile(requirements, "utf8");
          expect(updated).not.toBe(previous);
          expect(updated).toContain(added);
          // 更新同样显式定版：V2 草稿不投递，定版快照才更新红区正文。
          const updatedValidation = await client.call("validateDocumentVersion", [target.selection]);
          expect(updatedValidation).toMatchObject({ scope: "requirements", issues: [] });
          expect(updatedValidation.version).toBeGreaterThan(1);
          const updatedConfirm = await client.command(
            {
              type: "confirmDocumentVersion",
              ...target.selection,
              snapshot: updatedValidation.snapshot,
            },
            target.selection,
          );
          expect(updatedConfirm.receipt.status).toBe("completed");
          const updatedBasis = await syncRequirementToRed(client, red, target);
          expect(getProposal(updatedBasis, target).basis).toMatchObject({
            version: updatedValidation.version, landed: true, requiresAcknowledgement: true,
          });
          expect(await readFile(redRequirements, "utf8")).toBe(updated);
          expect((await stat(join(srDirectory, "proposal.md"))).isFile()).toBe(true);
          expect(await realpath(redLink)).toBe(await realpath(redSharedDirectory));

          // 仅对另有专用前置的项目验证新增和隔离；不创建或删除云龙 IR。
          const occupied = readOccupiedRequirements();
          if (
            config.fixtures.requirements?.some(
              (row) => row.projectId === target.projectId && !occupied.has(requirementKey(row)),
            )
          ) {
            const second = await takeRequirement(client, { projectId: target.projectId });
            expect(second.irId).not.toBe(target.irId);
            const secondRequirements = join(link, second.irId, "requirements.md");
            await expect(stat(secondRequirements)).rejects.toMatchObject({ code: "ENOENT" });
            const generated = await completeBusinessMaterial(client, second);
            expect<string | undefined>(await readFile(secondRequirements, "utf8")).toBe(
              getMaterials(generated, second).find((file) => file.kind === "ir")?.content,
            );
            expect(await readFile(requirements, "utf8")).toBe(updated);
          }
          expect(await realpath(link)).toBe(await realpath(sharedDirectory));
        } finally {
          await rm(developer, { recursive: true, force: true });
        }
      }
    } finally {
      await Promise.all([client.close(), red.close()]);
    }
  },
  config.timeoutMs,
);

async function withBlockedDirectory(path: string, read: () => Promise<void>) {
  const backup = `${path}.${unique("st-directory-backup")}`;
  await rename(path, backup);
  try {
    await writeFile(path, "not a directory", { flag: "wx" });
    try {
      await read();
    } finally {
      await rm(path);
    }
  } finally {
    await rename(backup, path);
  }
}

it(
  "retries matching material faults and isolates them from other IRs, totals and settings",
  async () => {
    requireIsolatedRedZoneSync();
    const client = await connectST(AIREQ_ROLE_ADMINISTRATOR);
    try {
      const healthy = await takeRequirement(client, {
        configuredProject: true,
        requireSibling: true,
      });
      const blocked = await takeRequirement(client, {
        projectId: healthy.projectId,
        releaseId: healthy.releaseId,
      });
      const other = requireConfig(
        healthy.remote.view.projects.find(({ id }) => id !== healthy.projectId),
        "材料故障隔离需要第二个只读项目",
      );
      {
        const configured = requireConfig(
          (await client.read({ projectId: healthy.projectId })).view.projects.find(
            ({ id }) => id === healthy.projectId,
          ),
          "公开配置中的测试项目",
        );
        const workDirectory = requireConfig(configured.workDirectory, "项目工作目录");
        const documents = join(workDirectory, "docs", "areq");
        const healthyPath = join(documents, healthy.irId);
        const blockedPath = join(documents, blocked.irId);
        const healthyFile = join(healthyPath, "requirements.md");
        const body = "# 项目材料\n\n保留相邻 IR 的需求正文。\n";
        const confirm = (target: typeof healthy, snapshot: string) =>
          client.command(
            { type: "confirmDocumentVersion", ...target.selection, snapshot },
            target.selection,
          );
        const healthyCreated = await mkdir(healthyPath, { recursive: true });
        let blockedCreated: string | undefined;
        let wroteHealthyFile = false;
        try {
          blockedCreated = await mkdir(blockedPath, { recursive: true });
          await writeFile(healthyFile, body, { flag: "wx" });
          wroteHealthyFile = true;
          const preflight = await client.call("validateDocumentVersion", [healthy.selection]);
          expect(preflight.issues).toEqual([]);
          expect((await confirm(healthy, preflight.snapshot)).receipt.status).toBe("completed");
          const baseline = await client.read({ projectId: other.id });
          const confirmedBefore = requireConfig(
            baseline.view.projectRequirementCounts?.[healthy.projectId],
            "健康项目已定版统计",
          ).confirmedRequirementCount;
          expect(confirmedBefore).toBeGreaterThan(0);

          const directoryRetry = {
            ...blocked.selection,
            releaseId: blocked.releaseId,
            path: aireqIrRoot(blocked.irId),
            sha256: "",
          };
          const fileRetry = {
            ...directoryRetry,
            path: aireqMaterialPath(blocked.irId, "requirements.md"),
          };
          await withBlockedDirectory(blockedPath, async () => {
            const view = await client.read(healthy.selection);
            expect(getMaterials(view, healthy)).toEqual([
              expect.objectContaining({ content: body, valid: true }),
            ]);
            const { path } = directoryRetry;
            expect(getMaterials(view, blocked)).toEqual([
              expect.objectContaining({
                path,
                sha256: "",
                valid: false,
                error: expect.stringContaining(path),
              }),
            ]);
            expect(await client.call("retryMaterial", [directoryRetry])).toBe(false);
            for (const wrong of [
              { ...directoryRetry, projectId: other.id },
              { ...directoryRetry, releaseId: unique("missing-release") },
              { ...directoryRetry, irId: healthy.irId },
              { ...directoryRetry, sha256: "a".repeat(64) },
              fileRetry,
            ]) {
              await expect(client.call("retryMaterial", [wrong])).rejects.toThrow(
                "材料不属于当前需求版本。",
              );
            }
            const failed = await client.call("validateDocumentVersion", [blocked.selection]);
            expect(failed).toMatchObject({ fileCount: 0, issues: [{ path, kind: "invalid" }] });
            const result = await confirm(blocked, failed.snapshot);
            expect(result).toMatchObject({
              receipt: { status: "failed" },
              documentValidation: failed,
            });
            // 交接取定版快照，不再依赖此时草稿目录可读。
            const transferred = await client.call("proposals.syncToRedZone", []);
            expect(transferred).toMatchObject({ status: "confirmed", sequence: expect.any(Number) });
            expect(transferred.documentCount).toBeGreaterThanOrEqual(confirmedBefore);
          });

          await expect(client.call("retryMaterial", [directoryRetry])).rejects.toThrow(
            "材料不属于当前需求版本。",
          );

          const blockedFile = join(blockedPath, "requirements.md");
          // 用同名目录稳定模拟无法读取字节，不依赖不同平台的文件权限。
          await mkdir(blockedFile);
          try {
            const view = await client.read(blocked.selection);
            expect(getMaterials(view, blocked)).toEqual([
              expect.objectContaining({ path: fileRetry.path, sha256: "", valid: false }),
            ]);
            expect(await client.call("retryMaterial", [fileRetry])).toBe(false);
          } finally {
            await rmdir(blockedFile);
          }

          await writeFile(blockedFile, Buffer.from([0xff]), { flag: "wx" });
          try {
            const [invalid] = getMaterials(await client.read(blocked.selection), blocked);
            expect(invalid).toMatchObject({
              path: fileRetry.path,
              sha256: expect.stringMatching(/^[0-9a-f]{64}$/),
              valid: false,
            });
            await expect(client.call("retryMaterial", [fileRetry])).rejects.toThrow(
              "材料版本已变化，请重新读取当前版本。",
            );
            expect(
              await client.call("retryMaterial", [{ ...fileRetry, sha256: invalid!.sha256 }]),
            ).toBe(false);

            await writeFile(blockedFile, body);
            const [recovered] = getMaterials(await client.read(blocked.selection), blocked);
            expect(recovered).toMatchObject({ path: fileRetry.path, content: body, valid: true });
            await expect(client.call("retryMaterial", [fileRetry])).rejects.toThrow(
              "材料版本已变化，请重新读取当前版本。",
            );
            expect(
              await client.call("retryMaterial", [{ ...fileRetry, sha256: recovered!.sha256 }]),
            ).toBe(true);
          } finally {
            await rm(blockedFile);
          }

          await withBlockedDirectory(documents, async () => {
            const failed = await client.call("validateDocumentVersion", [healthy.selection]);
            expect(failed).toMatchObject({
              fileCount: 0,
              issues: [{ path: "docs/areq", kind: "invalid" }],
            });
            const read = await client.read(healthy.selection);
            expect(getProposal(read, healthy).documentVersion).toBeUndefined();
            expect(getProposal(read, healthy).documentHistory).toEqual([
              expect.objectContaining({ number: 1, confirmation: expect.any(Object) }),
            ]);
            const isolated = await client.read({ projectId: other.id });
            expect(isolated.view.requirements.map(({ id }) => id)).toEqual(
              baseline.view.requirements.map(({ id }) => id),
            );
            // 目录故障不能推断当前版本，但已记录的确认历史仍属于「曾定版」。
            expect(
              isolated.view.projectRequirementCounts?.[healthy.projectId]?.confirmedRequirementCount,
            ).toBe(confirmedBefore);
            expect(isolated.view.projects.find(({ id }) => id === healthy.projectId)).toEqual(
              configured,
            );
            expect((await client.bootstrap()).projects.workspaces[healthy.projectId]).toMatchObject({
              kind: "proposal",
              path: healthy.remote.workspace.path,
            });
          });

          const restored = await client.call("validateDocumentVersion", [healthy.selection]);
          expect(restored).toMatchObject({ version: 1, issues: [] });
          const restoredOther = await client.read({ projectId: other.id });
          expect(
            restoredOther.view.projectRequirementCounts?.[healthy.projectId]?.confirmedRequirementCount,
          ).toBe(confirmedBefore);
        } finally {
          if (wroteHealthyFile) await rm(healthyFile);
          if (healthyCreated) await rmdir(healthyPath);
          if (blockedCreated) await rmdir(blockedPath);
        }
      }
    } finally {
      await client.close();
    }
  },
  config.timeoutMs,
);
