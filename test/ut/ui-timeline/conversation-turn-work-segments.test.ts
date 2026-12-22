import { describe, expect, it } from "bun:test";
import { buildConversationTurnWorkSegments } from "../../../packages/ui/src/v4/conversationTurnWorkSegments.js";

function buildSegments(headerState: "failed" | "completedInterrupted") {
  const header = {
    kind: "turnHeader",
    rowId: 0,
    origin: "userInput",
    executionKind: "agent",
    state: headerState,
    startedAt: 1000,
    activeMs: 900,
    workSegments: [
      { segmentId: "s1", triggerEntityId: "e1", startedAt: 1000, activeMs: 400 },
      { segmentId: "s2", triggerEntityId: "e3", startedAt: 1400, activeMs: 500 },
    ],
  } as never;
  const rows = [
    { kind: "userInput", rowId: 1, entityId: "e1", text: "go", createdAt: 1000 },
    {
      kind: "toolCall",
      rowId: 2,
      entityId: "t1",
      toolName: "read",
      status: "success",
      createdAt: 1100,
    },
    { kind: "userInput", rowId: 3, entityId: "e3", guided: true, text: "guide", createdAt: 1400 },
    {
      kind: "assistantText",
      rowId: 4,
      entityId: "a1",
      text: "answer",
      state: headerState === "failed" ? "failed" : "interrupted",
      createdAt: 1500,
    },
  ] as never;
  return buildConversationTurnWorkSegments({
    key: "turn:1",
    header,
    orderedRows: rows,
    assistantTailRows: [],
    latestAssistantTextRow: (rows as unknown as readonly unknown[])[3] as never,
    isRunning: false,
    isLastTurn: true,
    isInterrupted: headerState === "completedInterrupted",
    forceOpenHistory: false,
    timelineOnly: false,
  });
}

describe("buildConversationTurnWorkSegments", () => {
  it("只把整轮失败收口到最后一段", () => {
    const segments = buildSegments("failed");
    expect(segments.map((segment) => segment.workStatus?.state)).toEqual(["completed", "failed"]);
  });

  it("导出的段不再携带无消费方的 triggerRow", () => {
    for (const segment of buildSegments("failed")) {
      expect(Object.hasOwn(segment, "triggerRow")).toBe(false);
    }
  });
});
