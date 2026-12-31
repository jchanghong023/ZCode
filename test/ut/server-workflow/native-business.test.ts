import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { readProjectSetting, saveProjectRepository } from "../../../packages/server/src/aireq/project-settings.js";
import { restoreMaterial } from "../../../packages/server/src/aireq/document-restore.js";
import { aireqMaterialPath } from "@zcode/services/aireq";
import { afterAll, beforeAll, expect, it } from "bun:test";
import { setOmpDefaultModel } from "../../../packages/server/src/aireq/agent-models.js";
import { withAIReqIdentity } from "../../../packages/server/src/aireq/identity.js";
import { AIReqService } from "../../../packages/server/src/aireq/service.js";
import { sessionRef } from "../../../packages/server/src/aireq/session-refs.js";
import type { RequirementGroup } from "../../../packages/server/src/aireq/workflow-state.js";
import { readWorkflowRevision } from "../../../packages/server/src/aireq/workflow.js";
import {
  createHarness,
  DEV,
  DEV_NUMBER,
  IR,
  OUTSIDER,
  PROJECT,
  REQUIREMENTS_PATH,
  requirementGroup,
  sha256,
  storedRequirement,
  type Harness,
} from "./harness.js";

const CONTENT_V1 = "# 需求\n\n已定版正文。\n";
const CONTENT_DRAFT = "# 需求\n\n助手草稿。\n";
const requirementsSession = sessionRef(PROJECT, IR, "requirements");

function confirmedGroup(): RequirementGroup {
  return requirementGroup({
    sessions: [
      { ...requirementsSession, promptSnapshot: "需求阶段提示词快照" },
      sessionRef(PROJECT, IR, "solution"),
    ],
    documentHistory: [
      {
        number: 1,
        confirmation: { employeeId: DEV.employeeId, confirmedAt: "2099-01-01T00:00:00Z" },
        materials: [
          {
            projectId: PROJECT,
            irId: IR,
            path: REQUIREMENTS_PATH,
            kind: "ir",
            valid: true,
            content: CONTENT_V1,
            sha256: sha256(CONTENT_V1),
            size: Buffer.byteLength(CONTENT_V1),
          },
        ],
        srs: [],
      },
    ],
  });
}

let harness: Harness;
let service: AIReqService;

beforeAll(async () => {
  harness = await createHarness({
    zone: "yellow",
    files: { [REQUIREMENTS_PATH]: CONTENT_V1 },
    requirements: [confirmedGroup()],
    projectRoleMembers: [{ projectId: PROJECT, role: "development", employeeNumber: DEV_NUMBER }],
  });
  service = new AIReqService({
    publish: async () => ({
      status: "confirmed",
      sequence: 1,
      projectCount: 0,
      count: 0,
      documentCount: 0,
    }),
  });
});

afterAll(async () => {
  await harness.cleanup();
});

it("原生草稿归属当前连接身份，已发布会话不再受草稿登记约束", () => {
  let draftExists = true;
  withAIReqIdentity(DEV, () => service.registerNativeDraft("draft-session", () => draftExists));
  expect(() =>
    withAIReqIdentity(DEV, () => service.registerNativeDraft("draft-session", () => true)),
  ).toThrow("原生草稿已登记。");
  expect(() =>
    withAIReqIdentity(DEV, () => service.getNativeBinding("draft-session")),
  ).not.toThrow();
  expect(() =>
    withAIReqIdentity(OUTSIDER, () => service.getNativeBinding("draft-session")),
  ).toThrow("会话不存在或当前无法访问，请返回需求重新打开。");
  expect(() =>
    withAIReqIdentity(OUTSIDER, () => service.registerNativeDraft("draft-session", () => true)),
  ).toThrow("原生草稿已登记。");

  const outsiderRead = withAIReqIdentity(OUTSIDER, () =>
    service.captureNativeReadPermission("draft-session"),
  );
  expect(outsiderRead()).toBe(false);
  const ownerRead = withAIReqIdentity(DEV, () =>
    service.captureNativeReadPermission("draft-session"),
  );
  expect(ownerRead()).toBe(true);
  draftExists = false;
  expect(ownerRead()).toBe(false);
  expect(service.captureNativeReadPermission("draft-session")()).toBe(false);

  // 草稿失效后其他连接可以重新登记同一会话。
  expect(() =>
    withAIReqIdentity(OUTSIDER, () => service.registerNativeDraft("draft-session", () => true)),
  ).not.toThrow();
  expect(() => withAIReqIdentity(DEV, () => service.getNativeBinding("draft-session"))).toThrow(
    "会话不存在或当前无法访问，请返回需求重新打开。",
  );

  // 已发布 canonical 会话优先于私有草稿：读取权限恒真且登记被清除的草稿不再拦截。
  withAIReqIdentity(DEV, () =>
    service.registerNativeDraft(requirementsSession.sessionId, () => true),
  );
  expect(
    withAIReqIdentity(OUTSIDER, () => service.getNativeBinding(requirementsSession.sessionId)),
  ).toBeUndefined();
  expect(
    withAIReqIdentity(OUTSIDER, () => service.getNativeBinding(requirementsSession.sessionId)),
  ).toBeUndefined();
  expect(service.isPublishedNativeSession(requirementsSession.sessionId)).toBe(true);
  expect(service.isPublishedNativeSession("missing-session")).toBe(false);
  const workspace = service.getDiscussionWorkspace(requirementsSession.sessionId);
  if (!workspace?.path || !workspace.identity) throw new Error("已发布会话缺少工作区路径或身份");
  const { path: workspacePath, identity: workspaceIdentity } = workspace;
  expect(workspace.directory).toBe(harness.workspace);
  expect(service.getDiscussionSkillDirectory(requirementsSession.sessionId)).toBe(
    harness.workspace,
  );
  expect(service.getSkillWorkspace({ workspacePath, workspaceIdentity })).toEqual({
    workspacePath,
    directory: harness.workspace,
  });
  expect(
    service.getSkillWorkspace({ workspacePath: "/tmp/not-registered", workspaceIdentity }),
  ).toBeUndefined();
  expect(
    service.getSkillWorkspace({ workspacePath, workspaceIdentity: "wrong-identity" }),
  ).toBeUndefined();
  expect(service.recentDiscussionTarget(requirementsSession.sessionId)).toMatchObject({
    projectId: PROJECT,
    irId: IR,
    releaseId: "release-1",
    phase: "requirements",
    projectName: "工作流测试项目",
    title: "需求标题",
  });
  expect(service.recentDiscussionTarget("missing-session")).toBeUndefined();
});

it("原生写入与输入准备只认当前部署区已发布会话", () => {
  expect(() => service.assertNativeWritable(requirementsSession.sessionId)).toThrow(
    "连接身份无效，请重新进入工作区。",
  );
  expect(() => service.actorKey()).toThrow("连接身份无效，请重新进入工作区。");
  expect(withAIReqIdentity(DEV, () => service.actorKey())).toBe(
    `${DEV.employeeId}:${DEV.clientId}`,
  );
  expect(() =>
    withAIReqIdentity(DEV, () => service.assertNativeWritable("missing-session")),
  ).toThrow("会话不属于当前 IR。");
  expect(() =>
    withAIReqIdentity(DEV, () =>
      service.assertNativeWritable(sessionRef(PROJECT, IR, "solution").sessionId),
    ),
  ).toThrow("该会话不属于当前部署区。");
  expect(() =>
    withAIReqIdentity(DEV, () => service.assertNativeWritable(requirementsSession.sessionId)),
  ).not.toThrow();
});

it("换目录和切回原目录都拒绝迟到回合及同摘要的跨目录恢复", async () => {
  const change = (workDirectory: string) => saveProjectRepository({
    projectId: PROJECT, operationId: "change", workDirectory, repositoryUrl: "", defaultBranch: "",
    expectedRevision: readProjectSetting(PROJECT)!.revision,
  }, () => [], undefined, () => {});
  const begin = () => withAIReqIdentity(DEV, () =>
    service.prepareOmpTurn(requirementsSession.sessionId, "请修改需求"));
  const next = join(harness.root, "other");
  const file = join(next, REQUIREMENTS_PATH);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, CONTENT_DRAFT);
  const original = join(harness.workspace, REQUIREMENTS_PATH);
  await writeFile(original, CONTENT_V1);
  const late = await begin();
  await change(next);
  await late.dispose();
  expect(storedRequirement(harness.store, IR).documentRestore).toBeUndefined();
  await change(harness.workspace);
  const returned = await begin();
  await writeFile(original, CONTENT_DRAFT);
  await change(next);
  await change(harness.workspace);
  await returned.dispose();
  expect(storedRequirement(harness.store, IR).documentRestore).toBeUndefined();
  await writeFile(original, CONTENT_V1);
  const stopped = await begin();
  await writeFile(original, CONTENT_DRAFT);
  await stopped.dispose();
  const group = storedRequirement(harness.store, IR);
  expect(group.documentRestore?.files[0]?.sha256).toBe(sha256(CONTENT_DRAFT));
  await change(next);
  const restore = (current = group) => restoreMaterial(current, {
    baselineId: group.documentRestore!.baselineId,
    projectId: PROJECT, irId: IR, path: REQUIREMENTS_PATH, version: 1, expected: sha256(CONTENT_DRAFT),
    operationId: "late-restore",
  });
  expect(restore).toThrow("没有本轮写入基线");
  expect(await readFile(file, "utf8")).toBe(CONTENT_DRAFT);
  await writeFile(file, CONTENT_V1);
  const replacement = await begin();
  await writeFile(file, CONTENT_DRAFT);
  await replacement.dispose();
  const newer = storedRequirement(harness.store, IR);
  expect(newer.documentRestore?.files).toEqual(group.documentRestore!.files);
  expect(() => restore(newer)).toThrow("恢复基线已变化");
  expect(await readFile(file, "utf8")).toBe(CONTENT_DRAFT);
  await change(harness.workspace);
  expect(restore).toThrow("没有本轮写入基线");
  expect(await readFile(original, "utf8")).toBe(CONTENT_DRAFT);
  await writeFile(original, CONTENT_V1);
  const clean = await begin();
  clean.commit?.();
  await clean.dispose();
});

it("OMP 回合未提交的改稿留下恢复基线，已提交回合不留基线", async () => {
  expect(storedRequirement(harness.store, IR).documentRestore).toBeUndefined();

  const turn = await withAIReqIdentity(DEV, () =>
    service.prepareOmpTurn(requirementsSession.sessionId, "请修改需求"),
  );
  expect(turn.cwd).toBe(harness.workspace);
  expect(turn.workMode).toBe("requirements");
  expect(turn.prompt).toBe("请修改需求");
  expect(turn.options.appendSystemPrompt).toContain("需求阶段提示词快照");

  const file = join(harness.workspace, REQUIREMENTS_PATH);
  await writeFile(file, CONTENT_DRAFT);
  await turn.dispose();
  const baseline = storedRequirement(harness.store, IR).documentRestore;
  expect(baseline?.sessionId).toBe(requirementsSession.sessionId);
  expect(baseline?.files).toEqual([
    {
      path: aireqMaterialPath(IR, "requirements.md"),
      sha256: sha256(CONTENT_DRAFT),
      size: Buffer.byteLength(CONTENT_DRAFT),
    },
  ]);

  // 新回合开始即作废上一轮基线；提交后修改使 dispose 不再记录新基线。
  const committed = await withAIReqIdentity(DEV, () =>
    service.prepareOmpTurn(requirementsSession.sessionId, "继续修改"),
  );
  expect(storedRequirement(harness.store, IR).documentRestore).toBeUndefined();
  expect(committed.commit).toBeTypeOf("function");
  committed.commit!();
  await writeFile(file, "# 需求\n\n已提交后又改。\n");
  await committed.dispose();
  expect(storedRequirement(harness.store, IR).documentRestore).toBeUndefined();

  await expect(
    withAIReqIdentity(DEV, () => service.prepareOmpTurn("missing-session", "x")),
  ).rejects.toThrow("会话不属于当前 IR。");
});

it("首次输入时按当前默认模型绑定会话且不推进工作流版本", () => {
  const model = { providerId: "ut-provider", modelId: "ut-model", reasoning: "low" };
  try {
    expect(() =>
      withAIReqIdentity(DEV, () => service.prepareNativeInput(requirementsSession.sessionId)),
    ).toThrow("OMP 默认模型不可用，请检查服务端 OMP 配置。");

    setOmpDefaultModel(model);
    const revisionBefore = readWorkflowRevision();
    expect(() =>
      withAIReqIdentity(DEV, () => service.prepareNativeInput(requirementsSession.sessionId)),
    ).not.toThrow();
    expect(readWorkflowRevision()).toBe(revisionBefore);

    const ref = storedRequirement(harness.store, IR).sessions.find(
      (item) => item.phase === "requirements",
    );
    expect(ref).toMatchObject({ runtimeModel: model });
    expect(typeof ref?.promptSnapshot).toBe("string");
    expect(ref?.promptSnapshot?.length).toBeGreaterThan(0);
    expect(
      withAIReqIdentity(DEV, () => service.getNativeBinding(requirementsSession.sessionId)),
    ).toEqual(model);

    // 已绑定后再次准备不重复写入。
    expect(() =>
      withAIReqIdentity(DEV, () => service.prepareNativeInput(requirementsSession.sessionId)),
    ).not.toThrow();
    expect(readWorkflowRevision()).toBe(revisionBefore);
  } finally {
    setOmpDefaultModel(undefined);
  }
});
