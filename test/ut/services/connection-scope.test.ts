import { Emitter } from "@zcode/rpc";
import {
  conversationTopic,
  V4_WIRE_PROTOCOL_VERSION,
  type CommandEnvelope,
  type ConversationTopicWireCandidate,
} from "@zcode/shared/zcode-protocol-v4";
import { describe, expect, it, vi } from "vitest";
import {
  createZCodeAgentConnectionScope,
  readTrustedZCodeAgentV4Connection,
  readTrustedZCodeAgentV4UnsubscribeRoute,
  withTrustedZCodeAgentV4Connection,
  type ZCodeAgentV4ConnectionContext,
} from "../../../packages/services/src/zcode-agent/zcodeAgentConnectionScope.js";
import type {
  IZCodeAgentService,
  ZCodeAgentAttachmentBeginParams,
  ZCodeAgentConversationCommandParams,
  ZCodeAgentConversationResyncParams,
  ZCodeAgentConversationSubscribeParams,
  ZCodeAgentWorkspaceTarget,
} from "../../../packages/services/src/zcode-agent/zcodeAgent.js";

const TRUSTED = "__zcodeTrustedV4Connection";
const ROUTE = "__zcodeTrustedV4UnsubscribeRoute";

const ws: ZCodeAgentWorkspaceTarget = {
  workspacePath: "/project",
  workspaceIdentity: "project:one",
};
const ws2: ZCodeAgentWorkspaceTarget = {
  workspacePath: "/other",
  workspaceIdentity: "project:two",
};

function clientHello(clientId = "client-1", capabilities: Record<string, boolean> = {}) {
  return {
    kind: "clientHello" as const,
    protocolVersion: V4_WIRE_PROTOCOL_VERSION,
    clientId,
    appVersion: "1.0.0",
    capabilities: { historyFirst: true, workflowRunDeltas: true, ...capabilities },
  };
}

function envelope(over: Record<string, unknown> = {}): CommandEnvelope {
  return {
    workspace: { workspacePath: "/project" },
    commandId: "cmd-1",
    clientId: "client-1",
    sessionId: "session-1",
    type: "sendText",
    payload: { text: "hi" },
    issuedAt: "2026-01-01T00:00:00.000Z",
    ...over,
  } as unknown as CommandEnvelope;
}

function commandParams(over: Partial<ZCodeAgentConversationCommandParams> = {}) {
  return {
    ...ws,
    sessionId: "session-1",
    envelope: envelope(),
    ...over,
  } as ZCodeAgentConversationCommandParams;
}

/** Web 命令信封不携带 workspace（只在请求外层接收工作区）。 */
function webCommand() {
  const { workspace: _drop, ...rest } = envelope();
  return commandParams({ envelope: rest as CommandEnvelope });
}

type SubscribeResult = Awaited<ReturnType<IZCodeAgentService["subscribeConversationV4"]>>;
function ack(subscriptionId: string, extra: Record<string, unknown> = {}): SubscribeResult {
  return {
    ack: { subscriptionId, mode: "snapshot", logEpoch: "epoch-1", ...extra },
  } as SubscribeResult;
}

function deferred<T>() {
  return Promise.withResolvers<T>();
}

function frameFor(
  sessionId: string,
  subscriptionId: string,
  seq = 1,
  payload: unknown = { kind: "snapshot", snapshot: {} },
) {
  return {
    topic: conversationTopic(sessionId),
    subscriptionId,
    fromSeq: seq - 1,
    toSeq: seq,
    sentAt: "2026-01-01T00:00:00.000Z",
    payload,
  } as unknown as ConversationTopicWireCandidate;
}

function makeBase(opts: { recent?: boolean; free?: boolean } = {}) {
  const upstream = new Emitter<ConversationTopicWireCandidate>();
  const turnEmitter = new Emitter<unknown>();
  const recentEmitter = new Emitter<unknown>();
  const freeEmitter = new Emitter<unknown>();
  const ackObj = {
    commandId: "cmd-1",
    status: "accepted",
    revisionAtDecision: 3,
    memoryEnabled: true,
    ttftExcluded: "capacity",
  };
  const base = {
    subscribeConversationV4: vi.fn(async () => ack("sub-1")),
    unsubscribeConversationV4: vi.fn(async () => undefined),
    resyncConversationV4: vi.fn(async () => ({
      ack: { subscriptionId: "sub-1", mode: "resume", logEpoch: "e9" },
    })),
    onDynamicConversationFrame: vi.fn(() => upstream.event),
    sendConversationCommandV4: vi.fn(async () => ackObj),
    queryConversationCommandsV4: vi.fn(async () => ({
      results: [{ key: { sessionId: "s1", commandId: "cmd-1" }, result: ackObj }],
    })),
    conversationRowsRangeV4: vi.fn(async () => ({ rows: [] })),
    listConversationSubagentsV4: vi.fn(async () => [{ id: "ag1" }]),
    conversationSubagentRowsRangeV4: vi.fn(async () => null),
    sendConversationSubagentTextV4: vi.fn(async () => ackObj),
    attachmentBeginV4: vi.fn(async () => ({ state: "committed", ref: "att-1" })),
    attachmentChunkV4: vi.fn(async () => ({ nextChunkIndex: 1 })),
    attachmentCommitV4: vi.fn(async () => ({ ref: "att-1" })),
    attachmentAbortV4: vi.fn(async () => undefined),
    attachmentReadV4: vi.fn(async () => ({ dataBase64: "AA==" })),
    getSkillReferenceCatalog: vi.fn(async () => ({ skills: [] })),
    ...(opts.recent === false
      ? {}
      : {
          listRecentChatSessions: vi.fn(async () => ({
            sessions: [
              [
                {
                  sessionId: "s1",
                  workspacePath: "/project",
                  title: "t",
                  lastActivityAt: 1,
                  running: false,
                },
              ],
            ],
          })),
          onDynamicChatTurnState: vi.fn(() => turnEmitter.event),
          onDynamicRecentChatSessionsChanged: vi.fn(() => recentEmitter.event),
        }),
    ...(opts.free ? { onDynamicFreeDiscussionChanged: vi.fn(() => freeEmitter.event) } : {}),
  };
  return {
    base: base as unknown as IZCodeAgentService,
    upstream,
    ackObj,
    turnEmitter,
    recentEmitter,
    freeEmitter,
    raw: base,
  };
}

async function terminalScope(
  base: IZCodeAgentService,
  ctx: Partial<ZCodeAgentV4ConnectionContext> = {},
  options?: Parameters<typeof createZCodeAgentConnectionScope>[2],
) {
  const scope = createZCodeAgentConnectionScope(
    base,
    { connectionId: "conn-1", clientMode: "desktop-continuous", ...ctx },
    options,
  );
  await scope.service.helloConversationV4();
  await scope.service.initializeConversationV4(clientHello() as never);
  return scope;
}

function lastArg<T extends (...a: never[]) => unknown>(fn: T): Record<string, unknown> {
  const calls = (fn as unknown as { mock: { calls: unknown[][] } }).mock.calls;
  return calls[calls.length - 1]![0] as Record<string, unknown>;
}

const subscribeParams: ZCodeAgentConversationSubscribeParams = { ...ws, sessionId: "session-1" };

describe("连接身份与可信载体", () => {
  it("空/纯空白/>256 字符 connectionId 在创建作用域时被拒，256 字符合法", async () => {
    const { base } = makeBase();
    for (const bad of ["", "   ", "x".repeat(257)]) {
      expect(() =>
        createZCodeAgentConnectionScope(base, {
          connectionId: bad,
          clientMode: "desktop-continuous",
        }),
      ).toThrow("fault.connection.invalidConnectionId");
    }
    const ok = createZCodeAgentConnectionScope(base, {
      connectionId: "x".repeat(256),
      clientMode: "desktop-continuous",
    });
    await ok.dispose();
  });

  it("readTrustedZCodeAgentV4Connection 只认合法 clientMode，且仅 true 位被保留", () => {
    expect(readTrustedZCodeAgentV4Connection(null)).toBeNull();
    expect(readTrustedZCodeAgentV4Connection("str")).toBeNull();
    expect(readTrustedZCodeAgentV4Connection({})).toBeNull();
    expect(
      readTrustedZCodeAgentV4Connection({ [TRUSTED]: { clientMode: "desktop-continuous" } }),
    ).toBeNull();
    expect(
      readTrustedZCodeAgentV4Connection({
        [TRUSTED]: { connectionId: "c", clientMode: "bogus" },
      }),
    ).toBeNull();
    expect(
      readTrustedZCodeAgentV4Connection({
        [TRUSTED]: {
          connectionId: "c",
          clientMode: "web-remote-replayable",
          workflowRunDeltas: true,
          historyFirst: false,
          role: "trusted-host-relay",
        },
      }),
    ).toEqual({ connectionId: "c", clientMode: "web-remote-replayable", workflowRunDeltas: true });
  });

  it("readTrustedZCodeAgentV4UnsubscribeRoute 只认字符串 topic/connectionId", () => {
    expect(readTrustedZCodeAgentV4UnsubscribeRoute(undefined)).toBeNull();
    expect(readTrustedZCodeAgentV4UnsubscribeRoute({ [ROUTE]: { topic: "t" } })).toBeNull();
    expect(
      readTrustedZCodeAgentV4UnsubscribeRoute({ [ROUTE]: { topic: 1, connectionId: "c" } }),
    ).toBeNull();
    expect(
      readTrustedZCodeAgentV4UnsubscribeRoute({ [ROUTE]: { topic: "t", connectionId: "c" } }),
    ).toEqual({
      topic: "t",
      connectionId: "c",
    });
  });

  it("withTrustedZCodeAgentV4Connection 清除全部可伪造顶层字段后写入真值，且不改原对象", () => {
    const input = {
      connectionId: "fake",
      clientMode: "web-remote-replayable",
      deliveryProfile: "replayable",
      subscriberScope: "x",
      workflowRunDeltas: false,
      pluginDiscoveryUi: true,
      historyFirst: false,
      [TRUSTED]: { connectionId: "fake2", clientMode: "desktop-continuous" },
      keep: 1,
    };
    const out = withTrustedZCodeAgentV4Connection(input, {
      connectionId: "real",
      clientMode: "desktop-continuous",
      workflowRunDeltas: true,
    }) as Record<string, unknown>;
    expect(out).not.toBe(input);
    expect(out.keep).toBe(1);
    for (const k of [
      "connectionId",
      "clientMode",
      "deliveryProfile",
      "subscriberScope",
      "workflowRunDeltas",
      "pluginDiscoveryUi",
      "historyFirst",
    ]) {
      expect(out, k).not.toHaveProperty(k);
    }
    expect(readTrustedZCodeAgentV4Connection(out)).toEqual({
      connectionId: "real",
      clientMode: "desktop-continuous",
      workflowRunDeltas: true,
    });
    expect(input.connectionId).toBe("fake");
  });
});

describe("hello / initialize 握手", () => {
  it("桌面连续模式 hello 带桌面能力，web 远程模式 nativeDialogs/localTerminal 为 false 且 profile 为 replayable", async () => {
    const { base } = makeBase();
    const desktop = createZCodeAgentConnectionScope(base, {
      connectionId: "d1",
      clientMode: "desktop-continuous",
    });
    const dh = await desktop.service.helloConversationV4();
    expect(dh.connectionId).toBe("d1");
    expect(dh.deliveryProfile).toBe("continuous");
    expect(dh.capabilities.workspaceHookReview).toBe(true);
    expect(dh.capabilities.workflowRunDeltas).toBe(true);
    expect(dh.capabilities.nativeDialogs).toBe(true);
    expect(dh.capabilities.localTerminal).toBe(true);
    expect(dh.capabilities.binaryFrames).toBe(false);
    expect(dh.capabilities.compression).toBe("none");

    const web = createZCodeAgentConnectionScope(base, {
      connectionId: "w1",
      clientMode: "web-remote-replayable",
    });
    const wh = await web.service.helloConversationV4();
    expect(wh.deliveryProfile).toBe("replayable");
    expect(wh.capabilities.nativeDialogs).toBe(false);
    expect(wh.capabilities.workflowRunDeltas).toBe(true);
  });

  it("advertiseDesktopControls/advertiseWorkflowRunDeltas 关闭时对应能力位缺席，historyFirst 仍在", async () => {
    const { base } = makeBase();
    const scope = createZCodeAgentConnectionScope(
      base,
      { connectionId: "c", clientMode: "desktop-continuous" },
      { advertiseDesktopControls: false, advertiseWorkflowRunDeltas: false },
    );
    const hello = await scope.service.helloConversationV4();
    expect(hello.capabilities).not.toHaveProperty("workspaceHookReview");
    expect(hello.capabilities).not.toHaveProperty("workflowRunDeltas");
    expect(hello.capabilities.historyFirst).toBe(true);
  });

  it("未 hello 先 initialize、非法 clientHello 都使握手保持未完成，合法重试可成功", async () => {
    const { base, raw } = makeBase();
    const scope = createZCodeAgentConnectionScope(base, {
      connectionId: "c",
      clientMode: "desktop-continuous",
    });
    await expect(scope.service.initializeConversationV4(clientHello() as never)).rejects.toThrow(
      "fault.connection.helloRequired",
    );
    await scope.service.helloConversationV4();
    await expect(
      scope.service.initializeConversationV4({ ...clientHello(), protocolVersion: 999 } as never),
    ).rejects.toThrow();
    await expect(
      scope.service.initializeConversationV4({ ...clientHello(), bogus: 1 } as never),
    ).rejects.toThrow();
    await expect(scope.service.subscribeConversationV4(subscribeParams)).rejects.toThrow(
      "fault.connection.handshakeRequired",
    );
    expect(raw.subscribeConversationV4).not.toHaveBeenCalled();
    await scope.service.initializeConversationV4(clientHello() as never);
    await scope.service.subscribeConversationV4(subscribeParams);
    expect(raw.subscribeConversationV4).toHaveBeenCalledTimes(1);
  });

  it("绑定 clientId 后不可中途换绑，同 clientId 重复 initialize 可接受", async () => {
    const { base } = makeBase();
    const scope = await terminalScope(base);
    await expect(
      scope.service.initializeConversationV4(clientHello("someone-else") as never),
    ).rejects.toThrow("fault.connection.clientChanged");
    await scope.service.initializeConversationV4(clientHello("client-1") as never);
  });

  it("trusted-host-relay 无需 hello/initialize 即 ready；webProtocol hello 只有精简字段", async () => {
    const { base, raw } = makeBase();
    const relay = createZCodeAgentConnectionScope(base, {
      connectionId: "relay-1",
      clientMode: "web-remote-replayable",
      role: "trusted-host-relay",
    });
    await relay.service.subscribeConversationV4(subscribeParams);
    expect(raw.subscribeConversationV4).toHaveBeenCalledTimes(1);

    const webScope = createZCodeAgentConnectionScope(
      base,
      { connectionId: "w", clientMode: "web-remote-replayable" },
      { webProtocol: true },
    );
    const hello = await webScope.service.helloConversationV4();
    expect(Object.keys(hello).sort()).toEqual(["capabilities", "kind", "protocolVersion"]);
    expect(hello.capabilities).toEqual({ historyFirst: true });
    // web clientHello 不接受 appVersion/clientKind 桌面字段
    await expect(
      webScope.service.initializeConversationV4(clientHello() as never),
    ).rejects.toThrow();
    await webScope.service.initializeConversationV4({
      kind: "clientHello",
      protocolVersion: V4_WIRE_PROTOCOL_VERSION,
      clientId: "web-1",
      capabilities: { historyFirst: true },
    } as never);
  });
});

describe("命令发送门禁（terminal-client）", () => {
  it("未握手时普通命令报 handshakeRequired；扩展来源在握手前就报 untrusted", async () => {
    const { base, raw } = makeBase();
    const scope = createZCodeAgentConnectionScope(base, {
      connectionId: "c",
      clientMode: "desktop-continuous",
    });
    await expect(scope.service.sendConversationCommandV4(commandParams())).rejects.toThrow(
      "fault.connection.handshakeRequired",
    );
    const ext = commandParams({
      envelope: envelope({ type: "sendText", payload: { source: { kind: "extension" } } }),
    });
    await expect(scope.service.sendConversationCommandV4(ext)).rejects.toThrow(
      "fault.command.extensionSourceUntrusted",
    );
    expect(raw.sendConversationCommandV4).not.toHaveBeenCalled();
  });

  it("createSession 的 firstInput.source=extension 同样不可信；普通来源放行", async () => {
    const { base, raw } = makeBase();
    const scope = await terminalScope(base);
    const ext = commandParams({
      envelope: envelope({
        type: "createSession",
        sessionId: null,
        payload: { firstInput: { source: { kind: "extension" } } },
      }),
    });
    await expect(scope.service.sendConversationCommandV4(ext)).rejects.toThrow(
      "fault.command.extensionSourceUntrusted",
    );
    const ok = commandParams({
      envelope: envelope({
        type: "createSession",
        sessionId: null,
        payload: { firstInput: null },
      }),
    });
    await scope.service.sendConversationCommandV4(ok);
    expect(raw.sendConversationCommandV4).toHaveBeenCalledTimes(1);
  });

  it("握手后 envelope.clientId 与绑定不一致时拒绝且不达基座；一致时透传并注入可信连接（含握手声明）", async () => {
    const { base, raw, ackObj } = makeBase();
    const scope = await terminalScope(base);
    await expect(
      scope.service.sendConversationCommandV4(
        commandParams({ envelope: envelope({ clientId: "forged" }) }),
      ),
    ).rejects.toThrow("fault.command.clientMismatch");
    expect(raw.sendConversationCommandV4).not.toHaveBeenCalled();

    const params = commandParams();
    const result = await scope.service.sendConversationCommandV4(params);
    expect(result).toBe(ackObj);
    const forwarded = lastArg(raw.sendConversationCommandV4);
    expect(forwarded.envelope).toBe(params.envelope);
    expect(readTrustedZCodeAgentV4Connection(forwarded)).toEqual({
      connectionId: "conn-1",
      clientMode: "desktop-continuous",
      workflowRunDeltas: true,
      historyFirst: true,
    });
  });

  it("客户端未声明 workflowRunDeltas/historyFirst 时可信位对下游缺席", async () => {
    const { base, raw } = makeBase();
    const scope = createZCodeAgentConnectionScope(base, {
      connectionId: "c2",
      clientMode: "desktop-continuous",
    });
    await scope.service.helloConversationV4();
    await scope.service.initializeConversationV4({
      ...clientHello("client-1", { workflowRunDeltas: false, historyFirst: false }),
    } as never);
    await scope.service.conversationRowsRangeV4({ ...ws, sessionId: "s", limit: 10 });
    expect(readTrustedZCodeAgentV4Connection(lastArg(raw.conversationRowsRangeV4))).toEqual({
      connectionId: "c2",
      clientMode: "desktop-continuous",
    });
  });

  it("rows/range 转发时伪造的顶层连接字段全被清掉，原参数对象不被改写", async () => {
    const { base, raw } = makeBase();
    const scope = await terminalScope(base);
    const forged = {
      ...ws,
      sessionId: "s1",
      limit: 5,
      connectionId: "fake",
      clientMode: "web-remote-replayable",
      deliveryProfile: "continuous",
      subscriberScope: "evil",
      workflowRunDeltas: false,
      historyFirst: false,
      pluginDiscoveryUi: true,
      [TRUSTED]: { connectionId: "fake", clientMode: "web-remote-replayable" },
    };
    await scope.service.conversationRowsRangeV4(forged as never);
    const forwarded = lastArg(raw.conversationRowsRangeV4);
    for (const k of [
      "connectionId",
      "clientMode",
      "deliveryProfile",
      "subscriberScope",
      "workflowRunDeltas",
      "pluginDiscoveryUi",
      "historyFirst",
    ]) {
      expect(forwarded, k).not.toHaveProperty(k);
    }
    expect(readTrustedZCodeAgentV4Connection(forwarded)).toEqual({
      connectionId: "conn-1",
      clientMode: "desktop-continuous",
      workflowRunDeltas: true,
      historyFirst: true,
    });
    expect(forged.connectionId).toBe("fake");
    expect(forged[TRUSTED].connectionId).toBe("fake");
  });
});

describe("webProtocol 命令与查询约束", () => {
  async function webScope() {
    const made = makeBase();
    const scope = createZCodeAgentConnectionScope(
      made.base,
      { connectionId: "wc", clientMode: "web-remote-replayable" },
      { webProtocol: true },
    );
    await scope.service.helloConversationV4();
    await scope.service.initializeConversationV4({
      kind: "clientHello",
      protocolVersion: V4_WIRE_PROTOCOL_VERSION,
      clientId: "client-1",
      capabilities: { historyFirst: true },
    } as never);
    return { ...made, scope };
  }

  it("顶层 remoteSessionId/projectId/clientMode 与信封 workspace/inputOrigin/ttft/baseLogEpoch 逐项拒绝", async () => {
    const { scope, raw } = await webScope();
    const variants: unknown[] = [
      { ...commandParams(), remoteSessionId: "r1" },
      { ...commandParams(), projectId: "p1" },
      { ...commandParams(), clientMode: "desktop" },
      commandParams({ envelope: envelope({ workspace: { workspacePath: "/x" } }) }),
      commandParams({ envelope: { ...envelope(), inputOrigin: "desktop" } }),
      commandParams({ envelope: { ...envelope(), ttft: {} } as never }),
      commandParams({ envelope: { ...envelope(), baseLogEpoch: "e1" } }),
    ];
    for (const v of variants) {
      const err = await scope.service.sendConversationCommandV4(v as never).then(
        () => null,
        (e: unknown) => e,
      );
      expect(err).toBeInstanceOf(Error);
      expect(err).toMatchObject({ code: "INVALID_ARGUMENT", publicMessage: true });
    }
    expect(raw.sendConversationCommandV4).not.toHaveBeenCalled();
  });

  it("web 命令 ACK 投影去掉 memoryEnabled/ttftExcluded 且不改基座原对象；非 web 返回原对象", async () => {
    const { scope, raw, ackObj } = await webScope();
    const projected = (await scope.service.sendConversationCommandV4(webCommand())) as Record<
      string,
      unknown
    >;
    expect(projected).not.toHaveProperty("memoryEnabled");
    expect(projected).not.toHaveProperty("ttftExcluded");
    expect(projected.status).toBe("accepted");
    expect(ackObj).toMatchObject({ memoryEnabled: true });
    expect(raw.sendConversationCommandV4).toHaveBeenCalledTimes(1);

    const term = makeBase();
    const tScope = await terminalScope(term.base);
    await expect(tScope.service.sendConversationCommandV4(commandParams())).resolves.toBe(
      term.ackObj,
    );
  });

  it("web 查询拒绝 clock 与 remoteSessionId，结果逐项投影且 unknown 保留", async () => {
    const { scope, raw, ackObj } = await webScope();
    await expect(
      scope.service.queryConversationCommandsV4({ ...ws, clock: true, commands: [] } as never),
    ).rejects.toMatchObject({ code: "INVALID_ARGUMENT" });
    await expect(
      scope.service.queryConversationCommandsV4({
        ...ws,
        remoteSessionId: "r",
        commands: [],
      } as never),
    ).rejects.toMatchObject({ code: "INVALID_ARGUMENT" });

    raw.queryConversationCommandsV4.mockResolvedValueOnce({
      results: [
        { key: { sessionId: null, commandId: "a" }, result: "unknown" },
        { key: { sessionId: "s1", commandId: "b" }, result: ackObj },
      ],
    } as never);
    const out = (await scope.service.queryConversationCommandsV4({
      ...ws,
      commands: [{ sessionId: null, commandId: "a" }],
    })) as { results: Record<string, unknown>[] };
    expect(out.results[0]!.result).toBe("unknown");
    expect(out.results[1]!.result).not.toHaveProperty("memoryEnabled");
    expect(ackObj).toMatchObject({ memoryEnabled: true });
  });

  it("命令查询按工作区绑定：跨区拒绝、clock 探测不绑定也不越绑、allowAcrossWorkspaces 放行", async () => {
    const { base, raw } = makeBase();
    const scope = await terminalScope(base);
    const q = (target: ZCodeAgentWorkspaceTarget, extra: Record<string, unknown> = {}) =>
      scope.service.queryConversationCommandsV4({
        ...target,
        commands: [{ sessionId: null, commandId: "c" }],
        ...extra,
      } as never);
    await q(ws);
    await expect(q(ws2)).rejects.toThrow("fault.command.queryForeignWorkspace");
    await q(ws2, { clock: true });
    await expect(q(ws2)).rejects.toThrow("fault.command.queryForeignWorkspace");
    await q(ws);
    expect(raw.queryConversationCommandsV4).toHaveBeenCalledTimes(3);
  });

  it("clock 先行不绑定工作区，随后正常查询绑定其工作区", async () => {
    const { base, raw } = makeBase();
    const scope = await terminalScope(base);
    const q = (target: ZCodeAgentWorkspaceTarget, extra: Record<string, unknown> = {}) =>
      scope.service.queryConversationCommandsV4({
        ...target,
        commands: [{ sessionId: null, commandId: "c" }],
        ...extra,
      } as never);
    await q(ws2, { clock: true });
    await q(ws);
    await expect(q(ws2)).rejects.toThrow("fault.command.queryForeignWorkspace");
    expect(raw.queryConversationCommandsV4).toHaveBeenCalledTimes(2);

    const made = makeBase();
    const lax = createZCodeAgentConnectionScope(
      made.base,
      { connectionId: "lax", clientMode: "desktop-continuous" },
      { allowCommandQueriesAcrossWorkspaces: true },
    );
    await lax.service.helloConversationV4();
    await lax.service.initializeConversationV4(clientHello() as never);
    await lax.service.queryConversationCommandsV4({ ...ws, commands: [] });
    await lax.service.queryConversationCommandsV4({ ...ws2, commands: [] });
    expect(made.raw.queryConversationCommandsV4).toHaveBeenCalledTimes(2);
  });

  it("web 附件五方法拒绝 remoteSessionId 且不达基座；非 web 正常转发并注入可信连接", async () => {
    const { scope, raw } = await webScope();
    const session = { ...ws, sessionId: "s1", remoteSessionId: "r1" };
    const attempts: (() => Promise<unknown>)[] = [
      () =>
        scope.service.attachmentBeginV4({
          ...session,
          uploadId: "u1",
          fileName: "f",
          mime: "text/plain",
          totalBytes: 1,
          totalChunks: 1,
          checksum: "sha256:x",
        } as never),
      () => scope.service.attachmentReadV4({ ...session, ref: "r", offset: 0, limit: 1 } as never),
      () =>
        scope.service.attachmentChunkV4({
          ...session,
          uploadId: "u1",
          chunkIndex: 0,
          dataBase64: "AA==",
        } as never),
      () => scope.service.attachmentCommitV4({ ...session, uploadId: "u1" } as never),
      () => scope.service.attachmentAbortV4({ ...session, uploadId: "u1" } as never),
    ];
    for (const attempt of attempts) {
      await expect(attempt()).rejects.toMatchObject({
        code: "INVALID_ARGUMENT",
        publicMessage: true,
      });
    }
    expect(raw.attachmentBeginV4).not.toHaveBeenCalled();
    expect(raw.attachmentAbortV4).not.toHaveBeenCalled();

    const term = makeBase();
    const tScope = await terminalScope(term.base);
    await tScope.service.attachmentChunkV4({
      ...ws,
      sessionId: "s1",
      uploadId: "u1",
      chunkIndex: 0,
      dataBase64: "AA==",
    });
    expect(readTrustedZCodeAgentV4Connection(lastArg(term.raw.attachmentChunkV4))).toMatchObject({
      connectionId: "conn-1",
    });
  });

  it("附件 begin ACK 迟于 dispose：以原连接身份 abort 暂存上传并抛 closed", async () => {
    const { base, raw } = makeBase();
    const scope = await terminalScope(base);
    const gate = deferred<{ state: "staging"; nextChunkIndex: number }>();
    raw.attachmentBeginV4.mockImplementationOnce(() => gate.promise as never);
    const params: ZCodeAgentAttachmentBeginParams = {
      ...ws,
      sessionId: "s1",
      uploadId: "u1",
      fileName: "f.txt",
      mime: "text/plain",
      totalBytes: 3,
      totalChunks: 1,
      checksum: "sha256:abc",
    };
    const pending = scope.service.attachmentBeginV4(params);
    await scope.dispose();
    gate.resolve({ state: "staging", nextChunkIndex: 0 });
    await expect(pending).rejects.toThrow("fault.connection.closed");
    expect(raw.attachmentAbortV4).toHaveBeenCalledTimes(1);
    expect(readTrustedZCodeAgentV4Connection(lastArg(raw.attachmentAbortV4))).toMatchObject({
      connectionId: "conn-1",
    });
  });
});

describe("子代理请求校验", () => {
  it("合法请求透传并注入可信连接；多余实参/缺字段/空白正文被拒且不达基座", async () => {
    const { base, raw } = makeBase();
    const scope = await terminalScope(base);
    await scope.service.listConversationSubagentsV4({ ...ws, sessionId: "s1" });
    expect(
      readTrustedZCodeAgentV4Connection(lastArg(raw.listConversationSubagentsV4)),
    ).toMatchObject({
      connectionId: "conn-1",
    });
    const list = scope.service.listConversationSubagentsV4 as unknown as (
      ...a: unknown[]
    ) => Promise<unknown>;
    await expect(list({ ...ws, sessionId: "s1" }, "extra")).rejects.toMatchObject({
      code: "INVALID_ARGUMENT",
      publicMessage: true,
    });
    await expect(
      scope.service.listConversationSubagentsV4({ ...ws } as never),
    ).rejects.toMatchObject({
      code: "INVALID_ARGUMENT",
    });
    await expect(
      scope.service.listConversationSubagentsV4({ ...ws, sessionId: "s1", bogus: 1 } as never),
    ).rejects.toMatchObject({ code: "INVALID_ARGUMENT" });
    await expect(
      scope.service.sendConversationSubagentTextV4({
        ...ws,
        sessionId: "s1",
        agentId: "a1",
        text: "   ",
        commandId: "c1",
      } as never),
    ).rejects.toMatchObject({ code: "INVALID_ARGUMENT" });
    await expect(
      scope.service.conversationSubagentRowsRangeV4({ ...ws, sessionId: "s1", limit: 5 } as never),
    ).rejects.toMatchObject({ code: "INVALID_ARGUMENT" });
    expect(raw.listConversationSubagentsV4).toHaveBeenCalledTimes(1);
    expect(raw.sendConversationSubagentTextV4).not.toHaveBeenCalled();
  });

  it("terminal-client/web 下参数里出现可信载体字段直接拒绝；web 下 remoteSessionId 拒绝", async () => {
    const { base, raw } = makeBase();
    const scope = await terminalScope(base);
    await expect(
      scope.service.listConversationSubagentsV4({
        ...ws,
        sessionId: "s1",
        [TRUSTED]: { connectionId: "x", clientMode: "desktop-continuous" },
      } as never),
    ).rejects.toMatchObject({ code: "INVALID_ARGUMENT" });
    expect(raw.listConversationSubagentsV4).not.toHaveBeenCalled();

    const made = makeBase();
    const webScope = createZCodeAgentConnectionScope(
      made.base,
      { connectionId: "w", clientMode: "web-remote-replayable" },
      { webProtocol: true },
    );
    await webScope.service.helloConversationV4();
    await webScope.service.initializeConversationV4({
      kind: "clientHello",
      protocolVersion: V4_WIRE_PROTOCOL_VERSION,
      clientId: "web-1",
    } as never);
    await expect(
      webScope.service.listConversationSubagentsV4({
        ...ws,
        sessionId: "s1",
        remoteSessionId: "r",
      } as never),
    ).rejects.toMatchObject({ code: "INVALID_ARGUMENT" });
    expect(made.raw.listConversationSubagentsV4).not.toHaveBeenCalled();
  });
});

describe("订阅归属、帧路由与恢复", () => {
  it("订阅后按 subscriptionId+topic 投递帧；异 topic 与无归属帧被丢弃；同工作区另一监听不串话", async () => {
    const { base, upstream } = makeBase();
    const scope = await terminalScope(base);
    const got: string[] = [];
    const gotOtherWs: string[] = [];
    scope.service.onDynamicConversationFrame(subscribeParams)((f) => got.push(f.subscriptionId));
    scope.service.onDynamicConversationFrame({ ...ws2, sessionId: "session-2" } as never)((f) =>
      gotOtherWs.push(f.subscriptionId),
    );
    upstream.fire(frameFor("session-9", "sub-x"));
    await scope.service.subscribeConversationV4(subscribeParams);
    upstream.fire(frameFor("session-1", "sub-1"));
    upstream.fire(frameFor("session-2", "sub-1"));
    upstream.fire(frameFor("session-1", "sub-other"));
    expect(got).toEqual(["sub-1"]);
    expect(gotOtherWs).toEqual([]);
  });

  it("ACK 前到达帧只暂存匹配 subscriptionId 且按序释放；异 id 帧在 ACK 时被丢弃", async () => {
    const { base, upstream, raw } = makeBase();
    const scope = await terminalScope(base, { role: "trusted-host-relay", connectionId: "rc" });
    const got: number[] = [];
    scope.service.onDynamicConversationFrame(subscribeParams)((f) => got.push(Number(f.toSeq)));
    const gate = deferred<SubscribeResult>();
    raw.subscribeConversationV4.mockImplementationOnce(() => gate.promise);
    const pending = scope.service.subscribeConversationV4(subscribeParams);
    upstream.fire(frameFor("session-1", "wrong", 90));
    upstream.fire(frameFor("session-1", "sub-9", 1));
    upstream.fire(frameFor("session-1", "sub-9", 2));
    expect(got).toEqual([]);
    gate.resolve(ack("sub-9"));
    await pending;
    expect(got).toEqual([1, 2]);
  });

  it("两个并发订阅同 topic 时各自仅释放自己的 id 帧、不重复投递", async () => {
    const { base, upstream, raw } = makeBase();
    const scope = await terminalScope(base, { role: "trusted-host-relay", connectionId: "rc" });
    const got: string[] = [];
    scope.service.onDynamicConversationFrame(subscribeParams)((f) => got.push(f.subscriptionId));
    const g1 = deferred<SubscribeResult>();
    const g2 = deferred<SubscribeResult>();
    raw.subscribeConversationV4.mockImplementationOnce(() => g1.promise);
    raw.subscribeConversationV4.mockImplementationOnce(() => g2.promise);
    const p1 = scope.service.subscribeConversationV4(subscribeParams);
    const p2 = scope.service.subscribeConversationV4(subscribeParams);
    upstream.fire(frameFor("session-1", "sub-a"));
    upstream.fire(frameFor("session-1", "sub-b"));
    g1.resolve(ack("sub-a"));
    await p1;
    expect(got).toEqual(["sub-a"]);
    g2.resolve(ack("sub-b"));
    await p2;
    expect(got).toEqual(["sub-a", "sub-b"]);
  });

  it("pending 帧数超 1024 时整批溢出发错并反向退订该订阅", async () => {
    const { base, upstream, raw } = makeBase();
    const scope = await terminalScope(base, { role: "trusted-host-relay", connectionId: "rc" });
    scope.service.onDynamicConversationFrame(subscribeParams)(() => {});
    const gate = deferred<SubscribeResult>();
    raw.subscribeConversationV4.mockImplementationOnce(() => gate.promise);
    const pending = scope.service.subscribeConversationV4(subscribeParams);
    for (let i = 1; i <= 1030; i++) upstream.fire(frameFor("session-1", "sub-big", i));
    gate.resolve(ack("sub-big"));
    await expect(pending).rejects.toThrow("fault.subscription.initialFrameStagingOverflow");
    expect(raw.unsubscribeConversationV4).toHaveBeenCalledTimes(1);
    expect(lastArg(raw.unsubscribeConversationV4)).toMatchObject({ subscriptionId: "sub-big" });
  });

  it("基座订阅失败时错误上抛、pending 被丢弃，后续帧不投递且可重新订阅成功", async () => {
    const { base, upstream, raw } = makeBase();
    const scope = await terminalScope(base, { role: "trusted-host-relay", connectionId: "rc" });
    const got: string[] = [];
    scope.service.onDynamicConversationFrame(subscribeParams)((f) => got.push(f.subscriptionId));
    const gate = deferred<SubscribeResult>();
    raw.subscribeConversationV4.mockImplementationOnce(() => gate.promise);
    const failing = scope.service.subscribeConversationV4(subscribeParams);
    upstream.fire(frameFor("session-1", "sub-late"));
    gate.reject(new Error("base-down"));
    await expect(failing).rejects.toThrow("base-down");
    upstream.fire(frameFor("session-1", "sub-late"));
    expect(got).toEqual([]);
    await scope.service.subscribeConversationV4(subscribeParams);
    upstream.fire(frameFor("session-1", "sub-1"));
    expect(got).toEqual(["sub-1"]);
  });

  it("resync 只认本连接订阅：未归属/异工作区报 notOwned，归属后转发带 route 载体并透传 ACK", async () => {
    const { base, raw } = makeBase();
    const scope = await terminalScope(base);
    const resync: ZCodeAgentConversationResyncParams = {
      ...ws,
      subscriptionId: "sub-1",
      base: { logEpoch: "e1", seq: 4 },
    };
    await expect(scope.service.resyncConversationV4(resync)).rejects.toThrow(
      "fault.subscription.notOwned",
    );
    await scope.service.subscribeConversationV4(subscribeParams);
    await expect(scope.service.resyncConversationV4({ ...resync, ...ws2 })).rejects.toThrow(
      "fault.subscription.notOwned",
    );
    const out = await scope.service.resyncConversationV4(resync);
    expect(out).toEqual({ ack: { subscriptionId: "sub-1", mode: "resume", logEpoch: "e9" } });
    const forwarded = lastArg(raw.resyncConversationV4);
    expect(readTrustedZCodeAgentV4UnsubscribeRoute(forwarded)).toEqual({
      topic: conversationTopic("session-1"),
      connectionId: "conn-1",
    });
    expect(raw.resyncConversationV4).toHaveBeenCalledTimes(1);
  });

  it("web resync 投影只留 subscriptionId/mode；web 校验错误优先于归属检查", async () => {
    const { base, raw } = makeBase();
    const scope = createZCodeAgentConnectionScope(
      base,
      { connectionId: "w", clientMode: "web-remote-replayable", role: "trusted-host-relay" },
      { webProtocol: true },
    );
    await scope.service.subscribeConversationV4({
      ...ws,
      sessionId: "session-1",
    } as never);
    const out = (await scope.service.resyncConversationV4({
      ...ws,
      subscriptionId: "sub-1",
      base: null,
    } as never)) as { ack: Record<string, unknown> };
    expect(out).toEqual({ ack: { subscriptionId: "sub-1", mode: "resume" } });
    await expect(
      scope.service.resyncConversationV4({
        ...ws,
        subscriptionId: "sub-1",
        base: null,
        remoteSessionId: "r",
      } as never),
    ).rejects.toMatchObject({ code: "INVALID_ARGUMENT", publicMessage: true });
    expect(raw.resyncConversationV4).toHaveBeenCalledTimes(1);
  });

  it("web subscribe ACK 投影去掉基座多余字段；web 退订/帧监听参数校验文案分工", async () => {
    const { base, raw } = makeBase();
    raw.subscribeConversationV4.mockResolvedValueOnce(
      ack("sub-w", { extraField: "drop-me" }) as never,
    );
    const scope = createZCodeAgentConnectionScope(
      base,
      { connectionId: "w", clientMode: "web-remote-replayable", role: "trusted-host-relay" },
      { webProtocol: true },
    );
    const out = (await scope.service.subscribeConversationV4({
      ...ws,
      sessionId: "session-1",
    } as never)) as { ack: Record<string, unknown> };
    expect(out).toEqual({
      ack: { subscriptionId: "sub-w", mode: "snapshot", logEpoch: "epoch-1" },
    });

    await expect(
      scope.service.unsubscribeConversationV4({
        ...ws,
        subscriptionId: "sub-w",
        runtimePolicy: "existing-only",
      } as never),
    ).rejects.toThrow("fault.conversation.runtimePolicyUnsupported");
    const err = await scope.service
      .unsubscribeConversationV4({ ...ws, subscriptionId: "sub-w", remoteSessionId: "r" } as never)
      .then(
        () => null,
        (e: unknown) => e,
      );
    expect(err).toMatchObject({ code: "INVALID_ARGUMENT", publicMessage: true });
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toContain("不接收远程宿主会话 ID");
    expect(() => scope.service.onDynamicConversationFrame({ ...ws, bogus: 1 } as never)).toThrow(
      expect.objectContaining({ code: "INVALID_ARGUMENT", publicMessage: true }),
    );
    expect(raw.unsubscribeConversationV4).not.toHaveBeenCalled();
  });

  it("退订：未知 id 与异工作区静默幂等，真实退订只发一次并透传 runtimePolicy 与 route", async () => {
    const { base, raw } = makeBase();
    const scope = await terminalScope(base);
    await scope.service.unsubscribeConversationV4({ ...ws, subscriptionId: "nope" });
    expect(raw.unsubscribeConversationV4).not.toHaveBeenCalled();
    await scope.service.subscribeConversationV4(subscribeParams);
    await scope.service.unsubscribeConversationV4({ ...ws2, subscriptionId: "sub-1" });
    expect(raw.unsubscribeConversationV4).not.toHaveBeenCalled();
    await scope.service.unsubscribeConversationV4({
      ...ws,
      subscriptionId: "sub-1",
      runtimePolicy: "existing-only",
    });
    const forwarded = lastArg(raw.unsubscribeConversationV4);
    expect(forwarded).toMatchObject({ subscriptionId: "sub-1", runtimePolicy: "existing-only" });
    expect(readTrustedZCodeAgentV4UnsubscribeRoute(forwarded)).toEqual({
      topic: conversationTopic("session-1"),
      connectionId: "conn-1",
    });
    await scope.service.unsubscribeConversationV4({ ...ws, subscriptionId: "sub-1" });
    expect(raw.unsubscribeConversationV4).toHaveBeenCalledTimes(1);
  });

  it("同工作区两个异 topic 订阅复用同一 subscriptionId 时，terminal 退订拒绝猜测（歧义幂等无操作）", async () => {
    const { base, raw } = makeBase();
    const scope = await terminalScope(base);
    raw.subscribeConversationV4.mockResolvedValue(ack("dup-id"));
    await scope.service.subscribeConversationV4({ ...ws, sessionId: "s-a" });
    await scope.service.subscribeConversationV4({ ...ws, sessionId: "s-b" });
    await scope.service.unsubscribeConversationV4({ ...ws, subscriptionId: "dup-id" });
    expect(raw.unsubscribeConversationV4).not.toHaveBeenCalled();
    await scope.dispose();
    expect(raw.unsubscribeConversationV4).toHaveBeenCalledTimes(2);
  });

  it("退订在基座拒绝时错误上抛，但本地归属已先行遗忘（再次退订不再调基座）", async () => {
    const { base, raw } = makeBase();
    const scope = await terminalScope(base);
    await scope.service.subscribeConversationV4(subscribeParams);
    raw.unsubscribeConversationV4.mockRejectedValueOnce(new Error("unsub-fail"));
    await expect(
      scope.service.unsubscribeConversationV4({ ...ws, subscriptionId: "sub-1" }),
    ).rejects.toThrow("unsub-fail");
    await scope.service.unsubscribeConversationV4({ ...ws, subscriptionId: "sub-1" });
    expect(raw.unsubscribeConversationV4).toHaveBeenCalledTimes(1);
  });
});

describe("trusted-host-relay 连接命名空间", () => {
  it("下游可信连接被命名空间化并保留其 clientMode 与能力位；无下游时用 relay 自身连接", async () => {
    const { base, raw } = makeBase();
    const scope = createZCodeAgentConnectionScope(base, {
      connectionId: "up",
      clientMode: "web-remote-replayable",
      role: "trusted-host-relay",
    });
    const downstream = withTrustedZCodeAgentV4Connection(
      { ...ws, sessionId: "s1", connectionId: "forged" },
      {
        connectionId: "leaf",
        clientMode: "desktop-continuous",
        workflowRunDeltas: true,
        historyFirst: true,
      },
    );
    await scope.service.conversationRowsRangeV4(downstream as never);
    expect(readTrustedZCodeAgentV4Connection(lastArg(raw.conversationRowsRangeV4))).toEqual({
      connectionId: "relay:2:up4:leaf",
      clientMode: "desktop-continuous",
      workflowRunDeltas: true,
      historyFirst: true,
    });
    await scope.service.conversationRowsRangeV4({ ...ws, sessionId: "s1", limit: 1 });
    expect(readTrustedZCodeAgentV4Connection(lastArg(raw.conversationRowsRangeV4))).toEqual({
      connectionId: "up",
      clientMode: "web-remote-replayable",
    });
  });

  it("合法长度前缀消除 a/b+c 与 a+b/c 两类连接对的命名空间碰撞", async () => {
    const ids: string[] = [];
    for (const [up, down] of [
      ["a/b", "c"],
      ["a", "b/c"],
    ] as const) {
      const { base, raw } = makeBase();
      const scope = createZCodeAgentConnectionScope(base, {
        connectionId: up,
        clientMode: "web-remote-replayable",
        role: "trusted-host-relay",
      });
      const params = withTrustedZCodeAgentV4Connection(
        { ...ws, sessionId: "s1" },
        { connectionId: down, clientMode: "desktop-continuous" },
      );
      await scope.service.conversationRowsRangeV4(params as never);
      ids.push(
        readTrustedZCodeAgentV4Connection(lastArg(raw.conversationRowsRangeV4))!.connectionId,
      );
    }
    expect(ids[0]).not.toBe(ids[1]);
    expect(ids).toEqual(["relay:3:a/b1:c", "relay:1:a3:b/c"]);
  });

  it("下游 route 与归属不匹配的退订被静默忽略；嵌套 relay 精确匹配时才退订到基座", async () => {
    const { base, raw } = makeBase();
    const outer = await terminalScope(base, { connectionId: "outer" });
    const inner = createZCodeAgentConnectionScope(outer.service, {
      connectionId: "mid",
      clientMode: "web-remote-replayable",
      role: "trusted-host-relay",
    });
    const subParams = withTrustedZCodeAgentV4Connection(subscribeParams, {
      connectionId: "leaf",
      clientMode: "desktop-continuous",
    });
    await inner.service.subscribeConversationV4(subParams as never);
    expect(raw.subscribeConversationV4).toHaveBeenCalledTimes(1);

    const wrongRoute = {
      ...ws,
      subscriptionId: "sub-1",
      [ROUTE]: { topic: conversationTopic("session-1"), connectionId: "someone-else" },
    };
    await inner.service.unsubscribeConversationV4(wrongRoute as never);
    expect(raw.unsubscribeConversationV4).not.toHaveBeenCalled();

    const rightRoute = {
      ...ws,
      subscriptionId: "sub-1",
      [ROUTE]: { topic: conversationTopic("session-1"), connectionId: "leaf" },
    };
    await inner.service.unsubscribeConversationV4(rightRoute as never);
    expect(raw.unsubscribeConversationV4).toHaveBeenCalledTimes(1);
    await inner.dispose();
    await outer.dispose();
  });
});

describe("动态事件与最近会话门禁", () => {
  it("onDynamicChatTurnState：未握手抛错、空白/多余实参 INVALID_ARGUMENT、合法只传 sessionId", async () => {
    const { base, raw, turnEmitter } = makeBase();
    const scope = createZCodeAgentConnectionScope(base, {
      connectionId: "c",
      clientMode: "desktop-continuous",
    });
    expect(() => scope.service.onDynamicChatTurnState!("s1")).toThrow(
      "fault.connection.handshakeRequired",
    );
    await scope.service.helloConversationV4();
    await scope.service.initializeConversationV4(clientHello() as never);
    expect(() => scope.service.onDynamicChatTurnState!("  ")).toThrow(
      expect.objectContaining({ code: "INVALID_ARGUMENT" }),
    );
    const asFn = scope.service.onDynamicChatTurnState as unknown as (...a: unknown[]) => unknown;
    expect(() => asFn("s1", "extra")).toThrow(
      expect.objectContaining({ code: "INVALID_ARGUMENT" }),
    );
    const ev = scope.service.onDynamicChatTurnState!("s1");
    expect(raw.onDynamicChatTurnState!).toHaveBeenCalledTimes(1);
    expect(raw.onDynamicChatTurnState!.mock.calls[0]).toEqual(["s1"]);
    const seen: unknown[] = [];
    ev((v) => seen.push(v));
    turnEmitter.fire({ turnId: "t1", state: "busy" });
    expect(seen).toEqual([{ turnId: "t1", state: "busy" }]);
  });

  it("listRecentChatSessions：未握手拒绝、web 带参拒绝、非 web 带通道空槽参数仍放行", async () => {
    const { base, raw } = makeBase();
    const scope = createZCodeAgentConnectionScope(base, {
      connectionId: "c",
      clientMode: "desktop-continuous",
    });
    await expect(scope.service.listRecentChatSessions!()).rejects.toThrow(
      "fault.connection.handshakeRequired",
    );
    await terminalScopeInit(scope);
    const withSlot = scope.service.listRecentChatSessions as unknown as (
      ...a: unknown[]
    ) => Promise<unknown>;
    await withSlot(undefined);
    expect(raw.listRecentChatSessions).toHaveBeenCalledTimes(1);

    const made = makeBase();
    const webScope = createZCodeAgentConnectionScope(
      made.base,
      { connectionId: "w", clientMode: "web-remote-replayable" },
      { webProtocol: true },
    );
    await webScope.service.helloConversationV4();
    await webScope.service.initializeConversationV4({
      kind: "clientHello",
      protocolVersion: V4_WIRE_PROTOCOL_VERSION,
      clientId: "web-1",
    } as never);
    await expect(
      (webScope.service.listRecentChatSessions as unknown as (...a: unknown[]) => Promise<unknown>)(
        "x",
      ),
    ).rejects.toMatchObject({
      code: "INVALID_ARGUMENT",
      publicMessage: true,
    });
    expect(made.raw.listRecentChatSessions).not.toHaveBeenCalled();
  });

  async function terminalScopeInit(scope: ReturnType<typeof createZCodeAgentConnectionScope>) {
    await scope.service.helloConversationV4();
    await scope.service.initializeConversationV4(clientHello() as never);
  }

  it("最近会话变更事件：带参抛 INVALID_ARGUMENT、未握手抛错；基座缺 recent 时 freeDiscussion 直通基座", async () => {
    const { base, raw, recentEmitter } = makeBase();
    const scope = await terminalScope(base);
    const changed = scope.service.onDynamicRecentChatSessionsChanged as unknown as (
      ...a: unknown[]
    ) => unknown;
    expect(() => changed({})).toThrow(
      expect.objectContaining({ code: "INVALID_ARGUMENT", publicMessage: true }),
    );
    const seen: unknown[] = [];
    scope.service.onDynamicRecentChatSessionsChanged!()((v) => seen.push(v));
    recentEmitter.fire({ completedSessionId: "s9" });
    expect(seen).toEqual([{ completedSessionId: "s9" }]);
    expect(raw.onDynamicRecentChatSessionsChanged).toHaveBeenCalledTimes(1);
    // 基座有 recent 时 freeDiscussion 别名复用同一守卫与同一基座发射器
    const freeSeen: unknown[] = [];
    scope.service.onDynamicFreeDiscussionChanged!()((v) => freeSeen.push(v));
    recentEmitter.fire({ completedSessionId: "s10" });
    expect(freeSeen).toEqual([{ completedSessionId: "s10" }]);

    const noRecent = makeBase({ recent: false, free: true });
    const bare = createZCodeAgentConnectionScope(noRecent.base, {
      connectionId: "c",
      clientMode: "desktop-continuous",
    });
    expect(bare.service.listRecentChatSessions).toBeUndefined();
    expect(bare.service.onDynamicChatTurnState).toBeUndefined();
    expect(bare.service.onDynamicRecentChatSessionsChanged).toBeUndefined();
    // 无 recent 覆盖时 freeDiscussion 透传基座绑定方法且不需要握手
    const bareSeen: unknown[] = [];
    bare.service.onDynamicFreeDiscussionChanged!()((v) => bareSeen.push(v));
    noRecent.freeEmitter.fire({ completedSessionId: "sx" });
    expect(bareSeen).toEqual([{ completedSessionId: "sx" }]);
  });
});

describe("透传、dispose 与关闭语义", () => {
  it("未覆盖方法是绑定到基座的透传（this 保留），非函数属性原样透传", async () => {
    const { base, raw } = makeBase();
    (raw as unknown as Record<string, unknown>).getSkillReferenceCatalog = async function (
      this: unknown,
    ) {
      return { skills: [this === raw ? "seen" : "lost"] };
    };
    void base;
    const scope = await terminalScope(base);
    const out = (await scope.service.getSkillReferenceCatalog({
      workspacePath: "/w",
    })) as unknown as {
      skills: string[];
    };
    expect(out.skills).toEqual(["seen"]);
  });

  it("dispose 退订全部归属、拒绝其一仍完成其余、重复 dispose 幂等、关闭后入口抛 closed 而退订静默", async () => {
    const { base, raw, upstream } = makeBase();
    const scope = await terminalScope(base);
    raw.subscribeConversationV4.mockResolvedValueOnce(ack("sub-a"));
    raw.subscribeConversationV4.mockResolvedValueOnce(ack("sub-b"));
    await scope.service.subscribeConversationV4({ ...ws, sessionId: "s-a" });
    await scope.service.subscribeConversationV4({ ...ws, sessionId: "s-b" });
    raw.unsubscribeConversationV4.mockRejectedValueOnce(new Error("unsub-boom"));
    await scope.dispose();
    expect(raw.unsubscribeConversationV4).toHaveBeenCalledTimes(2);
    await scope.dispose();
    expect(raw.unsubscribeConversationV4).toHaveBeenCalledTimes(2);

    await expect(scope.service.helloConversationV4()).rejects.toThrow("fault.connection.closed");
    await expect(scope.service.subscribeConversationV4(subscribeParams)).rejects.toThrow(
      "fault.connection.closed",
    );
    await expect(scope.service.sendConversationCommandV4(commandParams())).rejects.toThrow(
      "fault.connection.closed",
    );
    await expect(
      scope.service.resyncConversationV4({ ...ws, subscriptionId: "sub-a", base: null }),
    ).rejects.toThrow("fault.connection.closed");
    await scope.service.unsubscribeConversationV4({ ...ws, subscriptionId: "sub-a" });
    expect(raw.unsubscribeConversationV4).toHaveBeenCalledTimes(2);
    // 上游帧路由已拆：监听不再收到
    const got: string[] = [];
    upstream.fire(frameFor("s-a", "sub-a"));
    expect(got).toEqual([]);
  });

  it("dispose 后迟到的订阅 ACK 不投递暂存帧、反向退订且订阅 Promise 拒绝", async () => {
    const { base, upstream, raw } = makeBase();
    const scope = await terminalScope(base, { role: "trusted-host-relay", connectionId: "rc" });
    const got: string[] = [];
    scope.service.onDynamicConversationFrame(subscribeParams)((f) => got.push(f.subscriptionId));
    const gate = deferred<SubscribeResult>();
    raw.subscribeConversationV4.mockImplementationOnce(() => gate.promise);
    const pending = scope.service.subscribeConversationV4(subscribeParams);
    upstream.fire(frameFor("session-1", "sub-late"));
    await scope.dispose();
    gate.resolve(ack("sub-late"));
    await expect(pending).rejects.toThrow("fault.connection.closed");
    expect(got).toEqual([]);
    expect(raw.unsubscribeConversationV4).toHaveBeenCalledTimes(1);
  });
});

describe("工作区键归一", () => {
  it("workspaceIdentity 空白时回落到 workspacePath 分组，退订按同一规则命中", async () => {
    const { base, raw } = makeBase();
    const scope = await terminalScope(base);
    await scope.service.subscribeConversationV4({
      workspacePath: "/only-path",
      workspaceIdentity: "   ",
      sessionId: "s1",
    });
    await scope.service.unsubscribeConversationV4({
      workspacePath: "/only-path",
      subscriptionId: "sub-1",
    });
    expect(raw.unsubscribeConversationV4).toHaveBeenCalledTimes(1);
    expect(lastArg(raw.unsubscribeConversationV4)).toMatchObject({ workspacePath: "/only-path" });
  });
});

describe("其余转发路径", () => {
  it("子代理行查询与文本发送合法时透传并注入可信连接", async () => {
    const { base, raw, ackObj } = makeBase();
    const scope = await terminalScope(base);
    const rows = await scope.service.conversationSubagentRowsRangeV4({
      ...ws,
      sessionId: "s1",
      agentId: "a1",
      limit: 10,
    });
    expect(rows).toBeNull();
    expect(
      readTrustedZCodeAgentV4Connection(lastArg(raw.conversationSubagentRowsRangeV4)),
    ).toMatchObject({
      connectionId: "conn-1",
    });
    const sent = await scope.service.sendConversationSubagentTextV4({
      ...ws,
      sessionId: "s1",
      agentId: "a1",
      text: "继续",
      commandId: "cmd-9",
    });
    expect(sent).toBe(ackObj);
    expect(lastArg(raw.sendConversationSubagentTextV4)).toMatchObject({
      text: "继续",
      commandId: "cmd-9",
    });
  });

  it("附件 committed 直达、commit/read/abort 合法转发，非 staging 的 begin 结果不触发 abort", async () => {
    const { base, raw } = makeBase();
    const scope = await terminalScope(base);
    const begin = await scope.service.attachmentBeginV4({
      ...ws,
      sessionId: "s1",
      uploadId: "u1",
      fileName: "f.txt",
      mime: "text/plain",
      totalBytes: 0,
      totalChunks: 0,
      checksum: "sha256:abc",
    });
    expect(begin).toEqual({ state: "committed", ref: "att-1" });
    expect(raw.attachmentAbortV4).not.toHaveBeenCalled();
    await scope.service.attachmentCommitV4({ ...ws, sessionId: "s1", uploadId: "u1" });
    await scope.service.attachmentReadV4({
      ...ws,
      sessionId: "s1",
      ref: "att-1",
      offset: 0,
      limit: 4,
    });
    await scope.service.attachmentAbortV4({ ...ws, sessionId: "s1", uploadId: "u1" });
    expect(raw.attachmentCommitV4).toHaveBeenCalledTimes(1);
    expect(raw.attachmentReadV4).toHaveBeenCalledTimes(1);
    expect(raw.attachmentAbortV4).toHaveBeenCalledTimes(1);
    expect(readTrustedZCodeAgentV4Connection(lastArg(raw.attachmentCommitV4))).toMatchObject({
      connectionId: "conn-1",
    });
  });
});
