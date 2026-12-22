import { beforeEach, describe, expect, it, vi } from "bun:test";
import type { ZCodePromptAttachment } from "@zcode/shared";
import type { WebModelSelectionView } from "@zcode/services";
import {
  createComposerSubmissionConfig,
  resolveSessionModelUnavailable,
  SESSION_MODEL_UNAVAILABLE_ERROR_CODE,
  SESSION_REASONING_UNAVAILABLE_ERROR_CODE,
} from "../../../packages/ui/src/v4/composer/composerSubmissionConfig.js";
import {
  countComposerPromptContexts,
  parseComposerPromptContexts,
  serializeComposerPromptContexts,
} from "../../../packages/ui/src/v4/composer/composerPromptContexts.js";
import {
  remapUnsettledComposerSubmission,
  subscribeComposerSubmissionSettled,
  trackUnsettledComposerSubmission,
  type UnsettledComposerSubmission,
} from "../../../packages/ui/src/v4/composer/composerSubmissionSettlement.js";
import { uploadComposerAttachment } from "../../../packages/ui/src/v4/composer/attachmentUpload.js";
import {
  composerInteractionState,
  isPrimaryFollowupModifierPressed,
  resolveAppFollowupMode,
  resolveFollowupModifierTooltip,
  resolveOppositeFollowupDelivery,
  shouldEnableModifiedEnterSubmit,
} from "../../../packages/ui/src/v4/composer/followupModeSettings.js";
import type { ModelSelectionState } from "../../../packages/ui/src/hooks/useModelSelectionView.js";
import type { PendingCommandRegistry } from "../../../packages/ui/src/v4/pendingCommandRegistry.js";
import type { PptxElementReference } from "../../../packages/ui/src/lib/pptxElementReference.js";

function viewWith(levels: string[]): WebModelSelectionView {
  return {
    providers: [
      {
        providerId: "prov-1",
        models: [
          {
            modelId: "model-1",
            config: { optionSpecs: { reasoningLevel: { values: levels } } },
          },
        ],
      },
    ],
  } as unknown as WebModelSelectionView;
}

const VALID_SELECTION = {
  providerId: "prov-1",
  modelId: "model-1",
  options: { reasoningLevel: "high" },
};

describe("createComposerSubmissionConfig", () => {
  const view = viewWith(["low", "high"]);

  it("freezes an exact copy of the submission-time intent; plan becomes build+planEnabled", () => {
    const composer = {
      mode: "plan",
      modelSelection: { ...VALID_SELECTION, options: { reasoningLevel: "high" } },
    };
    const config = createComposerSubmissionConfig(composer, view);
    expect(config).toEqual({
      mode: "build",
      planEnabled: true,
      modelSelection: VALID_SELECTION,
    });
    expect(Object.isFrozen(config)).toBe(true);
    expect(Object.isFrozen(config?.modelSelection)).toBe(true);
    expect(Object.isFrozen(config?.modelSelection.options)).toBe(true);
    // 提交后切模不能改写已冻结的请求。
    composer.modelSelection.providerId = "mutated";
    expect(config?.modelSelection.providerId).toBe("prov-1");
  });

  it("explicit planEnabled wins over the mode-derived default", () => {
    const config = createComposerSubmissionConfig(
      { mode: "build", planEnabled: true, modelSelection: VALID_SELECTION },
      view,
    );
    expect(config).toMatchObject({ mode: "build", planEnabled: true });
    const plain = createComposerSubmissionConfig(
      { mode: "build", modelSelection: VALID_SELECTION },
      view,
    );
    expect(plain?.planEnabled).toBe(false);
  });

  it("returns null for missing composer, mode, selection, model or reasoning", () => {
    expect(createComposerSubmissionConfig(null, view)).toBeNull();
    expect(createComposerSubmissionConfig(undefined, view)).toBeNull();
    expect(createComposerSubmissionConfig({ modelSelection: VALID_SELECTION }, view)).toBeNull();
    expect(
      createComposerSubmissionConfig({ mode: "bogus", modelSelection: VALID_SELECTION }, view),
    ).toBeNull();
    expect(createComposerSubmissionConfig({ mode: "build" }, view)).toBeNull();
    expect(
      createComposerSubmissionConfig(
        {
          mode: "build",
          modelSelection: {
            providerId: "prov-1",
            modelId: "gone",
            options: { reasoningLevel: "high" },
          },
        },
        view,
      ),
    ).toBeNull();
    // 无 reasoningLevel 的选择不可执行。
    expect(
      createComposerSubmissionConfig(
        { mode: "build", modelSelection: { providerId: "prov-1", modelId: "model-1" } },
        view,
      ),
    ).toBeNull();
    // reasoning 已失效同样不可执行。
    expect(
      createComposerSubmissionConfig(
        {
          mode: "build",
          modelSelection: {
            providerId: "prov-1",
            modelId: "model-1",
            options: { reasoningLevel: "ultra" },
          },
        },
        view,
      ),
    ).toBeNull();
    expect(
      createComposerSubmissionConfig({ mode: "build", modelSelection: VALID_SELECTION }, null),
    ).toBeNull();
  });
});

describe("resolveSessionModelUnavailable", () => {
  function readyState(selectionIssue?: string): ModelSelectionState {
    return { status: "ready", view: { selectionIssue } } as unknown as ModelSelectionState;
  }
  const selection = { providerId: "prov-1", modelId: "model-1" };

  it("model-missing issues produce the model-unavailable error keyed by issue+selection", () => {
    const result = resolveSessionModelUnavailable({
      sessionId: "s1",
      modelSelection: selection,
      modelSelectionState: readyState("provider-not-found"),
    });
    expect(result?.key).toBe("provider-not-found:prov-1/model-1");
    expect(result?.error.code).toBe(SESSION_MODEL_UNAVAILABLE_ERROR_CODE);
    expect(result?.error.message).toContain("provider-not-found");
  });

  it("reasoning issues get their own actionable error code", () => {
    for (const issue of ["reasoning-level-missing", "reasoning-level-not-supported"] as const) {
      const result = resolveSessionModelUnavailable({
        sessionId: "s1",
        modelSelection: selection,
        modelSelectionState: readyState(issue),
      });
      expect(result?.error.code).toBe(SESSION_REASONING_UNAVAILABLE_ERROR_CODE);
      expect(result?.key).toBe(`${issue}:prov-1/model-1`);
    }
  });

  it("same issue for a different selection is a different dismissal key", () => {
    const a = resolveSessionModelUnavailable({
      sessionId: "s1",
      modelSelection: selection,
      modelSelectionState: readyState("model-not-found"),
    });
    const b = resolveSessionModelUnavailable({
      sessionId: "s2",
      modelSelection: { providerId: "prov-1", modelId: "model-2" },
      modelSelectionState: readyState("model-not-found"),
    });
    expect(a?.key).not.toBe(b?.key);
  });

  it("drafts, unready views, healthy and unrelated issues stay silent", () => {
    const base = { sessionId: "s1", modelSelection: selection };
    expect(
      resolveSessionModelUnavailable({
        ...base,
        sessionId: null,
        modelSelectionState: readyState("provider-not-found"),
      }),
    ).toBeNull();
    expect(
      resolveSessionModelUnavailable({
        ...base,
        modelSelection: undefined,
        modelSelectionState: readyState("provider-not-found"),
      }),
    ).toBeNull();
    expect(
      resolveSessionModelUnavailable({
        ...base,
        modelSelectionState: { status: "loading" } as ModelSelectionState,
      }),
    ).toBeNull();
    expect(
      resolveSessionModelUnavailable({ ...base, modelSelectionState: readyState(undefined) }),
    ).toBeNull();
    expect(
      resolveSessionModelUnavailable({
        ...base,
        modelSelectionState: readyState("selection-missing"),
      }),
    ).toBeNull();
  });
});

describe("composer prompt contexts serialize/parse", () => {
  const pptxRef: PptxElementReference = {
    id: "el-1",
    workspacePath: "/ws",
    sourcePath: "/ws/deck.pptx",
    sourceTitle: "Deck",
    sourceFingerprint: `sha256:${"a".repeat(64)}`,
    capturedAt: 1700000000000,
    slideIndex: 0,
    slidePart: "ppt/slides/slide1.xml",
    nodeId: "node-1",
    nodeName: "Title",
    nodeType: "shape",
    bounds: { x: 0, y: 0, width: 100, height: 40 },
    zIndex: 1,
    comment: "make it shorter",
  };

  it("round-trips selections and pptx elements, stripping both blocks from visible text", () => {
    const serialized = serializeComposerPromptContexts("look at this", {
      conversationSelections: [{ text: "quoted text", path: "src/a.ts" }],
      pptxElements: [pptxRef],
    });
    // 顺序固定：选区块在前，pptx 块在后。
    expect(serialized.indexOf("userselect")).toBeLessThan(
      serialized.indexOf("Presentation element"),
    );

    const parsed = parseComposerPromptContexts(serialized, { workspacePath: "/ws" });
    expect(parsed.visibleContent).toBe("look at this");
    expect(parsed.conversationSelections).toHaveLength(1);
    expect(parsed.conversationSelections[0]).toMatchObject({
      text: "quoted text",
      path: "src/a.ts",
    });
    expect(parsed.pptxElements).toHaveLength(1);
    expect(parsed.pptxElements[0]?.id).toBe("el-1");
  });

  it("empty contexts serialize to the trimmed text and parse back unchanged", () => {
    expect(
      serializeComposerPromptContexts("  just text  ", {
        conversationSelections: [],
        pptxElements: [],
      }),
    ).toBe("just text");
    const parsed = parseComposerPromptContexts("plain prompt", { workspacePath: "/ws" });
    expect(parsed).toMatchObject({ visibleContent: "plain prompt" });
    expect(parsed.conversationSelections).toEqual([]);
    expect(parsed.pptxElements).toEqual([]);
    expect(parsed.codeComments).toEqual([]);
    expect(parsed.webElements).toEqual([]);
  });

  it("counts every optional context bucket", () => {
    expect(
      countComposerPromptContexts({
        codeComments: [{}],
        conversationSelections: [{}, {}],
        webElements: [{}],
        pptxElements: [],
      }),
    ).toBe(4);
    expect(countComposerPromptContexts({ conversationSelections: [], pptxElements: [{}] })).toBe(1);
  });
});

describe("uploadComposerAttachment mapping", () => {
  const put = vi.fn(async () => ({ ref: "artifact://att-1" }) as never);

  beforeEach(() => {
    put.mockClear();
  });

  function attachment(partial: Record<string, unknown>): ZCodePromptAttachment {
    return {
      kind: "image",
      filename: "a.png",
      mimeType: "image/png",
      ...partial,
    } as unknown as ZCodePromptAttachment;
  }

  it("localPath short-circuits upload and keeps declared size/source", async () => {
    const ref = await uploadComposerAttachment(put as never, "sess", {
      kind: "file",
      filename: "doc.pdf",
      mimeType: "application/pdf",
      localPath: "/tmp/doc.pdf",
      sizeBytes: 4096,
      sourceKind: "document",
      messageCount: 3,
    } as never);
    expect(ref).toEqual<unknown>({
      sourceKind: "document",
      messageCount: 3,
      ref: "/tmp/doc.pdf",
      fileName: "doc.pdf",
      mime: "application/pdf",
      bytes: 4096,
    });
    expect(put).not.toHaveBeenCalled();
  });

  it("localPath without sizeBytes reports zero bytes; non-file kinds drop source fields", async () => {
    const ref = await uploadComposerAttachment(
      put as never,
      "sess",
      attachment({ localPath: "/x.png", sourceKind: "document", messageCount: 9 }),
    );
    expect(ref?.bytes).toBe(0);
    expect(ref).not.toHaveProperty("sourceKind");
  });

  it("dataBase64 goes through put and computes bytes from padding", async () => {
    const options = { signal: undefined } as never;
    const ref = await uploadComposerAttachment(
      put as never,
      "sess-9",
      attachment({ dataBase64: "aGVsbG8=" }),
      options,
    );
    expect(put).toHaveBeenCalledWith(
      { sessionId: "sess-9", fileName: "a.png", mime: "image/png", dataBase64: "aGVsbG8=" },
      options,
    );
    expect(ref).toMatchObject({ ref: "artifact://att-1", bytes: 5 });
  });

  it("textContent is utf8-base64 encoded; empty text still uploads as empty", async () => {
    const text = "héllo";
    await uploadComposerAttachment(put as never, "s", attachment({ textContent: text }));
    const expected = Buffer.from(text, "utf8").toString("base64");
    expect(put).toHaveBeenLastCalledWith(
      expect.objectContaining({ dataBase64: expected }),
      undefined,
    );
    const ref = await uploadComposerAttachment(put as never, "s", attachment({ textContent: "" }));
    expect(ref?.bytes).toBe(0);
  });

  it("content-less attachments are dropped without calling put", async () => {
    expect(await uploadComposerAttachment(put as never, "s", attachment({}))).toBeNull();
    expect(put).not.toHaveBeenCalled();
  });

  it("put failures propagate to the caller", async () => {
    put.mockRejectedValueOnce(new Error("channel down"));
    await expect(
      uploadComposerAttachment(put as never, "s", attachment({ dataBase64: "AA==" })),
    ).rejects.toThrow("channel down");
  });
});

describe("unsettled submission settlement ledger", () => {
  type Listener = (
    resolution: "accepted" | "duplicate" | "authoritative" | "failed" | "discarded",
  ) => void;

  class FakeRegistry {
    private listeners = new Map<string, Listener>();
    subscribeResolution(commandId: string, listener: Listener) {
      this.listeners.set(commandId, listener);
      return () => {
        if (this.listeners.get(commandId) === listener) this.listeners.delete(commandId);
      };
    }
    emit(commandId: string, resolution: Listener extends (r: infer R) => void ? R : never) {
      this.listeners.get(commandId)?.(resolution);
    }
    has(commandId: string) {
      return this.listeners.has(commandId);
    }
  }

  function registry(): PendingCommandRegistry {
    return new FakeRegistry() as unknown as PendingCommandRegistry;
  }
  function emit(reg: PendingCommandRegistry, id: string, resolution: Parameters<Listener>[0]) {
    (reg as unknown as FakeRegistry).emit(id, resolution);
  }

  const submission = (commandId: string): UnsettledComposerSubmission => ({
    commandId,
    text: "draft body",
    attachmentIds: ["att-1"],
  });

  it("delivers an in-flight accepted command to the mounted composer exactly once", () => {
    const reg = registry();
    const onAccepted = vi.fn();
    trackUnsettledComposerSubmission(reg, "scope-a", submission("cmd-a"), onAccepted);
    const seen: UnsettledComposerSubmission[] = [];
    const unsub = subscribeComposerSubmissionSettled("scope-a", (s) => seen.push(s));
    emit(reg, "cmd-a", "accepted");
    expect(onAccepted).toHaveBeenCalledTimes(1);
    expect(seen).toEqual([submission("cmd-a")]);

    // 结算已消费：迟到订阅者不再收到。
    const late: UnsettledComposerSubmission[] = [];
    subscribeComposerSubmissionSettled("scope-a", (s) => late.push(s));
    expect(late).toEqual([]);
    unsub();
  });

  it("a command settled before remount is delivered on subscribe", () => {
    const reg = registry();
    const onAccepted = vi.fn();
    trackUnsettledComposerSubmission(reg, "scope-b", submission("cmd-b"), onAccepted);
    emit(reg, "cmd-b", "duplicate");
    expect(onAccepted).toHaveBeenCalledTimes(1);
    const seen: UnsettledComposerSubmission[] = [];
    subscribeComposerSubmissionSettled("scope-b", (s) => seen.push(s));
    expect(seen).toEqual([submission("cmd-b")]);
  });

  it.each(["failed", "discarded"] as const)(
    "%s resolution drops the entry without onAccepted",
    (resolution) => {
      const reg = registry();
      const onAccepted = vi.fn();
      const scope = `scope-${resolution}`;
      trackUnsettledComposerSubmission(reg, scope, submission(`cmd-${resolution}`), onAccepted);
      emit(reg, `cmd-${resolution}`, resolution);
      expect(onAccepted).not.toHaveBeenCalled();
      const seen: UnsettledComposerSubmission[] = [];
      subscribeComposerSubmissionSettled(scope, (s) => seen.push(s));
      expect(seen).toEqual([]);
    },
  );

  it("re-tracking a scope replaces the older unsettled command", () => {
    const reg = registry();
    const first = vi.fn();
    const second = vi.fn();
    trackUnsettledComposerSubmission(reg, "scope-r", submission("cmd-old"), first);
    trackUnsettledComposerSubmission(reg, "scope-r", submission("cmd-new"), second);
    const seen: UnsettledComposerSubmission[] = [];
    subscribeComposerSubmissionSettled("scope-r", (s) => seen.push(s));
    emit(reg, "cmd-old", "accepted");
    expect(first).not.toHaveBeenCalled();
    expect(seen).toEqual([]);
    emit(reg, "cmd-new", "authoritative");
    expect(second).toHaveBeenCalledTimes(1);
    expect(seen).toEqual([submission("cmd-new")]);
  });

  it("remap moves the ledger entry to the promoted scope", () => {
    const reg = registry();
    trackUnsettledComposerSubmission(reg, "scope-draft", submission("cmd-promo"));
    const draftSeen: UnsettledComposerSubmission[] = [];
    subscribeComposerSubmissionSettled("scope-draft", (s) => draftSeen.push(s));
    remapUnsettledComposerSubmission("scope-draft", "scope-session");
    remapUnsettledComposerSubmission("scope-session", "scope-session");
    emit(reg, "cmd-promo", "accepted");
    expect(draftSeen).toEqual([]);
    const promoted: UnsettledComposerSubmission[] = [];
    subscribeComposerSubmissionSettled("scope-session", (s) => promoted.push(s));
    expect(promoted).toEqual([submission("cmd-promo")]);
  });

  it("scopes do not cross-deliver remapped or foreign settlements", () => {
    const reg = registry();
    remapUnsettledComposerSubmission("nope-x", "nope-y");
    trackUnsettledComposerSubmission(reg, "scope-1", submission("cmd-1"));
    trackUnsettledComposerSubmission(reg, "scope-2", submission("cmd-2"));
    const seen1: string[] = [];
    const seen2: string[] = [];
    subscribeComposerSubmissionSettled("scope-1", (s) => seen1.push(s.commandId));
    subscribeComposerSubmissionSettled("scope-2", (s) => seen2.push(s.commandId));
    emit(reg, "cmd-2", "accepted");
    expect(seen1).toEqual([]);
    expect(seen2).toEqual(["cmd-2"]);
    emit(reg, "cmd-1", "accepted");
    expect(seen1).toEqual(["cmd-1"]);
  });

  it("unsubscribing a listener stops delivery but keeps the settled entry for remount", () => {
    const reg = registry();
    trackUnsettledComposerSubmission(reg, "scope-u", submission("cmd-u"));
    const seen: UnsettledComposerSubmission[] = [];
    const unsub = subscribeComposerSubmissionSettled("scope-u", (s) => seen.push(s));
    unsub();
    emit(reg, "cmd-u", "accepted");
    expect(seen).toEqual([]);
    // 无监听者时结算不清账：下一次挂载仍能认领。
    subscribeComposerSubmissionSettled("scope-u", (s) => seen.push(s));
    expect(seen).toEqual([submission("cmd-u")]);
  });
});

describe("followup mode helpers beyond the interaction matrix", () => {
  it("app followup mode resolves guide only from the guide behavior", () => {
    expect(resolveAppFollowupMode(null)).toBeNull();
    expect(resolveAppFollowupMode(undefined)).toBeNull();
    expect(resolveAppFollowupMode({ zcodeInteractionBehavior: "guide" })).toBe("guide");
    expect(resolveAppFollowupMode({ zcodeInteractionBehavior: "queue" })).toBe("queue");
    expect(resolveAppFollowupMode({} as never)).toBe("queue");
  });

  it("opposite delivery flips guide<->immediate", () => {
    expect(resolveOppositeFollowupDelivery("guide")).toBe("queue");
    expect(resolveOppositeFollowupDelivery("queue")).toBe("startNow");
  });

  it("modified-enter submit is disabled only for reject routing", () => {
    expect(shouldEnableModifiedEnterSubmit({ inputRoutingMode: "reject" })).toBe(false);
    expect(shouldEnableModifiedEnterSubmit({ inputRoutingMode: "enqueue" })).toBe(true);
    expect(shouldEnableModifiedEnterSubmit({ inputRoutingMode: "guide" })).toBe(true);
  });

  it("primary modifier is platform-specific", () => {
    expect(
      isPrimaryFollowupModifierPressed({ isApplePlatform: true, metaKey: true, ctrlKey: true }),
    ).toBe(true);
    expect(
      isPrimaryFollowupModifierPressed({ isApplePlatform: true, metaKey: false, ctrlKey: true }),
    ).toBe(false);
    expect(
      isPrimaryFollowupModifierPressed({ isApplePlatform: false, metaKey: true, ctrlKey: false }),
    ).toBe(false);
    expect(isPrimaryFollowupModifierPressed({ isApplePlatform: false, ctrlKey: true })).toBe(true);
  });

  it("tooltip only appears for sendable modifier presses and names the opposite delivery", () => {
    const base = {
      enabled: true,
      canSend: true,
      modifierPressed: true,
      followupMode: "guide" as const,
      isApplePlatform: true,
    };
    expect(resolveFollowupModifierTooltip({ ...base, enabled: false })).toBeNull();
    expect(resolveFollowupModifierTooltip({ ...base, canSend: false })).toBeNull();
    expect(resolveFollowupModifierTooltip({ ...base, modifierPressed: false })).toBeNull();
    expect(resolveFollowupModifierTooltip({ ...base, followupMode: undefined })).toBeNull();
    expect(resolveFollowupModifierTooltip(base)).toEqual({
      delivery: "queue",
      shortcut: "⌘ + Enter",
      titleId: "chat.followup.addToQueue",
    });
    expect(
      resolveFollowupModifierTooltip({ ...base, followupMode: "queue", isApplePlatform: false }),
    ).toEqual({
      delivery: "startNow",
      shortcut: "Ctrl + Enter",
      titleId: "chat.followup.sendNow",
    });
  });

  it("streamingChoice is its own interaction state", () => {
    expect(
      composerInteractionState({
        readOnly: false,
        offline: false,
        waiting: false,
        blocked: false,
        mode: "streamingChoice",
      }),
    ).toBe("streamingChoice");
  });
});
