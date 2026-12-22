// @vitest-environment jsdom
import { act } from "react";
import { describe, expect, it, vi } from "bun:test";
import { PendingCommandRegistry } from "../../../packages/ui/src/v4/pendingCommandRegistry.js";
import {
  usePendingCommandRecovery,
  type UsePendingCommandRecoveryOptions,
} from "../../../packages/ui/src/v4/usePendingCommandRecovery.js";
import { createCommandEnvelope } from "../../../packages/ui/src/v4/commandFactory.js";
import type { CommandAck } from "../../../packages/shared/src/zcode-protocol-v4/index.js";
import { render } from "../support/render.js";
import { installDomStubs, makeSnapshot, userRow } from "./fakeTransport.js";
import { flushAsync } from "./harness.js";

installDomStubs();

const WS = "/ws";

function Probe(props: UsePendingCommandRecoveryOptions) {
  const { pendingSend, recoverableCommands, checkReceipts } = usePendingCommandRecovery(props);
  return (
    <div>
      <span data-pending={String(pendingSend)}>{String(pendingSend)}</span>
      <span data-recoverable={recoverableCommands.map((e) => e.commandId).join(",")}>
        {recoverableCommands.map((e) => e.commandId).join(",")}
      </span>
      <button type="button" data-check onClick={() => checkReceipts()}>
        对账
      </button>
    </div>
  );
}

function makeRegistry() {
  return new PendingCommandRegistry({ storage: null, now: () => 1_000 });
}

function recordSend(
  registry: PendingCommandRegistry,
  over: {
    sessionId?: string | null;
    clientNamespace?: string;
    workspacePath?: string;
    settleOnAdmission?: boolean;
  } = {},
) {
  const envelope = createCommandEnvelope({
    type: "sendText",
    sessionId: over.sessionId === undefined ? "s1" : over.sessionId,
    payload: { text: "待发送正文" } as never,
  });
  const entry = registry.record(envelope, {
    clientNamespace: over.clientNamespace ?? "ns1",
    settleOnAdmission: over.settleOnAdmission ?? true,
    workspace: { workspacePath: over.workspacePath ?? WS },
  });
  if (!entry) throw new Error("登记失败：replay 为空");
  return entry;
}

function recordCreate(
  registry: PendingCommandRegistry,
  workspacePath: string,
  clientNamespace = "ns1",
) {
  const envelope = createCommandEnvelope({
    type: "createSession",
    sessionId: null,
    payload: { workspacePath, firstInput: { text: "首条" } } as never,
  });
  const entry = registry.record(envelope, {
    clientNamespace,
    workspace: { workspacePath },
  });
  if (!entry) throw new Error("登记失败：createSession replay 为空");
  return entry;
}

function ack(over: Partial<CommandAck> & Pick<CommandAck, "commandId">): CommandAck {
  return { status: "accepted", revisionAtDecision: 1, ...over };
}

/** 受控 query 面：按预置计划逐条回结果，未预置回 unknown。 */
function makeLayer(plan: Map<string, unknown>) {
  const calls: Array<{ commands: Array<{ sessionId: string | null; commandId: string }> }> = [];
  const queryCommands = vi.fn(
    async (params: { commands: Array<{ sessionId: string | null; commandId: string }> }) => {
      calls.push(params);
      return {
        results: params.commands.map((key) => ({
          key,
          result: plan.get(key.commandId) ?? "unknown",
        })),
      };
    },
  );
  return { layer: { queryCommands } as never, queryCommands, calls };
}

const pendingOf = (c: HTMLElement) => c.querySelector("[data-pending]")?.textContent;
const recoverableOf = (c: HTMLElement) => c.querySelector("[data-recoverable]")?.textContent;

function baseProps(
  registry: PendingCommandRegistry,
  over: Partial<UsePendingCommandRecoveryOptions> = {},
): UsePendingCommandRecoveryOptions {
  return {
    registry,
    clientNamespace: "ns1",
    remoteAvailable: true,
    layer: { queryCommands: vi.fn(async () => ({ results: [] })) } as never,
    sessionId: "s1",
    snapshot: null,
    status: "live",
    subscriptionId: "sub-1",
    workspacePath: WS,
    ...over,
  };
}

describe("usePendingCommandRecovery", () => {
  it("live 且有 subscriptionId 时按 commandId 对账，accepted localCommand 回调上层并清账", async () => {
    const registry = makeRegistry();
    const entry = recordSend(registry);
    const renameAck = ack({
      commandId: entry.commandId,
      result: { type: "localCommand", name: "rename", output: "已改名" },
    });
    const plan = new Map<string, unknown>([[entry.commandId, renameAck]]);
    const { layer, calls } = makeLayer(plan);
    const onRecovered = vi.fn();

    const { container } = render(
      <Probe {...baseProps(registry, { layer, onRecoveredLocalCommand: onRecovered })} />,
    );
    await flushAsync(3);

    expect(calls).toHaveLength(1);
    expect(calls[0]?.commands).toEqual([{ sessionId: "s1", commandId: entry.commandId }]);
    expect(onRecovered).toHaveBeenCalledTimes(1);
    expect(onRecovered).toHaveBeenCalledWith(renameAck);
    expect(pendingOf(container)).toBe("false");
    expect(recoverableOf(container)).toBe("");
  });

  it("对账结果 unknown 时账本保留，pendingSend 继续为真且不回调", async () => {
    const registry = makeRegistry();
    const entry = recordSend(registry);
    const { layer, calls } = makeLayer(new Map());
    const onRecovered = vi.fn();

    const { container } = render(
      <Probe {...baseProps(registry, { layer, onRecoveredLocalCommand: onRecovered })} />,
    );
    await flushAsync(3);
    expect(calls).toHaveLength(1);
    expect(onRecovered).not.toHaveBeenCalled();
    expect(pendingOf(container)).toBe("true");
    expect(registry.list("s1").map((e) => e.commandId)).toEqual([entry.commandId]);
  });

  it("明确 rejected 时清账但不产生可重发记录", async () => {
    const registry = makeRegistry();
    const entry = recordSend(registry);
    const rejected = ack({ commandId: entry.commandId, status: "rejected" });
    const { layer } = makeLayer(new Map([[entry.commandId, rejected]]));
    const onRecovered = vi.fn();

    const { container } = render(
      <Probe {...baseProps(registry, { layer, onRecoveredLocalCommand: onRecovered })} />,
    );
    await flushAsync(3);
    expect(onRecovered).not.toHaveBeenCalled();
    expect(pendingOf(container)).toBe("false");
    expect(recoverableOf(container)).toBe("");
    expect(registry.list("s1")).toEqual([]);
  });

  it("重启丢弃的 failed 标记为可恢复，pendingSend 释放但横幅线索保留", async () => {
    const registry = makeRegistry();
    const entry = recordSend(registry);
    const discarded = ack({
      commandId: entry.commandId,
      status: "failed",
      reasonCode: "fault.command.inputDiscardedOnRestart",
    });
    const { layer } = makeLayer(new Map([[entry.commandId, discarded]]));

    const { container } = render(<Probe {...baseProps(registry, { layer })} />);
    await flushAsync(3);
    expect(pendingOf(container)).toBe("false");
    expect(recoverableOf(container)).toBe(entry.commandId);
  });

  it("非 live / 无 subscriptionId / 远端不可用时不对账（账本原样保留）", async () => {
    for (const over of [
      { status: "connecting" as const },
      { status: "error" as const },
      { status: "closed" as const },
      { subscriptionId: null },
      { remoteAvailable: false },
    ]) {
      const registry = makeRegistry();
      recordSend(registry);
      const { layer, queryCommands } = makeLayer(new Map());
      const { container, unmount } = render(<Probe {...baseProps(registry, { layer, ...over })} />);
      await flushAsync(2);
      expect(queryCommands).not.toHaveBeenCalled();
      expect(pendingOf(container)).toBe("true");
      unmount();
    }
  });

  it("checkReceipts 可在 unknown 后重新对账并结算", async () => {
    const registry = makeRegistry();
    const entry = recordSend(registry);
    const plan = new Map<string, unknown>();
    const { layer, queryCommands } = makeLayer(plan);
    const onRecovered = vi.fn();

    const { container } = render(
      <Probe {...baseProps(registry, { layer, onRecoveredLocalCommand: onRecovered })} />,
    );
    await flushAsync(3);
    expect(pendingOf(container)).toBe("true");
    expect(queryCommands).toHaveBeenCalledTimes(1);

    plan.set(
      entry.commandId,
      ack({
        commandId: entry.commandId,
        result: { type: "localCommand", name: "rename", output: "已改名" },
      }),
    );
    await act(async () => {
      container.querySelector<HTMLButtonElement>("[data-check]")?.click();
    });
    await flushAsync(3);
    expect(queryCommands.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(onRecovered).toHaveBeenCalledTimes(1);
    expect(pendingOf(container)).toBe("false");
  });

  it("snapshot 权威投影（userInput sourceCommandId）直接结算待对账条目", async () => {
    const registry = makeRegistry();
    const entry = recordSend(registry);
    const { layer, queryCommands } = makeLayer(new Map());
    const snapshot = makeSnapshot("s1", [
      userRow({ rowId: 2, text: "待发送正文", sourceCommandId: entry.commandId }),
    ]);

    const { container, rerender } = render(
      <Probe {...baseProps(registry, { layer, status: "connecting", subscriptionId: null })} />,
    );
    await flushAsync(2);
    expect(pendingOf(container)).toBe("true");

    rerender(
      <Probe
        {...baseProps(registry, {
          layer,
          status: "connecting",
          subscriptionId: null,
          snapshot,
        })}
      />,
    );
    await flushAsync(2);
    expect(pendingOf(container)).toBe("false");
    expect(queryCommands).not.toHaveBeenCalled();
  });

  it("createSession 的 null 桶恢复线索按 workspace/client 隔离展示", async () => {
    const registry = makeRegistry();
    const mine = recordCreate(registry, WS);
    const otherWs = recordCreate(registry, "/other-ws");
    const otherClient = recordCreate(registry, WS, "other-ns");
    // 直接以权威对账结果把三条都标为 discarded，验证展示层过滤而非对账过滤。
    for (const target of [mine, otherWs, otherClient]) {
      registry.applyQuery({
        results: [
          {
            key: { sessionId: null, commandId: target.commandId },
            result: ack({
              commandId: target.commandId,
              status: "failed",
              reasonCode: "fault.command.inputDiscardedOnRestart",
            }),
          },
        ],
      } as never);
    }

    const { layer } = makeLayer(new Map());
    const { container, rerender } = render(
      <Probe {...baseProps(registry, { layer, status: "connecting", subscriptionId: null })} />,
    );
    await flushAsync(2);
    expect(recoverableOf(container)).toBe(mine.commandId);

    rerender(
      <Probe
        {...baseProps(registry, {
          layer,
          status: "connecting",
          subscriptionId: null,
          workspacePath: "/other-ws",
        })}
      />,
    );
    await flushAsync(1);
    expect(recoverableOf(container)).toBe(otherWs.commandId);
  });

  it("其他 clientNamespace 的在途命令不计入本 pane 的 pendingSend", async () => {
    const registry = makeRegistry();
    recordSend(registry, { clientNamespace: "someone-else" });
    const { layer } = makeLayer(new Map());
    const { container } = render(<Probe {...baseProps(registry, { layer })} />);
    await flushAsync(2);
    expect(pendingOf(container)).toBe("false");
    expect(recoverableOf(container)).toBe("");
  });

  it("切换 sessionId 后旧会话的 pending 不串到新会话", async () => {
    const registry = makeRegistry();
    recordSend(registry, { sessionId: "s1" });
    const { layer } = makeLayer(new Map());
    const { container, rerender } = render(<Probe {...baseProps(registry, { layer })} />);
    await flushAsync(2);
    expect(pendingOf(container)).toBe("true");

    rerender(
      <Probe {...baseProps(registry, { layer, sessionId: "s2", subscriptionId: "sub-2" })} />,
    );
    await flushAsync(2);
    expect(pendingOf(container)).toBe("false");
  });

  it("对账查询失败时保留账本且不抛错", async () => {
    const registry = makeRegistry();
    recordSend(registry);
    const layer = {
      queryCommands: vi.fn(async () => {
        throw new Error("query transport down");
      }),
    } as never;
    const onRecovered = vi.fn();
    const { container } = render(
      <Probe {...baseProps(registry, { layer, onRecoveredLocalCommand: onRecovered })} />,
    );
    await flushAsync(3);
    expect(onRecovered).not.toHaveBeenCalled();
    expect(pendingOf(container)).toBe("true");
  });
});
