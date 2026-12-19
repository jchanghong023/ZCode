import { join } from "node:path";
import { expect, it, type Mock } from "vitest";
import type { SkillSummary } from "@zcode/shared";
import type { AIReqNativeBridge } from "../../../packages/server/src/aireq/contract.js";
import { workspaceKeyOf } from "../../../packages/server/src/native/runtime.js";
import { SkillCatalogueUnavailable } from "../../../packages/server/src/production/omp-errors.js";
import { createTuiHarness, fakeSnapshot, tuiSummary } from "../server-history/harness.js";
import { createHarness, makeSession, type EngineSpies } from "../server-native/helpers.js";

function discovery(engine: EngineSpies) {
  return engine.skills as unknown as Mock<(directory: string) => Promise<SkillSummary[]>>;
}

function skill(name: string, description: string, root: string, pluginName?: string): SkillSummary {
  return {
    id: `${pluginName ?? "workspace"}:${name}`,
    name,
    description,
    body: "Skill instructions are not reference metadata.",
    path: join(root, name, "SKILL.md"),
    scope: pluginName ? "plugin" : "workspace",
    enabled: true,
    ...(pluginName && { pluginName }),
  };
}

it("leaves a new chat’s local team command visible when the workspace skill catalogue is unavailable", async ({
  onTestFinished,
}) => {
  const harness = createHarness();
  onTestFinished(harness.cleanup);
  const readSkills = discovery(harness.engine);
  readSkills.mockRejectedValueOnce(new SkillCatalogueUnavailable(new Error("discovery failed")));
  await expect(
    harness.service.getConversationCommandCatalog(harness.workspace),
  ).resolves.toMatchObject({
    commands: [{ name: "team", source: "builtin" }],
  });

  const lint = skill("lint", "检查格式", harness.root, "tooling");
  readSkills.mockResolvedValue([lint]);
  await expect(
    harness.service.getConversationCommandCatalog(harness.workspace),
  ).resolves.toMatchObject({
    commands: [
      { name: "team", source: "builtin" },
      { name: "skill:lint", description: "检查格式", source: "skill" },
    ],
  });
  await expect(harness.service.getSkillReferenceCatalog(harness.workspace)).resolves.toEqual({
    authority: "workspace",
    skills: [
      {
        id: lint.id,
        name: "lint",
        description: "检查格式",
        path: lint.path,
        scope: "plugin",
        pluginName: "tooling",
      },
    ],
  });
  readSkills.mockRejectedValueOnce(new Error("unexpected transport failure"));
  await expect(harness.service.getConversationCommandCatalog(harness.workspace)).rejects.toThrow(
    "unexpected transport failure",
  );
});

it("recovers an unavailable imported-session catalogue once, then retains the frozen skill definitions across restart", async ({
  onTestFinished,
}) => {
  const harness = createTuiHarness();
  onTestFinished(harness.cleanup);
  const sessionId = "tui-catalogue";
  const nativeId = "catalogue-journal";
  const imported = fakeSnapshot({ tuiRoot: harness.tuiRoot, nativeId });
  harness.summaries.push(
    tuiSummary({ sessionId, nativeId, directory: harness.root, file: imported.source.file! }),
  );
  harness.snapshots.set(sessionId, imported);
  await harness.service.listRecentChatSessions();
  const workspacePath = harness.root;
  const target = { workspacePath, workspaceIdentity: workspaceKeyOf({ workspacePath }), sessionId };
  const readSkills = discovery(harness.engine);
  readSkills.mockRejectedValue(new SkillCatalogueUnavailable(new Error("discovery failed")));
  const names = async () =>
    (await harness.service.getConversationCommandCatalog(target)).commands.map(({ name }) => name);
  await expect(names()).resolves.toEqual(["session", "rename", "team"]);

  const format = skill("format", "冻结的格式说明", harness.root);
  const review = skill("review", "评审说明", harness.root);
  readSkills.mockResolvedValue([format, review]);
  await expect(names()).resolves.toEqual([
    "session",
    "rename",
    "team",
    "skill:format",
    "skill:review",
  ]);

  harness.reopen();
  readSkills.mockResolvedValue([
    { ...format, description: "修改后的格式说明" },
    skill("new", "新技能不应进入旧会话", harness.root),
  ]);
  const catalog = await harness.service.getConversationCommandCatalog(target);
  expect(catalog.commands.filter(({ source }) => source === "skill")).toEqual([
    { name: "skill:format", description: "冻结的格式说明", source: "skill" },
  ]);
  const refs = await harness.service.getSkillReferenceCatalog(target);
  expect(refs.authority).toBe("session");
  expect(refs.skills.map(({ name, description }) => [name, description])).toEqual([
    ["format", "冻结的格式说明"],
    ["review", "评审说明"],
  ]);

  readSkills.mockRejectedValue(
    new SkillCatalogueUnavailable(new Error("transient discovery failure")),
  );
  await expect(names()).resolves.toEqual(["session", "rename", "team"]);
  readSkills.mockResolvedValue([review]);
  await expect(names()).resolves.toEqual(["session", "rename", "team", "skill:review"]);
});

it("prefers the discussion’s native command for a duplicate name and withholds results if access is revoked mid-read", async ({
  onTestFinished,
}) => {
  const harness = createHarness("aireq");
  onTestFinished(harness.cleanup);
  const { business } = harness.service as unknown as { business: AIReqNativeBridge };
  const directory = join(harness.root, "discussion");
  const session = makeSession(harness.workspace, {
    skills: [
      skill("review", "发布时冻结", harness.root),
      skill("format", "发布的格式技能", harness.root),
    ],
  });
  harness.runtime.sessions.set(session.sessionId, session);
  let readable = true;
  business.getDiscussionSkillDirectory = () => directory;
  business.captureNativeReadPermission = () => () => readable;
  const readSkills = discovery(harness.engine);
  readSkills.mockResolvedValue([skill("review", "原生目录的评审技能", directory)]);
  const target = { ...harness.workspace, sessionId: session.sessionId };

  const catalog = await harness.service.getConversationCommandCatalog(target);
  expect(catalog.commands.map(({ name }) => name)).toEqual([
    "session",
    "rename",
    "skill:review",
    "skill:format",
  ]);
  expect(catalog.commands.filter(({ source }) => source === "skill")).toEqual([
    { name: "skill:review", description: "原生目录的评审技能", source: "skill" },
    { name: "skill:format", description: "发布的格式技能", source: "skill" },
  ]);
  expect(readSkills).toHaveBeenCalledWith(directory);

  const pending = Promise.withResolvers<SkillSummary[]>();
  const entered = Promise.withResolvers<void>();
  readSkills.mockImplementationOnce(() => {
    entered.resolve();
    return pending.promise;
  });
  const read = expect(harness.service.getConversationCommandCatalog(target)).rejects.toThrow(
    /会话不存在或当前无法访问/,
  );
  await entered.promise;
  readable = false;
  pending.resolve([skill("restricted", "不能再读取", directory)]);
  await read;
});
