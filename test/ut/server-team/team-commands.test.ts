import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it, vi } from "bun:test";
import type {
  ConversationTopicWireCandidate,
} from "@zcode/shared/zcode-protocol-v4";
import { ProductionStore } from "../../../packages/server/src/aireq/production-store.js";
import { SessionRuntime, workspaceRefOf } from "../../../packages/server/src/native/runtime.js";
import { NativeZCodeAgentService } from "../../../packages/server/src/native/zcodeAgent.js";
import { OmpEngine } from "../../../packages/server/src/production/omp.js";
import { NativeStorage } from "../../../packages/server/src/production/native-storage.js";
import { engineHarness } from "../server-engine/harness.js";
import { logicalFrames, makeActiveTurn, makeSession, userRow, type Envelope } from "../server-native/helpers.js";

async function fixture(
  options: {
    catalogueUnavailable?: boolean;
  } = {},
) {
  const { root, cwd, store, trackStore, sdk, engine, journal } = await engineHarness();
  const workspace = workspaceRefOf({ workspacePath: cwd });
  // Local skill-discovery boundary only; real OMP configuration failure is exercised separately.
  if (!options.catalogueUnavailable) engine.skills = async () => [];
  const start = (database: ProductionStore, omp: OmpEngine) =>
    new NativeZCodeAgentService(
      new SessionRuntime(),
      undefined,
      { actorKey: () => "browser-owner", discussionDirectory: () => cwd },
      { store: database, engine: omp },
    );
  const service = start(store, engine);
  async function checkpoint() {
    // Copy exactly the committed SQLite state, even while an SDK operation has no final receipt.
    const data = join(root, "recovered");
    await mkdir(data);
    store.db.query("VACUUM INTO ?").run(join(data, "aireq.sqlite"));
    const recovered = trackStore(new ProductionStore("yellow", data, store.exchange));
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
    const sessionId = "discussion-session";
    const file = await journal(join(store.root, "omp-sessions", "discussion", "existing.jsonl"), { id: "existing", cwd }, [
      { type: "message", id: "entry-original", message: { role: "user", content: "已有讨论正文" } },
    ]);
    const runtime = (service as unknown as { runtime: SessionRuntime }).runtime;
    const session = makeSession(workspace, { sessionId, chatDirectory: cwd, phase: "completedSuccess", rows: [userRow(1, "已有讨论正文")] });
    runtime.sessions.set(sessionId, session);
    new NativeStorage(store, "discussion").saveSession(session);
    return { file, sessionId };
  }
  return { cwd, service, send, command, receipt, snapshot, checkpoint, seedConversation };
}

it("allows model and role switches during an active free-discussion turn", async () => {
  const h = await fixture();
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
    expect((await h.snapshot(sessionId)).config).toMatchObject({
      provider: "prov-live",
      model: "model-live",
      roleModels: { task: "prov-live/model-live" },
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

it("rejects first-command creation when the real skills probe cannot read project settings", async () => {
  const h = await fixture({ catalogueUnavailable: true });
  const cmd = h.command("unreadable-catalogue", null, {
    sessionId: "planned-discussion",
    firstInput: { text: "继续讨论" },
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
      h.command("info-with-file", sessionId, { text: "/session info", attachments }),
      "fault.command.unsupportedSlashCommand",
    ],
    [
      h.command("info-before-create", null, {
        sessionId: "uncreated-info",
        firstInput: { text: "/session info" },
      }),
      "fault.command.unsupportedSlashCommand",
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
    "uncreated-info",
    "uncreated-slash",
    "uncreated-external",
  ])
    await expect(h.snapshot(sessionId, recovered)).rejects.toThrow("会话不存在");
});

it("does not expose personal team mode in a fixed-workspace discussion", async () => {
  const h = await fixture();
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
