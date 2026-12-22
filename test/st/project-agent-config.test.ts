import { join } from "node:path";
import { describe, expect, it } from "bun:test";
import type { AIReqRemoteBootstrap } from "@zcode/services/aireq";
import { USER_INSTRUCTIONS_MAX_BYTES } from "../../packages/shared/src/userInstructions.js";
import { connectAdminForClient, connectST, unique, waitUntil, type STClient } from "./client.js";
import { config, requireConfig } from "./config.js";
import { requireTestProject, takeRequirement } from "./business.js";
import {
  completeBusinessMaterial,
  getMaterials,
  getProposal,
  reviewDocuments,
  reviewInvocation,
} from "./proposal-flow.js";

// Assertions come from openspec/specs/aireq-section-navigation/spec.md, aireq-tools-settings/spec.md,
// aireq-connection-identity/spec.md and the public services/aireq contract, not backend samples.
async function usingClient(run: (client: STClient) => Promise<void>) {
  const client = await connectST();
  try {
    await run(client);
  } finally {
    await client.close();
  }
}
async function restorePrompts(
  client: STClient,
  original: AIReqRemoteBootstrap["prompts"],
  owned?: AIReqRemoteBootstrap["prompts"],
) {
  if (!owned) return;
  const current = (await client.bootstrap()).prompts;
  if (current.revision !== owned.revision) {
    throw new Error(
      "Agent 指令在 ST 运行期间被其他操作者修改，拒绝覆盖其配置；需人工核对本次变更。",
    );
  }
  expect(current.saved, "同版本指令内容也必须仍是本例写入值").toEqual(owned.saved);
  await client.call("prompts.save", [original.saved, current.revision]);
  expect((await client.bootstrap()).prompts.saved).toEqual(original.saved);
}

describe("ST project and Agent configuration", () => {
  it(
    "applies the yellow-zone working directory atomically with its own CAS revision",
    async () => {
      await usingClient(async (client) => {
        const admin = await connectAdminForClient(client);
        try {
          await admin.bootstrap();
          const project = await requireTestProject(client);
          const originalDirectory = requireConfig(
            project.workDirectory,
            "工作目录 CAS 要求项目已有可回写的工作目录",
          );
          const selection = { projectId: project.id };
          const readProject = async () =>
            requireConfig(
              (await client.read(selection)).view.projects.find((item) => item.id === project.id),
              "公开目录中的测试项目",
            );
          const workDirectory = join(config.workDirectoryRoot, unique("st-repository-cas"));
          const save = {
            projectId: project.id,
            repositoryUrl: "",
            defaultBranch: "",
            workDirectory,
            expectedRevision: project.revision,
            operationId: unique("save-project-repository"),
          };
          const changed = { ...project, workDirectory, revision: project.revision + 1 };
          let saved = false;
          try {
            const result = await admin.call("projects.saveRepository", [save]);
            saved = true;
            expect(result).toBeNull();
            // 项目名称由云龙持有；黄区保存只改变指定项目的工作目录和配置 revision。
            expect(await readProject()).toEqual(changed);
            // 重试可带旧的或重读后的 CAS 基线；只要设置相同，就不重复提交。
            expect(await admin.call("projects.saveRepository", [save])).toBe(result);
            expect(
              await admin.call("projects.saveRepository", [
                { ...save, expectedRevision: changed.revision },
              ]),
            ).toBe(result);
            await expect(
              admin.call("projects.saveRepository", [
                {
                  ...save,
                  workDirectory: join(config.workDirectoryRoot, unique("st-cas-reuse")),
                  expectedRevision: changed.revision,
                },
              ]),
            ).rejects.toThrow("操作编号不能复用于不同输入");
            await expect(
              admin.call("projects.saveRepository", [
                {
                  ...save,
                  workDirectory: join(config.workDirectoryRoot, unique("st-cas-stale")),
                  operationId: unique("stale-save"),
                },
              ]),
            ).rejects.toThrow("项目配置已变化");
            // 黄区不接受非空仓库字段，不能借工作目录保存覆盖既有仓库配置。
            const anotherWrite = { ...save, expectedRevision: changed.revision };
            await expect(
              admin.call("projects.saveRepository", [
                {
                  ...anotherWrite,
                  repositoryUrl: config.repositoryUrl,
                  defaultBranch: config.branch,
                  operationId: unique("yellow-repository-rejected"),
                },
              ]),
            ).rejects.toThrow("黄区只能修改工作目录");
            await expect(
              client.services.aiReqService.call(client.identity, "projects.saveRepository", [
                { ...anotherWrite, name: unique("forbidden-name"), operationId: unique("rename") },
              ] as never),
            ).rejects.toThrow("操作参数无效");
            expect(await readProject()).toEqual(changed);
          } finally {
            if (saved) {
              // 只按已记录的精确版本和值复原，不能把重读到的其他写入当成本例所有。
              expect(await readProject(), "项目配置被并发修改，拒绝覆盖").toEqual(changed);
              await admin.call("projects.saveRepository", [
                {
                  projectId: project.id,
                  repositoryUrl: "",
                  defaultBranch: "",
                  workDirectory: originalDirectory,
                  expectedRevision: changed.revision,
                  operationId: unique("restore-project-repository"),
                },
              ]);
              expect(await readProject()).toEqual({ ...project, revision: changed.revision + 1 });
            }
          }
        } finally {
          await admin.close();
        }
      });
    },
    config.timeoutMs,
  );

  it(
    "restricts project configuration to the fixed administrator and this project's developers, and rejects non-empty repository fields in yellow zone",
    async () => {
      await usingClient(async (client) => {
        const admin = await connectAdminForClient(client);
        const outsider = await connectST(config.otherEmployeeId);
        try {
          await admin.bootstrap();
          const project = await requireTestProject(client);
          const selection = { projectId: project.id };
          const configured = requireConfig(
            (await admin.read(selection)).view.projects.find((item) => item.id === project.id),
            "公开目录中的测试项目",
          );
          const workDirectory = requireConfig(
            configured.workDirectory,
            "配置权限验收要求项目已有可回写的工作目录",
          );
          const noop = {
            projectId: project.id,
            repositoryUrl: "",
            defaultBranch: "",
            workDirectory,
            expectedRevision: configured.revision,
            operationId: unique("admin-noop-repository"),
          };
          // 固定管理员同配置提交只复用回执，不改变项目状态。
          expect(await admin.call("projects.saveRepository", [noop])).toBeNull();
          // 黄区拒绝非空仓库字段，不覆盖已登记仓库值。
          await expect(
            admin.call("projects.saveRepository", [
              {
                ...noop,
                repositoryUrl: config.repositoryUrl,
                defaultBranch: config.branch,
                operationId: unique("yellow-repository-rejected"),
              },
            ]),
          ).rejects.toThrow("黄区只能修改工作目录");
          // 名单以外的普通用户仍能读取项目配置，但不能写入。
          expect(
            (await outsider.read(selection)).view.projects.find((item) => item.id === project.id),
          ).toEqual(configured);
          await expect(
            outsider.call("projects.saveRepository", [
              { ...noop, operationId: unique("outsider-repository-rejected") },
            ]),
          ).rejects.toThrow("只有开发成员可以执行此操作。");

          // 仅在其他项目持有开发角色，不授权本项目的配置写入。
          const otherId = requireConfig(
            (await admin.read()).view.projects.find((item) => item.id !== project.id)?.id,
            "跨项目权限验收要求目录中还有另一个项目",
          );
          const grant = {
            type: "addProjectRoleMember" as const,
            projectId: otherId,
            employeeId: outsider.identity.employeeId,
            role: "development" as const,
          };
          await admin.command({ ...grant, operationId: unique("cross-project-grant") }, {
            projectId: otherId,
          });
          try {
            await expect(
              outsider.call("projects.saveRepository", [
                { ...noop, operationId: unique("cross-project-repository-rejected") },
              ]),
            ).rejects.toThrow("只有开发成员可以执行此操作。");
          } finally {
            await admin.command(
              {
                ...grant,
                type: "removeProjectRoleMember",
                operationId: unique("cross-project-revoke"),
              },
              { projectId: otherId },
            );
          }
        } finally {
          await Promise.all([admin.close(), outsider.close()]);
        }
      });
    },
    config.timeoutMs,
  );

  it(
    "saves all Agent instructions atomically, counts UTF-8 bytes, rejects stale writes and restores only its own revision",
    async () => {
      await usingClient(async (client) => {
        const initial = await client.bootstrap();
        const original = initial.prompts;
        const role = "requirements-review";
        const before = await takeRequirement(client);
        await completeBusinessMaterial(client, before);
        const { review: historical } = await reviewDocuments(client, before, "requirements");
        const next = { ...original.saved, [role]: unique("追加指令：必须核对验收依据") };
        let owned: AIReqRemoteBootstrap["prompts"] | undefined;
        let notified = false;
        const subscription = client.services.aiReqService.onDidChange((event) => {
          if (event.type === "prompts") notified = true;
        });
        try {
          await client.call("prompts.save", [next, original.revision]);
          owned = { ...original, revision: original.revision + 1, saved: next };
          expect((await client.bootstrap()).prompts).toEqual(owned);
          // 草稿属于浏览器，bootstrap 只返回已保存指令及版本。
          expect(owned).not.toHaveProperty("draft");
          expect(owned.revision).toBeGreaterThan(original.revision);
          await waitUntil(
            "指令保存后的通知与重读",
            () => client.bootstrap(),
            (metadata) => notified && metadata.prompts.revision === owned!.revision,
          );
          await expect(
            client.call("prompts.save", [original.saved, original.revision]),
          ).rejects.toThrow();
          const tooManyUtf8Bytes = "需".repeat(Math.floor(USER_INSTRUCTIONS_MAX_BYTES / 3) + 1);
          expect(new TextEncoder().encode(tooManyUtf8Bytes).length).toBeGreaterThan(
            USER_INSTRUCTIONS_MAX_BYTES,
          );
          await expect(
            client.call("prompts.save", [{ ...next, [role]: tooManyUtf8Bytes }, owned.revision]),
          ).rejects.toThrow();
          await expect(
            client.call("prompts.save", [
              { ...next, [unique("非法角色")]: "不应保存" },
              owned.revision,
            ]),
          ).rejects.toThrow();
          expect((await client.bootstrap()).prompts).toEqual(owned);
          const previousMaterials = getMaterials(await client.read(before.selection), before);
          const { remote, review: current } = await reviewDocuments(client, before, "requirements");
          expect(current.id).not.toBe(historical.id);
          expect(current.version).toBe(historical.version);
          expect(getProposal(remote, before).documentReviews).toEqual(
            expect.arrayContaining([historical, current]),
          );
          expect(getMaterials(remote, before)).toEqual(previousMaterials);
          const currentInvocation = await reviewInvocation(client, before, current);
          const historicalInvocation = await reviewInvocation(client, before, historical);
          expect(currentInvocation.id).not.toBe(historicalInvocation.id);
          expect(currentInvocation.prompt).toContain(
            `"additionalInstructions":${JSON.stringify(next[role])}`,
          );
          expect(historicalInvocation.prompt).toContain(
            `"additionalInstructions":${JSON.stringify(original.saved[role] ?? "")}`,
          );
          // 显式保存空值不回填空指令；只影响随后接纳的评审，已接纳的评审仍用旧指令。
          const emptied = { ...next, [role]: "" };
          await client.call("prompts.save", [emptied, owned!.revision]);
          owned = { ...owned!, revision: owned!.revision + 1, saved: emptied };
          expect((await client.bootstrap()).prompts).toEqual(owned);
          const { review: emptyReview } = await reviewDocuments(client, before, "requirements");
          expect(emptyReview.id).not.toBe(current.id);
          expect(getProposal(await client.read(before.selection), before).documentReviews).toEqual(
            expect.arrayContaining([historical, current, emptyReview]),
          );
          const emptyInvocation = await reviewInvocation(client, before, emptyReview);
          expect(emptyInvocation.prompt).toContain('"additionalInstructions":""');
          expect(historicalInvocation.prompt).toContain(
            `"additionalInstructions":${JSON.stringify(original.saved[role] ?? "")}`,
          );
        } finally {
          subscription.dispose();
          await restorePrompts(client, original, owned);
        }
      });
    },
    config.timeoutMs,
  );
});
