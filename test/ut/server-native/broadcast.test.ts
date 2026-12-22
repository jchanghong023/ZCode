import { describe, expect, it, vi } from "bun:test";
import { InMemoryBroadcastService } from "../../../packages/server/src/native/broadcast.js";

describe("InMemoryBroadcastService", () => {
  it("delivers each message to every current listener in send order", async () => {
    const bus = new InMemoryBroadcastService();
    const first: unknown[] = [];
    const second: unknown[] = [];
    bus.onMessage((message) => first.push(message));
    bus.onMessage((message) => second.push(message));

    await bus.send({ channel: "state:theme", payload: { theme: "dark" }, sourceWindowId: 1 });
    await bus.send({ channel: "state:locale", payload: "zh-CN" });

    expect(first).toEqual([
      { channel: "state:theme", payload: { theme: "dark" }, sourceWindowId: 1 },
      { channel: "state:locale", payload: "zh-CN" },
    ]);
    expect(second).toEqual(first);
  });

  it("does not replay messages sent before subscription and stops after dispose", async () => {
    const bus = new InMemoryBroadcastService();
    await bus.send({ channel: "early", payload: 1 });

    const seen: string[] = [];
    const disposable = bus.onMessage((message) => seen.push(message.channel));
    await bus.send({ channel: "live", payload: 2 });
    disposable.dispose();
    await bus.send({ channel: "after-dispose", payload: 3 });

    expect(seen).toEqual(["live"]);
  });

  it("disposing one listener leaves the others subscribed, and double dispose is safe", async () => {
    const bus = new InMemoryBroadcastService();
    const a = vi.fn();
    const b = vi.fn();
    const subA = bus.onMessage(a);
    bus.onMessage(b);

    subA.dispose();
    subA.dispose();
    await bus.send({ channel: "x", payload: null });

    expect(a).not.toHaveBeenCalled();
    expect(b).toHaveBeenCalledTimes(1);
    expect(b).toHaveBeenCalledWith({ channel: "x", payload: null });
  });

  it("send resolves without any listener and passes structured payloads by reference", async () => {
    const bus = new InMemoryBroadcastService();
    await expect(bus.send({ channel: "none", payload: undefined })).resolves.toBeUndefined();

    const payload = { nested: [1, 2, 3] };
    let received: unknown;
    bus.onMessage((message) => {
      received = message.payload;
    });
    await bus.send({ channel: "ref", payload });
    expect(received).toBe(payload);
  });
});
