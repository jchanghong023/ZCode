import { describe, expect, it } from "bun:test";
import { createAckActivationBarrier } from "../../../packages/ui/src/v4/ackActivationBarrier.js";

interface Frame {
  topic: string;
  subscriptionId: string;
  seq: number;
  payload?: string;
}

const frame = (subscriptionId: string, seq: number, over: Partial<Frame> = {}): Frame => ({
  topic: "conversation/s1",
  subscriptionId,
  seq,
  ...over,
});

function setup() {
  const delivered: Frame[] = [];
  const barrier = createAckActivationBarrier<Frame>((f) => delivered.push(f));
  return { barrier, delivered };
}

const seqs = (frames: Frame[]) => frames.map((f) => f.seq);

describe("createAckActivationBarrier", () => {
  it("ACK 前到达的帧被暂存，bind+activate 后按原序释放且只释放本订阅的帧", () => {
    const { barrier, delivered } = setup();
    const token = barrier.begin("conversation/s1");
    barrier.accept(frame("sub-1", 1));
    barrier.accept(frame("sub-other", 2));
    barrier.accept(frame("sub-1", 3));
    expect(delivered).toEqual([]);

    barrier.bind(token, "sub-1");
    // bind 本身不投递：必须等 store 写入 ACK 后显式 activate。
    expect(delivered).toEqual([]);

    const activation = barrier.activate("sub-1");
    expect(activation).toEqual({
      topic: "conversation/s1",
      previousSubscriptionId: null,
    });
    expect(seqs(delivered)).toEqual([1, 3]);

    // 激活后同订阅帧直达；其他订阅帧被丢弃（无 pending 且非 owner）。
    barrier.accept(frame("sub-1", 4));
    barrier.accept(frame("sub-other", 5));
    expect(seqs(delivered)).toEqual([1, 3, 4]);
  });

  it("无 pending 的 topic 帧直接丢弃；activate 未知订阅返回 undefined 且不投递", () => {
    const { barrier, delivered } = setup();
    barrier.accept(frame("sub-1", 1));
    expect(barrier.activate("nope")).toBeUndefined();
    expect(delivered).toEqual([]);
  });

  it("同 topic 并发 pending 各自暂存自己的帧，先激活者可达、后激活者顶替并报告 previous", () => {
    const { barrier, delivered } = setup();
    const tokenA = barrier.begin("conversation/s1");
    barrier.accept(frame("sub-a", 1));
    const tokenB = barrier.begin("conversation/s1");
    barrier.accept(frame("sub-b", 2));
    barrier.accept(frame("sub-a", 3));
    barrier.bind(tokenA, "sub-a");
    barrier.bind(tokenB, "sub-b");

    expect(barrier.activate("sub-a")).toEqual({
      topic: "conversation/s1",
      previousSubscriptionId: null,
    });
    // sub-a 的 pending 已被两段 accept 都暂存（并发期同 topic 共享暂存），activate 按 id 过滤。
    expect(seqs(delivered)).toEqual([1, 3]);

    expect(barrier.activate("sub-b")).toEqual({
      topic: "conversation/s1",
      previousSubscriptionId: "sub-a",
    });
    expect(seqs(delivered)).toEqual([1, 3, 2]);

    // 被顶替的旧 owner 此后帧被丢弃，新 owner 直达。
    barrier.accept(frame("sub-a", 4));
    barrier.accept(frame("sub-b", 5));
    expect(seqs(delivered)).toEqual([1, 3, 2, 5]);
  });

  it("重复 activate 同一订阅第二次返回 undefined（pending 已移除）", () => {
    const { barrier, delivered } = setup();
    const token = barrier.begin("conversation/s1");
    barrier.accept(frame("sub-1", 1));
    barrier.bind(token, "sub-1");
    barrier.activate("sub-1");
    expect(barrier.activate("sub-1")).toBeUndefined();
    expect(seqs(delivered)).toEqual([1]);
  });

  it("cancel 丢弃 pending：其后 activate 无结果、帧不再暂存", () => {
    const { barrier, delivered } = setup();
    const token = barrier.begin("conversation/s1");
    barrier.accept(frame("sub-1", 1));
    barrier.cancel(token);
    expect(barrier.activate("sub-1")).toBeUndefined();
    barrier.accept(frame("sub-1", 2));
    expect(delivered).toEqual([]);
  });

  it("cancel 已 bind 的 pending 后 activate 找不到 owner", () => {
    const { barrier, delivered } = setup();
    const token = barrier.begin("conversation/s1");
    barrier.bind(token, "sub-1");
    barrier.cancel(token);
    barrier.accept(frame("sub-1", 1));
    expect(barrier.activate("sub-1")).toBeUndefined();
    expect(delivered).toEqual([]);
  });

  it("forget 移除已激活 owner：此后帧被丢弃；对未知订阅 forget 无副作用", () => {
    const { barrier, delivered } = setup();
    const token = barrier.begin("conversation/s1");
    barrier.accept(frame("sub-1", 1));
    barrier.bind(token, "sub-1");
    barrier.activate("sub-1");
    barrier.forget("sub-unknown");
    barrier.accept(frame("sub-1", 2));
    expect(seqs(delivered)).toEqual([1, 2]);

    barrier.forget("sub-1");
    barrier.accept(frame("sub-1", 3));
    expect(seqs(delivered)).toEqual([1, 2]);
  });

  it("forget 已 bind 未激活的 pending 后 activate 无投递", () => {
    const { barrier, delivered } = setup();
    const token = barrier.begin("conversation/s1");
    barrier.accept(frame("sub-1", 1));
    barrier.bind(token, "sub-1");
    barrier.forget("sub-1");
    expect(barrier.activate("sub-1")).toBeUndefined();
    expect(delivered).toEqual([]);
  });

  it("不同 topic 的 pending 与激活互不干扰", () => {
    const { barrier, delivered } = setup();
    const token1 = barrier.begin("conversation/s1");
    const token2 = barrier.begin("conversation/s2");
    barrier.accept(frame("sub-1", 1));
    barrier.accept(frame("sub-2", 2, { topic: "conversation/s2" }));
    barrier.bind(token2, "sub-2");
    barrier.activate("sub-2");
    expect(seqs(delivered)).toEqual([2]);

    barrier.bind(token1, "sub-1");
    barrier.activate("sub-1");
    expect(seqs(delivered)).toEqual([2, 1]);
    barrier.forget("sub-2");
    barrier.accept(frame("sub-1", 3));
    barrier.accept(frame("sub-2", 4, { topic: "conversation/s2" }));
    expect(seqs(delivered)).toEqual([2, 1, 3]);
  });

  it("暂存帧数越过上限时 bind 抛 stagingOverflow 并整批丢弃，后续帧不再暂存", () => {
    const { barrier, delivered } = setup();
    const token = barrier.begin("conversation/s1");
    for (let seq = 1; seq <= 1025; seq += 1) barrier.accept(frame("sub-1", seq));
    expect(() => barrier.bind(token, "sub-1")).toThrowError(
      "fault.subscription.initialFrameStagingOverflow",
    );
    // 整批已清空且 pending 移除：activate 无结果，后续同 topic 帧无处暂存。
    expect(barrier.activate("sub-1")).toBeUndefined();
    barrier.accept(frame("sub-1", 2000));
    expect(barrier.activate("sub-1")).toBeUndefined();
    expect(delivered).toEqual([]);
  });

  it("暂存字节越过上限（少量大帧）时同样整批失败而非悄悄截断头部", () => {
    const { barrier, delivered } = setup();
    const token = barrier.begin("conversation/s1");
    // 每帧 payload 2MiB：17 帧即越过 32MiB 字节上限（远少于 1024 帧数上限）。
    const big = "x".repeat(2 * 1024 * 1024);
    for (let seq = 1; seq <= 17; seq += 1) barrier.accept(frame("sub-1", seq, { payload: big }));
    expect(() => barrier.bind(token, "sub-1")).toThrowError(
      "fault.subscription.initialFrameStagingOverflow",
    );
    expect(barrier.activate("sub-1")).toBeUndefined();
    expect(delivered).toEqual([]);
  });

  it("恰好 1024 帧暂存仍可正常 bind+activate 全量释放", () => {
    const { barrier, delivered } = setup();
    const token = barrier.begin("conversation/s1");
    for (let seq = 1; seq <= 1024; seq += 1) barrier.accept(frame("sub-1", seq));
    barrier.bind(token, "sub-1");
    barrier.activate("sub-1");
    expect(delivered).toHaveLength(1024);
    expect(delivered[0]?.seq).toBe(1);
    expect(delivered.at(-1)?.seq).toBe(1024);
  });
});
