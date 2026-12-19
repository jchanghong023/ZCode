// @vitest-environment jsdom
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  useSessionOpenArmsTelemetry,
  type UseSessionOpenArmsTelemetryParams,
} from "../../../packages/ui/src/v4/telemetry/useSessionOpenArmsTelemetry.js";
import type { SessionOpenArmsReporter } from "../../../packages/ui/src/lib/sessionOpenArmsTelemetry.js";
import { render } from "../support/render.js";
import { headerRow, installDomStubs, makeSnapshot, textRow, userRow } from "./fakeTransport.js";
import { delay, flushAsync } from "./harness.js";

installDomStubs();

interface CapturedEvent {
  name: string;
  properties: Record<string, unknown>;
}

function makeReporter() {
  const events: CapturedEvent[] = [];
  const reporter: SessionOpenArmsReporter = {
    reportArmsCustomEvent: async (payload) => {
      events.push(payload as unknown as CapturedEvent);
    },
  };
  return { events, reporter };
}

function Probe(props: UseSessionOpenArmsTelemetryParams) {
  useSessionOpenArmsTelemetry(props);
  return <div data-probe />;
}

const baseParams = (over: Partial<UseSessionOpenArmsTelemetryParams> = {}) =>
  ({
    sessionId: "s1",
    snapshot: null,
    status: "connecting",
    lastError: null,
    ...over,
  }) as UseSessionOpenArmsTelemetryParams;

const snapS1 = () =>
  makeSnapshot("s1", [headerRow({ rowId: 1 }), userRow({ rowId: 2 }), textRow({ rowId: 3 })]);

async function settlePaint() {
  await flushAsync(4);
  await act(async () => {
    await delay(80);
  });
  await flushAsync(3);
}

afterEach(() => {
  vi.useRealTimers();
});

describe("useSessionOpenArmsTelemetry", () => {
  it("cold 打开：start 一次，live 且快照匹配后在 paint 后发 success 并携带阶段耗时", async () => {
    const { events, reporter } = makeReporter();
    const startedAt = performance.now() - 5000;
    const { rerender } = render(
      <Probe
        {...baseParams({
          reporter,
          startedAt,
          openTiming: { hostPrepareMs: 12, providerRegistrySyncMs: 3 } as never,
          rendererTiming: {
            rendererPrepareMs: 2,
            initialFrameTransportMs: 4,
            rendererSnapshotApplyMs: 6,
            snapshotAppliedAt: performance.now() - 4000,
          },
        })}
      />,
    );
    await flushAsync(2);
    expect(events.map((e) => e.name)).toEqual(["perf_ui_session_open_start"]);
    expect(events[0]?.properties).toMatchObject({ session_id: "s1", open_kind: "cold" });

    const snapshot = snapS1();
    rerender(
      <Probe
        {...baseParams({
          reporter,
          startedAt,
          status: "live",
          snapshot,
          openTiming: { hostPrepareMs: 12, providerRegistrySyncMs: 3 } as never,
          rendererTiming: {
            rendererPrepareMs: 2,
            initialFrameTransportMs: 4,
            rendererSnapshotApplyMs: 6,
            snapshotAppliedAt: performance.now() - 4000,
          },
        })}
      />,
    );
    await settlePaint();

    const results = events.filter((e) => e.name === "perf_ui_session_open_result");
    expect(results).toHaveLength(1);
    expect(results[0]?.properties).toMatchObject({
      session_id: "s1",
      status: "success",
      open_kind: "cold",
      host_prepare_ms: 12,
      provider_registry_sync_ms: 3,
      initial_frame_transport_ms: 4,
      renderer_snapshot_apply_ms: 6,
      snapshot_row_count: 3,
    });
    expect(results[0]?.properties.total_ms as number).toBeGreaterThanOrEqual(4000);
    expect(typeof results[0]?.properties.paint_to_interactive_ms).toBe("number");

    // 同一打开重复渲染 live 不得重复发终态。
    rerender(<Probe {...baseParams({ reporter, startedAt, status: "live", snapshot })} />);
    await settlePaint();
    expect(events.filter((e) => e.name === "perf_ui_session_open_result")).toHaveLength(1);
    expect(events.filter((e) => e.name === "perf_ui_session_open_start")).toHaveLength(1);
  });

  it("warm 打开：阶段耗时不冒用上次 cold 计时，但 snapshot 行数仍上报", async () => {
    const { events, reporter } = makeReporter();
    const snapshot = snapS1();
    render(
      <Probe
        {...baseParams({
          reporter,
          status: "live",
          snapshot,
          openKind: "warm",
          openTiming: { hostPrepareMs: 99 } as never,
          rendererTiming: { rendererPrepareMs: 88 },
        })}
      />,
    );
    await settlePaint();
    const [result] = events.filter((e) => e.name === "perf_ui_session_open_result");
    expect(result?.properties).toMatchObject({
      status: "success",
      open_kind: "warm",
      snapshot_row_count: 3,
    });
    expect(result?.properties.host_prepare_ms).toBeUndefined();
    expect(result?.properties.renderer_prepare_ms).toBeUndefined();
  });

  it("keep_warm 缺省判定：快照已匹配时不按 cold 上报阶段耗时", async () => {
    const { events, reporter } = makeReporter();
    render(
      <Probe
        {...baseParams({
          reporter,
          status: "live",
          snapshot: snapS1(),
          openTiming: { hostPrepareMs: 7 } as never,
        })}
      />,
    );
    await settlePaint();
    const [start] = events;
    expect(start?.properties.open_kind).toBe("keep_warm");
    const [result] = events.filter((e) => e.name === "perf_ui_session_open_result");
    expect(result?.properties.host_prepare_ms).toBeUndefined();
  });

  it("enabled=false / readOnly / 无 sessionId 时完全静默", async () => {
    const { events, reporter } = makeReporter();
    const { rerender } = render(<Probe {...baseParams({ reporter, enabled: false })} />);
    rerender(<Probe {...baseParams({ reporter, readOnly: true })} />);
    rerender(<Probe {...baseParams({ reporter, sessionId: null })} />);
    await settlePaint();
    expect(events).toEqual([]);
  });

  it("error 终态发 failed，并从错误文本提取 fault 码", async () => {
    const { events, reporter } = makeReporter();
    const { rerender } = render(<Probe {...baseParams({ reporter })} />);
    rerender(
      <Probe
        {...baseParams({
          reporter,
          status: "error",
          lastError: "RPC call failed (fault.provider.timeout)",
        })}
      />,
    );
    await flushAsync(2);
    const results = events.filter((e) => e.name === "perf_ui_session_open_result");
    expect(results).toHaveLength(1);
    expect(results[0]?.properties).toMatchObject({
      status: "failed",
      error_phase: "conversation_subscribe",
      error_code: "fault.provider.timeout",
    });
  });

  it("纯 fault 文本也可提取错误码；无 fault 文本时错误码缺省", async () => {
    const { events, reporter } = makeReporter();
    const { rerender } = render(<Probe {...baseParams({ reporter, sessionId: "s-plain" })} />);
    rerender(
      <Probe
        {...baseParams({
          reporter,
          sessionId: "s-plain",
          status: "error",
          lastError: "fault.subscription.boom",
        })}
      />,
    );
    await flushAsync(1);
    expect(events.at(-1)?.properties.error_code).toBe("fault.subscription.boom");

    const second = makeReporter();
    render(
      <Probe
        {...baseParams({
          reporter: second.reporter,
          sessionId: "s2",
          status: "error",
          lastError: "network unreachable",
        })}
      />,
    );
    await flushAsync(1);
    expect(second.events.at(-1)?.properties.error_code).toBeUndefined();
    expect(second.events.at(-1)?.properties.status).toBe("failed");
  });

  it("connecting 或快照不匹配时不得提前记 success；对齐后只记一次", async () => {
    const { events, reporter } = makeReporter();
    const snapshot = snapS1();
    const { rerender } = render(<Probe {...baseParams({ reporter, snapshot })} />);
    await settlePaint();
    expect(events.filter((e) => e.name.endsWith("result"))).toEqual([]);

    const other = makeSnapshot("someone-else", [userRow({ rowId: 1 })]);
    rerender(<Probe {...baseParams({ reporter, status: "live", snapshot: other })} />);
    await settlePaint();
    expect(events.filter((e) => e.name.endsWith("result"))).toEqual([]);

    rerender(<Probe {...baseParams({ reporter, status: "live", snapshot })} />);
    await settlePaint();
    const results = events.filter((e) => e.name.endsWith("result"));
    expect(results).toHaveLength(1);
    expect(results[0]?.properties.status).toBe("success");
  });

  it("切换 sessionId 结束旧计时并开启新打开，旧打开不发终态", async () => {
    const { events, reporter } = makeReporter();
    const { rerender } = render(<Probe {...baseParams({ reporter })} />);
    await flushAsync(1);
    rerender(<Probe {...baseParams({ reporter, sessionId: "s2" })} />);
    await flushAsync(1);
    const snapshot2 = makeSnapshot("s2", [userRow({ rowId: 1 })]);
    rerender(
      <Probe {...baseParams({ reporter, sessionId: "s2", status: "live", snapshot: snapshot2 })} />,
    );
    await settlePaint();

    const starts = events.filter((e) => e.name.endsWith("start"));
    expect(starts.map((e) => e.properties.session_id)).toEqual(["s1", "s2"]);
    expect(starts[0]?.properties.session_open_id).not.toBe(starts[1]?.properties.session_open_id);
    const results = events.filter((e) => e.name.endsWith("result"));
    expect(results).toHaveLength(1);
    expect(results[0]?.properties.session_id).toBe("s2");
  });

  it("live 前卸载不发终态（仅 start）", async () => {
    const { events, reporter } = makeReporter();
    const { unmount } = render(<Probe {...baseParams({ reporter })} />);
    await flushAsync(1);
    unmount();
    await settlePaint();
    expect(events.map((e) => e.name)).toEqual(["perf_ui_session_open_start"]);
  });

  it("30 秒无终态发 timeout，且只发一次", async () => {
    vi.useFakeTimers();
    const { events, reporter } = makeReporter();
    render(<Probe {...baseParams({ reporter })} />);
    expect(events).toHaveLength(1);
    act(() => {
      vi.advanceTimersByTime(29_999);
    });
    expect(events).toHaveLength(1);
    act(() => {
      vi.advanceTimersByTime(1);
    });
    const results = events.filter((e) => e.name.endsWith("result"));
    expect(results).toHaveLength(1);
    expect(results[0]?.properties).toMatchObject({
      status: "timeout",
      error_phase: "conversation_subscribe",
    });
    act(() => {
      vi.advanceTimersByTime(60_000);
    });
    expect(events.filter((e) => e.name.endsWith("result"))).toHaveLength(1);
  });

  it("上报器延迟就绪时不补发旧会话事件，只跟踪新打开的会话", async () => {
    const { reporter, events } = makeReporter();
    const { rerender } = render(
      <Probe {...baseParams({ reporter: null, status: "live", snapshot: snapS1() })} />,
    );
    rerender(<Probe {...baseParams({ reporter, sessionId: "s2" })} />);
    await settlePaint();
    expect(events.map(({ name, properties }) => [name, properties.session_id])).toEqual([
      ["perf_ui_session_open_start", "s2"],
    ]);
  });
});
