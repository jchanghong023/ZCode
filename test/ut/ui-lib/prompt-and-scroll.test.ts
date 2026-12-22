import { afterEach, describe, expect, it, vi } from "bun:test";
import {
  appendPromptHistoryEntry,
  MAX_PROMPT_HISTORY,
  navigatePromptHistory,
} from "../../../packages/ui/src/lib/promptHistory.js";
import {
  getPromptHistoryStorageKey,
  persistPromptHistoryEntries,
  readPromptHistoryEntries,
} from "../../../packages/ui/src/lib/promptHistoryStorage.js";
import {
  extractActivePromptInputTrigger,
  filterPromptInputSuggestions,
  getActivePromptInputTokenTailLength,
  getBestPromptInputSuggestionIndex,
  getPromptInputTokenTail,
  getPromptInputTriggerSignature,
  type PromptInputSuggestionItem,
} from "../../../packages/ui/src/lib/promptInputTriggers.js";
import { resolveChatPlaceholderKey } from "../../../packages/ui/src/lib/chatPlaceholder.js";
import {
  formatCommandShortcutLabel,
  isAppleKeyboardPlatform,
} from "../../../packages/ui/src/lib/keyboardShortcuts.js";
import { isImeComposingKeyEvent } from "../../../packages/ui/src/lib/imeComposition.js";
import {
  resolveChatEnterShortcut,
  resolveChatEnterSubmits,
} from "../../../packages/ui/src/lib/mobileTextInput.js";
import {
  isCoarseTouchDevice,
  shouldRestoreChatInputFocusAfterPickerClose,
} from "../../../packages/ui/src/lib/pickerFocus.js";
import { shouldSlashPanelProcessUpdate } from "../../../packages/ui/src/lib/slashPanelUpdateFilter.js";
import { HISTORY_NAVIGATION_UPDATE_TAG } from "../../../packages/ui/src/lib/editorUpdateTags.js";
import {
  buildChatSessionScrollMemoryKey,
  CHAT_SESSION_SCROLL_MEMORY_MAX_ENTRIES,
  readChatSessionScrollMemoryState,
  resolveChatSessionScrollRestoreTop,
  saveChatSessionScrollMemoryState,
} from "../../../packages/ui/src/lib/chatSessionScrollMemory.js";
import {
  activatePaneTab,
  closePaneTab,
  reorderPaneTab,
  selectPaneTab,
  type PaneTabsState,
} from "../../../packages/ui/src/lib/workspaceSidePane.js";
import {
  guardConversationSelectionCandidate,
  hasExcludedConversationSelectionEndpoint,
} from "../../../packages/ui/src/lib/conversationSelectionGuard.js";
import { CONVERSATION_SELECTION_MAX_TEXT_LENGTH } from "../../../packages/ui/src/lib/conversationSelectionReference.js";
import { remoteAgentServiceGeneration } from "../../../packages/ui/src/lib/remoteAgentServiceGeneration.js";

afterEach(() => vi.unstubAllGlobals());

describe("prompt history entries", () => {
  it("trims, skips blanks and consecutive duplicates, keeps non-consecutive repeats", () => {
    expect(appendPromptHistoryEntry([], "  hello ")).toEqual(["hello"]);
    expect(appendPromptHistoryEntry(["hello"], "hello")).toEqual(["hello"]);
    expect(appendPromptHistoryEntry(["hello"], "  hello  ")).toEqual(["hello"]);
    expect(appendPromptHistoryEntry(["a", "b"], "a")).toEqual(["a", "b", "a"]);
    expect(appendPromptHistoryEntry(["a"], "   ")).toEqual(["a"]);
    // original array untouched
    const src = ["a"];
    appendPromptHistoryEntry(src, "b");
    expect(src).toEqual(["a"]);
  });
  it("caps at the limit (default 30, explicit, minimum 1)", () => {
    const many = Array.from({ length: 35 }, (_, i) => `e${i}`);
    expect(appendPromptHistoryEntry(many, "new")).toHaveLength(MAX_PROMPT_HISTORY);
    expect(appendPromptHistoryEntry(many, "new").at(-1)).toBe("new");
    expect(appendPromptHistoryEntry(["a", "b", "c"], "d", 2)).toEqual(["c", "d"]);
    expect(appendPromptHistoryEntry(["a"], "b", 0)).toEqual(["b"]);
    expect(appendPromptHistoryEntry(["a"], "b", 2.9)).toEqual(["a", "b"]);
  });
  it("navigates up/down with clamping and exit-at-bottom semantics", () => {
    const entries = ["one", "two", "three"];
    expect(navigatePromptHistory(entries, null, "up")).toEqual({
      nextIndex: 2,
      nextValue: "three",
      shouldHandle: true,
    });
    expect(navigatePromptHistory(entries, 2, "up")).toEqual({
      nextIndex: 1,
      nextValue: "two",
      shouldHandle: true,
    });
    expect(navigatePromptHistory(entries, 0, "up")).toEqual({
      nextIndex: 0,
      nextValue: "one",
      shouldHandle: true,
    });
    expect(navigatePromptHistory(entries, 0, "down")).toEqual({
      nextIndex: 1,
      nextValue: "two",
      shouldHandle: true,
    });
    expect(navigatePromptHistory(entries, 2, "down")).toEqual({
      nextIndex: null,
      nextValue: "",
      shouldHandle: true,
    });
    expect(navigatePromptHistory(entries, null, "down")).toEqual({
      nextIndex: 2,
      nextValue: "three",
      shouldHandle: true,
    });
    expect(navigatePromptHistory([], 3, "up")).toEqual({
      nextIndex: 3,
      nextValue: "",
      shouldHandle: false,
    });
    expect(navigatePromptHistory([], null, "down")).toEqual({
      nextIndex: null,
      nextValue: "",
      shouldHandle: false,
    });
  });
});

describe("prompt history storage", () => {
  const storage = () => {
    const m = new Map<string, string>();
    return {
      getItem: (k: string) => m.get(k) ?? null,
      setItem: (k: string, v: string) => void m.set(k, v),
      map: m,
    };
  };
  it("round-trips normalised entries under the workspace key", () => {
    const s = storage();
    persistPromptHistoryEntries("/ws", ["  a ", "", "b", 42 as never], s);
    expect(s.map.get(getPromptHistoryStorageKey("/ws"))).toBe(JSON.stringify(["a", "b"]));
    expect(readPromptHistoryEntries("/ws", s)).toEqual(["a", "b"]);
  });
  it("caps stored entries to the newest MAX and trims on read", () => {
    const s = storage();
    const many = Array.from({ length: 40 }, (_, i) => ` e${i} `);
    persistPromptHistoryEntries("/ws", many, s);
    const read = readPromptHistoryEntries("/ws", s);
    expect(read).toHaveLength(MAX_PROMPT_HISTORY);
    expect(read[0]).toBe("e10");
  });
  it("returns [] for missing, corrupt, non-array or throwing storage and never throws on write", () => {
    expect(readPromptHistoryEntries("/ws", storage())).toEqual([]);
    const corrupt = { getItem: () => "{not json", setItem: () => {} };
    expect(readPromptHistoryEntries("/ws", corrupt)).toEqual([]);
    expect(
      readPromptHistoryEntries("/ws", {
        getItem: () => JSON.stringify({ a: 1 }),
        setItem: () => {},
      }),
    ).toEqual([]);
    expect(
      readPromptHistoryEntries("/ws", {
        getItem: () => {
          throw new Error("x");
        },
        setItem: () => {},
      }),
    ).toEqual([]);
    expect(readPromptHistoryEntries("/ws", null)).toEqual([]);
    expect(() =>
      persistPromptHistoryEntries("/ws", ["a"], {
        getItem: () => null,
        setItem: () => {
          throw new Error("quota");
        },
      }),
    ).not.toThrow();
    expect(() => persistPromptHistoryEntries("/ws", ["a"], null)).not.toThrow();
  });
});

const item = (
  id: string,
  over: Partial<PromptInputSuggestionItem> = {},
): PromptInputSuggestionItem => ({
  id,
  trigger: "/",
  value: id,
  label: id,
  description: `${id} description`,
  ...over,
});

describe("prompt input triggers", () => {
  it("extracts triggers at start/after space and normalises fullwidth yen to $", () => {
    expect(extractActivePromptInputTrigger("hello /he")).toEqual({ trigger: "/", query: "he" });
    expect(extractActivePromptInputTrigger("/")).toEqual({ trigger: "/", query: "" });
    expect(extractActivePromptInputTrigger("run ¥sk")).toEqual({ trigger: "$", query: "sk" });
    expect(extractActivePromptInputTrigger("run ￥sk")).toEqual({ trigger: "$", query: "sk" });
    expect(extractActivePromptInputTrigger("see @src/a.ts")).toEqual({
      trigger: "@",
      query: "src/a.ts",
    });
    expect(extractActivePromptInputTrigger("plain text")).toBeNull();
    expect(extractActivePromptInputTrigger("a/b")).toBeNull();
    expect(getPromptInputTriggerSignature({ trigger: "/", query: "he" })).toBe("/:he");
    expect(getPromptInputTriggerSignature(null)).toBeNull();
  });
  it("allows @ adjacent to han text but rejects email-shaped domains only there", () => {
    expect(extractActivePromptInputTrigger("联系@张三")).toEqual({ trigger: "@", query: "张三" });
    expect(extractActivePromptInputTrigger("联系邮箱@example.com")).toBeNull();
    expect(extractActivePromptInputTrigger("看看，@foo.bar")).toEqual({
      trigger: "@",
      query: "foo.bar",
    });
    expect(extractActivePromptInputTrigger("mail @foo.bar")).toEqual({
      trigger: "@",
      query: "foo.bar",
    });
  });
  it("token tails respect trigger boundaries (@ keeps slashes)", () => {
    expect(getPromptInputTokenTail("@", "src/a.ts rest")).toBe("src/a.ts");
    expect(getPromptInputTokenTail("/", "goal rest")).toBe("goal");
    expect(getPromptInputTokenTail("#", "tag,next")).toBe("tag,next");
    expect(getPromptInputTokenTail("/", "goal/next")).toBe("goal");
    expect(getPromptInputTokenTail("/", "")).toBe("");
  });
  it("tail length only covers the untyped candidate suffix and is 0 for empty query", () => {
    const trig = { trigger: "/" as const, query: "go" };
    expect(getActivePromptInputTokenTailLength(trig, "al done", ["/goal"])).toBe(2);
    expect(getActivePromptInputTokenTailLength(trig, "xyz", ["/goal"])).toBe(0);
    expect(getActivePromptInputTokenTailLength({ trigger: "/", query: "" }, "al", ["/goal"])).toBe(
      0,
    );
    expect(getActivePromptInputTokenTailLength(trig, "al", [])).toBe(0);
    expect(getActivePromptInputTokenTailLength(trig, "al", "goal")).toBe(2);
    expect(getActivePromptInputTokenTailLength(trig, "alps", ["/goal"])).toBe(2);
  });
  it("filters suggestions by fuzzy score order and handles null/empty queries", () => {
    const s = [
      item("alpha"),
      item("beta"),
      item("alphabet"),
      item("gamma", { description: "alpha inside" }),
    ];
    expect(filterPromptInputSuggestions(s, null)).toEqual([]);
    expect(filterPromptInputSuggestions(s, "")).toBe(s);
    expect(filterPromptInputSuggestions(s, "zzz")).toEqual([]);
    const ranked = filterPromptInputSuggestions(s, "alp").map((x) => x.id);
    expect(ranked[0]).toBe("alpha");
    expect(ranked).toContain("alphabet");
    // subsequence (non-contiguous) still matches
    expect(filterPromptInputSuggestions([item("help")], "hl").map((x) => x.id)).toEqual(["help"]);
    // keyword-only match works
    expect(
      filterPromptInputSuggestions([item("x", { keywords: ["deploy"] })], "dep").map((x) => x.id),
    ).toEqual(["x"]);
    expect(getBestPromptInputSuggestionIndex(s, "bet")).toBe(1);
    expect(getBestPromptInputSuggestionIndex(s, "")).toBe(0);
    expect(getBestPromptInputSuggestionIndex(s, null)).toBe(0);
    expect(getBestPromptInputSuggestionIndex(s, "nomatch")).toBe(0);
    expect(getBestPromptInputSuggestionIndex([], "a")).toBe(0);
  });
});

describe("placeholder, shortcuts, ime and enter behaviour", () => {
  it("resolves placeholder keys by processing/history state", () => {
    expect(resolveChatPlaceholderKey({ hasHistoryMessages: false, isTaskProcessing: true })).toBe(
      "chat.placeholder.followUpQueue",
    );
    expect(resolveChatPlaceholderKey({ hasHistoryMessages: true, isTaskProcessing: true })).toBe(
      "chat.placeholder.followUpQueue",
    );
    expect(resolveChatPlaceholderKey({ hasHistoryMessages: false, isTaskProcessing: false })).toBe(
      "chat.placeholder.newTask",
    );
    expect(resolveChatPlaceholderKey({ hasHistoryMessages: true, isTaskProcessing: false })).toBe(
      "chat.placeholder.followUpAsk",
    );
  });
  it("detects apple platforms from platform or user agent", () => {
    expect(isAppleKeyboardPlatform({ platform: "MacIntel" })).toBe(true);
    expect(isAppleKeyboardPlatform({ platform: "iPhone" })).toBe(true);
    expect(isAppleKeyboardPlatform({ platform: "Win32", userAgent: "Mozilla Macintosh" })).toBe(
      true,
    );
    expect(isAppleKeyboardPlatform({ platform: "Win32", userAgent: "Windows NT" })).toBe(false);
    expect(isAppleKeyboardPlatform({})).toBe(false);
  });
  it("formats command shortcuts per platform", () => {
    expect(formatCommandShortcutLabel("k", { platform: "MacIntel" })).toBe("⌘ K");
    expect(formatCommandShortcutLabel("k", { platform: "Win32" })).toBe("Ctrl+K");
    expect(formatCommandShortcutLabel("[", { platform: "MacIntel" })).toBe("⌘ [");
    expect(formatCommandShortcutLabel("enter", { platform: "Win32" })).toBe("Ctrl+ENTER");
  });
  it("detects IME composition from any of the three signals", () => {
    expect(isImeComposingKeyEvent({ isComposing: true })).toBe(true);
    expect(isImeComposingKeyEvent({ compositionActive: true })).toBe(true);
    expect(isImeComposingKeyEvent({ nativeEvent: { isComposing: true } })).toBe(true);
    expect(isImeComposingKeyEvent({})).toBe(false);
    expect(
      isImeComposingKeyEvent({ isComposing: false, nativeEvent: { isComposing: false } }),
    ).toBe(false);
  });
  it("maps enter preferences and picker focus restore", () => {
    expect(resolveChatEnterSubmits({ preferEnterNewline: true })).toBe(false);
    expect(resolveChatEnterSubmits({ preferEnterNewline: false })).toBe(true);
    expect(resolveChatEnterShortcut({ enterSubmits: true })).toBe("Enter");
    expect(resolveChatEnterShortcut({ enterSubmits: false })).toBeUndefined();
    expect(shouldRestoreChatInputFocusAfterPickerClose({ isCoarseTouchDevice: true })).toBe(false);
    expect(shouldRestoreChatInputFocusAfterPickerClose({ isCoarseTouchDevice: false })).toBe(true);
    expect(isCoarseTouchDevice()).toBe(false);
  });
  it("slash panel skips only history-navigation updates", () => {
    expect(shouldSlashPanelProcessUpdate(new Set([HISTORY_NAVIGATION_UPDATE_TAG]))).toBe(false);
    expect(shouldSlashPanelProcessUpdate(new Set(["zcode-programmatic"]))).toBe(true);
    expect(shouldSlashPanelProcessUpdate(new Set())).toBe(true);
  });
});

describe("chat session scroll memory", () => {
  const base = { scrollTop: 10, scrollHeight: 1000, clientHeight: 200, updatedAt: 1 };
  it("builds scoped keys preferring identity/session over task", () => {
    expect(buildChatSessionScrollMemoryKey({ workspacePath: "/ws", sessionId: "s1" })).toBe(
      "/ws::session:s1",
    );
    expect(
      buildChatSessionScrollMemoryKey({
        workspacePath: "/ws",
        workspaceIdentity: " id ",
        paneId: "p1",
        sessionId: "s1",
      }),
    ).toBe("id::pane:p1::session:s1");
    expect(buildChatSessionScrollMemoryKey({ workspacePath: "/ws", taskId: "t1" })).toBe(
      "/ws::task:t1",
    );
    expect(buildChatSessionScrollMemoryKey({ workspacePath: "/ws" })).toBeNull();
    expect(buildChatSessionScrollMemoryKey({ workspacePath: "  ", sessionId: "s1" })).toBeNull();
    expect(
      buildChatSessionScrollMemoryKey({ workspacePath: "/ws", sessionId: " ", taskId: " t1 " }),
    ).toBe("/ws::task:t1");
  });
  it("round-trips states, ignores null keys and clamps restore position", () => {
    const key = buildChatSessionScrollMemoryKey({ workspacePath: "/ws-scroll", sessionId: "s9" })!;
    saveChatSessionScrollMemoryState(key, base);
    expect(readChatSessionScrollMemoryState(key)).toEqual(base);
    expect(readChatSessionScrollMemoryState("nope")).toBeNull();
    expect(readChatSessionScrollMemoryState(null)).toBeNull();
    expect(() => saveChatSessionScrollMemoryState(null, base)).not.toThrow();
    expect(
      resolveChatSessionScrollRestoreTop(
        { scrollTop: 5000 },
        { clientHeight: 200, scrollHeight: 1000 },
      ),
    ).toBe(800);
    expect(
      resolveChatSessionScrollRestoreTop(
        { scrollTop: -5 },
        { clientHeight: 200, scrollHeight: 1000 },
      ),
    ).toBe(0);
    expect(
      resolveChatSessionScrollRestoreTop(
        { scrollTop: 100 },
        { clientHeight: 2000, scrollHeight: 1000 },
      ),
    ).toBe(0);
  });
  it("evicts beyond the max entry count", () => {
    const first = buildChatSessionScrollMemoryKey({
      workspacePath: "/ws-evict",
      sessionId: "first",
    })!;
    saveChatSessionScrollMemoryState(first, base);
    for (let i = 0; i < CHAT_SESSION_SCROLL_MEMORY_MAX_ENTRIES + 5; i += 1) {
      saveChatSessionScrollMemoryState(`/fill-${i}`, base);
    }
    // newest entries must survive eviction of the oldest
    expect(
      readChatSessionScrollMemoryState(`/fill-${CHAT_SESSION_SCROLL_MEMORY_MAX_ENTRIES + 4}`),
    ).toEqual(base);
  });
});

describe("pane tabs model", () => {
  type Tab = { id: string; label?: string };
  const state: PaneTabsState<Tab> = {
    tabs: [{ id: "a" }, { id: "b" }, { id: "c" }],
    activeTabId: "b",
  };
  it("activates, appends and replaces in place", () => {
    expect(activatePaneTab(null, { id: "x" })).toEqual({ tabs: [{ id: "x" }], activeTabId: "x" });
    expect(activatePaneTab(state, { id: "d" }).tabs.map((t) => t.id)).toEqual(["a", "b", "c", "d"]);
    const replaced = activatePaneTab(state, { id: "b", label: "B2" });
    expect(replaced.tabs[1]).toEqual({ id: "b", label: "B2" });
    expect(replaced.activeTabId).toBe("b");
    expect(state.tabs[1]).toEqual({ id: "b" });
  });
  it("closes with neighbour activation, last-tab null and no-op identity", () => {
    expect(closePaneTab(state, "b")).toEqual({
      tabs: [{ id: "a" }, { id: "c" }],
      activeTabId: "c",
    });
    expect(closePaneTab(state, "c")?.activeTabId).toBe("b");
    expect(closePaneTab({ tabs: [{ id: "a" }], activeTabId: "a" }, "a")).toBeNull();
    expect(closePaneTab(state, "zzz")).toBe(state);
    expect(closePaneTab(null, "a")).toBeNull();
  });
  it("selects and reorders only existing distinct tabs", () => {
    expect(selectPaneTab(state, "a")?.activeTabId).toBe("a");
    expect(selectPaneTab(state, "zzz")).toBe(state);
    expect(selectPaneTab(null, "a")).toBeNull();
    expect(reorderPaneTab(state, "a", "c")?.tabs.map((t) => t.id)).toEqual(["b", "c", "a"]);
    expect(reorderPaneTab(state, "c", "a")?.tabs.map((t) => t.id)).toEqual(["c", "a", "b"]);
    expect(reorderPaneTab(state, "a", "a")).toBe(state);
    expect(reorderPaneTab(state, "a", "zzz")).toBe(state);
    expect(reorderPaneTab(null, "a", "b")).toBeNull();
  });
});

describe("conversation selection guard", () => {
  const eligible = {
    enabled: true,
    sameRow: true,
    insideTimeline: true,
    excluded: false,
    sameSelectableRegion: true,
    supportedContent: true,
    text: "hello",
    hasLayout: true,
  };
  it("requires every precondition", () => {
    expect(guardConversationSelectionCandidate(eligible)).toBe("eligible");
    for (const patch of [
      { enabled: false },
      { sameRow: false },
      { insideTimeline: false },
      { excluded: true },
      { sameSelectableRegion: false },
      { supportedContent: false },
      { text: "" },
      { hasLayout: false },
    ]) {
      expect(guardConversationSelectionCandidate({ ...eligible, ...patch })).toBe("ineligible");
    }
  });
  it("reports single-limit only past the max text length", () => {
    expect(
      guardConversationSelectionCandidate({
        ...eligible,
        text: "x".repeat(CONVERSATION_SELECTION_MAX_TEXT_LENGTH),
      }),
    ).toBe("eligible");
    expect(
      guardConversationSelectionCandidate({
        ...eligible,
        text: "x".repeat(CONVERSATION_SELECTION_MAX_TEXT_LENGTH + 1),
      }),
    ).toBe("single-limit");
  });
  it("detects excluded endpoints via closest()", () => {
    const excludedEl = {
      closest: (sel: string) => (sel.includes("button") ? {} : null),
    } as unknown as Element;
    const plainEl = { closest: () => null } as unknown as Element;
    expect(hasExcludedConversationSelectionEndpoint(excludedEl, plainEl)).toBe(true);
    expect(hasExcludedConversationSelectionEndpoint(plainEl, excludedEl)).toBe(true);
    expect(hasExcludedConversationSelectionEndpoint(plainEl, plainEl)).toBe(false);
    expect(hasExcludedConversationSelectionEndpoint(null, undefined)).toBe(false);
  });
});

describe("remote agent service generation", () => {
  it("assigns stable monotonically increasing generations per service object", () => {
    const a = {};
    const b = {};
    const ga = remoteAgentServiceGeneration(a);
    expect(remoteAgentServiceGeneration(a)).toBe(ga);
    const gb = remoteAgentServiceGeneration(b);
    expect(gb).toBeGreaterThan(ga);
    expect(remoteAgentServiceGeneration({})).toBeGreaterThan(gb);
  });
});
