import { describe, expect, it } from "bun:test";
import {
  createActivePromptInputTokenSnapshot,
  getActivePromptInputTokenReplacementRange,
  reconcileActivePromptInputTokenSnapshot,
  type PromptInputTextSelectionSnapshot,
} from "../../../packages/ui/src/mentions/activePromptInputToken.js";
import {
  getMentionPanelGroupOrder,
  getSessionMentionWorkspaceScope,
} from "../../../packages/ui/src/mentions/mentionPanelRouting.js";
import { normalizePromptMentionDisplayLabel } from "../../../packages/ui/src/mentions/promptMentionLabel.js";

function selectionAt(
  text: string,
  cursorOffset: number,
  nodeKey = "n1",
): PromptInputTextSelectionSnapshot {
  return {
    cursorOffset,
    nodeKey,
    text,
    textBeforeCursor: text.slice(0, cursorOffset),
  };
}

describe("createActivePromptInputTokenSnapshot", () => {
  it("extends mention tokens past the cursor to the full path tail", () => {
    const text = "hi @src/a.ts end";
    const cursor = text.indexOf("@src") + 4; // 刚输入 @src
    const snapshot = createActivePromptInputTokenSnapshot(selectionAt(text, cursor));
    expect(snapshot).toMatchObject({
      trigger: "@",
      query: "src",
      tokenStart: 3,
      tokenEnd: 12,
      tokenText: "@src/a.ts",
    });
  });

  it("does not extend slash tokens past the cursor", () => {
    const snapshot = createActivePromptInputTokenSnapshot(selectionAt("/mo rest", 3));
    expect(snapshot).toMatchObject({
      trigger: "/",
      query: "mo",
      tokenStart: 0,
      tokenEnd: 3,
      tokenText: "/mo",
    });
  });

  it("bare trigger has empty query and single-char token", () => {
    expect(createActivePromptInputTokenSnapshot(selectionAt("hi @", 4))).toMatchObject({
      trigger: "@",
      query: "",
      tokenStart: 3,
      tokenEnd: 4,
      tokenText: "@",
    });
  });

  it("returns null without an active trigger before the cursor", () => {
    expect(createActivePromptInputTokenSnapshot(selectionAt("plain text", 5))).toBeNull();
    // 触发符在光标之后不应创建快照。
    expect(createActivePromptInputTokenSnapshot(selectionAt("text @later", 4))).toBeNull();
  });

  it("editing in the middle of a Han mention keeps the whole token", () => {
    const text = "看看@浏览器继续";
    const cursor = text.indexOf("@") + 2;
    const snapshot = createActivePromptInputTokenSnapshot(selectionAt(text, cursor));
    expect(snapshot?.trigger).toBe("@");
    expect(snapshot?.tokenStart).toBe(2);
    expect(snapshot?.tokenText).toBe("@浏览器继续");
  });
});

describe("reconcileActivePromptInputTokenSnapshot", () => {
  const text = "@src/file.ts";
  const previous = createActivePromptInputTokenSnapshot(selectionAt(text, 4));
  if (!previous) throw new Error("fixture snapshot missing");

  it("pure caret moves inside an unchanged token reuse the snapshot object", () => {
    const moved = reconcileActivePromptInputTokenSnapshot(previous, selectionAt(text, 2), true);
    expect(moved).toBe(previous);
    expect(reconcileActivePromptInputTokenSnapshot(previous, selectionAt(text, 12), true)).toBe(
      previous,
    );
  });

  it("caret leaving the token closes it", () => {
    expect(
      reconcileActivePromptInputTokenSnapshot(previous, selectionAt(text, 0), true),
    ).toBeNull();
  });

  it("node change closes the token even when text matches", () => {
    expect(
      reconcileActivePromptInputTokenSnapshot(previous, selectionAt(text, 4, "other"), true),
    ).toBeNull();
  });

  it("changed token text recomputes from the new prefix", () => {
    const edited = " @src/file.ts";
    const next = reconcileActivePromptInputTokenSnapshot(previous, selectionAt(edited, 5), true);
    expect(next).not.toBe(previous);
    expect(next).toMatchObject({ tokenStart: 1, query: "src" });
  });

  it("non-selection-only updates always recompute", () => {
    const next = reconcileActivePromptInputTokenSnapshot(previous, selectionAt(text, 2), false);
    expect(next).not.toBe(previous);
    expect(next).toMatchObject({ query: "s", tokenText: "@src/file.ts" });
  });

  it("without a previous snapshot it simply creates one", () => {
    expect(reconcileActivePromptInputTokenSnapshot(null, selectionAt(text, 4), true)).toEqual(
      previous,
    );
  });
});

describe("getActivePromptInputTokenReplacementRange", () => {
  const text = "hi @src/file.ts end";
  const snapshot = createActivePromptInputTokenSnapshot(selectionAt(text, 7));
  if (!snapshot) throw new Error("fixture snapshot missing");

  it("returns the full token range while caret is inside", () => {
    expect(getActivePromptInputTokenReplacementRange(snapshot, selectionAt(text, 5))).toEqual({
      start: snapshot.tokenStart,
      end: snapshot.tokenEnd,
    });
  });

  it("rejects stale snapshots: no snapshot, wrong node, caret outside, mutated text", () => {
    expect(getActivePromptInputTokenReplacementRange(null, selectionAt(text, 5))).toBeNull();
    expect(
      getActivePromptInputTokenReplacementRange(snapshot, selectionAt(text, 5, "n2")),
    ).toBeNull();
    expect(getActivePromptInputTokenReplacementRange(snapshot, selectionAt(text, 0))).toBeNull();
    const mutated = "hi @src/other.ts end";
    expect(getActivePromptInputTokenReplacementRange(snapshot, selectionAt(mutated, 5))).toBeNull();
  });
});

describe("mention panel routing", () => {
  it.each([
    ["@", ["files", "sessions"]],
    ["#", ["sessions"]],
    ["$", ["skills"]],
    ["/", []],
    [undefined, []],
    [null, []],
  ] as const)("trigger %j -> %j", (trigger, expected) => {
    expect(getMentionPanelGroupOrder(trigger)).toEqual(expected);
  });

  it("only # widens the session workspace scope", () => {
    expect(getSessionMentionWorkspaceScope("#")).toBe("same-authority-workspaces");
    expect(getSessionMentionWorkspaceScope("@")).toBe("current-workspace");
    expect(getSessionMentionWorkspaceScope("$")).toBe("current-workspace");
    expect(getSessionMentionWorkspaceScope(undefined)).toBe("current-workspace");
  });
});

describe("normalizePromptMentionDisplayLabel", () => {
  it("strips category prefixes from display labels", () => {
    expect(normalizePromptMentionDisplayLabel("skills", "$code-review", "code-review")).toBe(
      "code-review",
    );
    expect(normalizePromptMentionDisplayLabel("sessions", "#My Chat", "sess_1")).toBe("My Chat");
    expect(normalizePromptMentionDisplayLabel("files", "@a.ts", "src/a.ts")).toBe("a.ts");
    expect(normalizePromptMentionDisplayLabel("subagents", "@agent", "agent")).toBe("agent");
    expect(normalizePromptMentionDisplayLabel("commands", "/model", "model")).toBe("/model");
  });

  it("extracts the human label from legacy markdown stored in node text", () => {
    expect(
      normalizePromptMentionDisplayLabel("skills", "[$code-review](skills/x.md)", "code-review"),
    ).toBe("code-review");
    expect(normalizePromptMentionDisplayLabel("files", "[a.ts](./src/a.ts)", "src/a.ts")).toBe(
      "a.ts",
    );
  });

  it("falls back to value when nothing readable remains", () => {
    expect(normalizePromptMentionDisplayLabel("skills", "$", "fallback")).toBe("fallback");
    expect(normalizePromptMentionDisplayLabel("files", "  ", "src/a.ts")).toBe("src/a.ts");
  });
});
