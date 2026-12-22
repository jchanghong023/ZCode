import { describe, expect, it, vi } from "bun:test";
import {
  BufferReader,
  BufferWriter,
  VSBuffer,
  deserialize,
  serialize,
} from "../../../packages/rpc/src/index.js";

function roundTrip<T>(value: T): T {
  const writer = new BufferWriter();
  serialize(writer, value);
  const reader = new BufferReader(writer.buffer);
  const result = deserialize(reader) as T;
  expect(reader.remaining).toBe(0);
  return result;
}

function bytesOf(buffer: VSBuffer): number[] {
  return [...buffer.buffer];
}

describe("VSBuffer", () => {
  it("alloc 零初始化并报告长度，wrap 保留原字节，fromString 按 UTF-8 编码", () => {
    expect(VSBuffer.alloc(4).byteLength).toBe(4);
    expect(bytesOf(VSBuffer.alloc(3))).toEqual([0, 0, 0]);
    expect(bytesOf(VSBuffer.wrap(new Uint8Array([7, 8])))).toEqual([7, 8]);
    const text = VSBuffer.fromString("héllo→世界");
    expect(text.toString()).toBe("héllo→世界");
    expect(text.byteLength).toBe(new TextEncoder().encode("héllo→世界").byteLength);
  });

  it("concat 拼接多段、空列表得空缓冲，显式总长时尾部以零填充", () => {
    const joined = VSBuffer.concat([
      VSBuffer.fromString("ab"),
      VSBuffer.wrap(new Uint8Array([0, 255])),
      VSBuffer.alloc(0),
    ]);
    expect(bytesOf(joined)).toEqual([0x61, 0x62, 0, 255]);
    expect(VSBuffer.concat([]).byteLength).toBe(0);
    const padded = VSBuffer.concat([VSBuffer.wrap(new Uint8Array([9]))], 3);
    expect(bytesOf(padded)).toEqual([9, 0, 0]);
  });

  it("slice 返回独立拷贝，set 可从 VSBuffer 与裸 Uint8Array 写入指定偏移", () => {
    const source = VSBuffer.wrap(new Uint8Array([1, 2, 3, 4]));
    const sliced = source.slice(1, 3);
    source.writeUInt8(99, 1);
    expect(bytesOf(sliced)).toEqual([2, 3]);

    const target = VSBuffer.alloc(6);
    target.set(VSBuffer.wrap(new Uint8Array([7, 8])), 2);
    target.set(new Uint8Array([9]), 5);
    expect(bytesOf(target)).toEqual([0, 0, 7, 8, 0, 9]);

    const atStart = VSBuffer.alloc(2);
    atStart.set(new Uint8Array([5, 6]));
    expect(bytesOf(atStart)).toEqual([5, 6]);
  });

  it("UInt8 与 UInt32BE 按大端序往返，包括全位宽最大值", () => {
    const buffer = VSBuffer.alloc(5);
    buffer.writeUInt8(0xab, 0);
    buffer.writeUInt32BE(0xffffffff, 1);
    expect(bytesOf(buffer)).toEqual([0xab, 0xff, 0xff, 0xff, 0xff]);
    expect(buffer.readUInt8(0)).toBe(0xab);
    expect(buffer.readUInt32BE(1)).toBe(0xffffffff);

    const small = VSBuffer.alloc(4);
    small.writeUInt32BE(0x01020304, 0);
    expect(small.readUInt32BE(0)).toBe(0x01020304);
    expect(small.readUInt32BE(0)).not.toBe(0x04030201);
  });
});

describe("BufferReader / BufferWriter", () => {
  it("按顺序读取并跟踪剩余量，读零字节不消费", () => {
    const reader = new BufferReader(VSBuffer.wrap(new Uint8Array([1, 2, 3, 4, 5])));
    expect(reader.remaining).toBe(5);
    expect(bytesOf(reader.read(2))).toEqual([1, 2]);
    expect(reader.read(0).byteLength).toBe(0);
    expect(reader.remaining).toBe(3);
    expect(bytesOf(reader.read(3))).toEqual([3, 4, 5]);
    expect(reader.remaining).toBe(0);
  });

  it("越界与负数读取抛 RangeError 而不是静默截断", () => {
    const reader = new BufferReader(VSBuffer.wrap(new Uint8Array([1, 2])));
    expect(() => reader.read(3)).toThrow(RangeError);
    expect(() => reader.read(-1)).toThrow(RangeError);
    // 失败的读取不消费游标，后续合法读取仍从原位置开始。
    expect(bytesOf(reader.read(2))).toEqual([1, 2]);
  });

  it("BufferWriter 汇集写入片段，空 writer 的 buffer 为空", () => {
    const writer = new BufferWriter();
    expect(writer.buffer.byteLength).toBe(0);
    writer.write(VSBuffer.fromString("a"));
    writer.write(VSBuffer.wrap(new Uint8Array([2])));
    expect(bytesOf(writer.buffer)).toEqual([0x61, 2]);
  });

  it("同一 BufferWriter 可连续序列化多条消息并逐条读回", () => {
    const writer = new BufferWriter();
    serialize(writer, [100, 0, "chan", "method"]);
    serialize(writer, { args: [1, "two", null] });
    serialize(writer, undefined);
    const reader = new BufferReader(writer.buffer);
    expect(deserialize(reader)).toEqual([100, 0, "chan", "method"]);
    expect(deserialize(reader)).toEqual({ args: [1, "two", null] });
    expect(deserialize(reader)).toBeUndefined();
    expect(reader.remaining).toBe(0);
  });
});

describe("serialize / deserialize 标量与容器", () => {
  it("undefined、null、布尔与浮点数经 JSON 回退或整数通道往返", () => {
    expect(roundTrip(undefined)).toBeUndefined();
    expect(roundTrip(null)).toBeNull();
    expect(roundTrip(true)).toBe(true);
    expect(roundTrip(false)).toBe(false);
    expect(roundTrip(1.5)).toBe(1.5);
    expect(roundTrip(-0.25)).toBe(-0.25);
  });

  it("整数在 VQL 边界与 32 位两端往返", () => {
    for (const value of [
      0,
      1,
      126,
      127,
      128,
      255,
      16383,
      16384,
      2 ** 21 - 1,
      2 ** 28,
      -1,
      -128,
      -(2 ** 31),
      2 ** 31 - 1,
    ]) {
      expect(roundTrip(value)).toBe(value);
    }
  });

  it("字符串（含空串与多字节字符）及跨 VQL 长度档位的大字符串往返", () => {
    expect(roundTrip("")).toBe("");
    expect(roundTrip("héllo→世界")).toBe("héllo→世界");
    for (const length of [126, 127, 128, 16383, 16384, 70_000]) {
      const value = "x".repeat(length);
      expect(roundTrip(value).length).toBe(length);
      expect(roundTrip(value)).toBe(value);
    }
  });

  it("顶层 Uint8Array 与 VSBuffer 往返并保持类型", () => {
    const bytes = roundTrip(new Uint8Array([0, 1, 127, 128, 255]));
    expect(bytes).toBeInstanceOf(Uint8Array);
    expect([...bytes]).toEqual([0, 1, 127, 128, 255]);
    expect(roundTrip(new Uint8Array(0))).toEqual(new Uint8Array(0));

    const vs = roundTrip(VSBuffer.wrap(new Uint8Array([9, 8, 7])));
    expect(vs).toBeInstanceOf(VSBuffer);
    expect([...vs.buffer]).toEqual([9, 8, 7]);
  });

  it("数组逐元素编码，保留 undefined 元素、嵌套数组与混合标量", () => {
    expect(roundTrip([])).toEqual([]);
    expect(roundTrip([1, "a", undefined, null, true])).toEqual([1, "a", undefined, null, true]);
    expect(roundTrip([[1, 2], [], [{ deep: [3] }]])).toEqual([[1, 2], [], [{ deep: [3] }]]);
    const mixed = roundTrip([new Uint8Array([4, 5]), "s"]);
    expect(mixed[0]).toBeInstanceOf(Uint8Array);
    expect([...(mixed[0] as Uint8Array)]).toEqual([4, 5]);
  });

  it("普通对象经 JSON 回退往返，日期字段按 JSON 语义变为字符串", () => {
    expect(roundTrip({})).toEqual({});
    expect(roundTrip({ a: 1, b: [true, null], c: { d: "e" } })).toEqual({
      a: 1,
      b: [true, null],
      c: { d: "e" },
    });
    expect(roundTrip({ when: new Date(0) })).toEqual<unknown>({ when: new Date(0).toISOString() });
  });
});

describe("嵌套 Uint8Array 的二进制恢复", () => {
  it("对象字段、深路径与数组元素对象内的 Uint8Array 恢复为真实二进制", () => {
    const result = roundTrip({
      payload: new Uint8Array([1, 2, 255]),
      nested: { list: [{ chunk: new Uint8Array([9]) }] },
      empty: new Uint8Array(0),
    }) as { payload: unknown; nested: { list: { chunk: unknown }[] }; empty: unknown };
    expect(result.payload).toBeInstanceOf(Uint8Array);
    expect([...(result.payload as Uint8Array)]).toEqual([1, 2, 255]);
    const chunk = result.nested.list[0]?.chunk;
    expect(chunk).toBeInstanceOf(Uint8Array);
    expect([...(chunk as Uint8Array)]).toEqual([9]);
    expect(result.empty).toBeInstanceOf(Uint8Array);
    expect((result.empty as Uint8Array).byteLength).toBe(0);
  });

  it("Node Buffer 子类字段不被展开为数字对象，恢复为 Uint8Array", () => {
    const result = roundTrip({ archive: Buffer.from("PK\x03\x04") }) as { archive: unknown };
    expect(result.archive).toBeInstanceOf(Uint8Array);
    expect(Buffer.from(result.archive as Uint8Array).toString("latin1")).toBe("PK\x03\x04");
  });

  it("带字节偏移的 subarray 只传输视图范围内的字节", () => {
    const view = new Uint8Array([9, 1, 2, 9]).subarray(1, 3);
    const result = roundTrip({ data: view }) as { data: Uint8Array };
    expect([...result.data]).toEqual([1, 2]);
  });

  it("仅形似标记但多出字段的用户对象保持普通对象（不误判为二进制）", () => {
    const lookalike = {
      __zcode_rpc_nested_uint8array_v1: true,
      base64: "AQI=",
      label: "not-bytes",
    };
    expect(roundTrip(lookalike)).toEqual(lookalike);
  });

  it("缺少全局 Buffer 时仍经 base64 路径往返嵌套二进制", () => {
    vi.stubGlobal("Buffer", undefined);
    try {
      const result = roundTrip({ data: new Uint8Array([250, 251, 252]) }) as { data: unknown };
      expect(result.data).toBeInstanceOf(Uint8Array);
      expect([...(result.data as Uint8Array)]).toEqual([250, 251, 252]);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("损坏帧的拒绝", () => {
  function readerOf(bytes: number[]): BufferReader {
    return new BufferReader(VSBuffer.wrap(new Uint8Array(bytes)));
  }

  it("未知类型标签抛错", () => {
    expect(() => deserialize(readerOf([99]))).toThrow("Unknown RPC data type");
  });

  it("字符串长度超出剩余字节时抛 RangeError", () => {
    // type=String(1), VQL 长度=5, 实际只有 2 字节
    expect(() => deserialize(readerOf([1, 5, 0x61, 0x62]))).toThrow(RangeError);
  });

  it("截断的 VQL 续接字节导致读取越界", () => {
    // type=String(1), VQL 首字节带续接位后 EOF
    expect(() => deserialize(readerOf([1, 0x80]))).toThrow(RangeError);
  });

  it("VQL 超过 32 位宽（末字节高位溢出）被拒绝", () => {
    // type=String(1)，4 字节续接后第 5 字节为 0x10 > 0x0f
    expect(() => deserialize(readerOf([1, 0x80, 0x80, 0x80, 0x80, 0x10]))).toThrow(
      "Invalid RPC VQL value",
    );
  });

  it("数组长度解码为负数（VQL 全位宽）被拒绝", () => {
    // type=Array(4)，VQL 编码 0xFFFFFFFF
    expect(() => deserialize(readerOf([4, 0xff, 0xff, 0xff, 0xff, 0x0f]))).toThrow(
      "Invalid RPC array length",
    );
  });

  it("对象 JSON 负载损坏时 JSON.parse 错误上抛", () => {
    const payload = VSBuffer.fromString("{not json");
    const bytes = [5, payload.byteLength, ...payload.buffer];
    expect(() => deserialize(readerOf(bytes))).toThrow(SyntaxError);
  });
});
