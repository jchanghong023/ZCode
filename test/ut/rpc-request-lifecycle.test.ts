import {
  type CancellationToken,
  CancellationTokenSource,
  ChannelClient,
  ChannelServer,
  Emitter,
  Event as RpcEvent,
  type VSBuffer,
} from "@zcode/rpc";
import { expect, it, vi } from "vitest";

function connectRpc(timeout = 1000) {
  const requests = new Emitter<VSBuffer>();
  const responses = new Emitter<VSBuffer>();
  const client = new ChannelClient({
    onMessage: responses.event,
    send: (frame) => requests.fire(frame),
  });
  const server = new ChannelServer(
    { onMessage: requests.event, send: (frame) => responses.fire(frame) },
    "server",
    timeout,
    true,
  );
  return {
    client,
    server,
    dispose() {
      client.dispose();
      server.dispose();
      requests.dispose();
      responses.dispose();
    },
  };
}

const echo = async <T>(_context: string, _method: string, arg: unknown): Promise<T> => arg as T;

it("初始化前退订不留下远端监听，同一事件重新订阅仍可收发和退订", async () => {
  const rpc = connectRpc();
  const frames = new Emitter<string>();
  const mounted: string[] = [];
  const unmounted: string[] = [];
  const abandoned = vi.fn();
  const received = vi.fn();
  try {
    rpc.server.registerChannel("session", {
      call: echo,
      listen: <T>(_context: string, name: string) => (listener: (frame: T) => void) => {
        mounted.push(name);
        const subscription = frames.event((frame) => listener(frame as T));
        return {
          dispose() {
            unmounted.push(name);
            subscription.dispose();
          },
        };
      },
    });
    const channel = rpc.client.getChannel("session");
    channel.listen("abandoned")(abandoned).dispose();
    const event = channel.listen<string>("frames");
    event(abandoned).dispose();
    const first = event(received);
    rpc.server.ready();
    await channel.call("echo");

    expect(mounted).toEqual(["frames"]);
    frames.fire("one");
    first.dispose();
    frames.fire("while unsubscribed");
    const second = event(received);
    frames.fire("two");
    second.dispose();

    expect(abandoned).not.toHaveBeenCalled();
    expect(received.mock.calls).toEqual([["one"], ["two"]]);
    expect(unmounted).toEqual(["frames", "frames"]);
  } finally {
    rpc.dispose();
    frames.dispose();
  }
});

it("频道超时后注册只执行新请求，已经失败的请求不会被补发", async () => {
  vi.useFakeTimers();
  const rpc = connectRpc(10);
  const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
  const effects: unknown[] = [];
  try {
    rpc.server.ready();
    const channel = rpc.client.getChannel("late");
    const timedOut = expect(channel.call("write", "expired")).rejects.toMatchObject({
      code: "SERVICE_UNAVAILABLE",
    });
    await vi.advanceTimersByTimeAsync(10);
    await timedOut;
    rpc.server.registerChannel("late", {
      call: async <T>(_context: string, _method: string, arg: unknown): Promise<T> => {
        effects.push(arg);
        return arg as T;
      },
      listen: () => RpcEvent.None,
    });
    await vi.advanceTimersByTimeAsync(1);
    await expect(channel.call("write", "new")).resolves.toBe("new");
    expect(effects).toEqual(["new"]);
  } finally {
    rpc.dispose();
    errorLog.mockRestore();
    vi.useRealTimers();
  }
});

it("未注册频道只补发仍有效的请求，不执行已取消的调用或退订的监听", async () => {
  vi.useFakeTimers();
  const rpc = connectRpc(10);
  const effects: unknown[] = [];
  const cancellation = new CancellationTokenSource();
  try {
    rpc.server.ready();
    const channel = rpc.client.getChannel("late");
    const cancelled = expect(channel.call("write", "cancelled", cancellation.token)).rejects.toThrow(
      "Cancelled",
    );
    const live = channel.call("write", "live");
    const subscription = channel.listen("abandoned")(vi.fn());
    cancellation.cancel();
    subscription.dispose();
    await cancelled;
    rpc.server.registerChannel("late", {
      call: async <T>(_context: string, _method: string, arg: unknown): Promise<T> => {
        effects.push(arg);
        return arg as T;
      },
      listen: () => {
        effects.push("abandoned subscription");
        return RpcEvent.None;
      },
    });
    await vi.advanceTimersByTimeAsync(1);
    await expect(live).resolves.toBe("live");
    expect(effects).toEqual(["live"]);
  } finally {
    cancellation.dispose();
    rpc.dispose();
    vi.useRealTimers();
  }
});

it("预取消不发送调用，运行中取消会更新服务端令牌，正常完成不触发取消", async () => {
  const rpc = connectRpc();
  const preCancelled = new CancellationTokenSource();
  const cancellation = new CancellationTokenSource();
  const calls: unknown[] = [];
  const cancellationStates: boolean[] = [];
  try {
    rpc.server.registerChannel("session", {
      call: async <T>(
        _context: string,
        method: string,
        arg: unknown,
        token?: CancellationToken,
      ): Promise<T> => {
        calls.push(arg);
        if (method === "wait" && token) {
          await new Promise<void>((resolve) => {
            token.onCancellationRequested(() => {
              cancellationStates.push(token.isCancellationRequested);
              resolve();
            });
          });
        } else {
          token?.onCancellationRequested(() => {
            cancellationStates.push(token.isCancellationRequested);
          });
        }
        return arg as T;
      },
      listen: () => RpcEvent.None,
    });
    rpc.server.ready();
    const channel = rpc.client.getChannel("session");
    preCancelled.cancel();
    await expect(channel.call("echo", "already cancelled", preCancelled.token)).rejects.toThrow(
      "Cancelled",
    );
    const cancelled = expect(channel.call("wait", "in progress", cancellation.token)).rejects.toThrow(
      "Cancelled",
    );
    cancellation.cancel();
    await cancelled;
    await expect(channel.call("echo", "completed")).resolves.toBe("completed");
    expect(calls).toEqual(["in progress", "completed"]);
    expect(cancellationStates).toEqual([true]);
  } finally {
    preCancelled.dispose();
    cancellation.dispose();
    rpc.dispose();
  }
});
