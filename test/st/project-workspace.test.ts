import { mkdir, mkdtemp, readFile, realpath, rm, stat, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { AIREQ_ROLE_ADMINISTRATOR } from "@zcode/services/aireq";
import { connectRedST, connectST, unique, waitUntil } from "./client.js";
import { config, requireConfig } from "./config.js";
import {
  requireTestProject,
  setFreshTestProjectRepository,
  takeRequirement,
  withProjectRepository,
} from "./business.js";
import { readOccupiedRequirements, requirementKey } from "./resources.js";
import {
  completeBusinessMaterial,
  completeSolutionMaterial,
  discuss,
  getMaterials,
  getProposal,
} from "./proposal-flow.js";
import { syncRequirementToRed } from "./zone-transfer.js";

it(
  "publishes Yellow requirements and Red solution files through each project's directory link",
  async () => {
    const [client, red] = await Promise.all([
      connectST(AIREQ_ROLE_ADMINISTRATOR),
      connectRedST(AIREQ_ROLE_ADMINISTRATOR),
    ]);
    try {
      const first = await requireTestProject(client);
      const project =
        first.repositoryUrl && first.workDirectory
          ? first
          : await requireTestProject(client, first.id);
      requireConfig(project.repositoryUrl, "目录软链验收要求项目已有可恢复的仓库配置");
      requireConfig(project.workDirectory, "目录软链验收要求服务端与 ST 共享工作目录");
      const target = await takeRequirement(client, { projectId: project.id });
      await withProjectRepository(client, target.projectId, async (configured) => {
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
          expect(await readFile(requirements, "utf8")).toBe(
            getMaterials(initial, target).find((file) => file.kind === "ir")?.content,
          );
          expect((await stat(irDirectory)).isDirectory()).toBe(true);
          if (!windows) {
            expect((await stat(irDirectory)).mode & 0o005).toBe(0o005);
            expect((await stat(requirements)).mode & 0o004).toBe(0o004);
          }
          // 交接先让红区从公开目录获得项目上下文；只验收公开回执，不等待磁盘材料。
          const handoff = await client.call("proposals.syncToRedZone", []);
          expect(handoff.status).toBe("completed");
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
            await setFreshTestProjectRepository(red, project.id, {
              repositoryUrl: config.repositoryUrl,
              defaultBranch: config.branch,
              workDirectory: redWorkDirectory,
              expectedRevision: redProject.revision,
              operationId: unique("st-red-save-repository"),
            });
          }
          expect(
            (await red.read(target.selection)).view.projects.find(({ id }) => id === project.id),
          ).toMatchObject({ workDirectory: redWorkDirectory });
          // 工作目录就绪后再等待首次正文投递，交接验收与磁盘读取分开。
          await syncRequirementToRed(client, red, target);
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
          await syncRequirementToRed(client, red, target);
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
            expect(await readFile(secondRequirements, "utf8")).toBe(
              getMaterials(generated, second).find((file) => file.kind === "ir")?.content,
            );
            expect(await readFile(requirements, "utf8")).toBe(updated);
          }
          expect(await realpath(link)).toBe(await realpath(sharedDirectory));
        } finally {
          await rm(developer, { recursive: true, force: true });
        }
      });
    } finally {
      await Promise.all([client.close(), red.close()]);
    }
  },
  config.timeoutMs,
);
