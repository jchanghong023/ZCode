import { appendFile, mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import type {
  CommandAck,
  ConversationSnapshot,
  ConversationTopicWireCandidate,
} from "@zcode/shared/zcode-protocol-v4";
import { ProductionStore } from "../../../packages/server/src/aireq/production-store.js";
import { SessionRuntime, workspaceRefOf } from "../../../packages/server/src/native/runtime.js";
import { NativeZCodeAgentService } from "../../../packages/server/src/native/zcodeAgent.js";
import { OmpEngine } from "../../../packages/server/src/production/omp.js";
import type { OmpTurn } from "../../../packages/server/src/production/omp-turn.js";
import { savedOmpTeam } from "../../../packages/server/src/production/omp-usage.js";
import { TuiChatConflict } from "../../../packages/server/src/production/tui-chat-history.js";
import { engineHarness } from "../server-engine/harness.js";
import { logicalFrames, makeActiveTurn, type Envelope } from "../server-native/helpers.js";

async function fixture(
  options: {
    discussion?: boolean;
    catalogueUnavailable?: boolean;
    beforeSettingsFailure?: () => Promise<void>;
  } = {},
) {
  const { root, cwd, sessions, store, sdk, engine, journal, open } = await engineHarness();
  const beforeSettingsFailure = options.beforeSettingsFailure;
  if (beforeSettingsFailure) {
    const loadSettings = sdk.loadSessionSettings;
    sdk.loadSessionSettings = async (...args) => {
      await beforeSettingsFailure();
      return loadSettings(...args);
    };
  }
  const workspace = workspaceRefOf({ workspacePath: cwd });
  const context = { actor: "browser-owner", connection: {} as object | undefined };
  const resolveDirectory = async (path: string) => {
    if (path !== cwd) throw new Error("工作区不在授权目录内。");
    return cwd;
  };
  const connection = {
    actorKey: () => context.actor,
    connection: () => context.connection,
  };
  // Local skill-discovery boundary only; real OMP configuration failure is exercised separately.
  if (!options.catalogueUnavailable) engine.skills = async () => [];
  const start = (database: ProductionStore, omp: OmpEngine) =>
    new NativeZCodeAgentService(
      new SessionRuntime(),
      undefined,
      options.discussion
        ? { ...connection, discussionDirectory: () => cwd }
        : { ...connection, resolveDirectory, tuiHistory: omp.tuiChatHistory() },
      { store: database, engine: omp },
    );
  const service = start(store, engine);
  async function checkpoint() {
    // Copy exactly the committed SQLite state, even while an SDK operation has no final receipt.
    const data = join(root, "recovered");
    await mkdir(data);
    store.db.query("VACUUM INTO ?").run(join(data, "aireq.sqlite"));
    const recovered = new ProductionStore("yellow", data, store.exchange);
    onTestFinished(() => recovered.db.close());
    return start(recovered, new OmpEngine(sdk, recovered));
  }
  function command(commandId: string, sessionId: string | null, payload: unknown): Envelope {
    return {
      commandId,
      sessionId,
      payload,
      clientId: "team-test-client",
      issuedAt: 1_800_000_000_000,
      type: sessionId === null ? "createSession" : "sendText",
    };
  }
  function send(envelope: Envelope, via = service) {
    return via.sendConversationCommandV4({ ...workspace, envelope });
  }
  async function receipt({ sessionId, commandId }: Envelope, via = service) {
    const key = { sessionId, commandId };
    const { results } = await via.queryConversationCommandsV4({ ...workspace, commands: [key] });
    return results[0]?.result;
  }
  async function snapshot(sessionId: string, via = service) {
    const frames: ConversationTopicWireCandidate[] = [];
    const listener = via.onDynamicConversationFrame(workspace)((frame) => frames.push(frame));
    try {
      const {
        ack: { subscriptionId },
      } = await via.subscribeConversationV4({ ...workspace, sessionId });
      try {
        const frame = logicalFrames(frames).find(
          (entry) => entry.subscriptionId === subscriptionId,
        );
        if (frame?.payload.kind !== "snapshot") throw new Error("No conversation snapshot");
        return frame.payload.snapshot;
      } finally {
        await via.unsubscribeConversationV4({ ...workspace, subscriptionId });
      }
    } finally {
      listener.dispose();
    }
  }
  async function seedConversation() {
    const file = await journal(join(sessions, "team-history.jsonl"), { id: "team-native", cwd }, [
      { type: "message", id: "entry-original", message: { role: "user", content: "已有讨论正文" } },
    ]);
    const [directory] = await service.listRecentChatSessions();
    const sessionId = directory?.sessions[0]?.sessionId;
    if (!sessionId) throw new Error("Native journal was not listed");
    await snapshot(sessionId);
    return { file, sessionId };
  }

  // The external boundary is a journal control, not an Agent: only read and append mode records.
  // Authorization, receipts and Web session projections stay in production code.
  function installJournalControl(afterWrite?: () => Promise<void>) {
    engine.toggleTeam = async (turn: OmpTurn, confirm: boolean) => {
      const file = turn.tuiSource?.file ?? join(sessions, "web-team.jsonl");
      const newJournal = !turn.tuiSource?.file;
      if (newJournal) await journal(file, { id: "web-team-native", cwd });
      const writer = turn.writer ?? (await open(file));
      try {
        if (writer.isOwnedElsewhere()) throw new TuiChatConflict(TuiChatConflict.busyMessage);
        const before = savedOmpTeam(writer);
        turn.onTeamState?.(before.enabled, before.entryId);
        if (
          before.enabled !== turn.expectedTeamEnabled ||
          (before.enabled && before.entryId !== turn.expectedTeamEntryId)
        )
          throw new TuiChatConflict("团队模式已变更，请查看当前状态后重试。");
        if (before.enabled && !confirm) return { ...before, needsConfirmation: true, output: "" };
        const enabled = !before.enabled;
        const entryId = `mode-${writer.getEntries().length + 1}`;
        await appendFile(
          file,
          JSON.stringify({
            type: "mode_change",
            id: entryId,
            parentId: writer.getLeafId(),
            mode: enabled ? "vibe" : "build",
            ...(enabled && { data: { workModeId: "team" } }),
          }) + "\n",
        );
        await afterWrite?.();
        if (newJournal)
          turn.onSharedFile?.({ root: sessions, file, nativeId: writer.getSessionId() });
        turn.onTeamState?.(enabled, entryId);
        return { enabled, entryId, needsConfirmation: false, output: "" };
      } finally {
        await writer.close();
      }
    };
  }

  return {
    cwd,
    sessions,
    workspace,
    context,
    service,
    open,
    checkpoint,
    command,
    send,
    receipt,
    snapshot,
    seedConversation,
    installJournalControl,
  };
}

function teamConfig(snapshot: ConversationSnapshot) {
  const team = snapshot.config.team;
  if (!team) throw new Error("No team mode in conversation configuration");
  return team;
}

function exitToken(ack: CommandAck) {
  expect(ack).toMatchObject({
    status: "accepted",
    result: { name: "team", output: expect.stringContaining("退出会停止") },
  });
  if (ack.result?.type !== "localCommand" || !ack.result.teamExitToken)
    throw new Error("No team exit confirmation token");
  return ack.result.teamExitToken;
}

it("allows model and role switches during an active free-discussion turn", async () => {
  const h = await fixture({ discussion: true });
  const sessionId = "discussion-live-model";
  await expect(
    h.send(h.command("create-live-discussion", null, { sessionId })),
  ).resolves.toMatchObject({ status: "accepted" });
  const runtime = (h.service as unknown as { runtime: SessionRuntime }).runtime;
  const engine = (h.service as unknown as { production: { engine: OmpEngine } }).production.engine;
  const session = runtime.sessions.get(sessionId);
  if (!session) throw new Error("Missing seeded discussion session");
  const active = makeActiveTurn("turn-live-discussion");
  session.activeTurn = active;
  const refresh = vi.spyOn(engine.models, "refreshSessionModelCatalogue").mockResolvedValue(true);
  const config = vi.spyOn(engine.models, "config").mockImplementation((selection) =>
    selection
      ? {
          provider: selection.providerId,
          model: selection.modelId,
          thought: selection.options?.reasoningLevel ?? "default",
          thoughtLevels: ["default"],
          modelSelection: selection,
        }
      : null,
  );
  const liveSwitch = vi.spyOn(engine, "switchLiveSessionModel").mockResolvedValue(true);
  const supportsRoles = vi.spyOn(engine.models, "supportsRoleModels").mockResolvedValue(true);
  const liveRoles = vi.spyOn(engine, "switchLiveSessionRoles").mockResolvedValue(true);
  try {
    const modelAck = await h.send({
      ...h.command("switch-live-model", sessionId, {
        provider: "prov-live",
        model: "model-live",
        thought: "default",
      }),
      type: "switchModelConfig",
      baseRevision: session.revision,
    });
    expect(modelAck.status).toBe("accepted");
    expect(liveSwitch).toHaveBeenCalledWith(
      "chat",
      sessionId,
      expect.objectContaining({ provider: "prov-live", model: "model-live" }),
      false,
    );
    expect(session.config).toMatchObject({ provider: "prov-live", model: "model-live" });

    const roleAck = await h.send({
      ...h.command("switch-live-roles", sessionId, {
        roleModels: { task: "prov-live/model-live" },
      }),
      type: "switchRoleModels",
      baseRevision: session.revision,
    });
    expect(roleAck.status).toBe("accepted");
    expect(liveRoles).toHaveBeenCalledWith("chat", sessionId, {
      task: "prov-live/model-live",
    });
  } finally {
    active.controller.abort();
    refresh.mockRestore();
    config.mockRestore();
    liveSwitch.mockRestore();
    supportsRoles.mockRestore();
    liveRoles.mockRestore();
  }
});

it("coalesces a concurrent /team first submission, then restores its create receipt and mode without a second toggle", async () => {
  const h = await fixture();
  const written = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  h.installJournalControl(async () => {
    written.resolve();
    await release.promise;
  });
  const cmd = h.command("create-team", null, {
    sessionId: "new-team",
    firstInput: { text: "  /team\n  " },
  });
  const original = h.send(cmd);
  let duplicate: Promise<CommandAck> | undefined;
  try {
    await Promise.race([
      written.promise,
      original.then(() => {
        throw new Error("Team operation completed without a journal write");
      }),
    ]);
    expect(await h.receipt(cmd)).toBe("unknown");
    duplicate = h.send(cmd);
    await expect(h.send({ ...cmd, payload: { sessionId: "different-team" } })).rejects.toThrow(
      "原生消息编号不能用于不同输入",
    );
  } finally {
    release.resolve();
  }
  const ack = await original;
  expect(await duplicate).toEqual(ack);
  expect(ack).toMatchObject({
    status: "accepted",
    result: { type: "createSession", sessionId: "new-team", workspace: h.workspace },
  });
  expect(ack.result).not.toHaveProperty("input");
  const snapshot = await h.snapshot("new-team");
  expect(snapshot.rows.totalCount).toBe(0);
  expect(teamConfig(snapshot).enabled).toBe(true);
  const file = join(h.sessions, "web-team.jsonl");
  const journal = await readFile(file, "utf8");
  expect(journal.trimEnd().split("\n")).toHaveLength(2);
  const recovered = await h.checkpoint();
  expect(await h.receipt(cmd, recovered)).toEqual(ack);
  expect(await h.send(cmd, recovered)).toEqual(ack);
  expect(teamConfig(await h.snapshot("new-team", recovered))).toEqual(teamConfig(snapshot));
  expect(await readFile(file, "utf8")).toBe(journal);
});

it("binds exit consent to the originating connection and actor and persists the final mode and rejection receipts", async () => {
  const h = await fixture();
  const { sessionId, file } = await h.seedConversation();
  h.installJournalControl();
  const team = (id: string, payload: object = {}) =>
    h.command(id, sessionId, { text: "/team", ...payload });
  expect(await h.send(team("enable"))).toMatchObject({
    status: "accepted",
    result: { name: "team", output: "团队模式已开启。" },
  });
  const enabled = teamConfig(await h.snapshot(sessionId));
  const current = { teamVersion: enabled.version };
  const before = await readFile(file, "utf8");
  const duplicateTask = team("task-while-enabled", { ...current, text: "/team 继续检查" });
  expect(await h.send(duplicateTask)).toMatchObject({
    status: "rejected",
    reasonCode: "fault.command.invalidArguments",
    message: "团队模式已开启，请直接发送任务正文。",
  });
  expect(await h.send(team("old-mode", { teamVersion: "previous-mode" }))).toMatchObject({
    status: "rejected",
    reasonCode: "proto.staleRevision",
  });
  expect(
    await h.send(
      team("finished-execution", { ...current, expectedForegroundExecutionId: "ended-turn" }),
    ),
  ).toMatchObject({
    status: "rejected",
    reasonCode: "guard.chat.executionChanged",
    message: expect.stringContaining("草稿已保留"),
  });

  const confirm = team("ask-first", current);
  const prompt = await h.send(confirm);
  const token = exitToken(prompt);
  expect(await h.send(confirm)).toEqual(prompt);
  expect(await h.receipt(confirm)).toEqual(prompt);
  const initialConnection = h.context.connection;
  h.context.connection = {};
  const reconnect = team("different-connection", { ...current, teamExitToken: token });
  const reconnectAck = await h.send(reconnect);
  expect(reconnectAck).toMatchObject({ status: "rejected", reasonCode: "proto.staleRevision" });
  h.context.connection = initialConnection;
  h.context.actor = "different-actor";
  expect(await h.receipt(confirm)).toBe("unknown");
  expect(await h.send(team("different-actor", { ...current, teamExitToken: token }))).toMatchObject(
    { status: "rejected", reasonCode: "proto.staleRevision" },
  );
  h.context.actor = "browser-owner";
  expect(await readFile(file, "utf8")).toBe(before);
  expect(teamConfig(await h.snapshot(sessionId))).toEqual(enabled);

  const tampered = exitToken(await h.send(team("ask-for-token", current)));
  expect(
    await h.send(team("wrong-token", { ...current, teamExitToken: `${tampered}-changed` })),
  ).toMatchObject({ status: "rejected", reasonCode: "proto.staleRevision" });
  expect(
    await h.send(team("consumed-token", { ...current, teamExitToken: tampered })),
  ).toMatchObject({ status: "rejected", reasonCode: "proto.staleRevision" });
  const second = exitToken(await h.send(team("ask-again", current)));
  const exit = team("confirmed-exit", { ...current, teamExitToken: second });
  const exited = await h.send(exit);
  expect(exited).toMatchObject({
    status: "accepted",
    result: { name: "team", output: "团队模式已退出。" },
  });
  const after = await h.snapshot(sessionId);
  expect(teamConfig(after).enabled).toBe(false);
  expect(teamConfig(after).version).not.toBe(enabled.version);
  expect(
    after.rows.window.filter((row) => row.kind === "userInput").map((row) => row.text),
  ).toEqual(["已有讨论正文"]);
  const journal = await readFile(file, "utf8");
  expect(journal.startsWith(before)).toBe(true);
  expect(journal.slice(before.length).trimEnd().split("\n")).toHaveLength(1);
  const recovered = await h.checkpoint();
  expect(await h.send(exit, recovered)).toEqual(exited);
  expect(await h.receipt(reconnect, recovered)).toEqual(reconnectAck);
  expect(teamConfig(await h.snapshot(sessionId, recovered))).toEqual(teamConfig(after));
  expect(await readFile(file, "utf8")).toBe(journal);
});

it("recovers a committed native toggle with an unknown receipt without reversing the journal", async () => {
  const h = await fixture();
  const { sessionId, file } = await h.seedConversation();
  const written = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  h.installJournalControl(async () => {
    written.resolve();
    await release.promise;
  });
  const cmd = h.command("interrupted-toggle", sessionId, { text: "/team" });
  const live = h.send(cmd);
  const duplicate = h.send(cmd);
  try {
    await Promise.race([
      written.promise,
      live.then(() => {
        throw new Error("No interruption window");
      }),
    ]);
    const journal = await readFile(file, "utf8");
    const recovered = await h.checkpoint();
    expect(await h.receipt(cmd, recovered)).toBe("unknown");
    expect(teamConfig(await h.snapshot(sessionId, recovered)).enabled).toBe(true);
    await expect(h.send(cmd, recovered)).resolves.toMatchObject({
      status: "failed",
      reasonCode: "fault.command.queryUnavailable",
    });
    expect(await h.receipt(cmd, recovered)).toBe("unknown");
    expect(await readFile(file, "utf8")).toBe(journal);
  } finally {
    release.resolve();
    const [ack, repeated] = await Promise.all([live, duplicate]);
    expect(ack).toMatchObject({ status: "accepted", result: { name: "team" } });
    expect(repeated).toEqual(ack);
  }
});

it.each(["createSession", "sendText"] as const)(
  "%s admits a team task, but preserves its draft if OMP cannot start",
  async (type) => {
    const allowSettingsRead = Promise.withResolvers<void>();
    const h = await fixture({ beforeSettingsFailure: () => allowSettingsRead.promise });
    const creating = type === "createSession";
    const sessionId = creating ? "team-task-first" : (await h.seedConversation()).sessionId;
    h.installJournalControl();
    const task = "检查差异\n整理发现";
    const cmd = creating
      ? h.command("start-team-task", null, { sessionId, firstInput: { text: `/team ${task}` } })
      : h.command("start-team-task", sessionId, { text: `/team ${task}` });
    const failed = Promise.withResolvers<void>();
    const frames: ConversationTopicWireCandidate[] = [];
    const stream = h.service.onDynamicConversationFrame(h.workspace)((frame) => frames.push(frame));
    const listener = h.service.onDynamicChatTurnState(sessionId)((status) => {
      if (status?.state === "interrupted") failed.resolve();
    });
    let subscriptionId: string | undefined;
    try {
      const ack = await h.send(cmd);
      expect(ack).toMatchObject({
        status: "accepted",
        result: creating
          ? { type, sessionId, input: { delivery: "startNow", inputId: expect.any(String) } }
          : { type: "inputAccepted", delivery: "startNow", inputId: expect.any(String) },
      });
      const { ack: subscription } = await h.service.subscribeConversationV4({
        ...h.workspace,
        sessionId,
      });
      subscriptionId = subscription.subscriptionId;
      allowSettingsRead.resolve();
      await failed.promise;
      const rows = logicalFrames(frames)
        .filter((frame) => frame.subscriptionId === subscriptionId)
        .flatMap(({ payload }) => (payload.kind === "deltas" ? payload.deltas : []))
        .flatMap((delta) => (delta.op === "row.appended" ? [delta.row] : []));
      expect(rows).toContainEqual(
        expect.objectContaining({
          kind: "assistantText",
          state: "failed",
          text: expect.stringContaining("团队模式已开启，但任务未交付"),
        }),
      );
      const state = await h.snapshot(sessionId);
      expect(teamConfig(state).enabled).toBe(true);
      expect(state.queue.returnedInputs).toEqual([
        { sourceCommandId: cmd.commandId, text: task, attachments: [] },
      ]);
      expect(
        state.rows.window.filter((row) => row.kind === "userInput").map((row) => row.text),
      ).toEqual(creating ? [] : ["已有讨论正文"]);
      const recovered = await h.checkpoint();
      expect(await h.send(cmd, recovered)).toEqual(ack);
      // Neither replay nor the failure should turn the local mode command into a second input.
      const restored = await h.snapshot(sessionId, recovered);
      expect(teamConfig(restored)).toEqual(teamConfig(state));
      expect(restored.queue.returnedInputs).toEqual(state.queue.returnedInputs);
    } finally {
      allowSettingsRead.resolve();
      stream.dispose();
      listener.dispose();
      if (subscriptionId)
        await h.service.unsubscribeConversationV4({ ...h.workspace, subscriptionId });
    }
  },
);

it("rejects team starts during a real foreground preparation, and toggles while it is stopping", async () => {
  const allowSettingsRead = Promise.withResolvers<void>();
  const h = await fixture({ beforeSettingsFailure: () => allowSettingsRead.promise });
  const { sessionId, file } = await h.seedConversation();
  const before = await readFile(file, "utf8");
  const foreground = Promise.withResolvers<string>();
  const stopped = Promise.withResolvers<void>();
  const listener = h.service.onDynamicChatTurnState(sessionId)((status) => {
    if (status?.state === "busy") foreground.resolve(status.turnId);
    if (status?.state === "interrupted") stopped.resolve();
  });
  const task = h.command("team-busy", sessionId, { text: "/team 检查" });
  const toggle = h.command("team-stopping", sessionId, { text: "/team" });
  try {
    await expect(
      h.send(h.command("foreground", sessionId, { text: "检查当前方案" })),
    ).resolves.toMatchObject({
      status: "accepted",
      result: { type: "inputAccepted", delivery: "startNow" },
    });
    const execution = await foreground.promise;
    const busy = await h.send(task);
    expect(busy).toMatchObject({ status: "rejected", reasonCode: "guard.session.busy" });
    await expect(
      h.send({
        ...h.command("stop-foreground", sessionId, { expectedForegroundExecutionId: execution }),
        type: "stop",
      }),
    ).resolves.toMatchObject({ status: "accepted" });
    const stopping = await h.send(toggle);
    expect(stopping).toMatchObject({ status: "rejected", reasonCode: "guard.session.busy" });
    allowSettingsRead.resolve();
    await stopped.promise;
    expect((await h.snapshot(sessionId)).config.team?.enabled).not.toBe(true);
    const recovered = await h.checkpoint();
    expect(await h.send(task, recovered)).toEqual(busy);
    expect(await h.send(toggle, recovered)).toEqual(stopping);
    expect(await readFile(file, "utf8")).toBe(before);
  } finally {
    allowSettingsRead.resolve();
    listener.dispose();
  }
});

it("records native write conflicts and configuration failures without delivering a team command", async () => {
  const h = await fixture();
  const { sessionId, file } = await h.seedConversation();
  const original = await readFile(file, "utf8");
  const externalWriter = await h.open(file);
  try {
    if (externalWriter.isOwnedElsewhere())
      throw new Error("Unable to acquire fixture journal lease");
    const cmd = h.command("locked-team", sessionId, { text: "/team" });
    const ack = await h.send(cmd);
    expect(ack).toMatchObject({
      status: "rejected",
      reasonCode: "guard.session.busy",
      message: TuiChatConflict.busyMessage,
    });
    expect(await h.receipt(cmd)).toEqual(ack);
  } finally {
    await externalWriter.close();
  }
  const cmd = h.command("team-settings-unavailable", sessionId, { text: "/team" });
  const rejected = await h.send(cmd);
  expect(rejected).toMatchObject({
    status: "rejected",
    reasonCode: "fault.command.teamUnavailable",
    message: "OMP 会话启动失败，请联系管理员查看服务端日志。",
  });
  expect(await h.receipt(cmd)).toEqual(rejected);
  h.context.connection = undefined;
  expect(
    await h.send(h.command("not-personal-connection", sessionId, { text: "/team" })),
  ).toMatchObject({ status: "rejected", reasonCode: "fault.command.capabilityUnsupported" });
  const inspect = await h.open(file);
  try {
    expect(inspect.isOwnedElsewhere()).toBe(false);
  } finally {
    await inspect.close();
  }
  expect((await h.snapshot(sessionId)).config.team?.enabled).not.toBe(true);
  expect(await readFile(file, "utf8")).toBe(original);
});

it("rejects first-command creation when the real skills probe cannot read project settings", async () => {
  const h = await fixture({ catalogueUnavailable: true });
  const cmd = h.command("unreadable-catalogue", null, {
    sessionId: "planned-team",
    firstInput: { text: "/team" },
  });
  const ack = await h.send(cmd);
  expect(ack).toMatchObject({
    status: "rejected",
    reasonCode: "fault.omp.skillCatalogueUnavailable",
    message: "无法读取 OMP 技能目录，请稍后重试。",
  });
  expect(await h.receipt(cmd)).toEqual(ack);
  const recovered = await h.checkpoint();
  expect(await h.send(cmd, recovered)).toEqual(ack);
  expect(await h.service.listRecentChatSessions()).toEqual([]);
});

it("persists web slash guards without creating a session or treating control text as a user message", async () => {
  const h = await fixture();
  const { sessionId, file } = await h.seedConversation();
  const before = await h.snapshot(sessionId);
  const attachments = [
    { ref: "sha256:uploaded", fileName: "notes.txt", mime: "text/plain", bytes: 6 },
  ];
  const cases = [
    [
      h.command("team-with-file", sessionId, { text: "/team", attachments }),
      "fault.command.invalidAttachment",
    ],
    [
      h.command("create-team-with-file", null, {
        sessionId: "uncreated-attachment",
        firstInput: { text: "/team", attachments },
      }),
      "fault.command.invalidAttachment",
    ],
    [
      h.command("info-with-file", sessionId, { text: "/session info", attachments }),
      "fault.command.capabilityUnsupported",
    ],
    [
      h.command("version-without-team", sessionId, { text: "/session info", teamVersion: "old" }),
      "fault.command.capabilityUnsupported",
    ],
    [
      h.command("info-before-create", null, {
        sessionId: "uncreated-info",
        firstInput: { text: "/session info" },
      }),
      "guard.command.sessionRequired",
    ],
    [
      h.command("unsupported-before-create", null, {
        sessionId: "uncreated-slash",
        firstInput: { text: "/teams" },
      }),
      "fault.command.unsupportedSlashCommand",
    ],
    [
      h.command("team-with-forced-cwd", null, {
        sessionId: "uncreated-external",
        cwd: h.cwd,
        firstInput: { text: "/team" },
      }),
      "fault.command.capabilityUnsupported",
    ],
    [
      h.command("team-malformed-token", sessionId, { text: "/team", teamExitToken: "" }),
      "fault.command.invalidEnvelope",
    ],
  ] as const;
  const journal = await readFile(file, "utf8");
  for (const [cmd, reasonCode] of cases) {
    const ack = await h.send(cmd);
    expect(ack).toMatchObject({ status: "rejected", reasonCode });
    expect(await h.receipt(cmd)).toEqual(ack);
  }
  const recovered = await h.checkpoint();
  for (const [cmd, reasonCode] of cases)
    expect(await h.receipt(cmd, recovered)).toMatchObject({ status: "rejected", reasonCode });
  expect(await h.snapshot(sessionId, recovered)).toMatchObject({
    revision: before.revision,
    config: before.config,
    rows: before.rows,
  });
  expect(await readFile(file, "utf8")).toBe(journal);
  for (const sessionId of [
    "uncreated-attachment",
    "uncreated-info",
    "uncreated-slash",
    "uncreated-external",
  ])
    await expect(h.snapshot(sessionId, recovered)).rejects.toThrow("会话不存在");
});

it("does not expose personal team mode in a fixed-workspace discussion", async () => {
  const h = await fixture({ discussion: true });
  const cmd = h.command("discussion-team", null, {
    sessionId: "discussion-draft",
    firstInput: { text: "/team" },
  });
  const ack = await h.send(cmd);
  expect(ack).toMatchObject({
    status: "rejected",
    reasonCode: "fault.command.unsupportedSlashCommand",
  });
  expect(await h.receipt(cmd)).toEqual(ack);
  expect(await h.service.listRecentChatSessions()).toEqual([]);
});
