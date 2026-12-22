import { describe, expect, it } from "bun:test";
import {
  isAppleKeyboardPlatform,
  formatCommandShortcutLabel,
} from "../../../packages/ui/src/lib/keyboardShortcuts.js";
import { isImeComposingKeyEvent } from "../../../packages/ui/src/lib/imeComposition.js";
import { HISTORY_NAVIGATION_UPDATE_TAG } from "../../../packages/ui/src/lib/editorUpdateTags.js";
import { shouldSlashPanelProcessUpdate } from "../../../packages/ui/src/lib/slashPanelUpdateFilter.js";
import { shouldRestoreChatInputFocusAfterPickerClose } from "../../../packages/ui/src/lib/pickerFocus.js";
import { resolveChatPlaceholderKey } from "../../../packages/ui/src/lib/chatPlaceholder.js";
import {
  resolveChatEnterShortcut,
  resolveChatEnterSubmits,
} from "../../../packages/ui/src/lib/mobileTextInput.js";
import {
  matchesShortcutBinding,
  resolveEffectiveShortcutBindings,
  type ShortcutBindingEvent,
} from "../../../packages/ui/src/shortcuts/bindings.js";
import {
  formatShortcutBindingLabel,
  formatShortcutBindingLabelParts,
} from "../../../packages/ui/src/shortcuts/label.js";
import {
  resolveComposerKeyAction,
  shouldBareEnterFallThroughToNewline,
} from "../../../packages/ui/src/shortcuts/composerShortcuts.js";

const WIN = { platform: "Win32", userAgent: "Mozilla/5.0 (Windows NT 10.0)" };
const MAC = { platform: "MacIntel", userAgent: "Mozilla/5.0 (Macintosh)" };

function ev(partial: Partial<ShortcutBindingEvent> = {}): ShortcutBindingEvent {
  return {
    key: "k",
    metaKey: false,
    ctrlKey: false,
    shiftKey: false,
    altKey: false,
    ...partial,
  };
}

describe("matchesShortcutBinding platform modifiers", () => {
  it("CmdOrCtrl means meta on macOS and ctrl elsewhere", () => {
    expect(matchesShortcutBinding(ev({ ctrlKey: true }), "CmdOrCtrl+k", WIN)).toBe(true);
    expect(matchesShortcutBinding(ev({ metaKey: true }), "CmdOrCtrl+k", WIN)).toBe(false);
    expect(matchesShortcutBinding(ev({ metaKey: true }), "CmdOrCtrl+k", MAC)).toBe(true);
    expect(matchesShortcutBinding(ev({ ctrlKey: true }), "CmdOrCtrl+k", MAC)).toBe(false);
  });

  it("explicit Ctrl on macOS requires ctrl without meta; on Windows it is CmdOrCtrl", () => {
    expect(matchesShortcutBinding(ev({ ctrlKey: true }), "Ctrl+k", MAC)).toBe(true);
    expect(matchesShortcutBinding(ev({ ctrlKey: true, metaKey: true }), "Ctrl+k", MAC)).toBe(false);
    expect(matchesShortcutBinding(ev({ metaKey: true }), "Ctrl+k", MAC)).toBe(false);
    expect(matchesShortcutBinding(ev({ ctrlKey: true }), "Ctrl+k", WIN)).toBe(true);
  });

  it("modifiers match exactly: extra shift or missing alt fails", () => {
    expect(matchesShortcutBinding(ev({ ctrlKey: true, shiftKey: true }), "CmdOrCtrl+k", WIN)).toBe(
      false,
    );
    expect(matchesShortcutBinding(ev({ ctrlKey: true, altKey: true }), "CmdOrCtrl+k", WIN)).toBe(
      false,
    );
    expect(
      matchesShortcutBinding(ev({ ctrlKey: true, shiftKey: true }), "CmdOrCtrl+Shift+k", WIN),
    ).toBe(true);
  });

  it("bare keys reject any primary modifier", () => {
    expect(matchesShortcutBinding(ev({ key: "Enter" }), "Enter", WIN)).toBe(true);
    expect(matchesShortcutBinding(ev({ key: "Enter", ctrlKey: true }), "Enter", WIN)).toBe(false);
    expect(matchesShortcutBinding(ev({ key: "Enter", metaKey: true }), "Enter", MAC)).toBe(false);
    expect(matchesShortcutBinding(ev({ key: "F9" }), "F9", WIN)).toBe(true);
  });

  it("AltGr on Windows matches the physical ctrl+alt report", () => {
    expect(
      matchesShortcutBinding(ev({ key: "b", ctrlKey: true, altKey: true }), "AltGr+b", WIN),
    ).toBe(true);
    expect(matchesShortcutBinding(ev({ key: "b", altKey: true }), "AltGr+b", WIN)).toBe(false);
    expect(matchesShortcutBinding(ev({ key: "b", ctrlKey: true }), "AltGr+b", WIN)).toBe(false);
  });

  it("invalid bindings never match", () => {
    expect(matchesShortcutBinding(ev({ ctrlKey: true }), "", WIN)).toBe(false);
    expect(matchesShortcutBinding(ev({ ctrlKey: true }), "Ctrl+", WIN)).toBe(false);
    expect(matchesShortcutBinding(ev({ ctrlKey: true }), "Bogus+k", WIN)).toBe(false);
    expect(matchesShortcutBinding(ev({ ctrlKey: true }), "Ctrl+Ctrl+k", WIN)).toBe(false);
  });
});

describe("matchesShortcutBinding key resolution and noise", () => {
  it("falls back to event.code for layout-remapped keys", () => {
    // macOS Option / 非 US 布局下 event.key 被改写，code 仍可靠。
    expect(
      matchesShortcutBinding(ev({ key: "ß", code: "KeyS", ctrlKey: true }), "CmdOrCtrl+s", WIN),
    ).toBe(true);
    expect(
      matchesShortcutBinding(ev({ key: "!", code: "Digit1", ctrlKey: true }), "CmdOrCtrl+1", WIN),
    ).toBe(true);
    expect(
      matchesShortcutBinding(
        ev({ key: "[", code: "BracketLeft", ctrlKey: true }),
        "CmdOrCtrl+[",
        WIN,
      ),
    ).toBe(true);
  });

  it("single-char keys compare case-insensitively, named keys exactly via code", () => {
    expect(
      matchesShortcutBinding(ev({ key: "K", ctrlKey: true, shiftKey: false }), "CmdOrCtrl+k", WIN),
    ).toBe(true);
    expect(
      matchesShortcutBinding(ev({ key: "ArrowDown", code: "ArrowDown" }), "ArrowDown", WIN),
    ).toBe(true);
    // code 兜底优先于被布局改写的 event.key：物理 KeyY 命中 y；错位到 KeyZ 则不命中。
    expect(matchesShortcutBinding(ev({ key: "x", code: "KeyY" }), "y", WIN)).toBe(true);
    expect(matchesShortcutBinding(ev({ key: "x", code: "KeyZ" }), "y", WIN)).toBe(false);
  });

  it("IME composition, dead keys and key repeat are noise", () => {
    const base = { ctrlKey: true };
    expect(matchesShortcutBinding(ev({ ...base, repeat: true }), "CmdOrCtrl+k", WIN)).toBe(false);
    expect(matchesShortcutBinding(ev({ ...base, isComposing: true }), "CmdOrCtrl+k", WIN)).toBe(
      false,
    );
    expect(matchesShortcutBinding(ev({ ...base, keyCode: 229 }), "CmdOrCtrl+k", WIN)).toBe(false);
    expect(matchesShortcutBinding(ev({ ...base, key: "Process" }), "CmdOrCtrl+k", WIN)).toBe(false);
    expect(matchesShortcutBinding(ev({ ...base, key: "Dead" }), "CmdOrCtrl+k", WIN)).toBe(false);
    // keyCode 非 229 的普通事件不受影响。
    expect(matchesShortcutBinding(ev({ ...base, keyCode: 75 }), "CmdOrCtrl+k", WIN)).toBe(true);
  });
});

describe("resolveEffectiveShortcutBindings", () => {
  it("uses defaults when there are no overrides", () => {
    const effective = resolveEffectiveShortcutBindings();
    expect(effective.openModelMenu).toEqual(["Ctrl+m"]);
    expect(effective.composerSend).toEqual(["Enter"]);
    expect(effective.composerInsertNewline).toEqual(["Shift+Enter"]);
  });

  it("explicit empty override means unassigned, not default", () => {
    expect(resolveEffectiveShortcutBindings({ openModelMenu: [] }).openModelMenu).toEqual([]);
  });

  it("all-invalid override falls back to defaults; partial keeps valid entries", () => {
    expect(resolveEffectiveShortcutBindings({ openModelMenu: ["Bogus++"] }).openModelMenu).toEqual([
      "Ctrl+m",
    ]);
    expect(
      resolveEffectiveShortcutBindings({ openModelMenu: ["Ctrl+x", "Nope+"] }).openModelMenu,
    ).toEqual(["Ctrl+x"]);
  });

  it("valid override replaces the whole group", () => {
    expect(
      resolveEffectiveShortcutBindings({ openModelMenu: ["F9", "Ctrl+F9"] }).openModelMenu,
    ).toEqual(["F9", "Ctrl+F9"]);
  });
});

describe("shortcut label formatting", () => {
  it("Windows labels join with + and uppercase single-char keys", () => {
    expect(formatShortcutBindingLabel("Ctrl+Shift+p", WIN)).toBe("Ctrl+Shift+P");
    expect(formatShortcutBindingLabelParts("CmdOrCtrl+k", WIN)).toEqual(["Ctrl", "K"]);
    expect(formatShortcutBindingLabel("Enter", WIN)).toBe("Enter");
  });

  it("macOS labels use symbols in ⌃⌥⇧⌘ order joined by spaces", () => {
    expect(formatShortcutBindingLabel("CmdOrCtrl+Shift+p", MAC)).toBe("⇧ ⌘ P");
    expect(formatShortcutBindingLabel("Ctrl+Alt+p", MAC)).toBe("⌃ ⌥ P");
    expect(formatShortcutBindingLabelParts("AltGr+b", MAC)).toEqual(["⌃", "⌥", "B"]);
  });

  it("AltGr on Windows still shows Ctrl+Alt so the hint matches reality", () => {
    expect(formatShortcutBindingLabel("AltGr+b", WIN)).toBe("Ctrl+Alt+B");
  });

  it(' "=" displays as "+" (zoom semantics) and invalid bindings echo raw', () => {
    expect(formatShortcutBindingLabelParts("CmdOrCtrl+=", WIN)).toEqual(["Ctrl", "+"]);
    expect(formatShortcutBindingLabelParts("bogus++", WIN)).toEqual(["bogus++"]);
    expect(formatShortcutBindingLabel("bogus++", WIN)).toBe("bogus++");
  });

  it("platform detection covers platform string and UA, iOS included", () => {
    expect(isAppleKeyboardPlatform({ platform: "iPhone" })).toBe(true);
    expect(isAppleKeyboardPlatform({ platform: "Win32", userAgent: "Mac Safari" })).toBe(true);
    expect(isAppleKeyboardPlatform({ platform: "Linux x86_64", userAgent: "Firefox" })).toBe(false);
    expect(isAppleKeyboardPlatform({})).toBe(false);
  });

  it("formatCommandShortcutLabel follows the platform modifier", () => {
    expect(formatCommandShortcutLabel("k", WIN)).toBe("Ctrl+K");
    expect(formatCommandShortcutLabel("k", MAC)).toBe("⌘ K");
    expect(formatCommandShortcutLabel("[", MAC)).toBe("⌘ [");
    expect(formatCommandShortcutLabel("]", WIN)).toBe("Ctrl+]");
  });
});

describe("composer key actions", () => {
  const effective = { composerSend: ["Enter", "F9"], composerInsertNewline: ["Shift+Enter"] };

  it("resolves send/newline from the effective table, any key may be bound", () => {
    expect(resolveComposerKeyAction(ev({ key: "Enter" }), effective, WIN)).toBe("send");
    expect(resolveComposerKeyAction(ev({ key: "Enter", shiftKey: true }), effective, WIN)).toBe(
      "newline",
    );
    expect(resolveComposerKeyAction(ev({ key: "F9" }), effective, WIN)).toBe("send");
    expect(resolveComposerKeyAction(ev({ key: "x" }), effective, WIN)).toBeNull();
  });

  it("newline wins when both actions bind the same key (send is costlier to misfire)", () => {
    const overlap = { composerSend: ["F9"], composerInsertNewline: ["F9"] };
    expect(resolveComposerKeyAction(ev({ key: "F9" }), overlap, WIN)).toBe("newline");
  });

  it("IME-composing Enter never resolves to an action", () => {
    expect(
      resolveComposerKeyAction(ev({ key: "Enter", isComposing: true }), effective, WIN),
    ).toBeNull();
  });

  it("bare Enter falls through to newline only after send is rebound away", () => {
    expect(shouldBareEnterFallThroughToNewline(effective)).toBe(false);
    expect(shouldBareEnterFallThroughToNewline({ ...effective, composerSend: ["F9"] })).toBe(true);
    expect(shouldBareEnterFallThroughToNewline({ ...effective, composerSend: [] })).toBe(true);
  });
});

describe("input-adjacent pure helpers", () => {
  it("IME composing detection unions all three event shapes", () => {
    expect(isImeComposingKeyEvent({})).toBe(false);
    expect(isImeComposingKeyEvent({ isComposing: true })).toBe(true);
    expect(isImeComposingKeyEvent({ compositionActive: true })).toBe(true);
    expect(isImeComposingKeyEvent({ nativeEvent: { isComposing: true } })).toBe(true);
    expect(isImeComposingKeyEvent({ nativeEvent: { isComposing: false } })).toBe(false);
  });

  it("slash panel skips only history-navigation updates", () => {
    expect(shouldSlashPanelProcessUpdate(new Set([HISTORY_NAVIGATION_UPDATE_TAG]))).toBe(false);
    expect(shouldSlashPanelProcessUpdate(new Set(["zcode-programmatic"]))).toBe(true);
    expect(shouldSlashPanelProcessUpdate(new Set())).toBe(true);
  });

  it("picker-close focus restore is skipped on coarse touch devices", () => {
    expect(shouldRestoreChatInputFocusAfterPickerClose({ isCoarseTouchDevice: true })).toBe(false);
    expect(shouldRestoreChatInputFocusAfterPickerClose({ isCoarseTouchDevice: false })).toBe(true);
  });

  it("placeholder key: processing wins over empty history", () => {
    expect(resolveChatPlaceholderKey({ hasHistoryMessages: false, isTaskProcessing: true })).toBe(
      "chat.placeholder.followUpQueue",
    );
    expect(resolveChatPlaceholderKey({ hasHistoryMessages: false, isTaskProcessing: false })).toBe(
      "chat.placeholder.newTask",
    );
    expect(resolveChatPlaceholderKey({ hasHistoryMessages: true, isTaskProcessing: true })).toBe(
      "chat.placeholder.followUpQueue",
    );
    expect(resolveChatPlaceholderKey({ hasHistoryMessages: true, isTaskProcessing: false })).toBe(
      "chat.placeholder.followUpAsk",
    );
  });

  it("enter-submit resolution for mobile viewports", () => {
    expect(resolveChatEnterSubmits({ preferEnterNewline: true })).toBe(false);
    expect(resolveChatEnterSubmits({ preferEnterNewline: false })).toBe(true);
    expect(resolveChatEnterShortcut({ enterSubmits: true })).toBe("Enter");
    expect(resolveChatEnterShortcut({ enterSubmits: false })).toBeUndefined();
  });
});
