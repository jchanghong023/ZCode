import { describe, expect, it } from "bun:test";
import {
  applyConversationDelta,
  applyConversationDeltas,
} from "../../../packages/shared/src/zcode-protocol-v4/apply.js";
import {
  displayConversationRowSchema,
  conversationRowSchema,
  isWireConversationRow,
  toolCallRowSchema,
} from "../../../packages/shared/src/zcode-protocol-v4/rows.js";
import { conversationDeltaSchema } from "../../../packages/shared/src/zcode-protocol-v4/delta.js";
import {
  makeAssistantRow,
  makeReasoningRow,
  makeSnapshot,
  makeSubagentRow,
  makeToolCallRow,
} from "./helpers.js";
import type { ConversationRow } from "../../../packages/shared/src/zcode-protocol-v4/rows.js";

const assistant = makeAssistantRow();
const reasoning = makeReasoningRow();
const tool = makeToolCallRow({
  rowId: 3,
  output: { text: "out", state: "streaming" } as never,
});
const subagent = makeSubagentRow();

function snapWith(rows: ConversationRow[]) {
  return makeSnapshot({
    rows: { window: rows, totalCount: rows.length, firstRowId: rows[0]?.rowId ?? null },
  });
}

describe("applyConversationDelta: row.appended", () => {
  it("appends, bumps totalCount and establishes firstRowId on empty window", () => {
    const snap = makeSnapshot();
    const next = applyConversationDelta(snap, { op: "row.appended", row: assistant });
    expect(next.rows.window).toEqual([assistant]);
    expect(next.rows.totalCount).toBe(1);
    expect(next.rows.firstRowId).toBe(1);
    expect(snap.rows.window).toEqual([]);
  });

  it("keeps existing firstRowId when appending later rows", () => {
    const snap = snapWith([assistant]);
    const next = applyConversationDelta(snap, { op: "row.appended", row: reasoning });
    expect(next.rows.firstRowId).toBe(1);
    expect(next.rows.totalCount).toBe(2);
  });
});

describe("applyConversationDelta: row.upserted", () => {
  it("replaces the matching row in place without touching others or mutating input", () => {
    const snap = snapWith([assistant, reasoning]);
    const replacement = makeAssistantRow({ rowId: 1, text: "done", state: "complete" });
    const next = applyConversationDelta(snap, { op: "row.upserted", row: replacement });
    expect(next.rows.window[0]).toBe(replacement);
    expect(next.rows.window[1]).toBe(reasoning);
    expect(snap.rows.window[0]).toBe(assistant);
    expect(next.rows.totalCount).toBe(2);
  });

  it("ignores upserts for rows outside the loaded window (same snapshot ref)", () => {
    const snap = snapWith([assistant]);
    const next = applyConversationDelta(snap, {
      op: "row.upserted",
      row: makeAssistantRow({ rowId: 99 }),
    });
    expect(next).toBe(snap);
  });
});

describe("applyConversationDelta: row.removed", () => {
  it("truncates from fromRowId and decrements totalCount by removed loaded rows", () => {
    const snap = snapWith([assistant, reasoning, tool]);
    const next = applyConversationDelta(snap, { op: "row.removed", fromRowId: 2 });
    expect(next.rows.window).toEqual([assistant]);
    expect(next.rows.totalCount).toBe(1);
    expect(next.rows.firstRowId).toBe(1);
  });

  it("removing the entire active branch resets firstRowId and totalCount to 0", () => {
    const snap = snapWith([assistant, reasoning]);
    const next = applyConversationDelta(snap, { op: "row.removed", fromRowId: 1 });
    expect(next.rows.window).toEqual([]);
    expect(next.rows.totalCount).toBe(0);
    expect(next.rows.firstRowId).toBeNull();
    // ...and the next append re-establishes the anchor (rewind keeps rowIds monotonic).
    const appended = applyConversationDelta(next, {
      op: "row.appended",
      row: makeAssistantRow({ rowId: 10 }),
    });
    expect(appended.rows.firstRowId).toBe(10);
    expect(appended.rows.totalCount).toBe(1);
  });

  it("removing beyond the window is a no-op in counts", () => {
    const snap = snapWith([assistant]);
    const next = applyConversationDelta(snap, { op: "row.removed", fromRowId: 50 });
    expect(next.rows.window).toEqual([assistant]);
    expect(next.rows.totalCount).toBe(1);
  });
});

describe("applyConversationDelta: row.delta streamable paths", () => {
  it("text appends to assistantText and reasoning rows only", () => {
    const snap = snapWith([assistant, reasoning, tool]);
    const a = applyConversationDelta(snap, {
      op: "row.delta",
      rowId: 1,
      path: "text",
      append: "!",
    });
    expect(a.rows.window[0]).toMatchObject({ text: "hi!" });
    const r = applyConversationDelta(snap, {
      op: "row.delta",
      rowId: 2,
      path: "text",
      append: "?",
    });
    expect(r.rows.window[1]).toMatchObject({ text: "thinking?" });
    const t = applyConversationDelta(snap, {
      op: "row.delta",
      rowId: 3,
      path: "text",
      append: "x",
    });
    expect(t.rows.window[2]).toBe(tool);
  });

  it("inputText / output.text target toolCall rows; summaryText targets subagent rows", () => {
    const snap = snapWith([tool, subagent]);
    const input = applyConversationDelta(snap, {
      op: "row.delta",
      rowId: 3,
      path: "inputText",
      append: "2",
    });
    expect(input.rows.window[0]).toMatchObject({ inputText: "{}2" });
    const output = applyConversationDelta(snap, {
      op: "row.delta",
      rowId: 3,
      path: "output.text",
      append: "!",
    });
    expect(output.rows.window[0]).toMatchObject({ output: { text: "out!" } });
    const summary = applyConversationDelta(snap, {
      op: "row.delta",
      rowId: 4,
      path: "summaryText",
      append: " more",
    });
    expect(summary.rows.window[1]).toMatchObject({ summaryText: "sum more" });
    // Wrong-kind combinations leave the row untouched (same ref).
    const wrong = applyConversationDelta(snap, {
      op: "row.delta",
      rowId: 4,
      path: "text",
      append: "x",
    });
    expect(wrong.rows.window[1]).toBe(subagent);
    const wrongTool = applyConversationDelta(snap, {
      op: "row.delta",
      rowId: 3,
      path: "summaryText",
      append: "x",
    });
    expect(wrongTool.rows.window[0]).toBe(tool);
  });

  it("output.text on a toolCall without output is a no-op; missing row returns same snapshot", () => {
    const bare = makeToolCallRow({ rowId: 8 });
    const snap = snapWith([bare]);
    const next = applyConversationDelta(snap, {
      op: "row.delta",
      rowId: 8,
      path: "output.text",
      append: "x",
    });
    expect(next.rows.window[0]).toBe(bare);
    expect(
      applyConversationDelta(snap, { op: "row.delta", rowId: 404, path: "text", append: "x" }),
    ).toBe(snap);
  });

  it("does not mutate the source snapshot rows", () => {
    const snap = snapWith([assistant]);
    applyConversationDelta(snap, { op: "row.delta", rowId: 1, path: "text", append: "zzz" });
    expect(assistant.text).toBe("hi");
    expect(snap.rows.window[0]).toBe(assistant);
  });
});

describe("applyConversationDelta: state.updated and live-only ops", () => {
  it("state.updated replaces whole keys without deep merge", () => {
    const snap = makeSnapshot({ meta: { title: "old", titleSource: "custom" } });
    const next = applyConversationDelta(snap, {
      op: "state.updated",
      patch: { meta: { title: "new", titleSource: "generated" } },
    });
    expect(next.meta).toEqual({ title: "new", titleSource: "generated" });
    expect(snap.meta.title).toBe("old");
    const partial = applyConversationDelta(snap, { op: "state.updated", patch: { revision: 9 } });
    expect(partial.revision).toBe(9);
    expect(partial.meta).toEqual(snap.meta);
  });

  it("pluginUi live-only deltas return the identical snapshot", () => {
    const snap = snapWith([assistant]);
    const ops = [
      { op: "pluginUi.resourceUpdated", pluginId: "p", serverName: "s", uri: "u", subscribers: [] },
      { op: "pluginUi.resourceListChanged", pluginId: "p", serverName: "s", subscribers: [] },
      { op: "pluginUi.instanceClosed", pluginId: "p", serverName: "s", subscribers: [] },
      {
        op: "pluginUi.appToolCall",
        pluginId: "p",
        serverName: "s",
        subscribers: [],
        callId: "c",
        toolName: "t",
        arguments: {},
      },
    ] as const;
    for (const op of ops) {
      expect(applyConversationDelta(snap, op as never)).toBe(snap);
    }
  });

  it("applyConversationDeltas applies in order; empty list returns input", () => {
    const snap = makeSnapshot();
    expect(applyConversationDeltas(snap, [])).toBe(snap);
    const next = applyConversationDeltas(snap, [
      { op: "row.appended", row: assistant },
      { op: "row.delta", rowId: 1, path: "text", append: "!" },
      { op: "row.removed", fromRowId: 1 },
    ]);
    expect(next.rows.window).toEqual([]);
    expect(next.rows.firstRowId).toBeNull();
  });
});

describe("row schemas: strict wire vs unreadable degradation", () => {
  it("conversationRowSchema accepts known kinds and rejects unknown kind", () => {
    expect(conversationRowSchema.parse(assistant)).toEqual(assistant);
    expect(conversationRowSchema.safeParse({ ...assistant, kind: "hologram" }).success).toBe(false);
    expect(conversationRowSchema.safeParse({ ...assistant, state: "sleeping" }).success).toBe(
      false,
    );
  });

  it("display schema degrades unknown/skewed rows to unreadable keeping identity fields", () => {
    const parsed = displayConversationRowSchema.parse({
      rowId: 7,
      turnId: "t9",
      createdAt: 42,
      createdAtSeq: 3,
      kind: "futureRow",
      brandNewField: { x: 1 },
    });
    expect(parsed).toEqual({
      kind: "unreadable",
      rowId: 7,
      turnId: "t9",
      createdAt: 42,
      createdAtSeq: 3,
      sourceKind: "futureRow",
    });
    expect(isWireConversationRow(parsed as ConversationRow)).toBe(false);
  });

  it("strict rows win over unreadable fallback; isWireConversationRow narrows", () => {
    const parsed = displayConversationRowSchema.parse(assistant);
    expect(parsed.kind).toBe("assistantText");
    expect(isWireConversationRow(parsed as ConversationRow)).toBe(true);
    // A known kind with a skewed field also degrades instead of rejecting the frame.
    const skewed = displayConversationRowSchema.parse({ ...assistant, state: "sleeping" });
    expect(skewed.kind).toBe("unreadable");
    // But a row without the stable identity fields still fails entirely.
    expect(displayConversationRowSchema.safeParse({ kind: "whatever" }).success).toBe(false);
  });

  it("toolCall display payload failure is caught to undefined, row still parses", () => {
    const parsed = toolCallRowSchema.parse({
      ...makeToolCallRow(),
      display: { kind: "notARealDisplay" },
    });
    expect(parsed.display).toBeUndefined();
    expect(parsed.kind).toBe("toolCall");
  });

  it("delta schema discriminates ops and validates nested rows", () => {
    expect(conversationDeltaSchema.parse({ op: "row.appended", row: assistant }).op).toBe(
      "row.appended",
    );
    expect(
      conversationDeltaSchema.safeParse({ op: "row.appended", row: { kind: "nope" } }).success,
    ).toBe(false);
    expect(conversationDeltaSchema.safeParse({ op: "row.teleported", rowId: 1 }).success).toBe(
      false,
    );
    expect(
      conversationDeltaSchema.parse({ op: "row.delta", rowId: 1, path: "text", append: "x" }).op,
    ).toBe("row.delta");
    expect(
      conversationDeltaSchema.safeParse({ op: "row.delta", rowId: 1, path: "body", append: "x" })
        .success,
    ).toBe(false);
    expect(
      conversationDeltaSchema.safeParse({
        op: "workflowRun.updated",
        runId: "r",
        revision: 1,
        cleared: ["bogusKey"],
      }).success,
    ).toBe(false);
  });
});
