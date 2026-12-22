import { describe, expect, it } from "bun:test";
import {
  getDefaultShortcutBindings,
  isValidShortcutBinding,
  normalizeShortcutKey,
  parseShortcutBinding,
  serializeShortcutBinding,
  SHORTCUT_COMMANDS,
  type ParsedShortcutBinding,
} from "../../../packages/shared/src/shortcutCommands.js";

const NO_MODS: ParsedShortcutBinding = {
  cmdOrCtrl: false,
  ctrl: false,
  alt: false,
  shift: false,
  altGr: false,
  key: "a",
};

describe("shortcut command table", () => {
  it("has unique ids, valid channels/scopes and only canonical default bindings", () => {
    const ids = SHORTCUT_COMMANDS.map((entry) => entry.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const entry of SHORTCUT_COMMANDS) {
      expect(["window", "menu"], entry.id).toContain(entry.channel);
      if (entry.scope !== undefined) {
        expect(entry.scope, entry.id).toBe("composer");
        expect(entry.channel, entry.id).toBe("window");
      }
      expect(entry.defaultBindings.length, entry.id).toBeGreaterThan(0);
      for (const binding of entry.defaultBindings) {
        expect(isValidShortcutBinding(binding), `${entry.id}: ${binding}`).toBe(true);
      }
    }
  });

  it("confines composer-scoped commands to the two composer commands", () => {
    const composerIds = SHORTCUT_COMMANDS.filter((entry) => entry.scope === "composer").map(
      (entry) => entry.id,
    );
    expect(composerIds.sort()).toEqual(["composerInsertNewline", "composerSend"]);
    expect(getDefaultShortcutBindings("composerSend")).toEqual(["Enter"]);
    expect(getDefaultShortcutBindings("composerInsertNewline")).toEqual(["Shift+Enter"]);
  });

  it("gives no default bindings collide across different commands on the same channel setup", () => {
    // A binding owned by two commands would make dispatch ambiguous regardless of channel.
    const ownerByBinding = new Map<string, string>();
    for (const entry of SHORTCUT_COMMANDS) {
      for (const binding of entry.defaultBindings) {
        const previous = ownerByBinding.get(binding);
        expect(previous === undefined || previous === entry.id, binding).toBe(true);
        ownerByBinding.set(binding, entry.id);
      }
    }
  });

  it("returns defaults by exact id and an empty list for unknown ids", () => {
    expect(getDefaultShortcutBindings("openCommandCenter")).toEqual([
      "CmdOrCtrl+k",
      "CmdOrCtrl+Shift+p",
    ]);
    expect(getDefaultShortcutBindings("openSettings")).toEqual(["CmdOrCtrl+,"]);
    expect(getDefaultShortcutBindings("openModelMenu")).toEqual(["Ctrl+m"]);
    expect(getDefaultShortcutBindings("newTask")).toEqual(["CmdOrCtrl+n"]);
    expect(getDefaultShortcutBindings("OpenSettings")).toEqual([]);
    expect(getDefaultShortcutBindings("")).toEqual([]);
    expect(getDefaultShortcutBindings("toggleEverything")).toEqual([]);
  });
});

describe("normalizeShortcutKey", () => {
  it("accepts lowercase letters, digits, symbols, F-keys and named keys", () => {
    for (const key of [
      "a",
      "z",
      "0",
      "9",
      "[",
      "]",
      "=",
      "-",
      ",",
      ".",
      "/",
      ";",
      "'",
      "\\",
      "`",
    ]) {
      expect(normalizeShortcutKey(key), key).toBe(key);
    }
    for (let n = 1; n <= 12; n += 1) {
      expect(normalizeShortcutKey(`F${n}`)).toBe(`F${n}`);
    }
    for (const key of [
      "ArrowUp",
      "ArrowDown",
      "ArrowLeft",
      "ArrowRight",
      "Home",
      "End",
      "PageUp",
      "PageDown",
      "Delete",
      "Insert",
      "Enter",
    ]) {
      expect(normalizeShortcutKey(key), key).toBe(key);
    }
  });

  it("aliases menu spellings to equals/minus", () => {
    expect(normalizeShortcutKey("Plus")).toBe("=");
    expect(normalizeShortcutKey("Equal")).toBe("=");
    expect(normalizeShortcutKey("Minus")).toBe("-");
  });

  it("rejects uppercase letters, unknown names and non-keys", () => {
    for (const bad of [
      "A",
      "K",
      "F13",
      "F0",
      "f1",
      "Escape",
      "Tab",
      "Space",
      "Backspace",
      "plus",
      "PLUS",
      "+",
      " ",
      "",
      "ab",
      "Cmd",
      "é",
    ]) {
      expect(normalizeShortcutKey(bad), JSON.stringify(bad)).toBeNull();
    }
  });
});

describe("parseShortcutBinding", () => {
  it("parses modifier-less and fully-modified bindings in any modifier order", () => {
    expect(parseShortcutBinding("Enter")).toEqual({ ...NO_MODS, key: "Enter" });
    expect(parseShortcutBinding("a")).toEqual({ ...NO_MODS, key: "a" });
    expect(parseShortcutBinding("CmdOrCtrl+k")).toEqual({ ...NO_MODS, cmdOrCtrl: true, key: "k" });
    expect(parseShortcutBinding("Shift+CmdOrCtrl+p")).toEqual({
      ...NO_MODS,
      cmdOrCtrl: true,
      shift: true,
      key: "p",
    });
    expect(parseShortcutBinding("AltGr+Ctrl+Alt+Shift+CmdOrCtrl+F5")).toEqual({
      cmdOrCtrl: true,
      ctrl: true,
      alt: true,
      shift: true,
      altGr: true,
      key: "F5",
    });
    expect(parseShortcutBinding("Ctrl+Plus")).toEqual({ ...NO_MODS, ctrl: true, key: "=" });
    expect(parseShortcutBinding("Ctrl+Minus")).toEqual({ ...NO_MODS, ctrl: true, key: "-" });
    expect(parseShortcutBinding("CmdOrCtrl+Shift+[")).toEqual({
      ...NO_MODS,
      cmdOrCtrl: true,
      shift: true,
      key: "[",
    });
  });

  it("rejects duplicate/unknown modifiers, stray separators and non-canonical keys", () => {
    for (const bad of [
      "",
      "+",
      "CmdOrCtrl+",
      "CmdOrCtrl++k",
      "+k",
      "Ctrl+Ctrl+k",
      "Shift+Shift+Enter",
      "Meta+k",
      "Command+k",
      "Super+k",
      "cmdorctrl+k",
      "CmdOrCtrl+K",
      "Ctrl+A",
      "Ctrl+Escape",
      "Ctrl+F13",
      "Ctrl+ab",
      "Ctrl+ ",
      "Ctrl+k+extra",
    ]) {
      expect(parseShortcutBinding(bad), JSON.stringify(bad)).toBeNull();
    }
  });
});

describe("serializeShortcutBinding and isValidShortcutBinding", () => {
  it("serialises modifiers in canonical order with a normalised key", () => {
    expect(serializeShortcutBinding({ ...NO_MODS, key: "Enter" })).toBe("Enter");
    expect(
      serializeShortcutBinding({
        altGr: true,
        shift: true,
        alt: true,
        ctrl: true,
        cmdOrCtrl: true,
        key: "F5",
      }),
    ).toBe("CmdOrCtrl+Ctrl+Alt+Shift+AltGr+F5");
    expect(serializeShortcutBinding({ ...NO_MODS, ctrl: true, key: "Plus" })).toBe("Ctrl+=");
    expect(serializeShortcutBinding({ ...NO_MODS, shift: true, key: "ArrowUp" })).toBe(
      "Shift+ArrowUp",
    );
    expect(serializeShortcutBinding({ ...NO_MODS, key: "A" })).toBeNull();
    expect(serializeShortcutBinding({ ...NO_MODS, key: "Escape" })).toBeNull();
    expect(serializeShortcutBinding({ ...NO_MODS, key: "" })).toBeNull();
  });

  it("round-trips every parseable binding into canonical form", () => {
    const samples = [
      "Enter",
      "Shift+Enter",
      "CmdOrCtrl+k",
      "CmdOrCtrl+Shift+p",
      "Ctrl+m",
      "Ctrl+Shift+m",
      "CmdOrCtrl+=",
      "CmdOrCtrl+-",
      "CmdOrCtrl+Shift+[",
      "AltGr+F12",
      "PageDown",
    ];
    for (const binding of samples) {
      const parsed = parseShortcutBinding(binding);
      expect(parsed, binding).not.toBeNull();
      if (parsed) {
        expect(serializeShortcutBinding(parsed), binding).toBe(binding);
      }
      expect(isValidShortcutBinding(binding), binding).toBe(true);
    }
  });

  it("only accepts the exact canonical serialisation as valid", () => {
    for (const bad of [
      "Shift+CmdOrCtrl+p",
      "Ctrl+CmdOrCtrl+k",
      "Ctrl+K",
      "Meta+k",
      "k+Ctrl",
      "",
      "Ctrl+Plus",
      "CmdOrCtrl++k",
    ]) {
      expect(isValidShortcutBinding(bad), JSON.stringify(bad)).toBe(false);
    }
    // Parseable but non-canonical modifier order is not a valid persisted binding.
    expect(parseShortcutBinding("Shift+CmdOrCtrl+p")).not.toBeNull();
  });
});
