import { describe, expect, it } from "bun:test";
import {
  ConversationRowPool,
  shareStructure,
} from "../../../packages/ui/src/v4/conversationRowSharing.js";
import { text, tool } from "./fixtures.js";

describe("shareStructure", () => {
  it("深相等返回 prev 引用（对象与数组）", () => {
    const prev = { a: { x: 1 }, list: [1, { y: 2 }] };
    const next = { a: { x: 1 }, list: [1, { y: 2 }] };
    expect(shareStructure(prev, next)).toBe(prev);
    expect(shareStructure(prev.a, next.a)).toBe(prev.a);
  });

  it("部分相等：新外壳复用相等子值，且不修改 next", () => {
    const prev = { a: { x: 1 }, b: 2, c: { z: 9 } };
    const next = { a: { x: 1 }, b: 3, c: { z: 9 } };
    const shared = shareStructure(prev, next);
    expect(shared).not.toBe(prev);
    expect(shared).not.toBe(next);
    expect(shared.a).toBe(prev.a);
    expect(shared.c).toBe(prev.c);
    expect(shared.b).toBe(3);
    expect(next.a).not.toBe(prev.a);
  });

  it("数组：同位共享、尾部新增原样、长度变化不误判全等", () => {
    const prev = [{ x: 1 }, { y: 2 }];
    const next = [{ x: 1 }, { y: 3 }, { z: 4 }];
    const shared = shareStructure(prev, next);
    expect(shared[0]).toBe(prev[0]);
    expect(shared[1]).toEqual({ y: 3 });
    expect(shared).not.toBe(prev);
    expect(shareStructure(prev, [{ x: 1 }, { y: 2 }])).toBe(prev);
    // next 非数组形态时原样返回。
    expect(shareStructure(prev, "str")).toBe("str");
    expect(shareStructure("prev", next)).toBe(next);
  });

  it("只递归 plain object/array：类实例与 Date 不深比较、原样返回 next", () => {
    class Box {
      constructor(public v: number) {}
    }
    const prevBox = new Box(1);
    const nextBox = new Box(1);
    expect(shareStructure(prevBox, nextBox)).toBe(nextBox);
    const date = new Date(1000);
    expect(shareStructure(new Date(1000), date)).toBe(date);
    // prev 不是 plain object 时外壳不共享。
    const plain = { v: 1 };
    expect(shareStructure(new Box(1), plain)).toBe(plain);
    // null-prototype 对象算 plain。
    const npPrev: Record<string, unknown> = Object.create(null);
    npPrev.a = 1;
    const npNext: Record<string, unknown> = Object.create(null);
    npNext.a = 1;
    expect(shareStructure(npPrev, npNext)).toBe(npPrev);
  });

  it("键集变化：新增键使全等失效但已有子值仍共享", () => {
    const prev = { a: { x: 1 } };
    const next = { a: { x: 1 }, extra: true };
    const shared = shareStructure(prev, next);
    expect(shared).not.toBe(prev);
    expect(shared.a).toBe(prev.a);
    expect(shared.extra).toBe(true);
    const shrunk = shareStructure({ a: 1, b: 2 }, { a: 1 });
    expect(shrunk).toEqual({ a: 1 });
  });

  it("原始值：不同直接返回 next", () => {
    expect(shareStructure(1, 2)).toBe(2);
    expect(shareStructure("a", "b")).toBe("b");
    expect(shareStructure(null, { a: 1 })).toEqual({ a: 1 });
  });
});

describe("ConversationRowPool", () => {
  it("remember 后 shareRow 对深相等克隆行返回原行引用", () => {
    const pool = new ConversationRowPool();
    const original = text({ rowId: 1, text: "hello" });
    pool.remember("topic-a", original);
    const clone = { ...original };
    expect(pool.shareRow("topic-a", clone)).toBe(original);
    // 不同 topic 同 rowId 不共享。
    expect(pool.shareRow("topic-b", { ...original })).not.toBe(original);
    // 内容变化的新行：新对象，相等嵌套尽量复用（顶层 actions 缺席时仅为新壳）。
    const changed = pool.shareRow("topic-a", { ...original, text: "other" });
    expect(changed).not.toBe(original);
    expect(changed).toMatchObject({ text: "other" });
  });

  it("shareRow 自动登记结果，后续同值行继续命中同一引用", () => {
    const pool = new ConversationRowPool();
    const row = tool({ rowId: 5, input: { path: "a.ts" } });
    const first = pool.shareRow("t", row);
    expect(pool.shareRow("t", { ...row, input: { path: "a.ts" } })).toBe(first);
  });

  it("shareWindow：全同位相等复用 prevWindow 数组；一项变化则新数组且其余为旧引用", () => {
    const pool = new ConversationRowPool();
    const r1 = text({ rowId: 1 });
    const r2 = tool({ rowId: 2 });
    const prevWindow = [r1, r2];
    for (const r of prevWindow) pool.remember("t", r);
    const clones = prevWindow.map((r) => ({ ...r }));
    expect(pool.shareWindow("t", clones, prevWindow)).toBe(prevWindow);

    const changedClones = [{ ...r1 }, { ...r2, status: "running" as const }];
    const out = pool.shareWindow("t", changedClones, prevWindow);
    expect(out).not.toBe(prevWindow);
    expect(out[0]).toBe(r1);
    expect(out[1]).not.toBe(r2);
    expect(out[1]).toMatchObject({ status: "running" });

    // 无 prevWindow 时：无变化复用入参数组本身。
    const fresh = [text({ rowId: 9 })];
    expect(pool.shareWindow("t2", fresh)).toBe(fresh);
  });
});
