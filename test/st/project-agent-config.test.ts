import { describe, expect, it } from "vitest";
import type { AIReqRemoteBootstrap } from "@zcode/services/aireq";
import { USER_INSTRUCTIONS_MAX_BYTES } from "../../packages/shared/src/userInstructions.js";
import { connectST, unique, waitUntil, type STClient } from "./client.js";
import { config, requireConfig } from "./config.js";
import { requireTestProject, takeRequirement } from "./business.js";
import {
  completeBusinessMaterial,
  getMaterials,
  getProposal,
  reviewDocuments,
  reviewInvocation,
} from "./proposal-flow.js";

// Assertions come from section-navigation.md, tools-settings.md,
// connection-identity.md and the public services/aireq contract, not backend samples.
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
    "applies repository configuration atomically with its own CAS revision",
    async () => {
      await usingClient(async (client) => {
        const first = await requireTestProject(client);
        const project =
          first.repositoryUrl && first.workDirectory
            ? first
            : await requireTestProject(client, first.id);
        const repositoryUrl = requireConfig(
          project.repositoryUrl,
          "仓库配置 CAS 要求可回写的专用仓库",
        );
        const workDirectory = requireConfig(
          project.workDirectory,
          "仓库配置 CAS 要求已配置的工作目录",
        );
        const selection = { projectId: project.id };
        const readProject = async () =>
          requireConfig(
            (await client.read(selection)).view.projects.find((item) => item.id === project.id),
            "公开目录中的测试项目",
          );
        const save = {
          projectId: project.id,
          repositoryUrl,
          defaultBranch: unique("st-repository-cas"),
          workDirectory,
          expectedRevision: project.revision,
          operationId: unique("save-project-repository"),
        };
        const changed = {
          ...project,
          defaultBranch: save.defaultBranch,
          revision: project.revision + 1,
        };
        let saved = false;
        try {
          const result = await client.call("projects.saveRepository", [save]);
          saved = true;
          expect(result).toBeNull();
          // 项目名称由云龙持有；本地保存只改变指定项目的配置 revision 和代码入口。
          expect(await readProject()).toEqual(changed);
          // 重试可带旧的或重读后的 CAS 基线；只要设置相同，就不重复提交。
          expect(await client.call("projects.saveRepository", [save])).toBe(result);
          expect(
            await client.call("projects.saveRepository", [
              { ...save, expectedRevision: changed.revision },
            ]),
          ).toBe(result);
          await expect(
            client.call("projects.saveRepository", [
              { ...save, defaultBranch: project.defaultBranch, expectedRevision: changed.revision },
            ]),
          ).rejects.toThrow("操作编号不能复用于不同输入");
          await expect(
            client.call("projects.saveRepository", [
              { ...save, defaultBranch: project.defaultBranch, operationId: unique("stale-save") },
            ]),
          ).rejects.toThrow("项目配置已变化");
          const anotherWrite = { ...save, expectedRevision: changed.revision };
          await expect(
            client.call("projects.saveRepository", [
              {
                ...anotherWrite,
                repositoryUrl: "javascript:invalid-repository",
                operationId: unique("invalid-repository"),
              },
            ]),
          ).rejects.toThrow("请输入 Git 远程仓库地址");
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
            await client.call("projects.saveRepository", [
              {
                ...save,
                defaultBranch: project.defaultBranch,
                expectedRevision: changed.revision,
                operationId: unique("restore-project-repository"),
              },
            ]);
            expect(await readProject()).toEqual({ ...project, revision: changed.revision + 1 });
          }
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
        } finally {
          subscription.dispose();
          await restorePrompts(client, original, owned);
        }
      });
    },
    config.timeoutMs,
  );
});
