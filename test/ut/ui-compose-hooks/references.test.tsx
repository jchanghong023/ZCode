// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "bun:test";
import {
  PPTX_ELEMENT_REFERENCE_ADD_TO_CHAT_EVENT,
  type PptxElementReference,
} from "../../../packages/ui/src/lib/pptxElementReference.js";
import { usePptxElementReferences } from "../../../packages/ui/src/v4/composer/usePptxElementReferences.js";
import { useOpenPptxElementReference } from "../../../packages/ui/src/v4/composer/useOpenPptxElementReference.js";
import { useConversationSelectionReferences } from "../../../packages/ui/src/v4/composer/useConversationSelectionReferences.js";
import {
  clearConversationSelectionReferenceLimitReason,
  dispatchConversationSelectionAdd,
  getConversationSelectionReferenceLimitReason,
  getConversationSelectionReferenceScope,
  setConversationSelectionReferenceScope,
  type ConversationSelectionReference,
} from "../../../packages/ui/src/lib/conversationSelectionReference.js";
import {
  getPrimaryFollowupModifierSnapshot,
  subscribePrimaryFollowupModifier,
  usePrimaryFollowupModifier,
} from "../../../packages/ui/src/v4/composer/usePrimaryFollowupModifier.js";
import {
  useConversationDropTarget,
  type ConversationDropTargetController,
} from "../../../packages/ui/src/v4/composer/conversationDropTarget.js";
import {
  composerInteractionState,
  isPrimaryFollowupModifierPressed,
  resolveAppFollowupMode,
  resolveFollowupModifierTooltip,
  resolveOppositeFollowupDelivery,
  shouldEnableModifiedEnterSubmit,
  shouldReverseFollowupDeliveryForPointer,
} from "../../../packages/ui/src/v4/composer/followupModeSettings.js";
import { ZCodeIntlProvider } from "../../../packages/ui/src/i18n/IntlProvider.js";
import { flush, renderHook } from "./harness.js";

const hoisted = vi.hoisted(() => ({ toast: vi.fn() }));

vi.mock("@/components/ui/toast.js", () => ({ toast: hoisted.toast }));

const PPTX_FINGERPRINT = `sha256:${"a".repeat(64)}`;

function pptxReference(overrides: Partial<PptxElementReference> = {}): PptxElementReference {
  return {
    id: "pptx-1",
    workspacePath: "/ws-deck",
    sourcePath: "/ws-deck/deck.pptx",
    sourceTitle: "Deck",
    sourceFingerprint: PPTX_FINGERPRINT,
    slideIndex: 1,
    slidePart: "ppt/slides/slide2.xml",
    nodeId: "shape-7",
    nodeName: "Title 1",
    nodeType: "shape",
    text: "Hello",
    bounds: { x: 10, y: 20, width: 100, height: 40 },
    zIndex: 3,
    capturedAt: 1_700_000_000_000,
    ...overrides,
  };
}

function dispatchPptx(reference: unknown): boolean {
  return window.dispatchEvent(
    new CustomEvent(PPTX_ELEMENT_REFERENCE_ADD_TO_CHAT_EVENT, {
      detail: reference,
      cancelable: true,
    }),
  );
}

function messageReference(
  overrides: Partial<ConversationSelectionReference> & { id: string },
): ConversationSelectionReference {
  return {
    contentType: "user",
    text: `text-${overrides.id}`,
    sourceSessionId: "sess-main",
    sourceRowId: 5,
    ...overrides,
  } as ConversationSelectionReference;
}

beforeEach(() => {
  hoisted.toast.mockClear();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("usePptxElementReferences", () => {
  type Props = Parameters<typeof usePptxElementReferences>[0];
  // The hook caches unsent references in a module-level map keyed by scope; every test
  // gets its own pane id so leftovers cannot leak between cases.
  let paneCounter = 0;

  function setup(overrides: Partial<Props> = {}) {
    paneCounter += 1;
    const props: Props = {
      workspacePath: "/ws-deck",
      scopeId: `pane-${paneCounter}`,
      ...overrides,
    };
    const hooked = renderHook((p: Props) => usePptxElementReferences(p), props);
    return { ...hooked, props };
  }

  it("collects a valid in-workspace reference from the add-to-chat event and cancels it", async () => {
    const hooked = setup();
    const reference = pptxReference();
    let notCancelled = true;
    act(() => {
      notCancelled = dispatchPptx(reference);
    });
    expect(notCancelled).toBe(false);
    expect(hooked.current().references).toEqual([reference]);
    expect(hooked.current().hasReferences).toBe(true);
    await flush();
  });

  it("ignores references from another workspace, remote session, or with invalid payloads", async () => {
    const hooked = setup();
    act(() => {
      dispatchPptx(pptxReference({ workspacePath: "/ws-other", sourcePath: "/ws-other/x.pptx" }));
      dispatchPptx(pptxReference({ remoteSessionId: "remote-9" }));
      dispatchPptx({ bogus: true });
      dispatchPptx(pptxReference({ sourceFingerprint: "sha256:not-hex" }));
    });
    expect(hooked.current().references).toEqual([]);
    expect(hooked.current().hasReferences).toBe(false);
    await flush();
  });

  it("does not listen when listenAddToChatEvents is false", async () => {
    const hooked = setup({ listenAddToChatEvents: false });
    act(() => {
      dispatchPptx(pptxReference());
    });
    expect(hooked.current().references).toEqual([]);
  });

  it("replaces a re-added element in place instead of duplicating the chip", async () => {
    const hooked = setup();
    act(() => {
      dispatchPptx(pptxReference({ text: "first" }));
      dispatchPptx(pptxReference({ id: "pptx-2", nodeId: "shape-9", text: "other" }));
      dispatchPptx(pptxReference({ id: "pptx-3", text: "updated" }));
    });
    expect(hooked.current().references.map((ref) => ref.id)).toEqual(["pptx-3", "pptx-2"]);
    expect(hooked.current().references[0]?.text).toBe("updated");
  });

  it("removeReference and clearReferences drop chips", async () => {
    const hooked = setup();
    act(() => {
      dispatchPptx(pptxReference());
      dispatchPptx(pptxReference({ id: "pptx-2", nodeId: "shape-9" }));
    });
    act(() => hooked.current().removeReference("pptx-1"));
    expect(hooked.current().references.map((ref) => ref.id)).toEqual(["pptx-2"]);
    act(() => hooked.current().clearReferences());
    expect(hooked.current().references).toEqual([]);
    expect(hooked.current().hasReferences).toBe(false);
  });

  it("scopes references per draft pane: switching swaps synchronously and switching back restores", async () => {
    const hooked = setup();
    const baseProps = hooked.props;
    act(() => {
      dispatchPptx(pptxReference());
    });
    hooked.rerenderProps({ ...baseProps, scopeId: "pane-b" });
    expect(hooked.current().references).toEqual([]);
    act(() => {
      dispatchPptx(pptxReference({ id: "pptx-b", nodeId: "shape-b" }));
    });
    expect(hooked.current().references.map((ref) => ref.id)).toEqual(["pptx-b"]);
    hooked.rerenderProps(baseProps);
    expect(hooked.current().references.map((ref) => ref.id)).toEqual(["pptx-1"]);
  });

  it("restores unsent references after unmount and remount of the same pane", async () => {
    const first = setup();
    act(() => {
      dispatchPptx(pptxReference());
    });
    expect(first.current().references).toHaveLength(1);
    first.unmount();

    const second = setup({ scopeId: first.props.scopeId });
    expect(second.current().references.map((ref) => ref.id)).toEqual(["pptx-1"]);
    act(() => second.current().clearReferences());
    expect(second.current().references).toEqual([]);
    // Leaving the pane with an empty list drops the cached copy on the render-phase swap.
    second.rerenderProps({ workspacePath: "/ws-deck", scopeId: `${first.props.scopeId}-away` });
    second.rerenderProps({ workspacePath: "/ws-deck", scopeId: first.props.scopeId });
    expect(second.current().references).toEqual([]);
    second.unmount();
  });

  it("matches references by workspace identity when one is present", async () => {
    const hooked = setup({ workspaceIdentity: "remote-ws-1", remoteSessionId: "remote-1" });
    act(() => {
      dispatchPptx(
        pptxReference({ workspaceIdentity: "remote-ws-1", remoteSessionId: "remote-1" }),
      );
      dispatchPptx(
        pptxReference({
          id: "x",
          nodeId: "n2",
          workspaceIdentity: "remote-ws-2",
          remoteSessionId: "remote-1",
        }),
      );
    });
    expect(hooked.current().references.map((ref) => ref.id)).toEqual(["pptx-1"]);
  });
});

describe("useOpenPptxElementReference", () => {
  type Props = Parameters<typeof useOpenPptxElementReference>[0];

  function setup(overrides: Partial<Props> = {}) {
    return renderHook(
      (p: Props) => useOpenPptxElementReference(p),
      { workspacePath: "/ws-deck", ...overrides },
      (node) => <ZCodeIntlProvider>{node}</ZCodeIntlProvider>,
    );
  }

  it("opens the pptx preview for an in-scope reference", async () => {
    const onOpen = vi.fn();
    const hooked = setup({ onOpenCodeViewer: onOpen });
    act(() => hooked.current()(pptxReference()));
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(onOpen).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "pptx",
        path: "/ws-deck/deck.pptx",
        title: "Deck",
        workspacePath: "/ws-deck",
      }),
    );
    const source = onOpen.mock.calls[0]?.[0];
    expect(source?.type === "pptx" ? source.referenceNavigation.pageIndex : -1).toBe(1);
    expect(hoisted.toast).not.toHaveBeenCalled();
    await flush();
  });

  it("is a silent no-op when no code viewer opener is wired", async () => {
    const hooked = setup();
    act(() => hooked.current()(pptxReference()));
    expect(hoisted.toast).not.toHaveBeenCalled();
  });

  it("toasts instead of opening when the reference is outside the workspace scope", async () => {
    const onOpen = vi.fn();
    const hooked = setup({ onOpenCodeViewer: onOpen });
    act(() =>
      hooked.current()(
        pptxReference({ workspacePath: "/ws-elsewhere", sourcePath: "/ws-elsewhere/deck.pptx" }),
      ),
    );
    expect(onOpen).not.toHaveBeenCalled();
    expect(hoisted.toast).toHaveBeenCalledTimes(1);
    expect(hoisted.toast.mock.calls[0]?.[0]).toContain("范围");

    // Also refuse a source file that lives outside the workspace root.
    act(() => hooked.current()(pptxReference({ sourcePath: "/outside/deck.pptx" })));
    expect(onOpen).not.toHaveBeenCalled();
    expect(hoisted.toast).toHaveBeenCalledTimes(2);
  });

  it("uses the latest workspace scope after a switch", async () => {
    const onOpen = vi.fn();
    const hooked = setup({ onOpenCodeViewer: onOpen });
    hooked.rerenderProps({ workspacePath: "/ws-elsewhere", onOpenCodeViewer: onOpen });
    act(() =>
      hooked.current()(
        pptxReference({ workspacePath: "/ws-elsewhere", sourcePath: "/ws-elsewhere/deck.pptx" }),
      ),
    );
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(hoisted.toast).not.toHaveBeenCalled();
  });
});

describe("useConversationSelectionReferences", () => {
  type Props = Parameters<typeof useConversationSelectionReferences>[0];

  beforeEach(() => {
    // The selection store is module-level and keyed by session+workspace; reset the
    // shared test scope so cases cannot leak references or limit reasons into each other.
    setConversationSelectionReferenceScope("sess-main", "/ws-sel", []);
    setConversationSelectionReferenceScope("sess-b", "/ws-sel", []);
    clearConversationSelectionReferenceLimitReason("sess-main", "/ws-sel");
  });

  function setup(overrides: Partial<Props> = {}) {
    return renderHook((p: Props) => useConversationSelectionReferences(p), {
      sessionId: "sess-main",
      workspaceKey: "/ws-sel",
      ...overrides,
    });
  }

  it("starts from preset scope contents and writes updates back through the API", async () => {
    const preset = messageReference({ id: "r1" });
    setConversationSelectionReferenceScope("sess-main", "/ws-sel", [preset]);
    const hooked = setup();
    expect(hooked.current().references).toEqual([preset]);

    const added = messageReference({ id: "r2", text: "second" });
    act(() => hooked.current().references && undefined);
    act(() => {
      // Exercise the updater-function form exposed via setReferences internally:
      // remove + clear go through the same write path.
      hooked.current().removeReference("r1");
    });
    expect(getConversationSelectionReferenceScope("sess-main", "/ws-sel")).toEqual([]);
    act(() => hooked.current().clearReferences());
    expect(hooked.current().references).toEqual([]);
    void added;
    await flush();
  });

  it("follows add events for its own scope and ignores other scopes", async () => {
    const hooked = setup();
    const own = messageReference({ id: "own-1" });
    act(() => {
      dispatchConversationSelectionAdd({
        targetSessionId: "sess-main",
        workspaceKey: "/ws-sel",
        reference: own,
      });
    });
    expect(hooked.current().references.map((ref) => ref.id)).toEqual(["own-1"]);

    act(() => {
      dispatchConversationSelectionAdd({
        targetSessionId: "sess-other",
        workspaceKey: "/ws-sel",
        reference: messageReference({ id: "other-1", sourceSessionId: "sess-other" }),
      });
      dispatchConversationSelectionAdd({
        targetSessionId: "sess-main",
        workspaceKey: "/ws-other-sel",
        reference: messageReference({ id: "other-2" }),
      });
    });
    expect(hooked.current().references.map((ref) => ref.id)).toEqual(["own-1"]);
  });

  it("in drafts, only events carrying the same draftScopeKey are consumed", async () => {
    const hooked = setup({ sessionId: null, draftScopeKey: "draft-1" });
    act(() => {
      dispatchConversationSelectionAdd({
        targetSessionId: null,
        workspaceKey: "/ws-sel",
        draftScopeKey: "draft-2",
        reference: messageReference({ id: "wrong-draft" }),
      });
      dispatchConversationSelectionAdd({
        targetSessionId: null,
        workspaceKey: "/ws-sel",
        draftScopeKey: "draft-1",
        reference: messageReference({ id: "right-draft" }),
      });
    });
    expect(hooked.current().references.map((ref) => ref.id)).toEqual(["right-draft"]);
  });

  it("tracks direct scope writes (prose-side comment edits) via subscription", async () => {
    const hooked = setup();
    act(() => {
      setConversationSelectionReferenceScope("sess-main", "/ws-sel", [
        messageReference({ id: "external-1" }),
      ]);
    });
    // Scope notifications are delivered on a microtask (they may originate inside
    // another component's state updater), so the hook catches up asynchronously.
    await flush();
    expect(hooked.current().references.map((ref) => ref.id)).toEqual(["external-1"]);
    act(() => {
      setConversationSelectionReferenceScope("sess-main", "/ws-sel", []);
    });
    await flush();
    expect(hooked.current().references).toEqual([]);
  });

  it("surfaces the count limit reason and clears it on remove / dismiss", async () => {
    const hooked = setup();
    for (let index = 0; index < 8; index += 1) {
      act(() => {
        dispatchConversationSelectionAdd({
          targetSessionId: "sess-main",
          workspaceKey: "/ws-sel",
          reference: messageReference({
            id: `fill-${index}`,
            text: `fill text ${index}`,
            sourceRowId: index + 1,
          }),
        });
      });
    }
    expect(hooked.current().references).toHaveLength(8);
    act(() => {
      dispatchConversationSelectionAdd({
        targetSessionId: "sess-main",
        workspaceKey: "/ws-sel",
        reference: messageReference({ id: "fill-9", text: "one too many", sourceRowId: 99 }),
      });
    });
    expect(hooked.current().limitReason).toBe("count");
    expect(hooked.current().references).toHaveLength(8);

    act(() => hooked.current().removeReference("fill-0"));
    expect(hooked.current().limitReason).toBeNull();
    expect(hooked.current().references).toHaveLength(7);

    // Re-fill and dismiss without removing anything.
    act(() => {
      dispatchConversationSelectionAdd({
        targetSessionId: "sess-main",
        workspaceKey: "/ws-sel",
        reference: messageReference({ id: "fill-9", text: "one too many", sourceRowId: 99 }),
      });
      dispatchConversationSelectionAdd({
        targetSessionId: "sess-main",
        workspaceKey: "/ws-sel",
        reference: messageReference({ id: "fill-10", text: "still too many", sourceRowId: 100 }),
      });
    });
    expect(hooked.current().limitReason).toBe("count");
    act(() => hooked.current().dismissLimitReason());
    expect(hooked.current().limitReason).toBeNull();
    expect(getConversationSelectionReferenceLimitReason("sess-main", "/ws-sel")).toBeNull();
  });

  it("switching sessions swaps to that session's preserved references", async () => {
    setConversationSelectionReferenceScope("sess-main", "/ws-sel", [
      messageReference({ id: "main-1" }),
    ]);
    setConversationSelectionReferenceScope("sess-b", "/ws-sel", [
      messageReference({ id: "b-1", sourceSessionId: "sess-b" }),
    ]);
    const hooked = setup();
    expect(hooked.current().references.map((ref) => ref.id)).toEqual(["main-1"]);
    hooked.rerenderProps({ sessionId: "sess-b", workspaceKey: "/ws-sel" });
    expect(hooked.current().references.map((ref) => ref.id)).toEqual(["b-1"]);
    hooked.rerenderProps({ sessionId: "sess-main", workspaceKey: "/ws-sel" });
    expect(hooked.current().references.map((ref) => ref.id)).toEqual(["main-1"]);
  });

  it("prunes commented references whose source row was rewound away, keeps plain ones", async () => {
    const commentedLive = messageReference({
      id: "live",
      text: "live",
      sourceRowId: 5,
      comment: "fix this",
    });
    const commentedGone = messageReference({
      id: "gone",
      text: "gone",
      sourceRowId: 99,
      comment: "old",
    });
    const plainGone = messageReference({ id: "plain", text: "plain", sourceRowId: 99 });
    const markdown = {
      id: "md-1",
      contentType: "markdown",
      text: "doc quote",
      sourceKey: "doc-1",
      sourceTitle: "Doc",
    } as ConversationSelectionReference;
    setConversationSelectionReferenceScope("sess-main", "/ws-sel", [
      commentedLive,
      commentedGone,
      plainGone,
      markdown,
    ]);

    const hooked = setup({
      liveSourceRows: { window: [{ rowId: 5 }], firstRowId: 5 },
    });
    expect(hooked.current().references.map((ref) => ref.id)).toEqual(["live", "plain", "md-1"]);

    // A later window spanning row 5's neighbourhood but no longer containing row 5
    // (rewind replaced it) prunes the commented reference; plain quotes are frozen text.
    hooked.rerenderProps({
      sessionId: "sess-main",
      workspaceKey: "/ws-sel",
      liveSourceRows: { window: [{ rowId: 4 }, { rowId: 6 }], firstRowId: 4 },
    });
    expect(hooked.current().references.map((ref) => ref.id)).toEqual(["plain", "md-1"]);
    await flush();
  });

  it("does not resurrect a commented reference on undo-restore when its row is already gone", async () => {
    const commented = messageReference({
      id: "c1",
      text: "gone",
      sourceRowId: 42,
      comment: "note",
    });
    const hooked = setup({ liveSourceRows: { window: [{ rowId: 1 }], firstRowId: 1 } });
    act(() => {
      setConversationSelectionReferenceScope("sess-main", "/ws-sel", [commented]);
    });
    // Row 42 is outside the live window: the subscription handler prunes it back out
    // once its deferred notification lands.
    await flush();
    expect(hooked.current().references).toEqual([]);
    expect(getConversationSelectionReferenceScope("sess-main", "/ws-sel")).toEqual([]);
  });
});

describe("usePrimaryFollowupModifier", () => {
  const originalPlatform = Object.getOwnPropertyDescriptor(navigator, "platform");
  const originalUserAgent = Object.getOwnPropertyDescriptor(navigator, "userAgent");

  beforeEach(() => {
    Object.defineProperty(navigator, "platform", { value: "Win32", configurable: true });
    Object.defineProperty(navigator, "userAgent", {
      value: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)",
      configurable: true,
    });
  });

  afterEach(() => {
    if (originalPlatform) Object.defineProperty(navigator, "platform", originalPlatform);
    if (originalUserAgent) Object.defineProperty(navigator, "userAgent", originalUserAgent);
  });

  function key(type: string, init: KeyboardEventInit) {
    act(() => {
      window.dispatchEvent(new KeyboardEvent(type, init));
    });
  }

  it("tracks Ctrl on non-Apple platforms, ignores Meta, and clears on blur", async () => {
    const hooked = renderHook(() => usePrimaryFollowupModifier(), undefined);
    expect(hooked.current()).toBe(false);

    key("keydown", { key: "Control", ctrlKey: true });
    expect(hooked.current()).toBe(true);
    expect(getPrimaryFollowupModifierSnapshot()).toBe(true);

    key("keyup", { key: "Control", ctrlKey: false });
    expect(hooked.current()).toBe(false);

    key("keydown", { key: "Meta", metaKey: true });
    expect(hooked.current()).toBe(false);

    key("keydown", { key: "Control", ctrlKey: true });
    expect(hooked.current()).toBe(true);
    act(() => {
      window.dispatchEvent(new Event("blur"));
    });
    expect(hooked.current()).toBe(false);
    await flush();
  });

  it("uses Meta on Apple platforms", async () => {
    Object.defineProperty(navigator, "platform", { value: "MacIntel", configurable: true });
    const hooked = renderHook(() => usePrimaryFollowupModifier(), undefined);
    key("keydown", { key: "Control", ctrlKey: true });
    expect(hooked.current()).toBe(false);
    key("keydown", { key: "Meta", metaKey: true });
    expect(hooked.current()).toBe(true);
    key("keyup", { key: "Meta", metaKey: false });
    expect(hooked.current()).toBe(false);
  });

  it("shares one window subscription across composers and detaches after the last unmount", async () => {
    const first = renderHook(() => usePrimaryFollowupModifier(), undefined);
    const second = renderHook(() => usePrimaryFollowupModifier(), undefined);
    key("keydown", { key: "Control", ctrlKey: true });
    expect(first.current()).toBe(true);
    expect(second.current()).toBe(true);

    first.unmount();
    key("keyup", { key: "Control", ctrlKey: false });
    expect(second.current()).toBe(false);

    second.unmount();
    expect(getPrimaryFollowupModifierSnapshot()).toBe(false);
    key("keydown", { key: "Control", ctrlKey: true });
    expect(getPrimaryFollowupModifierSnapshot()).toBe(false);
  });

  it("notifies subscribers only when the pressed state actually flips", async () => {
    const listener = vi.fn();
    const unsubscribe = subscribePrimaryFollowupModifier(listener);
    key("keydown", { key: "Control", ctrlKey: true });
    key("keydown", { key: "Control", ctrlKey: true });
    expect(listener).toHaveBeenCalledTimes(1);
    key("keyup", { key: "Control", ctrlKey: false });
    key("keyup", { key: "Control", ctrlKey: false });
    expect(listener).toHaveBeenCalledTimes(2);
    unsubscribe();
  });
});

describe("useConversationDropTarget", () => {
  function fakeController(active: boolean) {
    return {
      active,
      onDragOver: vi.fn(),
      onDragLeave: vi.fn(),
      onDrop: vi.fn(),
    } satisfies ConversationDropTargetController;
  }

  it("has no controller until a composer registers, then forwards events to the current owner", async () => {
    const hooked = renderHook(() => useConversationDropTarget(), undefined);
    const [initial] = hooked.current();
    expect(initial).toBeNull();

    const owner = fakeController(true);
    let unregister: (() => void) | undefined;
    act(() => {
      const [, register] = hooked.current();
      unregister = register(owner);
    });
    const [controller] = hooked.current();
    expect(controller?.active).toBe(true);
    const event = { type: "dragover" } as never;
    act(() => controller?.onDragOver(event));
    expect(owner.onDragOver).toHaveBeenCalledWith(event);

    act(() => unregister?.());
    expect(hooked.current()[0]).toBeNull();
    // A stale forwarder captured earlier becomes a harmless no-op.
    act(() => controller?.onDrop(event));
    expect(owner.onDrop).not.toHaveBeenCalled();
    await flush();
  });

  it("a replaced owner's late unregister does not detach the new owner", async () => {
    const hooked = renderHook(() => useConversationDropTarget(), undefined);
    const first = fakeController(true);
    const second = fakeController(false);
    let releaseFirst: (() => void) | undefined;
    let releaseSecond: (() => void) | undefined;
    act(() => {
      releaseFirst = hooked.current()[1](first);
    });
    act(() => {
      releaseSecond = hooked.current()[1](second);
    });
    expect(hooked.current()[0]?.active).toBe(false);

    act(() => releaseFirst?.());
    expect(hooked.current()[0]).not.toBeNull();
    const event = { type: "drop" } as never;
    act(() => hooked.current()[0]?.onDrop(event));
    expect(second.onDrop).toHaveBeenCalledWith(event);
    expect(first.onDrop).not.toHaveBeenCalled();

    act(() => releaseSecond?.());
    expect(hooked.current()[0]).toBeNull();
  });

  it("notifies the upstream registrar and releases it with the binding", async () => {
    const upstreamRelease = vi.fn();
    const upstream = vi.fn(() => upstreamRelease);
    const hooked = renderHook(() => useConversationDropTarget(upstream), undefined);
    const owner = fakeController(true);
    let release: (() => void) | undefined;
    act(() => {
      release = hooked.current()[1](owner);
    });
    expect(upstream).toHaveBeenCalledWith(owner);
    act(() => release?.());
    expect(upstreamRelease).toHaveBeenCalledTimes(1);
    expect(hooked.current()[0]).toBeNull();
  });
});

describe("followupModeSettings (pure helpers behind the modifier hook)", () => {
  it("resolves the app followup mode and its opposite delivery", () => {
    expect(resolveAppFollowupMode(null)).toBeNull();
    expect(resolveAppFollowupMode(undefined)).toBeNull();
    expect(resolveAppFollowupMode({ zcodeInteractionBehavior: "guide" })).toBe("guide");
    expect(resolveAppFollowupMode({ zcodeInteractionBehavior: "queue" })).toBe("queue");
    expect(resolveOppositeFollowupDelivery("guide")).toBe("queue");
    expect(resolveOppositeFollowupDelivery("queue")).toBe("startNow");
  });

  it("modifier-press semantics differ by platform unless the platform is unknown", () => {
    expect(isPrimaryFollowupModifierPressed({ isApplePlatform: true, metaKey: true })).toBe(true);
    expect(isPrimaryFollowupModifierPressed({ isApplePlatform: true, ctrlKey: true })).toBe(false);
    expect(isPrimaryFollowupModifierPressed({ isApplePlatform: false, ctrlKey: true })).toBe(true);
    expect(isPrimaryFollowupModifierPressed({ isApplePlatform: false })).toBe(false);

    expect(shouldReverseFollowupDeliveryForPointer({ enabled: false, ctrlKey: true })).toBe(false);
    expect(shouldReverseFollowupDeliveryForPointer({ enabled: true, metaKey: true })).toBe(true);
    expect(
      shouldReverseFollowupDeliveryForPointer({
        enabled: true,
        ctrlKey: true,
        isApplePlatform: true,
      }),
    ).toBe(false);
    expect(shouldEnableModifiedEnterSubmit({ inputRoutingMode: "reject" })).toBe(false);
    expect(shouldEnableModifiedEnterSubmit({ inputRoutingMode: "enqueue" })).toBe(true);
  });

  it("tooltip only appears for a sendable, modified, followup-enabled composer", () => {
    const base = {
      enabled: true,
      canSend: true,
      modifierPressed: true,
      followupMode: "queue" as const,
      isApplePlatform: false,
    };
    expect(resolveFollowupModifierTooltip(base)).toEqual({
      delivery: "startNow",
      shortcut: "Ctrl + Enter",
      titleId: "chat.followup.sendNow",
    });
    expect(resolveFollowupModifierTooltip({ ...base, isApplePlatform: true })?.shortcut).toBe(
      "⌘ + Enter",
    );
    expect(resolveFollowupModifierTooltip({ ...base, followupMode: "guide" })?.titleId).toBe(
      "chat.followup.addToQueue",
    );
    expect(resolveFollowupModifierTooltip({ ...base, modifierPressed: false })).toBeNull();
    expect(resolveFollowupModifierTooltip({ ...base, enabled: false })).toBeNull();
    expect(resolveFollowupModifierTooltip({ ...base, canSend: false })).toBeNull();
    expect(resolveFollowupModifierTooltip({ ...base, followupMode: undefined })).toBeNull();
  });

  it("interaction state priority: readOnly > offline > waiting > blocked > delivery modes", () => {
    const ready = {
      readOnly: false,
      offline: false,
      waiting: false,
      blocked: false,
      mode: "startNow" as const,
    };
    expect(composerInteractionState({ ...ready, readOnly: true, offline: true })).toBe("readOnly");
    expect(composerInteractionState({ ...ready, offline: true, waiting: true })).toBe("offline");
    expect(composerInteractionState({ ...ready, waiting: true, blocked: true })).toBe("waiting");
    expect(composerInteractionState({ ...ready, blocked: true })).toBe("blocked");
    expect(composerInteractionState({ ...ready, mode: "reject" })).toBe("blocked");
    expect(composerInteractionState({ ...ready, mode: "enqueue" })).toBe("queued");
    expect(composerInteractionState({ ...ready, mode: "guide" })).toBe("guide");
    expect(composerInteractionState({ ...ready, mode: "choice" })).toBe("choice");
    expect(composerInteractionState({ ...ready, mode: "streamingChoice" })).toBe("streamingChoice");
    expect(composerInteractionState(ready)).toBe("ready");
  });
});
