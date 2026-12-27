import { join } from "node:path";
import { onTestFinished, expect, it, type Mock } from "bun:test";
import type { SkillSummary } from "@zcode/shared";
import type { AIReqNativeBridge } from "../../../packages/server/src/aireq/contract.js";
import { SkillCatalogueUnavailable } from "../../../packages/server/src/production/omp-errors.js";
import { createDraftSession, createHarness, makeSession, type EngineSpies } from "../server-native/helpers.js";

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

it("restores draft skill commands when the free-discussion catalogue recovers", async () => {
  const harness = createHarness();
  onTestFinished(harness.cleanup);
  const readSkills = discovery(harness.engine);
  readSkills.mockRejectedValueOnce(new SkillCatalogueUnavailable(new Error("discovery failed")));
  await expect(
    harness.service.getConversationCommandCatalog(harness.workspace),
  ).resolves.toMatchObject({
    commands: [],
  });

  const lint = skill("lint", "检查格式", harness.root, "tooling");
  readSkills.mockResolvedValue([lint]);
  await expect(
    harness.service.getConversationCommandCatalog(harness.workspace),
  ).resolves.toMatchObject({
    commands: [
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

it("keeps the skills from a free-discussion draft frozen across restart and filters unavailable commands", async () => {
  const harness = createHarness();
  onTestFinished(harness.cleanup);
  const readSkills = discovery(harness.engine);
  const format = skill("format", "冻结的格式说明", harness.root);
  const review = skill("review", "评审说明", harness.root);
  readSkills.mockResolvedValue([format, review]);
  const sessionId = await createDraftSession(harness);
  const target = { ...harness.workspace, sessionId };
  const names = async () =>
    (await harness.service.getConversationCommandCatalog(target)).commands.map(({ name }) => name);
  await expect(names()).resolves.toEqual(["skill:format", "skill:review"]);

  harness.reopen();
  readSkills.mockResolvedValue([
    { ...format, description: "修改后的格式说明" },
    skill("new", "新技能不应进入旧会话", harness.root),
  ]);
  const catalog = await harness.service.getConversationCommandCatalog(target);
  expect(catalog.commands).toEqual([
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
  await expect(names()).resolves.toEqual([]);
  readSkills.mockResolvedValue([review]);
  await expect(names()).resolves.toEqual(["skill:review"]);
});

it("prefers the discussion’s native command for a duplicate name and withholds results if access is revoked mid-read", async () => {
  const harness = createHarness("aireq");
  onTestFinished(harness.cleanup);
  const { business } = harness.service as unknown as { business: AIReqNativeBridge };
  const directory = join(harness.root, "discussion");
  const session = makeSession(harness.workspace, {
    skills: [skill("review", "创建时冻结", harness.root)],
  });
  harness.runtime.sessions.set(session.sessionId, session);
  let readable = true;
  business.getDiscussionSkillDirectory = () => directory;
  business.getSkillWorkspace = (workspace) => ({
    workspacePath: workspace.workspacePath,
    directory,
  });
  business.captureNativeReadPermission = () => () => readable;
  let publishedSkills = [
    skill("review", "发布时冻结", harness.root),
    skill("format", "发布的格式技能", harness.root),
  ];
  (harness.service as unknown as {
    production: {
      team?: {
        runAsActor(actor: string, operation: () => void): void;
        readSkills(workspacePath: string): SkillSummary[];
      };
    };
  }).production.team = {
    runAsActor: (_actor, operation) => operation(),
    readSkills: () => publishedSkills,
  };
  const readSkills = discovery(harness.engine);
  readSkills.mockResolvedValue([skill("review", "原生目录的评审技能", directory)]);
  const target = { ...harness.workspace, sessionId: session.sessionId };

  const catalog = await harness.service.getConversationCommandCatalog(target);
  expect(catalog.commands).toEqual([
    { name: "skill:review", description: "原生目录的评审技能", source: "skill" },
    { name: "skill:format", description: "发布的格式技能", source: "skill" },
  ]);
  const references = await harness.service.getSkillReferenceCatalog(target);
  expect(references).toEqual({
    authority: "session",
    skills: [
      expect.objectContaining({ name: "review", description: "原生目录的评审技能" }),
      expect.objectContaining({ name: "format", description: "发布的格式技能" }),
    ],
  });
  expect(await harness.service.getSkillReferenceCatalog(harness.workspace)).toEqual({
    authority: "workspace",
    skills: references.skills,
  });
  publishedSkills = [skill("format", "当前格式技能", harness.root)];
  const refreshedReferences = await harness.service.getSkillReferenceCatalog(target);
  expect(
    refreshedReferences.skills.map(({ name, description }) => [name, description]),
  ).toEqual([
    ["review", "原生目录的评审技能"],
    ["format", "当前格式技能"],
  ]);
  expect(await harness.service.getSkillReferenceCatalog(harness.workspace)).toEqual({
    authority: "workspace",
    skills: refreshedReferences.skills,
  });
  expect((await harness.service.getConversationCommandCatalog(target)).commands).toEqual([
    { name: "skill:review", description: "原生目录的评审技能", source: "skill" },
    { name: "skill:format", description: "当前格式技能", source: "skill" },
  ]);
  expect(readSkills).toHaveBeenCalledWith(directory);
  business.getSkillWorkspace = () => undefined;
  await expect(harness.service.getSkillReferenceCatalog(harness.workspace)).rejects.toThrow(
    /会话不存在或当前无法访问/,
  );
  business.getSkillWorkspace = (workspace) => ({
    workspacePath: workspace.workspacePath,
    directory,
  });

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
