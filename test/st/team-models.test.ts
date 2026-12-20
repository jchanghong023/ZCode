import { execFile } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { AIREQ_ROLE_ADMINISTRATOR, type AIReqTeamModelsInput } from "@zcode/services/aireq";
import { expect, it } from "vitest";
import { connectSTAt, unique, waitUntil } from "./client.js";
import { withManagedStSessionHost } from "./launcher/backend.js";
import { openNative, requireAccepted } from "./native.js";
import { getProposal, reviewDocuments, reviewInvocation } from "./proposal-flow.js";

const sdkFixture = fileURLToPath(new URL("./free-discussion-sdk.ts", import.meta.url));
const nativeWriter = fileURLToPath(new URL("./team-models-sdk.ts", import.meta.url));
const execute = promisify(execFile);
const secondAdministrator = "s00000003";
const providerId = "vidaimock-e2e";
const alternateProvider = "vidaimock-e2e-alternate";

it("writes real OMP provider switches and role defaults, without replay or replacing a running review", async () => {
  await withManagedStSessionHost("aireq", sdkFixture, async ({ restart, workspace, sdkEnv }) => {
    const startup = { appendAdmins: [secondAdministrator] };
    const { origin } = await restart(startup);
    const [admin, rival, member] = await Promise.all([
      connectSTAt(origin, AIREQ_ROLE_ADMINISTRATOR),
      connectSTAt(origin, secondAdministrator),
      connectSTAt(origin, "s00000001"),
    ]);
    const configFile = join(sdkEnv.OMP_CONFIG_ROOT!, "profiles", "glm", "agent", "config.yml");
    const loadConfig = async () =>
      Bun.YAML.parse(await readFile(configFile, "utf8")) as {
        modelRoles: Record<string, string>;
        disabledProviders: string[];
      };
    const slowChange = (revision: string, modelId: string | null): AIReqTeamModelsInput => ({
      revision,
      operationId: unique("team-model"),
      changes: {
        kind: "defaultModel",
        role: "slow",
        selection: modelId ? { providerId, modelId } : null,
      },
    });
    const providerChange = (revision: string, enabled: boolean): AIReqTeamModelsInput => ({
      revision,
      operationId: unique("team-provider"),
      changes: { kind: "provider", providerId: alternateProvider, enabled },
    });
    try {
      const initial = await admin.call("teamModels.read", []);
      expect(initial).toEqual(await rival.call("teamModels.read", []));
      expect(JSON.stringify(initial)).not.toMatch(/not-a-secret|baseUrl|apiKey|headers/);
      expect(initial.roles).toContainEqual({
        role: "slow",
        hasOverride: true,
        model: { providerId, modelId: "zcode-requirements" },
      });
      expect(initial.models).toContainEqual(
        expect.objectContaining({ providerId: alternateProvider, modelId: "zcode-tools" }),
      );
      const write = slowChange(initial.revision, "zcode-tools");
      await expect(member.call("teamModels.read", [])).rejects.toThrow("只有管理员");
      await expect(member.call("teamModels.update", [write])).rejects.toThrow("只有管理员");
      const changed = await admin.call("teamModels.update", [write]);
      expect(changed.revision).not.toBe(initial.revision);
      expect((await loadConfig()).modelRoles.slow).toBe(`${providerId}/zcode-tools`);
      await expect(
        rival.call("teamModels.update", [providerChange(initial.revision, false)]),
      ).rejects.toThrow("团队模型设置已变化");
      const repeated = await admin.call("teamModels.update", [write]);
      expect(repeated.revision).toBe(changed.revision);
      expect(repeated.roles).toEqual(changed.roles);
      expect((await loadConfig()).modelRoles.slow).toBe(`${providerId}/zcode-tools`);
      await expect(
        admin.call("teamModels.update", [
          { ...write, changes: providerChange(changed.revision, false).changes },
        ]),
      ).rejects.toThrow("操作编号不能复用");
      const disabled = await rival.call("teamModels.update", [
        providerChange(changed.revision, false),
      ]);
      expect(disabled.providers).toContainEqual({ id: alternateProvider, enabled: false });
      expect(disabled.models.some(({ providerId }) => providerId === alternateProvider)).toBe(
        false,
      );
      expect((await loadConfig()).disabledProviders).toContain(alternateProvider);
      const enabled = await admin.call("teamModels.update", [
        providerChange(disabled.revision, true),
      ]);
      expect(enabled.providers).toContainEqual({ id: alternateProvider, enabled: true });
      expect(enabled.models).toContainEqual(
        expect.objectContaining({ providerId: alternateProvider, modelId: "zcode-tools" }),
      );
      expect((await loadConfig()).disabledProviders).not.toContain(alternateProvider);

      const projectId = "gmockdev02";
      const irId = "IR20990101000008";
      const target = { projectId, irId };
      const before = await admin.read(target);
      const releaseId = before.view.requirements.find(({ id }) => id === irId)?.releaseId;
      const project = before.view.projects.find(({ id }) => id === projectId);
      if (!releaseId || !project) throw new Error("离线云龙缺少团队模型评审夹具。");
      const proposal = { ...target, releaseId };
      // Use an unseen project cwd so the startup SDK probe cannot cache its pre-seed context.
      const reviewWorkspace = join(workspace, "review");
      const document = join(reviewWorkspace, "docs", "areq", irId, "requirements.md");
      await mkdir(dirname(document), { recursive: true });
      await Promise.all([
        writeFile(document, "# AIReq E2E review project material\n\n核对版图路径的验收条件。\n"),
        writeFile(
          join(reviewWorkspace, "AGENTS.md"),
          "# 项目评审规则\n\n评审核对目录中定义的验收条件。AIREQ_E2E_REVIEW_RULE_FROM_AGENTS_MD\n",
        ),
      ]);
      await admin.call("projects.saveRepository", [
        {
          projectId,
          repositoryUrl: "",
          defaultBranch: "",
          workDirectory: reviewWorkspace,
          expectedRevision: project.revision,
          operationId: unique("team-model-project"),
        },
      ]);
      const discussion = await openNative(
        member,
        await member.read({ ...target, discussionPhase: "requirements" }),
      );
      try {
        const operationId = unique("review-before-default-update");
        const result = await member.command(
          { type: "reviewDocuments", ...target, agent: "requirements", operationId },
          target,
        );
        expect(result.receipt.status, result.receipt.error).not.toBe("failed");
        await waitUntil("VidaiMock review in flight", discussion.snapshot, ({ rows }) =>
          rows.window.some(
            (row) =>
              row.kind === "subagent" &&
              row.subagentType === "aireq-document-review" &&
              row.status === "running",
          ),
        );
        const next = await rival.call("teamModels.update", [
          slowChange(enabled.revision, "zcode-agent"),
        ]);
        expect(next.roles).toContainEqual({
          role: "slow",
          hasOverride: true,
          model: { providerId, modelId: "zcode-agent" },
        });
        const firstResult = await waitUntil(
          "original model completes review",
          () => member.read(target),
          (value) =>
            getProposal(value, proposal).documentReviews.some(
              ({ status }) => status === "completed",
            ),
        );
        const [first] = getProposal(firstResult, proposal).documentReviews;
        expect(first?.report).toBe("独立评审已收到项目 AGENTS.md。");
        expect((await reviewInvocation(member, proposal, first!)).model).toContain("zcode-tools");
        const { review: second } = await reviewDocuments(member, proposal, "requirements");
        expect((await reviewInvocation(member, proposal, second)).model).toContain("zcode-agent");
        const restored = await admin.call("teamModels.update", [slowChange(next.revision, null)]);
        expect(restored.roles).toContainEqual(
          expect.objectContaining({ role: "slow", hasOverride: false }),
        );
        expect((await loadConfig()).modelRoles.slow).toBeUndefined();
      } finally {
        await discussion.close();
      }
      const bound = await openNative(member, await member.read(target));
      try {
        requireAccepted(await bound.send("sendText", { text: "核对原有讨论的模型选择。" }));
        expect(await bound.waitIdle()).toMatchObject({
          control: { phase: "completedSuccess" },
          usage: { activeModel: { modelId: "zcode-chat" } },
        });
        await execute(process.execPath, ["--no-env-file", nativeWriter, workspace], {
          env: sdkEnv,
          windowsHide: true,
          timeout: 15_000,
        });
        // This host stays up while another process changes the same native profile.
        const next = await openNative(
          member,
          await member.read({ projectId, irId: "IR20990101000010" }),
        );
        try {
          requireAccepted(await next.send("sendText", { text: "核对新讨论的模型选择。" }));
          expect(await next.waitIdle()).toMatchObject({
            control: { phase: "completedSuccess" },
            usage: { activeModel: { modelId: "zcode-agent" } },
          });
          requireAccepted(await bound.send("sendText", { text: "再次核对原有讨论的模型选择。" }));
          expect(await bound.waitIdle()).toMatchObject({
            control: { phase: "completedSuccess" },
            usage: { activeModel: { modelId: "zcode-chat" } },
          });
        } finally {
          await next.close();
        }
      } finally {
        await bound.close();
      }
    } finally {
      await Promise.all([admin.close(), rival.close(), member.close()]);
    }
    const restarted = await connectSTAt((await restart(startup)).origin, AIREQ_ROLE_ADMINISTRATOR);
    try {
      expect((await restarted.call("teamModels.read", [])).roles).toContainEqual(
        expect.objectContaining({ role: "slow", hasOverride: false }),
      );
    } finally {
      await restarted.close();
    }
  });
}, 90_000);
