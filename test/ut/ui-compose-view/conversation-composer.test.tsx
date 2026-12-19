// @vitest-environment jsdom
import { act, type MutableRefObject } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  TID_V4_COMPOSER,
  TID_V4_COMPOSER_CLEAR_QUEUE_SEND,
  TID_V4_COMPOSER_KEEP_QUEUE_SEND,
  TID_V4_COMPOSER_SEND,
  TID_V4_PAUSED_QUEUE_SEND_DIALOG,
  TID_V4_STOP,
} from "../../../packages/shared/src/test-ids.js";
import type { ConversationSnapshot } from "../../../packages/shared/src/zcode-protocol-v4/index.js";
import type { IPlatformService } from "../../../packages/shared/src/index.js";
import { PlatformProvider } from "../../../packages/ui/src/hooks/usePlatform.js";
import { ZCodeIntlProvider } from "../../../packages/ui/src/i18n/IntlProvider.js";
import { TooltipProvider } from "../../../packages/ui/src/components/ui/tooltip.js";
import type { ComposerMentionPrefill } from "../../../packages/ui/src/v4/composer/composerDraftStore.js";
import type { ComposerSubmissionDraftTransaction } from "../../../packages/ui/src/v4/composer/useDraftConfigControl.js";
import type { ZCodeUiError } from "../../../packages/ui/src/lib/zcodeUiError.js";

// Stand-in for the Lexical prompt editor: a plain textarea inside a form, plus the
// imperative handle surface the composer consumes. Form submit mirrors the real
// editor (send button is type=submit; onSubmit returning false keeps the text).
vi.mock("@/prompt-editor/ChatPromptEditor.js", async () => {
  // vi.mock factories are hoisted above static imports, so React must be loaded here.
  const React = await import("react");
  interface Handle {
    getMarkdown: () => string;
    setText: (t: string) => void;
    clear: () => void;
    clearHistory: () => void;
    focus: () => void;
    getEditorState: () => { toJSON: () => {} };
    setEditorStateJson: (j: string) => void;
    setMention: (m: { markdown: string }, rest: string) => void;
    prependMentionIfMissing: (m: { markdown: string }) => boolean;
    prependDraftText: (t: string) => boolean;
  }
  function ChatPromptEditor(props: Record<string, unknown>) {
    const [value, setValue] = React.useState("");
    const valueRef = React.useRef("");
    const areaRef = React.useRef<HTMLTextAreaElement | null>(null);
    const handleRef = props.inputApiRef as MutableRefObject<Handle | null>;
    React.useEffect(() => {
      handleRef.current = {
        getMarkdown: () => valueRef.current,
        setText: (t) => {
          valueRef.current = t;
          setValue(t);
        },
        clear: () => {
          valueRef.current = "";
          setValue("");
        },
        clearHistory: () => {},
        focus: () => areaRef.current?.focus(),
        getEditorState: () => ({ toJSON: () => ({}) }),
        setEditorStateJson: () => {},
        setMention: (m, rest) => {
          valueRef.current = m.markdown + rest;
          setValue(valueRef.current);
        },
        prependMentionIfMissing: (m) => {
          if (valueRef.current.includes(m.markdown)) return false;
          valueRef.current = valueRef.current ? `${m.markdown}\n${valueRef.current}` : m.markdown;
          setValue(valueRef.current);
          return true;
        },
        prependDraftText: (t) => {
          valueRef.current = valueRef.current ? `${valueRef.current}\n\n${t}` : t;
          setValue(valueRef.current);
          return true;
        },
      };
    }, [handleRef]);
    const set = (t: string) => {
      valueRef.current = t;
      setValue(t);
    };
    return React.createElement(
      "form",
      {
        "data-stub-editor": "",
        "data-stub-disabled": String(props.disabled),
        "data-stub-submit-disabled": String(props.submitDisabled),
        onSubmit: (e: React.FormEvent) => {
          e.preventDefault();
          (props.onSubmit as (t: string) => void)(valueRef.current);
        },
      },
      props.topContent as React.ReactNode,
      React.createElement("textarea", {
        ref: areaRef,
        "aria-label": props.inputLabel as string,
        "data-testid": props.inputTestId as string,
        placeholder: props.placeholder as string,
        disabled: props.disabled as boolean,
        value,
        onChange: (e: React.ChangeEvent<HTMLTextAreaElement>) => {
          set(e.target.value);
          (props.onChange as (t: string) => void)(e.target.value);
          (
            props.onUserInputPresenceChange as
              | ((p: { raw: boolean; trimmed: boolean }) => void)
              | undefined
          )?.({
            raw: e.target.value.length > 0,
            trimmed: e.target.value.trim().length > 0,
          });
        },
      }),
      props.leadingActions as React.ReactNode,
      props.submitControl as React.ReactNode,
    );
  }
  return { ChatPromptEditor };
});

import {
  ConversationComposer,
  applyExternalTextInsertRequestToComposer,
  restorePersistedComposerDraftIntoInput,
  type ConversationComposerProps,
  type ExternalTextInsertRequest,
} from "../../../packages/ui/src/v4/ConversationComposer.js";
import { render } from "../support/render.js";

const MENTION: ComposerMentionPrefill = {
  id: "m1",
  category: "files",
  label: "a.ts",
  value: "a.ts",
  markdown: "@a.ts",
};

/* ------------------------------------------------------------------ */
/* restorePersistedComposerDraftIntoInput                              */
/* ------------------------------------------------------------------ */

function fakeInputApi(initial = "") {
  const calls: { method: string; args: unknown[] }[] = [];
  let markdown = initial;
  const api = {
    getMarkdown: vi.fn(() => markdown),
    setText: vi.fn((t: string) => {
      calls.push({ method: "setText", args: [t] });
      markdown = t;
    }),
    setMention: vi.fn((m: ComposerMentionPrefill, rest = "") => {
      calls.push({ method: "setMention", args: [m, rest] });
      markdown = m.markdown + rest;
    }),
    setEditorStateJson: vi.fn((_json: string) => {
      calls.push({ method: "setEditorStateJson", args: [_json] });
      markdown = "from-editor-state";
    }),
    prependMentionIfMissing: vi.fn(() => true),
  };
  return { api, calls };
}

describe("restorePersistedComposerDraftIntoInput", () => {
  it("prefers the persisted editor state and returns the editor markdown", () => {
    const { api, calls } = fakeInputApi("stale");
    const result = restorePersistedComposerDraftIntoInput({
      draft: { editorStateJson: '{"root":{}}', text: "plain text" },
      inputApi: api,
    });
    expect(result).toBe("from-editor-state");
    expect(calls.map((c) => c.method)).toEqual(["setEditorStateJson"]);
  });

  it("falls back to plain text when the editor state cannot be restored", () => {
    const { api } = fakeInputApi();
    api.setEditorStateJson.mockImplementation(() => {
      throw new Error("bad json");
    });
    const onError = vi.fn();
    const result = restorePersistedComposerDraftIntoInput({
      draft: { editorStateJson: "broken", text: "回退文本" },
      inputApi: api,
      onEditorStateError: onError,
    });
    expect(result).toBe("回退文本");
    expect(onError).toHaveBeenCalledWith(expect.any(Error));
    expect(api.setText).toHaveBeenCalledWith("回退文本");
  });

  it("restores a structured mention when the text starts with its markdown", () => {
    const { api } = fakeInputApi();
    const result = restorePersistedComposerDraftIntoInput({
      draft: { mention: MENTION, text: "@a.ts帮我看看" },
      inputApi: api,
    });
    expect(result).toBe("@a.ts帮我看看");
    expect(api.setMention).toHaveBeenCalledWith(MENTION, "帮我看看");
    expect(api.setText).not.toHaveBeenCalled();
  });

  it("falls back to plain text when the mention markdown is not a prefix", () => {
    const { api } = fakeInputApi();
    const result = restorePersistedComposerDraftIntoInput({
      draft: { mention: MENTION, text: "没有提及的文本" },
      inputApi: api,
    });
    expect(result).toBe("没有提及的文本");
    expect(api.setText).toHaveBeenCalledWith("没有提及的文本");
    expect(api.setMention).not.toHaveBeenCalled();
  });

  it("leaves an already-empty editor untouched for an empty draft", () => {
    const { api } = fakeInputApi("");
    const result = restorePersistedComposerDraftIntoInput({ draft: { text: "" }, inputApi: api });
    expect(result).toBe("");
    expect(api.setText).not.toHaveBeenCalled();
  });

  it("clears a non-empty editor for an empty draft", () => {
    const { api } = fakeInputApi("旧内容");
    const result = restorePersistedComposerDraftIntoInput({ draft: { text: "" }, inputApi: api });
    expect(result).toBe("");
    expect(api.setText).toHaveBeenCalledWith("");
  });
});

/* ------------------------------------------------------------------ */
/* applyExternalTextInsertRequestToComposer                            */
/* ------------------------------------------------------------------ */

function insertHarness(current = "") {
  const { api, calls } = fakeInputApi(current);
  return {
    api,
    calls,
    updateText: vi.fn(),
    scheduleDraftPersist: vi.fn(),
    requestFocus: vi.fn(),
  };
}
function insertArgs(
  h: ReturnType<typeof insertHarness>,
  request: ExternalTextInsertRequest | null,
  applied: number | null = null,
) {
  return {
    appliedRequestId: applied,
    inputApi: h.api,
    request,
    requestFocus: h.requestFocus,
    scheduleDraftPersist: h.scheduleDraftPersist,
    updateText: h.updateText,
  };
}

describe("applyExternalTextInsertRequestToComposer", () => {
  it("is a no-op without a request or when the request was already applied", () => {
    const h = insertHarness("keep");
    expect(applyExternalTextInsertRequestToComposer(insertArgs(h, null, 7))).toBe(7);
    expect(
      applyExternalTextInsertRequestToComposer(insertArgs(h, { requestId: 9, text: "x" }, 9)),
    ).toBe(9);
    expect(h.api.setText).not.toHaveBeenCalled();
    expect(h.updateText).not.toHaveBeenCalled();
  });

  it("leaves the request unapplied when there is no editor yet", () => {
    const h = insertHarness();
    const result = applyExternalTextInsertRequestToComposer({
      appliedRequestId: 3,
      inputApi: null,
      request: { requestId: 4, text: "待插入" },
      requestFocus: h.requestFocus,
      scheduleDraftPersist: h.scheduleDraftPersist,
      updateText: h.updateText,
    });
    expect(result).toBe(3);
    expect(h.updateText).not.toHaveBeenCalled();
  });

  it("replace mode (default) sets the request text into the editor", () => {
    const h = insertHarness("old");
    const result = applyExternalTextInsertRequestToComposer(
      insertArgs(h, { requestId: 1, text: "新内容" }),
    );
    expect(result).toBe(1);
    expect(h.api.setText).toHaveBeenCalledWith("新内容");
    expect(h.updateText).toHaveBeenCalledWith("新内容");
    expect(h.scheduleDraftPersist).toHaveBeenCalledTimes(1);
    expect(h.requestFocus).toHaveBeenCalledTimes(1);
  });

  it("restores a structured mention in replace mode", () => {
    const h = insertHarness();
    applyExternalTextInsertRequestToComposer(
      insertArgs(h, { requestId: 2, text: "@a.ts后续", mention: MENTION }),
    );
    expect(h.api.setMention).toHaveBeenCalledWith(MENTION, "后续");
    expect(h.updateText).toHaveBeenCalledWith("@a.ts后续");
  });

  it("append mode joins with a blank line when the text is not already present", () => {
    const h = insertHarness("已有正文");
    applyExternalTextInsertRequestToComposer(
      insertArgs(h, { requestId: 3, text: "追加内容", mode: "append" }),
    );
    expect(h.api.setText).toHaveBeenCalledWith("已有正文\n\n追加内容");
    expect(h.updateText).toHaveBeenCalledWith("已有正文\n\n追加内容");
  });

  it("append mode into an empty editor inserts just the text", () => {
    const h = insertHarness("");
    applyExternalTextInsertRequestToComposer(
      insertArgs(h, { requestId: 3, text: "直接插入", mode: "append" }),
    );
    expect(h.api.setText).toHaveBeenCalledWith("直接插入");
  });

  it("append mode is idempotent when the text is already present", () => {
    const h = insertHarness("正文\n\n追加内容");
    applyExternalTextInsertRequestToComposer(
      insertArgs(h, { requestId: 3, text: "追加内容", mode: "append" }),
    );
    expect(h.api.setText).toHaveBeenCalledWith("正文\n\n追加内容");
  });

  it("append mode replaces the marked segment literally", () => {
    const h = insertHarness("前缀[SLOT]后缀");
    applyExternalTextInsertRequestToComposer(
      insertArgs(h, { requestId: 4, text: "槽位$&内容", mode: "append", replaceText: "[SLOT]" }),
    );
    expect(h.api.setText).toHaveBeenCalledWith("前缀槽位$&内容后缀");
  });

  it("prepend-if-missing inserts the mention node and re-reads the editor text", () => {
    const h = insertHarness("用户正在编辑");
    h.api.prependMentionIfMissing.mockImplementation(() => {
      h.api.setText(`${MENTION.markdown}\n用户正在编辑`);
      return true;
    });
    const result = applyExternalTextInsertRequestToComposer(
      insertArgs(h, {
        requestId: 5,
        text: "ignored",
        mode: "prepend-if-missing",
        mention: MENTION,
      }),
    );
    expect(result).toBe(5);
    expect(h.updateText).toHaveBeenCalledWith("@a.ts\n用户正在编辑");
    expect(h.scheduleDraftPersist).toHaveBeenCalledTimes(1);
    expect(h.requestFocus).toHaveBeenCalledTimes(1);
  });

  it("prepend-if-missing already present marks applied without touching the editor", () => {
    const h = insertHarness("@a.ts\n已有");
    h.api.prependMentionIfMissing.mockReturnValue(false);
    const result = applyExternalTextInsertRequestToComposer(
      insertArgs(h, {
        requestId: 6,
        text: "ignored",
        mode: "prepend-if-missing",
        mention: MENTION,
      }),
    );
    expect(result).toBe(6);
    expect(h.updateText).not.toHaveBeenCalled();
    expect(h.requestFocus).not.toHaveBeenCalled();
  });

  it("prepend-if-missing without a mention falls back to replace", () => {
    const h = insertHarness("old");
    applyExternalTextInsertRequestToComposer(
      insertArgs(h, { requestId: 7, text: "兜底替换", mode: "prepend-if-missing" }),
    );
    expect(h.api.setText).toHaveBeenCalledWith("兜底替换");
  });
});

/* ------------------------------------------------------------------ */
/* ConversationComposer rendering                                      */
/* ------------------------------------------------------------------ */

function makeSnapshot(
  overrides: {
    mode?: string;
    canStop?: boolean;
    queueItemIds?: string[];
    runtimeInitialization?: unknown;
    totalCount?: number;
    returnedInputs?: unknown;
  } = {},
): ConversationSnapshot {
  const activeWorks = overrides.canStop ? [{ foregroundExecutionId: "exec-1" }] : [];
  return {
    sessionId: "sess-1",
    inputRouting: { mode: overrides.mode ?? "startNow" },
    control: { phase: "completedSuccess", canStop: overrides.canStop ?? false, activeWorks },
    config: {},
    queue: {
      items: (overrides.queueItemIds ?? []).map((queueItemId) => ({ queueItemId })),
      autoDrain: true,
      ...(overrides.returnedInputs !== undefined
        ? { returnedInputs: overrides.returnedInputs }
        : {}),
    },
    rows: { totalCount: overrides.totalCount ?? 1, window: [], firstRowId: 0, lastRowId: 0 },
    backgroundWorks: [],
    ...(overrides.runtimeInitialization !== undefined
      ? { runtimeInitialization: overrides.runtimeInitialization }
      : {}),
  } as unknown as ConversationSnapshot;
}

function makeTransaction(
  token: symbol,
): ConversationComposerProps["captureComposerSubmissionDraftTransaction"] {
  return () => {
    let claimed = false;
    const tx: ComposerSubmissionDraftTransaction = {
      claim: () => {
        claimed = true;
        return true;
      },
      restore: () => ({ current: true, applied: claimed }),
      finalize: () => ({ current: true, applied: claimed }),
      release: () => {},
      matchesTarget: (scopeToken) => scopeToken === token,
    };
    return tx;
  };
}

interface Harness {
  props: ConversationComposerProps;
  token: symbol;
  onSendText: ReturnType<typeof vi.fn>;
  registry: { subscribeResolution: ReturnType<typeof vi.fn> };
  stageComposerContent: ReturnType<typeof vi.fn>;
  persistComposerContent: ReturnType<typeof vi.fn>;
  updateComposerContent: ReturnType<typeof vi.fn>;
}

function harness(overrides: Partial<ConversationComposerProps> = {}): Harness {
  const token = Symbol("scope");
  const onSendText = vi.fn(async () => undefined);
  const registry = { subscribeResolution: vi.fn(() => () => {}) };
  const props: ConversationComposerProps = {
    snapshot: makeSnapshot(),
    sessionId: "sess-1",
    composerDraft: { text: "", updatedAt: 1 },
    composerDraftScopeToken: token,
    stageComposerContent: vi.fn(),
    captureComposerContentLifecycleCommit: () => vi.fn(),
    captureComposerSubmissionDraftTransaction: makeTransaction(token),
    persistComposerContent: vi.fn(),
    updateComposerContent: vi.fn(),
    workspacePath: "/ws",
    attachmentPut: vi.fn(async () => ({})) as unknown as ConversationComposerProps["attachmentPut"],
    onSendText: onSendText as ConversationComposerProps["onSendText"],
    onStop: vi.fn(),
    onSelectModel: vi.fn(),
    onSelectThought: vi.fn(),
    onSwitchMode: vi.fn(),
    conversationCommands: [],
    commandRegistry: registry as unknown as ConversationComposerProps["commandRegistry"],
    autoFocusEnabled: false,
    ...overrides,
  };
  return {
    props,
    token,
    onSendText,
    registry,
    stageComposerContent: props.stageComposerContent as Harness["stageComposerContent"],
    persistComposerContent: props.persistComposerContent as Harness["persistComposerContent"],
    updateComposerContent: props.updateComposerContent as Harness["updateComposerContent"],
  };
}

function platformFake(): IPlatformService {
  return { writeClipboardText: vi.fn(async () => {}) } as unknown as IPlatformService;
}

function mount(h: Harness, extra: Partial<ConversationComposerProps> = {}) {
  const view = render(
    <ZCodeIntlProvider>
      <PlatformProvider platform={platformFake()}>
        <TooltipProvider>
          <ConversationComposer {...h.props} {...extra} />
        </TooltipProvider>
      </PlatformProvider>
    </ZCodeIntlProvider>,
  );
  return {
    ...view,
    rerenderWith: (next: Partial<ConversationComposerProps>) =>
      view.rerender(
        <ZCodeIntlProvider>
          <PlatformProvider platform={platformFake()}>
            <TooltipProvider>
              <ConversationComposer {...h.props} {...extra} {...next} />
            </TooltipProvider>
          </PlatformProvider>
        </ZCodeIntlProvider>,
      ),
  };
}

function textarea(container: HTMLElement): HTMLTextAreaElement {
  const el = container.querySelector<HTMLTextAreaElement>("textarea");
  if (!el) throw new Error("textarea not found");
  return el;
}
function type(container: HTMLElement, text: string) {
  const el = textarea(container);
  act(() => {
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
    setter.call(el, text);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
async function settleFrames(rounds = 3) {
  for (let i = 0; i < rounds; i += 1) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });
  }
}
async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
}
function sendButton(container: HTMLElement): HTMLButtonElement {
  const el = container.querySelector<HTMLButtonElement>(`[data-testid="${TID_V4_COMPOSER_SEND}"]`);
  if (!el) throw new Error("send button not found");
  return el;
}
function click(el: HTMLElement) {
  act(() => {
    el.click();
  });
}

beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })),
  );
  HTMLElement.prototype.scrollIntoView = vi.fn();
});

describe("ConversationComposer basics", () => {
  it("renders the composer region, editor and a disabled send button for an empty draft", async () => {
    const h = harness();
    const { container } = mount(h);
    await settleFrames(1);
    const root = container.querySelector(`[data-testid="${TID_V4_COMPOSER}"]`)!;
    expect(root.getAttribute("data-input-routing")).toBe("startNow");
    expect(textarea(container)).toBeTruthy();
    expect(textarea(container).placeholder.length).toBeGreaterThan(0);
    expect(sendButton(container).disabled).toBe(true);
  });

  it("enables send after typing and sends the trimmed text, then clears the editor", async () => {
    const h = harness();
    const { container } = mount(h);
    await settleFrames(1);
    type(container, "你好，世界");
    expect(sendButton(container).disabled).toBe(false);
    expect(h.stageComposerContent).toHaveBeenCalledWith({ text: "你好，世界" });
    click(sendButton(container));
    await flush();
    expect(h.onSendText).toHaveBeenCalledTimes(1);
    const [text, options] = h.onSendText.mock.calls[0] as [string, Record<string, unknown>];
    expect(text).toBe("你好，世界");
    expect(options.submittedDraftText).toBe("你好，世界");
    expect(options.onCommandCreated).toBeTypeOf("function");
    await settleFrames(1);
    expect(textarea(container).value).toBe("");
  });

  it("keeps the draft when the host blocks the send", async () => {
    const h = harness();
    h.onSendText.mockResolvedValue("blocked");
    const { container } = mount(h);
    await settleFrames(1);
    type(container, "保留这句话");
    click(sendButton(container));
    await flush();
    expect(textarea(container).value).toBe("保留这句话");
    // fixing and resending works
    h.onSendText.mockResolvedValue(undefined);
    click(sendButton(container));
    await flush();
    expect(h.onSendText).toHaveBeenCalledTimes(2);
    expect(textarea(container).value).toBe("");
  });

  it("keeps the draft when sending throws", async () => {
    const h = harness();
    h.onSendText.mockRejectedValue(new Error("network down"));
    const { container } = mount(h);
    await settleFrames(1);
    type(container, "不要丢");
    click(sendButton(container));
    await flush();
    expect(textarea(container).value).toBe("不要丢");
  });

  it("registers the created command with the pending command registry", async () => {
    const h = harness();
    h.onSendText.mockImplementation(
      async (_text: string, options: { onCommandCreated?: (id: string) => void }) => {
        options.onCommandCreated?.("cmd-42");
        return "sent";
      },
    );
    const { container } = mount(h);
    await settleFrames(1);
    type(container, "追踪命令");
    click(sendButton(container));
    await flush();
    expect(h.registry.subscribeResolution).toHaveBeenCalledWith("cmd-42", expect.any(Function));
    expect(textarea(container).value).toBe("");
  });

  it("does not send when submissionReady is false", async () => {
    const h = harness({ submissionReady: false });
    const { container } = mount(h);
    await settleFrames(1);
    type(container, "还没准备好");
    expect(sendButton(container).disabled).toBe(true);
    const form = container.querySelector("form")!;
    act(() => {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    await flush();
    expect(h.onSendText).not.toHaveBeenCalled();
  });

  it("restores the persisted draft text into the editor on mount", async () => {
    const h = harness({ composerDraft: { text: "上次留下的草稿", updatedAt: 5 } });
    const { container } = mount(h);
    await settleFrames(2);
    expect(textarea(container).value).toBe("上次留下的草稿");
    expect(sendButton(container).disabled).toBe(false);
  });

  it("applies an external text insert request and confirms it", async () => {
    const onApplied = vi.fn();
    const h = harness({
      externalTextInsertRequest: { requestId: 11, text: "示例提示词" },
      onExternalTextInsertApplied: onApplied,
    });
    const { container } = mount(h);
    await settleFrames(3);
    expect(textarea(container).value).toBe("示例提示词");
    expect(onApplied).toHaveBeenCalledWith(11);
  });

  it("renders contextHeader above the editor and centered sizing", async () => {
    const h = harness({ centered: true, contextHeader: <span>工作区头</span> });
    const { container } = mount(h);
    await settleFrames(1);
    const root = container.querySelector(`[data-testid="${TID_V4_COMPOSER}"]`)!;
    expect(root.className).toContain("max-w-2xl");
    expect(container.textContent).toContain("工作区头");
    const headerEl = [...container.querySelectorAll("span")].find(
      (s) => s.textContent === "工作区头",
    )!;
    const position = headerEl.compareDocumentPosition(textarea(container));
    expect(position & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("exposes the composer aria label on the region and the editor", async () => {
    const h = harness({ composerAriaLabel: "消息输入框" });
    const { container } = mount(h);
    await settleFrames(1);
    const root = container.querySelector(`[data-testid="${TID_V4_COMPOSER}"]`)!;
    expect(root.getAttribute("role")).toBe("group");
    expect(root.getAttribute("aria-label")).toBe("消息输入框");
    expect(textarea(container).getAttribute("aria-label")).toBe("消息输入框");
  });
});

describe("ConversationComposer stop control", () => {
  it("shows Stop while a turn runs with no draft, and Stop calls onStop", async () => {
    const onStop = vi.fn();
    const h = harness({ snapshot: makeSnapshot({ canStop: true }), onStop });
    const { container } = mount(h);
    await settleFrames(1);
    const stop = container.querySelector<HTMLButtonElement>(`[data-testid="${TID_V4_STOP}"]`)!;
    expect(stop).toBeTruthy();
    expect(container.querySelector(`[data-testid="${TID_V4_COMPOSER_SEND}"]`)).toBeNull();
    click(stop);
    expect(onStop).toHaveBeenCalledTimes(1);
  });

  it("replaces Stop with Send once a draft exists", async () => {
    const h = harness({ snapshot: makeSnapshot({ canStop: true }) });
    const { container } = mount(h);
    await settleFrames(1);
    type(container, "下一条");
    expect(container.querySelector(`[data-testid="${TID_V4_STOP}"]`)).toBeNull();
    expect(sendButton(container).disabled).toBe(false);
  });
});

describe("ConversationComposer paused-queue confirmation", () => {
  async function mountConfirming(disposition: "clear" | "keep") {
    const h = harness({ snapshot: makeSnapshot({ queueItemIds: ["q1", "q2"] }) });
    h.onSendText.mockResolvedValueOnce("confirmationRequired").mockResolvedValue(undefined);
    const view = mount(h);
    await settleFrames(1);
    type(view.container, "新消息");
    click(sendButton(view.container));
    await flush();
    return { h, ...view, disposition };
  }

  it("asks whether to keep or clear the held queue when the host requires confirmation", async () => {
    const { container } = await mountConfirming("clear");
    const dialog = document.body.querySelector(
      `[data-testid="${TID_V4_PAUSED_QUEUE_SEND_DIALOG}"]`,
    );
    expect(dialog).toBeTruthy();
    expect(dialog!.textContent).toContain("2");
    // draft is restored while the dialog is open
    expect(textarea(container).value).toBe("新消息");
  });

  it("clearing the queue resubmits with the held ids and disposition", async () => {
    const { h, container } = await mountConfirming("clear");
    click(
      document.body.querySelector<HTMLElement>(
        `[data-testid="${TID_V4_COMPOSER_CLEAR_QUEUE_SEND}"]`,
      )!,
    );
    await flush();
    expect(h.onSendText).toHaveBeenCalledTimes(2);
    const [, options] = h.onSendText.mock.calls[1] as [string, Record<string, unknown>];
    expect(options.heldQueueDisposition).toBe("clearQueueAndSend");
    expect(options.expectedHeldQueueItemIds).toEqual(["q1", "q2"]);
    await settleFrames(1);
    expect(
      document.body.querySelector(`[data-testid="${TID_V4_PAUSED_QUEUE_SEND_DIALOG}"]`),
    ).toBeNull();
    expect(textarea(container).value).toBe("");
  });

  it("keeping the queue resubmits with the keep disposition", async () => {
    const { h } = await mountConfirming("keep");
    click(
      document.body.querySelector<HTMLElement>(
        `[data-testid="${TID_V4_COMPOSER_KEEP_QUEUE_SEND}"]`,
      )!,
    );
    await flush();
    const [, options] = h.onSendText.mock.calls[1] as [string, Record<string, unknown>];
    expect(options.heldQueueDisposition).toBe("keepQueueAndSend");
    expect(options.expectedHeldQueueItemIds).toEqual(["q1", "q2"]);
  });
});

describe("ConversationComposer draft mode, hints and previews", () => {
  it("draft mode sends without a snapshot (first-message path)", async () => {
    const h = harness({ draftMode: true, snapshot: null, sessionId: null });
    const { container } = mount(h);
    await settleFrames(2);
    type(container, "第一句话");
    expect(sendButton(container).disabled).toBe(false);
    click(sendButton(container));
    await flush();
    expect(h.onSendText).toHaveBeenCalledTimes(1);
    expect(h.onSendText.mock.calls[0]![0]).toBe("第一句话");
  });

  it("shows the waiting hint while a bound session snapshot has not arrived", async () => {
    const h = harness({ snapshot: null, showInteractionStatus: true });
    const { container } = mount(h);
    await settleFrames(1);
    const root = container.querySelector(`[data-testid="${TID_V4_COMPOSER}"]`)!;
    expect(root.getAttribute("data-interaction-state")).toBe("waiting");
    expect(container.textContent).toContain("输入暂不可用，请稍候。");
  });

  it("guide mode labels the send button as a follow-up instruction", async () => {
    const h = harness({ snapshot: makeSnapshot({ mode: "guide" }), showInteractionStatus: true });
    const { container } = mount(h);
    await settleFrames(1);
    expect(
      container
        .querySelector(`[data-testid="${TID_V4_COMPOSER}"]`)!
        .getAttribute("data-input-routing"),
    ).toBe("guide");
    expect(sendButton(container).getAttribute("aria-label")).toBe("补充指令");
  });

  it("restores returned inputs into the draft and acknowledges them once", async () => {
    const acknowledgeReturnedInputs = vi.fn(async () => undefined);
    const h = harness({
      snapshot: makeSnapshot({
        returnedInputs: [
          { sourceCommandId: "cmd-returned-1", text: "被退回的那句话", attachments: [] },
        ],
      }),
      acknowledgeReturnedInputs,
    });
    const { container } = mount(h);
    await settleFrames(3);
    expect(textarea(container).value).toContain("被退回的那句话");
    expect(acknowledgeReturnedInputs).toHaveBeenCalledWith(["cmd-returned-1"]);
    expect(h.persistComposerContent).toHaveBeenCalledWith(
      expect.objectContaining({ text: expect.stringContaining("被退回的那句话") }),
    );
  });

  it("shows the input preview summary when the draft matches and expands on demand", async () => {
    const h = harness({
      composerInputPreview: { text: "完整待发送正文", summary: "这是摘要预览" },
    });
    const { container } = mount(h);
    await settleFrames(1);
    type(container, "其他内容");
    expect(container.textContent).not.toContain("这是摘要预览");
    type(container, "完整待发送正文");
    await flush();
    expect(container.textContent).toContain("这是摘要预览");
    const expand = [...container.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
      b.textContent?.includes("查看并编辑完整待发送内容"),
    )!;
    click(expand);
    expect(container.textContent).toContain("收起完整待发送内容");
  });
});

describe("ConversationComposer blocked and read-only states", () => {
  it("reject routing disables the editor and send", async () => {
    const h = harness({ snapshot: makeSnapshot({ mode: "reject" }) });
    const { container } = mount(h);
    await settleFrames(1);
    const root = container.querySelector(`[data-testid="${TID_V4_COMPOSER}"]`)!;
    expect(root.getAttribute("data-input-routing")).toBe("reject");
    expect(textarea(container).disabled).toBe(true);
    expect(sendButton(container).disabled).toBe(true);
  });

  it("read-only shows the read-only placeholder and the custom reason as a status hint", async () => {
    const h = harness({
      readOnly: true,
      readOnlyReason: "该会话已归档，只读查看。",
      showInteractionStatus: true,
    });
    const { container } = mount(h);
    await settleFrames(1);
    expect(textarea(container).placeholder).toBe("只读会话");
    expect(textarea(container).disabled).toBe(true);
    const root = container.querySelector(`[data-testid="${TID_V4_COMPOSER}"]`)!;
    expect(root.getAttribute("data-interaction-state")).toBe("readOnly");
    expect(container.textContent).toContain("该会话已归档，只读查看。");
  });

  it("without showInteractionStatus the read-only hint stays hidden", async () => {
    const h = harness({ readOnly: true, readOnlyReason: "内部原因不应展示" });
    const { container } = mount(h);
    await settleFrames(1);
    expect(container.textContent).not.toContain("内部原因不应展示");
    expect(textarea(container).placeholder).toBe("只读会话");
  });

  it("blockingRequestId hides the composer without unmounting the draft", async () => {
    const h = harness();
    const { container, rerenderWith } = mount(h);
    await settleFrames(1);
    type(container, "保留的输入");
    rerenderWith({ blockingRequestId: "req-1" });
    const root = container.querySelector(`[data-testid="${TID_V4_COMPOSER}"]`)!;
    expect(root.getAttribute("aria-hidden")).toBe("true");
    expect((root as HTMLElement).style.display).toBe("none");
    expect(textarea(container).value).toBe("保留的输入");
    rerenderWith({ blockingRequestId: null });
    expect(textarea(container).value).toBe("保留的输入");
    expect(root.getAttribute("aria-hidden")).toBeNull();
  });

  it("shows the initialization failure banner with a retry action", async () => {
    const onRetryInitialization = vi.fn();
    const h = harness({
      snapshot: makeSnapshot({ runtimeInitialization: { status: "failed" } }),
      onRetryInitialization,
    });
    const { container } = mount(h);
    await settleFrames(1);
    const banner = container.querySelector('[data-testid="v4-session-initialization"]')!;
    expect(banner.textContent).toContain("初始化失败");
    click(container.querySelector('[data-testid="v4-session-initialization-retry"]')!);
    expect(onRetryInitialization).toHaveBeenCalledTimes(1);
    // send stays blocked while initialization has not reached ready
    expect(sendButton(container).disabled).toBe(true);
  });
});

describe("ConversationComposer error banner", () => {
  it("shows the session error above the editor and dismisses through the callback", async () => {
    const onDismissError = vi.fn();
    const h = harness({
      error: {
        code: "BUSINESS_RULE_VIOLATION",
        message: "模型调用失败，请稍后重试",
      } as ZCodeUiError,
      onDismissError,
    });
    const { container } = mount(h);
    await settleFrames(1);
    expect(container.textContent).toContain("模型调用失败，请稍后重试");
    const dismiss = [...container.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
      b.getAttribute("aria-label")?.includes("关闭"),
    );
    if (dismiss) {
      click(dismiss);
      expect(onDismissError).toHaveBeenCalledTimes(1);
    } else {
      throw new Error("dismiss button not found in error banner");
    }
  });

  it("suppresses the historical model-unavailable banner", async () => {
    const h = harness({
      error: {
        code: "ZCODE_RUNTIME_MODEL_UNAVAILABLE",
        message: "历史任务使用的模型已不可用，请重新选择模型",
      } as ZCodeUiError,
    });
    const { container } = mount(h);
    await settleFrames(1);
    expect(container.textContent).not.toContain("历史任务使用的模型已不可用，请重新选择模型");
  });
});
