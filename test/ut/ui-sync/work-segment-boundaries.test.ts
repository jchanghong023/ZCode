import { expect, it } from "bun:test";
import { buildConversationTurnWorkSegments } from "../../../packages/ui/src/v4/conversationTurnWorkSegments.js";
import { header, text, tool, user } from "../ui-timeline/fixtures.js";

const defaults = {
  key: "turn-1",
  assistantTailRows: [],
  isRunning: false,
  isLastTurn: true,
  isInterrupted: false,
  forceOpenHistory: false,
  timelineOnly: false,
};

it("keeps guided inputs in one work segment when the authoritative segment list is explicitly empty", () => {
  const question = user({ rowId: 2 });
  const guide = user({ rowId: 4, entityId: "guide", guided: true });
  const answer = text({ rowId: 5 });
  const segments = buildConversationTurnWorkSegments({
    ...defaults,
    header: header({ workSegments: [], activeMs: 1_100 }),
    orderedRows: [question, tool({ rowId: 3 }), guide, answer],
  });
  expect(
    segments.map((segment) => ({
      key: segment.key,
      status: segment.workStatus,
      inputs: segment.flowItems.flatMap((item) =>
        item.kind === "userInput" ? [item.row.rowId] : [],
      ),
    })),
  ).toEqual([{ key: "turn-1", status: { state: "completed", durationMs: 1_100 }, inputs: [2, 4] }]);
});

it("keeps a legacy guide without an entity ID anchored to its row as the running time advances", () => {
  const guide = user({ rowId: 4, guided: true, createdAt: 1_400 });
  const options = {
    ...defaults,
    header: header({ state: "running", startedAt: 1_000 }),
    orderedRows: [
      user({ rowId: 2 }),
      text({ rowId: 3 }),
      guide,
      tool({ rowId: 5, status: "running" }),
    ],
    isRunning: true,
  };
  const first = buildConversationTurnWorkSegments({ ...options, nowMs: 1_200 });
  const next = buildConversationTurnWorkSegments({ ...options, nowMs: 1_900 });
  expect(first.map((segment) => [segment.key, segment.workStatus])).toEqual([
    ["turn-1", { state: "completed", durationMs: 400 }],
    ["turn-1:guide:4", { state: "running", durationMs: 0 }],
  ]);
  expect(next.map((segment) => [segment.key, segment.workStatus])).toEqual([
    ["turn-1", { state: "completed", durationMs: 400 }],
    ["turn-1:guide:4", { state: "running", durationMs: 500 }],
  ]);
});

it("does not invent elapsed time for completed legacy segments when the tail window has no header", () => {
  const segments = buildConversationTurnWorkSegments({
    ...defaults,
    orderedRows: [
      tool({ rowId: 3 }),
      user({ rowId: 4, guided: true, createdAt: 1_400 }),
      text({ rowId: 5 }),
    ],
    nowMs: 5_000,
  });
  expect(segments.map((segment) => segment.workStatus)).toEqual([
    { state: "completed" },
    { state: "completed" },
  ]);
  expect(segments[1]?.flowItems.map((item) => item.kind)).toEqual(["userInput", "assistantText"]);
});

it("allows a positional legacy segment fact with no trigger identity without treating it as another guide boundary", () => {
  const segments = buildConversationTurnWorkSegments({
    ...defaults,
    header: header({
      activeMs: 500,
      workSegments: [
        { segmentId: "old", startedAt: 1_000, endedAt: 900 },
        { segmentId: "guide", triggerEntityId: "accepted-guide", startedAt: 1_250, activeMs: 250 },
      ],
    }),
    orderedRows: [
      user({ rowId: 2 }),
      tool({ rowId: 3 }),
      user({ rowId: 4, guided: true }),
      user({ rowId: 5, guided: true, entityId: "accepted-guide" }),
      text({ rowId: 6 }),
    ],
  });
  expect(segments.map((segment) => [segment.key, segment.workStatus])).toEqual([
    ["turn-1", { state: "completed", durationMs: 0 }],
    ["turn-1:guide:accepted-guide", { state: "completed", durationMs: 250 }],
  ]);
  expect(
    segments[0]?.flowItems.flatMap((item) => (item.kind === "userInput" ? [item.row.rowId] : [])),
  ).toEqual([2, 4]);
});
