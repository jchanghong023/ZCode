import { join } from "node:path";
import { afterEach, expect, it, vi } from "bun:test";
import type { ModelLevelsView } from "@zcode/services";
import type { ConversationTopicWireCandidate } from "@zcode/shared/zcode-protocol-v4";
import type { AIReqNativeBridge } from "../../../packages/server/src/aireq/contract.js";
import type { OmpEngine } from "../../../packages/server/src/production/omp.js";
import {
  createHarness,
  logicalFrames,
  makeActiveTurn,
  makeSession,
  userRow,
  type Harness,
} from "../server-native/helpers.js";

let harness: Harness;

afterEach(() => harness?.cleanup());

function ports() {
  return harness.service as unknown as {
    production: { engine: OmpEngine };
    business: AIReqNativeBridge;
  };
}

const boundChoice = { providerId: "workflow", modelId: "reviewer", thought: "medium" };
const boundView: ModelLevelsView = {
  revision: "workspace-catalogue",
  roles: ["default", "slow"],
  levels: { default: boundChoice, slow: null },
  unavailable: { slow: "unconfigured" },
  models: [
    {
      providerId: boundChoice.providerId,
      modelId: boundChoice.modelId,
      roles: ["default"],
      thoughts: ["low", "medium"],
      defaultThought: "medium",
    },
  ],
};

it("reads discussion levels from the owner’s canonical directory and workflow-bound model", async () => {
  harness = createHarness("aireq");
  const { engine } = ports().production;
  const { business } = ports();
  const directory = join(harness.root, "published-discussion");
  const binding = {
    providerId: boundChoice.providerId,
    modelId: boundChoice.modelId,
    reasoning: boundChoice.thought,
  };
  const session = makeSession(harness.workspace);
  session.config.roleModels = { task: "workflow/task-model" };
  harness.runtime.sessions.set(session.sessionId, session);
  const target = { ...harness.workspace, sessionId: session.sessionId };
  business.getNativeBinding = vi.fn(() => binding);
  business.getDiscussionWorkspace = vi.fn(() => ({
    path: target.workspacePath,
    identity: target.workspaceIdentity,
    directory,
  }));
  const readLevels = vi
    .fn<OmpEngine["models"]["getSessionModelLevels"]>()
    .mockResolvedValue(boundView);
  engine.models.getSessionModelLevels = readLevels;

  await expect(harness.service.getSessionModelLevels(target)).resolves.toEqual(boundView);
  expect(readLevels).toHaveBeenCalledWith(
    directory,
    {
      providerId: binding.providerId,
      modelId: binding.modelId,
      options: { reasoningLevel: "medium" },
    },
    { task: "workflow/task-model" },
  );

  business.getDiscussionWorkspace = () => ({
    path: target.workspacePath,
    identity: "different",
    directory,
  });
  await expect(harness.service.getSessionModelLevels(target)).rejects.toThrow(
    /会话不存在或当前无法访问/,
  );
  expect(readLevels).toHaveBeenCalledTimes(1);
});

it("reports a missing working directory for an accessible workflow discussion without consulting model options", async () => {
  harness = createHarness("aireq");
  const session = makeSession(harness.workspace);
  harness.runtime.sessions.set(session.sessionId, session);
  const { business, production } = ports();
  business.getDiscussionWorkspace = () => ({
    path: harness.workspace.workspacePath,
    identity: harness.workspace.workspaceIdentity,
  });
  const readLevels = vi.fn<OmpEngine["models"]["getSessionModelLevels"]>();
  production.engine.models.getSessionModelLevels = readLevels;

  await expect(
    harness.service.getSessionModelLevels({ ...harness.workspace, sessionId: session.sessionId }),
  ).rejects.toThrow("未找到 OMP 会话的工作目录。");
  expect(readLevels).not.toHaveBeenCalled();
});

it("rejects model levels returned for a discussion whose history was reset during the read", async () => {
  harness = createHarness("aireq");
  const { engine } = ports().production;
  ports().business.getDiscussionWorkspace = () => ({
    path: harness.root,
    identity: harness.workspace.workspaceIdentity,
    directory: harness.root,
  });
  const session = makeSession(harness.workspace, { rows: [userRow(1, "旧讨论")] });
  harness.runtime.sessions.set(session.sessionId, session);
  const pending = Promise.withResolvers<ModelLevelsView>();
  engine.models.getSessionModelLevels = vi.fn(() => pending.promise);
  const releaseJournal = vi.fn();
  engine.resetDiscussionJournal = () => releaseJournal;
  const target = { ...harness.workspace, sessionId: session.sessionId };
  const read = harness.service.getSessionModelLevels(target);
  const rejected = expect(read).rejects.toThrow(/会话不存在或当前无法访问/);

  harness.service.clearDiscussionHistory(session.sessionId, session.logEpoch, session.seq);
  pending.resolve(boundView);
  await rejected;
  const page = await harness.service.conversationRowsRangeV4({ ...target, limit: 10 });
  expect(page.rows).toEqual([]);
  expect(page.atLogEpoch).not.toBe(session.logEpoch);
  expect(releaseJournal).toHaveBeenCalledOnce();
});

async function createInheritingChat() {
  const sessionId = "sess-inheriting";
  await expect(
    harness.send(
      harness.envelope({
        type: "createSession",
        sessionId: null,
        commandId: "cmd-inheriting",
        payload: {
          sessionId,
          config: { modelOverridden: false, roleModels: { task: "test-provider/task" } },
        },
      }),
    ),
  ).resolves.toMatchObject({ status: "accepted" });
  const session = harness.runtime.sessions.get(sessionId);
  if (!session) throw new Error("Missing created session");
  return { session, target: { ...harness.workspace, sessionId } };
}

it("publishes and persists a changed inherited thought catalogue without overriding role choices", async () => {
  harness = createHarness();
  const { session, target } = await createInheritingChat();
  const { models } = ports().production.engine;
  const { provider, model, thought } = session.config;
  const currentDefault = {
    provider,
    model,
    thought,
    modelSelection: { providerId: provider, modelId: model },
    thoughtLevels: ["default", "medium"],
  };
  models.chatDefaultConfig = vi.fn(() => currentDefault);
  const frames: ConversationTopicWireCandidate[] = [];
  const listener = harness.service.onDynamicConversationFrame(harness.workspace)((frame) =>
    frames.push(frame),
  );
  try {
    const { ack } = await harness.service.subscribeConversationV4(target);
    const initial = logicalFrames(frames).find(
      (frame) => frame.subscriptionId === ack.subscriptionId,
    )?.payload;
    expect(initial).toMatchObject({
      kind: "snapshot",
      snapshot: {
        config: {
          modelOverridden: false,
          model: "test-model",
          thoughtLevels: ["default", "medium"],
          roleModels: { task: "test-provider/task" },
        },
      },
    });

    const revision = session.revision;
    frames.length = 0;
    models.chatDefaultConfig = () => ({
      ...currentDefault,
      thoughtLevels: [...currentDefault.thoughtLevels],
    });
    await harness.service.resyncConversationV4({
      ...harness.workspace,
      subscriptionId: ack.subscriptionId,
      base: null,
    });
    expect(logicalFrames(frames).map(({ payload }) => payload)).toMatchObject([
      {
        kind: "snapshot",
        snapshot: { revision, config: { thoughtLevels: ["default", "medium"] } },
      },
    ]);
  } finally {
    listener.dispose();
  }

  harness.reopen();
  const readLevels = vi
    .fn<OmpEngine["models"]["getSessionModelLevels"]>()
    .mockResolvedValue(boundView);
  ports().production.engine.models.getSessionModelLevels = readLevels;
  await expect(harness.service.getSessionModelLevels(target)).resolves.toEqual(boundView);
  expect(readLevels).toHaveBeenCalledWith(harness.root, undefined, { task: "test-provider/task" });
  expect(harness.runtime.sessions.get(session.sessionId)?.config.thoughtLevels).toEqual([
    "default",
    "medium",
  ]);
});

it("keeps the last valid inherited configuration while busy or when a refresh cannot resolve defaults", async () => {
  harness = createHarness();
  const { session, target } = await createInheritingChat();
  const { models } = ports().production.engine;
  const refresh = vi.fn(async () => true).mockResolvedValueOnce(false);
  const defaultConfig = vi.fn(() => null);
  models.refreshSessionModelCatalogue = refresh;
  models.chatDefaultConfig = defaultConfig;
  const frames: ConversationTopicWireCandidate[] = [];
  const listener = harness.service.onDynamicConversationFrame(harness.workspace)((frame) =>
    frames.push(frame),
  );
  try {
    session.activeTurn = makeActiveTurn();
    const { ack } = await harness.service.subscribeConversationV4(target);
    expect(refresh).not.toHaveBeenCalled();
    session.activeTurn = null;
    const request = { ...harness.workspace, subscriptionId: ack.subscriptionId, base: null };
    await harness.service.resyncConversationV4(request);
    expect(defaultConfig).not.toHaveBeenCalled();
    await harness.service.resyncConversationV4(request);
    expect(defaultConfig).toHaveBeenCalledWith(harness.root);
    const unchanged = {
      kind: "snapshot",
      snapshot: {
        revision: 0,
        config: { model: "test-model", thoughtLevels: ["default", "high"], modelOverridden: false },
      },
    };
    expect(logicalFrames(frames).map(({ payload }) => payload)).toMatchObject([
      unchanged,
      unchanged,
      unchanged,
    ]);
  } finally {
    listener.dispose();
  }
});

it("does not apply a delayed inherited refresh over a newer session revision", async () => {
  harness = createHarness();
  const { session, target } = await createInheritingChat();
  const { models } = ports().production.engine;
  const entered = Promise.withResolvers<void>();
  const refresh = Promise.withResolvers<boolean>();
  models.refreshSessionModelCatalogue = () => {
    entered.resolve();
    return refresh.promise;
  };
  models.chatDefaultConfig = () => ({
    ...session.config,
    model: "stale-directory-default",
    modelSelection: { providerId: session.config.provider, modelId: "stale-directory-default" },
  });
  const frames: ConversationTopicWireCandidate[] = [];
  const listener = harness.service.onDynamicConversationFrame(harness.workspace)((frame) =>
    frames.push(frame),
  );
  try {
    const subscribed = harness.service.subscribeConversationV4(target);
    await entered.promise;
    try {
      await expect(
        harness.send(
          harness.envelope({
            type: "switchRoleModels",
            sessionId: session.sessionId,
            commandId: "roles-during-refresh",
            baseRevision: session.revision,
            payload: { roleModels: { slow: "test-provider/reviewer" } },
          }),
        ),
      ).resolves.toMatchObject({ status: "accepted" });
    } finally {
      refresh.resolve(true);
    }
    await subscribed;
    expect(logicalFrames(frames).map(({ payload }) => payload)).toMatchObject([
      {
        kind: "snapshot",
        snapshot: { config: { model: "test-model", roleModels: { slow: "test-provider/reviewer" } } },
      },
    ]);
  } finally {
    listener.dispose();
  }
});
