import { describe, expect, it } from "bun:test";
import { z } from "zod";
import {
  createTopicWireFrameSchema,
  topicWireFrameCandidateSchema,
  topicWireChecksumSchema,
} from "../../../packages/shared/src/zcode-protocol-v4/wire.js";
import {
  conversationTopicWireCandidateSchema,
  conversationTopicWireFrameSchema,
} from "../../../packages/shared/src/zcode-protocol-v4/transport.js";
import { TopicWireFrameAssembler } from "../../../packages/shared/src/zcode-protocol-v4/wire-assembler.js";
import {
  crc32WireBytes,
  encodeWireBytesBase64,
} from "../../../packages/shared/src/zcode-protocol-v4/wire-binary.js";
import { encodeTopicWireFrames } from "../../../packages/shared/src/zcode-protocol-v4/wire-codec.js";
import {
  SUBSCRIPTION_CONTENT_REJECTED,
  WIRE_FAULT_INVALID_PAYLOAD,
  isDeterministicContentFault,
} from "../../../packages/shared/src/zcode-protocol-v4/wire-fault.js";
import { V4_WIRE_PROTOCOL_VERSION } from "../../../packages/shared/src/zcode-protocol-v4/core.js";
import type { TopicWireFrameCandidate } from "../../../packages/shared/src/zcode-protocol-v4/wire.js";

const frameSchema = z
  .object({ topic: z.string().min(1), subscriptionId: z.string().min(1), value: z.number() })
  .strict();
type Frame = z.infer<typeof frameSchema>;
const wireSchema = createTopicWireFrameSchema(frameSchema);

const completeWire = {
  wireVersion: V4_WIRE_PROTOCOL_VERSION,
  kind: "complete",
  deliveryKind: "online",
  logicalFrameId: "f1",
  logicalFrameOrdinal: 1,
  topic: "conversation/s1",
  subscriptionId: "sub-1",
  frame: { topic: "conversation/s1", subscriptionId: "sub-1", value: 42 },
};

const fragmentWire = {
  wireVersion: V4_WIRE_PROTOCOL_VERSION,
  kind: "fragment",
  deliveryKind: "initial",
  logicalFrameId: "f2",
  logicalFrameOrdinal: 2,
  topic: "conversation/s1",
  subscriptionId: "sub-1",
  fragmentIndex: 0,
  fragmentCount: 2,
  logicalBytes: 10,
  checksum: { algorithm: "crc32", value: "0123abcd" },
  dataBase64: "QUJD",
};

describe("createTopicWireFrameSchema", () => {
  it("accepts well-formed complete and fragment wires", () => {
    expect(wireSchema.parse(completeWire)).toEqual<typeof completeWire>(completeWire);
    expect(wireSchema.parse(fragmentWire)).toEqual<typeof fragmentWire>(fragmentWire);
  });

  it("rejects fragment index/count/logicalBytes inconsistencies", () => {
    expect(wireSchema.safeParse({ ...fragmentWire, fragmentIndex: 2 }).success).toBe(false);
    expect(wireSchema.safeParse({ ...fragmentWire, fragmentCount: 11 }).success).toBe(false);
    expect(wireSchema.safeParse({ ...fragmentWire, logicalBytes: 0 }).success).toBe(false);
    expect(wireSchema.safeParse({ ...fragmentWire, fragmentIndex: -1 }).success).toBe(false);
    expect(
      wireSchema.safeParse({ ...fragmentWire, fragmentCount: 1025, logicalBytes: 5000 }).success,
    ).toBe(false);
  });

  it("rejects complete wires whose inner frame topic/subscription disagree with envelope", () => {
    expect(
      wireSchema.safeParse({
        ...completeWire,
        frame: { ...completeWire.frame, topic: "conversation/other" },
      }).success,
    ).toBe(false);
    expect(
      wireSchema.safeParse({
        ...completeWire,
        frame: { ...completeWire.frame, subscriptionId: "sub-2" },
      }).success,
    ).toBe(false);
  });

  it("is strict: extra keys, bad checksum, bad ordinal, wrong version rejected", () => {
    expect(wireSchema.safeParse({ ...completeWire, extra: 1 }).success).toBe(false);
    expect(
      wireSchema.safeParse({ ...fragmentWire, checksum: { algorithm: "crc32", value: "XYZ" } })
        .success,
    ).toBe(false);
    expect(
      wireSchema.safeParse({ ...fragmentWire, checksum: { algorithm: "md5", value: "0123abcd" } })
        .success,
    ).toBe(false);
    expect(wireSchema.safeParse({ ...completeWire, logicalFrameOrdinal: 0 }).success).toBe(false);
    expect(wireSchema.safeParse({ ...completeWire, logicalFrameOrdinal: 1.5 }).success).toBe(false);
    expect(wireSchema.safeParse({ ...completeWire, wireVersion: 2 }).success).toBe(false);
    expect(wireSchema.safeParse({ ...completeWire, deliveryKind: "later" }).success).toBe(false);
    expect(topicWireChecksumSchema.parse({ algorithm: "crc32", value: "deadbeef" })).toEqual({
      algorithm: "crc32",
      value: "deadbeef",
    });
  });

  it("candidate schema is deliberately loose at the routing boundary", () => {
    const loose = { ...completeWire, deliveryKind: "bogus", extra: "kept", frame: 123 };
    const parsed = topicWireFrameCandidateSchema.safeParse(loose);
    expect(parsed.success).toBe(true);
    // ...but identity fields still required.
    expect(topicWireFrameCandidateSchema.safeParse({ ...completeWire, topic: "" }).success).toBe(
      false,
    );
    expect(
      topicWireFrameCandidateSchema.safeParse({ ...completeWire, wireVersion: 99 }).success,
    ).toBe(false);
    expect(
      topicWireFrameCandidateSchema.safeParse({ ...fragmentWire, subscriptionId: "" }).success,
    ).toBe(false);
  });

  it("conversation wire candidate/frame schemas enforce conversation/ topic prefix", () => {
    expect(conversationTopicWireCandidateSchema.safeParse(completeWire).success).toBe(true);
    expect(
      conversationTopicWireCandidateSchema.safeParse({
        ...completeWire,
        topic: "sessions-index/ws",
      }).success,
    ).toBe(false);
    expect(
      conversationTopicWireCandidateSchema.safeParse({ ...completeWire, topic: "conversation/" })
        .success,
    ).toBe(false);
    expect(conversationTopicWireFrameSchema.safeParse(completeWire).success).toBe(false); // inner frame is not a conversation frame
  });
});

describe("deterministic fault classification", () => {
  it("only the invalid-payload code is deterministic; others are transient", () => {
    expect(WIRE_FAULT_INVALID_PAYLOAD).toBe("proto.frameAssemblyInvalidPayload");
    expect(isDeterministicContentFault(WIRE_FAULT_INVALID_PAYLOAD)).toBe(true);
    for (const code of [
      "proto.frameAssemblyInvalidJson",
      "proto.frameAssemblyChecksumMismatch",
      "",
      undefined,
    ]) {
      expect(isDeterministicContentFault(code)).toBe(false);
    }
    expect(SUBSCRIPTION_CONTENT_REJECTED).toBe("fault.subscription.contentRejected");
    expect(SUBSCRIPTION_CONTENT_REJECTED).not.toBe(WIRE_FAULT_INVALID_PAYLOAD);
  });
});

function makeAssembler(
  options: ConstructorParameters<typeof TopicWireFrameAssembler<Frame>>[1] = {},
) {
  return new TopicWireFrameAssembler<Frame>(frameSchema, options);
}

function toCandidate(wire: unknown): TopicWireFrameCandidate {
  const parsed = topicWireFrameCandidateSchema.parse(wire);
  return parsed;
}

function fragmentFor(
  logical: Uint8Array,
  overrides: Partial<typeof fragmentWire> & { checksumValue?: string } = {},
): TopicWireFrameCandidate {
  const { checksumValue, ...rest } = overrides;
  return toCandidate({
    wireVersion: V4_WIRE_PROTOCOL_VERSION,
    kind: "fragment",
    deliveryKind: "online",
    logicalFrameId: "ff",
    logicalFrameOrdinal: 10,
    topic: "conversation/s1",
    subscriptionId: "sub-1",
    fragmentIndex: 0,
    fragmentCount: 1,
    logicalBytes: logical.byteLength,
    checksum: { algorithm: "crc32", value: checksumValue ?? crc32WireBytes(logical) },
    dataBase64: encodeWireBytesBase64(logical),
    ...rest,
  });
}

const enc = new TextEncoder();
const goodFrame: Frame = { topic: "conversation/s1", subscriptionId: "sub-1", value: 7 };

describe("TopicWireFrameAssembler: complete frames", () => {
  it("emits complete event for a valid wire and records stats/tombstone", () => {
    const a = makeAssembler();
    const events = a.accept(toCandidate(completeWire));
    expect(events).toEqual([
      { kind: "complete", frame: completeWire.frame, deliveryKind: "online" },
    ]);
    // Replay of the same settled ordinal/id is silently ignored.
    expect(a.accept(toCandidate(completeWire))).toEqual([]);
    // Same ordinal, different id -> ordinal conflict fault.
    const conflict = a.accept(toCandidate({ ...completeWire, logicalFrameId: "other" }));
    expect(conflict[0]).toMatchObject({
      kind: "fault",
      fault: { reasonCode: "proto.frameAssemblyOrdinalConflict" },
    });
    // 已结算的旧帧即使内容损坏，也不能触发重同步或挤掉新帧的去重记录。
    const newer = toCandidate({ ...completeWire, logicalFrameId: "later", logicalFrameOrdinal: 2 });
    expect(a.accept(newer)).toMatchObject([{ kind: "complete" }]);
    expect(
      a.accept(toCandidate({ ...completeWire, frame: { ...completeWire.frame, value: "bad" } })),
    ).toEqual([]);
    expect(a.accept(newer)).toEqual([]);
  });

  it("faults (deterministically) when inner payload fails schema", () => {
    const a = makeAssembler();
    const events = a.accept(
      toCandidate({
        ...completeWire,
        frame: { topic: "conversation/s1", subscriptionId: "sub-1", value: "x" },
      }),
    );
    expect(events).toHaveLength(1);
    const ev = events[0]!;
    expect(ev.kind).toBe("fault");
    if (ev.kind === "fault") {
      expect(ev.fault.reasonCode).toBe(WIRE_FAULT_INVALID_PAYLOAD);
      expect(isDeterministicContentFault(ev.fault.reasonCode)).toBe(true);
      expect(ev.fault.deliveryKind).toBe("online");
    }
  });

  it("faults on envelope mismatch, extra keys, bad delivery kind, missing frame", () => {
    const cases: Array<[string, unknown]> = [
      [
        "frame topic mismatch",
        { ...completeWire, frame: { ...completeWire.frame, topic: "conversation/z" } },
      ],
      ["extra key", { ...completeWire, extra: 1 }],
      ["bad delivery", { ...completeWire, deliveryKind: "whenever" }],
    ];
    for (const [name, wire] of cases) {
      const a = makeAssembler();
      const events = a.accept(toCandidate(wire));
      expect(events[0], name).toMatchObject({
        kind: "fault",
        fault: { reasonCode: "proto.frameAssemblyMetadataMismatch" },
      });
    }
    const a = makeAssembler();
    const noFrame = { ...completeWire } as Record<string, unknown>;
    delete noFrame.frame;
    expect(a.accept(toCandidate(noFrame))[0]).toMatchObject({
      kind: "fault",
      fault: { reasonCode: "proto.frameAssemblyMetadataMismatch" },
    });
  });

  it("rejects invalid ordinals and enforces physical size budget", () => {
    const a = makeAssembler();
    expect(a.accept(toCandidate({ ...completeWire, logicalFrameOrdinal: 0 }))[0]).toMatchObject({
      fault: { reasonCode: "proto.frameAssemblyMetadataMismatch" },
    });
    const small = makeAssembler({ maxPhysicalFrameBytes: 50 });
    expect(small.accept(toCandidate(completeWire))[0]).toMatchObject({
      fault: { reasonCode: "proto.frameEnvelopeTooLarge" },
    });
  });

  it("constructor rejects non-positive / non-finite limits", () => {
    for (const bad of [0, -5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => makeAssembler({ maxAssemblyBytes: bad })).toThrowError(RangeError);
      expect(() => makeAssembler({ timeoutMs: bad })).toThrowError(RangeError);
    }
    // Oversized limits are clamped, not rejected.
    expect(() => makeAssembler({ maxFragments: 10 ** 9 })).not.toThrow();
  });
});

describe("TopicWireFrameAssembler: fragments", () => {
  it("round-trips encoder output fed out of order", () => {
    const big: Frame = { topic: "conversation/s1", subscriptionId: "sub-1", value: 1 };
    const wires = encodeTopicWireFrames(big, {
      deliveryKind: "recovery",
      topic: "conversation/s1",
      subscriptionId: "sub-1",
      logicalFrameId: "big1",
      logicalFrameOrdinal: 3,
      maxPhysicalFrameBytes: 512,
      measurePhysicalFrameBytes: (w) =>
        enc.encode(JSON.stringify(w)).byteLength +
        (w.kind === "complete" ? 1000 : w.dataBase64.length * 3),
    });
    expect(wires.length).toBeGreaterThan(1);
    const a = makeAssembler();
    const reversed = [...wires].reverse();
    let last: unknown[] = [];
    for (const w of reversed) last = a.accept(toCandidate(w));
    expect(last).toEqual([{ kind: "complete", frame: big, deliveryKind: "recovery" }]);
  });

  it("assembles a manual single fragment and dedupes identical repeats", () => {
    const a = makeAssembler();
    const frag = fragmentFor(enc.encode(JSON.stringify(goodFrame)));
    expect(a.accept(frag)).toEqual([
      { kind: "complete", frame: goodFrame, deliveryKind: "online" },
    ]);
    expect(a.accept(frag)).toEqual([]); // settled replay ignored
    const a2 = makeAssembler();
    expect(a2.accept(fragmentFor(enc.encode(JSON.stringify(goodFrame))))).toEqual([
      { kind: "complete", frame: goodFrame, deliveryKind: "online" },
    ]);
  });

  it("faults on checksum mismatch, invalid base64, invalid utf8, invalid json", () => {
    const logical = enc.encode(JSON.stringify(goodFrame));
    expect(
      makeAssembler().accept(fragmentFor(logical, { checksumValue: "00000000" }))[0],
    ).toMatchObject({
      fault: { reasonCode: "proto.frameAssemblyChecksumMismatch" },
    });
    expect(makeAssembler().accept(fragmentFor(logical, { dataBase64: "!!!" }))[0]).toMatchObject({
      fault: { reasonCode: "proto.frameAssemblyInvalidBase64" },
    });
    const badUtf8 = new Uint8Array([0xff, 0xfe, 0x41]);
    expect(makeAssembler().accept(fragmentFor(badUtf8))[0]).toMatchObject({
      fault: { reasonCode: "proto.frameAssemblyInvalidUtf8" },
    });
    expect(makeAssembler().accept(fragmentFor(enc.encode("{nope")))[0]).toMatchObject({
      fault: { reasonCode: "proto.frameAssemblyInvalidJson" },
    });
    const wrongValue = enc.encode(
      JSON.stringify({ topic: "conversation/s1", subscriptionId: "sub-1", value: "s" }),
    );
    const ev = makeAssembler().accept(fragmentFor(wrongValue))[0]!;
    expect(ev).toMatchObject({ fault: { reasonCode: WIRE_FAULT_INVALID_PAYLOAD } });
  });

  it("faults on metadata inconsistencies", () => {
    const logical = enc.encode(JSON.stringify(goodFrame));
    const cases: Array<[string, TopicWireFrameCandidate]> = [
      ["index>=count", fragmentFor(logical, { fragmentIndex: 1 })],
      ["count>bytes", fragmentFor(logical, { fragmentCount: logical.byteLength + 5 })],
      [
        "bad checksum alg",
        fragmentFor(logical, { checksum: { algorithm: "md5", value: "0123abcd" } } as never),
      ],
      ["extra key", fragmentFor(logical, { extra: 1 } as never)],
    ];
    for (const [name, wire] of cases) {
      const events = makeAssembler().accept(wire);
      expect(events[0], name).toMatchObject({
        kind: "fault",
        fault: { reasonCode: "proto.frameAssemblyMetadataMismatch" },
      });
    }
  });

  it("conflicting bytes for same fragment index fault; length overflow faults", () => {
    const a = makeAssembler();
    const part1 = enc.encode(JSON.stringify(goodFrame)).subarray(0, 10);
    const first = fragmentFor(enc.encode(JSON.stringify(goodFrame)), {
      fragmentIndex: 0,
      fragmentCount: 2,
      logicalBytes: enc.encode(JSON.stringify(goodFrame)).byteLength,
      dataBase64: encodeWireBytesBase64(part1),
      checksumValue: crc32WireBytes(enc.encode(JSON.stringify(goodFrame))),
    });
    expect(a.accept(first)).toEqual([]);
    const conflictBytes = new Uint8Array(part1);
    conflictBytes[0] = 88;
    const conflict = fragmentFor(enc.encode(JSON.stringify(goodFrame)), {
      fragmentIndex: 0,
      fragmentCount: 2,
      logicalBytes: enc.encode(JSON.stringify(goodFrame)).byteLength,
      dataBase64: encodeWireBytesBase64(conflictBytes),
      checksumValue: crc32WireBytes(enc.encode(JSON.stringify(goodFrame))),
    });
    expect(a.accept(conflict)[0]).toMatchObject({
      fault: { reasonCode: "proto.frameAssemblyFragmentConflict" },
    });

    const b = makeAssembler();
    const tooLong = fragmentFor(new Uint8Array(20), { logicalBytes: 10 });
    expect(b.accept(tooLong)[0]).toMatchObject({
      fault: {
        reasonCode: expect.stringMatching(/proto\.frameAssembly(LengthMismatch|MetadataMismatch)/),
      },
    });
  });

  it("enforces fragment-count, assembly-size, concurrency and staged budgets", () => {
    const logical = enc.encode(JSON.stringify(goodFrame));
    expect(
      makeAssembler({ maxFragments: 1 }).accept(
        fragmentFor(logical, { fragmentCount: 2, fragmentIndex: 0 }),
      )[0],
    ).toMatchObject({
      fault: { reasonCode: "proto.frameFragmentCountExceeded" },
    });
    expect(makeAssembler({ maxAssemblyBytes: 10 }).accept(fragmentFor(logical))[0]).toMatchObject({
      fault: { reasonCode: "proto.frameAssemblyTooLarge" },
    });

    const conc = makeAssembler({ maxConcurrentAssemblies: 1 });
    const f1 = fragmentFor(logical, { fragmentIndex: 0, fragmentCount: 2 });
    const f2 = fragmentFor(logical, {
      fragmentIndex: 0,
      fragmentCount: 2,
      logicalFrameId: "other",
      logicalFrameOrdinal: 11,
      topic: "conversation/s2",
    });
    expect(conc.accept(f1)).toEqual([]);
    expect(conc.accept(f2)[0]).toMatchObject({
      fault: { reasonCode: "proto.frameAssemblyConcurrentLimit" },
    });

    const staged = makeAssembler({ maxStagedDecodedBytes: 5 });
    expect(staged.accept(fragmentFor(logical))[0]).toMatchObject({
      fault: { reasonCode: "proto.frameAssemblyBudgetExceeded" },
    });
  });

  it("higher ordinal supersedes in-flight assembly; recovery does so silently", () => {
    const logical = enc.encode(JSON.stringify(goodFrame));
    const a = makeAssembler();
    a.accept(fragmentFor(logical, { fragmentIndex: 0, fragmentCount: 2, logicalFrameOrdinal: 10 }));
    const superseding = a.accept(
      fragmentFor(logical, {
        fragmentIndex: 0,
        fragmentCount: 2,
        logicalFrameOrdinal: 11,
        logicalFrameId: "ff2",
      }),
    );
    expect(superseding[0]).toMatchObject({
      fault: { reasonCode: "proto.frameAssemblySuperseded" },
    });

    const b = makeAssembler();
    b.accept(fragmentFor(logical, { fragmentIndex: 0, fragmentCount: 2, logicalFrameOrdinal: 10 }));
    const recovery = b.accept(
      fragmentFor(logical, {
        fragmentIndex: 0,
        fragmentCount: 2,
        logicalFrameOrdinal: 11,
        logicalFrameId: "ff2",
        deliveryKind: "recovery",
      }),
    );
    expect(recovery).toEqual([]); // silently superseded, new assembly in flight
    expect(b.getStats().assemblies).toBe(1);
  });

  it("expires assemblies, supports discard/abort/clear and expiry reporting", () => {
    const a = makeAssembler({ timeoutMs: 1000 });
    const logical = enc.encode(JSON.stringify(goodFrame));
    a.accept(fragmentFor(logical, { fragmentIndex: 0, fragmentCount: 2 }), 10_000);
    expect(a.getStats().assemblies).toBe(1);
    expect(a.getStats().stagedDecodedBytes).toBeGreaterThan(0);
    expect(a.nextExpiryAt).toBe(11_000);
    expect(a.expire(10_500)).toEqual([]);
    const expired = a.expire(11_000);
    expect(expired[0]).toMatchObject({ fault: { reasonCode: "proto.frameAssemblyTimedOut" } });
    expect(a.getStats()).toEqual({ assemblies: 0, stagedDecodedBytes: 0 });
    expect(a.nextExpiryAt).toBeNull();
    // Tombstone survives expiry: replaying the expired ordinal is ignored.
    expect(a.accept(fragmentFor(logical, { fragmentIndex: 0, fragmentCount: 2 }), 11_001)).toEqual(
      [],
    );

    const b = makeAssembler();
    b.accept(fragmentFor(logical, { fragmentIndex: 0, fragmentCount: 2 }));
    b.discard("conversation/s1", "sub-1");
    expect(b.getStats().assemblies).toBe(0);
    // After discard, the same ordinal may be tried again (tombstone cleared).
    expect(b.accept(fragmentFor(logical, { fragmentIndex: 1, fragmentCount: 2 }))).toEqual([]);

    const c = makeAssembler();
    c.accept(fragmentFor(logical, { fragmentIndex: 0, fragmentCount: 2 }));
    c.abort("conversation/s1", "sub-1");
    expect(c.getStats().assemblies).toBe(0);
    // abort keeps tombstone: same ordinal/id replay ignored.
    expect(c.accept(fragmentFor(logical, { fragmentIndex: 1, fragmentCount: 2 }))).toEqual([]);

    c.clear();
    expect(c.getStats()).toEqual({ assemblies: 0, stagedDecodedBytes: 0 });
    expect(c.accept(fragmentFor(logical))).toEqual([
      { kind: "complete", frame: goodFrame, deliveryKind: "online" },
    ]);
  });
});
