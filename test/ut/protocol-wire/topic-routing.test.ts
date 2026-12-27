import { expect, it } from "bun:test";
import { V4_WIRE_PROTOCOL_VERSION } from "../../../packages/shared/src/zcode-protocol-v4/core.js";
import {
  conversationTopicWireFrameSchema,
  routedTopicFrameSchema,
  routedTopicWireCandidateSchema,
  routedTopicWireFrameSchema,
  sessionsIndexTopicFrameSchema,
  sessionsIndexTopicWireCandidateSchema,
  sessionsIndexTopicWireFrameSchema,
  workspaceConfigTopicFrameSchema,
  workspaceConfigTopicWireCandidateSchema,
  workspaceConfigTopicWireFrameSchema,
  type RoutedTopicFrame,
} from "../../../packages/shared/src/zcode-protocol-v4/transport.js";
import { TopicWireFrameAssembler } from "../../../packages/shared/src/zcode-protocol-v4/wire-assembler.js";
import {
  crc32WireBytes,
  encodeWireBytesBase64,
} from "../../../packages/shared/src/zcode-protocol-v4/wire-binary.js";

const envelope = { subscriptionId: "sub-1", fromSeq: 1, toSeq: 2, sentAt: 10 };
const sidebar = {
  ...envelope,
  topic: "sessions-index/project-1",
  payload: { kind: "deltas", deltas: [{ op: "session.removed", sessionId: "session-1" }] },
} satisfies RoutedTopicFrame;
const config = {
  ...envelope,
  subscriptionId: "sub-2",
  topic: "workspace-config/project-1",
  payload: {
    kind: "deltas",
    deltas: [
      {
        op: "config.updated",
        config: { configOptions: [], slashCommands: [{ name: "help", description: "Show help" }] },
      },
    ],
  },
} satisfies RoutedTopicFrame;

function wireHeader(frame: RoutedTopicFrame, ordinal: number, deliveryKind = "online") {
  return {
    wireVersion: V4_WIRE_PROTOCOL_VERSION,
    deliveryKind,
    topic: frame.topic,
    subscriptionId: frame.subscriptionId,
    logicalFrameId: `frame-${ordinal}`,
    logicalFrameOrdinal: ordinal,
  };
}
function makeFragments(
  frame: RoutedTopicFrame,
  ordinal: number,
  deliveryKind = "online",
  logical: unknown = frame,
) {
  const bytes = new TextEncoder().encode(JSON.stringify(logical));
  const checksum = { algorithm: "crc32", value: crc32WireBytes(bytes) };
  const cut = Math.ceil(bytes.length / 2);
  const base = {
    ...wireHeader(frame, ordinal, deliveryKind),
    kind: "fragment",
    fragmentCount: 2,
    logicalBytes: bytes.length,
    checksum,
  };
  return [
    { ...base, fragmentIndex: 0, dataBase64: encodeWireBytesBase64(bytes.subarray(0, cut)) },
    { ...base, fragmentIndex: 1, dataBase64: encodeWireBytesBase64(bytes.subarray(cut)) },
  ] as const;
}
const candidate = (wire: unknown) => routedTopicWireCandidateSchema.parse(wire);

it.each([
  [
    sidebar,
    sessionsIndexTopicFrameSchema,
    sessionsIndexTopicWireFrameSchema,
    sessionsIndexTopicWireCandidateSchema,
  ],
  [
    config,
    workspaceConfigTopicFrameSchema,
    workspaceConfigTopicWireFrameSchema,
    workspaceConfigTopicWireCandidateSchema,
  ],
] as const)(
  "routes $topic without handing its deltas to the wrong subscriber",
  (frame, logicalSchema, physicalSchema, candidateSchema) => {
    const [fragment] = makeFragments(frame, 1);
    const complete = { ...wireHeader(frame, 1), kind: "complete", frame };
    expect(routedTopicWireFrameSchema.parse(complete)).toEqual<typeof complete>(complete);
    expect(physicalSchema.parse(fragment)).toEqual<typeof fragment>(fragment);
    const emptyRoute = frame.topic.slice(0, frame.topic.indexOf("/") + 1);
    const other = frame.topic === sidebar.topic ? config : sidebar;
    for (const topic of [emptyRoute, other.topic]) {
      expect(logicalSchema.safeParse({ ...frame, topic }).error?.issues[0]?.path).toEqual([
        "topic",
      ]);
      expect(physicalSchema.safeParse({ ...fragment, topic }).error?.issues[0]?.path).toEqual([
        "topic",
      ]);
      expect(candidateSchema.safeParse({ ...fragment, topic }).error?.issues[0]?.path).toEqual([
        "topic",
      ]);
    }
    expect(routedTopicFrameSchema.safeParse({ ...frame, payload: other.payload }).success).toBe(
      false,
    );
    expect(
      routedTopicWireCandidateSchema.safeParse({ ...fragment, topic: emptyRoute }).success,
    ).toBe(false);
    expect(conversationTopicWireFrameSchema.safeParse(fragment).error?.issues[0]?.path).toEqual([
      "topic",
    ]);
  },
);

it("recovery suppresses only its own expired fragment, not another subscription on the same topic", () => {
  const assembler = new TopicWireFrameAssembler(routedTopicFrameSchema, { timeoutMs: 10 });
  const [old] = makeFragments(sidebar, 2);
  const [sameTopic] = makeFragments({ ...sidebar, subscriptionId: "sub-3" }, 2);
  const [otherTopic] = makeFragments(config, 4);
  const [recoveryStart, recoveryEnd] = makeFragments(sidebar, 3, "recovery");
  expect(assembler.accept(candidate(old), 100)).toEqual([]);
  expect(assembler.accept(candidate(sameTopic), 100)).toEqual([]);
  expect(assembler.accept(candidate(otherTopic), 100)).toEqual([]);

  const faults = assembler.accept(candidate(recoveryStart), 110);
  expect(faults).toHaveLength(2);
  expect(faults).toEqual(
    expect.arrayContaining(
      [sameTopic, otherTopic].map((wire) => ({
        kind: "fault",
        fault: {
          topic: wire.topic,
          subscriptionId: wire.subscriptionId,
          logicalFrameId: wire.logicalFrameId,
          logicalFrameOrdinal: wire.logicalFrameOrdinal,
          deliveryKind: "online",
          reasonCode: "proto.frameAssemblyTimedOut",
        },
      })),
    ),
  );
  expect(assembler.accept(candidate({ ...old, dataBase64: "!" }), 111)).toEqual([]);
  expect(assembler.accept(candidate(recoveryEnd), 112)).toEqual([
    { kind: "complete", frame: sidebar, deliveryKind: "recovery" },
  ]);
});

it("ignores corrupt lower ordinals even before a newer route frame can complete", () => {
  const assembler = new TopicWireFrameAssembler(routedTopicFrameSchema);
  const [newStart, newEnd] = makeFragments(sidebar, 5);
  const [stale] = makeFragments(sidebar, 4);
  expect(assembler.accept(candidate(newStart), 100)).toEqual([]);
  expect(assembler.accept(candidate({ ...stale, checksum: null }), 101)).toEqual([]);
  expect(assembler.accept(candidate(newEnd), 102)).toEqual([
    { kind: "complete", frame: sidebar, deliveryKind: "online" },
  ]);
});

it("tombstones a conflicting active ordinal, frees its bytes, and permits the next frame", () => {
  const assembler = new TopicWireFrameAssembler(routedTopicFrameSchema, {
    maxConcurrentAssemblies: 1,
  });
  const [start, end] = makeFragments(sidebar, 5);
  expect(assembler.accept(candidate(start), 100)).toEqual([]);
  expect(assembler.accept(candidate({ ...start, logicalFrameId: "collision" }), 101)).toEqual([
    {
      kind: "fault",
      fault: {
        topic: sidebar.topic,
        subscriptionId: sidebar.subscriptionId,
        logicalFrameId: "collision",
        logicalFrameOrdinal: 5,
        deliveryKind: "online",
        reasonCode: "proto.frameAssemblyOrdinalConflict",
      },
    },
  ]);
  expect(assembler.getStats()).toEqual({ assemblies: 0, stagedDecodedBytes: 0 });
  expect(assembler.accept(candidate(end), 102)).toEqual([]);
  const [nextStart, nextEnd] = makeFragments(sidebar, 6);
  expect(assembler.accept(candidate(nextStart), 103)).toEqual([]);
  expect(assembler.accept(candidate(nextEnd), 104)).toEqual([
    { kind: "complete", frame: sidebar, deliveryKind: "online" },
  ]);
});

it("does not allow a complete wire to take over a partial wire at the same identity", () => {
  const assembler = new TopicWireFrameAssembler(routedTopicFrameSchema);
  const [start, end] = makeFragments(config, 5);
  expect(assembler.accept(candidate(start), 100)).toEqual([]);
  const complete = { ...wireHeader(config, 5), kind: "complete", frame: config };
  expect(assembler.accept(candidate(complete), 101)[0]).toMatchObject({
    kind: "fault",
    fault: { reasonCode: "proto.frameAssemblyMetadataMismatch", topic: config.topic },
  });
  expect(assembler.getStats()).toEqual({ assemblies: 0, stagedDecodedBytes: 0 });
  expect(assembler.accept(candidate(end), 102)).toEqual([]);
});

it.each([
  [
    "another owned subscription",
    { ...sidebar, subscriptionId: "sub-99" },
    "proto.frameAssemblyMetadataMismatch",
  ],
  [
    "schema-invalid deltas",
    { ...sidebar, payload: { kind: "deltas", deltas: [{ op: "session.removed" }] } },
    "proto.frameAssemblyInvalidPayload",
  ],
] as const)("does not emit checksummed logical content with %s", (_, decoded, reasonCode) => {
  const assembler = new TopicWireFrameAssembler(routedTopicFrameSchema);
  const [start, end] = makeFragments(sidebar, 7, "recovery", decoded);
  expect(assembler.accept(candidate(start), 100)).toEqual([]);
  expect(assembler.accept(candidate(end), 101)).toEqual([
    {
      kind: "fault",
      fault: {
        topic: sidebar.topic,
        subscriptionId: sidebar.subscriptionId,
        logicalFrameId: "frame-7",
        logicalFrameOrdinal: 7,
        deliveryKind: "recovery",
        reasonCode,
      },
    },
  ]);
  expect(assembler.getStats()).toEqual({ assemblies: 0, stagedDecodedBytes: 0 });
  expect(assembler.accept(candidate(end), 102)).toEqual([]);
});

it("releases accumulated bytes when the second fragment crosses the staging limit", () => {
  const [start, end] = makeFragments(config, 2);
  const assembler = new TopicWireFrameAssembler(routedTopicFrameSchema, {
    maxStagedDecodedBytes: start.logicalBytes - 1,
  });
  expect(assembler.accept(candidate(start), 100)).toEqual([]);
  expect(assembler.accept(candidate(end), 101)[0]).toMatchObject({
    kind: "fault",
    fault: { reasonCode: "proto.frameAssemblyBudgetExceeded" },
  });
  expect(assembler.getStats()).toEqual({ assemblies: 0, stagedDecodedBytes: 0 });
  const complete = { ...wireHeader(config, 3), kind: "complete", frame: config };
  expect(assembler.accept(candidate(complete), 102)).toEqual([
    { kind: "complete", frame: config, deliveryKind: "online" },
  ]);
});

it("reports an owned oversized fragment as a physical-envelope fault before attempting to stage bytes", () => {
  const assembler = new TopicWireFrameAssembler(routedTopicFrameSchema, {
    maxPhysicalFrameBytes: 4096,
  });
  const [start, end] = makeFragments(sidebar, 1);
  const oversized = { ...end, dataBase64: "AAAA".repeat(1250) };
  expect(assembler.accept(candidate(start), 100)).toEqual([]);
  expect(assembler.accept(candidate(oversized), 101)[0]).toMatchObject({
    kind: "fault",
    fault: { reasonCode: "proto.frameEnvelopeTooLarge", logicalFrameOrdinal: 1 },
  });
  expect(assembler.getStats()).toEqual({ assemblies: 0, stagedDecodedBytes: 0 });
  expect(assembler.accept(candidate(end), 102)).toEqual([]);
});

it("rejects an owned recovery with an invalid checksum descriptor without resurrecting its superseded frame", () => {
  const assembler = new TopicWireFrameAssembler(routedTopicFrameSchema);
  const [start, end] = makeFragments(sidebar, 1);
  const [recoveryStart, recoveryEnd] = makeFragments(sidebar, 2, "recovery");
  expect(assembler.accept(candidate(start), 100)).toEqual([]);
  expect(assembler.accept(candidate({ ...recoveryStart, checksum: null }), 101)).toEqual([
    {
      kind: "fault",
      fault: {
        topic: sidebar.topic,
        subscriptionId: sidebar.subscriptionId,
        logicalFrameId: "frame-2",
        logicalFrameOrdinal: 2,
        deliveryKind: "recovery",
        reasonCode: "proto.frameAssemblyMetadataMismatch",
      },
    },
  ]);
  expect(assembler.getStats()).toEqual({ assemblies: 0, stagedDecodedBytes: 0 });
  expect(assembler.accept(candidate(end), 102)).toEqual([]);
  expect(assembler.accept(candidate(recoveryEnd), 103)).toEqual([]);
});

it("enforces logical size on complete wire frames below the physical envelope cap", () => {
  const assembler = new TopicWireFrameAssembler(routedTopicFrameSchema, { maxAssemblyBytes: 100 });
  const complete = { ...wireHeader(config, 3), kind: "complete", frame: config };
  expect(assembler.accept(candidate(complete), 100)[0]).toMatchObject({
    kind: "fault",
    fault: { reasonCode: "proto.frameAssemblyTooLarge", topic: config.topic },
  });
  expect(assembler.accept(candidate(complete), 101)).toEqual([]);
});

it("rejects an underfilled assembly before decoding its syntactically complete JSON", () => {
  const assembler = new TopicWireFrameAssembler(routedTopicFrameSchema);
  const [start, end] = makeFragments(sidebar, 1);
  expect(
    assembler.accept(candidate({ ...start, logicalBytes: start.logicalBytes + 1 }), 100),
  ).toEqual([]);
  expect(
    assembler.accept(candidate({ ...end, logicalBytes: end.logicalBytes + 1 }), 101)[0],
  ).toMatchObject({ kind: "fault", fault: { reasonCode: "proto.frameAssemblyLengthMismatch" } });
  expect(assembler.getStats()).toEqual({ assemblies: 0, stagedDecodedBytes: 0 });
});
