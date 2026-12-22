import { afterEach, beforeEach, describe, expect, it, vi } from "bun:test";
import {
  clearPersistedComposerDraft,
  getComposerDraftStorageKey,
} from "../../../packages/ui/src/lib/chatComposerDraftStorage.js";
import {
  acceptComposerRecentReceipt,
  captureRecentOrder,
  isSelectionInView,
  prepareComposerRecentReceipt,
  readComposerRecent,
  resolveDraftInitialModelSelection,
} from "../../../packages/ui/src/lib/composerRecent.js";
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
  resolveDraftDisplayedConfig,
  resolveDraftThoughtCurrentValue,
} from "../../../packages/ui/src/v4/composer/draftWorkspaceDefaults.js";
import { initializeNewTaskDraft } from "../../../packages/ui/src/v4/composer/newTaskDraft.js";
import type { ComposerScope } from "../../../packages/ui/src/v4/composer/composerDraftStore.js";
import type { V4ComposerDraft } from "../../../packages/ui/src/v4/composer/composerDraftStore.js";
import type { ModelSelection } from "@zcode/shared";
import type { WebModelSelectionView } from "@zcode/services";

interface MemoryLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

function memoryStorage(initial: Record<string, string> = {}): MemoryLike & {
  values: Map<string, string>;
} {
  const values = new Map(Object.entries(initial));
  return {
    values,
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => {
      values.set(key, value);
    },
    removeItem: (key) => {
      values.delete(key);
    },
  };
}

const SELECTION: ModelSelection = {
  providerId: "prov-1",
  modelId: "model-1",
  options: { reasoningLevel: "high" },
};
const SCOPE: ComposerScope = { clientNamespace: "desktop", hostId: "local", projectId: "proj-1" };

function viewWith(
  models: Array<{ providerId: string; modelId: string; levels: string[] }>,
): WebModelSelectionView {
  return {
    providers: models.map((m) => ({
      providerId: m.providerId,
      models: [
        {
          modelId: m.modelId,
          config: { optionSpecs: { reasoningLevel: { values: m.levels } } },
        },
      ],
    })),
  } as unknown as WebModelSelectionView;
}

describe("appendPromptHistoryEntry", () => {
  it("trims entries and ignores blank submissions", () => {
    expect(appendPromptHistoryEntry([], "  hello  ")).toEqual(["hello"]);
    expect(appendPromptHistoryEntry(["a"], "   ")).toEqual(["a"]);
  });

  it("only collapses consecutive duplicates, preserving A-B-A", () => {
    expect(appendPromptHistoryEntry(["a"], " a ")).toEqual(["a"]);
    expect(appendPromptHistoryEntry(["a", "b"], "a")).toEqual(["a", "b", "a"]);
  });

  it("caps at the limit (truncated, minimum 1)", () => {
    expect(appendPromptHistoryEntry(["a", "b"], "c", 2)).toEqual(["b", "c"]);
    expect(appendPromptHistoryEntry(["a", "b"], "c", 0)).toEqual(["c"]);
    expect(appendPromptHistoryEntry(["a", "b"], "c", 2.9)).toEqual(["b", "c"]);
    const many = Array.from({ length: MAX_PROMPT_HISTORY + 5 }, (_, i) => `e${i}`);
    expect(appendPromptHistoryEntry(many, "last")).toHaveLength(MAX_PROMPT_HISTORY);
  });

  it("does not mutate the input list", () => {
    const input = ["a"];
    const out = appendPromptHistoryEntry(input, "b");
    expect(input).toEqual(["a"]);
    expect(out).not.toBe(input);
  });
});

describe("navigatePromptHistory", () => {
  const entries = ["one", "two", "three"];

  it("up from no position jumps to the newest entry and clamps at the oldest", () => {
    expect(navigatePromptHistory(entries, null, "up")).toEqual({
      nextIndex: 2,
      nextValue: "three",
      shouldHandle: true,
    });
    expect(navigatePromptHistory(entries, 2, "up").nextValue).toBe("two");
    expect(navigatePromptHistory(entries, 0, "up")).toEqual({
      nextIndex: 0,
      nextValue: "one",
      shouldHandle: true,
    });
  });

  it("down walks newer, from no position lands on newest, past newest resets to draft", () => {
    expect(navigatePromptHistory(entries, 0, "down").nextValue).toBe("two");
    expect(navigatePromptHistory(entries, null, "down")).toEqual({
      nextIndex: 2,
      nextValue: "three",
      shouldHandle: true,
    });
    expect(navigatePromptHistory(entries, 2, "down")).toEqual({
      nextIndex: null,
      nextValue: "",
      shouldHandle: true,
    });
  });

  it("empty history never handles the key", () => {
    expect(navigatePromptHistory([], null, "up")).toEqual({
      nextIndex: null,
      nextValue: "",
      shouldHandle: false,
    });
    expect(navigatePromptHistory([], 3, "down").shouldHandle).toBe(false);
  });
});

describe("prompt history storage", () => {
  it("read normalizes: drops non-strings/blanks, trims, keeps the newest 30", () => {
    const storage = memoryStorage({
      [getPromptHistoryStorageKey("ws")]: JSON.stringify([123, " a ", "", null, "b"]),
    });
    expect(readPromptHistoryEntries("ws", storage)).toEqual(["a", "b"]);

    const many = Array.from({ length: 40 }, (_, i) => `e${i}`);
    const storage2 = memoryStorage({
      [getPromptHistoryStorageKey("ws")]: JSON.stringify(many),
    });
    const read = readPromptHistoryEntries("ws", storage2);
    expect(read).toHaveLength(MAX_PROMPT_HISTORY);
    expect(read[0]).toBe("e10");
  });

  it("corrupt or non-array payloads and throwing storage read as empty", () => {
    expect(
      readPromptHistoryEntries("ws", memoryStorage({ [getPromptHistoryStorageKey("ws")]: "{no" })),
    ).toEqual([]);
    expect(
      readPromptHistoryEntries(
        "ws",
        memoryStorage({ [getPromptHistoryStorageKey("ws")]: '{"a":1}' }),
      ),
    ).toEqual([]);
    const throwing: MemoryLike = {
      getItem() {
        throw new Error("denied");
      },
      setItem() {},
      removeItem() {},
    };
    expect(readPromptHistoryEntries("ws", throwing)).toEqual([]);
    expect(readPromptHistoryEntries("ws", null)).toEqual([]);
  });

  it("persist normalizes and swallows quota failures", () => {
    const storage = memoryStorage();
    persistPromptHistoryEntries("ws", [" a ", "", "b"], storage);
    expect(JSON.parse(storage.values.get(getPromptHistoryStorageKey("ws")) ?? "null")).toEqual([
      "a",
      "b",
    ]);

    const quota: MemoryLike = {
      getItem: () => null,
      setItem() {
        throw new Error("quota");
      },
      removeItem() {},
    };
    expect(() => persistPromptHistoryEntries("ws", ["x"], quota)).not.toThrow();
  });
});

describe("legacy composer draft janitor (chatComposerDraftStorage)", () => {
  function seed(storage: ReturnType<typeof memoryStorage>, scopes: Record<string, unknown>) {
    storage.setItem(getComposerDraftStorageKey("ws"), JSON.stringify({ version: 1, scopes }));
  }

  it("key encodes identity, blank identity falls back to path", () => {
    expect(getComposerDraftStorageKey("my ws", "  ")).toBe("zcode-chat-composer-drafts:v1:my%20ws");
    expect(getComposerDraftStorageKey("path", " id-1 ")).toBe("zcode-chat-composer-drafts:v1:id-1");
  });

  it("removing one scope rewrites the rest; removing the last deletes the key", () => {
    const storage = memoryStorage();
    seed(storage, { t1: { text: "a" }, t2: { text: "b" } });
    clearPersistedComposerDraft("ws", "t1", undefined, storage);
    const remaining = JSON.parse(storage.getItem(getComposerDraftStorageKey("ws")) ?? "{}");
    expect(Object.keys(remaining.scopes)).toEqual(["t2"]);
    clearPersistedComposerDraft("ws", "t2", undefined, storage);
    expect(storage.getItem(getComposerDraftStorageKey("ws"))).toBeNull();
  });

  it("null task id targets the root draft scope only", () => {
    const storage = memoryStorage();
    seed(storage, { __draft__: { text: "root" }, t1: { text: "b" } });
    clearPersistedComposerDraft("ws", null, undefined, storage);
    const remaining = JSON.parse(storage.getItem(getComposerDraftStorageKey("ws")) ?? "{}");
    expect(Object.keys(remaining.scopes)).toEqual(["t1"]);
  });

  it("corrupt payloads and array scopes are removed as residue", () => {
    const storage = memoryStorage({
      [getComposerDraftStorageKey("ws")]: "not json at all",
    });
    clearPersistedComposerDraft("ws", "t1", undefined, storage);
    expect(storage.getItem(getComposerDraftStorageKey("ws"))).toBeNull();

    storage.setItem(
      getComposerDraftStorageKey("ws"),
      JSON.stringify({ version: 1, scopes: [1, 2] }),
    );
    clearPersistedComposerDraft("ws", "t1", undefined, storage);
    expect(storage.getItem(getComposerDraftStorageKey("ws"))).toBeNull();
  });

  it("a denied read never removes or overwrites another session's draft", () => {
    const storage = memoryStorage();
    seed(storage, { t1: { text: "a" }, t2: { text: "b" } });
    const key = getComposerDraftStorageKey("ws");
    const saved = storage.getItem(key);
    clearPersistedComposerDraft("ws", "t1", undefined, {
      ...storage,
      getItem() {
        throw new Error("denied");
      },
    });
    expect(storage.getItem(key)).toBe(saved);
    clearPersistedComposerDraft("ws", "t1", undefined, storage);
    expect(JSON.parse(storage.getItem(key)!).scopes).toEqual({ t2: { text: "b" } });
  });

  it("a failing rewrite leaves the original payload intact", () => {
    const storage = memoryStorage();
    seed(storage, { t1: { text: "a" }, t2: { text: "b" } });
    const failing: MemoryLike = {
      getItem: (k) => storage.getItem(k),
      setItem() {
        throw new Error("quota");
      },
      removeItem: (k) => storage.removeItem(k),
    };
    expect(() => clearPersistedComposerDraft("ws", "t1", undefined, failing)).not.toThrow();
    const raw = JSON.parse(storage.getItem(getComposerDraftStorageKey("ws")) ?? "{}");
    expect(Object.keys(raw.scopes).sort()).toEqual(["t1", "t2"]);
  });
});

describe("readComposerRecent leaf-wise healing", () => {
  function seedRecent(storage: ReturnType<typeof memoryStorage>, record: unknown) {
    // 通过真实接纳路径无法写任意坏数据，直接以 v2 scope key 落盘原始记录。
    storage.setItem(
      "zcode-composer-recent:v2:" +
        JSON.stringify([SCOPE.clientNamespace, SCOPE.hostId, SCOPE.projectId]),
      JSON.stringify(record),
    );
  }

  it("reads selection and mode independently", () => {
    const storage = memoryStorage();
    seedRecent(storage, { modelSelection: SELECTION, mode: "plan" });
    expect(readComposerRecent("ws", undefined, storage, SCOPE)).toEqual({
      modelSelection: SELECTION,
      mode: "plan",
    });

    seedRecent(storage, { modelSelection: { providerId: "p" }, mode: "yolo" });
    expect(readComposerRecent("ws", undefined, storage, SCOPE)).toEqual({ mode: "yolo" });

    seedRecent(storage, { modelSelection: SELECTION, mode: "bogus" });
    expect(readComposerRecent("ws", undefined, storage, SCOPE)).toEqual({
      modelSelection: SELECTION,
    });
  });

  it("legacy bare selection record still reads (pre-record format)", () => {
    const storage = memoryStorage({
      "zcode-model-selection-recent-v1:ws": JSON.stringify(SELECTION),
    });
    expect(readComposerRecent("ws", undefined, storage)).toEqual({ modelSelection: SELECTION });
  });

  it("highspeed-card provider selection is healed away, mode survives", () => {
    const storage = memoryStorage();
    seedRecent(storage, {
      modelSelection: { providerId: "account:zai-highspeed-card", modelId: "m" },
      mode: "build",
    });
    expect(readComposerRecent("ws", undefined, storage, SCOPE)).toEqual({ mode: "build" });
  });

  it("corrupt, array, missing and throwing storage all read as null", () => {
    const storage = memoryStorage();
    storage.setItem(
      "zcode-composer-recent:v2:" +
        JSON.stringify([SCOPE.clientNamespace, SCOPE.hostId, SCOPE.projectId]),
      "{broken",
    );
    expect(readComposerRecent("ws", undefined, storage, SCOPE)).toBeNull();
    storage.setItem(
      "zcode-composer-recent:v2:" +
        JSON.stringify([SCOPE.clientNamespace, SCOPE.hostId, SCOPE.projectId]),
      "[1,2]",
    );
    expect(readComposerRecent("ws", undefined, storage, SCOPE)).toBeNull();
    expect(readComposerRecent("nowhere", undefined, memoryStorage(), SCOPE)).toBeNull();
    expect(readComposerRecent("ws", undefined, null, SCOPE)).toBeNull();
  });
});

describe("composer recent receipts ordering", () => {
  function receipt(order: number, mode: string, withSelection = true) {
    return {
      scope: { ...SCOPE },
      ...(withSelection ? { selection: { modelSelection: SELECTION, mode } } : { mode }),
      order,
    } as never;
  }

  it("captureRecentOrder is strictly monotonic", () => {
    const a = captureRecentOrder();
    const b = captureRecentOrder();
    expect(b).toBeGreaterThan(a);
  });

  it("prepare deep-copies scope and selection", () => {
    const selection: ModelSelection = {
      providerId: "p",
      modelId: "m",
      options: { reasoningLevel: "low" },
    };
    const prepared = prepareComposerRecentReceipt(SCOPE, {
      modelSelection: selection,
      mode: "build",
    });
    selection.options!.reasoningLevel = "high";
    expect(prepared.selection.modelSelection.options?.reasoningLevel).toBe("low");
    expect(prepared.order).toBeGreaterThan(0);
  });

  it("accepting writes selection+mode; a stale receipt cannot roll them back", () => {
    const storage = memoryStorage();
    expect(acceptComposerRecentReceipt(receipt(10, "build"), storage)).toBe(true);
    expect(readComposerRecent("ws", undefined, storage, SCOPE)).toEqual({
      modelSelection: SELECTION,
      mode: "build",
    });
    // 旧回执（更小 order）到达：返回 true，但不改存储。
    expect(acceptComposerRecentReceipt(receipt(9, "yolo"), storage)).toBe(true);
    expect(readComposerRecent("ws", undefined, storage, SCOPE)?.mode).toBe("build");
  });

  it("mode-only receipts advance mode/modeOrder without touching selection", () => {
    const storage = memoryStorage();
    acceptComposerRecentReceipt(receipt(10, "build"), storage);
    // 更早的 mode-only 回执不能撤销较新的授权。
    acceptComposerRecentReceipt(receipt(5, "yolo", false), storage);
    expect(readComposerRecent("ws", undefined, storage, SCOPE)?.mode).toBe("build");
    // 更新的 mode-only 回执推进权限，保留模型选择。
    acceptComposerRecentReceipt(receipt(11, "yolo", false), storage);
    expect(readComposerRecent("ws", undefined, storage, SCOPE)).toEqual({
      modelSelection: SELECTION,
      mode: "yolo",
    });
  });

  it("invalid selection/mode receipts are acknowledged without writing", () => {
    const storage = memoryStorage();
    const badSelection = {
      scope: { ...SCOPE },
      selection: { modelSelection: { providerId: "", modelId: "m" }, mode: "build" },
      order: 20,
    } as never;
    expect(acceptComposerRecentReceipt(badSelection, storage)).toBe(true);
    expect(readComposerRecent("ws", undefined, storage, SCOPE)).toBeNull();

    const highspeed = {
      scope: { ...SCOPE },
      selection: {
        modelSelection: { providerId: "account:bigmodel-highspeed-card", modelId: "m" },
        mode: "build",
      },
      order: 21,
    } as never;
    expect(acceptComposerRecentReceipt(highspeed, storage)).toBe(true);
    expect(readComposerRecent("ws", undefined, storage, SCOPE)).toBeNull();

    expect(acceptComposerRecentReceipt(receipt(22, "bogus"), storage)).toBe(true);
    expect(readComposerRecent("ws", undefined, storage, SCOPE)).toBeNull();
  });

  it("storage failure reports false so the caller keeps its recovery clue", () => {
    const failing: MemoryLike = {
      getItem: () => null,
      setItem() {
        throw new Error("quota");
      },
      removeItem() {},
    };
    expect(acceptComposerRecentReceipt(receipt(30, "build"), failing)).toBe(false);
    expect(acceptComposerRecentReceipt(receipt(30, "build"), null)).toBe(false);
  });
});

describe("draft model selection resolution", () => {
  const view = viewWith([{ providerId: "prov-1", modelId: "model-1", levels: ["low", "high"] }]);

  it("no view yet preserves the stored intent untouched", () => {
    expect(resolveDraftInitialModelSelection(null, SELECTION)).toEqual({
      selection: SELECTION,
      invalidated: false,
    });
    expect(resolveDraftInitialModelSelection(null, null)).toEqual({
      selection: null,
      invalidated: false,
    });
  });

  it("valid recent selection passes through; stale reasoning keeps identity only", () => {
    expect(resolveDraftInitialModelSelection(view, SELECTION)).toEqual({
      selection: SELECTION,
      invalidated: false,
    });
    const staleReasoning: ModelSelection = {
      providerId: "prov-1",
      modelId: "model-1",
      options: { reasoningLevel: "ultra" },
    };
    expect(resolveDraftInitialModelSelection(view, staleReasoning)).toEqual({
      selection: { providerId: "prov-1", modelId: "model-1" },
      invalidated: true,
    });
    const noReasoning: ModelSelection = { providerId: "prov-1", modelId: "model-1" };
    expect(resolveDraftInitialModelSelection(view, noReasoning)).toEqual({
      selection: { providerId: "prov-1", modelId: "model-1" },
      invalidated: true,
    });
  });

  it("unknown model invalidates the whole selection", () => {
    expect(
      resolveDraftInitialModelSelection(view, { providerId: "prov-1", modelId: "gone" }),
    ).toEqual({ selection: null, invalidated: true });
  });

  it("without recent, an in-view preferred selection wins, otherwise null", () => {
    const withPreferred = {
      ...view,
      preferredSelection: SELECTION,
    } as unknown as WebModelSelectionView;
    expect(resolveDraftInitialModelSelection(withPreferred, null).selection).toEqual(SELECTION);

    const badPreferred = {
      ...view,
      preferredSelection: { providerId: "prov-1", modelId: "model-1" },
    } as unknown as WebModelSelectionView;
    expect(resolveDraftInitialModelSelection(badPreferred, null)).toEqual({
      selection: null,
      invalidated: false,
    });
  });

  it("isSelectionInView requires a supported reasoning level", () => {
    expect(isSelectionInView(view, SELECTION)).toBe(true);
    expect(isSelectionInView(view, { providerId: "prov-1", modelId: "model-1" })).toBe(false);
    expect(
      isSelectionInView(view, {
        providerId: "prov-1",
        modelId: "model-1",
        options: { reasoningLevel: "ultra" },
      }),
    ).toBe(false);
  });
});

describe("draft workspace display defaults", () => {
  it("no selection projects to null rather than borrowing an old snapshot", () => {
    expect(resolveDraftDisplayedConfig({})).toBeNull();
    expect(resolveDraftDisplayedConfig({ mode: "yolo" })).toBeNull();
  });

  it("selection projects provider/model/thought with queue+build defaults", () => {
    expect(resolveDraftDisplayedConfig({ modelSelection: SELECTION })).toEqual({
      modelSelection: SELECTION,
      provider: "prov-1",
      model: "model-1",
      thought: "high",
      thoughtLevels: [],
      followupMode: "queue",
      mode: "build",
    });
    expect(
      resolveDraftDisplayedConfig({
        modelSelection: SELECTION,
        followupMode: "guide",
        mode: "plan",
      }),
    ).toMatchObject({ followupMode: "guide", mode: "plan" });
  });

  it("thought current value is only an explicit, still-supported choice", () => {
    const levels = ["low", "high"];
    expect(resolveDraftThoughtCurrentValue({ thought: " high ", thoughtLevels: levels })).toBe(
      "high",
    );
    expect(resolveDraftThoughtCurrentValue({ thought: "ultra", thoughtLevels: levels })).toBe("");
    expect(resolveDraftThoughtCurrentValue({ thought: undefined, thoughtLevels: levels })).toBe("");
    expect(resolveDraftThoughtCurrentValue({ thought: "  ", thoughtLevels: levels })).toBe("");
  });
});
describe("initializeNewTaskDraft", () => {
  let storage: ReturnType<typeof memoryStorage>;

  beforeEach(() => {
    storage = memoryStorage();
    vi.stubGlobal("window", { localStorage: storage });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const view = viewWith([{ providerId: "prov-1", modelId: "model-1", levels: ["high"] }]);

  function draft(partial: Partial<V4ComposerDraft> = {}): V4ComposerDraft {
    return { text: "hello", updatedAt: 1, mode: "yolo", planEnabled: true, ...partial };
  }

  it("adopts recent mode (plan becomes build) and selection, clears plan", () => {
    acceptComposerRecentReceipt(
      {
        scope: { clientNamespace: "desktop", hostId: "local", projectId: null },
        selection: { modelSelection: SELECTION, mode: "plan" },
        order: captureRecentOrder(),
      } as never,
      storage,
    );
    const scope: ComposerScope = { clientNamespace: "desktop", hostId: "local", projectId: null };
    const result = initializeNewTaskDraft(draft(), "ws", undefined, view, scope);
    expect(result.mode).toBe("build");
    expect(result.planEnabled).toBe(false);
    expect(result.modelSelection).toEqual(SELECTION);
    expect(result.text).toBe("hello");
  });

  it("without recent, defaults to build mode and no model from an empty view", () => {
    const emptyView = { providers: [] } as unknown as WebModelSelectionView;
    const result = initializeNewTaskDraft(draft(), "ws", undefined, emptyView);
    expect(result.mode).toBe("build");
    expect(result.planEnabled).toBe(false);
    expect(result.modelSelection).toBeUndefined();
  });
});
