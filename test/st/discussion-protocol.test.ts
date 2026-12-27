import { expect, it } from "bun:test";
import type { ModelLevelChoice } from "@zcode/client/aireq";
import { IModelSelectionService, IZCodeAgentService } from "@zcode/services";
import { IAIReqService } from "@zcode/services/aireq";
import {
  PROTOCOL_V4_LIMITS,
  conversationTopicWireFrameSchema,
  measureTopicNotificationEnvelopeBytes,
  webCommandAckSchema,
  type CommandKey,
  type ConversationTopicWireFrame,
  type ModelSelection,
  type RoleModels,
} from "@zcode/shared/zcode-protocol-v4";
import { readRequirement } from "./business.js";
import {
  connectDiscussionST,
  connectST,
  expectRetiredAgentRpc,
  expectRpcUnavailable,
  unique,
  waitUntil,
  type DiscussionSTClient,
} from "./client.js";
import { config, requireConfig } from "./config.js";
import {
  expectNativeSkillInput,
  expectCapabilityRejected,
  expectNativeSlashRejections,
  expectNativeTurnWork,
  expectRetiredConversationCommands,
  initializeNative,
  openNative,
  openNativeSession,
  readNativeCommandCatalog,
  requireAccepted,
  requireRejected,
  type NativeSession,
} from "./native.js";

function chatCreateRequest(
  client: DiscussionSTClient,
  workspacePath: string,
  text: string,
  modelSelection?: ModelSelection,
  roleModels?: RoleModels,
) {
  return {
    workspacePath,
    envelope: {
      sessionId: null,
      commandId: unique("chat-create"),
      clientId: client.clientId,
      issuedAt: Date.now(),
      type: "createSession" as const,
      payload: {
        firstInput: { text },
        ...(modelSelection || roleModels
          ? {
              config: {
                ...(modelSelection && { modelSelection }),
                ...(roleModels && { roleModels }),
              },
            }
          : {}),
      },
    },
  };
}

async function createChatSession(
  client: DiscussionSTClient,
  workspacePath: string,
  text: string,
  modelSelection?: ModelSelection,
  roleModels?: RoleModels,
) {
  const ack = webCommandAckSchema
    .strict()
    .parse(
      await client.agent.sendConversationCommandV4(
        chatCreateRequest(client, workspacePath, text, modelSelection, roleModels),
      ),
    );
  requireAccepted(ack);
  if (ack.result?.type !== "createSession" || !ack.result.workspace)
    throw new Error("ST 未收到自由讨论的会话与工作目录");
  return { ...ack.result.workspace, sessionId: ack.result.sessionId };
}

it("recovers discussion first-send and session receipts on reconnect without re-sending", async () => {
  const client = await connectDiscussionST();
  let native: NativeSession | undefined;
  let reconnected: DiscussionSTClient | undefined;
  let other: DiscussionSTClient | undefined;
  try {
    const service = client.agent;
    await initializeNative(service, client.clientId);
    const workspacePath = ".";
    const draftCatalog = await readNativeCommandCatalog(service, { workspacePath });
    const skill = draftCatalog.find(({ source }) => source === "skill");
    if (!skill) throw new Error("ST 返回的命令目录缺少技能");
    expect(skill.name).toMatch(/^skill:/);

    const recentBefore = await service.listRecentChatSessions();
    for (const text of [
      "/team",
      "/session",
      "/rename 不应命名",
      `/skill:${unique("unknown-first")}`,
    ]) {
      requireRejected(
        webCommandAckSchema
          .strict()
          .parse(
            await service.sendConversationCommandV4(chatCreateRequest(client, workspacePath, text)),
          ),
      );
    }
    expect(await service.listRecentChatSessions()).toEqual(recentBefore);

    const firstText = `/${skill!.name} 核对浏览器使用说明`;
    const request = chatCreateRequest(client, workspacePath, firstText);
    const createAck = webCommandAckSchema
      .strict()
      .parse(await service.sendConversationCommandV4(request));
    requireAccepted(createAck);
    if (createAck.result?.type !== "createSession" || !createAck.result.workspace)
      throw new Error("ST 未收到自由讨论的创建回执及工作目录");
    const { sessionId } = createAck.result;
    const target = { ...createAck.result.workspace, sessionId };
    native = await openNativeSession(service, client.clientId, sessionId, target);
    expect((await native.waitIdle()).control.phase).toBe("completedSuccess");
    const secondText = unique("chat-receipt");
    const secondId = unique("chat-continue");
    const sendAck = await native.send("sendText", { text: secondText }, { commandId: secondId });
    requireAccepted(sendAck);
    expectNativeTurnWork(native, await native.waitIdle(), secondId);
    await native.close();
    native = undefined;
    await client.close();

    reconnected = await connectDiscussionST(undefined, undefined, client.clientId);
    const resumed = reconnected.agent;
    await initializeNative(resumed, reconnected.clientId);
    const firstKey = { sessionId: null, commandId: request.envelope.commandId };
    await expect(resumed.queryConversationCommandsV4({
      workspacePath: "docs",
      commands: [firstKey],
    })).rejects.toThrow();
    const secondKey = { sessionId, commandId: secondId };
    const wrongBucket = { sessionId, commandId: request.envelope.commandId };
    const commands: CommandKey[] = [firstKey, secondKey, wrongBucket];
    expect(await resumed.queryConversationCommandsV4({ workspacePath: target.workspacePath, commands })).toStrictEqual({
      results: [
        { key: firstKey, result: createAck },
        { key: secondKey, result: sendAck },
        { key: wrongBucket, result: "unknown" },
      ],
    });
    for (const extra of [{ clock: true }, { remoteSessionId: sessionId }]) {
      expect(
        await reconnected.probeRpc(
          "call",
          IZCodeAgentService.channelName,
          "queryConversationCommandsV4",
          [{ workspacePath: target.workspacePath, commands: [firstKey], ...extra }],
        ),
      ).toMatchObject({ code: "INVALID_ARGUMENT" });
    }
    const rows = await resumed.conversationRowsRangeV4({ ...target, limit: 60 });
    const inputs = rows.rows.filter((row) => row.kind === "userInput");
    expect(inputs).toEqual([
      expect.objectContaining({
        text: firstText,
        clientId: client.clientId,
        sourceCommandId: firstKey.commandId,
      }),
      expect.objectContaining({
        text: secondText,
        clientId: client.clientId,
        sourceCommandId: secondId,
      }),
    ]);
    for (const input of inputs) {
      const turnRows = rows.rows.filter((row) => row.turnId === input.turnId);
      expect(turnRows).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            kind: "turnHeader",
            sourceCommandId: input.sourceCommandId,
            state: "completedSuccess",
          }),
          expect.objectContaining({
            kind: "assistantText",
            state: "complete",
            text: expect.stringMatching(/\S/),
          }),
        ]),
      );
    }
    const catalog = await readNativeCommandCatalog(resumed, target);
    expect(catalog).toContainEqual(skill);
    native = await openNativeSession(resumed, reconnected.clientId, sessionId, target);
    const before = await expectNativeSlashRejections(native);
    expectCapabilityRejected(await native.send("renameSession", { title: "不应改名" }));
    expect((await native.snapshot()).meta).toEqual(before.meta);
    await expectNativeSkillInput(native, client.clientId, catalog);

    other = await connectDiscussionST(undefined, config.otherEmployeeId);
    const otherService = other.agent;
    await initializeNative(otherService, other.clientId);
    for (const key of [firstKey, secondKey]) {
      const read = await otherService
        .queryConversationCommandsV4({ workspacePath: target.workspacePath, commands: [key] })
        .then(
          (value) => ({ status: "read" as const, value }),
          (error: unknown) => ({ status: "rejected" as const, error }),
        );
      if (read.status === "rejected") {
        expect(read.error).toBeInstanceOf(Error);
      } else {
        expect(read.value).toStrictEqual({ results: [{ key, result: "unknown" }] });
      }
    }
    expect(await readNativeCommandCatalog(otherService, target)).toContainEqual(skill);
  } finally {
    try {
      await native?.close();
    } finally {
      await Promise.all([client.close(), reconnected?.close(), other?.close()]);
    }
  }
});

it("rejects retired RPC members and commands without changing free discussion", async () => {
  const client = await connectDiscussionST();
  let native: NativeSession | undefined;
  try {
    const service = client.agent;
    await initializeNative(service, client.clientId);
    const target = await createChatSession(client, ".", "请整理讨论目标。");
    native = await openNativeSession(service, client.clientId, target.sessionId, target);
    await expectRetiredAgentRpc(client.probeRpc, target);
    const before = await native.waitIdle();
    expect(
      (await service.listRecentChatSessions()).flatMap(({ sessions }) => sessions),
    ).toContainEqual(expect.objectContaining({ sessionId: target.sessionId }));
    await expectRetiredConversationCommands(native, before);
    expect(
      (await service.listRecentChatSessions()).flatMap(({ sessions }) => sessions),
    ).toContainEqual(expect.objectContaining({ sessionId: target.sessionId }));
  } finally {
    try {
      await native?.close();
    } finally {
      await client.close();
    }
  }
});

it("uses the draft model on first send and keeps a switched model in native history", async () => {
  const client = await connectDiscussionST();
  try {
    const agent = client.agent;
    await initializeNative(agent, client.clientId);
    const catalog = await client.models.getView();
    const provider = catalog.providers.find((item) => item.models.length >= 2)!;
    const first = provider.models.find(
      (model) => model.modelId !== catalog.effectiveSelection?.modelId,
    )!;
    const second = provider.models.find((model) => model.modelId !== first.modelId)!;
    const target = await createChatSession(client, ".", "首轮选用草稿模型", {
      providerId: provider.providerId,
      modelId: first.modelId,
    });
    const native = await openNativeSession(agent, client.clientId, target.sessionId, target);
    try {
      const initial = await native.waitIdle();
      expect(initial.config.modelSelection?.modelId).toBe(first.modelId);
      requireAccepted(
        await native.send("switchModelConfig", {
          provider: provider.providerId,
          model: second.modelId,
          thought: second.config.optionSpecs.reasoningLevel!.values[0],
        }),
      );
      requireAccepted(await native.send("sendText", { text: "切换后继续会话" }));
      await native.waitIdle();
    } finally {
      await native.close();
    }
    const reopened = await openNativeSession(agent, client.clientId, target.sessionId, target);
    try {
      const history = await reopened.snapshot();
      expect(history.config.modelSelection).toMatchObject({
        modelId: second.modelId,
        options: { reasoningLevel: second.config.optionSpecs.reasoningLevel!.values[0] },
      });
      expect(
        history.rows.window.filter((row) => row.kind === "assistantText").map((row) => row.model),
      ).toEqual([first.modelId, second.modelId]);
    } finally {
      await reopened.close();
    }
  } finally {
    await client.close();
  }
});

const modelLevelProvider = "vidaimock-e2e";
const modelLevelPrompt = "Chat E2E controls selected model";
const toolsHigh: ModelLevelChoice = {
  providerId: modelLevelProvider,
  modelId: "zcode-tools",
  thought: "high",
};

it("keeps private model mutations off the workbench and discussion connections", async () => {
  const [workbench, discussion] = await Promise.all([connectST(), connectDiscussionST()]);
  try {
    const channel = IModelSelectionService.channelName;
    expect(await workbench.services.modelSelectionService.getView()).toHaveProperty("providers");
    await expectRpcUnavailable(workbench.probeRpc, "call", channel, "getModelLevels", []);
    for (const client of [workbench, discussion]) {
      await expectRpcUnavailable(client.probeRpc, "call", channel, "getProviderUsage", []);
      await expectRpcUnavailable(client.probeRpc, "call", channel, "setModelLevel", []);
      expect(await client.probeRpc("call", channel, "getSessionModelLevels", [
        { workspacePath: ".", sessionId: "missing", historyProjectSessionId: "forged" },
      ])).toMatchObject({ type: 202 });
    }
  } finally {
    await Promise.all([workbench.close(), discussion.close()]);
  }
});

it("applies discussion model level overrides only to the current native session and restores each row", async () => {
  const client = await connectDiscussionST();
  const agent = client.agent;
  const models = client.models;
  const opened: NativeSession[] = [];
  try {
    await initializeNative(agent, client.clientId);
    const inherited = await models.getModelLevels();
    expect(inherited.levels.default?.providerId).toBe(modelLevelProvider);
    const task = `${modelLevelProvider}/zcode-tools:high`;
    const slow = `${modelLevelProvider}/zcode-agent:high`;
    const first = await createChatSession(client, ".", modelLevelPrompt, undefined, { task });
    const second = await createChatSession(client, ".", modelLevelPrompt);
    const initial = await models.getSessionModelLevels(first);
    expect(initial.roles).toEqual(["default", "smol", "slow", "task"]);
    expect(initial.levels.task).toEqual(toolsHigh);
    const native = await openNativeSession(agent, client.clientId, first.sessionId, first);
    opened.push(native);
    const other = await openNativeSession(agent, client.clientId, second.sessionId, second);
    opened.push(other);
    const base = await native.waitIdle();
    const unchanged = await other.waitIdle();
    expect(base.control.phase).toBe("completedSuccess");
    expect(unchanged.control.phase).toBe("completedSuccess");
    expect(base.config.roleModels).toEqual({ task });
    expect(base.config.modelOverridden).toBeFalsy();

    const chosen = {
      provider: toolsHigh.providerId,
      model: toolsHigh.modelId,
      thought: toolsHigh.thought,
    };
    requireAccepted(await native.send("switchModelConfig", chosen));
    requireRejected(
      await native.send(
        "switchRoleModels",
        { roleModels: { task, slow } },
        {
          baseRevision: base.revision,
        },
      ),
    );
    expect((await native.snapshot()).config).toMatchObject({
      ...chosen,
      modelOverridden: true,
      roleModels: { task },
    });
    requireRejected(
      await native.send("switchRoleModels", {
        roleModels: { task: `${modelLevelProvider}/zcode-tools:unsupported` },
      }),
    );
    expect((await native.snapshot()).config.roleModels).toEqual({ task });
    requireAccepted(await native.send("switchRoleModels", { roleModels: { task, slow } }));
    requireAccepted(await native.send("sendText", { text: modelLevelPrompt }));
    expect((await native.waitIdle()).control.phase).toBe("completedSuccess");
    await native.close();

    const reopened = await openNativeSession(agent, client.clientId, first.sessionId, first);
    opened.push(reopened);
    expect((await reopened.snapshot()).config).toMatchObject({
      ...chosen,
      modelOverridden: true,
      roleModels: { task, slow },
    });
    requireAccepted(await reopened.send("switchRoleModels", { roleModels: { slow } }));
    expect((await reopened.snapshot()).config).toMatchObject({
      ...chosen,
      modelOverridden: true,
      roleModels: { slow },
    });
    requireAccepted(await reopened.send("switchModelConfig", { ...chosen, restoreDefault: true }));
    const restored = await reopened.snapshot();
    expect(restored.config).toMatchObject({
      provider: base.config.provider,
      model: base.config.model,
      thought: base.config.thought,
      roleModels: { slow },
    });
    expect(restored.config.modelOverridden).toBe(false);
    requireAccepted(await reopened.send("switchRoleModels", { roleModels: {} }));
    requireAccepted(await reopened.send("sendText", { text: modelLevelPrompt }));
    const history = await reopened.waitIdle();
    expect(history.control.phase).toBe("completedSuccess");
    expect(history.config.roleModels ?? {}).toEqual({});
    expect(history.config.modelOverridden).toBe(false);
    expect(
      history.rows.window.filter((row) => row.kind === "assistantText").map((row) => row.model),
    ).toEqual([base.config.model, chosen.model, base.config.model]);

    requireAccepted(await reopened.send("sendText", { text: "Chat E2E controls slow turn" }));
    const running = await waitUntil(
      "模型会话保持忙碌",
      reopened.snapshot,
      ({ control, rows }) =>
        control.activeWorks.some(({ kind }) => kind === "primaryTurn") &&
        rows.window.filter((row) => row.kind === "assistantText").length === 4,
    );
    const expectedForegroundExecutionId = requireConfig(
      running.control.activeWorks.find(({ kind }) => kind === "primaryTurn")?.foregroundExecutionId,
      "模型会话当前执行标识",
    );
    requireAccepted(await reopened.send("switchModelConfig", chosen));
    const switched = await reopened.snapshot();
    expect(switched.usage.activeModel?.modelId).toBe(chosen.model);
    expect(switched.usage.effectiveThinkingLevel).toBe(chosen.thought);
    requireRejected(
      await reopened.send(
        "switchModelConfig",
        { ...chosen, restoreDefault: true },
        {
          baseRevision: running.revision,
        },
      ),
    );
    requireAccepted(await reopened.send("switchModelConfig", { ...chosen, restoreDefault: true }));
    expect((await reopened.snapshot()).usage.activeModel?.modelId).toBe(base.config.model);
    requireAccepted(await reopened.send("switchModelConfig", chosen));
    requireAccepted(await reopened.send("switchRoleModels", { roleModels: { task } }));
    requireAccepted(await reopened.send("stop", { expectedForegroundExecutionId }));
    const stopped = await reopened.waitIdle();
    expect(stopped.control.phase).toBe("completedInterrupted");
    expect(stopped.config).toMatchObject({ ...chosen, roleModels: { task } });
    requireAccepted(await reopened.send("sendText", { text: modelLevelPrompt }));
    const next = await reopened.waitIdle();
    expect(next.control.phase).toBe("completedSuccess");
    expect(
      next.rows.window
        .filter((row) => row.kind === "assistantText")
        .slice(-2)
        .map((row) => row.model),
    ).toEqual([base.config.model, chosen.model]);
    expect((await other.snapshot()).config).toEqual(unchanged.config);
    expect(await models.getModelLevels()).toEqual(inherited);
  } finally {
    try {
      await Promise.all(opened.map((session) => session.close()));
    } finally {
      await client.close();
    }
  }
});

it("isolates four-row model reads by session, workspace identity and workbench entry", async () => {
  const [chat, aiReq] = await Promise.all([connectDiscussionST(), connectST()]);
  let business: NativeSession | undefined;
  try {
    await initializeNative(chat.agent, chat.clientId);
    const free = await createChatSession(chat, ".", modelLevelPrompt);
    business = await openNative(aiReq, (await readRequirement(aiReq)).remote);
    const ir = { ...business.workspace, sessionId: business.sessionId };
    const businessModels = aiReq.services.modelSelectionService;
    const current = await chat.models.getSessionModelLevels(free);
    expect(current.roles).toEqual(["default", "smol", "slow", "task"]);
    expect(current.levels).not.toHaveProperty("summarize");
    await expect(chat.models.getSessionModelLevels(ir)).rejects.toThrow();
    await expect(businessModels.getSessionModelLevels(free)).rejects.toThrow();
    await expect(
      businessModels.getSessionModelLevels({ ...ir, workspaceIdentity: unique("other") }),
    ).rejects.toThrow();
    await expect(
      chat.models.getSessionModelLevels({ ...free, workspaceIdentity: unique("other") }),
    ).rejects.toThrow();
  } finally {
    await business?.close();
    await Promise.all([chat.close(), aiReq.close()]);
  }
});

it("shares live discussion across employee connections and isolates workbench histories in both directions", async () => {
  const [chat, aiReq, other] = await Promise.all([
    connectDiscussionST(), connectST(), connectDiscussionST(undefined, config.otherEmployeeId),
  ]);
  try {
    const service = chat.agent;
    await initializeNative(service, chat.clientId);
    const otherService = other.agent;
    await initializeNative(otherService, other.clientId);
    const [initialGroups, simultaneous] = await Promise.all([
      service.listRecentChatSessions(),
      otherService.listRecentChatSessions(),
    ]);
    expect(simultaneous).toEqual(initialGroups);
    const message = unique("free-discussion-turn");
    const target = await createChatSession(chat, ".", "核对共同讨论的范围");
    const native = await openNativeSession(service, chat.clientId, target.sessionId, target);
    try {
      expect((await native.waitIdle()).control.phase).toBe("completedSuccess");
      const commandId = unique("chat-work");
      requireAccepted(await native.send("sendText", { text: message }, { commandId }));
      const final = await native.waitIdle();
      expectNativeTurnWork(native, final, commandId);
      expect(final.availability.sendQueuedNow.allowed).toBe(false);
      expect(
        native.frames.some(
          (frame) =>
            frame.payload.kind === "deltas" &&
            frame.payload.deltas.some(
              (delta) =>
                delta.op === "state.updated" &&
                delta.patch.control?.phase === "running" &&
                delta.patch.control.canStop &&
                delta.patch.inputRouting?.mode === "streamingChoice",
            ),
        ),
      ).toBe(true);
      const stopId = unique("chat-stop-target");
      requireAccepted(
        await native.send("sendText", { text: "Chat E2E controls slow turn" }, { commandId: stopId }),
      );
      const running = await native.snapshot();
      const expectedForegroundExecutionId = running.control.activeWorks.find(
        (work) => work.kind === "primaryTurn" && work.sourceCommandId === stopId,
      )?.foregroundExecutionId;
      expect(expectedForegroundExecutionId).toEqual(expect.any(String));
      const pendingText = unique("stop-returns-steer");
      const pendingId = unique("pending");
      requireAccepted(
        await native.send(
          "sendText",
          { text: pendingText, streamingBehavior: "steer", expectedForegroundExecutionId },
          { commandId: pendingId },
        ),
      );
      requireAccepted(await native.send("stop", { expectedForegroundExecutionId }));
      const interrupted = await native.waitIdle();
      expect(interrupted.control.phase).toBe("completedInterrupted");
      expect(interrupted.queue.items).toEqual([]);
      expect(interrupted.queue.returnedInputs).toEqual([
        { sourceCommandId: pendingId, text: pendingText, attachments: [] },
      ]);
      expect(interrupted.rows.window).not.toContainEqual(
        expect.objectContaining({ kind: "userInput", sourceCommandId: pendingId }),
      );
      requireAccepted(await native.send("acknowledgeReturnedInputs", { commandIds: [pendingId] }));
      expect((await native.snapshot()).queue.returnedInputs).toBeUndefined();
      const lateSteer = await native.send("sendText", {
        text: "停止后才到达的旧回合输入。",
        streamingBehavior: "steer",
        expectedForegroundExecutionId,
      });
      expect(lateSteer).toMatchObject({
        status: "rejected",
        reasonCode: "guard.chat.executionChanged",
      });

      const otherGroups = await otherService.listRecentChatSessions();
      expect(otherGroups).toEqual(await service.listRecentChatSessions());
      expect(otherGroups[0]?.sessions[0]?.sessionId).toBe(target.sessionId);
      const peer = await openNativeSession(otherService, other.clientId, target.sessionId, target);
      try {
        expect((await peer.snapshot()).rows.window).toContainEqual(
          expect.objectContaining({ kind: "userInput", text: message, clientId: chat.clientId }),
        );
        const firstText = "Chat E2E controls finite stream";
        const secondText = "Chat E2E controls queue";
        const aStart = native.frames.length;
        const bStart = peer.frames.length;
        const results = await Promise.all([
          native.send("sendText", { text: firstText }),
          peer.send("sendText", { text: secondText }),
        ]);
        for (const ack of results) requireAccepted(ack);
        expect(
          results.map(({ result }) => result?.type === "inputAccepted" && result.delivery).sort(),
        ).toEqual(["queue", "startNow"]);
        const observed = (pane: NativeSession, start: number, text: string, clientId: string) =>
          pane.frames
            .slice(start)
            .some(
              (frame) =>
                frame.payload.kind === "deltas" &&
                frame.payload.deltas.some(
                  (delta) =>
                    delta.op === "row.appended" &&
                    delta.row.kind === "userInput" &&
                    delta.row.text === text &&
                    delta.row.clientId === clientId,
                ),
            );
        await waitUntil(
          "live peer input on both chat subscriptions",
          async () =>
            observed(native, aStart, secondText, other.clientId) &&
            observed(peer, bStart, firstText, chat.clientId),
          Boolean,
        );
        await peer.waitIdle();
      } finally {
        await peer.close();
      }
    } finally {
      await native.close();
    }
    // AIReq 侧只定位公开会话并验证跨入口拒绝，无需占用写入夹具。
    const { remote } = await readRequirement(aiReq);
    const business = await openNative(aiReq, remote);
    try {
      await expect(
        service.conversationRowsRangeV4({
          ...business.workspace,
          sessionId: business.sessionId,
          limit: 60,
        }),
      ).rejects.toThrow();
      await expect(
        aiReq.services.zcodeAgentService.conversationRowsRangeV4({ ...target, limit: 60 }),
      ).rejects.toThrow();
      await expectRpcUnavailable(
        chat.probeRpc,
        "call",
        IAIReqService.channelName,
        "bootstrap",
        [aiReq.identity],
        true,
      );
      expect(
        (await service.listRecentChatSessions()).flatMap(({ sessions }) => sessions),
      ).not.toContainEqual(expect.objectContaining({ sessionId: business.sessionId }));
    } finally {
      await business.close();
    }

    const reconnected = await connectDiscussionST(undefined, config.otherEmployeeId, other.clientId);
    try {
      await initializeNative(reconnected.agent, reconnected.clientId);
      const rows = await reconnected.agent.conversationRowsRangeV4({
        ...target,
        limit: 60,
      });
      expect(rows.rows).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ kind: "userInput", text: message }),
          expect.objectContaining({ kind: "assistantText", state: "complete" }),
        ]),
      );
    } finally {
      await reconnected.close();
    }
  } finally {
    await Promise.all([chat.close(), aiReq.close(), other.close()]);
  }
});

async function sendAndWaitChatTurn(native: NativeSession, text: string): Promise<void> {
  const start = native.frames.length;
  requireAccepted(await native.send("sendText", { text }));
  await waitUntil(
    "online chat turn completion",
    async () =>
      native.frames
        .slice(start)
        .some(
          (frame) =>
            frame.subscriptionId === native.subscriptionId &&
            frame.payload.kind === "deltas" &&
            frame.payload.deltas.some(
              (delta) =>
                delta.op === "state.updated" && delta.patch.control?.phase === "completedSuccess",
            ),
        ),
    Boolean,
  );
}

function expectFragmentedDelivery(
  frames: ConversationTopicWireFrame[],
  deliveryKind: ConversationTopicWireFrame["deliveryKind"],
) {
  const fragments = frames
    .filter((frame) => frame.kind === "fragment")
    .filter((frame) => frame.deliveryKind === deliveryKind);
  expect(fragments.length).toBeGreaterThan(1);
  const first = fragments[0];
  if (!first) throw new Error("ST 缺少分片帧");
  expect(first.fragmentCount).toBe(fragments.length);
  expect(fragments.map((frame) => frame.fragmentIndex)).toEqual(
    Array.from({ length: first.fragmentCount }, (_, index) => index),
  );
  expect(fragments.every((frame) => frame.logicalFrameId === first.logicalFrameId)).toBe(true);
  expect(fragments.every((frame) => frame.logicalFrameOrdinal === first.logicalFrameOrdinal)).toBe(
    true,
  );
  for (const fragment of fragments)
    expect(measureTopicNotificationEnvelopeBytes(fragment).maxBytes).toBeLessThanOrEqual(
      PROTOCOL_V4_LIMITS.maxFrameBytes,
    );
}

it("fragments online and snapshot payloads without publishing snapshots to other subscriptions", async () => {
  const client = await connectDiscussionST();
  const other = await connectDiscussionST(undefined, config.otherEmployeeId);
  const firstWires: unknown[] = [];
  const secondWires: unknown[] = [];
  let firstListener: { dispose(): void } | undefined;
  let secondListener: { dispose(): void } | undefined;
  let first: NativeSession | undefined;
  let second: NativeSession | undefined;
  try {
    const service = client.agent;
    await initializeNative(service, client.clientId);
    const target = await createChatSession(client, ".", "准备测试讨论协议分片");
    const { workspacePath, workspaceIdentity } = target;
    const workspace = { workspacePath, workspaceIdentity };
    firstListener = service.onDynamicConversationFrame(workspace)((frame) =>
      firstWires.push(frame),
    );
    first = await openNativeSession(service, client.clientId, target.sessionId, target);
    expect((await first.waitIdle()).control.phase).toBe("completedSuccess");
    const text = '界🙂"\n'.repeat(120_000);
    await sendAndWaitChatTurn(first, text);

    const otherService = other.agent;
    await initializeNative(otherService, other.clientId);
    secondListener = otherService.onDynamicConversationFrame(workspace)((frame) =>
      secondWires.push(frame),
    );
    second = await openNativeSession(otherService, other.clientId, target.sessionId, target);
    // 先通过第一条连接的回执收齐该轮分片，再验证第二条连接的定向快照。
    await second.snapshot();
    await service.listRecentChatSessions();
    const priorCount = firstWires.length;
    const fromSecond = secondWires.length;
    const recovered = await second.snapshot();
    await service.listRecentChatSessions();
    expect(firstWires.length).toBe(priorCount);
    const requested = secondWires
      .slice(fromSecond)
      .map((frame) => conversationTopicWireFrameSchema.parse(frame));
    expect(recovered.rows.window.some((row) => row.kind === "userInput" && row.text === text)).toBe(
      true,
    );
    await sendAndWaitChatTurn(first, "确认其他订阅仍正常接收实时帧");

    const firstFrames = firstWires.map((frame) => conversationTopicWireFrameSchema.parse(frame));
    const secondFrames = secondWires.map((frame) => conversationTopicWireFrameSchema.parse(frame));
    expect(firstFrames.filter((frame) => frame.deliveryKind === "initial")).toEqual([
      expect.objectContaining({ deliveryKind: "initial", logicalFrameOrdinal: 1 }),
    ]);
    expect(firstFrames.every((frame) => frame.subscriptionId === first?.subscriptionId)).toBe(true);
    expect(secondFrames.every((frame) => frame.subscriptionId === second?.subscriptionId)).toBe(
      true,
    );
    for (const frames of [firstFrames, secondFrames]) {
      const ordinals = [...new Set(frames.map((frame) => frame.logicalFrameOrdinal))];
      expect(ordinals).toEqual(Array.from({ length: ordinals.length }, (_, index) => index + 1));
    }
    expectFragmentedDelivery(firstFrames, "online");
    expectFragmentedDelivery(secondFrames, "initial");
    expectFragmentedDelivery(requested, "recovery");
  } finally {
    firstListener?.dispose();
    secondListener?.dispose();
    try {
      await Promise.all([first?.close(), second?.close()]);
    } finally {
      await Promise.all([client.close(), other.close()]);
    }
  }
});

it("keeps a byte-bounded recent snapshot and preserves earlier rows for pagination", async () => {
  const client = await connectDiscussionST();
  const service = client.agent;
  let native: NativeSession | undefined;
  try {
    await initializeNative(service, client.clientId);
    const target = await createChatSession(client, ".", "准备测试讨论历史分页");
    native = await openNativeSession(service, client.clientId, target.sessionId, target);
    expect((await native.waitIdle()).control.phase).toBe("completedSuccess");
    const text = "界".repeat(1_200_000);
    for (let index = 0; index < 5; index += 1)
      await sendAndWaitChatTurn(native, `${index}\n${text}`);
    const oversized = await native.send("sendText", { text: "界".repeat(1_500_000) });
    expect(oversized).toMatchObject({ status: "rejected", reasonCode: "fault.chat.inputTooLarge" });

    const history = await native.snapshot();
    const firstVisible = history.rows.window[0]!.rowId;
    expect(firstVisible).toBeGreaterThan(0);
    expect(history.rows.firstRowId).toBe(0);
    expect(history.rows.totalCount).toBeGreaterThan(history.rows.window.length);
    expect(history.rows.window.at(-1)?.rowId).toBe(history.rows.totalCount - 1);
    const earlier = await service.conversationRowsRangeV4({
      ...target,
      beforeRowId: firstVisible,
      limit: 60,
    });
    expect(earlier.rows.at(-1)?.rowId).toBe(firstVisible - 1);
    expect(earlier.rows.some((row) => row.kind === "userInput" && row.text === `0\n${text}`)).toBe(
      true,
    );
  } finally {
    try {
      await native?.close();
    } finally {
      await client.close();
    }
  }
});
