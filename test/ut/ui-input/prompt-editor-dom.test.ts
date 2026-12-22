// @vitest-environment jsdom
import { act, createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "bun:test";
import { fitComposerToolbar } from "../../../packages/ui/src/prompt-editor/useComposerToolbarFit.js";
import { useAttachmentFileDragging } from "../../../packages/ui/src/prompt-editor/useAttachmentFileDragging.js";
import {
  subscribeMobileTextInputViewport,
  useIsMobileTextInputViewport,
} from "../../../packages/ui/src/lib/mobileTextInput.js";
import {
  getPrimaryFollowupModifierSnapshot,
  subscribePrimaryFollowupModifier,
  usePrimaryFollowupModifier,
} from "../../../packages/ui/src/v4/composer/usePrimaryFollowupModifier.js";
import { useConversationDropTarget } from "../../../packages/ui/src/v4/composer/conversationDropTarget.js";
import type {
  ConversationDropTargetController,
  RegisterConversationDropTarget,
} from "../../../packages/ui/src/v4/composer/conversationDropTarget.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const roots: Root[] = [];

function render(element: ReactElement): Root {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  roots.push(root);
  act(() => root.render(element));
  return root;
}

afterEach(() => {
  while (roots.length) {
    const root = roots.pop();
    act(() => root?.unmount());
  }
  vi.useRealTimers();
  document.body.innerHTML = "";
});

function stubWidth(element: HTMLElement, width: number | (() => number)) {
  Object.defineProperty(element, "getBoundingClientRect", {
    configurable: true,
    value: () =>
      ({
        x: 0,
        y: 0,
        width: typeof width === "function" ? width() : width,
        height: 0,
        top: 0,
        right: 0,
        bottom: 0,
        left: 0,
        toJSON: () => ({}),
      }) as never,
  });
}

function buildToolbar({ combined = false } = {}) {
  const root = document.createElement("div");
  root.innerHTML = `
    <div data-composer-leading-actions></div>
    <div data-composer-leading-content>
      <button data-composer-collapse-priority="1"></button>
      <button data-composer-collapse-priority="2"></button>
      <button data-composer-collapse-priority="3"></button>
      <span data-composer-thought-control></span>
    </div>
    <div data-composer-trailing-actions></div>
    ${combined ? "<div data-composer-combined-model></div>" : ""}
  `;
  document.body.appendChild(root);
  const leading = root.querySelector<HTMLElement>("[data-composer-leading-actions]")!;
  const content = root.querySelector<HTMLElement>("[data-composer-leading-content]")!;
  const trailing = root.querySelector<HTMLElement>("[data-composer-trailing-actions]")!;
  const controls = [...root.querySelectorAll<HTMLElement>("[data-composer-collapse-priority]")];
  const thought = root.querySelector<HTMLElement>("[data-composer-thought-control]")!;
  stubWidth(leading, 100);
  stubWidth(trailing, 0);
  stubWidth(root, 1000);
  return { root, content, controls, thought };
}

describe("fitComposerToolbar", () => {
  it("clears stale compaction when everything fits", () => {
    const { root, content, controls } = buildToolbar();
    stubWidth(content, 50);
    controls[0]!.dataset.composerCompact = "true";
    root.dataset.composerModelIcon = "true";
    fitComposerToolbar(root);
    expect(controls[0]!.dataset.composerCompact).toBeUndefined();
    expect(root.dataset.composerModelIcon).toBeUndefined();
  });

  it("collapses priorities one stage at a time and stops as soon as it fits", () => {
    const { root, content, controls, thought } = buildToolbar();
    // 每收起一个控件内容宽 40：190 -> 150 -> 110 -> 70（leading 100）。
    stubWidth(content, () => 190 - 40 * root.querySelectorAll("[data-composer-compact]").length);
    fitComposerToolbar(root);
    expect(controls.map((c) => c.dataset.composerCompact)).toEqual(["true", "true", "true"]);
    expect(thought.dataset.composerCompact).toBeUndefined();
    expect(root.dataset.composerModelIcon).toBeUndefined();
  });

  it("shrinks the thought control to icon before giving up the model name", () => {
    const { root, content, thought } = buildToolbar();
    stubWidth(content, () => (thought.dataset.composerCompact === "icon" ? 100 : 150));
    fitComposerToolbar(root);
    expect(thought.dataset.composerCompact).toBe("icon");
    expect(root.dataset.composerModelIcon).toBeUndefined();
  });

  it("combined model entry falls back to icon-only model at the last stage", () => {
    const { root, content, thought } = buildToolbar({ combined: true });
    stubWidth(content, 150);
    fitComposerToolbar(root);
    expect(root.dataset.composerModelIcon).toBe("true");
    expect(thought.dataset.composerCompact).toBeUndefined();
  });
});

describe("useAttachmentFileDragging", () => {
  const seen = { dragging: false };

  function Probe() {
    seen.dragging = useAttachmentFileDragging();
    return null;
  }

  function windowDrag(type: string, dataTransfer: unknown) {
    const event = new Event(type, { bubbles: true, cancelable: true });
    Object.defineProperty(event, "dataTransfer", { value: dataTransfer });
    act(() => window.dispatchEvent(event));
  }

  beforeEach(() => {
    seen.dragging = false;
    render(createElement(Probe));
  });

  it("highlights on external file dragover and resets after the heartbeat timeout", () => {
    vi.useFakeTimers();
    windowDrag("dragover", { types: ["Files"], items: [] });
    expect(seen.dragging).toBe(true);
    // 持续 dragover 会续期，离开后 300ms 心跳停止才熄灭。
    act(() => vi.advanceTimersByTime(200));
    windowDrag("dragover", { types: ["Files"], items: [] });
    act(() => vi.advanceTimersByTime(200));
    expect(seen.dragging).toBe(true);
    act(() => vi.advanceTimersByTime(100));
    expect(seen.dragging).toBe(false);
  });

  it("recognizes file items without a Files type, ignores text drags", () => {
    windowDrag("dragover", { types: ["text/plain"], items: [{ kind: "string" }] });
    expect(seen.dragging).toBe(false);
    windowDrag("dragover", { types: [], items: [{ kind: "file" }] });
    expect(seen.dragging).toBe(true);
  });

  it("drop, dragend and leaving the document reset immediately", () => {
    windowDrag("dragover", { types: ["Files"], items: [] });
    expect(seen.dragging).toBe(true);
    windowDrag("drop", { types: ["Files"], items: [] });
    expect(seen.dragging).toBe(false);

    windowDrag("dragover", { types: ["Files"], items: [] });
    windowDrag("dragend", { types: ["Files"], items: [] });
    expect(seen.dragging).toBe(false);

    windowDrag("dragover", { types: ["Files"], items: [] });
    expect(seen.dragging).toBe(true);
    act(() => document.dispatchEvent(new MouseEvent("dragleave")));
    expect(seen.dragging).toBe(false);
  });

  it("dragover without dataTransfer does not highlight", () => {
    act(() => window.dispatchEvent(new Event("dragover")));
    expect(seen.dragging).toBe(false);
  });
});

describe("primary followup modifier store", () => {
  const unsubscribers: Array<() => void> = [];

  afterEach(() => {
    while (unsubscribers.length) unsubscribers.pop()?.();
  });

  it("publishes ctrl presses on non-Apple platforms and clears on release/blur", () => {
    const calls: boolean[] = [];
    unsubscribers.push(
      subscribePrimaryFollowupModifier(() => {
        calls.push(getPrimaryFollowupModifierSnapshot());
      }),
    );
    expect(getPrimaryFollowupModifierSnapshot()).toBe(false);

    act(() => window.dispatchEvent(new KeyboardEvent("keydown", { ctrlKey: true })));
    expect(getPrimaryFollowupModifierSnapshot()).toBe(true);
    expect(calls).toEqual([true]);

    // 重复相同状态不重复广播。
    act(() => window.dispatchEvent(new KeyboardEvent("keydown", { ctrlKey: true })));
    expect(calls).toEqual([true]);

    act(() => window.dispatchEvent(new KeyboardEvent("keyup", { ctrlKey: false })));
    expect(calls).toEqual([true, false]);

    act(() => window.dispatchEvent(new KeyboardEvent("keydown", { ctrlKey: true })));
    act(() => window.dispatchEvent(new Event("blur")));
    expect(getPrimaryFollowupModifierSnapshot()).toBe(false);
  });

  it("one store serves many subscribers; last unsubscribe detaches and resets", () => {
    const a = vi.fn();
    const b = vi.fn();
    const unsubA = subscribePrimaryFollowupModifier(a);
    const unsubB = subscribePrimaryFollowupModifier(b);
    unsubscribers.push(unsubB);

    act(() => window.dispatchEvent(new KeyboardEvent("keydown", { ctrlKey: true })));
    expect(a).toHaveBeenCalledTimes(1);
    expect(b).toHaveBeenCalledTimes(1);

    unsubA();
    act(() => window.dispatchEvent(new KeyboardEvent("keyup", { ctrlKey: false })));
    expect(b).toHaveBeenCalledTimes(2);

    unsubB();
    unsubscribers.length = 0;
    expect(getPrimaryFollowupModifierSnapshot()).toBe(false);
    // 已解绑后窗口事件不再影响快照。
    act(() => window.dispatchEvent(new KeyboardEvent("keydown", { ctrlKey: true })));
    expect(getPrimaryFollowupModifierSnapshot()).toBe(false);
  });

  it("hook mirrors the store snapshot", () => {
    const seen = { pressed: false };
    function Probe() {
      seen.pressed = usePrimaryFollowupModifier();
      return null;
    }
    render(createElement(Probe));
    const unsub = subscribePrimaryFollowupModifier(() => {});
    unsubscribers.push(unsub);
    expect(seen.pressed).toBe(false);
    act(() => window.dispatchEvent(new KeyboardEvent("keydown", { ctrlKey: true })));
    expect(seen.pressed).toBe(true);
    act(() => window.dispatchEvent(new KeyboardEvent("keyup", { ctrlKey: false })));
    expect(seen.pressed).toBe(false);
  });
});

describe("useConversationDropTarget ownership", () => {
  const seen: {
    controller: ConversationDropTargetController | null;
    register: RegisterConversationDropTarget | null;
  } = { controller: null, register: null };
  const upstreamReleases = new Map<string, ReturnType<typeof vi.fn>>();

  function Probe({ upstream }: { upstream?: RegisterConversationDropTarget }) {
    const [controller, register] = useConversationDropTarget(upstream);
    seen.controller = controller;
    seen.register = register;
    return null;
  }

  interface FakeDropController extends ConversationDropTargetController {
    onDragOver: ReturnType<typeof vi.fn<ConversationDropTargetController["onDragOver"]>>;
    onDragLeave: ReturnType<typeof vi.fn<ConversationDropTargetController["onDragLeave"]>>;
    onDrop: ReturnType<typeof vi.fn<ConversationDropTargetController["onDrop"]>>;
    id: string;
  }

  function fakeController(id: string): FakeDropController {
    return {
      active: true,
      onDragOver: vi.fn<ConversationDropTargetController["onDragOver"]>(),
      onDragLeave: vi.fn<ConversationDropTargetController["onDragLeave"]>(),
      onDrop: vi.fn<ConversationDropTargetController["onDrop"]>(),
      id,
    };
  }

  beforeEach(() => {
    seen.controller = null;
    seen.register = null;
    upstreamReleases.clear();
  });

  it("forwards to the current owner only; stale releases cannot clear the new owner", () => {
    const idsByController = new Map<object, string>();
    const upstream: RegisterConversationDropTarget = (controller) => {
      const release = vi.fn();
      upstreamReleases.set(idsByController.get(controller as object) ?? "unknown", release);
      return release;
    };
    render(createElement(Probe, { upstream }));
    expect(seen.controller).toBeNull();

    const first = fakeController("first");
    idsByController.set(first, "first");
    let releaseFirst: (() => void) | undefined;
    act(() => {
      releaseFirst = seen.register!(first);
    });
    expect(seen.controller?.active).toBe(true);
    const event = {} as never;
    seen.controller!.onDragOver(event);
    expect(first.onDragOver).toHaveBeenCalledWith(event);

    const second = fakeController("second");
    idsByController.set(second, "second");
    let releaseSecond: (() => void) | undefined;
    act(() => {
      releaseSecond = seen.register!(second);
    });
    seen.controller!.onDrop(event);
    expect(second.onDrop).toHaveBeenCalledWith(event);
    expect(first.onDrop).not.toHaveBeenCalled();

    // 旧 owner 释放：必须仍指向新 owner，且其上游释放照常执行。
    act(() => releaseFirst?.());
    expect(upstreamReleases.get("first")).toHaveBeenCalledTimes(1);
    expect(seen.controller?.active).toBe(true);
    seen.controller!.onDragLeave(event);
    expect(second.onDragLeave).toHaveBeenCalledWith(event);

    act(() => releaseSecond?.());
    expect(seen.controller).toBeNull();
  });

  it("inactive controllers still expose a (forwarding) controller surface", () => {
    render(createElement(Probe));
    let release: (() => void) | undefined;
    act(() => {
      release = seen.register!(fakeController("idle"));
    });
    expect(seen.controller).not.toBeNull();
    expect(seen.controller?.active).toBe(true);
    act(() => release?.());
    expect(seen.controller).toBeNull();
  });
});

describe("mobile text input viewport subscription", () => {
  interface FakeMql {
    matches: boolean;
    listeners: Set<() => void>;
    addEventListener?: (type: string, listener: () => void) => void;
    removeEventListener?: (type: string, listener: () => void) => void;
    addListener?: (listener: () => void) => void;
    removeListener?: (listener: () => void) => void;
    setMatches(value: boolean): void;
  }

  function installMql(initial: boolean, legacy = false): FakeMql {
    const mql: FakeMql = {
      matches: initial,
      listeners: new Set(),
      setMatches(value) {
        this.matches = value;
        for (const listener of this.listeners) listener();
      },
    };
    if (legacy) {
      mql.addListener = (listener) => {
        mql.listeners.add(listener);
      };
      mql.removeListener = (listener) => {
        mql.listeners.delete(listener);
      };
    } else {
      mql.addEventListener = (_type, listener) => {
        mql.listeners.add(listener);
      };
      mql.removeEventListener = (_type, listener) => {
        mql.listeners.delete(listener);
      };
    }
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      value: vi.fn(() => mql),
    });
    return mql;
  }

  it("modern addEventListener path: immediate value, change pushes, unsubscribe detaches", () => {
    const mql = installMql(false);
    const values: boolean[] = [];
    const unsubscribe = subscribeMobileTextInputViewport((v) => values.push(v));
    expect(values).toEqual([false]);
    act(() => mql.setMatches(true));
    expect(values).toEqual([false, true]);
    unsubscribe();
    act(() => mql.setMatches(false));
    expect(values).toEqual([false, true]);
  });

  it("legacy addListener-only media query lists still work", () => {
    const mql = installMql(true, true);
    const values: boolean[] = [];
    const unsubscribe = subscribeMobileTextInputViewport((v) => values.push(v));
    expect(values).toEqual([true]);
    act(() => mql.setMatches(false));
    expect(values).toEqual([true, false]);
    unsubscribe();
    expect(mql.listeners.size).toBe(0);
  });

  it("hook reflects the subscribed viewport", () => {
    const mql = installMql(false);
    const seen = { value: true };
    function Probe() {
      seen.value = useIsMobileTextInputViewport();
      return null;
    }
    render(createElement(Probe));
    expect(seen.value).toBe(false);
    act(() => mql.setMatches(true));
    expect(seen.value).toBe(true);
  });
});
