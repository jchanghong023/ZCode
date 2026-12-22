import { describe, expect, it } from "bun:test";
import {
  crc32WireBytes,
  decodeWireBase64,
  encodeWireBytesBase64,
  topicWireBase64Schema,
} from "../../../packages/shared/src/zcode-protocol-v4/wire-binary.js";
import {
  TopicWireFrameEncodingError,
  encodeTopicWireFrames,
  measureTopicNotificationEnvelopeBytes,
  utf8JsonByteLength,
} from "../../../packages/shared/src/zcode-protocol-v4/wire-codec.js";
import { V4_WIRE_PROTOCOL_VERSION } from "../../../packages/shared/src/zcode-protocol-v4/core.js";
import type { TopicWireFrame } from "../../../packages/shared/src/zcode-protocol-v4/wire.js";

const enc = new TextEncoder();

describe("crc32WireBytes", () => {
  it("matches standard CRC-32 check vectors", () => {
    expect(crc32WireBytes(new Uint8Array())).toBe("00000000");
    expect(crc32WireBytes(enc.encode("123456789"))).toBe("cbf43926");
    expect(crc32WireBytes(enc.encode("The quick brown fox jumps over the lazy dog"))).toBe(
      "414fa339",
    );
  });

  it("is sensitive to a single flipped bit and zero-pads", () => {
    const a = crc32WireBytes(new Uint8Array([0]));
    const b = crc32WireBytes(new Uint8Array([1]));
    expect(a).not.toBe(b);
    expect(a).toMatch(/^[0-9a-f]{8}$/);
  });
});

describe("base64 encode/decode", () => {
  it("round-trips every length 0..64 against Buffer as oracle", () => {
    for (let len = 0; len <= 64; len += 1) {
      const bytes = Uint8Array.from({ length: len }, (_, i) => (i * 37 + len) % 256);
      const encoded = encodeWireBytesBase64(bytes);
      expect(encoded, `len=${len}`).toBe(Buffer.from(bytes).toString("base64"));
      if (len === 0) {
        expect(encoded).toBe("");
        expect(decodeWireBase64(encoded)).toBeNull();
        continue;
      }
      expect([...decodeWireBase64(encoded)!], `len=${len}`).toEqual([...bytes]);
    }
  });

  it("round-trips a large buffer (multi-block flush path)", () => {
    const bytes = Uint8Array.from({ length: 100_003 }, (_, i) => (i * 31) % 256);
    const expected = Buffer.from(bytes.buffer);
    const encoded = encodeWireBytesBase64(bytes);
    expect(encoded).toBe(expected.toString("base64"));
    const decoded = decodeWireBase64(encoded);
    expect(decoded !== null && expected.equals(decoded)).toBe(true);
  });

  it("rejects malformed base64 instead of guessing", () => {
    for (const bad of [
      "",
      "A",
      "AB",
      "ABC",
      "AB=C",
      "####",
      "QUJD RA==",
      "QUJD\n",
      "====",
      "A===",
      "QUJD=",
    ]) {
      expect(decodeWireBase64(bad), JSON.stringify(bad)).toBeNull();
    }
    expect(topicWireBase64Schema.safeParse("QUJD").success).toBe(true);
    expect(topicWireBase64Schema.safeParse("QUI=").success).toBe(true);
    expect(topicWireBase64Schema.safeParse("QQ==").success).toBe(true);
    expect(topicWireBase64Schema.safeParse("QQ").success).toBe(false);
  });

  it("decodes padding-sensitive vectors exactly", () => {
    expect([...decodeWireBase64("QQ==")!]).toEqual([65]);
    expect([...decodeWireBase64("QUI=")!]).toEqual([65, 66]);
    expect([...decodeWireBase64("QUJD")!]).toEqual([65, 66, 67]);
  });
});

describe("utf8JsonByteLength / envelope measurement", () => {
  it("counts UTF-8 bytes, not UTF-16 units", () => {
    expect(utf8JsonByteLength("é")).toBe(4); // quotes + 2 bytes
    expect(utf8JsonByteLength({ a: "中" })).toBe(11);
    expect(utf8JsonByteLength(null)).toBe(4);
    expect(utf8JsonByteLength("😀")).toBe(6);
  });

  it("measure is monotone and maxBytes dominates each layer", () => {
    const wire = {
      wireVersion: V4_WIRE_PROTOCOL_VERSION,
      kind: "complete",
      deliveryKind: "online",
      logicalFrameId: "f1",
      logicalFrameOrdinal: 1,
      topic: "conversation/s1",
      subscriptionId: "sub-1",
      frame: { topic: "conversation/s1", subscriptionId: "sub-1", data: "x" },
    } as const;
    const m = measureTopicNotificationEnvelopeBytes(wire);
    expect(m.maxBytes).toBe(Math.max(m.cliNdjsonBytes, m.channelSocketBytes, m.mobileRelayBytes));
    expect(m.mobileRelayBytes).toBeGreaterThan(m.cliNdjsonBytes);
    const bigger = measureTopicNotificationEnvelopeBytes({
      ...wire,
      frame: { ...wire.frame, data: "x".repeat(1000) },
    });
    expect(bigger.maxBytes).toBeGreaterThan(m.maxBytes);
    expect(bigger.cliNdjsonBytes - m.cliNdjsonBytes).toBe(999);
    expect(bigger.channelSocketBytes).toBeGreaterThan(m.channelSocketBytes);
    expect(bigger.mobileRelayBytes).toBeGreaterThan(m.mobileRelayBytes);
  });
});

interface Frame {
  topic: string;
  subscriptionId: string;
  text: string;
}

const baseOptions = {
  deliveryKind: "online" as const,
  topic: "conversation/s1",
  subscriptionId: "sub-1",
  logicalFrameId: "f1",
  logicalFrameOrdinal: 7,
};
const jsonMeasure = (wire: TopicWireFrame<Frame>): number =>
  new TextEncoder().encode(JSON.stringify(wire)).byteLength;

function frame(text: string): Frame {
  return { topic: "conversation/s1", subscriptionId: "sub-1", text };
}

describe("encodeTopicWireFrames", () => {
  it("emits a single complete frame when it fits", () => {
    const frames = encodeTopicWireFrames(frame("small"), {
      ...baseOptions,
      measurePhysicalFrameBytes: jsonMeasure,
    });
    expect(frames).toHaveLength(1);
    expect(frames[0]).toEqual({
      wireVersion: V4_WIRE_PROTOCOL_VERSION,
      kind: "complete",
      deliveryKind: "online",
      logicalFrameId: "f1",
      logicalFrameOrdinal: 7,
      topic: "conversation/s1",
      subscriptionId: "sub-1",
      frame: frame("small"),
    });
  });

  it("fragments when over budget and fragments reassemble to the frame JSON", () => {
    const f = frame("x".repeat(5000));
    const frames = encodeTopicWireFrames(f, {
      ...baseOptions,
      measurePhysicalFrameBytes: jsonMeasure,
      maxPhysicalFrameBytes: 1024,
    });
    expect(frames.length).toBeGreaterThan(1);
    expect(frames.every((w) => w.kind === "fragment")).toBe(true);
    const frags = frames.filter((w) => w.kind === "fragment");
    for (const [i, w] of frags.entries()) {
      expect(w.fragmentIndex).toBe(i);
      expect(w.fragmentCount).toBe(frags.length);
      expect(jsonMeasure(w)).toBeLessThanOrEqual(1024);
      expect(w.checksum.algorithm).toBe("crc32");
      expect(w.checksum.value).toMatch(/^[0-9a-f]{8}$/);
    }
    const logical = frags[0]!.logicalBytes;
    expect(frags.every((w) => w.logicalBytes === logical)).toBe(true);
    const joined = new Uint8Array(logical);
    let off = 0;
    for (const w of frags) {
      const bytes = decodeWireBase64(w.dataBase64)!;
      joined.set(bytes, off);
      off += bytes.byteLength;
    }
    expect(new TextDecoder().decode(joined)).toBe(JSON.stringify(f));
    expect(crc32WireBytes(joined)).toBe(frags[0]!.checksum.value);
  });

  it("throws frameAssemblyTooLarge when logical JSON exceeds assembly budget", () => {
    expect(() =>
      encodeTopicWireFrames(frame("x".repeat(500)), {
        ...baseOptions,
        measurePhysicalFrameBytes: jsonMeasure,
        maxAssemblyBytes: 100,
      }),
    ).toThrowError(expect.objectContaining({ reasonCode: "proto.frameAssemblyTooLarge" }));
  });

  it("throws frameEnvelopeTooLarge when even a 1-byte fragment cannot fit", () => {
    expect(() =>
      encodeTopicWireFrames(frame("hello world hello"), {
        ...baseOptions,
        measurePhysicalFrameBytes: () => Number.MAX_SAFE_INTEGER,
        maxPhysicalFrameBytes: 1024,
      }),
    ).toThrowError(expect.objectContaining({ reasonCode: "proto.frameEnvelopeTooLarge" }));
  });

  it("throws frameFragmentCountExceeded when budget forces >1024 fragments", () => {
    // Four base64 characters fit exactly three JSON bytes per fragment.
    const frameOverLimit = frame("y".repeat(3 * 1024));
    expect(() =>
      encodeTopicWireFrames(frameOverLimit, {
        ...baseOptions,
        measurePhysicalFrameBytes: (wire) =>
          wire.kind === "fragment" ? wire.dataBase64.length : jsonMeasure(wire),
        maxPhysicalFrameBytes: 4,
      }),
    ).toThrowError(expect.objectContaining({ reasonCode: "proto.frameFragmentCountExceeded" }));
  });

  it("rejects invalid limits with typed encoding errors", () => {
    for (const bad of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() =>
        encodeTopicWireFrames(frame("x"), {
          ...baseOptions,
          measurePhysicalFrameBytes: jsonMeasure,
          maxPhysicalFrameBytes: bad,
        }),
      ).toThrowError(TopicWireFrameEncodingError);
      expect(() =>
        encodeTopicWireFrames(frame("x"), {
          ...baseOptions,
          measurePhysicalFrameBytes: jsonMeasure,
          maxAssemblyBytes: bad,
        }),
      ).toThrowError(
        expect.objectContaining({ reasonCode: expect.stringContaining("proto.invalidLimit.") }),
      );
    }
  });

  it("floors fractional limits instead of rejecting them", () => {
    const frames = encodeTopicWireFrames(frame("ok"), {
      ...baseOptions,
      measurePhysicalFrameBytes: jsonMeasure,
      maxPhysicalFrameBytes: 4096.9,
      maxAssemblyBytes: 4096.9,
    });
    expect(frames).toHaveLength(1);
  });
});
