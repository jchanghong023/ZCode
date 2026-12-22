// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "bun:test";
import { useConversationProjection } from "../../../packages/ui/src/v4/useConversationProjection.js";
import {
  fitAgentPrefix,
  orderAgents,
  visibleAgentCount,
} from "../../../packages/ui/src/v4/agentStripLayout.js";
import { isConversationReasoningRowVisible } from "../../../packages/ui/src/v4/conversationRowContext.js";

vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);

function StatusView({ lease }: { lease: never }) {
  const state = useConversationProjection(lease);
  return createElement("span", { "data-status": state.status }, state.status);
}

const containers: HTMLElement[] = [];
const roots: Array<ReturnType<typeof createRoot>> = [];

function mount(element: ReturnType<typeof createElement>) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  containers.push(container);
  const root = createRoot(container);
  roots.push(root);
  act(() => root.render(element));
  return { container, root };
}

afterEach(async () => {
  while (roots.length) await act(async () => roots.pop()!.unmount());
  while (containers.length) containers.pop()!.remove();
});

function fakeLease(status: string) {
  const listeners = new Set<() => void>();
  const store = {
    state: { status },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getState() {
      return this.state;
    },
  };
  return {
    store,
    lease: { store } as never,
    setStatus(next: string) {
      store.state = { status: next };
      for (const l of listeners) l();
    },
    listenerCount: () => listeners.size,
  };
}

describe("useConversationProjection", () => {
  it("null lease 恒为 closed 引用稳定状态", () => {
    const { container } = mount(createElement(StatusView, { lease: null as never }));
    expect(container.querySelector("[data-status]")?.getAttribute("data-status")).toBe("closed");
    expect(container.textContent).toBe("closed");
  });

  it("有 lease 时透出 store 状态、订阅通知触发重渲染、卸载退订", async () => {
    const fake = fakeLease("connecting");
    const { container, root } = mount(createElement(StatusView, { lease: fake.lease }));
    expect(container.textContent).toBe("connecting");
    expect(fake.listenerCount()).toBe(1);
    act(() => fake.setStatus("live"));
    expect(container.textContent).toBe("live");
    await act(async () => root.unmount());
    roots.splice(roots.indexOf(root), 1);
    expect(fake.listenerCount()).toBe(0);
  });

  it("lease 从 null 切到真实 store 时重新订阅并展示其状态", () => {
    const fake = fakeLease("live");
    const { container, root } = mount(createElement(StatusView, { lease: null as never }));
    expect(container.textContent).toBe("closed");
    act(() => root.render(createElement(StatusView, { lease: fake.lease })));
    expect(container.textContent).toBe("live");
    act(() => root.render(createElement(StatusView, { lease: null as never })));
    expect(container.textContent).toBe("closed");
  });
});

describe("agentStripLayout", () => {
  const agent = (id: string, status: string) => ({ id, status });

  it("orderAgents：选中优先、其次 running、其余保持原序（不修改入参）", () => {
    const agents = [
      agent("a", "done"),
      agent("b", "running"),
      agent("c", "done"),
      agent("d", "running"),
    ];
    expect(orderAgents(agents, "c").map((x) => x.id)).toEqual(["c", "b", "d", "a"]);
    expect(orderAgents(agents, null).map((x) => x.id)).toEqual(["b", "d", "a", "c"]);
    expect(agents.map((x) => x.id)).toEqual(["a", "b", "c", "d"]);
    expect(orderAgents([], "x")).toEqual([]);
  });

  it("visibleAgentCount：须连同剩余的「+N」按钮一起放得下才计数", () => {
    const widths = [50, 50, 50];
    const more = [30, 40];
    // 160: 三个全放得下（最后一个无需 more 储备）。
    expect(visibleAgentCount(160, widths, more)).toBe(3);
    // 120: 第1个放（50+40<=120），第2个 100+30>120 不放，第3个超宽停。
    expect(visibleAgentCount(120, widths, more)).toBe(1);
    // 恰好 90 = 50+40（more[1]）→ 1 个。
    expect(visibleAgentCount(90, widths, more)).toBe(1);
    expect(visibleAgentCount(49, widths, more)).toBe(0);
    expect(visibleAgentCount(1000, [], [])).toBe(0);
  });

  it("fitAgentPrefix：无可放时仅当首项最小宽+菜单按钮放得下才压缩首项", () => {
    const widths = [80, 80];
    const more = [30, 0];
    // available 70 <80 放不下整项，但 firstMinimum 40+more[0]=70 放得下 → compact 1。
    expect(fitAgentPrefix(70, widths, more, 40)).toEqual({ count: 1, compact: true });
    // firstMinimum 50 → 80>70 不压缩。
    expect(fitAgentPrefix(70, widths, more, 50)).toEqual({ count: 0, compact: false });
    // 单项时不压缩。
    expect(fitAgentPrefix(70, [80], [30], 10)).toEqual({ count: 0, compact: false });
    // 本可放下时不标 compact。
    expect(fitAgentPrefix(200, widths, more, 40)).toEqual({ count: 2, compact: false });
  });
});

describe("isConversationReasoningRowVisible", () => {
  it("全开时任意行可见；关闭时只有首行 reasoning 可见", () => {
    expect(isConversationReasoningRowVisible(5, { messageStreamShowReasoning: true })).toBe(true);
    expect(
      isConversationReasoningRowVisible(5, {
        messageStreamShowReasoning: false,
        messageStreamFirstReasoningRowId: 5,
      }),
    ).toBe(true);
    expect(
      isConversationReasoningRowVisible(6, {
        messageStreamShowReasoning: false,
        messageStreamFirstReasoningRowId: 5,
      }),
    ).toBe(false);
    expect(isConversationReasoningRowVisible(5, {})).toBe(false);
  });
});
