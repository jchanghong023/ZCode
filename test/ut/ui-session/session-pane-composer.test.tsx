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
  it.each(["button", "Escape"])("只读主讨论可用 %s 停止当前执行，不能发送", async (source) => {
    const transport = new FakeTransport();
    transport.setSnapshot("s1", runningSnapshot());
    const { container } = render(
      <SessionHarness transport={transport}>
        <SessionPane
          paneId="p1"
          sessionId="s1"
          workspacePath="/readonly"
          focused
          readOnly
          retainReadOnlyComposer
          loadConversationCommands={() => undefined}
        />
      </SessionHarness>,
    );
    const stop = () => container.querySelector<HTMLButtonElement>('[data-testid="v4-stop"]');
    await until(() => Boolean(stop()), "只读停止按钮");
    expect(container.querySelector('[contenteditable="true"]')).toBeNull();
    expect(container.querySelector('[data-testid="v4-composer-send"]')).toBeNull();
    await act(async () => {
      if (source === "button") stop()!.click();
      else stop()!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    await until(() => transport.sentCommands.some((cmd) => cmd.type === "stop"), "停止已分发");
    expect(transport.sentCommands).toMatchObject([
      { type: "stop", sessionId: "s1", payload: { expectedForegroundExecutionId: "exec-1" } },
    ]);
  });

  it("排空时明确未接纳，保留原稿并允许手动重新发送", async () => {
    const transport = new FakeTransport();
    const initial = makeSnapshot("s1", []);
    initial.config.modelSelection = { providerId: "provider-1", modelId: "model-1" };
    transport.setSnapshot("s1", initial);
    transport.sendCommandImpl = async () => {
      throw Object.assign(new Error("暂不接受新操作"), { code: "INSTANCE_DRAINING" });
    };
    const { container } = render(
      <SessionHarness transport={transport}>
        <SessionPane
          paneId="p1"
          sessionId="s1"
          workspacePath="/draining"
          pageOnlyInput
          loadConversationCommands={() => undefined}
          composerTools={(port) => (
            <button data-insert disabled={port.disabled} onClick={() => port.appendText("手动重试")}>
              插入
            </button>
          )}
        />
      </SessionHarness>,
    );
    const insert = () => container.querySelector<HTMLButtonElement>("[data-insert]");
    const send = () => container.querySelector<HTMLButtonElement>('[data-testid="v4-composer-send"]');
    await until(() => insert()?.disabled === false, "输入就绪");
    await act(async () => insert()!.click());
    await until(() => send()?.disabled === false, "可发送");
    await act(async () => send()!.click());
    await until(() => transport.sentCommands.length === 1 && send()?.disabled === false, "可重试");
    expect(container.textContent).not.toContain("核对发送结果");
    expect(container.querySelector('[contenteditable="true"]')?.textContent).toBe("手动重试");
    transport.sendCommandImpl = null;
    await act(async () => send()!.click());
    await until(() => transport.sentCommands.length === 2, "再次发送");
    expect(transport.sentCommands.map((cmd) => cmd.payload)).toMatchObject([
      { text: "手动重试" },
      { text: "手动重试" },
    ]);
    expect(transport.sentCommands[0]!.commandId).not.toBe(transport.sentCommands[1]!.commandId);
  });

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
