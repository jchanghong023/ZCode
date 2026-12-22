// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "bun:test";
import type { SessionLease } from "../../../packages/ui/src/v4/sessionDataLayer.js";
import { SessionDataLayer } from "../../../packages/ui/src/v4/sessionDataLayer.js";
import { useConversationProjection } from "../../../packages/ui/src/v4/useConversationProjection.js";
import { useSessionPaneLease } from "../../../packages/ui/src/v4/SessionPane.js";
import {
  useHasV4Conversation,
  useV4Conversation,
} from "../../../packages/ui/src/v4/V4ConversationContext.js";
import { render } from "../support/render.js";
import {
  FakeTransport,
  headerRow,
  installDomStubs,
  makeSnapshot,
  textRow,
  userRow,
} from "./fakeTransport.js";
import { flushAsync } from "./harness.js";

installDomStubs();

let layers: SessionDataLayer[] = [];
function makeLayer(transport: FakeTransport) {
  const layer = new SessionDataLayer({ transport: transport.asTransport(), keepWarmMs: 60_000 });
  layers.push(layer);
  return layer;
}
afterEach(() => {
  for (const layer of layers) layer.dispose();
  layers = [];
});

function seed(transport: FakeTransport, sessionId: string, text: string) {
  transport.setSnapshot(
    sessionId,
    makeSnapshot(sessionId, [
      headerRow({ rowId: 1 }),
      userRow({ rowId: 2, text: `${text}-question` }),
      textRow({ rowId: 3, text: `${text}-answer` }),
    ]),
  );
}

function ProjectionProbe({ lease }: { lease: SessionLease | null }) {
  const state = useConversationProjection(lease);
  const rows = state.snapshot?.rows.window ?? [];
  return (
    <div>
      <span data-status={state.status}>{state.status}</span>
      <span data-sub={state.subscriptionId ?? "none"}>{state.subscriptionId ?? "none"}</span>
      <span data-seo={state.snapshot?.seq ?? "none"}>{state.snapshot?.seq ?? "none"}</span>
      <span data-rows={rows.map((r) => ("text" in r ? String(r.text) : r.kind)).join("|")}>
        {rows.map((r) => ("text" in r ? String(r.text) : r.kind)).join("|")}
      </span>
      <span data-error={state.lastError ?? ""}>{state.lastError ?? ""}</span>
    </div>
  );
}

describe("useConversationProjection", () => {
  it("无 lease 时为 closed 空态且不订阅", async () => {
    const transport = new FakeTransport();
    const layer = makeLayer(transport);
    void layer;
    const { container } = render(<ProjectionProbe lease={null} />);
    await flushAsync(2);
    expect(container.querySelector("[data-status]")?.textContent).toBe("closed");
    expect(container.querySelector("[data-sub]")?.textContent).toBe("none");
    expect(container.querySelector("[data-rows]")?.textContent).toBe("");
    expect(transport.subscribeCalls).toEqual([]);
  });

  it("lease 到达后从 connecting/live 收到真实快照与后续帧更新", async () => {
    const transport = new FakeTransport();
    seed(transport, "s1", "alpha");
    const layer = makeLayer(transport);
    const lease = layer.acquire("s1");

    const { container } = render(<ProjectionProbe lease={lease} />);
    await flushAsync(3);
    expect(container.querySelector("[data-status]")?.textContent).toBe("live");
    expect(container.querySelector("[data-seo]")?.textContent).toBe("100");
    expect(container.textContent).toContain("alpha-question");
    expect(container.textContent).toContain("alpha-answer");

    transport.emitSnapshot(
      "s1",
      makeSnapshot("s1", [userRow({ rowId: 4, text: "alpha-next" })], { seq: 101 }),
    );
    await flushAsync(2);
    expect(container.querySelector("[data-seo]")?.textContent).toBe("101");
    expect(container.textContent).toContain("alpha-next");
    lease.release();
  });

  it("切换 lease 到另一会话只显示新会话投影，旧会话文本不残留", async () => {
    const transport = new FakeTransport();
    seed(transport, "s1", "first");
    seed(transport, "s2", "second");
    const layer = makeLayer(transport);
    const lease1 = layer.acquire("s1");
    const lease2 = layer.acquire("s2");

    const { container, rerender } = render(<ProjectionProbe lease={lease1} />);
    await flushAsync(3);
    expect(container.textContent).toContain("first-question");

    rerender(<ProjectionProbe lease={lease2} />);
    // render 阶段立即收紧到新 owner：不得再露出旧 lease 的行。
    expect(container.textContent).not.toContain("first-question");
    await flushAsync(3);
    expect(container.textContent).toContain("second-question");
    expect(container.textContent).not.toContain("first-question");
    lease1.release();
    lease2.release();
  });

  it("lease 撤为 null 时回到 closed 空态，旧快照不再可见", async () => {
    const transport = new FakeTransport();
    seed(transport, "s1", "gone");
    const layer = makeLayer(transport);
    const lease = layer.acquire("s1");

    const { container, rerender } = render(<ProjectionProbe lease={lease} />);
    await flushAsync(3);
    expect(container.textContent).toContain("gone-question");

    rerender(<ProjectionProbe lease={null} />);
    expect(container.querySelector("[data-status]")?.textContent).toBe("closed");
    expect(container.textContent).not.toContain("gone-question");
    lease.release();
  });

  it("subscribe 失败时 hook 暴露 error 与 lastError，而不是空白", async () => {
    const transport = new FakeTransport();
    seed(transport, "s1", "bad");
    transport.subscribeError = new Error("fault.subscription.down");
    const layer = makeLayer(transport);
    const lease = layer.acquire("s1");

    const { container } = render(<ProjectionProbe lease={lease} />);
    await flushAsync(3);
    expect(container.querySelector("[data-status]")?.textContent).toBe("error");
    expect(container.querySelector("[data-error]")?.textContent).toBe("fault.subscription.down");
    lease.release();
  });
});

function LeaseProbe({
  sessionId,
  layer,
  seedLease,
}: {
  sessionId: string | null;
  layer: object;
  seedLease?: (setBinding: (b: never) => void) => void;
}) {
  const [lease, setBinding] = useSessionPaneLease(sessionId, layer);
  return (
    <div>
      <span data-lease={lease?.sessionId ?? "none"}>{lease?.sessionId ?? "none"}</span>
      <button type="button" data-seed onClick={() => seedLease?.(setBinding as never)}>
        seed
      </button>
    </div>
  );
}

describe("useSessionPaneLease", () => {
  it("初始 lease 为空；同会话重渲染保持已获取的 lease", async () => {
    const transport = new FakeTransport();
    seed(transport, "s1", "x");
    const layer = makeLayer(transport);
    const real = layer.acquire("s1");

    const { container, rerender } = render(<LeaseProbe sessionId="s1" layer={layer} />);
    expect(container.querySelector("[data-lease]")?.textContent).toBe("none");

    // 模拟 SessionPane 的 acquire effect 把真实 lease 写回 binding。
    const seedIt = (setBinding: (b: never) => void) =>
      setBinding({ sessionId: "s1", layer, lease: real } as never);
    rerender(<LeaseProbe sessionId="s1" layer={layer} seedLease={seedIt} />);
    container.querySelector<HTMLButtonElement>("[data-seed]")?.click();
    await flushAsync(1);
    expect(container.querySelector("[data-lease]")?.textContent).toBe("s1");

    rerender(<LeaseProbe sessionId="s1" layer={layer} seedLease={seedIt} />);
    expect(container.querySelector("[data-lease]")?.textContent).toBe("s1");
    real.release();
  });

  it("切换到其他会话时在 render 阶段收紧 owner，旧 lease 不外露", async () => {
    const transport = new FakeTransport();
    seed(transport, "s1", "x");
    seed(transport, "s2", "y");
    const layer = makeLayer(transport);
    const real1 = layer.acquire("s1");
    const real2 = layer.acquire("s2");
    const seed1 = (setBinding: (b: never) => void) =>
      setBinding({ sessionId: "s1", layer, lease: real1 } as never);

    const { container, rerender } = render(
      <LeaseProbe sessionId="s1" layer={layer} seedLease={seed1} />,
    );
    container.querySelector<HTMLButtonElement>("[data-seed]")?.click();
    await flushAsync(1);
    expect(container.querySelector("[data-lease]")?.textContent).toBe("s1");

    rerender(<LeaseProbe sessionId="s2" layer={layer} />);
    expect(container.querySelector("[data-lease]")?.textContent).toBe("none");

    // 草稿晋升：null 会话已预热出目标 lease 时，切到该会话保留同一 lease。
    const seedDraft = (setBinding: (b: never) => void) =>
      setBinding({ sessionId: null, layer, lease: real2 } as never);
    rerender(<LeaseProbe sessionId={null} layer={layer} seedLease={seedDraft} />);
    container.querySelector<HTMLButtonElement>("[data-seed]")?.click();
    await flushAsync(1);
    rerender(<LeaseProbe sessionId="s2" layer={layer} />);
    expect(container.querySelector("[data-lease]")?.textContent).toBe("s2");
    real1.release();
    real2.release();
  });

  it("layer 变化时旧 lease 同样不外露（跨连接不串会话）", async () => {
    const transport = new FakeTransport();
    seed(transport, "s1", "x");
    const layer1 = makeLayer(transport);
    const layer2 = makeLayer(transport);
    const real = layer1.acquire("s1");
    const seedIt = (setBinding: (b: never) => void) =>
      setBinding({ sessionId: "s1", layer: layer1, lease: real } as never);

    const { container, rerender } = render(
      <LeaseProbe sessionId="s1" layer={layer1} seedLease={seedIt} />,
    );
    container.querySelector<HTMLButtonElement>("[data-seed]")?.click();
    await flushAsync(1);
    expect(container.querySelector("[data-lease]")?.textContent).toBe("s1");

    rerender(<LeaseProbe sessionId="s1" layer={layer2} />);
    expect(container.querySelector("[data-lease]")?.textContent).toBe("none");
    real.release();
  });
});

function OptionalContext() {
  return <span>{String(useHasV4Conversation())}</span>;
}

function RequiredContext() {
  useV4Conversation();
  return null;
}

describe("V4ConversationContext 边界", () => {
  it("无 Provider 时可以探测上下文，强制读取则提示缺失的 Provider", () => {
    expect(render(<OptionalContext />).container.textContent).toBe("false");
    expect(() => render(<RequiredContext />)).toThrow(/V4PaneConversationProvider/);
  });
});
