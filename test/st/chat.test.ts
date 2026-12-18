import { createHash } from "node:crypto";
import { mkdir, readFile, rm, unlink, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import type { ModelLevelChoice } from "@zcode/client/agent";
import { IAIReqService, IModelSelectionService, IZCodeAgentService } from "@zcode/services";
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
  connectChatST,
  connectST,
  expectRetiredAgentRpc,
  expectRpcUnavailable,
  unique,
  waitUntil,
} from "./client.js";
import { config, requireConfig, requireRedOrigin } from "./config.js";
import {
  expectNativeLocalCommands,
  expectNativeSkillInput,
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

type ChatClient = Awaited<ReturnType<typeof connectChatST>>;

function chatCreateRequest(
  client: ChatClient,
  workspacePath: string,
  text?: string,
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
        ...(text ? { firstInput: { text } } : {}),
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
  client: ChatClient,
  workspacePath: string,
  text?: string,
  modelSelection?: ModelSelection,
  roleModels?: RoleModels,
) {
  const ack = webCommandAckSchema
    .strict()
    .parse(
      await client.services.zcodeAgentService.sendConversationCommandV4(
        chatCreateRequest(client, workspacePath, text, modelSelection, roleModels),
      ),
    );
  requireAccepted(ack);
  if (ack.result?.type !== "createSession") throw new Error("ST 未收到创建会话结果");
  return { workspacePath, sessionId: ack.result.sessionId };
}

it("recovers anonymous first-send and session receipts on reconnect without re-sending", async () => {
  const client = await connectChatST();
  let native: NativeSession | undefined;
  let reconnected: ChatClient | undefined;
  let other: ChatClient | undefined;
  try {
    const service = client.services.zcodeAgentService;
    await initializeNative(service, client.clientId);
    const workspacePath = ".";
    const draftCatalog = await readNativeCommandCatalog(service, { workspacePath });
    const skill = draftCatalog.find(({ source }) => source === "skill");
    expect(skill?.name).toMatch(/^skill:/);
    expect(
      draftCatalog.filter(({ source }) => source === "builtin").map(({ name }) => name),
    ).toEqual(["team"]);

    const recentBefore = await service.listRecentChatSessions();
    requireRejected(
      webCommandAckSchema
        .strict()
        .parse(
          await service.sendConversationCommandV4(
            chatCreateRequest(client, workspacePath, `/skill:${unique("unknown-first")}`),
          ),
        ),
    );
    expect(await service.listRecentChatSessions()).toEqual(recentBefore);

    const firstText = `/${skill!.name} 核对浏览器使用说明`;
    const request = chatCreateRequest(client, workspacePath, firstText);
    const createAck = webCommandAckSchema
      .strict()
      .parse(await service.sendConversationCommandV4(request));
    requireAccepted(createAck);
    if (createAck.result?.type !== "createSession") throw new Error("ST 未收到创建会话回执");
    const { sessionId } = createAck.result;
    const target = { workspacePath, sessionId };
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

    reconnected = await connectChatST(client.clientId);
    const resumed = reconnected.services.zcodeAgentService;
    await initializeNative(resumed, reconnected.clientId);
    const firstKey = { sessionId: null, commandId: request.envelope.commandId };
    const directoryRequest = chatCreateRequest(reconnected, "docs", "核对另一个工作目录的回执");
    const directoryAck = webCommandAckSchema
      .strict()
      .parse(await resumed.sendConversationCommandV4(directoryRequest));
    requireAccepted(directoryAck);
    const directoryKey = { sessionId: null, commandId: directoryRequest.envelope.commandId };
    expect(
      await resumed.queryConversationCommandsV4({
        workspacePath: directoryRequest.workspacePath,
        commands: [directoryKey, firstKey],
      }),
    ).toStrictEqual({
      results: [
        { key: directoryKey, result: directoryAck },
        { key: firstKey, result: "unknown" },
      ],
    });
    const secondKey = { sessionId, commandId: secondId };
    const wrongBucket = { sessionId, commandId: request.envelope.commandId };
    const commands: CommandKey[] = [firstKey, secondKey, wrongBucket];
    expect(await resumed.queryConversationCommandsV4({ workspacePath, commands })).toStrictEqual({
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
          [{ workspacePath, commands: [firstKey], ...extra }],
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
    const title = await expectNativeLocalCommands(native, catalog);
    expect(
      (await resumed.listRecentChatSessions()).flatMap((group) => group.sessions),
    ).toContainEqual(expect.objectContaining({ sessionId, title }));
    await expectNativeSkillInput(native, client.clientId, catalog);

    other = await connectChatST();
    const otherService = other.services.zcodeAgentService;
    await initializeNative(otherService, other.clientId);
    for (const key of [firstKey, secondKey]) {
      const read = await otherService
        .queryConversationCommandsV4({ workspacePath, commands: [key] })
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

it("deleting chat releases committed and unfinished uploads without losing another chat or receipts", async () => {
  const client = await connectChatST();
  const service = client.services.zcodeAgentService;
  const natives: NativeSession[] = [];
  let foreign: ChatClient | undefined;
  try {
    foreign = await connectChatST();
    const otherService = foreign.services.zcodeAgentService;
    await Promise.all([
      initializeNative(service, client.clientId),
      initializeNative(otherService, foreign.clientId),
    ]);
    async function openChat(text?: string) {
      const target = await createChatSession(client, ".", text);
      const native = await openNativeSession(service, client.clientId, target.sessionId, target);
      natives.push(native);
      return native;
    }
    const removed = await openChat();
    const keptText = unique("chat-kept");
    const kept = await openChat(keptText);
    const begin = (native: NativeSession, fileName: string, mime: string, bytes: Buffer) => ({
      ...native.workspace,
      sessionId: native.sessionId,
      uploadId: unique("chat-attachment"),
      fileName,
      mime,
      totalBytes: bytes.length,
      totalChunks: 1,
      checksum: `sha256:${createHash("sha256").update(bytes).digest("hex")}`,
    });
    async function prepare(
      native: NativeSession,
      fileName: string,
      mime: string,
      bytes: Buffer,
      uploader = service,
    ) {
      const upload = begin(native, fileName, mime, bytes);
      await uploader.attachmentBeginV4(upload);
      const terminal = {
        ...native.workspace,
        sessionId: native.sessionId,
        uploadId: upload.uploadId,
      };
      await uploader.attachmentChunkV4({
        ...terminal,
        chunkIndex: 0,
        dataBase64: bytes.toString("base64"),
      });
      return { upload, terminal, bytes };
    }
    const smallChunks = begin(removed, "parts.txt", "text/plain", Buffer.alloc(8192));
    await expect(
      service.attachmentBeginV4({ ...smallChunks, totalChunks: 4097 }),
    ).rejects.toThrow();
    expect(await service.attachmentBeginV4({ ...smallChunks, totalChunks: 4096 })).toEqual({
      state: "staging",
      nextChunkIndex: 0,
    });
    await service.attachmentAbortV4({
      ...removed.workspace,
      sessionId: removed.sessionId,
      uploadId: smallChunks.uploadId,
    });
    const image = await prepare(
      removed,
      "image.png",
      "image/png",
      Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNgYAAAAAMAASsJTYQAAAAASUVORK5CYII=",
        "base64",
      ),
    );
    const text = await prepare(removed, "context.txt", "text/plain", Buffer.from("正文"));
    const invalid = await prepare(
      removed,
      "invalid.bin",
      "application/octet-stream",
      Buffer.from([255]),
    );
    const unfinished = await prepare(
      removed,
      "unfinished.txt",
      "text/plain",
      Buffer.from("未完成上传"),
      otherService,
    );
    const other = await prepare(kept, "keep.txt", "text/plain", Buffer.from("另一个会话"));
    const keptReceipt = await service.attachmentCommitV4(other.terminal);
    const submitted = [image, text, invalid];
    const attachments = await Promise.all(
      submitted.map(async ({ upload, terminal, bytes }) => ({
        ...(await service.attachmentCommitV4(terminal)),
        fileName: upload.fileName,
        mime: upload.mime,
        bytes: bytes.length,
      })),
    );
    const textToSend = unique("chat-attachment-delete");
    const rejected = await removed.send("sendText", { text: textToSend, attachments });
    requireRejected(rejected);
    expect(rejected.message).toContain("invalid.bin");
    expect((await removed.snapshot()).rows.window).toEqual([]);
    expect(
      (await service.listRecentChatSessions()).flatMap(({ sessions }) => sessions),
    ).not.toContainEqual(expect.objectContaining({ sessionId: removed.sessionId }));
    // 改用合法文本完成首发；没有被采纳的副本也必须随删除释放。
    const sent = await removed.send("sendText", { text: textToSend, attachments: [attachments[1]!] });
    requireAccepted(sent);
    expect((await removed.waitIdle()).control.phase).toBe("completedSuccess");
    expect(
      (await service.listRecentChatSessions()).flatMap(({ sessions }) => sessions),
    ).toContainEqual(expect.objectContaining({ sessionId: removed.sessionId }));
    const removedRevision = (await removed.snapshot()).revision;
    requireAccepted(await removed.send("deleteSession", {}, { baseRevision: removedRevision }));
    expect(
      (await service.listRecentChatSessions()).flatMap(({ sessions }) => sessions),
    ).not.toContainEqual(expect.objectContaining({ sessionId: removed.sessionId }));
    const key = { sessionId: removed.sessionId, commandId: sent.commandId };
    expect(
      await service.queryConversationCommandsV4({ ...removed.workspace, commands: [key] }),
    ).toEqual({ results: [{ key, result: sent }] });
    expect(
      await otherService.queryConversationCommandsV4({ ...removed.workspace, commands: [key] }),
    ).toEqual({ results: [{ key, result: "unknown" }] });
    expect(await service.attachmentCommitV4(other.terminal)).toEqual(keptReceipt);
    const history = await kept.waitIdle();
    expect(history.rows.window).toContainEqual(
      expect.objectContaining({ kind: "userInput", text: keptText }),
    );
    // 如果只删会话，残留的上传编号仍会因属于旧会话而占用；释放后必须能从头上传。
    for (const { upload } of submitted) {
      expect(await service.attachmentBeginV4({ ...upload, sessionId: kept.sessionId })).toEqual({
        state: "staging",
        nextChunkIndex: 0,
      });
    }
    expect(
      await otherService.attachmentBeginV4({ ...unfinished.upload, sessionId: kept.sessionId }),
    ).toEqual({ state: "staging", nextChunkIndex: 0 });
    const keptRevision = (await kept.snapshot()).revision;
    requireAccepted(await kept.send("deleteSession", {}, { baseRevision: keptRevision }));
  } finally {
    try {
      await Promise.all(natives.map((native) => native.close()));
    } finally {
      await Promise.all([client.close(), foreign?.close()]);
    }
  }
});

it("rejects retired RPC members and commands without changing anonymous chat", async () => {
  const client = await connectChatST();
  let native: NativeSession | undefined;
  try {
    const service = client.services.zcodeAgentService;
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
  const client = await connectChatST();
  try {
    const agent = client.services.zcodeAgentService;
    await initializeNative(agent, client.clientId);
    const catalog = await client.services.modelSelectionService.getView();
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

it("round-trips OMP global roles with terminal config and respects the project layer", async () => {
  requireConfig(
    config.isolatedRedZoneSync ? true : undefined,
    "ST_ISOLATED_RED_ZONE_SYNC=1（当前服务必须使用隔离的 VidaiMock OMP 配置）",
  );
  const workspace = requireConfig(
    process.env["ST_SERVER_WORKSPACE"],
    "ST_SERVER_WORKSPACE（必须是与隔离后端共享的本地工作目录）",
  );
  const profile = resolve(workspace, "../omp/agent");
  const configFile = resolve(profile, "config.yml");
  const projectConfigFile = resolve(workspace, ".omp/config.yml");
  const originalConfig = await readFile(configFile, "utf8");
  const terminalConfig = Bun.YAML.parse(originalConfig) as {
    modelRoles: Record<string, string>;
  };
  const customRole = "summarize";
  const imageChoice: ModelLevelChoice = {
    providerId: modelLevelProvider,
    modelId: "zcode-image",
    thought: "default",
  };
  const author = await connectChatST();
  const models = author.services.modelSelectionService;
  const agent = author.services.zcodeAgentService;
  let reader: ChatClient | undefined;
  let active: NativeSession | undefined;
  let createdProjectConfig = false;
  try {
    const initial = await models.getModelLevels();
    expect(initial.roles.slice(0, 4)).toEqual(["default", "smol", "slow", "task"]);
    expect(initial.roles).toEqual(
      expect.arrayContaining([
        "vision",
        "plan",
        "commit",
        "tiny",
        "memory",
        "advisor",
        "widget",
        "image",
        "web",
        "speech",
        "dictation",
        "judge",
        customRole,
      ]),
    );
    expect(initial.roleGroups).toMatchObject({
      vision: "chat",
      image: "special",
      [customRole]: "custom",
    });
    expect(initial.revision).toEqual(expect.stringMatching(/\S/));
    expect(initial.levels).toMatchObject({
      default: {
        providerId: modelLevelProvider,
        modelId: "zcode-chat",
        thought: expect.any(String),
      },
      slow: {
        providerId: modelLevelProvider,
        modelId: "zcode-requirements",
        thought: expect.any(String),
      },
      task: { providerId: modelLevelProvider, modelId: "zcode-child", thought: expect.any(String) },
      smol: { providerId: modelLevelProvider, modelId: "zcode-child", thought: expect.any(String) },
      [customRole]: { providerId: modelLevelProvider, modelId: "zcode-child", thought: "high" },
    });
    expect(initial.models).toContainEqual(
      expect.objectContaining({
        providerId: imageChoice.providerId,
        modelId: imageChoice.modelId,
        roles: ["image"],
        thoughts: ["default"],
      }),
    );
    expect(initial.models).toContainEqual(
      expect.objectContaining({
        providerId: toolsHigh.providerId,
        modelId: toolsHigh.modelId,
        roles: expect.arrayContaining(["default", "vision", customRole]),
        thoughts: expect.arrayContaining(["default", toolsHigh.thought]),
        defaultThought: "medium",
      }),
    );

    reader = await connectChatST();
    expect(await reader.services.modelSelectionService.getModelLevels()).toEqual(initial);
    const readerId = reader.clientId;
    await reader.close();
    reader = undefined;

    await expect(
      models.setModelLevel({ revision: initial.revision, role: "default", selection: imageChoice }),
    ).rejects.toThrow(/不兼容/);
    const withImage = await models.setModelLevel({
      revision: initial.revision,
      role: "image",
      selection: imageChoice,
    });
    expect(withImage.levels.image).toEqual(imageChoice);
    const withCustom = await models.setModelLevel({
      revision: withImage.revision,
      role: customRole,
      selection: { ...toolsHigh, thought: "default" },
    });
    const customEffective = { ...toolsHigh, thought: "medium" };
    expect(withCustom.levels[customRole]).toEqual(customEffective);

    const selection = {
      revision: withCustom.revision,
      role: "default",
      selection: toolsHigh,
    } as const;
    const saved = await models.setModelLevel(selection);
    expect(saved.revision).not.toBe(withCustom.revision);
    expect(saved.levels.default).toEqual(toolsHigh);

    reader = await connectChatST(readerId);
    const observed = reader.services.modelSelectionService;
    expect(await observed.getModelLevels()).toEqual(saved);
    await expect(
      observed.setModelLevel({
        ...selection,
        role: "slow",
      }),
    ).rejects.toThrow(/设置已变化.*刷新/);
    expect(await observed.getModelLevels()).toEqual(saved);

    await initializeNative(agent, author.clientId);
    const fresh = await createChatSession(author, ".", modelLevelPrompt);
    active = await openNativeSession(agent, author.clientId, fresh.sessionId, fresh);
    const finished = await active.waitIdle();
    expect(finished.control.phase).toBe("completedSuccess");
    expect(finished.config).toMatchObject({
      provider: toolsHigh.providerId,
      model: toolsHigh.modelId,
      thought: toolsHigh.thought,
    });
    expect(finished.rows.window).toContainEqual(
      expect.objectContaining({
        kind: "assistantText",
        model: toolsHigh.modelId,
        state: "complete",
      }),
    );
    const taskDefault = await models.setModelLevel({
      revision: saved.revision,
      role: "task",
      selection: toolsHigh,
    });
    expect(taskDefault.levels).toMatchObject({ task: toolsHigh, [customRole]: customEffective });
    expect(await observed.getModelLevels()).toEqual(taskDefault);

    const automatic = { ...toolsHigh, thought: "auto" };
    const autoDefault = await models.setModelLevel({
      revision: taskDefault.revision,
      role: "default",
      selection: automatic,
    });
    expect(autoDefault.levels.default).toEqual(automatic);
    expect(await observed.getModelLevels()).toEqual(autoDefault);
    await active.close();
    active = undefined;
    const autoChat = await createChatSession(author, ".", modelLevelPrompt);
    active = await openNativeSession(agent, author.clientId, autoChat.sessionId, autoChat);
    const autoTurn = await active.waitIdle();
    expect(autoTurn.control.phase).toBe("completedSuccess");
    expect(autoTurn.config).toMatchObject({
      provider: automatic.providerId,
      model: automatic.modelId,
      thought: automatic.thought,
    });

    const persisted = Bun.YAML.parse(await readFile(configFile, "utf8")) as typeof terminalConfig;
    expect(persisted.modelRoles).toEqual({
      ...terminalConfig.modelRoles,
      [customRole]: `${modelLevelProvider}/zcode-tools`,
      image: `${modelLevelProvider}/zcode-image`,
      default: `${modelLevelProvider}/zcode-tools:auto`,
      task: `${modelLevelProvider}/zcode-tools:high`,
    });

    // 终端只改自定义角色；此前全局 revision 也必须失效。
    persisted.modelRoles[customRole] = terminalConfig.modelRoles[customRole]!;
    await writeFile(configFile, JSON.stringify(persisted));
    await expect(
      models.setModelLevel({ ...selection, revision: autoDefault.revision }),
    ).rejects.toThrow(/设置已变化.*刷新/);
    expect((await observed.getModelLevels()).levels[customRole]).toEqual(initial.levels[customRole]);

    await mkdir(resolve(projectConfigFile, ".."), { recursive: true });
    await writeFile(
      projectConfigFile,
      JSON.stringify({ modelRoles: { default: `${modelLevelProvider}/zcode-tools:high` } }),
      { flag: "wx" },
    );
    createdProjectConfig = true;
    const project = await observed.getModelLevels();
    expect(project.levels.default).toEqual(toolsHigh);
    await expect(
      models.setModelLevel({ ...selection, revision: project.revision }),
    ).rejects.toThrow(/更高优先级/);
    expect(
      (Bun.YAML.parse(await readFile(configFile, "utf8")) as typeof terminalConfig).modelRoles,
    ).toEqual(persisted.modelRoles);
  } finally {
    try {
      await Promise.all([
        writeFile(configFile, originalConfig),
        createdProjectConfig && unlink(projectConfigFile),
      ]);
    } finally {
      try {
        await active?.close();
      } finally {
        await Promise.all([author.close(), reader?.close()]);
      }
    }
  }
});

it("rejects forged model level changes and keeps their RPC off the AIReq connection", async () => {
  requireConfig(
    config.isolatedRedZoneSync ? true : undefined,
    "ST_ISOLATED_RED_ZONE_SYNC=1（当前服务必须使用隔离的 VidaiMock OMP 配置）",
  );
  const chat = await connectChatST();
  let aiReq: Awaited<ReturnType<typeof connectST>> | undefined;
  try {
    const models = chat.services.modelSelectionService;
    const baseline = await models.getModelLevels();
    expect(baseline.levels.default?.providerId).toBe(modelLevelProvider);
    const channel = IModelSelectionService.channelName;
    const intent = { revision: baseline.revision, role: "default", selection: toolsHigh };
    const invalid = [
      { ...intent, role: "not-a-known-omp-role" },
      { ...intent, role: "image" },
      { ...intent, selection: { ...toolsHigh, modelId: "missing-model" } },
      { ...intent, selection: { ...toolsHigh, thought: "unsupported" } },
      { ...intent, selection: { ...toolsHigh, apiKey: "not-a-secret" } },
      { ...intent, path: "../config.yml" },
    ];
    for (const input of invalid) {
      const reply = await chat.probeRpc("call", channel, "setModelLevel", [input]);
      expect(reply.type, JSON.stringify(input)).toBe(202);
    }
    expect(
      await chat.probeRpc("call", channel, "getModelLevels", [{ path: "../config.yml" }]),
    ).toMatchObject({ type: 202 });
    expect(
      await chat.probeRpc("call", channel, "getModelLevels", [{ workspacePath: "package.json" }]),
    ).toMatchObject({ type: 202 });
    expect(await models.getModelLevels()).toEqual(baseline);

    aiReq = await connectST();
    expect(await aiReq.services.modelSelectionService.getView()).toHaveProperty("providers");
    await expectRpcUnavailable(aiReq.probeRpc, "call", channel, "getModelLevels", []);
    await expectRpcUnavailable(aiReq.probeRpc, "call", channel, "getProviderUsage", []);
    expect(await chat.probeRpc("call", channel, "getProviderUsage", [{}])).toMatchObject({
      type: 202,
    });
    for (const client of [aiReq, chat]) {
      expect(
        await client.probeRpc("call", channel, "getSessionModelLevels", [
          { workspacePath: ".", sessionId: "missing", historyProjectSessionId: "forged" },
        ]),
      ).toMatchObject({ type: 202 });
    }
    await expectRpcUnavailable(aiReq.probeRpc, "call", channel, "setModelLevel", [intent]);
    expect(await models.getModelLevels()).toEqual(baseline);
  } finally {
    await Promise.all([chat.close(), aiReq?.close()]);
  }
});

it("applies Chat model level overrides only to the current native session and restores each row", async () => {
  const client = await connectChatST();
  const agent = client.services.zcodeAgentService;
  const models = client.services.modelSelectionService;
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

it("restores the latest project model and keeps hidden session roles on reconnect", async () => {
  const root = requireConfig(
    config.isolatedRedZoneSync ? process.env["ST_SERVER_WORKSPACE"] : undefined,
    "ST_ISOLATED_RED_ZONE_SYNC=1 and its shared Chat workspace",
  );
  const workspacePath = unique("st-model-project");
  const directory = resolve(root, workspacePath);
  const configDirectory = resolve(directory, ".omp");
  const file = resolve(configDirectory, "config.yml");
  const chat = await connectChatST();
  let reconnected: ChatClient | undefined;
  let native: NativeSession | undefined;
  try {
    await mkdir(configDirectory, { recursive: true });
    await writeFile(
      file,
      JSON.stringify({ modelRoles: { default: `${modelLevelProvider}/zcode-chat` } }),
      { flag: "wx" },
    );
    const agent = chat.services.zcodeAgentService;
    const models = chat.services.modelSelectionService;
    await initializeNative(agent, chat.clientId);
    const plan = `${modelLevelProvider}/zcode-agent`;
    const target = await createChatSession(chat, workspacePath, modelLevelPrompt, undefined, { plan });
    native = await openNativeSession(agent, chat.clientId, target.sessionId, target);
    await native.waitIdle();
    expect((await models.getSessionModelLevels(target)).levels.default?.modelId).toBe("zcode-chat");

    const alternate = { provider: modelLevelProvider, model: "zcode-agent", thought: "high" };
    requireAccepted(await native.send("switchModelConfig", alternate));
    const explicit = await models.getSessionModelLevels(target);
    expect(explicit.levels.default).toEqual({
      providerId: alternate.provider,
      modelId: alternate.model,
      thought: alternate.thought,
    });
    expect(explicit.inherited?.default?.modelId).toBe("zcode-chat");
    requireAccepted(
      await native.send("switchRoleModels", {
        roleModels: { plan, task: `${modelLevelProvider}/zcode-tools:high` },
      }),
    );

    await writeFile(
      file,
      JSON.stringify({ modelRoles: { default: `${modelLevelProvider}/zcode-tools:low` } }),
    );
    requireAccepted(await native.send("switchModelConfig", { ...alternate, thought: "default" }));
    expect((await native.snapshot()).config).toMatchObject({
      modelOverridden: true,
      modelSelection: {
        providerId: alternate.provider,
        modelId: alternate.model,
        options: { reasoningLevel: "default" },
      },
    });
    expect((await models.getSessionModelLevels(target)).levels.default?.modelId).toBe(alternate.model);
    requireAccepted(await native.send("switchRoleModels", { roleModels: { plan } }));
    const commandId = unique("restore-model-row");
    requireAccepted(
      await native.send("switchModelConfig", { ...alternate, restoreDefault: true }, { commandId }),
    );
    const restored = await native.snapshot();
    expect(restored.config).toMatchObject({
      model: "zcode-tools",
      thought: "low",
      modelOverridden: false,
      roleModels: { plan },
    });
    await native.close();
    native = undefined;

    reconnected = await connectChatST(chat.clientId);
    const resumed = reconnected.services.zcodeAgentService;
    native = await openNativeSession(resumed, reconnected.clientId, target.sessionId, target);
    const reopened = await native.snapshot();
    expect(reopened.config).toEqual(restored.config);
    expect(reopened.rows.window).toEqual(restored.rows.window);
    const view = await reconnected.services.modelSelectionService.getSessionModelLevels(target);
    expect(view.levels.default).toEqual(view.inherited?.default);
    expect(view.levels.default).toEqual({ ...toolsHigh, thought: "low" });
  } finally {
    await native?.close();
    await Promise.all([
      chat.close(),
      reconnected?.close(),
      rm(directory, { recursive: true, force: true }),
    ]);
  }
});

async function completeChatSession(client: ChatClient, directory: string, text: string) {
  const target = await createChatSession(client, directory, text);
  const native = await openNativeSession(
    client.services.zcodeAgentService,
    client.clientId,
    target.sessionId,
    target,
  );
  try {
    expect((await native.waitIdle()).control.phase).toBe("completedSuccess");
  } finally {
    await native.close();
  }
  return target;
}

it("isolates four-row model reads by session, workspace identity and product", async () => {
  const [chat, aiReq] = await Promise.all([connectChatST(), connectST()]);
  let business: NativeSession | undefined;
  try {
    await initializeNative(chat.services.zcodeAgentService, chat.clientId);
    const personal = await createChatSession(chat, ".", modelLevelPrompt);
    business = await openNative(aiReq, (await readRequirement(aiReq)).remote);
    const discussion = { ...business.workspace, sessionId: business.sessionId };
    const personalModels = chat.services.modelSelectionService;
    const businessModels = aiReq.services.modelSelectionService;
    const current = await personalModels.getSessionModelLevels(personal);
    expect(current.roles).toEqual(["default", "smol", "slow", "task"]);
    expect(current.levels).not.toHaveProperty("summarize");
    await expect(personalModels.getSessionModelLevels(discussion)).rejects.toThrow();
    await expect(businessModels.getSessionModelLevels(personal)).rejects.toThrow();
    await expect(
      businessModels.getSessionModelLevels({ ...discussion, workspaceIdentity: unique("other") }),
    ).rejects.toThrow();
    await expect(
      personalModels.getSessionModelLevels({ ...personal, workspaceIdentity: unique("other") }),
    ).rejects.toThrow();
  } finally {
    await business?.close();
    await Promise.all([chat.close(), aiReq.close()]);
  }
});

it("shares live chat across anonymous connections and isolates AIReq histories in both directions", async () => {
  const [chat, aiReq, other] = await Promise.all([connectChatST(), connectST(), connectChatST()]);
  try {
    const service = chat.services.zcodeAgentService;
    await initializeNative(service, chat.clientId);
    const otherService = other.services.zcodeAgentService;
    await initializeNative(otherService, other.clientId);
    const [initialGroups, simultaneous] = await Promise.all([
      service.listRecentChatSessions(),
      otherService.listRecentChatSessions(),
    ]);
    expect(simultaneous).toEqual(initialGroups);
    const message = unique("standalone-chat");
    const target = await createChatSession(chat, ".");
    const native = await openNativeSession(service, chat.clientId, target.sessionId, target);
    try {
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
        await native.send("sendText", { text: "请开始一轮可停止的工作。" }, { commandId: stopId }),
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
        const firstText = unique("chat-client-a");
        const secondText = unique("chat-client-b");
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

    const reconnected = await connectChatST(other.clientId);
    try {
      await initializeNative(reconnected.services.zcodeAgentService, reconnected.clientId);
      const rows = await reconnected.services.zcodeAgentService.conversationRowsRangeV4({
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

// 排名依赖每轮开始与完成的活动时间，多轮串行执行需要超过全局默认的 120 秒。
// ST_TIMEOUT_MS 是单次 RPC 等待口径，不能直接当作整例总时限，否则较小配置会误伤本例。
it(
  "lists the ten most active directories and four most active sessions per directory",
  {
    timeout: Math.max(180_000, config.timeoutMs),
  },
  async () => {
    const client = await connectChatST();
    const service = client.services.zcodeAgentService;
    try {
      await initializeNative(service, client.clientId);
      const [primary, ...otherDirectories] = [
        "docs",
        "packages",
        "test",
        "scripts",
        "patches",
        "config",
        "assets",
        "examples",
        "tools",
        "lib",
        "src",
      ];
      const primarySessions = [];
      for (let index = 0; index < 6; index++) {
        // 两种路径指向同一目录，列表按目录事实归组。
        primarySessions.push(
          await completeChatSession(
            client,
            index === 0 ? `./${primary}` : primary!,
            `最近会话 ${index}`,
          ),
        );
      }
      for (const directory of otherDirectories)
        await completeChatSession(client, directory, `目录 ${directory}`);
      await createChatSession(client, ".");
      expect(
        await client.probeRpc("call", IZCodeAgentService.channelName, "listRecentChatSessions", [
          { limit: 1 },
        ]),
      ).toMatchObject({ code: "INVALID_ARGUMENT" });
      const before = await service.listRecentChatSessions();
      expect(before.map(({ sessions }) => sessions[0].workspacePath)).toEqual(
        [...otherDirectories].reverse(),
      );

      const oldest = primarySessions[0]!;
      const native = await openNativeSession(service, client.clientId, oldest.sessionId, oldest);
      try {
        requireAccepted(await native.send("sendText", { text: "继续较早的会话" }));
        await native.waitIdle();
      } finally {
        await native.close();
      }
      const after = await service.listRecentChatSessions();
      const newest = after[0]!.sessions[0];
      expect(newest.lastActivityAt).toBeGreaterThan(before[0]!.sessions[0].lastActivityAt);
      expect(newest).not.toHaveProperty("remoteSessionId");
      for (const { sessions } of after) {
        const times = sessions.map(({ lastActivityAt }) => lastActivityAt);
        expect(times.every((time) => Number.isSafeInteger(time) && time > 0)).toBe(true);
        expect(times).toEqual([...times].sort((a, b) => b - a));
      }
      expect(after.map(({ sessions }) => sessions[0].workspacePath)).toEqual([
        oldest.workspacePath,
        ...[...otherDirectories].reverse().slice(0, 9),
      ]);
      for (const group of after) expect(group).not.toHaveProperty("workspacePath");
      expect(after[0]?.sessions.map((item) => item.sessionId)).toEqual([
        oldest.sessionId,
        ...primarySessions
          .slice(3)
          .reverse()
          .map((item) => item.sessionId),
      ]);
    } finally {
      await client.close();
    }
  },
);

it("groups an absolute directory with its examples and safely rejects invalid paths", async () => {
  const client = await connectChatST();
  const service = client.services.zcodeAgentService;
  try {
    await initializeNative(service, client.clientId);
    const seeded = await service.listRecentChatSessions();
    const expectedError = "工作目录不可用，请输入服务端工作目录根下已有的目录。";
    const invalidPaths = [unique("missing-directory"), "../", "package.json"];
    for (const path of invalidPaths)
      await expect(createChatSession(client, path, "不能接纳")).rejects.toThrow(expectedError);
    expect(await service.listRecentChatSessions()).toEqual(seeded);

    // 自动启动时使用黄区后端的同一个根；连接外部实例时保留原有路径来源。
    const serverWorkspace =
      process.env["ST_SERVER_WORKSPACE"]?.trim() ||
      fileURLToPath(new URL("../../", import.meta.url));
    const absolute = await completeChatSession(
      client,
      resolve(serverWorkspace, "docs"),
      "绝对目录会话",
    );
    const relative = await completeChatSession(client, "./docs", "相对目录会话");
    const after = await service.listRecentChatSessions();
    expect(after[0]?.sessions.slice(0, 2).map((item) => item.sessionId)).toEqual([
      relative.sessionId,
      absolute.sessionId,
    ]);
  } finally {
    await client.close();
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
  const origin = requireRedOrigin();
  const client = await connectChatST(undefined, origin);
  const other = await connectChatST(client.clientId, origin);
  const firstWires: unknown[] = [];
  const secondWires: unknown[] = [];
  let firstListener: { dispose(): void } | undefined;
  let secondListener: { dispose(): void } | undefined;
  let first: NativeSession | undefined;
  let second: NativeSession | undefined;
  try {
    const service = client.services.zcodeAgentService;
    await initializeNative(service, client.clientId);
    const target = await createChatSession(client, ".");
    const workspace = { workspacePath: target.workspacePath };
    firstListener = service.onDynamicConversationFrame(workspace)((frame) =>
      firstWires.push(frame),
    );
    first = await openNativeSession(service, client.clientId, target.sessionId, target);
    const text = '界🙂"\n'.repeat(120_000);
    await sendAndWaitChatTurn(first, text);

    const otherService = other.services.zcodeAgentService;
    await initializeNative(otherService, other.clientId);
    secondListener = otherService.onDynamicConversationFrame(workspace)((frame) =>
      secondWires.push(frame),
    );
    second = await openNativeSession(otherService, other.clientId, target.sessionId, target);
    // 首次重读可能把刚落盘的 TUI 日志提升到新的 logEpoch，此时所有订阅都需要恢复。
    // 先重读并通过第一条连接的回执收齐该轮分片，再验证相同日志的定向快照。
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
  const client = await connectChatST();
  const service = client.services.zcodeAgentService;
  let native: NativeSession | undefined;
  try {
    await initializeNative(service, client.clientId);
    const target = await createChatSession(client, ".");
    native = await openNativeSession(service, client.clientId, target.sessionId, target);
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
