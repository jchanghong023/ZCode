// @vitest-environment jsdom
import { USER_INSTRUCTIONS_MAX_BYTES } from "@zcode/shared";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "bun:test";
import { render } from "../support/render.js";
import { AIReqSettingsPage } from "../../../packages/ui/src/aireq/settings/AIReqSettingsPage.js";
import type { SettingsSectionId } from "../../../packages/ui/src/lib/settingsNavigation.js";
import {
  Providers,
  buttonByLabel,
  click,
  flush,
  initEmployee,
  makeSource,
  polyfillDom,
  setControlValue,
} from "./helpers.js";

polyfillDom();

beforeEach(() => {
  initEmployee();
  window.history.replaceState(null, "", "/");
});

afterEach(() => {
  vi.restoreAllMocks();
});

function setup(section: SettingsSectionId = "personalization", active = true) {
  const source = makeSource(undefined, {
    promptState: { saved: { requirements: "旧指令" }, revision: 2 },
  });
  const onClose = vi.fn();
  const onSectionChange = vi.fn();
  const onHelp = vi.fn<(returnFocusTo?: HTMLButtonElement | null) => void>();
  type NavigationGuard = (navigate: () => void) => void;
  const guards: (NavigationGuard | null)[] = [];
  const onNavigationGuardChange = vi.fn((g: NavigationGuard | null) => {
    guards.push(g);
  });
  const tree = (sec = section, actNow = active) => (
    <Providers source={source}>
      <AIReqSettingsPage
        active={actNow}
        section={sec}
        onClose={onClose}
        onSectionChange={onSectionChange}
        onHelp={onHelp}
        onNavigationGuardChange={onNavigationGuardChange}
      />
    </Providers>
  );
  const view = render(tree());
  return { ...view, source, onClose, onSectionChange, onHelp, guards, tree };
}

function editor(): HTMLTextAreaElement {
  const el = document.querySelector<HTMLTextAreaElement>("#agent-system-prompt-append");
  if (!el) throw new Error("editor not found");
  return el;
}

async function makeDirty() {
  await flush(3);
  setControlValue(editor(), "未保存草稿");
  await flush(2);
}

function confirmDialog(): HTMLElement {
  const dialog = document.querySelector<HTMLElement>("[role='dialog']");
  if (!dialog) throw new Error("settings confirm dialog not rendered");
  // The leave-confirmation is the small dialog titled 保存更改？
  if (!dialog.textContent?.includes("保存更改？")) throw new Error("unexpected dialog");
  return dialog;
}

describe("AIReqSettingsPage", () => {
  it("renders the appearance section with its sidebar navigation", async () => {
    setup("appearance");
    await flush(3);
    expect(
      document.querySelector("[data-testid='aireq-settings']")?.getAttribute("data-active-section"),
    ).toBe("appearance");
    expect(document.body.textContent).toContain("外观");
    expect(buttonByLabel(document.body, "项目配置")).toBeTruthy();
    expect(buttonByLabel(document.body, "AI 配置")).toBeTruthy();
  });

  it("back button leaves immediately when there is no draft", async () => {
    const { onClose } = setup("personalization");
    await flush(3);
    await click(buttonByLabel(document.body, "返回工作区"));
    await flush(2);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(document.querySelector("[role='dialog']")).toBeNull();
  });

  it("navigating with a draft asks first; cancel keeps the draft and the section", async () => {
    const { onSectionChange } = setup();
    await makeDirty();
    await click(buttonByLabel(document.body, "项目配置"));
    await flush(3);
    expect(onSectionChange).not.toHaveBeenCalled();
    const dialog = confirmDialog();
    expect(dialog.textContent).toContain("当前更改尚未保存");

    await click(buttonByLabel(dialog, "取消"));
    await flush(2);
    expect(document.querySelector("[role='dialog']")).toBeNull();
    expect(editor().value).toBe("未保存草稿");

    await click(buttonByLabel(document.body, "项目配置"));
    await flush(3);
    const again = confirmDialog();
    await click(buttonByLabel(again, "丢弃"));
    await flush(3);
    expect(onSectionChange).toHaveBeenCalledWith("projects");
    expect(editor().value).toBe("旧指令");
  });

  it("save-and-leave persists through the draft actions before navigating", async () => {
    const { source, onSectionChange } = setup();
    await makeDirty();
    await click(buttonByLabel(document.body, "外观"));
    await flush(3);
    const dialog = confirmDialog();
    await click(buttonByLabel(dialog, "保存并离开"));
    await flush(4);
    expect(source.prompts!.save).toHaveBeenCalledWith(
      expect.objectContaining({ requirements: "未保存草稿" }),
      2,
    );
    expect(onSectionChange).toHaveBeenCalledWith("appearance");
    expect(document.querySelector("[role='dialog']")).toBeNull();
  });

  it("a failed save keeps the confirmation open with the settings-level error", async () => {
    const { source, onSectionChange } = setup();
    await makeDirty();
    vi.mocked(source.prompts!.save).mockRejectedValue(new Error("down"));
    await click(buttonByLabel(document.body, "项目配置"));
    await flush(3);
    await click(buttonByLabel(confirmDialog(), "保存并离开"));
    await flush(4);
    expect(onSectionChange).not.toHaveBeenCalled();
    expect(confirmDialog().textContent).toContain(
      "保存失败，请检查当前权限、大小限制或连接状态后重试。",
    );
  });

  it("oversized draft shows the blocked reason in the dialog and disables save there", async () => {
    setup();
    await flush(3);
    setControlValue(editor(), "x".repeat(USER_INSTRUCTIONS_MAX_BYTES + 5));
    await flush(2);
    await click(buttonByLabel(document.body, "项目配置"));
    await flush(3);
    const dialog = confirmDialog();
    expect(dialog.textContent).toContain("请缩短指令后再保存：需求 Agent（超出 5 字节）。");
    expect(buttonByLabel(dialog, "保存并离开").disabled).toBe(true);
    expect(buttonByLabel(dialog, "丢弃").disabled).toBe(false);
  });

  it("Ctrl+S saves the draft without navigating", async () => {
    const { source, onSectionChange } = setup();
    await makeDirty();
    await act(async () => {
      window.dispatchEvent(
        new KeyboardEvent("keydown", { key: "s", ctrlKey: true, bubbles: true, cancelable: true }),
      );
    });
    await flush(4);
    expect(source.prompts!.save).toHaveBeenCalledTimes(1);
    expect(onSectionChange).not.toHaveBeenCalled();
    expect(buttonByLabel(document.body, "保存").disabled).toBe(true);
  });

  it("beforeunload is blocked only while a draft exists", async () => {
    setup();
    await flush(3);
    const clean = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(clean);
    expect(clean.defaultPrevented).toBe(false);

    setControlValue(editor(), "脏草稿");
    await flush(2);
    const dirty = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(dirty);
    expect(dirty.defaultPrevented).toBe(true);
  });

  it("help button delegates to the owner with the button element", async () => {
    const { onHelp } = setup("appearance");
    await flush(3);
    const help = buttonByLabel(document.body, "帮助");
    await click(help);
    expect(onHelp).toHaveBeenCalledTimes(1);
    expect(onHelp.mock.calls[0]?.[0]).toBe(help);
  });

  it("registers the navigation guard while active and clears it when inactive", async () => {
    const { guards, rerender, tree } = setup();
    await flush(3);
    const registered = guards.filter(Boolean).at(-1);
    expect(typeof registered).toBe("function");

    rerender(tree("personalization", false));
    await flush(2);
    expect(guards.at(-1)).toBeNull();
  });

  it("the registered guard holds navigation until save or discard settles it once", async () => {
    const { guards, onSectionChange } = setup();
    await makeDirty();
    const guard = guards.at(-1);
    if (!guard) throw new Error("navigation guard not registered");
    const navigate = vi.fn();
    act(() => {
      guard(navigate);
    });
    await flush(2);
    expect(navigate).not.toHaveBeenCalled();
    await click(buttonByLabel(confirmDialog(), "丢弃"));
    await flush(3);
    expect(navigate).toHaveBeenCalledTimes(1);
    expect(onSectionChange).not.toHaveBeenCalled();
  });
});
