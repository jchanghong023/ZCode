// @vitest-environment jsdom
import { act } from "react";
import { beforeAll, describe, expect, it, vi } from "bun:test";
import { SessionPane, type SessionPaneProps } from "../../../packages/ui/src/v4/SessionPane.js";
import { render } from "../support/render.js";
import {
  FakeTransport,
  headerRow,
  installDomStubs,
  makeSnapshot,
  textRow,
  userRow,
} from "./fakeTransport.js";
import { SessionHarness, flushAsync, until } from "./harness.js";

installDomStubs();

// Timeline 的行组经 React.lazy 加载；预热模块缓存让懒边界在用例内确定性解析。
beforeAll(async () => {
  await import("../../../packages/ui/src/v4/ConversationTurnGroup.js");
});

function seed(
  transport: FakeTransport,
  sessionId: string,
  text: string,
  over: Record<string, unknown> = {},
) {
  transport.setSnapshot(
    sessionId,
    makeSnapshot(
      sessionId,
      [
        headerRow({ rowId: 1 }),
        userRow({ rowId: 2, text: `${text}-question` }),
        textRow({ rowId: 3, text: `${text}-answer` }),
      ],
      over,
    ),
  );
}

const hasText = (container: HTMLElement, text: string) =>
  container.textContent?.includes(text) ?? false;

function paneEl(container: HTMLElement, paneId = "p1") {
  return container.querySelector(`[data-testid="v4-session-pane-${paneId}"]`);
}

function renderPane(
  transport: FakeTransport,
  props: Partial<SessionPaneProps> & { sessionId: string | null },
  harnessProps: { keepWarmMs?: number } = {},
) {
  const node = (p: Partial<SessionPaneProps> & { sessionId: string | null }) => (
    <SessionHarness transport={transport} keepWarmMs={harnessProps.keepWarmMs}>
      <SessionPane paneId="p1" workspacePath="/ws" readOnly {...p} />
    </SessionHarness>
  );
  const rendered = render(node(props));
  return { ...rendered, node };
}

describe("SessionPane 会话切换与加载", () => {
  it("绑定会话渲染问题与回答，pane 标识投影水位", async () => {
    const transport = new FakeTransport();
    seed(transport, "s1", "alpha");
    const { container } = renderPane(transport, { sessionId: "s1" });
    await until(() => hasText(container, "alpha-answer"), "首帧行渲染");

    const pane = paneEl(container);
    expect(pane).not.toBeNull();
    expect(pane?.getAttribute("data-session-id")).toBe("s1");
    expect(pane?.getAttribute("data-projection-seq")).toBe("100");
    expect(container.textContent).toContain("alpha-question");
    expect(
      container.querySelector('[data-testid="v4-timeline"]')?.getAttribute("data-row-count"),
    ).toBe("3");
  });

  it("切换 sessionId 后只显示新会话内容，并为新会话单独订阅", async () => {
    const transport = new FakeTransport();
    seed(transport, "s1", "first");
    seed(transport, "s2", "second");
    const { container, rerender, node } = renderPane(transport, { sessionId: "s1" });
    await until(() => hasText(container, "first-question"), "首会话行渲染");

    rerender(node({ sessionId: "s2" }));
    expect(paneEl(container)?.getAttribute("data-session-id")).toBe("s2");
    await until(() => hasText(container, "second-question"), "新会话行渲染");

    expect(container.textContent).toContain("second-answer");
    expect(container.textContent).not.toContain("first-question");
    expect(container.textContent).not.toContain("first-answer");
    expect(transport.subscribeCalls.map((c) => c.topic)).toEqual([
      "conversation/s1",
      "conversation/s2",
    ]);
  });

  it("在途会话尚未到快照时切换，新会话行不受旧订阅迟到帧污染", async () => {
    const transport = new FakeTransport();
    // s1 不预置快照：其订阅 ACK 后无初始帧，pane 停在加载态。
    seed(transport, "s2", "second");
    const { container, rerender, node } = renderPane(transport, { sessionId: "s1" });
    await until(() => transport.subscribeCalls.length === 1, "s1 订阅发起");
    await flushAsync(3);
    expect(container.textContent).not.toContain("question");
    expect(paneEl(container)?.getAttribute("data-projection-seq")).toBe("");

    rerender(node({ sessionId: "s2" }));
    await until(() => hasText(container, "second-question"), "新会话行渲染");

    // 旧会话的迟到初始帧到达：不得覆盖当前 pane。
    transport.emitSnapshot(
      "s1",
      makeSnapshot("s1", [userRow({ rowId: 2, text: "stale-s1-question" })]),
      "initial",
    );
    await flushAsync(4);
    expect(container.textContent).not.toContain("stale-s1-question");
    expect(container.textContent).toContain("second-question");
    expect(paneEl(container)?.getAttribute("data-session-id")).toBe("s2");
  });

  it("加载中无快照时不渲染行、不报错；初始帧到达后行出现", async () => {
    const transport = new FakeTransport();
    const { container } = renderPane(transport, { sessionId: "s1" });
    await until(() => transport.subscribeCalls.length === 1, "订阅发起");
    await flushAsync(3);
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(
      container.querySelector('[data-testid="v4-timeline"]')?.getAttribute("data-row-count"),
    ).toBe("0");

    transport.emitSnapshot(
      "s1",
      makeSnapshot("s1", [
        headerRow({ rowId: 1 }),
        userRow({ rowId: 2, text: "late-question" }),
        textRow({ rowId: 3, text: "late-answer" }),
      ]),
      "initial",
    );
    await until(() => hasText(container, "late-answer"), "迟到初始帧渲染");
    expect(container.textContent).toContain("late-question");
    expect(paneEl(container)?.getAttribute("data-projection-seq")).toBe("100");
  });

  it("live 后续快照帧整体替换行内容", async () => {
    const transport = new FakeTransport();
    seed(transport, "s1", "before");
    const { container } = renderPane(transport, { sessionId: "s1" });
    await until(() => hasText(container, "before-question"), "首帧行渲染");

    transport.emitSnapshot(
      "s1",
      makeSnapshot(
        "s1",
        [
          userRow({ rowId: 4, text: "after-question" }),
          textRow({ rowId: 5, text: "after-answer" }),
        ],
        { seq: 101 },
      ),
    );
    await until(() => hasText(container, "after-question"), "后续快照渲染");
    expect(container.textContent).toContain("after-answer");
    expect(container.textContent).not.toContain("before-question");
    expect(paneEl(container)?.getAttribute("data-projection-seq")).toBe("101");
  });

  it("草稿态（sessionId=null）不订阅且展示草稿空态", async () => {
    const transport = new FakeTransport();
    const { container } = renderPane(transport, { sessionId: null });
    await until(
      () => container.querySelector('[data-testid="chat-empty"]') !== null,
      "草稿空态出现",
    );
    expect(paneEl(container)?.getAttribute("data-session-id")).toBe("draft");
    expect(transport.subscribeCalls).toEqual([]);
  });

  it("只读原因在底部 dock 展示；无原因时不展示该提示", async () => {
    const transport = new FakeTransport();
    seed(transport, "s1", "alpha");
    const withReason = renderPane(transport, {
      sessionId: "s1",
      readOnlyReason: "工作区目录已失效，无法写入",
    });
    await until(
      () =>
        withReason.container.querySelector('[data-testid="v4-workspace-readonly-notice"]') !== null,
      "只读原因出现",
    );
    expect(
      withReason.container.querySelector('[data-testid="v4-workspace-readonly-notice"]')
        ?.textContent,
    ).toContain("工作区目录已失效，无法写入");
    withReason.unmount();

    const transport2 = new FakeTransport();
    seed(transport2, "s1", "alpha");
    const withoutReason = renderPane(transport2, { sessionId: "s1" });
    await until(() => hasText(withoutReason.container, "alpha-question"), "行渲染完成");
    await flushAsync(2);
    expect(
      withoutReason.container.querySelector('[data-testid="v4-workspace-readonly-notice"]'),
    ).toBeNull();
  });

  it("只读快照携带 control.lastError 时以 alert 展示错误信息", async () => {
    const transport = new FakeTransport();
    seed(transport, "s1", "alpha", {
      control: {
        phase: "error",
        sessionEnded: false,
        canStop: false,
        stopState: "idle",
        stopTargetKind: "unknown",
        activeWorks: [],
        lastError: {
          code: "fault.provider",
          message: "模型服务暂时不可用",
          recoverable: true,
          at: 1000,
          source: "provider",
        },
        apiRetry: null,
      },
    });
    const { container } = renderPane(transport, { sessionId: "s1" });
    await until(
      () => container.querySelector('[data-testid="v4-subagent-readonly-error"]') !== null,
      "错误 alert 出现",
    );
    const alert = container.querySelector('[data-testid="v4-subagent-readonly-error"]');
    // 原始 provider 信息不直接透出，展示安全归一化文案。
    expect(alert?.textContent).toContain("操作未完成，请稍后重试。");
    expect(alert?.textContent).not.toContain("fault.provider");
  });

  it("卸载后 lease 释放并在保活窗过期时退订", async () => {
    const transport = new FakeTransport();
    seed(transport, "s1", "alpha");
    const { container, unmount } = renderPane(transport, { sessionId: "s1" }, { keepWarmMs: 20 });
    await until(() => hasText(container, "alpha-question"), "行渲染完成");
    const subId = transport.subscriptionIdFor("s1");
    expect(subId).not.toBeNull();

    unmount();
    await until(() => transport.unsubscribeCalls.includes(subId ?? ""), "保活窗过期退订");
  });
});

describe("SessionPane 订阅异常与重连", () => {
  it("初次订阅明确缺少默认模型时给出配置提示，不展示夹带诊断的相似消息", async () => {
    const transport = new FakeTransport();
    const message = "OMP 默认模型不可用，请检查服务端 OMP 配置后重试。";
    transport.subscribeError = Object.assign(new Error(message), { code: "BUSINESS_RULE_VIOLATION" });
    const { container } = renderPane(transport, { sessionId: "s1" });
    await until(() => hasText(container, message), "订阅错误说明如何恢复模型");
    transport.subscribeError = new Error(`${message} internal detail`);
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="v4-retry-subscribe"]')?.click();
    });
    await until(() => hasText(container, "会话暂不可用，请重新连接。"), "未知错误仍用通用提示");
    expect(container.textContent).not.toContain(message);
    expect(container.textContent).not.toContain("internal detail");
  });

  it("订阅失败展示错误面板；点击重连在故障清除后恢复行", async () => {
    const transport = new FakeTransport();
    seed(transport, "s1", "recover");
    transport.subscribeError = new Error("fault.subscription.boom (fault.subscription.boom)");
    const { container } = renderPane(transport, { sessionId: "s1" });
    await until(
      () => container.querySelector('[data-testid="v4-retry-subscribe"]') !== null,
      "错误面板出现",
    );
    const retryButton = container.querySelector<HTMLButtonElement>(
      '[data-testid="v4-retry-subscribe"]',
    );
    // 面板只展示用户文案，不透出原始 fault 码。
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      "会话暂不可用，请重新连接。",
    );
    expect(container.querySelector('[role="alert"]')?.textContent).not.toContain(
      "fault.subscription.boom",
    );
    expect(container.textContent).not.toContain("recover-question");

    transport.subscribeError = null;
    await act(async () => {
      retryButton?.click();
    });
    await until(() => hasText(container, "recover-question"), "重连后行恢复");

    expect(container.querySelector('[data-testid="v4-retry-subscribe"]')).toBeNull();
    expect(container.textContent).toContain("recover-answer");
    expect(transport.subscribeCalls.length).toBeGreaterThanOrEqual(2);
  });

  it("重连前宿主准备失败时不重试订阅（保持错误态）", async () => {
    const transport = new FakeTransport();
    seed(transport, "s1", "recover");
    transport.subscribeError = new Error("fault.subscription.boom");
    const onBeforeReconnect = vi.fn(async () => {
      throw new Error("宿主恢复失败");
    });
    const { container } = renderPane(transport, { sessionId: "s1", onBeforeReconnect });
    await until(
      () => container.querySelector('[data-testid="v4-retry-subscribe"]') !== null,
      "错误面板出现",
    );
    const callsBefore = transport.subscribeCalls.length;

    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="v4-retry-subscribe"]')?.click();
    });
    await until(() => onBeforeReconnect.mock.calls.length === 1, "宿主准备被调用");
    await flushAsync(4);

    // 宿主准备抛错后原生重试被中止：没有新增订阅，错误面板仍在。
    expect(transport.subscribeCalls).toHaveLength(callsBefore);
    expect(container.querySelector('[data-testid="v4-retry-subscribe"]')).not.toBeNull();
  });
});
