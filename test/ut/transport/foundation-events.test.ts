import { describe, expect, it, vi } from "bun:test";
import {
  CancellationTokenSource,
  DisposableStore,
  Emitter,
  EventMultiplexer,
  Relay,
  Event as RpcEvent,
  toDisposable,
} from "../../../packages/rpc/src/index.js";

describe("Emitter", () => {
  it("订阅者按加入顺序收到事件，dispose 后不再收到", () => {
    const emitter = new Emitter<number>();
    const calls: string[] = [];
    const first = emitter.event((v) => calls.push(`a${v}`));
    emitter.event((v) => calls.push(`b${v}`));
    emitter.fire(1);
    first.dispose();
    emitter.fire(2);
    expect(calls).toEqual(["a1", "b1", "b2"]);
    emitter.dispose();
  });

  it("派发使用快照：回调中退订的监听本轮仍执行，新加入的监听下一轮才执行", () => {
    const emitter = new Emitter<number>();
    const calls: string[] = [];
    let secondDispose: { dispose(): void } | undefined;
    emitter.event(() => {
      calls.push("first");
      secondDispose?.dispose();
      emitter.event(() => calls.push("late"));
    });
    secondDispose = emitter.event(() => calls.push("second"));
    emitter.fire(1);
    expect(calls).toEqual(["first", "second"]);
    calls.length = 0;
    emitter.fire(2);
    expect(calls).toEqual(["first", "late"]);
    emitter.dispose();
  });

  it("onWillAddFirstListener 与 onDidRemoveLastListener 只在首订阅/末退订边沿触发", () => {
    const added = vi.fn();
    const removed = vi.fn();
    const emitter = new Emitter<void>({
      onWillAddFirstListener: added,
      onDidRemoveLastListener: removed,
    });
    const a = emitter.event(() => {});
    const b = emitter.event(() => {});
    a.dispose();
    expect(added).toHaveBeenCalledTimes(1);
    expect(removed).not.toHaveBeenCalled();
    b.dispose();
    b.dispose();
    expect(removed).toHaveBeenCalledTimes(1);
    const c = emitter.event(() => {});
    expect(added).toHaveBeenCalledTimes(2);
    c.dispose();
    emitter.dispose();
  });

  it("重复退订安全，emitter dispose 后派发与新订阅无效", () => {
    const emitter = new Emitter<number>();
    const listener = vi.fn();
    const disposable = emitter.event(listener);
    disposable.dispose();
    disposable.dispose();
    emitter.fire(1);
    expect(listener).not.toHaveBeenCalled();

    const live = vi.fn();
    emitter.event(live);
    emitter.dispose();
    emitter.fire(2);
    const late = vi.fn();
    emitter.event(late).dispose();
    emitter.fire(3);
    expect(live).not.toHaveBeenCalled();
    expect(late).not.toHaveBeenCalled();
  });
});

describe("Event 工具", () => {
  it("once 只投递第一次事件并自动退订", () => {
    const emitter = new Emitter<string>();
    const listener = vi.fn();
    RpcEvent.once(emitter.event)(listener);
    emitter.fire("one");
    emitter.fire("two");
    expect(listener.mock.calls).toEqual([["one"]]);
    emitter.dispose();
  });

  it("once 在触发前退订则不调用", () => {
    const emitter = new Emitter<string>();
    const listener = vi.fn();
    const disposable = RpcEvent.once(emitter.event)(listener);
    disposable.dispose();
    emitter.fire("x");
    expect(listener).not.toHaveBeenCalled();
    emitter.dispose();
  });

  it("toPromise 在首个事件后 resolve，后续事件不再影响结果", async () => {
    const emitter = new Emitter<number>();
    const promise = RpcEvent.toPromise(emitter.event);
    emitter.fire(41);
    emitter.fire(42);
    await expect(promise).resolves.toBe(41);
    emitter.dispose();
  });

  it("filter 只放行满足条件的事件，map 转换载荷", () => {
    const emitter = new Emitter<number>();
    const seen: string[] = [];
    const derived = RpcEvent.map(
      RpcEvent.filter(emitter.event, (v) => v % 2 === 0),
      (v) => `#${v}`,
    );
    const disposable = derived((v) => seen.push(v));
    emitter.fire(1);
    emitter.fire(2);
    emitter.fire(3);
    emitter.fire(4);
    disposable.dispose();
    emitter.fire(6);
    expect(seen).toEqual(["#2", "#4"]);
    emitter.dispose();
  });
});

describe("Relay 与 EventMultiplexer", () => {
  it("Relay 切换输入后旧源不再转发，dispose 停止一切转发", () => {
    const first = new Emitter<string>();
    const second = new Emitter<string>();
    const relay = new Relay<string>();
    const seen: string[] = [];
    relay.event((v) => seen.push(v));
    relay.input = first.event;
    first.fire("a");
    relay.input = second.event;
    first.fire("ignored");
    second.fire("b");
    relay.dispose();
    second.fire("ignored2");
    expect(seen).toEqual(["a", "b"]);
    first.dispose();
    second.dispose();
  });

  it("EventMultiplexer 聚合多源，单独移除一个源不影响其余，dispose 断开全部", () => {
    const a = new Emitter<number>();
    const b = new Emitter<number>();
    const mux = new EventMultiplexer<number>();
    const seen: number[] = [];
    mux.event((v) => seen.push(v));
    const removeA = mux.add(a.event);
    mux.add(b.event);
    a.fire(1);
    b.fire(2);
    removeA.dispose();
    a.fire(3);
    b.fire(4);
    mux.dispose();
    b.fire(5);
    expect(seen).toEqual([1, 2, 4]);
    a.dispose();
    b.dispose();
  });
});

describe("DisposableStore 与 toDisposable", () => {
  it("toDisposable 只执行回调一次", () => {
    const callback = vi.fn();
    const disposable = toDisposable(callback);
    disposable.dispose();
    disposable.dispose();
    expect(callback).toHaveBeenCalledTimes(1);
  });

  it("DisposableStore 统一释放已收集项且重复 dispose 不重复执行", () => {
    const store = new DisposableStore();
    const a = vi.fn();
    const b = vi.fn();
    store.add(toDisposable(a));
    store.add(toDisposable(b));
    store.dispose();
    store.dispose();
    expect(a).toHaveBeenCalledTimes(1);
    expect(b).toHaveBeenCalledTimes(1);
  });

  it("向已释放的 DisposableStore 添加会立即释放新项并告警", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const store = new DisposableStore();
      store.dispose();
      const late = vi.fn();
      const item = toDisposable(late);
      expect(store.add(item)).toBe(item);
      expect(late).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalledTimes(1);
    } finally {
      warn.mockRestore();
    }
  });

  it("同一 disposable 重复加入只释放一次（Set 去重）", () => {
    const store = new DisposableStore();
    const callback = vi.fn();
    const item = toDisposable(callback);
    store.add(item);
    store.add(item);
    store.dispose();
    expect(callback).toHaveBeenCalledTimes(1);
  });
});

describe("CancellationTokenSource", () => {
  it("token 对象稳定复用，cancel 只触发一次且状态可观察", () => {
    const source = new CancellationTokenSource();
    expect(source.token).toBe(source.token);
    expect(source.token.isCancellationRequested).toBe(false);
    const listener = vi.fn();
    source.token.onCancellationRequested(listener);
    source.cancel();
    source.cancel();
    expect(listener).toHaveBeenCalledTimes(1);
    expect(source.token.isCancellationRequested).toBe(true);
    source.dispose();
  });

  it("取消后新登记的监听不会被追溯调用", () => {
    const source = new CancellationTokenSource();
    source.cancel();
    const listener = vi.fn();
    source.token.onCancellationRequested(listener);
    expect(listener).not.toHaveBeenCalled();
    expect(source.token.isCancellationRequested).toBe(true);
    source.dispose();
  });

  it("多个监听器各自收到取消，提前退订的监听不收到", () => {
    const source = new CancellationTokenSource();
    const kept = vi.fn();
    const dropped = vi.fn();
    source.token.onCancellationRequested(kept);
    const subscription = source.token.onCancellationRequested(dropped);
    subscription.dispose();
    source.cancel();
    expect(kept).toHaveBeenCalledTimes(1);
    expect(dropped).not.toHaveBeenCalled();
    source.dispose();
  });

  it("dispose 后 cancel 仍置位但不再通知已注销监听，重复 dispose 安全", () => {
    const source = new CancellationTokenSource();
    const listener = vi.fn();
    source.token.onCancellationRequested(listener);
    source.dispose();
    source.dispose();
    source.cancel();
    expect(source.token.isCancellationRequested).toBe(true);
    expect(listener).not.toHaveBeenCalled();
  });
});
