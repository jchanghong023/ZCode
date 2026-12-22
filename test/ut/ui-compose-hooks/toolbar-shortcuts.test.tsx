// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "bun:test";
import type { ZCodeConfigOption } from "../../../packages/shared/src/index.js";
import {
  getNextConfigSelectValue,
  resolveToolbarShortcutAction,
  useToolbarShortcutBindings,
} from "../../../packages/ui/src/v4/composer/toolbarShortcuts.js";
import { useConfirmDialogStore } from "../../../packages/ui/src/store/confirmDialogStore.js";
import { flush, renderHook } from "./harness.js";

const hoisted = vi.hoisted(() => ({
  effective: {} as Record<string, readonly string[]>,
}));

vi.mock("@/shortcuts/useShortcutBindings.js", () => ({
  useEffectiveShortcutBindings: () => hoisted.effective,
}));

function option(category: string, overrides: Partial<ZCodeConfigOption> = {}): ZCodeConfigOption {
  return {
    id: `opt-${category}`,
    name: category,
    category,
    type: "select",
    currentValue: "build",
    options: [
      { value: "build", name: "Build" },
      { value: "yolo", name: "Yolo" },
    ],
    ...overrides,
  };
}

function keyEvent(init: KeyboardEventInit & { key: string }): KeyboardEvent {
  return new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
}

type HookProps = Parameters<typeof useToolbarShortcutBindings>[0];

function setup(overrides: Partial<HookProps> = {}) {
  const props: HookProps = {
    hasAnyOption: true,
    toolbarDisabled: false,
    modelMenuDisabled: false,
    modelOption: option("model"),
    modeOption: option("mode"),
    thoughtOption: option("thought_level"),
    onOpenModelMenu: vi.fn(),
    onCycleSessionMode: vi.fn(),
    onCycleThoughtLevel: vi.fn(),
    ...overrides,
  };
  const hooked = renderHook((p: HookProps) => useToolbarShortcutBindings(p), props);
  return { ...hooked, props };
}

function press(event: KeyboardEvent): boolean {
  return window.dispatchEvent(event);
}

beforeEach(() => {
  hoisted.effective = {
    openModelMenu: ["Ctrl+m"],
    cycleSessionMode: ["Ctrl+Shift+m"],
    cycleThoughtLevel: ["Ctrl+t"],
  };
  useConfirmDialogStore.setState({ pendingRequest: undefined });
});

describe("getNextConfigSelectValue", () => {
  it("advances cyclically, wraps around, and falls back to first for unknown values", () => {
    const mode = option("mode");
    expect(getNextConfigSelectValue(mode)).toBe("yolo");
    expect(getNextConfigSelectValue({ ...mode, currentValue: "yolo" })).toBe("build");
    expect(getNextConfigSelectValue({ ...mode, currentValue: "gone" })).toBe("build");
    expect(
      getNextConfigSelectValue(option("mode", { options: [{ value: "only", name: "Only" }] })),
    ).toBe("only");
  });

  it("returns null for non-select or option-less configs", () => {
    expect(
      getNextConfigSelectValue(option("flag", { type: "boolean", currentValue: true })),
    ).toBeNull();
    expect(getNextConfigSelectValue(option("mode", { options: [] }))).toBeNull();
    expect(getNextConfigSelectValue(option("mode", { options: undefined }))).toBeNull();
  });
});

describe("resolveToolbarShortcutAction", () => {
  const state = {
    hasAnyOption: true,
    toolbarDisabled: false,
    modelMenuDisabled: false,
    modelOption: option("model"),
    modeOption: option("mode"),
    thoughtOption: option("thought_level"),
  };
  const event = (overrides: Record<string, unknown> = {}) => ({
    key: "m",
    ctrlKey: true,
    metaKey: false,
    shiftKey: false,
    altKey: false,
    defaultPrevented: false,
    repeat: false,
    isComposing: false,
    ...overrides,
  });

  it("resolves each default binding to its action", () => {
    expect(resolveToolbarShortcutAction(event() as never, hoisted.effective as never, state)).toBe(
      "openModelMenu",
    );
    expect(
      resolveToolbarShortcutAction(
        event({ key: "M", shiftKey: true }) as never,
        hoisted.effective as never,
        state,
      ),
    ).toBe("cycleSessionMode");
    expect(
      resolveToolbarShortcutAction(event({ key: "t" }) as never, hoisted.effective as never, state),
    ).toBe("cycleThoughtLevel");
  });

  it("guards: no options, disabled toolbar, prevented, repeat and IME composition all block", () => {
    const effective = hoisted.effective as never;
    expect(
      resolveToolbarShortcutAction(event() as never, effective, { ...state, hasAnyOption: false }),
    ).toBeNull();
    expect(
      resolveToolbarShortcutAction(event() as never, effective, {
        ...state,
        toolbarDisabled: true,
      }),
    ).toBeNull();
    expect(
      resolveToolbarShortcutAction(event({ defaultPrevented: true }) as never, effective, state),
    ).toBeNull();
    expect(
      resolveToolbarShortcutAction(event({ repeat: true }) as never, effective, state),
    ).toBeNull();
    expect(
      resolveToolbarShortcutAction(event({ isComposing: true }) as never, effective, state),
    ).toBeNull();
  });

  it("a disabled model menu blocks only the model action, not cycling", () => {
    const effective = hoisted.effective as never;
    const blocked = { ...state, modelMenuDisabled: true };
    expect(resolveToolbarShortcutAction(event() as never, effective, blocked)).toBeNull();
    expect(resolveToolbarShortcutAction(event({ key: "t" }) as never, effective, blocked)).toBe(
      "cycleThoughtLevel",
    );
  });

  it("skips actions whose option category does not match the command", () => {
    const mismatched = { ...state, modelOption: option("mode"), modeOption: option("model") };
    expect(
      resolveToolbarShortcutAction(event() as never, hoisted.effective as never, mismatched),
    ).toBeNull();
    expect(
      resolveToolbarShortcutAction(
        event({ key: "M", shiftKey: true }) as never,
        hoisted.effective as never,
        mismatched,
      ),
    ).toBeNull();
  });

  it("honors rebound bindings and ignores the old defaults", () => {
    const rebound = {
      openModelMenu: ["Ctrl+o"],
      cycleSessionMode: [],
      cycleThoughtLevel: ["Alt+t"],
    };
    expect(resolveToolbarShortcutAction(event() as never, rebound as never, state)).toBeNull();
    expect(
      resolveToolbarShortcutAction(event({ key: "o" }) as never, rebound as never, state),
    ).toBe("openModelMenu");
    expect(
      resolveToolbarShortcutAction(
        event({ key: "M", shiftKey: true }) as never,
        rebound as never,
        state,
      ),
    ).toBeNull();
  });
});

describe("useToolbarShortcutBindings", () => {
  it("Ctrl+M opens the model menu and prevents the default", async () => {
    const hooked = setup();
    const event = keyEvent({ key: "m", ctrlKey: true });
    const notPrevented = press(event);
    expect(hooked.props.onOpenModelMenu).toHaveBeenCalledTimes(1);
    expect(event.defaultPrevented).toBe(true);
    expect(notPrevented).toBe(false);
    await flush();
  });

  it("Ctrl+Shift+M cycles the mode and Ctrl+T cycles the thought level", async () => {
    const hooked = setup();
    press(keyEvent({ key: "M", ctrlKey: true, shiftKey: true }));
    expect(hooked.props.onCycleSessionMode).toHaveBeenCalledTimes(1);
    expect(hooked.props.onOpenModelMenu).not.toHaveBeenCalled();
    press(keyEvent({ key: "t", ctrlKey: true }));
    expect(hooked.props.onCycleThoughtLevel).toHaveBeenCalledTimes(1);
    await flush();
  });

  it("plain keys and unrelated chords do nothing", async () => {
    const hooked = setup();
    press(keyEvent({ key: "m" }));
    press(keyEvent({ key: "m", altKey: true }));
    press(keyEvent({ key: "x", ctrlKey: true }));
    expect(hooked.props.onOpenModelMenu).not.toHaveBeenCalled();
    expect(hooked.props.onCycleSessionMode).not.toHaveBeenCalled();
    expect(hooked.props.onCycleThoughtLevel).not.toHaveBeenCalled();
  });

  it("disabled toolbar and disabled model menu suppress their actions", async () => {
    const disabled = setup({ toolbarDisabled: true });
    press(keyEvent({ key: "m", ctrlKey: true }));
    press(keyEvent({ key: "t", ctrlKey: true }));
    expect(disabled.props.onOpenModelMenu).not.toHaveBeenCalled();
    expect(disabled.props.onCycleThoughtLevel).not.toHaveBeenCalled();
    disabled.unmount();

    const menuDisabled = setup({ modelMenuDisabled: true });
    press(keyEvent({ key: "m", ctrlKey: true }));
    expect(menuDisabled.props.onOpenModelMenu).not.toHaveBeenCalled();
    press(keyEvent({ key: "t", ctrlKey: true }));
    expect(menuDisabled.props.onCycleThoughtLevel).toHaveBeenCalledTimes(1);
  });

  it("repeat and IME-composing keydowns are ignored", async () => {
    const hooked = setup();
    press(keyEvent({ key: "m", ctrlKey: true, repeat: true }));
    press(keyEvent({ key: "m", ctrlKey: true, isComposing: true }));
    expect(hooked.props.onOpenModelMenu).not.toHaveBeenCalled();
  });

  it("nothing is bound while the composer has no options; binding appears when options arrive", async () => {
    const hooked = setup({
      hasAnyOption: false,
      modelOption: undefined,
      modeOption: undefined,
      thoughtOption: undefined,
    });
    press(keyEvent({ key: "m", ctrlKey: true }));
    expect(hooked.props.onOpenModelMenu).not.toHaveBeenCalled();

    hooked.rerenderProps({
      ...hooked.props,
      hasAnyOption: true,
      modelOption: option("model"),
    });
    press(keyEvent({ key: "m", ctrlKey: true }));
    expect(hooked.props.onOpenModelMenu).toHaveBeenCalledTimes(1);
  });

  it("an open confirmation dialog swallows toolbar shortcuts", async () => {
    const hooked = setup();
    useConfirmDialogStore.setState({
      pendingRequest: { resolve: () => undefined },
    });
    press(keyEvent({ key: "m", ctrlKey: true }));
    expect(hooked.props.onOpenModelMenu).not.toHaveBeenCalled();

    useConfirmDialogStore.setState({ pendingRequest: undefined });
    press(keyEvent({ key: "m", ctrlKey: true }));
    expect(hooked.props.onOpenModelMenu).toHaveBeenCalledTimes(1);
  });

  it("uses the latest callbacks after rerender and detaches on unmount", async () => {
    const first = setup();
    press(keyEvent({ key: "m", ctrlKey: true }));
    expect(first.props.onOpenModelMenu).toHaveBeenCalledTimes(1);

    const nextOpen = vi.fn();
    first.rerenderProps({ ...first.props, onOpenModelMenu: nextOpen });
    press(keyEvent({ key: "m", ctrlKey: true }));
    expect(nextOpen).toHaveBeenCalledTimes(1);
    expect(first.props.onOpenModelMenu).toHaveBeenCalledTimes(1);

    first.unmount();
    press(keyEvent({ key: "m", ctrlKey: true }));
    expect(nextOpen).toHaveBeenCalledTimes(1);
    await flush();
  });

  it("follows rebinding of the effective shortcut table", async () => {
    const hooked = setup();
    hoisted.effective = { ...hoisted.effective, openModelMenu: ["Ctrl+o"] };
    hooked.rerenderProps(hooked.props);
    press(keyEvent({ key: "m", ctrlKey: true }));
    expect(hooked.props.onOpenModelMenu).not.toHaveBeenCalled();
    press(keyEvent({ key: "o", ctrlKey: true }));
    expect(hooked.props.onOpenModelMenu).toHaveBeenCalledTimes(1);
  });

  it("missing options for an action leave that shortcut inert", async () => {
    const hooked = setup({ modeOption: undefined, thoughtOption: undefined });
    press(keyEvent({ key: "M", ctrlKey: true, shiftKey: true }));
    press(keyEvent({ key: "t", ctrlKey: true }));
    expect(hooked.props.onCycleSessionMode).not.toHaveBeenCalled();
    expect(hooked.props.onCycleThoughtLevel).not.toHaveBeenCalled();
    press(keyEvent({ key: "m", ctrlKey: true }));
    expect(hooked.props.onOpenModelMenu).toHaveBeenCalledTimes(1);
    await flush();
  });
});
