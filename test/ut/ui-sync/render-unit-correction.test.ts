import { expect, it } from "bun:test";
import { createConversationTurnRenderUnitsSelector } from "../../../packages/ui/src/v4/conversationTurnRenderUnits.js";
import { header, marker, text, tool, user } from "../ui-timeline/fixtures.js";

it("recomputes historical work when the clock advances without replacing its rows", () => {
  const select = createConversationTurnRenderUnitsSelector();
  const history = [header({ rowId: 1, state: "running", startedAt: 1_000 }), user({ rowId: 2 })];
  const tail = [user({ rowId: 3, turnId: "tail" })];
  const partition = { history, tail };
  const first = select(partition, { nowMs: 1_250 });
  const second = select(partition, { nowMs: 1_750 });
  expect(first.history.map((unit) => unit.workStatus)).toEqual([
    { state: "running", durationMs: 250 },
  ]);
  expect(second.history.map((unit) => unit.workStatus)).toEqual([
    { state: "running", durationMs: 750 },
  ]);
  expect(second.tail[0]).toBe(first.tail[0]);
});

it("corrects a headerless historical turn on phase change, then uses a newly loaded header over the session phase", () => {
  const select = createConversationTurnRenderUnitsSelector();
  const toolRow = tool({ rowId: 2, status: "running" });
  const answer = text({ rowId: 3 });
  const history = [toolRow, answer];
  const tail = [user({ rowId: 4, turnId: "tail" })];
  const running = select({ history, tail }, { sessionPhase: "running", nowMs: 2_000 });
  expect(running.history).toMatchObject([{ key: toolRow.turnId, isRunning: true }]);
  const terminal = select(
    { history, tail },
    { sessionPhase: "completedInterrupted", nowMs: 2_000 },
  );
  expect(terminal.history).toMatchObject([
    {
      key: toolRow.turnId,
      isRunning: false,
      assistantHistoryDefaultOpen: true,
      workStatus: { state: "interrupted" },
      latestAssistantTextRow: answer,
    },
  ]);
  const corrected = select(
    { history: [header({ rowId: 1, endedAt: 1_500 }), ...history], tail },
    {
      sessionPhase: "completedInterrupted",
      nowMs: 2_000,
    },
  );
  expect(corrected.history).toMatchObject([
    {
      key: toolRow.turnId,
      isRunning: false,
      assistantHistoryDefaultOpen: false,
      workStatus: { state: "completed", durationMs: 500 },
      latestAssistantTextRow: answer,
    },
  ]);
});

it("reopens only the active guide segment when an invisible tail makes its turn the last visible turn again", () => {
  const select = createConversationTurnRenderUnitsSelector();
  const history = [
    header({
      rowId: 1,
      state: "running",
      workSegments: [
        { segmentId: "base", triggerEntityId: "original", startedAt: 1_000, activeMs: 350 },
        { segmentId: "guide", triggerEntityId: "guide", startedAt: 1_350 },
      ],
    }),
    user({ rowId: 2, entityId: "original" }),
    tool({ rowId: 3 }),
    text({ rowId: 4 }),
    user({ rowId: 5, entityId: "guide", guided: true }),
    tool({ rowId: 6, status: "running" }),
  ];
  const before = select(
    { history, tail: [user({ rowId: 8, turnId: "visible-tail" })] },
    { nowMs: 1_600 },
  );
  expect(before.history).toMatchObject([
    {
      isLastTurn: false,
      workSegments: [
        { assistantHistoryDefaultOpen: false },
        { assistantHistoryDefaultOpen: false },
      ],
    },
  ]);
  const hidden = header({ rowId: 7, turnId: "hidden-tail", executionKind: "controlOnly" });
  const after = select({ history, tail: [hidden] }, { nowMs: 1_600 });
  expect(after.tail).toEqual([]);
  expect(after.history).toMatchObject([
    {
      isLastTurn: true,
      assistantHistoryDefaultOpen: true,
      workSegments: [
        { assistantHistoryDefaultOpen: false, workStatus: { state: "completed", durationMs: 350 } },
        { assistantHistoryDefaultOpen: true, workStatus: { state: "running", durationMs: 250 } },
      ],
    },
  ]);
  expect(after.history[0]?.workSegments?.[0]).toBe(before.history[0]?.workSegments?.[0]);
});

it("shows an effort-only model boundary when source effort is known but omits the legacy ambiguous boundary", () => {
  const select = createConversationTurnRenderUnitsSelector();
  const model = {
    type: "modelChange",
    fromProvider: "p",
    toProvider: "p",
    fromModel: "m",
    toModel: "m",
    toThought: "high",
  } as const;
  const history = [marker({ rowId: 1, turnId: "legacy", lane: "lightBoundary", marker: model })];
  const changed = marker({
    rowId: 2,
    lane: "lightBoundary",
    marker: { ...model, fromThought: "low" },
  });
  const input = user({ rowId: 3 });
  const { history: oldUnits, tail } = select({ history, tail: [changed, input] });
  expect(oldUnits).toEqual([]);
  expect(tail).toMatchObject([
    { leadingBoundaryRows: [changed], visibleUserInputs: [input], assistantWorkRows: [] },
  ]);
});
