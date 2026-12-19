// @vitest-environment jsdom
import { act } from "react";
import { describe, expect, it, vi } from "vitest";
import { ZCodeIntlProvider } from "../../../packages/ui/src/i18n/IntlProvider.js";
import { useConversationAgentView } from "../../../packages/ui/src/v4/useConversationAgentView.js";
import { render } from "../support/render.js";
import { installDomStubs, textRow, userRow } from "./fakeTransport.js";
import { flushAsync } from "./harness.js";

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
  rows?: (params: Record<string, unknown>) => Promise<RowsResult>;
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
      return impl.rows ? impl.rows(params) : null;
    }),
  };
  return { agent: agent as never, listCalls, rowsCalls };
}

const targetFor = (sessionId: string) => ({ sessionId, workspacePath: "/ws" }) as never;

function summary(id: string, over: Partial<AgentSummary> = {}): AgentSummary {
  return { id, name: `Agent-${id}`, status: "success", canSend: true, ...over };
}

function rowsResult(rows: unknown[], over: Partial<NonNullable<RowsResult>> = {}): RowsResult {
  return { status: "success", rows, hasMore: false, atLogEpoch: "epoch-1", ...over };
}

interface ProbeProps {
  agent: never;
  target: never;
  parentUpdates?: unknown;
  paneActive?: boolean;
  beforeRead?: (agent: never) => Promise<unknown>;
}

function Probe({ agent, target, parentUpdates = 0, paneActive = true, beforeRead }: ProbeProps) {
  const view = useConversationAgentView(
    agent,
    target,
    parentUpdates as never,
    paneActive,
    beforeRead as never,
  );
  return (
    <div>
      <span data-agents>
        {view.agents.map((a) => `${a.id}:${a.displayLabel}:${a.status}`).join(",")}
      </span>
      <span data-running={view.runningSubagentCount ?? "undef"}>
        {view.runningSubagentCount ?? "undef"}
      </span>
      <span data-selected={view.selectedAgentId ?? "none"}>{view.selectedAgentId ?? "none"}</span>
      <span data-rows>
        {view.rows.map((r) => ("text" in r ? String(r.text) : r.kind)).join("|")}
      </span>
      <span data-loading={String(view.loading)}>{String(view.loading)}</span>
      <span data-unavailable={String(view.unavailable)}>{String(view.unavailable)}</span>
      <span data-error={view.error?.message ?? ""}>{view.error?.message ?? ""}</span>
      <span data-hasolder={String(view.hasOlder)}>{String(view.hasOlder)}</span>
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
      <button type="button" data-refresh-a2 onClick={() => view.refresh("a2")}>
        刷新 a2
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

const at = (c: HTMLElement, sel: string) => c.querySelector(sel)?.textContent;
async function click(c: HTMLElement, sel: string) {
  await act(async () => {
    c.querySelector<HTMLButtonElement>(sel)?.click();
  });
  await flushAsync(3);
}

describe("useConversationAgentView", () => {
  it("target 为 null 时禁用：不读名册也不读行，loading 为假", async () => {
    const { agent, listCalls, rowsCalls } = makeReader({});
    const { container } = render(harness({ agent, target: null as never }));
    await flushAsync(3);
    expect(listCalls).toEqual([]);
    expect(rowsCalls).toEqual([]);
    expect(at(container, "[data-loading]")).toBe("false");
    expect(at(container, "[data-agents]")).toBe("");
    expect(at(container, "[data-running]")).toBe("undef");
  });

  it("名册加载映射标签与运行数；同名代理按分配顺序编号", async () => {
    const { agent, listCalls } = makeReader({
      list: async () => [
        summary("a1", { name: "Worker", status: "running" }),
        summary("a2", { name: "Worker", status: "success" }),
        summary("a3", { name: "Solo", status: "running" }),
      ],
    });
    const { container } = render(harness({ agent, target: targetFor("s1") }));
    await flushAsync(4);
    expect(listCalls).toHaveLength(1);
    expect(listCalls[0]).toMatchObject({ sessionId: "s1", workspacePath: "/ws" });
    expect(at(container, "[data-agents]")).toBe(
      "a1:Worker 1:running,a2:Worker 2:success,a3:Solo:running",
    );
    expect(at(container, "[data-running]")).toBe("2");
  });

  it("选择代理后读取子行窗：先 loading，完成后展示行文本", async () => {
    const gate = Promise.withResolvers<RowsResult>();
    const { agent, rowsCalls } = makeReader({
      list: async () => [summary("a1")],
      rows: () => gate.promise,
    });
    const { container } = render(harness({ agent, target: targetFor("s1") }));
    await flushAsync(3);
    await click(container, "[data-select-a1]");
    expect(at(container, "[data-selected]")).toBe("a1");
    expect(at(container, "[data-loading]")).toBe("true");
    expect(rowsCalls).toHaveLength(1);
    expect(rowsCalls[0]).toMatchObject({ sessionId: "s1", agentId: "a1" });
    expect(rowsCalls[0]?.beforeRowId).toBeUndefined();

    await act(async () => {
      gate.resolve(
        rowsResult([userRow({ rowId: 1, text: "子问题" }), textRow({ rowId: 2, text: "子回答" })]),
      );
    });
    await flushAsync(3);
    expect(at(container, "[data-rows]")).toContain("子问题");
    expect(at(container, "[data-rows]")).toContain("子回答");
    expect(at(container, "[data-loading]")).toBe("false");
    expect(at(container, "[data-unavailable]")).toBe("false");
    expect(at(container, "[data-error]")).toBe("");
  });

  it("行窗返回 null（成功但不可用）时 unavailable 为真且无错误", async () => {
    const { agent } = makeReader({
      list: async () => [summary("a1")],
      rows: async () => null,
    });
    const { container } = render(harness({ agent, target: targetFor("s1") }));
    await flushAsync(3);
    await click(container, "[data-select-a1]");
    expect(at(container, "[data-unavailable]")).toBe("true");
    expect(at(container, "[data-error]")).toBe("");
    expect(at(container, "[data-rows]")).toBe("");
    expect(at(container, "[data-loading]")).toBe("false");
  });

  it("行读取失败暴露 Error，点击重试后恢复并展示行", async () => {
    let attempt = 0;
    const { agent } = makeReader({
      list: async () => [summary("a1")],
      rows: async () => {
        attempt += 1;
        if (attempt === 1) throw new Error("rows boom");
        return rowsResult([textRow({ rowId: 1, text: "恢复后的行" })]);
      },
    });
    const { container } = render(harness({ agent, target: targetFor("s1") }));
    await flushAsync(3);
    await click(container, "[data-select-a1]");
    expect(at(container, "[data-error]")).toBe("rows boom");
    expect(at(container, "[data-loading]")).toBe("false");

    await click(container, "[data-retry]");
    expect(at(container, "[data-error]")).toBe("");
    expect(at(container, "[data-rows]")).toBe("恢复后的行");
  });

  it("非 Error 拒绝被包装为 Error 暴露给 UI", async () => {
    const { agent } = makeReader({
      list: async () => [summary("a1")],
      rows: async () => {
        throw "plain-string-failure";
      },
    });
    const { container } = render(harness({ agent, target: targetFor("s1") }));
    await flushAsync(3);
    await click(container, "[data-select-a1]");
    expect(at(container, "[data-error]")).toBe("plain-string-failure");
  });

  it("名册刷新失败时保留已加载名册并暴露错误，运行数变为未知", async () => {
    let listAttempt = 0;
    const { agent } = makeReader({
      list: async () => {
        listAttempt += 1;
        if (listAttempt === 1) return [summary("a1", { status: "running" })];
        throw new Error("roster down");
      },
    });
    const { container, rerender } = render(
      harness({ agent, target: targetFor("s1"), parentUpdates: 0 }),
    );
    await flushAsync(3);
    expect(at(container, "[data-agents]")).toContain("a1");
    expect(at(container, "[data-running]")).toBe("1");

    rerender(harness({ agent, target: targetFor("s1"), parentUpdates: 1 }));
    await flushAsync(4);
    expect(at(container, "[data-error]")).toBe("roster down");
    expect(at(container, "[data-agents]")).toContain("a1");
    expect(at(container, "[data-running]")).toBe("undef");
  });

  it("loadOlder 以首行游标向前合并一窗，到底后不再发请求", async () => {
    const pages = {
      tail: rowsResult(
        [3, 4, 5].map((rowId) => textRow({ rowId, text: `行${rowId}` })),
        { hasMore: true },
      ),
      older: rowsResult(
        [1, 2].map((rowId) => textRow({ rowId, text: `行${rowId}` })),
        { hasMore: false },
      ),
    };
    const { agent, rowsCalls } = makeReader({
      list: async () => [summary("a1")],
      rows: async (params) => (params.beforeRowId === undefined ? pages.tail : pages.older),
    });
    const { container } = render(harness({ agent, target: targetFor("s1") }));
    await flushAsync(3);
    await click(container, "[data-select-a1]");
    expect(at(container, "[data-rows]")).toBe("行3|行4|行5");
    expect(at(container, "[data-hasolder]")).toBe("true");

    await click(container, "[data-older]");
    expect(rowsCalls.at(-1)).toMatchObject({ agentId: "a1", beforeRowId: 3 });
    expect(at(container, "[data-rows]")).toBe("行1|行2|行3|行4|行5");
    expect(at(container, "[data-hasolder]")).toBe("false");

    const callsBefore = rowsCalls.length;
    await click(container, "[data-older]");
    expect(rowsCalls).toHaveLength(callsBefore);
  });

  it("选中失败代理时给出本地化失败原因（modelUnavailable 与未知原因）", async () => {
    const { agent } = makeReader({
      list: async () => [
        summary("a1", { status: "failed", failureReason: "modelUnavailable" }),
        summary("a2", { status: "failed" }),
      ],
      rows: async () => rowsResult([]),
    });
    const { container } = render(harness({ agent, target: targetFor("s1") }));
    await flushAsync(3);
    await click(container, "[data-select-a1]");
    expect(at(container, "[data-failure]")).toBe("子代理模型不可用。请检查模型配置后重新分配。");
    await click(container, "[data-select-a2]");
    expect(at(container, "[data-failure]")).toBe("子代理执行失败，未记录可确认的具体原因。");
  });

  it("paneActive 为假时选择不发读取；激活后才读取", async () => {
    const { agent, rowsCalls } = makeReader({
      list: async () => [summary("a1")],
      rows: async () => rowsResult([textRow({ rowId: 1, text: "激活后可见" })]),
    });
    const { container, rerender } = render(
      harness({ agent, target: targetFor("s1"), paneActive: false }),
    );
    await flushAsync(3);
    await click(container, "[data-select-a1]");
    expect(rowsCalls).toEqual([]);
    expect(at(container, "[data-loading]")).toBe("true");

    rerender(harness({ agent, target: targetFor("s1"), paneActive: true }));
    await flushAsync(4);
    expect(rowsCalls).toHaveLength(1);
    expect(at(container, "[data-rows]")).toBe("激活后可见");
  });

  it("代理从名册消失后选择自动清空，不再展示其旧行", async () => {
    let roster = [summary("a1")];
    const { agent } = makeReader({
      list: async () => roster,
      rows: async () => rowsResult([textRow({ rowId: 1, text: "旧行" })]),
    });
    const { container, rerender } = render(
      harness({ agent, target: targetFor("s1"), parentUpdates: 0 }),
    );
    await flushAsync(3);
    await click(container, "[data-select-a1]");
    expect(at(container, "[data-rows]")).toBe("旧行");

    roster = [];
    rerender(harness({ agent, target: targetFor("s1"), parentUpdates: 1 }));
    await flushAsync(4);
    expect(at(container, "[data-selected]")).toBe("none");
    expect(at(container, "[data-rows]")).toBe("");
  });

  it("refresh 只重读指定代理的行窗，不刷新名册；refresh 其他 id 为空操作", async () => {
    let version = 0;
    const { agent, listCalls, rowsCalls } = makeReader({
      list: async () => [summary("a1"), summary("a2")],
      rows: async () => {
        version += 1;
        return rowsResult([textRow({ rowId: 1, text: `版本${version}` })]);
      },
    });
    const { container } = render(harness({ agent, target: targetFor("s1") }));
    await flushAsync(3);
    await click(container, "[data-select-a1]");
    expect(at(container, "[data-rows]")).toBe("版本1");
    const listCount = listCalls.length;
    const rowsCount = rowsCalls.length;

    await click(container, "[data-refresh-a2]");
    expect(rowsCalls).toHaveLength(rowsCount);

    await click(container, "[data-refresh-a1]");
    expect(rowsCalls).toHaveLength(rowsCount + 1);
    expect(listCalls).toHaveLength(listCount);
    expect(at(container, "[data-rows]")).toBe("版本2");
  });

  it("切换 target 到另一父会话：名册按新作用域重读，旧选择与旧行清空", async () => {
    const { agent, listCalls } = makeReader({
      list: async (target) => {
        const sessionId =
          typeof target === "object" && target !== null && "sessionId" in target
            ? String(target.sessionId)
            : "";
        return sessionId === "s1" ? [summary("a1")] : [summary("b1", { name: "别的父会话代理" })];
      },
      rows: async () => rowsResult([textRow({ rowId: 1, text: "s1-子行" })]),
    });
    const { container, rerender } = render(harness({ agent, target: targetFor("s1") }));
    await flushAsync(3);
    await click(container, "[data-select-a1]");
    expect(at(container, "[data-rows]")).toBe("s1-子行");

    rerender(harness({ agent, target: targetFor("s2") }));
    await flushAsync(4);
    expect(listCalls.at(-1)).toMatchObject({ sessionId: "s2" });
    expect(at(container, "[data-agents]")).toContain("b1");
    expect(at(container, "[data-selected]")).toBe("none");
    expect(at(container, "[data-rows]")).toBe("");
  });

  it("父行信号变化时重读名册（无数值 revision 的宿主）", async () => {
    const { agent, listCalls } = makeReader({ list: async () => [summary("a1")] });
    const subagentRow = {
      kind: "subagent",
      rowId: 7,
      turnId: "t1",
      childSessionId: "child-1",
      status: "running",
    };
    const { container, rerender } = render(
      harness({ agent, target: targetFor("s1"), parentUpdates: [] }),
    );
    await flushAsync(3);
    expect(listCalls).toHaveLength(1);

    rerender(harness({ agent, target: targetFor("s1"), parentUpdates: [subagentRow] }));
    await flushAsync(3);
    expect(listCalls).toHaveLength(2);
    expect(at(container, "[data-agents]")).toContain("a1");
  });

  it("beforeRead 拒绝时名册读取在调用 agent 前中止并暴露错误", async () => {
    const { agent, listCalls } = makeReader({ list: async () => [summary("a1")] });
    const beforeRead = vi.fn(async () => {
      throw new Error("handshake failed");
    });
    const { container } = render(
      harness({ agent, target: targetFor("s1"), beforeRead: beforeRead as never }),
    );
    await flushAsync(3);
    expect(listCalls).toEqual([]);
    expect(at(container, "[data-error]")).toBe("handshake failed");
  });

  it("选择回父会话（null）后不再展示子行且不发新读取", async () => {
    const { agent, rowsCalls } = makeReader({
      list: async () => [summary("a1")],
      rows: async () => rowsResult([textRow({ rowId: 1, text: "子行" })]),
    });
    const { container } = render(harness({ agent, target: targetFor("s1") }));
    await flushAsync(3);
    await click(container, "[data-select-a1]");
    expect(at(container, "[data-rows]")).toBe("子行");

    await click(container, "[data-select-none]");
    expect(at(container, "[data-selected]")).toBe("none");
    expect(at(container, "[data-rows]")).toBe("");
    expect(rowsCalls).toHaveLength(1);
  });
});
