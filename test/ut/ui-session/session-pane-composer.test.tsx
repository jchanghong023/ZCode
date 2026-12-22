// @vitest-environment jsdom
import { act } from "react";
import { beforeAll, describe, expect, it } from "bun:test";
import { SessionPane } from "../../../packages/ui/src/v4/SessionPane.js";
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

beforeAll(async () => {
  // Timeline 行组懒加载预热（见 session-pane.test.tsx）。
  await import("../../../packages/ui/src/v4/ConversationTurnGroup.js");
});

async function settleMicrotasks(rounds = 3) {
  await flushAsync(rounds);
}

const runningSnapshot = () =>
  makeSnapshot(
    "s1",
    [
      headerRow({ rowId: 1, state: "running" }),
      userRow({ rowId: 2, text: "执行中的问题" }),
      textRow({ rowId: 3, text: "执行中", state: "streaming" }),
    ],
    {
      control: {
        phase: "running",
        sessionEnded: false,
        canStop: true,
        stopState: "stoppable",
        stopTargetKind: "assistant",
        activeWorks: [{ kind: "primaryTurn", foregroundExecutionId: "exec-1", startedAt: 1000 }],
        lastError: null,
        apiRetry: null,
      },
    },
  );

function renderBound(transport: FakeTransport) {
  return render(
    <SessionHarness transport={transport}>
      <SessionPane paneId="p1" sessionId="s1" workspacePath="/ws" composerPlaceholder="问点什么" />
    </SessionHarness>,
  );
}

describe("SessionPane 运行态停止分发", () => {
  it("首帧到达前无停止入口；运行中快照到达后停止按钮可达且点击分发 stop 信封", async () => {
    const transport = new FakeTransport();
    const { container } = renderBound(transport);
    await until(() => transport.subscribeCalls.length === 1, "订阅发起");
    await settleMicrotasks();
    expect(container.querySelector('[data-testid="v4-stop"]')).toBeNull();

    transport.setSnapshot("s1", runningSnapshot());
    transport.emitSnapshot("s1", runningSnapshot(), "initial");
    await until(() => container.querySelector('[data-testid="v4-stop"]') !== null, "停止按钮出现");

    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="v4-stop"]')?.click();
    });
    await until(() => transport.sentCommands.some((c) => c.type === "stop"), "stop 信封发出");

    const stop = transport.sentCommands.find((c) => c.type === "stop");
    expect(stop?.sessionId).toBe("s1");
    expect(stop?.payload).toEqual({ expectedForegroundExecutionId: "exec-1" });
  });

  it("已完成会话不展示停止入口，发送按钮存在但无草稿时禁用", async () => {
    const transport = new FakeTransport();
    transport.setSnapshot(
      "s1",
      makeSnapshot("s1", [
        headerRow({ rowId: 1 }),
        userRow({ rowId: 2, text: "已有问题" }),
        textRow({ rowId: 3, text: "已有回答" }),
      ]),
    );
    const { container } = renderBound(transport);
    await until(() => container.textContent.includes("已有回答"), "行渲染完成");
    await settleMicrotasks();

    expect(container.querySelector('[data-testid="v4-stop"]')).toBeNull();
    const send = container.querySelector<HTMLButtonElement>('[data-testid="v4-composer-send"]');
    expect(send).not.toBeNull();
    expect(send?.disabled).toBe(true);
    expect(transport.sentCommands).toEqual([]);
  });
});
