import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import type { ConversationTopicWireCandidate } from "@zcode/shared/zcode-protocol-v4";
import type { AIReqNativeBridge } from "../../../packages/server/src/aireq/contract.js";
import { openProduction } from "../../../packages/server/src/aireq/production-store.js";
import { SessionRuntime, workspaceKeyOf } from "../../../packages/server/src/native/runtime.js";
import { NativeZCodeAgentService } from "../../../packages/server/src/native/zcodeAgent.js";
import type { OmpEngine } from "../../../packages/server/src/production/omp.js";
import { engineHarness } from "../server-engine/harness.js";
import { createTuiHarness } from "../server-history/harness.js";
import {
  createHarness,
  logicalFrames,
  makeActiveTurn,
  makeSession,
  sha256Ref,
  userRow,
  type Harness,
} from "../server-native/helpers.js";

function collect(
  service: NativeZCodeAgentService,
  workspace: { workspacePath: string; workspaceIdentity?: string },
) {
  const frames: ConversationTopicWireCandidate[] = [];
  const listener = service.onDynamicConversationFrame(workspace)((frame) => frames.push(frame));
  onTestFinished(() => listener.dispose());
  return frames;
}

function ports(h: Harness) {
  return h.service as unknown as { business: AIReqNativeBridge; production: { engine: OmpEngine } };
}

it("prewarms only a workflow-bound discussion, and a failed initial write does not leave resident history", async ({
  onTestFinished,
}) => {
  const h = createHarness("aireq");
  onTestFinished(h.cleanup);
  const skillStore = openProduction(
    "yellow",
    join(h.root, "skills-data"),
    join(h.root, "exchange"),
  );
  onTestFinished(() => skillStore.db.close());
  const { business } = ports(h);
  const sessionId = "workflow-bound";
  const target = { ...h.workspace, sessionId };
  business.getDiscussionWorkspace = (id) =>
    id === sessionId
      ? { path: h.root, identity: h.workspace.workspaceIdentity, directory: h.root }
      : undefined;
  let bound = false;
  business.getNativeBinding = (id) =>
    bound && id === sessionId
      ? { providerId: "workflow", modelId: "reviewer", reasoning: "medium" }
      : undefined;
  const frames = collect(h.service, h.workspace);
  await expect(h.service.subscribeConversationV4(target)).rejects.toThrow(
    /会话不存在或当前无法访问/,
  );
  bound = true;
  await expect(
    h.service.subscribeConversationV4({ ...target, workspaceIdentity: "another-workspace" }),
  ).rejects.toThrow(/会话不存在或当前无法访问/);
  const resident = () =>
    h.service.conversationRowsRangeV4({ ...target, residency: "resident-only", limit: 5 });
  await expect(resident()).rejects.toThrow("proto.sessionNotResident");

  h.store.db.exec(`CREATE TEMP TRIGGER unavailable_session BEFORE INSERT ON records
    WHEN NEW.name = 'native:team:session:workflow-bound' BEGIN SELECT RAISE(ABORT, 'discussion storage unavailable'); END;`);
  await expect(h.service.subscribeConversationV4(target)).rejects.toThrow(
    "discussion storage unavailable",
  );
  await expect(resident()).rejects.toThrow("proto.sessionNotResident");
  expect(frames).toEqual([]);
  h.store.db.exec("DROP TRIGGER unavailable_session");

  const { ack } = await h.service.subscribeConversationV4(target);
  expect(logicalFrames(frames).at(-1)).toMatchObject({
    subscriptionId: ack.subscriptionId,
    payload: {
      kind: "snapshot",
      snapshot: {
        sessionId,
        logEpoch: ack.logEpoch,
        rows: { totalCount: 0 },
        config: { provider: "workflow", model: "reviewer", thought: "medium" },
      },
    },
  });
  await expect(resident()).resolves.toMatchObject({ rows: [], atLogEpoch: ack.logEpoch });
  h.reopen();
  await expect(resident()).resolves.toMatchObject({ rows: [], atLogEpoch: ack.logEpoch });
});

it("blocks an unpublished draft from other actors and stops resync and online delivery after read permission is revoked", async ({
  onTestFinished,
}) => {
  const h = createHarness("aireq");
  onTestFinished(h.cleanup);
  const { business } = ports(h);
  const session = makeSession(h.workspace, {
    draftCreatorActor: "actor-1",
    rows: [userRow(1, "Restricted notes")],
  });
  h.runtime.sessions.set(session.sessionId, session);
  const target = { ...h.workspace, sessionId: session.sessionId };
  let published = false;
  const readers = new Set(["actor-1", "actor-2"]);
  business.isPublishedNativeSession = () => published;
  business.captureNativeReadPermission = () => {
    const actor = h.actor();
    return () => readers.has(actor);
  };
  const frames = collect(h.service, h.workspace);
  h.setActor("actor-2");
  await expect(h.service.subscribeConversationV4(target)).rejects.toThrow(
    /会话不存在或当前无法访问/,
  );
  expect(frames).toEqual([]);
  h.setActor("actor-1");
  const { ack: owner } = await h.service.subscribeConversationV4(target);
  published = true;
  h.setActor("actor-2");
  const { ack: collaborator } = await h.service.subscribeConversationV4(target);
  expect(logicalFrames(frames).map((frame) => frame.subscriptionId)).toEqual([
    owner.subscriptionId,
    collaborator.subscriptionId,
  ]);
  readers.delete("actor-2");
  const revoked = { ...h.workspace, subscriptionId: collaborator.subscriptionId };
  await expect(h.service.subscribeConversationV4(target)).rejects.toThrow(
    /会话不存在或当前无法访问/,
  );
  await expect(h.service.resyncConversationV4({ ...revoked, base: null })).rejects.toThrow(
    "fault.subscription.unknownSubscription",
  );
  await expect(h.service.conversationRowsRangeV4({ ...target, limit: 1 })).rejects.toThrow(
    /会话不存在或当前无法访问/,
  );

  frames.length = 0;
  h.setActor("actor-1");
  const { engine } = ports(h).production;
  engine.resetDiscussionJournal = () => () => {};
  h.service.clearDiscussionHistory(session.sessionId, session.logEpoch, session.seq);
  expect(logicalFrames(frames)).toMatchObject([
    {
      subscriptionId: owner.subscriptionId,
      payload: { kind: "snapshot", snapshot: { rows: { totalCount: 0 } } },
    },
  ]);
  await h.service.unsubscribeConversationV4(revoked);
  expect(h.engine.releaseUnusedParent).not.toHaveBeenCalled();
  await h.service.unsubscribeConversationV4({
    ...h.workspace,
    subscriptionId: owner.subscriptionId,
  });
  expect(h.engine.releaseUnusedParent).toHaveBeenCalledExactlyOnceWith("aireq", session.sessionId);
});

it("keeps standalone discussion frames and subscription controls scoped to actor and canonical directory", async ({
  onTestFinished,
}) => {
  const h = createTuiHarness();
  onTestFinished(h.cleanup);
  type Standalone = NonNullable<ConstructorParameters<typeof NativeZCodeAgentService>[2]>;
  const { standalone } = h.service as unknown as { standalone: Standalone };
  let actor = "participant-a";
  let directory: string | undefined = h.root;
  standalone.actorKey = () => actor;
  standalone.discussionDirectory = () => directory;
  const canonical = { workspacePath: h.root };
  const alias = { workspacePath: "." };
  const sessionId = "private-discussion";
  const target = { ...canonical, sessionId };
  const rows = { ...target, residency: "resident-only" as const, limit: 5 };
  const framesA = collect(h.service, alias);
  await expect(
    h.send(
      h.envelope({
        type: "createSession",
        commandId: "prepare-discussion",
        sessionId: null,
        payload: { sessionId },
      }),
    ),
  ).resolves.toMatchObject({ status: "accepted" });
  await expect(h.service.conversationRowsRangeV4(rows)).resolves.toMatchObject({ rows: [] });
  await expect(h.service.conversationRowsRangeV4({ ...rows, ...alias })).rejects.toThrow(
    /会话不存在或当前无法访问/,
  );
  await expect(
    h.service.conversationRowsRangeV4({ ...rows, sessionId: "missing-discussion" }),
  ).rejects.toThrow(/会话不存在或当前无法访问/);
  const { ack } = await h.service.subscribeConversationV4(target);
  expect(logicalFrames(framesA)).toMatchObject([
    { subscriptionId: ack.subscriptionId, payload: { kind: "snapshot" } },
  ]);
  const sub = { ...canonical, subscriptionId: ack.subscriptionId };

  actor = "participant-b";
  const framesB = collect(h.service, canonical);
  await expect(h.service.resyncConversationV4({ ...sub, base: null })).rejects.toThrow(
    "fault.subscription.unknownSubscription",
  );
  await expect(h.service.unsubscribeConversationV4(sub)).rejects.toThrow(
    /会话不存在或当前无法访问/,
  );
  await expect(h.service.conversationRowsRangeV4(rows)).rejects.toThrow(/会话不存在或当前无法访问/);
  actor = "participant-a";
  directory = undefined; // The same actor on a Chat connection must not control this discussion subscription.
  await expect(h.service.resyncConversationV4({ ...sub, base: null })).rejects.toThrow(
    "fault.subscription.unknownSubscription",
  );
  await expect(h.service.unsubscribeConversationV4(sub)).rejects.toThrow(
    /会话不存在或当前无法访问/,
  );
  directory = h.root;
  await expect(h.service.unsubscribeConversationV4({ ...sub, ...alias })).rejects.toThrow(
    /会话不存在或当前无法访问/,
  );
  await expect(h.service.resyncConversationV4({ ...sub, base: null })).resolves.toEqual({ ack });
  expect(logicalFrames(framesA).map((frame) => frame.subscriptionId)).toEqual([
    ack.subscriptionId,
    ack.subscriptionId,
  ]);
  expect(framesB).toEqual([]);

  const upload = {
    ...target,
    uploadId: "discussion-attachment",
    fileName: "empty.md",
    mime: "text/markdown",
    totalBytes: 0,
    totalChunks: 0,
    checksum: sha256Ref(Buffer.alloc(0)),
  };
  await expect(h.service.attachmentBeginV4({ ...upload, ...alias })).rejects.toThrow(
    /会话不存在或当前无法访问/,
  );
  await h.service.attachmentBeginV4(upload);
  const receipt = await h.service.attachmentCommitV4(upload);
  await expect(h.service.attachmentAbortV4({ ...upload, ...alias })).rejects.toThrow(
    /会话不存在或当前无法访问/,
  );
  await expect(h.service.attachmentCommitV4(upload)).resolves.toEqual(receipt);
  await h.service.attachmentAbortV4(upload);
  await expect(h.service.attachmentCommitV4(upload)).rejects.toThrow(/附件上传不存在/);
  await h.service.unsubscribeConversationV4(sub);
  await expect(h.service.resyncConversationV4({ ...sub, base: null })).rejects.toThrow(
    "fault.subscription.unknownSubscription",
  );
});

it.each(["subscribe", "resync"] as const)(
  "discards a pending %s after its session or subscription is removed",
  async (operation) => {
    const h = createHarness();
    onTestFinished(h.cleanup);
    const sessionId = "chat-inherited";
    const target = { ...h.workspace, sessionId };
    await expect(
      h.send(
        h.envelope({
          type: "createSession",
          commandId: "create-inherited",
          sessionId: null,
          payload: { sessionId, config: { modelOverridden: false } },
        }),
      ),
    ).resolves.toMatchObject({ status: "accepted" });
    const frames = collect(h.service, h.workspace);
    const subscription =
      operation === "resync"
        ? {
            ...h.workspace,
            subscriptionId: (await h.service.subscribeConversationV4(target)).ack.subscriptionId,
          }
        : undefined;
    frames.length = 0;
    const refreshing = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<boolean>();
    ports(h).production.engine.models.refreshSessionModelCatalogue = vi.fn(() => {
      refreshing.resolve();
      return resume.promise;
    });
    const pending = subscription
      ? h.service.resyncConversationV4({ ...subscription, base: null })
      : h.service.subscribeConversationV4(target);
    const rejected = expect(pending).rejects.toThrow(
      subscription ? "fault.subscription.unknownSubscription" : /会话不存在或当前无法访问/,
    );
    try {
      await Promise.race([
        refreshing.promise,
        pending.then(() => {
          throw new Error("Subscription completed before reading the model catalogue");
        }),
      ]);
      if (subscription) {
        await h.service.unsubscribeConversationV4(subscription);
      } else {
        await expect(
          h.send(
            h.envelope({
              type: "deleteSession",
              commandId: "delete-during-subscribe",
              sessionId,
              baseRevision: 0,
              payload: {},
            }),
          ),
        ).resolves.toMatchObject({ status: "accepted" });
        // Recreating the same ID must not make the old subscription publish the previous generation.
        await expect(
          h.send(
            h.envelope({
              type: "createSession",
              commandId: "create-replacement",
              sessionId: null,
              payload: { sessionId },
            }),
          ),
        ).resolves.toMatchObject({ status: "accepted" });
      }
    } finally {
      resume.resolve(true);
      await rejected;
    }
    expect(frames).toEqual([]);
    const { ack } = await h.service.subscribeConversationV4(target);
    expect(logicalFrames(frames).map((frame) => frame.subscriptionId)).toEqual([
      ack.subscriptionId,
    ]);
  },
);

it("clears only a quiescent published discussion on the confirmed revision and bumps the persisted epoch", async ({
  onTestFinished,
}) => {
  const h = createHarness("aireq");
  onTestFinished(h.cleanup);
  const {
    business,
    production: { engine },
  } = ports(h);
  const session = makeSession(h.workspace, {
    phase: "completedSuccess",
    seq: 4,
    revision: 3,
    rows: [userRow(4, "Keep until reset")],
  });
  h.runtime.sessions.set(session.sessionId, session);
  const target = { ...h.workspace, sessionId: session.sessionId };
  business.getDiscussionWorkspace = () => ({
    path: h.root,
    identity: h.workspace.workspaceIdentity,
    directory: h.root,
  });
  let published = false;
  let journalBusy = true;
  business.isPublishedNativeSession = () => published;
  const release = vi.fn();
  engine.resetDiscussionJournal = () => (journalBusy ? undefined : release);
  const clear = (epoch = session.logEpoch, seq = session.seq) =>
    h.service.clearDiscussionHistory(session.sessionId, epoch, seq);
  const busy = /等待当前讨论和子代理结束/;
  expect(clear).toThrow(/会话不存在或当前无法访问/);
  published = true;
  expect(() => clear("old-epoch")).toThrow(/讨论记录已更新/);
  expect(() => clear(session.logEpoch, session.seq - 1)).toThrow(/讨论记录已更新/);
  session.activeTurn = makeActiveTurn();
  expect(clear).toThrow(busy);
  session.activeTurn = null;
  expect(clear).toThrow(busy); // Native children may outlive the foreground turn.
  journalBusy = false;

  const entered = Promise.withResolvers<void>();
  const finishModelValidation = Promise.withResolvers<boolean>();
  engine.models.supportsRoleModels = vi.fn(() => {
    entered.resolve();
    return finishModelValidation.promise;
  });
  const writing = h.send(
    h.envelope({
      type: "switchRoleModels",
      sessionId: session.sessionId,
      commandId: "switch-before-clear",
      baseRevision: session.revision,
      payload: { roleModels: { task: "workflow/new-model" } },
    }),
  );
  try {
    await Promise.race([
      entered.promise,
      writing.then(() => {
        throw new Error("Model switch completed without validating the selection");
      }),
    ]);
    expect(clear).toThrow(busy);
    await expect(h.service.conversationRowsRangeV4({ ...target, limit: 5 })).resolves.toMatchObject(
      { rows: [userRow(4, "Keep until reset")], atLogEpoch: session.logEpoch },
    );
    expect(release).not.toHaveBeenCalled();
  } finally {
    finishModelValidation.resolve(true);
    await expect(writing).resolves.toMatchObject({ status: "accepted" });
  }

  const frames = collect(h.service, h.workspace);
  const { ack } = await h.service.subscribeConversationV4(target);
  const previous = await h.service.conversationRowsRangeV4({ ...target, limit: 5 });
  frames.length = 0;
  clear();
  const cleared = await h.service.conversationRowsRangeV4({ ...target, limit: 5 });
  expect(cleared).toMatchObject({ rows: [], atRevision: previous.atRevision + 1 });
  expect(cleared.atLogEpoch).not.toBe(previous.atLogEpoch);
  expect(logicalFrames(frames)).toMatchObject([
    {
      subscriptionId: ack.subscriptionId,
      toSeq: session.seq + 1,
      payload: {
        kind: "snapshot",
        snapshot: {
          logEpoch: cleared.atLogEpoch,
          rows: { totalCount: 0 },
          meta: { title: "", titleSource: "default" },
          config: { roleModels: { task: "workflow/new-model" } },
        },
      },
    },
  ]);
  expect(release).toHaveBeenCalledOnce();
  frames.length = 0;
  clear(cleared.atLogEpoch, session.seq + 1);
  expect(frames).toEqual([]);
  expect(release).toHaveBeenCalledOnce();
  h.reopen();
  await expect(h.service.conversationRowsRangeV4({ ...target, limit: 5 })).resolves.toEqual(
    cleared,
  );
});

it("never delivers the first snapshot from the old epoch if the discussion is cleared during archive recovery", async () => {
  const { cwd, engine, journal, sdk, store } = await engineHarness();
  const workspace = {
    workspacePath: cwd,
    workspaceIdentity: workspaceKeyOf({ workspacePath: cwd }),
  };
  const turnId = "review-turn";
  const agentId = `review-${"a".repeat(64)}`;
  const nativeId = "archived-parent";
  const parentFile = await journal(join(store.root, "reviews", "archived.jsonl"), {
    id: nativeId,
    cwd,
  });
  const file = await journal(
    join(store.root, "reviews", "archived", `${agentId}.jsonl`),
    {
      id: "archived-review",
      cwd,
      parentSession: parentFile,
    },
    [
      {
        type: "message",
        id: "question",
        message: { role: "user", content: "Review the original criteria" },
      },
      {
        type: "message",
        id: "answer",
        message: { role: "assistant", content: "Archived review", model: "archive-model" },
      },
    ],
  );
  const session = makeSession(workspace, {
    rows: [
      userRow(1, "Original criteria"),
      {
        rowId: 2,
        kind: "subagent",
        turnId,
        agentId,
        createdAt: 1_700_000_000_002,
        createdAtSeq: 2,
        summaryText: "Review",
        subagentType: "review",
        status: "success",
      },
    ],
    seq: 2,
    revision: 2,
    phase: "completedSuccess",
  });
  store.set("omp-review-journal:" + JSON.stringify([session.sessionId, turnId]), {
    agentId,
    journal: { file: parentFile, nativeId },
  });
  const original = await readFile(file, "utf8");
  const runtime = new SessionRuntime();
  const business: NonNullable<ConstructorParameters<typeof NativeZCodeAgentService>[1]> = {
    actorKey: () => "review-owner",
    assertNativeWritable: () => {},
    prepareNativeInput: () => {},
    prepareOmpTurn: async () => {
      throw new Error("只读回放不得发起新回合");
    },
    registerNativeDraft: () => {},
    getNativeBinding: () => undefined,
    getDiscussionSkillDirectory: () => undefined,
    getDiscussionWorkspace: () => ({
      path: cwd,
      identity: workspace.workspaceIdentity,
      directory: cwd,
    }),
    recentDiscussionTarget: () => undefined,
    captureNativeReadPermission: () => () => true,
    isPublishedNativeSession: (id) => id === session.sessionId,
  };
  const service = new NativeZCodeAgentService(runtime, business, undefined, { engine, store });
  runtime.sessions.set(session.sessionId, session);
  const target = { ...workspace, sessionId: session.sessionId };
  const frames = collect(service, workspace);

  const opened = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const open = sdk.SessionManager.open;
  sdk.SessionManager.open = async (...args) => {
    const manager = await open(...args);
    if (args[0] === file) {
      opened.resolve();
      await resume.promise;
    }
    return manager;
  };
  const subscribing = service.subscribeConversationV4(target);
  try {
    await Promise.race([
      opened.promise,
      subscribing.then(() => {
        throw new Error("Subscription completed before reading the review journal");
      }),
    ]);
    service.clearDiscussionHistory(session.sessionId, session.logEpoch, session.seq);
  } finally {
    resume.resolve();
    sdk.SessionManager.open = open;
  }
  await expect(subscribing).rejects.toThrow(/会话不存在或当前无法访问/);
  expect(frames).toEqual([]);
  await expect(readFile(file, "utf8")).resolves.toBe(original);
  const { ack } = await service.subscribeConversationV4(target);
  expect(ack.logEpoch).not.toBe(session.logEpoch);
  expect(logicalFrames(frames)).toMatchObject([
    {
      subscriptionId: ack.subscriptionId,
      payload: {
        kind: "snapshot",
        snapshot: { logEpoch: ack.logEpoch, rows: { window: [], totalCount: 0 } },
      },
    },
  ]);
});
