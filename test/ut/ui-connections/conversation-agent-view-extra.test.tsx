// @vitest-environment jsdom
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ZCodeIntlProvider } from "../../../packages/ui/src/i18n/IntlProvider.js";
import { useConversationAgentView } from "../../../packages/ui/src/v4/useConversationAgentView.js";
import { render } from "../support/render.js";
import { headerRow, installDomStubs, textRow } from "../ui-session/fakeTransport.js";

installDomStubs();

type AgentSummary = {
  id: string;
  name: string;
  status: string;
  canSend?: boolean;
  failureReason?: string;
};

type RowsResult = {
  status: string;
  rows: unknown[];
  hasMore: boolean;
  atLogEpoch: string;
} | null;

function makeReader(impl: {
  list?: (target: unknown) => Promise<AgentSummary[]>;
  rows?: (params: Record<string, unknown>, callIndex: number) => Promise<RowsResult>;
}) {
  const listCalls: unknown[] = [];
  const rowsCalls: Array<Record<string, unknown>> = [];
  const agent = {
    listConversationSubagentsV4: vi.fn(async (target: unknown) => {
      listCalls.push(target);
      return impl.list ? impl.list(target) : [];
    }),
    conversationSubagentRowsRangeV4: vi.fn(async (params: Record<string, unknown>) => {
      rowsCalls.push(params);
      return impl.rows ? impl.rows(params, rowsCalls.length - 1) : null;
    }),
  };
  return { agent: agent as never, listCalls, rowsCalls };
}

const targetFor = (sessionId: string, over: Record<string, unknown> = {}) =>
  ({ sessionId, workspacePath: "/ws", ...over }) as never;

function summary(id: string, over: Partial<AgentSummary> = {}): AgentSummary {
  return { id, name: `Agent-${id}`, status: "success", canSend: true, ...over };
}

function rowsResult(rows: unknown[], over: Partial<NonNullable<RowsResult>> = {}): RowsResult {
  return { status: "success", rows, hasMore: false, atLogEpoch: "epoch-1", ...over };
}

const textRows = (...ids: number[]) => ids.map((rowId) => textRow({ rowId, text: `行${rowId}` }));

interface ProbeProps {
  agent: never;
  target: never;
  parentUpdates?: unknown;
  paneActive?: boolean;
  beforeRead?: (agent: never) => Promise<unknown>;
  historyEpoch?: string;
}

function Probe({
  agent,
  target,
  parentUpdates = 0,
  paneActive = true,
  beforeRead,
  historyEpoch,
}: ProbeProps) {
  const view = useConversationAgentView(
    agent,
    target,
    parentUpdates as never,
    paneActive,
    beforeRead as never,
    historyEpoch,
  );
  return (
    <div>
      <span data-agents>{view.agents.map((a) => `${a.id}:${a.status}`).join(",")}</span>
      <span data-selected={view.selectedAgentId ?? "none"}>{view.selectedAgentId ?? "none"}</span>
      <span data-rows>
        {view.rows.map((r) => ("text" in r ? String(r.text) : r.kind)).join("|")}
      </span>
      <span data-loading={String(view.loading)}>{String(view.loading)}</span>
      <span data-error={view.error?.message ?? ""}>{view.error?.message ?? ""}</span>
      <span data-failure={view.failureMessage ?? ""}>{view.failureMessage ?? ""}</span>
      <button type="button" data-select-a1 onClick={() => view.selectAgent("a1")}>
        选 a1
      </button>
      <button type="button" data-select-a2 onClick={() => view.selectAgent("a2")}>
        选 a2
      </button>
      <button type="button" data-select-none onClick={() => view.selectAgent(null)}>
        回父会话
      </button>
      <button type="button" data-retry onClick={() => view.retry()}>
        重试
      </button>
      <button type="button" data-older onClick={() => void view.loadOlder()}>
        更早
      </button>
      <button type="button" data-refresh-a1 onClick={() => view.refresh("a1")}>
        刷新 a1
      </button>
    </div>
  );
}

function harness(props: ProbeProps) {
  return (
    <ZCodeIntlProvider>
      <Probe {...props} />
    </ZCodeIntlProvider>
  );
}

async function flush(rounds = 6): Promise<void> {
  for (let i = 0; i < rounds; i += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

const at = (c: HTMLElement, sel: string) => c.querySelector(sel)?.textContent;
async function click(c: HTMLElement, sel: string) {
  await act(async () => {
    c.querySelector<HTMLButtonElement>(sel)?.click();
  });
  await flush(4);
}

afterEach(() => {
  vi.useRealTimers();
});

describe("useConversationAgentView · 补漏（与 ui-session 用例不重复）", () => {
  it("失败原因 nameConflict 与 invalidResult 给出可执行的中文提示", async () => {
    const { agent } = makeReader({
      list: async () => [
        summary("a1", { status: "failed", failureReason: "nameConflict" }),
        summary("a2", { status: "failed", failureReason: "invalidResult" }),
      ],
      rows: async () => rowsResult([]),
    });
    const { container } = render(harness({ agent, target: targetFor("s1") }));
    await flush();
    await click(container, "[data-select-a1]");
    expect(at(container, "[data-failure]")).toBe(
      "子代理名称已被占用，任务未启动。请让主代理换个名称重新分配。",
    );
    await click(container, "[data-select-a2]");
    expect(at(container, "[data-failure]")).toBe(
      "子代理返回的结果不符合任务要求。请核对输出格式后重新分配。",
    );
  });

  it("同名册下选择已运行中的子代理常驻时，失败提示不出现在运行/成功代理上", async () => {
    const { agent } = makeReader({
      list: async () => [
        summary("a1", { status: "running", failureReason: "nameConflict" }),
        summary("a2", { status: "success" }),
      ],
      rows: async () => rowsResult([]),
    });
    const { container } = render(harness({ agent, target: targetFor("s1") }));
    await flush();
    await click(container, "[data-select-a1]");
    expect(at(container, "[data-failure]")).toBe("");
    await click(container, "[data-select-a2]");
    expect(at(container, "[data-failure]")).toBe("");
  });

  it("agent 变为 null 时断开读取但保留选择；agent 恢复后无需重选即续读子行", async () => {
    const { agent, listCalls, rowsCalls } = makeReader({
      list: async () => [summary("a1")],
      rows: async () => rowsResult([textRow({ rowId: 1, text: "子行" })]),
    });
    const { container, rerender } = render(harness({ agent, target: targetFor("s1") }));
    await flush();
    await click(container, "[data-select-a1]");
    expect(at(container, "[data-rows]")).toBe("子行");

    rerender(harness({ agent: null as never, target: targetFor("s1") }));
    await flush();
    expect(at(container, "[data-selected]")).toBe("a1");
    // 旧子行不再展示，但名册（切换栏）在传输丢失时仍保留可用。
    expect(at(container, "[data-rows]")).toBe("");
    expect(at(container, "[data-agents]")).toContain("a1");
    expect(at(container, "[data-loading]")).toBe("false");
    const listAfterNull = listCalls.length;
    const rowsAfterNull = rowsCalls.length;

    rerender(harness({ agent, target: targetFor("s1") }));
    await flush();
    expect(listCalls.length).toBeGreaterThan(listAfterNull);
    expect(rowsCalls.length).toBeGreaterThan(rowsAfterNull);
    expect(at(container, "[data-selected]")).toBe("a1");
    expect(at(container, "[data-rows]")).toBe("子行");
  });

  it("historyEpoch 变化视为新父作用域：选择清空且名册按新作用域重读", async () => {
    const { agent, listCalls } = makeReader({
      list: async () => [summary("a1")],
      rows: async () => rowsResult([textRow({ rowId: 1, text: "子行" })]),
    });
    const { container, rerender } = render(
      harness({ agent, target: targetFor("s1"), historyEpoch: "hist-1" }),
    );
    await flush();
    await click(container, "[data-select-a1]");
    expect(at(container, "[data-rows]")).toBe("子行");
    const listBefore = listCalls.length;

    rerender(harness({ agent, target: targetFor("s1"), historyEpoch: "hist-2" }));
    await flush();
    expect(listCalls.length).toBeGreaterThan(listBefore);
    expect(at(container, "[data-selected]")).toBe("none");
    expect(at(container, "[data-rows]")).toBe("");
  });

  it("target 的 workspaceIdentity 与 remoteSessionId 透传到名册与行窗请求", async () => {
    const { agent, listCalls, rowsCalls } = makeReader({
      list: async () => [summary("a1")],
      rows: async () => rowsResult([]),
    });
    const target = targetFor("s1", { workspaceIdentity: "ws-id-9", remoteSessionId: "remote-7" });
    const { container } = render(harness({ agent, target }));
    await flush();
    expect(listCalls[0]).toMatchObject({
      sessionId: "s1",
      workspacePath: "/ws",
      workspaceIdentity: "ws-id-9",
      remoteSessionId: "remote-7",
    });
    await click(container, "[data-select-a1]");
    expect(rowsCalls[0]).toMatchObject({
      sessionId: "s1",
      workspacePath: "/ws",
      workspaceIdentity: "ws-id-9",
      remoteSessionId: "remote-7",
      agentId: "a1",
    });
  });

  it("beforeRead 只拒绝子行读取时：名册照常，行窗错误暴露且重试可恢复", async () => {
    let gateChild = true;
    let beforeCalls = 0;
    const beforeRead = vi.fn(async () => {
      beforeCalls += 1;
      // 第 1 次是名册读取（放行），随后子行读取在未开闸时拒绝。
      if (gateChild && beforeCalls > 1) throw new Error("child handshake failed");
    });
    const { agent, rowsCalls } = makeReader({
      list: async () => [summary("a1")],
      rows: async () => rowsResult([textRow({ rowId: 1, text: "恢复子行" })]),
    });
    const { container } = render(
      harness({ agent, target: targetFor("s1"), beforeRead: beforeRead as never }),
    );
    await flush();
    expect(at(container, "[data-agents]")).toContain("a1");

    await click(container, "[data-select-a1]");
    expect(at(container, "[data-error]")).toBe("child handshake failed");
    expect(rowsCalls).toEqual([]);

    gateChild = false;
    await click(container, "[data-retry]");
    expect(at(container, "[data-error]")).toBe("");
    expect(at(container, "[data-rows]")).toBe("恢复子行");
  });

  it("行读取失败后 refresh(当前代理) 直接重读恢复，不刷新名册", async () => {
    let attempt = 0;
    const { agent, listCalls } = makeReader({
      list: async () => [summary("a1")],
      rows: async () => {
        attempt += 1;
        if (attempt === 1) throw new Error("rows down");
        return rowsResult([textRow({ rowId: 1, text: "刷新后行" })]);
      },
    });
    const { container } = render(harness({ agent, target: targetFor("s1") }));
    await flush();
    await click(container, "[data-select-a1]");
    expect(at(container, "[data-error]")).toBe("rows down");
    const listCount = listCalls.length;

    await click(container, "[data-refresh-a1]");
    expect(at(container, "[data-error]")).toBe("");
    expect(at(container, "[data-rows]")).toBe("刷新后行");
    expect(listCalls).toHaveLength(listCount);
  });

  it("重复选择同一代理不重复发读取", async () => {
    const { agent, rowsCalls } = makeReader({
      list: async () => [summary("a1")],
      rows: async () => rowsResult([]),
    });
    const { container } = render(harness({ agent, target: targetFor("s1") }));
    await flush();
    await click(container, "[data-select-a1]");
    await click(container, "[data-select-a1]");
    await click(container, "[data-select-a1]");
    expect(rowsCalls).toHaveLength(1);
  });

  it("loadOlder 后尾行重读在新尾页与已分页窗口重叠时保留更早行（keepOlderRows 合并）", async () => {
    const { agent } = makeReader({
      list: async () => [summary("a1", { status: "running" })],
      rows: async (params, i) => {
        if (params.beforeRowId !== undefined) {
          return rowsResult(textRows(1, 2), { hasMore: true });
        }
        if (i === 0) return rowsResult(textRows(3, 4, 5), { hasMore: true, status: "running" });
        return rowsResult(textRows(4, 5, 6), { hasMore: true, status: "running" });
      },
    });
    const { container, rerender } = render(harness({ agent, target: targetFor("s1") }));
    await flush();
    await click(container, "[data-select-a1]");
    expect(at(container, "[data-rows]")).toBe("行3|行4|行5");
    await click(container, "[data-older]");
    expect(at(container, "[data-rows]")).toBe("行1|行2|行3|行4|行5");

    // directoryRevision 变化触发尾读重读：新尾页 [4,5,6] 与旧窗口重叠在 4。
    rerender(harness({ agent, target: targetFor("s1"), parentUpdates: 1 }));
    await flush();
    expect(at(container, "[data-rows]")).toBe("行1|行2|行3|行4|行5|行6");
  });

  it("尾行重读的 logEpoch 已变化时丢弃旧窗口只留新尾页", async () => {
    const { agent } = makeReader({
      list: async () => [summary("a1", { status: "running" })],
      rows: async (params, i) => {
        if (params.beforeRowId !== undefined) {
          return rowsResult(textRows(1, 2), { hasMore: true });
        }
        if (i === 0) return rowsResult(textRows(3, 4, 5), { hasMore: true, status: "running" });
        return rowsResult(textRows(9), { hasMore: true, status: "running", atLogEpoch: "epoch-2" });
      },
    });
    const { container, rerender } = render(harness({ agent, target: targetFor("s1") }));
    await flush();
    await click(container, "[data-select-a1]");
    await click(container, "[data-older]");
    expect(at(container, "[data-rows]")).toBe("行1|行2|行3|行4|行5");

    rerender(harness({ agent, target: targetFor("s1"), parentUpdates: 1 }));
    await flush();
    expect(at(container, "[data-rows]")).toBe("行9");
  });

  it("已结算尾页截断了运行态轮头时不把旧轮头拼回新尾页", async () => {
    const { agent } = makeReader({
      list: async () => [summary("a1", { status: "running" })],
      rows: async (params, i) => {
        if (params.beforeRowId !== undefined) {
          return rowsResult(
            [headerRow({ rowId: 1, state: "running" }), textRow({ rowId: 2, text: "行2" })],
            { hasMore: true },
          );
        }
        if (i === 0) return rowsResult(textRows(2, 3), { hasMore: true, status: "running" });
        // 重读尾页已结算（status success），窗口从行 2 起、不含运行态轮头 1。
        return rowsResult(textRows(2, 3, 4), { hasMore: true, status: "success" });
      },
    });
    const { container, rerender } = render(harness({ agent, target: targetFor("s1") }));
    await flush();
    await click(container, "[data-select-a1]");
    await click(container, "[data-older]");
    expect(at(container, "[data-rows]")).toBe("turnHeader|行2|行3");

    rerender(harness({ agent, target: targetFor("s1"), parentUpdates: 1 }));
    await flush();
    expect(at(container, "[data-rows]")).toBe("行2|行3|行4");
  });

  it("loadOlder 在重读尾行进行中排队：尾读完成后才以其首行游标发分页读", async () => {
    const gate = Promise.withResolvers<RowsResult>();
    const { agent, rowsCalls } = makeReader({
      list: async () => [summary("a1", { status: "running" })],
      rows: (params, i) => {
        if (i === 1) return gate.promise;
        if (params.beforeRowId !== undefined) {
          return Promise.resolve(rowsResult(textRows(1, 2), { hasMore: false }));
        }
        return Promise.resolve(rowsResult(textRows(3, 4), { hasMore: true, status: "running" }));
      },
    });
    const { container, rerender } = render(harness({ agent, target: targetFor("s1") }));
    await flush();
    await click(container, "[data-select-a1]");
    expect(rowsCalls).toHaveLength(1);
    expect(at(container, "[data-rows]")).toBe("行3|行4");

    // directoryRevision 变化触发尾页重读（第 2 次读，被 gate 挂起）。
    rerender(harness({ agent, target: targetFor("s1"), parentUpdates: 1 }));
    await flush();
    expect(rowsCalls).toHaveLength(2);

    await click(container, "[data-older]");
    // 尾读未完成：分页请求排队，不并发发出。
    expect(rowsCalls).toHaveLength(2);
    expect(at(container, "[data-loading]")).toBe("true");

    await act(async () => {
      gate.resolve(rowsResult(textRows(3, 4, 5), { hasMore: true, status: "running" }));
    });
    await flush();
    expect(rowsCalls).toHaveLength(3);
    expect(rowsCalls[2]).toMatchObject({ beforeRowId: 3 });
    expect(at(container, "[data-rows]")).toBe("行1|行2|行3|行4|行5");
  });

  it("分页读返回新 logEpoch 时整窗作废并重读新纪元尾页", async () => {
    const { agent, rowsCalls } = makeReader({
      list: async () => [summary("a1")],
      rows: async (params, i) => {
        if (i === 0) return rowsResult(textRows(3, 4), { hasMore: true, atLogEpoch: "epoch-1" });
        if (params.beforeRowId !== undefined) {
          return rowsResult(textRows(1, 2), { hasMore: false, atLogEpoch: "epoch-2" });
        }
        return rowsResult(textRows(5), { hasMore: false, atLogEpoch: "epoch-2" });
      },
    });
    const { container } = render(harness({ agent, target: targetFor("s1") }));
    await flush();
    await click(container, "[data-select-a1]");
    expect(at(container, "[data-rows]")).toBe("行3|行4");

    await click(container, "[data-older]");
    await flush();
    expect(rowsCalls.map((c) => c.beforeRowId)).toEqual([undefined, 3, undefined]);
    expect(at(container, "[data-rows]")).toBe("行5");
  });

  it("运行中的子代理每 2 秒活读尾页，结算后停止轮询", async () => {
    const versions: RowsResult[] = [
      rowsResult([textRow({ rowId: 1, text: "v1" })], { status: "running" }),
      rowsResult([textRow({ rowId: 1, text: "v1" }), textRow({ rowId: 2, text: "v2" })], {
        status: "running",
      }),
      rowsResult([textRow({ rowId: 1, text: "v1" }), textRow({ rowId: 2, text: "v2-final" })], {
        status: "success",
      }),
    ];
    let rosterStatus = "running";
    const { agent, rowsCalls } = makeReader({
      list: async () => [summary("a1", { status: rosterStatus })],
      rows: async (_params, i) => versions[Math.min(i, versions.length - 1)] ?? null,
    });
    const { container, rerender } = render(harness({ agent, target: targetFor("s1") }));
    // 在首次尾读完成前装假计时，使 2 秒活读定时器落在假时钟上。
    vi.useFakeTimers();
    await flush();
    await click(container, "[data-select-a1]");
    expect(at(container, "[data-rows]")).toBe("v1");
    expect(rowsCalls).toHaveLength(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000);
    });
    expect(rowsCalls).toHaveLength(2);
    expect(at(container, "[data-rows]")).toBe("v1|v2");

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000);
    });
    expect(rowsCalls).toHaveLength(3);
    expect(at(container, "[data-rows]")).toBe("v1|v2-final");

    // 尾页已结算但名册仍 running 时仍会活读；名册刷新为 success 后停止轮询。
    rosterStatus = "success";
    rerender(harness({ agent, target: targetFor("s1"), parentUpdates: 1 }));
    await flush();
    // 名册状态变化允许额外一次尾读，此后计数冻结即证明轮询已停。
    const settledCalls = rowsCalls.length;
    expect(settledCalls).toBeGreaterThanOrEqual(4);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(rowsCalls).toHaveLength(settledCalls);
    expect(at(container, "[data-rows]")).toBe("v1|v2-final");
    vi.useRealTimers();
  });
});
