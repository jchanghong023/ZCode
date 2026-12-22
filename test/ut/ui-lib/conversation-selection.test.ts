import { afterEach, describe, expect, it, vi } from "bun:test";
import {
  appendConversationSelectionReference,
  buildPromptWithConversationSelections,
  clearConversationSelectionReferenceLimitReason,
  CONVERSATION_SELECTION_MAX_COUNT,
  CONVERSATION_SELECTION_MAX_TEXT_LENGTH,
  createConversationSelectionReference,
  dispatchConversationSelectionAdd,
  getConversationSelectionAddEventName,
  getConversationSelectionDedupeKey,
  getConversationSelectionReferenceLimitReason,
  getConversationSelectionReferenceScope,
  getSentConversationSelections,
  isConversationSelectionAddEvent,
  isConversationSelectionReference,
  parsePromptConversationSelections,
  recordSentConversationSelections,
  removeConversationSelectionReferenceFromScope,
  restoreConversationSelectionReferenceInScope,
  retainSelectionCommentsWithLiveSource,
  setConversationSelectionReferenceScope,
  setHoveredConversationAnnotation,
  subscribeConversationSelectionReferenceScopes,
  subscribeHoveredConversationAnnotation,
  type ConversationSelectionReference,
  type MessageSelectionReference,
} from "../../../packages/ui/src/lib/conversationSelectionReference.js";

afterEach(() => {
  vi.unstubAllGlobals();
  setHoveredConversationAnnotation(null);
});

let seq = 0;
const msg = (
  text: string,
  over: Partial<MessageSelectionReference> = {},
): MessageSelectionReference => ({
  id: `id-${++seq}`,
  sourceSessionId: "s1",
  sourceRowId: 1,
  contentType: "assistant",
  text,
  ...over,
});
const md = (text: string, over: Record<string, unknown> = {}) =>
  ({
    id: `md-${++seq}`,
    contentType: "markdown" as const,
    sourceKey: "doc1",
    sourceTitle: "Doc",
    text,
    ...over,
  }) as ConversationSelectionReference;

describe("reference creation and dedupe keys", () => {
  it("creates references with unique ids without mutating input shape", () => {
    const a = createConversationSelectionReference({
      sourceSessionId: "s",
      sourceRowId: 1,
      contentType: "user",
      text: "hi",
    });
    const b = createConversationSelectionReference({
      sourceSessionId: "s",
      sourceRowId: 1,
      contentType: "user",
      text: "hi",
    });
    expect(a.id).not.toBe(b.id);
    expect(a).toMatchObject({ text: "hi", contentType: "user" });
  });
  it("keys message refs by session/row/type/text and markdown by sourceKey/text", () => {
    expect(getConversationSelectionDedupeKey(msg("x"))).toBe(
      getConversationSelectionDedupeKey(msg("x", { sourceRowId: 1 })),
    );
    expect(getConversationSelectionDedupeKey(msg("x"))).not.toBe(
      getConversationSelectionDedupeKey(msg("y")),
    );
    expect(getConversationSelectionDedupeKey(msg("x"))).not.toBe(
      getConversationSelectionDedupeKey(msg("x", { contentType: "tool" })),
    );
    expect(getConversationSelectionDedupeKey(md("x"))).toBe(
      getConversationSelectionDedupeKey(md("x")),
    );
    expect(getConversationSelectionDedupeKey(md("x"))).not.toBe(
      getConversationSelectionDedupeKey(md("x", { sourceKey: "doc2" })),
    );
  });
});

describe("appendConversationSelectionReference limits", () => {
  it("appends a fresh reference immutably", () => {
    const cur: ConversationSelectionReference[] = [];
    const r = appendConversationSelectionReference(cur, msg("a"));
    expect(r.ok && !r.duplicate && r.references).toHaveLength(1);
    expect(cur).toEqual([]);
  });
  it("rejects a single text over the max as 'single' before duplicate checks", () => {
    const big = msg("x".repeat(CONVERSATION_SELECTION_MAX_TEXT_LENGTH + 1));
    expect(appendConversationSelectionReference([], big)).toEqual({ ok: false, reason: "single" });
    const atMax = msg("x".repeat(CONVERSATION_SELECTION_MAX_TEXT_LENGTH));
    expect(appendConversationSelectionReference([], atMax).ok).toBe(true);
  });
  it("treats duplicates: no-comment and same-comment keep identity, new comment updates in place", () => {
    const first = msg("quote", { comment: "orig" });
    const cur = [first];
    const noComment = appendConversationSelectionReference(cur, msg("quote"));
    expect(noComment).toMatchObject({ ok: true, duplicate: true });
    if (noComment.ok) expect(noComment.references).toBe(cur);
    const sameComment = appendConversationSelectionReference(
      cur,
      msg("quote", { comment: "orig" }),
    );
    if (sameComment.ok) expect(sameComment.references).toBe(cur);
    const newComment = appendConversationSelectionReference(
      cur,
      msg("quote", { comment: "better" }),
    );
    expect(newComment).toMatchObject({ ok: true, duplicate: true });
    if (newComment.ok) {
      expect(newComment.references[0]?.comment).toBe("better");
      expect(newComment.references[0]?.id).toBe(first.id);
      expect(cur[0]?.comment).toBe("orig");
    }
  });
  it("enforces count then total-length limits", () => {
    const full = Array.from({ length: CONVERSATION_SELECTION_MAX_COUNT }, (_, i) => msg(`t${i}`));
    expect(appendConversationSelectionReference(full, msg("extra"))).toEqual({
      ok: false,
      reason: "count",
    });
    // duplicate still allowed at capacity
    expect(appendConversationSelectionReference(full, msg("t0")).ok).toBe(true);
    const two = [msg("x".repeat(8000)), msg("y".repeat(8000))];
    expect(appendConversationSelectionReference(two, msg("z"))).toEqual({
      ok: false,
      reason: "total",
    });
  });
});

describe("scope storage and limit reasons", () => {
  it("separates session and draft scopes, clears on empty, and notifies asynchronously", async () => {
    const listener = vi.fn();
    const unsub = subscribeConversationSelectionReferenceScopes(listener);
    const ref = msg("scoped");
    setConversationSelectionReferenceScope("sA", "ws1", [ref]);
    expect(getConversationSelectionReferenceScope("sA", "ws1")).toEqual([ref]);
    expect(getConversationSelectionReferenceScope(null, "ws1", "draft1")).toEqual([]);
    setConversationSelectionReferenceScope(null, "ws1", [ref], "draft1");
    expect(getConversationSelectionReferenceScope(null, "ws1", "draft1")).toEqual([ref]);
    expect(getConversationSelectionReferenceScope(null, "ws1")).toEqual([]);
    await Promise.resolve();
    await Promise.resolve();
    expect(listener).toHaveBeenCalled();
    listener.mockClear();
    setConversationSelectionReferenceScope("sA", "ws1", []);
    expect(getConversationSelectionReferenceScope("sA", "ws1")).toEqual([]);
    await Promise.resolve();
    await Promise.resolve();
    expect(listener).toHaveBeenCalled();
    unsub();
    listener.mockClear();
    setConversationSelectionReferenceScope("sA", "ws1", [ref]);
    await Promise.resolve();
    await Promise.resolve();
    expect(listener).not.toHaveBeenCalled();
    setConversationSelectionReferenceScope("sA", "ws1", []);
  });
  it("records and clears limit reasons through dispatch", () => {
    const events: Array<CustomEvent<{ result: unknown }>> = [];
    vi.stubGlobal("window", {
      dispatchEvent: (e: Event) => {
        events.push(e as CustomEvent<{ result: unknown }>);
        return true;
      },
    });
    const big = msg("x".repeat(CONVERSATION_SELECTION_MAX_TEXT_LENGTH + 1));
    const res = dispatchConversationSelectionAdd({
      targetSessionId: "sLim",
      workspaceKey: "wsLim",
      reference: big,
    });
    expect(res).toEqual({ ok: false, reason: "single" });
    expect(getConversationSelectionReferenceLimitReason("sLim", "wsLim")).toBe("single");
    expect(getConversationSelectionReferenceScope("sLim", "wsLim")).toEqual([]);
    expect(events).toHaveLength(1);
    expect(isConversationSelectionAddEvent(events[0]!)).toBe(true);
    expect(events[0]!.detail.result).toEqual({ ok: false, reason: "single" });
    clearConversationSelectionReferenceLimitReason("sLim", "wsLim");
    expect(getConversationSelectionReferenceLimitReason("sLim", "wsLim")).toBeNull();
    // successful dispatch stores and clears any stale reason
    const ok = dispatchConversationSelectionAdd({
      targetSessionId: "sLim",
      workspaceKey: "wsLim",
      reference: msg("fine"),
    });
    expect(ok.ok).toBe(true);
    expect(getConversationSelectionReferenceScope("sLim", "wsLim")).toHaveLength(1);
    expect(getConversationSelectionReferenceLimitReason("sLim", "wsLim")).toBeNull();
    expect(getConversationSelectionAddEventName()).toBe("zcode:conversation-selection-add");
    expect(isConversationSelectionAddEvent(new Event(getConversationSelectionAddEventName()))).toBe(
      false,
    );
    setConversationSelectionReferenceScope("sLim", "wsLim", []);
  });
});

describe("remove and restore in scope", () => {
  it("removes returning the original index and restores at that index", () => {
    const a = msg("a");
    const b = msg("b");
    const c = msg("c");
    setConversationSelectionReferenceScope("sR", "wsR", [a, b, c]);
    const removed = removeConversationSelectionReferenceFromScope("sR", "wsR", b.id);
    expect(removed).toEqual({ reference: b, index: 1 });
    expect(getConversationSelectionReferenceScope("sR", "wsR").map((r) => r.text)).toEqual([
      "a",
      "c",
    ]);
    expect(removeConversationSelectionReferenceFromScope("sR", "wsR", "missing")).toBeNull();
    expect(restoreConversationSelectionReferenceInScope("sR", "wsR", removed!)).toBe(true);
    expect(getConversationSelectionReferenceScope("sR", "wsR").map((r) => r.text)).toEqual([
      "a",
      "b",
      "c",
    ]);
    setConversationSelectionReferenceScope("sR", "wsR", []);
  });
  it("restore merges the comment when the same text was re-added meanwhile, and refuses over-limit", () => {
    const orig = msg("quote", { comment: "orig comment" });
    setConversationSelectionReferenceScope("sR2", "wsR2", [orig]);
    const removed = removeConversationSelectionReferenceFromScope("sR2", "wsR2", orig.id)!;
    // user re-selects same text without comment meanwhile
    setConversationSelectionReferenceScope("sR2", "wsR2", [msg("quote")]);
    expect(restoreConversationSelectionReferenceInScope("sR2", "wsR2", removed)).toBe(true);
    const cur = getConversationSelectionReferenceScope("sR2", "wsR2");
    expect(cur).toHaveLength(1);
    expect(cur[0]?.comment).toBe("orig comment");
    // over total length: restoring a big ref into a near-full scope fails without mutation
    const target = msg("z");
    setConversationSelectionReferenceScope("sR3", "wsR3", [
      msg("x".repeat(8000)),
      msg("y".repeat(8000)),
    ]);
    expect(
      restoreConversationSelectionReferenceInScope("sR3", "wsR3", { reference: target, index: 0 }),
    ).toBe(false);
    expect(getConversationSelectionReferenceScope("sR3", "wsR3")).toHaveLength(2);
    setConversationSelectionReferenceScope("sR2", "wsR2", []);
    setConversationSelectionReferenceScope("sR3", "wsR3", []);
  });
});

describe("retainSelectionCommentsWithLiveSource", () => {
  it("drops commented refs whose row vanished from the loaded window only", () => {
    const keep = msg("k", { sourceRowId: 5, comment: "c" });
    const gone = msg("g", { sourceRowId: 7, comment: "c" });
    const noComment = msg("n", { sourceRowId: 9 });
    const otherSession = msg("o", { sourceRowId: 7, sourceSessionId: "other", comment: "c" });
    const oldPage = msg("old", { sourceRowId: 1, comment: "c" });
    const markdown = md("m", { comment: "c" });
    const refs = [
      keep,
      gone,
      noComment,
      otherSession,
      oldPage,
      markdown,
    ] as ConversationSelectionReference[];
    const out = retainSelectionCommentsWithLiveSource(refs, "s1", {
      window: [{ rowId: 5 }, { rowId: 6 }, { rowId: 8 }],
      firstRowId: 5,
    });
    expect(out.map((r) => r.text)).toEqual(["k", "n", "o", "old", "m"]);
  });
  it("keeps everything for an ambiguous empty window and returns same array when unchanged", () => {
    const refs = [msg("g", { sourceRowId: 7, comment: "c" })];
    expect(retainSelectionCommentsWithLiveSource(refs, "s1", { window: [], firstRowId: 3 })).toBe(
      refs,
    );
    const live = [msg("k", { sourceRowId: 5, comment: "c" })];
    expect(
      retainSelectionCommentsWithLiveSource(live, "s1", { window: [{ rowId: 5 }], firstRowId: 5 }),
    ).toBe(live);
    // whole branch rewound: empty window with no first row drops commented refs of this session
    const out = retainSelectionCommentsWithLiveSource(refs, "s1", { window: [], firstRowId: null });
    expect(out).toEqual([]);
  });
});

describe("parsePromptConversationSelections", () => {
  it("round-trips the userselect block keeping path/comment/agent and stripping the block", () => {
    const built = buildPromptWithConversationSelections("look here", [
      { text: "quoted", path: "/ws/a.ts", comment: "why", agent: "explore" },
    ]);
    const parsed = parsePromptConversationSelections(built);
    expect(parsed.visibleContent).toBe("look here");
    expect(parsed.references).toEqual([
      { path: "/ws/a.ts", text: "quoted", agent: "explore", comment: "why" },
    ]);
  });
  it("returns empty references for plain text and invalid blocks without touching content", () => {
    expect(parsePromptConversationSelections("plain")).toEqual({
      visibleContent: "plain",
      references: [],
    });
    const badJson = "hi\n\n# userselect:\n```userselect\n{bad\n```";
    expect(parsePromptConversationSelections(badJson)).toEqual({
      visibleContent: badJson,
      references: [],
    });
    const badItem = 'hi\n\n# userselect:\n```userselect\n[{"nope":1}]\n```';
    expect(parsePromptConversationSelections(badItem).references).toEqual([]);
    const extraKey = 'hi\n\n# userselect:\n```userselect\n[{"text":"x","bogus":1}]\n```';
    expect(parsePromptConversationSelections(extraKey).references).toEqual([]);
    const blankPath = 'hi\n\n# userselect:\n```userselect\n[{"text":"x","path":"  "}]\n```';
    expect(parsePromptConversationSelections(blankPath).references).toEqual([]);
  });
  it("parses the legacy zcode-conversation-selections block with full references", () => {
    const ref = msg("legacy", { comment: "lc" });
    const block = `hi\n\n# Conversation selections:\n\`\`\`zcode-conversation-selections\n${JSON.stringify([ref])}\n\`\`\``;
    const parsed = parsePromptConversationSelections(block);
    expect(parsed.visibleContent).toBe("hi");
    expect(parsed.references).toEqual([ref]);
  });
});

describe("isConversationSelectionReference", () => {
  it("validates message and markdown reference shapes", () => {
    expect(isConversationSelectionReference(msg("x"))).toBe(true);
    expect(isConversationSelectionReference(md("x"))).toBe(true);
    expect(isConversationSelectionReference({ ...msg("x"), sourceRowId: "1" })).toBe(false);
    expect(isConversationSelectionReference({ ...msg("x"), contentType: "bogus" })).toBe(false);
    expect(isConversationSelectionReference({ contentType: "markdown", id: "i", text: "t" })).toBe(
      false,
    );
    expect(isConversationSelectionReference(null)).toBe(false);
    expect(isConversationSelectionReference("str")).toBe(false);
  });
});

describe("sent selections and hover sync", () => {
  it("records only anchored message refs, dedupes by id and caps at 32", () => {
    const anchored = msg("a", { anchor: { regionIndex: 0, start: 0, end: 1 } });
    const unanchored = msg("b");
    const markdownRef = md("m");
    recordSentConversationSelections("sSent", "wsSent", [anchored, unanchored, markdownRef]);
    expect(getSentConversationSelections("sSent", "wsSent")).toEqual([anchored]);
    expect(getSentConversationSelections("other", "wsSent")).toEqual([]);
    const replacement = msg("a2", {
      id: anchored.id,
      anchor: { regionIndex: 0, start: 0, end: 2 },
    });
    recordSentConversationSelections("sSent", "wsSent", [replacement]);
    expect(getSentConversationSelections("sSent", "wsSent")).toEqual([replacement]);
    const many = Array.from({ length: 40 }, (_, i) =>
      msg(`t${i}`, { anchor: { regionIndex: 0, start: i, end: i + 1 } }),
    );
    recordSentConversationSelections("sSent2", "wsSent", many);
    expect(getSentConversationSelections("sSent2", "wsSent")).toHaveLength(32);
    expect(getSentConversationSelections("sSent2", "wsSent")[0]?.text).toBe("t8");
  });
  it("syncs hovered annotation id to subscribers with immediate replay", () => {
    const seen: Array<string | null> = [];
    const unsub = subscribeHoveredConversationAnnotation((id) => seen.push(id));
    expect(seen).toEqual([null]);
    setHoveredConversationAnnotation("x1");
    setHoveredConversationAnnotation("x1"); // no-op, no duplicate notification
    setHoveredConversationAnnotation(null);
    expect(seen).toEqual([null, "x1", null]);
    unsub();
    setHoveredConversationAnnotation("y");
    expect(seen).toEqual([null, "x1", null]);
  });
});
