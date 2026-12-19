// Lexical 编辑器集成测试宿主：真实 Intl/Service 上下文 + 可控的目录/搜索面。
import { act, type ReactNode, type RefObject } from "react";
import { ZCodeIntlProvider } from "../../../packages/ui/src/i18n/IntlProvider.js";
import { ServiceProvider } from "../../../packages/ui/src/hooks/useServices.js";
import { TooltipProvider } from "../../../packages/ui/src/components/ui/tooltip.js";
import {
  LexicalChatInput,
  type LexicalChatInputHandle,
} from "../../../packages/ui/src/LexicalChatInput.js";
import type { ConversationCommandCatalogEntry } from "../../../packages/shared/src/zcode-protocol-v4/index.js";
import type { PromptMentionSources } from "../../../packages/ui/src/mentions/mentionTypes.js";
import type {
  IServiceAccessor,
  WebAppSettings,
  WebProjectTree,
  WebWorkspaceFileEntry,
} from "@zcode/services";
import { render } from "../support/render.js";
import { onTestFinished } from "vitest";

// jsdom 缺少 Text/Range 的几何 API，Lexical 提交选区时会直接读取；补零矩形使真实编辑器可运行。
function zeroRect(): DOMRect {
  return {
    x: 0,
    y: 0,
    width: 0,
    height: 0,
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    toJSON: () => ({}),
  } as DOMRect;
}
if (typeof Text !== "undefined" && !("getBoundingClientRect" in Text.prototype)) {
  Object.defineProperty(Text.prototype, "getBoundingClientRect", { value: zeroRect });
}
if (typeof Range !== "undefined") {
  if (!Range.prototype.getBoundingClientRect) Range.prototype.getBoundingClientRect = zeroRect;
  if (!Range.prototype.getClientRects)
    Range.prototype.getClientRects = () => [zeroRect()] as unknown as DOMRectList;
}
if (typeof Element !== "undefined" && !Element.prototype.scrollIntoView) {
  Element.prototype.scrollIntoView = () => undefined;
}
// jsdom 的测长恒为 0 会让虚拟列表渲染为空范围；用固定视口条目喂饱测量面。
{
  globalThis.ResizeObserver = class {
    constructor(private cb: ResizeObserverCallback) {}
    observe(target: Element) {
      const rect = {
        width: 400,
        height: 224,
        x: 0,
        y: 0,
        top: 0,
        left: 0,
        right: 400,
        bottom: 224,
        toJSON: () => ({}),
      };
      this.cb(
        [
          {
            target,
            contentRect: rect,
            borderBoxSize: [{ blockSize: 224, inlineSize: 400 }],
            contentBoxSize: [{ blockSize: 224, inlineSize: 400 }],
            devicePixelContentBoxSize: [{ blockSize: 224, inlineSize: 400 }],
          },
        ] as unknown as ResizeObserverEntry[],
        this as unknown as ResizeObserver,
      );
    }
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
}

export const WORKSPACE = "/workspace/project";

export interface EditorServicesOptions {
  settings?: WebAppSettings;
  fileEntries?: WebWorkspaceFileEntry[];
  tree?: WebProjectTree;
}

const disposable = { dispose() {} };

export function makeEditorServices(options: EditorServicesOptions = {}): IServiceAccessor {
  const { settings, fileEntries, tree } = options;
  const services = {
    settingService: settings ? { get: async () => settings } : undefined,
    broadcastService: { onMessage: () => disposable },
    fileService: {
      searchWorkspaceFiles: async () => fileEntries ?? [],
    },
    projectService: {
      readTree: async () => tree ?? { projects: [], tasks: [] },
      resolveSessionDirectories: async () => ({ projectId: null }),
    },
  };
  // Only the editor's read-only service surface is available in this host. No Agent is installed.
  return services as unknown as IServiceAccessor;
}

export function EditorProviders({
  services,
  children,
}: {
  services: IServiceAccessor;
  children: ReactNode;
}) {
  return (
    <ZCodeIntlProvider>
      <ServiceProvider services={services}>
        <TooltipProvider>{children}</TooltipProvider>
      </ServiceProvider>
    </ZCodeIntlProvider>
  );
}

export const COMMANDS: ConversationCommandCatalogEntry[] = [
  { name: "compact", description: "Compact the conversation", source: "builtin" },
  { name: "model", description: "Switch model", source: "builtin" },
  { name: "goal", description: "Set a goal", source: "builtin" },
  { name: "skill:review", description: "Review code skill", source: "skill" },
  { name: "skill:triage", description: "Triage issues skill", source: "skill" },
];

export function makeMentionSources(
  options: {
    files?: WebWorkspaceFileEntry[];
    tree?: WebProjectTree;
    search?: PromptMentionSources["searchWorkspaceFiles"];
  } = {},
): PromptMentionSources {
  return {
    searchWorkspaceFiles:
      options.search ??
      (async ({ query, limit }) => {
        const q = query.toLowerCase();
        return (options.files ?? [])
          .filter((f) => f.relativePath.toLowerCase().includes(q))
          .slice(0, limit);
      }),
    readSessionTree: async () => options.tree ?? { projects: [], tasks: [] },
  };
}

export interface MountEditorOptions {
  services?: EditorServicesOptions;
  commands?: ConversationCommandCatalogEntry[] | undefined;
  mentionSources?: PromptMentionSources | undefined;
  onSubmit?: (text: string) => boolean | void;
  onModifiedSubmit?: (text: string) => boolean | void;
  onChange?: (text: string) => void;
  onUserInputClear?: () => void;
  onUserInputPresenceChange?: (p: { raw: boolean; trimmed: boolean }) => void;
  onUserInputStart?: () => void;
  onFocus?: () => void;
  onPaste?: (e: {
    clipboardData: DataTransfer | null;
    preventDefault: () => void;
    stopPropagation?: () => void;
  }) => void;
  onOpenSession?: (t: {
    sessionId: string;
    workspacePath: string;
    workspaceIdentity?: string;
  }) => void;
  placeholder?: string;
  disabled?: boolean;
  submitDisabled?: boolean;
  allowSubmitWhenEmpty?: boolean;
  enterSubmits?: boolean;
  promptHistory?: readonly string[];
  taskId?: string | null;
  enableMentionPanel?: boolean;
  enableAtMentionPanel?: boolean;
  enableSlashCommandPanel?: boolean;
}

export interface MountedEditor {
  container: HTMLElement;
  panel: HTMLElement;
  apiRef: { current: LexicalChatInputHandle | null };
  unmount: () => void;
  rerender: (next: MountEditorOptions) => void;
}

export function mountEditor(initialOptions: MountEditorOptions = {}): MountedEditor {
  let options = initialOptions;
  const container = document.body.appendChild(document.createElement("div"));
  const panel = document.createElement("div");
  panel.setAttribute("data-panel-host", "");
  container.appendChild(panel);
  const apiRef: RefObject<LexicalChatInputHandle | null> = { current: null };
  const services = makeEditorServices(options.services);
  const defaultSources = makeMentionSources({
    files: options.services?.fileEntries,
    tree: options.services?.tree,
  });
  const buildNode = () => (
    <EditorProviders services={services}>
      <LexicalChatInput
        placeholder={options.placeholder ?? "Ask anything"}
        inputLabel="Composer input"
        disabled={options.disabled}
        submitDisabled={options.submitDisabled}
        allowSubmitWhenEmpty={options.allowSubmitWhenEmpty}
        enterSubmits={options.enterSubmits}
        onSubmit={options.onSubmit ?? (() => undefined)}
        onModifiedSubmit={options.onModifiedSubmit}
        onChange={options.onChange}
        onUserInputClear={options.onUserInputClear}
        onUserInputPresenceChange={options.onUserInputPresenceChange}
        onUserInputStart={options.onUserInputStart}
        onFocus={options.onFocus}
        triggerPanelContainer={panel}
        workspacePath={WORKSPACE}
        taskId={options.taskId ?? null}
        inputTestId="editor-input"
        editorApiRef={apiRef}
        promptHistory={options.promptHistory}
        onPaste={options.onPaste}
        conversationCommands={options.commands === undefined ? COMMANDS : options.commands}
        enableMentionPanel={options.enableMentionPanel}
        enableAtMentionPanel={options.enableAtMentionPanel}
        enableSlashCommandPanel={options.enableSlashCommandPanel}
        mentionSources={options.mentionSources ?? defaultSources}
        onOpenSession={options.onOpenSession}
      />
    </EditorProviders>
  );
  const rendered = render(buildNode());
  let unmounted = false;
  const unmount = () => {
    if (unmounted) return;
    unmounted = true;
    rendered.unmount();
    panel.remove();
    container.remove();
  };
  onTestFinished(unmount);
  const rerender = (next: MountEditorOptions) => {
    options = { ...options, ...next };
    rendered.rerender(buildNode());
  };
  return { container: rendered.container, panel, apiRef, unmount, rerender };
}

export function rootElement(container: HTMLElement): HTMLElement {
  const el = container.querySelector<HTMLElement>("[contenteditable]");
  if (!el) throw new Error("contenteditable not found: " + container.innerHTML.slice(0, 500));
  return el;
}

export function findTextNode(root: HTMLElement, text: string): Text {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let node = walker.nextNode();
  while (node) {
    if (node.textContent === text) return node as Text;
    node = walker.nextNode();
  }
  throw new Error(`text node ${JSON.stringify(text)} not found in ${root.textContent}`);
}

export function focusEditor(container: HTMLElement) {
  const el = rootElement(container);
  act(() => {
    el.focus();
  });
  return el;
}

/**
 * 完整模拟一次浏览器键入：beforeinput → 浏览器默认写入 DOM（未被 Lexical 拦截时）→ input。
 * Lexical 对已落入 DOM 的文本在 input 阶段从 DOM 同步模型，与真实 Chromium 路径一致。
 */
async function flushMicrotasks() {
  await act(async () => {
    for (let i = 0; i < 8; i++) await Promise.resolve();
  });
}

function lastTextNodeOf(root: HTMLElement): Text | null {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let last: Text | null = null;
  let node = walker.nextNode();
  while (node) {
    if (node.textContent) last = node as Text;
    node = walker.nextNode();
  }
  return last;
}

function browserInsertAtDomSelection(root: HTMLElement, ch: string) {
  const selection = window.getSelection();
  // Lexical 在 token 相邻选区提交后会把 DOM 光标归一回段落起点（jsdom 无真实 caret 恢复）；
  // 元素锚点 offset 0 且文档非空时，按上一次浏览器写入的尾部文本恢复光标再写入。
  if (
    selection?.anchorNode &&
    selection.anchorNode.nodeType === Node.ELEMENT_NODE &&
    selection.anchorOffset === 0 &&
    (selection.anchorNode === root || (selection.anchorNode as Element).tagName === "P") &&
    root.textContent &&
    root.textContent.trim().length > 0
  ) {
    const last = lastTextNodeOf(root);
    if (last) selection.setBaseAndExtent(last, last.length, last, last.length);
  }
  if (!selection || !selection.anchorNode || !root.contains(selection.anchorNode)) {
    const lastText = [...root.querySelectorAll("*")]
      .reverse()
      .find((n) => n.lastChild?.nodeType === Node.TEXT_NODE);
    const textNode = lastText?.lastChild as Text | undefined;
    if (textNode) {
      selection?.setBaseAndExtent(textNode, textNode.length, textNode, textNode.length);
    } else {
      const paragraph = root.querySelector("p") ?? root;
      const created = document.createTextNode(ch);
      paragraph.append(created);
      selection?.setBaseAndExtent(created, 1, created, 1);
      return;
    }
    if (!selection?.anchorNode) return;
  }
  const anchor = selection.anchorNode;
  if (anchor.nodeType === Node.TEXT_NODE) {
    const text = anchor as Text;
    const offset = selection.anchorOffset;
    const focus = selection.focusNode === text ? selection.focusOffset : offset;
    const start = Math.min(offset, focus);
    text.replaceData(start, Math.abs(offset - focus), ch);
    selection.setBaseAndExtent(text, start + ch.length, text, start + ch.length);
  } else {
    const created = document.createTextNode(ch);
    const ref = anchor.childNodes[selection.anchorOffset] ?? null;
    anchor.insertBefore(created, ref);
    selection.setBaseAndExtent(created, 1, created, 1);
  }
}

export async function typeText(container: HTMLElement, text: string) {
  const el = rootElement(container);
  for (const ch of text) {
    let before!: InputEvent;
    act(() => {
      before = new InputEvent("beforeinput", {
        bubbles: true,
        cancelable: true,
        data: ch,
        inputType: "insertText",
      });
      el.dispatchEvent(before);
    });
    if (!before.defaultPrevented) {
      act(() => {
        browserInsertAtDomSelection(el, ch);
        el.dispatchEvent(
          new InputEvent("input", {
            bubbles: true,
            cancelable: true,
            data: ch,
            inputType: "insertText",
          }),
        );
      });
    }
    await flushMicrotasks();
  }
  return el;
}

/**
 * 完整模拟一次浏览器退格：keydown → beforeinput(deleteContentBackward) → 浏览器删除 DOM → input。
 * Lexical 普通文本退格由 beforeinput 路径处理，chip 快捷删除由 keydown 路径处理，两段都要走。
 */
export async function pressBackspace(container: HTMLElement) {
  const el = rootElement(container);
  const key = keyDown(container, { key: "Backspace" });
  if (key.defaultPrevented) {
    await flushMicrotasks();
    return;
  }
  let before!: InputEvent;
  act(() => {
    before = new InputEvent("beforeinput", {
      bubbles: true,
      cancelable: true,
      inputType: "deleteContentBackward",
    });
    el.dispatchEvent(before);
  });
  await flushMicrotasks();
  if (before.defaultPrevented) return;
  act(() => {
    const selection = window.getSelection();
    if (selection && !selection.isCollapsed && selection.rangeCount > 0) {
      selection.deleteFromDocument();
    } else if (selection?.anchorNode?.nodeType === Node.TEXT_NODE) {
      const text = selection.anchorNode as Text;
      const offset = selection.anchorOffset;
      if (offset > 0) {
        text.deleteData(offset - 1, 1);
        selection.setBaseAndExtent(text, offset - 1, text, offset - 1);
      }
    }
    el.dispatchEvent(
      new InputEvent("input", {
        bubbles: true,
        cancelable: true,
        inputType: "deleteContentBackward",
      }),
    );
  });
  await flushMicrotasks();
}

export function keyDown(container: HTMLElement, init: KeyboardEventInit & { key: string }) {
  const el = rootElement(container);
  let event!: KeyboardEvent;
  act(() => {
    event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
    el.dispatchEvent(event);
  });
  return event;
}

export async function flushAsync(rounds = 8) {
  for (let i = 0; i < rounds; i++) {
    await act(async () => {
      await Promise.resolve();
      const { promise, resolve } = Promise.withResolvers<void>();
      setTimeout(resolve, 0);
      await promise;
    });
  }
}

export async function flushFrame() {
  await act(async () => {
    const { promise, resolve } = Promise.withResolvers<void>();
    if (typeof requestAnimationFrame === "function") requestAnimationFrame(() => resolve());
    else resolve();
    await promise;
    await Promise.resolve();
  });
}

export function panelOptions(panel: HTMLElement): HTMLElement[] {
  return [...panel.querySelectorAll<HTMLElement>("[data-option-id]")];
}

export function selectedOptionId(panel: HTMLElement): string | null {
  return (
    panel.querySelector<HTMLElement>('[data-selected="true"]')?.getAttribute("data-option-id") ??
    null
  );
}

export function mentionChips(container: HTMLElement): HTMLElement[] {
  return [...container.querySelectorAll<HTMLElement>("[data-mention-id]")];
}

/** 经公开句柄改编辑器并等 Lexical 提交落定（程序化更新的统一时序面）。 */
export async function viaApi<T>(run: () => T): Promise<T> {
  let result!: T;
  act(() => {
    result = run();
  });
  await flushAsync(3);
  return result;
}

export async function selectDomRange(
  anchorNode: Node,
  anchorOffset: number,
  focusNode: Node,
  focusOffset: number,
) {
  act(() => {
    window.getSelection()?.setBaseAndExtent(anchorNode, anchorOffset, focusNode, focusOffset);
    document.dispatchEvent(new Event("selectionchange"));
  });
  await flushAsync(3);
}

export function clipboardEvent(type: "copy" | "cut" | "paste", clipboardData: unknown) {
  const event = new ClipboardEvent(type, { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", { value: clipboardData });
  return event;
}

export const FILE_PREFILL = {
  id: "file:/workspace/project/src/components/Button.tsx",
  category: "files" as const,
  label: "Button.tsx",
  value: "src/components/Button.tsx",
  markdown: "[Button.tsx](./src/components/Button.tsx)",
  description: "src/components/Button.tsx",
  data: {
    kind: "file" as const,
    path: "/workspace/project/src/components/Button.tsx",
    relativePath: "src/components/Button.tsx",
    rootName: "project",
  },
};

export const SKILL_PREFILL = {
  id: "skill:review",
  category: "skills" as const,
  label: "review",
  value: "review",
  markdown: "$review",
  description: "Review code",
};

export const SESSION_PREFILL = {
  id: "session:sess_1",
  category: "sessions" as const,
  label: "Alpha work",
  value: "sess_1",
  markdown: "[#Alpha work](#sess_1)",
  description: "Alpha",
};

export function textNodeOf(el: Element): Text {
  const node = el.firstChild;
  if (!node || node.nodeType !== Node.TEXT_NODE) throw new Error("expected text node child");
  return node as Text;
}
