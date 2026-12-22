// @vitest-environment jsdom
import { act } from "react";
import type * as ReactModule from "react";
import { createEditor } from "lexical";
import type { LexicalChatInputHandle } from "../../../packages/ui/src/LexicalChatInput.js";
import { beforeEach, describe, expect, it, vi } from "bun:test";
import { TooltipProvider } from "../../../packages/ui/src/components/ui/tooltip.js";
import { ZCodeIntlProvider } from "../../../packages/ui/src/i18n/IntlProvider.js";
import { render } from "../support/render.js";

const h = vi.hoisted(() => ({
  coarse: false,
  cameraAvailable: false,
  detectCamera: undefined as Promise<boolean> | undefined,
  files: {
    items: [] as Array<Record<string, unknown>>,
    loading: false,
    error: null as Error | null,
    title: "Files",
    emptyText: "no files",
  },
  sessions: {
    items: [] as Array<Record<string, unknown>>,
    loading: false,
    error: null as Error | null,
    title: "Sessions",
    emptyText: "no sessions",
  },
}));

vi.mock("@/mentions/providers/fileMentionProvider.js", () => ({
  // 4th arg is the enabled gate: a disabled provider yields no items.
  useFileMentionProvider: (_ws: string, _id: unknown, _q: string, enabled: boolean) =>
    enabled ? h.files : { ...h.files, items: [], loading: false, error: null },
}));
vi.mock("@/mentions/providers/sessionsMentionProvider.js", () => ({
  useSessionsMentionProvider: (
    _p: unknown,
    _ws: string,
    _id: unknown,
    _q: string,
    enabled: boolean,
  ) => (enabled ? h.sessions : { ...h.sessions, items: [], loading: false, error: null }),
}));
vi.mock("@/v4/activeTaskProvider.js", () => ({
  useConversationActiveTaskProvider: () => ({}),
}));
vi.mock("@/lib/cameraAvailability.js", () => ({
  detectCameraAvailability: () => h.detectCamera ?? Promise.resolve(h.cameraAvailable),
}));
vi.mock("@/lib/mobileTextInput.js", () => ({
  useIsCoarseTouchDevice: () => h.coarse,
}));
vi.mock("@/mentions/components/ContextMentionOptionContent.js", async () => {
  const React = await vi.importActual<typeof ReactModule>("react");
  return {
    ContextMentionOptionContent: ({ item }: { item: { label: string } }) =>
      React.createElement("span", null, item.label),
  };
});
vi.mock("@/mentions/components/MentionPanel.js", async () => {
  const React = await vi.importActual<typeof ReactModule>("react");
  interface Opt {
    id: string;
    label?: string;
    content?: React.ReactNode;
    disabled?: boolean;
  }
  interface Section {
    id: string;
    title: string;
    options: Opt[];
    errorText?: string | null;
    loading?: boolean;
    loadingText?: string;
  }
  function MentionPanel(props: {
    sections: Section[];
    selectedIndex: number;
    onSelect: (index: number) => void;
    footer?: React.ReactNode;
  }) {
    let flat = 0;
    return React.createElement(
      "div",
      { "data-mention-panel": "" },
      props.sections.map((section) =>
        React.createElement(
          "div",
          { key: section.id, "data-section": section.id },
          React.createElement("span", null, section.title),
          section.errorText
            ? React.createElement("span", { "data-error": "" }, section.errorText)
            : null,
          section.loading
            ? React.createElement("span", { "data-loading": "" }, section.loadingText ?? "loading")
            : null,
          section.options.map((option) => {
            const index = flat++;
            return React.createElement(
              "button",
              {
                key: option.id,
                type: "button",
                "data-option-index": index,
                "data-selected": String(index === props.selectedIndex),
                "data-disabled": String(Boolean(option.disabled)),
                onClick: () => props.onSelect(index),
              },
              option.content ?? option.label,
            );
          }),
        ),
      ),
      props.footer,
    );
  }
  return { MentionPanel };
});
vi.mock("@/prompt-editor/CameraCaptureDialog.js", async () => {
  const React = await vi.importActual<typeof ReactModule>("react");
  function CameraCaptureDialog(props: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    onCapture: (file: File) => void;
  }) {
    if (!props.open) return null;
    return React.createElement(
      "div",
      { "data-camera-dialog": "" },
      "拍照",
      React.createElement(
        "button",
        {
          type: "button",
          "data-camera-capture": "",
          onClick: () => props.onCapture(new File(["x"], "shot.png", { type: "image/png" })),
        },
        "拍摄",
      ),
      React.createElement(
        "button",
        { type: "button", "data-camera-cancel": "", onClick: () => props.onOpenChange(false) },
        "取消",
      ),
    );
  }
  return { CameraCaptureDialog };
});

import {
  ChatPromptActionMenu,
  openAttachmentPicker,
} from "../../../packages/ui/src/prompt-editor/ChatPromptActionMenu.js";

const editorState = createEditor().getEditorState();
function mount(props: Partial<Parameters<typeof ChatPromptActionMenu>[0]> = {}) {
  const api = {
    insertMention: vi.fn<LexicalChatInputHandle["insertMention"]>(),
    getEditorState: vi.fn(() => editorState),
    focus: vi.fn(),
    getMarkdown: () => "",
    clear: vi.fn(),
    clearHistory: vi.fn(),
    appendText: vi.fn(),
    prependDraftText: vi.fn(() => false),
    prependMentionIfMissing: vi.fn(() => false),
    setMention: vi.fn(),
    setText: vi.fn(),
    setEditorStateJson: vi.fn(),
  } satisfies LexicalChatInputHandle;
  const view = render(
    <ZCodeIntlProvider>
      <TooltipProvider>
        <ChatPromptActionMenu
          actionMenuTitle="Add"
          attachmentOnly={false}
          inputApiRef={{ current: api }}
          workspacePath="/ws"
          sessionId="s1"
          container={null}
          showContext
          {...props}
        />
      </TooltipProvider>
    </ZCodeIntlProvider>,
  );
  return { ...view, api };
}

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}
function trigger(): HTMLButtonElement {
  const el = document.querySelector<HTMLButtonElement>('button[aria-label="Add"]');
  if (!el) throw new Error(`trigger not found: ${document.body.textContent?.slice(0, 300)}`);
  return el;
}
function openMenu() {
  act(() => {
    trigger().click();
  });
}
function buttonByText(text: string): HTMLButtonElement {
  const el = [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
    b.textContent?.trim().includes(text),
  );
  if (!el)
    throw new Error(`button "${text}" not found: ${document.body.textContent?.slice(0, 400)}`);
  return el;
}
function keydown(el: Element, key: string, init: KeyboardEventInit = {}) {
  act(() => {
    el.dispatchEvent(
      new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init }),
    );
  });
}

function fileItem(label: string, extra: Record<string, unknown> = {}) {
  return {
    id: `id-${label}`,
    category: "files",
    label,
    description: label,
    value: label,
    markdown: `@${label}`,
    ...extra,
  };
}

beforeEach(() => {
  h.coarse = false;
  h.cameraAvailable = false;
  h.detectCamera = undefined;
  h.files = { items: [], loading: false, error: null, title: "Files", emptyText: "no files" };
  h.sessions = {
    items: [],
    loading: false,
    error: null,
    title: "Sessions",
    emptyText: "no sessions",
  };
  const proto = HTMLElement.prototype as unknown as Record<string, unknown>;
  proto.hasPointerCapture ??= () => false;
  proto.setPointerCapture ??= () => {};
  proto.releasePointerCapture ??= () => {};
  proto.scrollIntoView ??= () => {};
  if (typeof globalThis.ResizeObserver === "undefined") {
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
  }
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => ({
      matches: false,
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
    })),
  );
});

describe("openAttachmentPicker", () => {
  it("photo: image accept, multiple allowed, no capture attribute", () => {
    const input = document.createElement("input");
    input.click = vi.fn();
    openAttachmentPicker(input, "photo");
    expect(input.accept).toBe("image/*");
    expect(input.multiple).toBe(true);
    expect(input.hasAttribute("capture")).toBe(false);
    expect(input.click).toHaveBeenCalled();
  });

  it("camera: single capture with environment hint", () => {
    const input = document.createElement("input");
    input.click = vi.fn();
    openAttachmentPicker(input, "camera");
    expect(input.accept).toBe("image/*");
    expect(input.multiple).toBe(false);
    expect(input.getAttribute("capture")).toBe("environment");
  });

  it("file: clears accept and allows multiple files", () => {
    const input = document.createElement("input");
    input.accept = "image/*";
    input.setAttribute("capture", "environment");
    input.click = vi.fn();
    openAttachmentPicker(input, "file");
    expect(input.accept).toBe("");
    expect(input.multiple).toBe(true);
    expect(input.hasAttribute("capture")).toBe(false);
  });
});

describe("ChatPromptActionMenu attachment-only mode", () => {
  const attachment = () => ({ label: "Attach", onSelect: vi.fn(), menuItemTestId: "attach-file" });

  it("hides the camera entry on desktop without a detected camera", async () => {
    mount({ attachmentOnly: true, attachmentAction: attachment() });
    openMenu();
    await flush();
    expect(buttonByText("上传照片")).toBeTruthy();
    expect(buttonByText("上传文件")).toBeTruthy();
    expect(
      [...document.querySelectorAll("button")].some((b) => b.textContent?.includes("拍照")),
    ).toBe(false);
  });

  it("shows the camera entry once a camera is detected and selects photo/file kinds", async () => {
    h.cameraAvailable = true;
    const action = attachment();
    mount({ attachmentOnly: true, attachmentAction: action });
    await flush();
    openMenu();
    await flush();
    act(() => {
      buttonByText("拍照").click();
    });
    expect(action.onSelect).toHaveBeenCalledWith("camera");
    openMenu();
    await flush();
    act(() => {
      buttonByText("上传照片").click();
    });
    expect(action.onSelect).toHaveBeenCalledWith("photo");
    openMenu();
    await flush();
    const fileBtn = document.querySelector<HTMLButtonElement>('[data-testid="attach-file"]');
    expect(fileBtn?.textContent).toContain("上传文件");
    act(() => {
      fileBtn?.click();
    });
    expect(action.onSelect).toHaveBeenCalledWith("file");
  });

  it("routes desktop capture to the preview dialog instead of the file picker", async () => {
    h.cameraAvailable = true;
    const action = { ...attachment(), onCameraCapture: vi.fn() };
    mount({ attachmentOnly: true, attachmentAction: action });
    await flush();
    openMenu();
    await flush();
    act(() => {
      buttonByText("拍照").click();
    });
    expect(action.onSelect).not.toHaveBeenCalled();
    expect(document.querySelector("[data-camera-dialog]")).toBeTruthy();
    act(() => {
      document.querySelector<HTMLButtonElement>("[data-camera-capture]")?.click();
    });
    expect(action.onCameraCapture).toHaveBeenCalledTimes(1);
    const files = action.onCameraCapture.mock.calls[0]![0] as File[];
    expect(files).toHaveLength(1);
    expect(files[0]?.name).toBe("shot.png");
  });

  it("on coarse-touch devices camera uses the system picker even when capture callback exists", async () => {
    h.coarse = true;
    const action = { ...attachment(), onCameraCapture: vi.fn() };
    mount({ attachmentOnly: true, attachmentAction: action });
    openMenu();
    await flush();
    act(() => {
      buttonByText("拍照").click();
    });
    expect(action.onSelect).toHaveBeenCalledWith("camera");
    expect(action.onCameraCapture).not.toHaveBeenCalled();
  });

  it("a newly detected camera becomes selectable even with the attachment menu already open", async () => {
    const pending = Promise.withResolvers<boolean>();
    h.detectCamera = pending.promise;
    const onSelect = vi.fn();
    mount({ attachmentOnly: true, attachmentAction: { label: "Attach", onSelect } });
    openMenu();
    expect(
      [...document.querySelectorAll("button")].map((button) => button.textContent),
    ).not.toContain("拍照");
    await act(async () => {
      pending.resolve(true);
    });
    act(() => {
      buttonByText("拍照").click();
    });
    expect(onSelect).toHaveBeenCalledExactlyOnceWith("camera");
  });

  it("disabled trigger cannot open the menu", async () => {
    mount({
      attachmentOnly: true,
      attachmentAction: attachment(),
      disabled: true,
      disabledReason: "locked",
    });
    expect(trigger().disabled).toBe(true);
    expect(trigger().title).toBe("locked");
    act(() => {
      trigger().click();
    });
    await flush();
    expect(
      [...document.querySelectorAll("button")].some((b) => b.textContent?.includes("上传照片")),
    ).toBe(false);
  });

  it("Tab from the last choice returns focus to the trigger and closes; Shift+Tab from the first does too", async () => {
    h.cameraAvailable = true;
    mount({ attachmentOnly: true, attachmentAction: attachment() });
    await flush();
    openMenu();
    await flush();
    const last = buttonByText("上传文件");
    keydown(buttonByText("上传照片"), "ArrowLeft");
    keydown(buttonByText("上传照片"), "Tab");
    expect(last.isConnected).toBe(true);
    keydown(last, "Tab");
    expect(document.activeElement).toBe(trigger());
    await flush();
    expect(
      [...document.querySelectorAll("button")].some((b) => b.textContent?.includes("上传照片")),
    ).toBe(false);

    openMenu();
    await flush();
    keydown(buttonByText("拍照"), "Tab", { shiftKey: true });
    expect(document.activeElement).toBe(trigger());
  });
});

describe("ChatPromptActionMenu mention mode", () => {
  it("clicking the attachment row selects file instead of inserting a mention", async () => {
    h.files.items = [fileItem("a.ts")];
    const onSelect = vi.fn();
    const { api } = mount({
      attachmentOnly: false,
      attachmentAction: { label: "Attach", onSelect },
    });
    openMenu();
    await flush();
    const attachBtn = [...document.querySelectorAll<HTMLButtonElement>("[data-option-index]")][0]!;
    expect(attachBtn.textContent).toContain("Attach");
    act(() => {
      attachBtn.click();
    });
    expect(onSelect).toHaveBeenCalledWith("file");
    expect(api.insertMention).not.toHaveBeenCalled();
  });

  it("clicking a file mention inserts it at the captured editor state and refocuses the editor", async () => {
    const item = fileItem("notes.md");
    h.files.items = [item];
    const { api } = mount({ attachmentOnly: false });
    openMenu();
    await flush();
    expect(api.getEditorState).toHaveBeenCalled();
    const btn = [...document.querySelectorAll<HTMLButtonElement>("[data-option-index]")].find((b) =>
      b.textContent?.includes("notes.md"),
    )!;
    act(() => {
      btn.click();
    });
    expect(api.insertMention).toHaveBeenCalledWith(
      expect.objectContaining({ label: "notes.md" }),
      editorState,
    );
    // Radix dispatches close autofocus from a timer after the focus scope unmounts.
    await act(async () => {
      const { promise, resolve } = Promise.withResolvers<void>();
      setTimeout(resolve, 0);
      await promise;
    });
    expect(api.focus).toHaveBeenCalled();
  });

  it.each(["Tab", " "])(
    "inserts the highlighted mention with %j from an anchored panel",
    async (key) => {
      h.files.items = [fileItem("workspace.md")];
      const anchor = document.createElement("div");
      anchor.getBoundingClientRect = () => new DOMRect(60, 120, 300, 20);
      const { api } = mount({ container: anchor });
      openMenu();
      await flush();
      const first = document.querySelector<HTMLElement>('[data-option-index="0"]');
      if (!first) throw new Error("mention suggestion not rendered");
      keydown(first, key);
      expect(api.insertMention).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ markdown: "@workspace.md" }),
        editorState,
      );
      expect(first.isConnected).toBe(false);
    },
  );

  it("without an attachment action the first option is the first mention", async () => {
    h.files.items = [fileItem("first.ts"), fileItem("second.ts")];
    const { api } = mount({ attachmentOnly: false });
    openMenu();
    await flush();
    const first = document.querySelector<HTMLButtonElement>('[data-option-index="0"]')!;
    act(() => {
      first.click();
    });
    expect(api.insertMention).toHaveBeenCalledWith(
      expect.objectContaining({ label: "first.ts" }),
      editorState,
    );
  });

  it("ArrowDown/ArrowUp move selection with wrap-around and Enter selects; disabled rows are skipped", async () => {
    h.files.items = [
      fileItem("one.ts"),
      fileItem("blocked.ts", { disabled: true }),
      fileItem("three.ts"),
    ];
    const { api } = mount({ attachmentOnly: false });
    openMenu();
    await flush();
    const panel = document.querySelector("[data-mention-panel]")!;
    const selected = () =>
      document
        .querySelector<HTMLButtonElement>('[data-selected="true"]')
        ?.getAttribute("data-option-index");
    expect(selected()).toBe("0");
    keydown(panel, "ArrowDown");
    // index 1 is disabled, so selection jumps to 2
    expect(selected()).toBe("2");
    keydown(panel, "ArrowDown");
    expect(selected()).toBe("0");
    keydown(panel, "ArrowUp");
    expect(selected()).toBe("2");
    keydown(panel, "Enter");
    expect(api.insertMention).toHaveBeenCalledWith(
      expect.objectContaining({ label: "three.ts" }),
      editorState,
    );
  });

  it("clicking a disabled mention does not insert", async () => {
    h.files.items = [fileItem("blocked.ts", { disabled: true })];
    const { api } = mount({ attachmentOnly: false });
    openMenu();
    await flush();
    act(() => {
      document.querySelector<HTMLButtonElement>('[data-option-index="0"]')?.click();
    });
    expect(api.insertMention).not.toHaveBeenCalled();
  });

  it("provider errors and loading states surface in their sections", async () => {
    h.files.error = new Error("files exploded");
    h.sessions.loading = true;
    mount({ attachmentOnly: false });
    openMenu();
    await flush();
    expect(document.querySelector('[data-section="files"] [data-error]')?.textContent).toBe(
      "files exploded",
    );
    expect(document.querySelector('[data-section="sessions"] [data-loading]')).toBeTruthy();
  });

  it("footer shortcut hints render in mention mode", async () => {
    mount({ attachmentOnly: false });
    openMenu();
    await flush();
    const panel = document.querySelector("[data-mention-panel]");
    expect(panel?.textContent).toContain("@");
    expect(panel?.textContent).toContain("/");
    expect(panel?.textContent).toContain("$");
  });

  it("hidden context (showContext=false) keeps file/session groups out", async () => {
    h.files.items = [fileItem("hidden.ts")];
    mount({ attachmentOnly: false, showContext: false });
    openMenu();
    await flush();
    expect(document.querySelectorAll("[data-option-index]").length).toBe(0);
  });
});
