import { afterEach, beforeEach, describe, expect, it, vi } from "bun:test";
import {
  composerDraftScopeKey,
  composerEditSessionKey,
  composerScopeKey,
  getV4ComposerDraftStorageKey,
  persistV4ComposerDraft,
  readV4ComposerDraft,
  resolveComposerScope,
  type ComposerScope,
} from "../../../packages/ui/src/v4/composer/composerDraftStore.js";

// 只替换 localStorage 端口；被测的清洗/页面草稿/scope 键逻辑全部走真实代码。
// 与 test/ut/composer-draft.test.ts 的区别：这里专测存储文件坏字段的逐项清洗与 pageOnly 隔离。
class MemoryStorage implements Storage {
  private values = new Map<string, string>();
  get length() {
    return this.values.size;
  }
  clear() {
    this.values.clear();
  }
  getItem(key: string) {
    return this.values.get(key) ?? null;
  }
  key(index: number) {
    return [...this.values.keys()][index] ?? null;
  }
  removeItem(key: string) {
    this.values.delete(key);
  }
  setItem(key: string, value: string) {
    this.values.set(key, value);
  }
}

let storage: MemoryStorage;

beforeEach(() => {
  storage = new MemoryStorage();
  vi.stubGlobal("window", { localStorage: storage });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function seedFile(scopes: Record<string, unknown>, key = getV4ComposerDraftStorageKey("ws")) {
  storage.setItem(key, JSON.stringify({ version: 1, scopes }));
}

describe("persisted draft sanitization on read", () => {
  it("cleans each bad leaf without dropping the readable draft", () => {
    seedFile({
      s1: {
        text: "hello",
        mode: "plan",
        modelSelection: {
          providerId: "p",
          modelId: "m",
          options: { reasoningLevel: "high", bogusOption: 1 },
        },
        mention: { id: "x" },
        editorStateJson: 42,
        projectId: "   ",
        updatedAt: "soon",
      },
    });
    const draft = readV4ComposerDraft("ws", undefined, "s1");
    expect(draft).toMatchObject({
      text: "hello",
      mode: "build",
      planEnabled: true,
      modelSelection: { providerId: "p", modelId: "m" },
      updatedAt: 0,
    });
    expect(draft?.mention).toBeUndefined();
    expect(draft?.editorStateJson).toBeUndefined();
    expect(draft?.projectId).toBeUndefined();
  });

  it("invalid mode and non-boolean planEnabled drop out; identity-only selection survives", () => {
    seedFile({
      s1: {
        text: "keep me",
        mode: "bogus-mode",
        planEnabled: "yes",
        modelSelection: { providerId: "p2", modelId: "m2" },
      },
    });
    const draft = readV4ComposerDraft("ws", undefined, "s1");
    expect(draft?.text).toBe("keep me");
    expect(draft?.mode).toBeUndefined();
    expect(draft?.planEnabled).toBeUndefined();
    expect(draft?.modelSelection).toEqual({ providerId: "p2", modelId: "m2" });
  });

  it("keeps a fully valid mention and explicit boolean planEnabled false", () => {
    seedFile({
      s1: {
        text: "with mention",
        mode: "build",
        planEnabled: false,
        editorStateJson: '{"root":{}}',
        mention: {
          id: "m1",
          category: "files",
          label: "a.ts",
          value: "src/a.ts",
          markdown: "[a.ts](./src/a.ts)",
        },
        updatedAt: 123,
      },
    });
    const draft = readV4ComposerDraft("ws", undefined, "s1");
    expect(draft?.mention?.id).toBe("m1");
    expect(draft?.planEnabled).toBe(false);
    expect(draft?.editorStateJson).toBe('{"root":{}}');
    expect(draft?.updatedAt).toBe(123);
  });

  it("whitespace-only and text-less records read as no draft", () => {
    seedFile({
      blank: { text: "   " },
      textless: { mode: "build" },
      notRecord: "just a string",
    });
    expect(readV4ComposerDraft("ws", undefined, "blank")).toBeNull();
    expect(readV4ComposerDraft("ws", undefined, "textless")).toBeNull();
    expect(readV4ComposerDraft("ws", undefined, "notRecord")).toBeNull();
  });

  it("a wrong-version file reads as empty and is not erased by reading", () => {
    const key = getV4ComposerDraftStorageKey("ws");
    storage.setItem(key, JSON.stringify({ version: 2, scopes: { s1: { text: "x" } } }));
    expect(readV4ComposerDraft("ws", undefined, "s1")).toBeNull();
    expect(storage.getItem(key)).toContain('"version":2');
  });

  it("plan mode without planEnabled derives planEnabled true; build derives false", () => {
    seedFile({
      p: { text: "plan draft", mode: "plan" },
      b: { text: "build draft", mode: "build" },
    });
    expect(readV4ComposerDraft("ws", undefined, "p")?.planEnabled).toBe(true);
    expect(readV4ComposerDraft("ws", undefined, "b")?.planEnabled).toBe(false);
  });
});

describe("pageOnly drafts stay in-page", () => {
  it("never touch storage and strip project intent", () => {
    const ok = persistV4ComposerDraft(
      "ws",
      undefined,
      "sess-1",
      { text: "page only", projectId: "proj-9", mode: "build" },
      undefined,
      true,
    );
    expect(ok).toBe(true);
    expect(storage.length).toBe(0);
    const pageDraft = readV4ComposerDraft("ws", undefined, "sess-1", undefined, true);
    expect(pageDraft?.text).toBe("page only");
    expect(pageDraft?.projectId).toBeUndefined();
    // 普通（持久化）读取看不到页面草稿。
    expect(readV4ComposerDraft("ws", undefined, "sess-1")).toBeNull();
  });

  it("page drafts are isolated per scope and workspace", () => {
    persistV4ComposerDraft("ws", undefined, "a", { text: "A" }, undefined, true);
    persistV4ComposerDraft("ws", undefined, "b", { text: "B" }, undefined, true);
    persistV4ComposerDraft("other", undefined, "a", { text: "A-other-ws" }, undefined, true);
    expect(readV4ComposerDraft("ws", undefined, "a", undefined, true)?.text).toBe("A");
    expect(readV4ComposerDraft("ws", undefined, "b", undefined, true)?.text).toBe("B");
    expect(readV4ComposerDraft("other", undefined, "a", undefined, true)?.text).toBe("A-other-ws");
  });
});

describe("scope key derivation", () => {
  it("desktop edit-session key is workspace NUL session; other clients are JSON tuples", () => {
    expect(composerEditSessionKey("ws", "s1")).toBe("ws\0s1");
    expect(composerDraftScopeKey("ws", "s1")).toBe("ws\0s1");
    expect(composerDraftScopeKey("ws", "s1", "web")).toBe(JSON.stringify(["web", "ws", "s1"]));
    expect(composerDraftScopeKey("ws", "s1", "desktop")).toBe("ws\0s1");
  });

  it("composerScopeKey is the stable JSON tuple of namespace/host/project", () => {
    const scope: ComposerScope = { clientNamespace: "web", hostId: "host-7", projectId: null };
    expect(composerScopeKey(scope)).toBe('["web","host-7",null]');
  });

  it("resolveComposerScope defaults to local host and null project", () => {
    expect(resolveComposerScope(undefined)).toEqual({
      clientNamespace: "desktop",
      hostId: "local",
      projectId: null,
    });
    expect(resolveComposerScope("proj-2", undefined, "web")).toEqual({
      clientNamespace: "web",
      hostId: "local",
      projectId: "proj-2",
    });
  });

  it("storage keys differ per client namespace and encode the workspace", () => {
    const desktopKey = getV4ComposerDraftStorageKey("my ws");
    const webKey = getV4ComposerDraftStorageKey("my ws", undefined, "web");
    expect(desktopKey).toBe("zcode-v4-composer-drafts:v1:my%20ws");
    expect(webKey).not.toBe(desktopKey);
    expect(webKey.startsWith("zcode-v4-composer-drafts:v1:")).toBe(true);
    expect(decodeURIComponent(webKey.slice("zcode-v4-composer-drafts:v1:".length))).toContain(
      "my ws",
    );
  });

  it("identity wins over path when present and non-blank", () => {
    expect(getV4ComposerDraftStorageKey("display/path", "stable-id")).toBe(
      "zcode-v4-composer-drafts:v1:stable-id",
    );
    expect(getV4ComposerDraftStorageKey("display/path", "   ")).toContain("display%2Fpath");
  });
});
