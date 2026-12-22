import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { ConversationTopicWireCandidate } from "@zcode/shared/zcode-protocol-v4";
import { expect, it, vi } from "bun:test";
import { SessionRuntime, workspaceRefOf } from "../../../packages/server/src/native/runtime.js";
import { NativeZCodeAgentService } from "../../../packages/server/src/native/zcodeAgent.js";
import { NativeStorage } from "../../../packages/server/src/production/native-storage.js";
import { OmpEngine } from "../../../packages/server/src/production/omp.js";
import { create, input, receipt, request, type Command } from "../server-admission/helpers.js";
import { engineHarness, parentKey } from "../server-engine/harness.js";
import { logicalFrames, makeSession, userRow } from "../server-native/helpers.js";

type RevisionedCommand = Command & { baseRevision?: number };

async function fixture() {
  const h = await engineHarness();
  const workspace = workspaceRefOf({ workspacePath: h.cwd });
  const modelSkills = vi.fn(async () => []);
  const run = vi.spyOn(h.engine, "run");
  const makeClient = (engine: OmpEngine, actor: string) => {
    // No Agent probe is needed to discover skills in these command tests.
    engine.skills = modelSkills;
    const service = new NativeZCodeAgentService(
      new SessionRuntime(),
      undefined,
      {
        actorKey: () => actor,
        discussionDirectory: () => h.cwd,
      },
      { engine, store: h.store },
    );
    return {
      service,
      send(command: RevisionedCommand) {
        return service.sendConversationCommandV4(request(workspace, actor, command));
      },
      async receipt(command: Command) {
        const { results } = await service.queryConversationCommandsV4(
          receipt(workspace, command).query,
        );
        return results[0]?.result;
      },
      async snapshot(sessionId: string) {
        const frames: ConversationTopicWireCandidate[] = [];
        const listener = service.onDynamicConversationFrame(workspace)((frame) =>
          frames.push(frame),
        );
        try {
          const {
            ack: { subscriptionId },
          } = await service.subscribeConversationV4({ ...workspace, sessionId });
          try {
            const frame = logicalFrames(frames).find(
              (item) => item.subscriptionId === subscriptionId,
            );
            if (frame?.payload.kind !== "snapshot")
              throw new Error("Missing conversation snapshot");
            return frame.payload.snapshot;
          } finally {
            await service.unsubscribeConversationV4({ ...workspace, subscriptionId });
          }
        } finally {
          listener.dispose();
        }
      },
    };
  };
  const owner = makeClient(h.engine, "browser-owner");
  return {
    ...h,
    workspace,
    owner,
    run,
    reopen: (actor = "browser-owner") => makeClient(new OmpEngine(h.sdk, h.store), actor),
    async seedJournal() {
      const sessionId = "discussion-history";
      const journalName = "rename-history.jsonl";
      const file = await h.journal(
        join(h.store.root, "omp-sessions", "discussion", journalName),
        { id: "native-history", cwd: h.cwd },
        [
          {
            type: "message",
            id: "original-message",
            message: { role: "user", content: "保留原始消息" },
          },
        ],
      );
      const session = makeSession(workspace, {
        sessionId, chatDirectory: h.cwd, phase: "completedSuccess",
        rows: [userRow(1, "保留原始消息")],
      });
      const runtime = (owner.service as unknown as { runtime: SessionRuntime }).runtime;
      runtime.sessions.set(sessionId, session);
      new NativeStorage(h.store, "discussion").saveSession(session);
      h.store.set("omp-file:" + parentKey("chat", sessionId), journalName);
      const initial = await owner.snapshot(sessionId);
      return { file, sessionId, initial };
    },
  };
}

it("joins duplicate model writes, releases waiting input after a failed probe, and does not block another session", async () => {
  const f = await fixture();
  const { owner } = f;
  const sessionId = "model-owner";
  expect(await owner.send(create("create-model-owner", sessionId))).toMatchObject({
    status: "accepted",
  });
  expect(await owner.send(create("create-independent", "independent"))).toMatchObject({
    status: "accepted",
  });
  const before = await owner.snapshot(sessionId);
  const entered = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  const loadSettings = f.sdk.loadSessionSettings;
  const probe = vi.spyOn(f.sdk, "loadSessionSettings").mockImplementationOnce(async (...args) => {
    entered.resolve();
    await finish.promise;
    return loadSettings(...args);
  });
  const change = {
    type: "switchModelConfig",
    commandId: "model-write",
    sessionId,
    baseRevision: before.revision,
    payload: { provider: "missing-provider", model: "missing-model", thought: "default" },
  } satisfies RevisionedCommand;
  const info = input("info-behind-model", sessionId, "/session info");
  const saved = vi.spyOn(f.store, "set");
  const savedCommandIds = () =>
    saved.mock.calls.flatMap(([, record]) => {
      if (!record || typeof record !== "object" || !("ack" in record)) return [];
      const { ack } = record;
      if (!ack || typeof ack !== "object" || !("commandId" in ack)) return [];
      const { commandId } = ack;
      return commandId === change.commandId || commandId === info.commandId ? [commandId] : [];
    });
  const writing = owner.send(change);
  await entered.promise;
  const duplicate = owner.send(change);
  const waiting = owner.send(info);
  const settled: string[] = [];
  void writing.then(() => settled.push(change.commandId));
  void duplicate.then(() => settled.push(change.commandId));
  void waiting.then(() => settled.push(info.commandId));
  try {
    expect(await owner.receipt(change)).toBe("unknown");
    expect(await owner.receipt(info)).toBe("unknown");
    expect(
      await owner.send(input("independent-info", "independent", "/session info")),
    ).toMatchObject({
      status: "accepted",
      result: { type: "localCommand", name: "session" },
    });
    expect(settled).toEqual([]);
    expect(savedCommandIds()).toEqual([]);
  } finally {
    finish.resolve();
  }
  const rejected = await writing;
  expect(rejected).toMatchObject({
    status: "rejected",
    reasonCode: "fault.omp.modelUnavailable",
    revisionAtDecision: before.revision,
    message: "无法应用当前项目的模型配置，请重新读取。",
  });
  expect(await duplicate).toEqual(rejected);
  const resumed = await waiting;
  expect(resumed).toMatchObject({
    status: "accepted",
    result: { type: "localCommand", name: "session" },
  });
  // 输入依赖模型裁决先落盘，不依赖两个调用 Promise 的回调顺序。
  expect(savedCommandIds()).toEqual([change.commandId, info.commandId]);
  const reopened = f.reopen();
  expect(await reopened.receipt(change)).toEqual(rejected);
  expect(await reopened.receipt(info)).toEqual(resumed);
  expect(await reopened.send(change)).toEqual(rejected);
  expect(await reopened.send(info)).toEqual(resumed);
  expect(savedCommandIds()).toEqual([change.commandId, info.commandId]);
  expect(probe).toHaveBeenCalledOnce();
  expect(await reopened.snapshot(sessionId)).toMatchObject({
    revision: before.revision,
    config: before.config,
    rows: before.rows,
  });
  expect(f.run).not.toHaveBeenCalled();
});

it("rejects unsupported role defaults without reserving a draft and clears a saved override without contacting the catalogue", async () => {
  const f = await fixture();
  const { owner } = f;
  const sessionId = "role-draft";
  const supported = vi
    .spyOn(f.engine.models, "supportsRoleModels")
    .mockResolvedValueOnce(false)
    .mockResolvedValueOnce(true);
  const invalid = create("create-unsupported-role", sessionId, {
    config: { roleModels: { slow: "missing/model" } },
  });
  const rejected = await owner.send(invalid);
  expect(rejected).toMatchObject({
    status: "rejected",
    reasonCode: "fault.command.capabilityUnsupported",
  });
  await expect(owner.snapshot(sessionId)).rejects.toThrow("会话不存在");
  const corrected = create("create-supported-role", sessionId, {
    config: { roleModels: { slow: "local/model" } },
  });
  expect(await owner.send(corrected)).toMatchObject({
    status: "accepted",
    result: { type: "createSession", sessionId },
  });
  const before = await owner.snapshot(sessionId);
  expect(before.config.roleModels).toEqual({ slow: "local/model" });
  const clear = {
    type: "switchRoleModels",
    commandId: "clear-role-override",
    sessionId,
    baseRevision: before.revision,
    payload: { roleModels: {} },
  } satisfies RevisionedCommand;
  supported.mockRejectedValue(new Error("catalogue offline"));
  const accepted = await owner.send(clear);
  expect(accepted).toMatchObject({ status: "accepted", revisionAtDecision: before.revision + 1 });
  expect(supported.mock.calls).toEqual([
    [{ slow: "missing/model" }, f.cwd],
    [{ slow: "local/model" }, f.cwd],
  ]);
  const reopened = f.reopen();
  expect(await reopened.snapshot(sessionId)).toMatchObject({
    config: { roleModels: {} },
    rows: before.rows,
  });
  expect(await reopened.send(clear)).toEqual(accepted);
  expect(await reopened.send(invalid)).toEqual(rejected);
  expect(await f.reopen("another-browser").receipt(clear)).toBe("unknown");
  expect(f.run).not.toHaveBeenCalled();
});

it("rejects an oversized UTF-8 submission before delivery and allows a smaller new command after restart", async () => {
  const f = await fixture();
  const { owner } = f;
  const sessionId = "byte-limit-draft";
  expect(await owner.send(create("create-byte-limit", sessionId))).toMatchObject({
    status: "accepted",
  });
  // The body is below the byte cap when counted as JS characters but above it in UTF-8.
  const tooLarge = input("oversized-command", sessionId, `/session ${"界".repeat(1_400_000)}`);
  const rejected = await owner.send(tooLarge);
  expect(rejected).toMatchObject({
    status: "rejected",
    reasonCode: "fault.chat.inputTooLarge",
    message: "消息过长，请分段发送。",
  });
  const reopened = f.reopen();
  expect(await reopened.receipt(tooLarge)).toEqual(rejected);
  expect(await reopened.send(input("shorter-command", sessionId, "/session info"))).toMatchObject({
    status: "accepted",
    result: { type: "localCommand", name: "session" },
  });
  expect(await reopened.snapshot(sessionId)).toMatchObject({
    revision: 0,
    rows: { totalCount: 0 },
  });
  expect(f.run).not.toHaveBeenCalled();
});

it("does not let a conflicting retry overwrite an in-flight native rename or expose its receipt to another browser", async () => {
  const f = await fixture();
  const { owner } = f;
  const { file, sessionId, initial } = await f.seedJournal();
  const saved = await readFile(file, "utf8");
  const entered = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  const open = f.sdk.SessionManager.open;
  vi.spyOn(f.sdk.SessionManager, "open").mockImplementation(async (...args) => {
    const manager = await open(...args);
    const setTitle = manager.setSessionName.bind(manager);
    manager.setSessionName = async (...name) => {
      entered.resolve();
      await finish.promise;
      return setTitle(...name);
    };
    return manager;
  });
  const rename = input("native-rename", sessionId, "/rename 新标题");
  const writing = owner.send(rename);
  await entered.promise;
  const duplicate = owner.send(rename);
  try {
    await expect(
      owner.send(input(rename.commandId, sessionId, "/rename 冲突标题")),
    ).rejects.toMatchObject({
      code: "BUSINESS_RULE_VIOLATION",
      message: "原生消息编号不能用于不同输入。",
    });
    expect(await owner.receipt(rename)).toBe("unknown");
    expect(await readFile(file, "utf8")).toBe(saved);
  } finally {
    finish.resolve();
  }
  const accepted = await writing;
  expect(accepted).toMatchObject({
    status: "accepted",
    result: { type: "localCommand", name: "rename", output: "会话已重命名为「新标题」。" },
  });
  expect(await duplicate).toEqual(accepted);
  const journal = await readFile(file, "utf8");
  expect(journal.slice(0, saved.length)).toBe(saved);
  expect(
    journal
      .slice(saved.length)
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line)),
  ).toMatchObject([
    { type: "title_change", title: "新标题", parentId: "original-message", attribution: "user" },
  ]);
  const reopened = f.reopen();
  expect(await reopened.snapshot(sessionId)).toMatchObject({
    meta: { title: "新标题", titleSource: "custom" },
    rows: initial.rows,
  });
  expect(await reopened.receipt(rename)).toEqual(accepted);
  expect(await f.reopen("another-browser").receipt(rename)).toBe("unknown");
  expect(f.run).not.toHaveBeenCalled();
});

it("leaves the native title unchanged when the rename's foreground execution has ended", async () => {
  const f = await fixture();
  const { file, sessionId, initial } = await f.seedJournal();
  const original = await readFile(file, "utf8");
  const stale = {
    ...input("rename-after-foreground-ended", sessionId, "/rename 不应落盘"),
    payload: { text: "/rename 不应落盘", expectedForegroundExecutionId: "completed-execution" },
  };
  const rejected = await f.owner.send(stale);
  expect(rejected).toMatchObject({ status: "rejected", reasonCode: "guard.chat.executionChanged" });
  expect(await readFile(file, "utf8")).toBe(original);

  const reopened = f.reopen();
  expect(await reopened.snapshot(sessionId)).toMatchObject({
    meta: initial.meta,
    rows: initial.rows,
  });
  expect(await reopened.send(stale)).toEqual(rejected);
  expect(await readFile(file, "utf8")).toBe(original);

  const valid = input("rename-with-fresh-intent", sessionId, "/rename 确认的新标题");
  expect(await reopened.send(valid)).toMatchObject({
    status: "accepted",
    result: { type: "localCommand", name: "rename" },
  });
  const updated = await readFile(file, "utf8");
  expect(updated.slice(0, original.length)).toBe(original);
  expect(
    updated
      .slice(original.length)
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line)),
  ).toMatchObject([
    {
      type: "title_change",
      title: "确认的新标题",
      parentId: "original-message",
      attribution: "user",
    },
  ]);
  expect(await f.reopen().snapshot(sessionId)).toMatchObject({
    meta: { title: "确认的新标题" },
    rows: initial.rows,
  });
  expect(f.run).not.toHaveBeenCalled();
});

it("rejects a rename while the foreground is stopping without mutating its native journal", async () => {
  const f = await fixture();
  const { owner } = f;
  const { file, sessionId, initial } = await f.seedJournal();
  const original = await readFile(file, "utf8");
  const enteredSettings = Promise.withResolvers<void>();
  const finishSettings = Promise.withResolvers<void>();
  const loadSettings = f.sdk.loadSessionSettings;
  vi.spyOn(f.sdk, "loadSessionSettings").mockImplementationOnce(async (...args) => {
    enteredSettings.resolve();
    await finishSettings.promise;
    return loadSettings(...args);
  });
  const foreground = Promise.withResolvers<string>();
  const interrupted = Promise.withResolvers<void>();
  const sub = await owner.service.subscribeConversationV4({ ...f.workspace, sessionId });
  const listener = owner.service.onDynamicConversationFrame(f.workspace)((wire) => {
    for (const { payload } of logicalFrames([wire])) {
      if (payload.kind !== "deltas") continue;
      for (const delta of payload.deltas) {
        if (delta.op !== "state.updated") continue;
        const control = delta.patch.control;
        const active = control?.activeWorks[0]?.foregroundExecutionId;
        if (active) foreground.resolve(active);
        if (control?.phase === "completedInterrupted") interrupted.resolve();
      }
    }
  });

  try {
    expect(await owner.send(input("foreground", sessionId, "准备现有回合"))).toMatchObject({
      status: "accepted",
      result: { type: "inputAccepted", delivery: "startNow" },
    });
    await enteredSettings.promise;
    expect(
      await owner.send({
        type: "stop",
        commandId: "stop-foreground",
        sessionId,
        payload: { expectedForegroundExecutionId: await foreground.promise },
      }),
    ).toMatchObject({ status: "accepted" });

    const rename = input("rename-while-stopping", sessionId, "/rename 停止中不应落盘");
    const nativeWrite = Promise.withResolvers<"native-write">();
    const applyRename = f.engine.rename.bind(f.engine);
    vi.spyOn(f.engine, "rename").mockImplementationOnce((...args) => {
      nativeWrite.resolve("native-write");
      return applyRename(...args);
    });
    const submitted = owner.send(rename);
    const decision = await Promise.race([submitted, nativeWrite.promise]);
    finishSettings.resolve();
    await interrupted.promise;
    await submitted;
    expect(decision).toMatchObject({ status: "rejected", reasonCode: "guard.session.busy" });
    expect(await owner.receipt(rename)).toEqual<typeof decision>(decision);
    expect(await readFile(file, "utf8")).toBe(original);
    const reopened = f.reopen();
    expect(await reopened.snapshot(sessionId)).toMatchObject({ meta: initial.meta });
    expect(await reopened.receipt(rename)).toEqual<typeof decision>(decision);
  } finally {
    finishSettings.resolve();
    listener.dispose();
    await owner.service.unsubscribeConversationV4({ ...f.workspace, subscriptionId: sub.ack.subscriptionId });
  }
});
