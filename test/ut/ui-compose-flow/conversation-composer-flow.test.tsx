// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "bun:test";
import type {
  CommandEnvelope,
  ConversationSnapshot,
  QueueItem,
  SessionConfigState,
} from "../../../packages/shared/src/zcode-protocol-v4/index.js";
import {
  TID_V4_ATTACHMENT_UPLOAD_RETRY,
  TID_V4_COMPOSER_INPUT,
  TID_V4_COMPOSER_KEEP_QUEUE_SEND,
  TID_V4_COMPOSER_SEND,
  TID_V4_PAUSED_QUEUE_SEND_DIALOG,
  TID_V4_STOP,
} from "../../../packages/shared/src/test-ids.js";
import { readPromptHistoryEntries } from "../../../packages/ui/src/lib/promptHistoryStorage.js";
import {
  PPTX_ELEMENT_REFERENCE_ADD_TO_CHAT_EVENT,
  type PptxElementReference,
} from "../../../packages/ui/src/lib/pptxElementReference.js";
import {
  getConversationSelectionReferenceScope,
  setConversationSelectionReferenceScope,
} from "../../../packages/ui/src/lib/conversationSelectionReference.js";
import {
  ConversationComposer,
  type ConversationComposerProps,
} from "../../../packages/ui/src/v4/ConversationComposer.js";
import { RemoteConversationAvailability } from "../../../packages/ui/src/v4/RemoteConversationAvailability.js";
import { PendingCommandRegistry } from "../../../packages/ui/src/v4/pendingCommandRegistry.js";
import {
  composerDraftScopeKey,
  persistV4ComposerDraft,
  readV4ComposerDraft,
  type ComposerScope,
} from "../../../packages/ui/src/v4/composer/composerDraftStore.js";
import { parseComposerPromptContexts } from "../../../packages/ui/src/v4/composer/composerPromptContexts.js";
import { useDraftConfigControl } from "../../../packages/ui/src/v4/composer/useDraftConfigControl.js";
import { render } from "../support/render.js";
import {
  EditorProviders,
  focusEditor,
  makeEditorServices,
  typeText,
} from "../ui-editor/harness.js";

const SCOPE: ComposerScope = { clientNamespace: "desktop", hostId: "local", projectId: null };
const SESSION = "conversation-1";
const CONFIG: SessionConfigState = {
  provider: "acme",
  model: "example",
  thought: "high",
  thoughtLevels: ["high"],
  modelSelection: { providerId: "acme", modelId: "example", options: { reasoningLevel: "high" } },
  followupMode: "queue",
  mode: "build",
  planEnabled: false,
};
const ALLOWED = { allowed: true } as const;
const RUNNING: ConversationSnapshot["control"] = {
  phase: "running",
  sessionEnded: false,
  canStop: true,
  stopState: "stoppable",
  stopTargetKind: "assistant",
  activeWorks: [{ kind: "primaryTurn", startedAt: 1, foregroundExecutionId: "turn-7" }],
  lastError: null,
  apiRetry: null,
};
function snapshot(overrides: Partial<ConversationSnapshot> = {}): ConversationSnapshot {
  return {
    protocolVersion: 1,
    sessionId: SESSION,
    logEpoch: "epoch-1",
    seq: 1,
    revision: 1,
    config: CONFIG,
    inputRouting: { mode: "startNow" },
    control: {
      ...RUNNING,
      phase: "completedSuccess",
      sessionEnded: true,
      canStop: false,
      stopState: "idle",
      activeWorks: [],
    },
    availability: {
      fork: ALLOWED,
      compact: ALLOWED,
      switchModelConfig: ALLOWED,
      setFollowupMode: ALLOWED,
      queueEdit: ALLOWED,
      sendQueuedNow: ALLOWED,
      pauseGoal: ALLOWED,
      resumeGoal: ALLOWED,
    },
    meta: { title: "", titleSource: "default" },
    modelTransition: null,
    usage: {
      contextWindow: null,
      cumulative: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
    },
    queue: { autoDrain: true, items: [] },
    pendingInteractions: [],
    pendingCommands: [],
    backgroundWorks: [],
    goal: null,
    plan: null,
    workspaceHookAdmission: null,
    rows: { totalCount: 0, window: [], firstRowId: null },
    ...overrides,
  };
}
function queueItem(id: string): QueueItem {
  return {
    queueItemId: id,
    sourceCommandId: `source-${id}`,
    clientId: "other-client",
    kind: "sendText",
    text: id,
    attachments: [],
    admittedAt: 1,
    delivery: { requested: "auto", admitted: "queue" },
    order: { admissionSeq: 1 },
    steer: { state: "notRequested" },
    dispatch: { state: "queued" },
  };
}
function required<T extends Element>(root: ParentNode, selector: string): T {
  const el = root.querySelector<T>(selector);
  if (!el) throw new Error(`Missing element: ${selector}`);
  return el;
}
const tid = (id: string) => `[data-testid="${id}"]`;
const click = (el: HTMLElement) => act(() => el.click());
const flush = () => act(async () => {});
const frame = () =>
  act(async () => {
    vi.advanceTimersToNextFrame();
  });
let nextWorkspace = 0;
function freshWorkspace() {
  nextWorkspace += 1;
  return `/compose-flow-${nextWorkspace}`;
}

function mount(
  initial: Partial<ConversationComposerProps> = {},
  savedText = "",
  workspacePath = freshWorkspace(),
) {
  const services = makeEditorServices();
  const registry = new PendingCommandRegistry({ storage: null });
  const onSend = vi.fn<ConversationComposerProps["onSendText"]>(async () => "sent");
  const onSettled = vi.fn<NonNullable<ConversationComposerProps["onSubmissionSettled"]>>();
  const attachmentPut = vi.fn<ConversationComposerProps["attachmentPut"]>(async () => ({
    ref: "uploaded-ref",
  }));
  const onStop = vi.fn();
  const defaults = {
    snapshot: snapshot(),
    sessionId: SESSION,
    conversationCommands: [],
    ...initial,
  };
  if (savedText)
    persistV4ComposerDraft(
      workspacePath,
      undefined,
      SESSION,
      { text: savedText, mode: "build" },
      SCOPE,
    );
  function Owned({ props }: { props: typeof defaults }) {
    const owner = useDraftConfigControl({
      workspacePath,
      sessionId: props.sessionId ?? null,
      sessionConfig: props.snapshot?.config,
      newTaskComposerScope: SCOPE,
      modelSelectionService: null,
    });
    return (
      <ConversationComposer
        workspacePath={workspacePath}
        composerDraft={owner.composerDraft}
        composerDraftScopeToken={owner.composerDraftScopeToken}
        stageComposerContent={owner.stageComposerContent}
        persistComposerContent={owner.persistComposerContent}
        updateComposerContent={owner.updateComposerContent}
        captureComposerContentLifecycleCommit={owner.captureComposerContentLifecycleCommit}
        captureComposerSubmissionDraftTransaction={owner.captureComposerSubmissionDraftTransaction}
        onSendText={onSend}
        onStop={onStop}
        onSubmissionSettled={onSettled}
        attachmentSessionId={props.sessionId}
        attachmentPut={attachmentPut}
        commandRegistry={registry}
        onSelectModel={(provider, model, _source, level) =>
          owner.handleDraftSelectModel(provider, model, level)
        }
        onSelectThought={owner.handleDraftSelectThought}
        onSwitchMode={owner.handleDraftSwitchMode}
        composerTools={(port) => (
          <>
            <button
              type="button"
              disabled={port.disabled}
              onClick={() => port.appendText("next draft")}
            >
              Insert text
            </button>
            <button
              type="button"
              disabled={port.disabled}
              onClick={() =>
                port.addFiles([new File(["hello"], "notes.txt", { type: "text/plain" })])
              }
            >
              Attach notes
            </button>
          </>
        )}
        autoFocusEnabled={false}
        enableSlashAndAtPanels={false}
        {...props}
      />
    );
  }
  const node = (props: Partial<ConversationComposerProps>, available: boolean) => (
    <EditorProviders services={services}>
      <RemoteConversationAvailability available={available}>
        <Owned props={{ ...defaults, ...props }} />
      </RemoteConversationAvailability>
    </EditorProviders>
  );
  const view = render(node({}, true));
  return {
    ...view,
    onSend,
    onSettled,
    onStop,
    registry,
    attachmentPut,
    workspacePath,
    update: (props: Partial<ConversationComposerProps> = {}, available = true) =>
      view.rerender(node(props, available)),
    editor: () => required<HTMLElement>(view.container, tid(TID_V4_COMPOSER_INPUT)),
    button: (id = TID_V4_COMPOSER_SEND) => required<HTMLButtonElement>(view.container, tid(id)),
    tool: (label: string) => {
      const button = Array.from(view.container.querySelectorAll("button")).find(
        (el) => el.textContent === label,
      );
      if (!button) throw new Error(`Missing tool ${label}`);
      return button;
    },
    draft: (sessionId = SESSION) => readV4ComposerDraft(workspacePath, undefined, sessionId, SCOPE),
    history: (sessionId = SESSION) =>
      readPromptHistoryEntries(composerDraftScopeKey(workspacePath, sessionId, "desktop")),
  };
}

function register(
  registry: PendingCommandRegistry,
  text: string,
  options?: Parameters<ConversationComposerProps["onSendText"]>[1],
): CommandEnvelope {
  const envelope: CommandEnvelope = {
    commandId: "command-1",
    clientId: "client",
    sessionId: SESSION,
    issuedAt: 1,
    type: "sendText",
    payload: { text },
  };
  registry.record(envelope);
  options?.onCommandCreated?.(envelope.commandId);
  return envelope;
}

beforeEach(() => {
  localStorage.clear();
  vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame"] });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("composer input, recovery and permissions", () => {
  it("defers an external insertion while offline, persists it before acknowledging, and retries only the confirmation", async () => {
    const view = mount({}, "already writing");
    await frame();
    const acknowledged = vi.fn((id: number) => {
      expect(id).toBe(12);
      expect(view.draft()?.text).toBe("already writing\n\nexternal note");
    });
    const external = {
      externalTextInsertRequest: { requestId: 12, mode: "append" as const, text: "external note" },
      onExternalTextInsertApplied: acknowledged,
    };
    view.update({ ...external, showInteractionStatus: true }, false);
    await frame();
    expect(view.editor().textContent).toBe("already writing");
    expect(view.editor().getAttribute("contenteditable")).toBe("false");
    expect(view.container.querySelector(tid("remote-send-unavailable"))?.textContent).toBeTruthy();
    expect(acknowledged).not.toHaveBeenCalled();
    view.update(external);
    await frame();
    await frame();
    expect(acknowledged).toHaveBeenCalledTimes(1);
    expect(view.editor().textContent).toContain("external note");
    view.update({ ...external, externalTextInsertRetry: 1 });
    expect(acknowledged.mock.calls).toEqual([[12], [12]]);
    expect(view.editor().textContent?.match(/external note/g)).toHaveLength(1);
  });

  it("does not transfer a deferred insertion into a different conversation", async () => {
    const view = mount({}, "draft in A");
    await frame();
    const confirm = vi.fn();
    const request = {
      externalTextInsertRequest: { requestId: 20, text: "A only" },
      onExternalTextInsertApplied: confirm,
    };
    view.update({ ...request, readOnly: true });
    await frame();
    view.update({
      ...request,
      sessionId: "conversation-2",
      snapshot: snapshot({ sessionId: "conversation-2" }),
    });
    await frame();
    await frame();
    expect(view.editor().textContent).toBe("");
    expect(view.draft()?.text).toBe("draft in A");
    expect(confirm).not.toHaveBeenCalled();
  });

  it("keeps existing text while runtime initialization blocks editing, then allows tools and submit once ready", async () => {
    const view = mount(
      {
        snapshot: snapshot({
          runtimeInitialization: { status: "initializing", attemptId: "boot" },
        }),
        showInteractionStatus: true,
      },
      "draft before startup",
    );
    await frame();
    expect(view.editor().getAttribute("contenteditable")).toBe("false");
    expect(view.tool("Insert text").disabled).toBe(true);
    expect(view.tool("Attach notes").disabled).toBe(true);
    expect(view.button().disabled).toBe(true);
    view.update({
      snapshot: snapshot({ runtimeInitialization: { status: "ready", attemptId: "boot" } }),
    });
    click(view.tool("Insert text"));
    await flush();
    click(view.button());
    await flush();
    expect(view.onSend).toHaveBeenCalledWith(
      "draft before startup\n\nnext draft",
      expect.anything(),
    );
  });

  it("gates host suggestions on the current editable scope and pending projection, then submits an accepted suggestion", async () => {
    const active = snapshot({ composerPredictions: ["Draft a response"] });
    const view = mount({ snapshot: active, inputPending: true });
    const suggestion = 'button[title="Draft a response"]';
    await frame();
    expect(view.container.querySelector(suggestion)).toBeNull();
    view.update({ snapshot: { ...active, sessionId: "previous" }, inputPending: false });
    expect(view.container.querySelector(suggestion)).toBeNull();
    view.update({ snapshot: active, inputPending: false, readOnly: true });
    expect(view.container.querySelector(suggestion)).toBeNull();
    view.update({ snapshot: active, inputPending: false });
    click(required<HTMLButtonElement>(view.container, suggestion));
    await flush();
    expect(view.container.querySelector(suggestion)).toBeNull();
    click(view.button());
    await flush();
    expect(view.onSend).toHaveBeenCalledWith(
      "Draft a response",
      expect.objectContaining({ submittedDraftText: "Draft a response" }),
    );
    expect(view.history()).toEqual(["Draft a response"]);
  });

  it("writes the latest editor state on pagehide and restores it on reopen", async () => {
    const view = mount({}, "original");
    await frame();
    click(view.tool("Insert text"));
    await flush();
    act(() => window.dispatchEvent(new Event("pagehide")));
    expect(view.draft()).toMatchObject({
      text: "original\n\nnext draft",
      editorStateJson: expect.any(String),
    });
    view.unmount();
    const reopened = mount({}, "", view.workspacePath);
    await frame();
    expect(reopened.editor().textContent).toContain("original");
    expect(reopened.editor().textContent).toContain("next draft");
  });
});

describe("composer submission and asynchronous settlement", () => {
  it("uses the active foreground id for steering in a bound browser conversation", async () => {
    const view = mount({
      snapshot: snapshot({ inputRouting: { mode: "streamingChoice" }, control: RUNNING }),
    });
    await frame();
    expect(view.button(TID_V4_STOP).disabled).toBe(false);
    click(view.tool("Insert text"));
    await flush();
    click(view.button());
    await flush();
    expect(view.onSend).toHaveBeenCalledWith(
      "next draft",
      expect.objectContaining({
        streamingBehavior: "steer",
        expectedForegroundExecutionId: "turn-7",
      }),
    );
    expect(view.onStop).not.toHaveBeenCalled();
  });

  it("queues ordinary bound chat as a follow-up while a review subagent occupies the turn", async () => {
    const view = mount({
      snapshot: snapshot({
        inputRouting: { mode: "streamingChoice" },
        control: {
          ...RUNNING,
          activeWorks: [
            {
              kind: "foregroundSubagent",
              startedAt: 1,
              foregroundExecutionId: "turn-review",
              sourceCommandId: "review-1",
            },
          ],
        },
      }),
    });
    await frame();
    click(view.tool("Insert text"));
    await flush();
    click(view.button());
    await flush();
    const options = view.onSend.mock.calls[0]?.[1];
    expect(options).toMatchObject({ streamingBehavior: "followUp" });
    expect(options).not.toHaveProperty("expectedForegroundExecutionId");
  });

  it("offers an explicit follow-up rather than ordinary submit in the unbound busy composer", async () => {
    const view = mount({
      conversationCommands: undefined,
      snapshot: snapshot({ inputRouting: { mode: "streamingChoice" }, control: RUNNING }),
    });
    await frame();
    click(view.tool("Insert text"));
    await flush();
    expect(view.container.querySelector(tid(TID_V4_COMPOSER_SEND))).toBeNull();
    click(view.button("v4-composer-follow-up"));
    await flush();
    expect(view.onSend).toHaveBeenCalledWith(
      "next draft",
      expect.objectContaining({ streamingBehavior: "followUp" }),
    );
  });

  it("reverses guide to queue only for the modified pointer submission", async () => {
    vi.spyOn(navigator, "platform", "get").mockReturnValue("Win32");
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Windows");
    const view = mount(
      {
        conversationCommands: undefined,
        snapshot: snapshot({
          inputRouting: { mode: "guide" },
          control: RUNNING,
          config: { ...CONFIG, followupMode: "guide" },
        }),
      },
      "retry this prompt",
    );
    await frame();
    view.onSend.mockResolvedValueOnce("blocked");
    act(() =>
      view
        .button()
        .dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, ctrlKey: true })),
    );
    await flush();
    expect(view.onSend).toHaveBeenCalledWith(
      "retry this prompt",
      expect.objectContaining({ requestedDelivery: "queue" }),
    );
    expect(view.editor().textContent).toBe("retry this prompt");
    expect(view.history()).toEqual([]);
    click(view.button());
    await flush();
    expect(view.onSend).toHaveBeenCalledTimes(2);
    expect(view.onSend.mock.lastCall?.[1]).not.toHaveProperty("requestedDelivery");
    expect(view.history()).toEqual(["retry this prompt"]);
  });

  it.each([
    { scenario: "restores the submitted draft", replacement: null },
    {
      scenario: "preserves new typing instead of restoring the submitted draft",
      replacement: "new prompt",
    },
  ])("after a blocked Ctrl-click send-now, $scenario", async ({ replacement }) => {
    vi.spyOn(navigator, "platform", "get").mockReturnValue("Win32");
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Windows");
    const original = "retry this prompt";
    const view = mount(
      {
        conversationCommands: undefined,
        snapshot: snapshot({ inputRouting: { mode: "enqueue" }, control: RUNNING }),
      },
      original,
    );
    const delivery = Promise.withResolvers<"blocked">();
    view.onSend.mockReturnValueOnce(delivery.promise);
    await frame();

    act(() =>
      view
        .button()
        .dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, ctrlKey: true })),
    );
    await flush();
    expect(view.onSend).toHaveBeenCalledWith(
      original,
      expect.objectContaining({ requestedDelivery: "startNow" }),
    );
    expect(view.editor().textContent).toBe("");

    if (replacement !== null) {
      focusEditor(view.container);
      await typeText(view.container, replacement);
      expect(view.editor().textContent).toBe(replacement);
    }

    await act(async () => delivery.resolve("blocked"));
    await frame();
    const expectedDraft = replacement ?? original;
    expect.soft(view.editor().textContent).toBe(expectedDraft);
    expect(view.draft()?.text).toBe(expectedDraft);
    expect(view.history()).toEqual([]);

    click(view.button());
    await flush();
    expect(view.onSend).toHaveBeenCalledTimes(2);
    expect(view.onSend.mock.lastCall?.[0]).toBe(expectedDraft);
    expect(view.onSend.mock.lastCall?.[1]).not.toHaveProperty("requestedDelivery");
    expect(view.history()).toEqual([expectedDraft]);
  });

  it("preserves the draft when model submission cannot be built, then forwards a complete selection", async () => {
    const view = mount({ createSubmissionFromComposer: () => null }, "needs a model");
    await frame();
    click(view.button());
    await flush();
    expect(view.onSend).not.toHaveBeenCalled();
    expect(view.editor().textContent).toBe("needs a model");
    expect(view.draft()?.text).toBe("needs a model");
    const submission = {
      modelSelection: {
        providerId: "acme",
        modelId: "patched",
        options: { reasoningLevel: "low" },
      },
      mode: "guarded",
      planEnabled: true,
    } as const;
    view.update({ createSubmissionFromComposer: () => submission });
    click(view.button());
    await flush();
    expect(view.onSend).toHaveBeenCalledWith(
      "needs a model",
      expect.objectContaining({ submission }),
    );
    expect(view.history()).toEqual(["needs a model"]);
  });

  it("does not submit a pending file, then sends its uploaded reference without a second upload", async () => {
    const view = mount({}, "read the file");
    const started = Promise.withResolvers<void>();
    const upload = Promise.withResolvers<{ ref: string }>();
    view.attachmentPut.mockImplementationOnce(() => {
      started.resolve();
      return upload.promise;
    });
    await frame();
    await act(async () => {
      view.tool("Attach notes").click();
      await started.promise;
    });
    expect(view.container.querySelector('[title="notes.txt"]')).not.toBeNull();
    expect(view.button().disabled).toBe(true);
    click(view.button());
    expect(view.onSend).not.toHaveBeenCalled();
    await act(async () => upload.resolve({ ref: "attachment-notes" }));
    expect(view.button().disabled).toBe(false);
    click(view.button());
    await flush();
    expect(view.onSend).toHaveBeenCalledWith(
      "read the file",
      expect.objectContaining({
        attachments: [
          { ref: "attachment-notes", fileName: "notes.txt", mime: "text/plain", bytes: 5 },
        ],
      }),
    );
    expect(view.attachmentPut).toHaveBeenCalledTimes(1);
    expect(view.container.querySelector('[title="notes.txt"]')).toBeNull();
  });

  it("requires an explicit retry for a failed attachment and keeps the attachment through a blocked send", async () => {
    const view = mount({}, "read my notes");
    const failed = Promise.withResolvers<void>();
    view.attachmentPut.mockImplementationOnce(async () => {
      failed.resolve();
      throw new Error("payloadTooLarge");
    });
    await frame();
    await act(async () => {
      view.tool("Attach notes").click();
      await failed.promise;
    });
    const retry = required<HTMLButtonElement>(
      view.container,
      `[data-testid^="${TID_V4_ATTACHMENT_UPLOAD_RETRY}"]`,
    );
    expect(view.button().disabled).toBe(true);
    click(retry);
    await flush();
    expect(view.attachmentPut).toHaveBeenCalledTimes(2);
    expect(view.button().disabled).toBe(false);
    view.onSend.mockResolvedValueOnce("blocked");
    click(view.button());
    await flush();
    expect(view.editor().textContent).toBe("read my notes");
    expect(view.container.querySelector('[title="notes.txt"]')).not.toBeNull();
    click(view.button());
    await flush();
    expect(view.onSend).toHaveBeenLastCalledWith(
      "read my notes",
      expect.objectContaining({
        attachments: [expect.objectContaining({ ref: "uploaded-ref" })],
      }),
    );
    expect(view.container.querySelector('[title="notes.txt"]')).toBeNull();
  });

  it("sends a selected slide element even without typed text and consumes the context after success", async () => {
    const view = mount();
    await frame();
    const element: PptxElementReference = {
      id: "slide-ref",
      workspacePath: view.workspacePath,
      sourcePath: `${view.workspacePath}/budget.pptx`,
      sourceTitle: "Budget",
      sourceFingerprint: `sha256:${"a".repeat(64)}`,
      slideIndex: 1,
      slidePart: "ppt/slides/slide2.xml",
      nodeId: "node-3",
      nodeName: "Quarterly totals",
      nodeType: "shape",
      text: "Budget figures",
      bounds: { x: 0, y: 0, width: 100, height: 20 },
      zIndex: 0,
      capturedAt: 1,
    };
    await act(async () => {
      window.dispatchEvent(
        new CustomEvent(PPTX_ELEMENT_REFERENCE_ADD_TO_CHAT_EVENT, {
          detail: element,
          cancelable: true,
        }),
      );
    });
    expect(view.button().disabled).toBe(false);
    click(view.button());
    await flush();
    const call = view.onSend.mock.lastCall;
    if (!call) throw new Error("Context-only prompt was not submitted");
    const [body, options] = call;
    expect(parseComposerPromptContexts(body, { workspacePath: view.workspacePath })).toMatchObject({
      visibleContent: "",
      pptxElements: [
        expect.objectContaining({
          sourcePath: element.sourcePath,
          nodeId: element.nodeId,
          text: element.text,
        }),
      ],
    });
    expect(options).toMatchObject({ contextAttachmentCount: 1, submittedDraftText: "" });
    expect(view.button().disabled).toBe(true);
    expect(view.history()).toEqual([]);
  });

  it("reconfirms the latest held queue if the first confirmation response races another client", async () => {
    const held = (id: string) => snapshot({ queue: { autoDrain: false, items: [queueItem(id)] } });
    const pending = Promise.withResolvers<"confirmationRequired">();
    const view = mount({ snapshot: held("old-queue-item") }, "after the queue");
    view.onSend.mockReturnValueOnce(pending.promise);
    await frame();
    click(view.button());
    await flush();
    view.update({ snapshot: held("new-queue-item") });
    await act(async () => pending.resolve("confirmationRequired"));
    const dialog = required<HTMLElement>(document.body, tid(TID_V4_PAUSED_QUEUE_SEND_DIALOG));
    click(required<HTMLButtonElement>(dialog, tid(TID_V4_COMPOSER_KEEP_QUEUE_SEND)));
    await flush();
    expect(view.onSend).toHaveBeenLastCalledWith(
      "after the queue",
      expect.objectContaining({
        heldQueueDisposition: "keepQueueAndSend",
        expectedHeldQueueItemIds: ["new-queue-item"],
      }),
    );
    expect(document.body.querySelector(tid(TID_V4_PAUSED_QUEUE_SEND_DIALOG))).toBeNull();
  });

  it("settles once when the ACK precedes the send promise and defers external input until the send returns", async () => {
    const view = mount({}, "first prompt");
    const pending = Promise.withResolvers<"sent">();
    let command: CommandEnvelope | undefined;
    view.onSend.mockImplementationOnce((text, options) => {
      command = register(view.registry, text, options);
      return pending.promise;
    });
    await frame();
    click(view.button());
    await flush();
    expect(view.button().disabled).toBe(true);
    const envelope = command;
    if (!envelope) throw new Error("Command was not created");
    await act(async () =>
      view.registry.applyAck(envelope, {
        commandId: envelope.commandId,
        status: "duplicate",
        revisionAtDecision: 2,
      }),
    );
    expect(view.onSettled.mock.calls).toEqual([[envelope.commandId]]);
    expect(view.editor().textContent).toBe("");
    view.update({ externalTextInsertRequest: { requestId: 21, text: "second prompt" } });
    await frame();
    expect(view.editor().textContent).toBe("");
    await act(async () => pending.resolve("sent"));
    await frame();
    await frame();
    expect(view.editor().textContent).toBe("second prompt");
    expect(view.history()).toEqual(["first prompt"]);
    expect(view.onSettled.mock.calls).toEqual([[envelope.commandId]]);
  });

  it("clears the restored draft when a lost ACK is reconciled after the composer unmounts", async () => {
    const view = mount({}, "possibly admitted");
    const pending = Promise.withResolvers<"sent">();
    let command: CommandEnvelope | undefined;
    view.onSend.mockImplementationOnce((text, options) => {
      command = register(view.registry, text, options);
      return pending.promise;
    });
    await frame();
    click(view.button());
    await flush();
    await act(async () => pending.reject(new Error("transport lost")));
    expect(view.editor().textContent).toBe("possibly admitted");
    expect(view.draft()?.text).toBe("possibly admitted");
    expect(view.history()).toEqual([]);
    view.unmount();
    const envelope = command;
    if (!envelope) throw new Error("Command was not created");
    view.registry.reconcileSnapshot(
      snapshot({
        queue: {
          autoDrain: true,
          items: [{ ...queueItem("admitted"), sourceCommandId: envelope.commandId }],
        },
      }),
    );
    expect(view.history()).toEqual(["possibly admitted"]);
    const reconnect = mount({ commandRegistry: view.registry }, "", view.workspacePath);
    await frame();
    expect(reconnect.editor().textContent).toBe("");
    expect(reconnect.button().disabled).toBe(true);
  });

  it("settles a lost ACK after remount without removing new text, edited quotes or new quotes", async () => {
    const originalText = "possibly admitted";
    const view = mount({}, originalText);
    const sent = {
      id: "sent",
      contentType: "markdown",
      sourceKey: "notes",
      sourceTitle: "Notes",
      text: "sent selection",
    } as const;
    const annotated = { ...sent, id: "annotated", text: "annotated selection" };
    await act(async () =>
      setConversationSelectionReferenceScope(SESSION, view.workspacePath, [sent, annotated]),
    );
    const pending = Promise.withResolvers<"sent">();
    let command: CommandEnvelope | undefined;
    view.onSend.mockImplementationOnce((text, options) => {
      command = register(view.registry, text, options);
      return pending.promise;
    });
    await frame();
    click(view.button());
    await flush();
    await act(async () => pending.reject(new Error("transport lost")));
    view.unmount();

    const reconnect = mount({ commandRegistry: view.registry }, "", view.workspacePath);
    await frame();
    expect(reconnect.editor().textContent).toBe(originalText);
    expect(view.onSend.mock.calls[0]?.[1]?.conversationQuotes).toMatchObject([
      { text: sent.text },
      { text: annotated.text },
    ]);
    const amended = { ...annotated, comment: "new annotation" };
    const added = { ...sent, id: "added", text: "new selection" };
    await act(async () =>
      setConversationSelectionReferenceScope(SESSION, view.workspacePath, [sent, amended, added]),
    );
    await act(async () => reconnect.tool("Insert text").click());
    const editedText = reconnect.editor().textContent;
    expect(editedText).toContain(originalText);
    expect(editedText).toContain("next draft");

    const envelope = command;
    if (!envelope) throw new Error("Command was not created");
    await act(async () =>
      view.registry.reconcileSnapshot(
        snapshot({
          queue: {
            autoDrain: true,
            items: [{ ...queueItem("admitted"), sourceCommandId: envelope.commandId }],
          },
        }),
      ),
    );
    expect(reconnect.editor().textContent).toBe(editedText);
    expect(reconnect.button().disabled).toBe(false);
    expect(reconnect.history()).toEqual([originalText]);
    expect(getConversationSelectionReferenceScope(SESSION, view.workspacePath)).toEqual([
      amended,
      added,
    ]);
    expect(reconnect.onSend).not.toHaveBeenCalled();
  });

  it("settles the typed draft once when confirmation arrives in the same editor after disconnect", async () => {
    const view = mount();
    await frame();
    await act(async () => view.tool("Insert text").click());
    const prompt = view.editor().textContent;
    expect(prompt).toContain("next draft");
    let command: CommandEnvelope | undefined;
    view.onSend.mockImplementationOnce(async (text, options) => {
      command = register(view.registry, text, options);
      throw new Error("transport lost");
    });
    click(view.button());
    await flush();
    expect(view.editor().textContent).toBe(prompt);
    expect(view.history()).toEqual([]);
    const envelope = command;
    if (!envelope) throw new Error("Command was not created");
    await act(async () => {
      view.registry.applyAck(envelope, {
        commandId: envelope.commandId,
        status: "accepted",
        revisionAtDecision: 2,
      });
      view.registry.reconcileSnapshot(
        snapshot({
          queue: {
            autoDrain: true,
            items: [{ ...queueItem("confirmed"), sourceCommandId: envelope.commandId }],
          },
        }),
      );
    });
    expect(view.editor().textContent).toBe("");
    expect(view.button().disabled).toBe(true);
    expect(view.history()).toEqual([prompt]);
    expect(view.onSettled.mock.calls).toEqual([[envelope.commandId]]);
    expect(view.onSend).toHaveBeenCalledTimes(1);
  });

  it.each([false, true])("settles a rejected command in the remounted editor (edited: %s)", async (edited) => {
    const original = "submitted in the original pane";
    const first = mount({}, original);
    const pending = Promise.withResolvers<"sent">();
    first.onSend.mockImplementationOnce((text, options) => {
      register(first.registry, text, options);
      return pending.promise;
    });
    await frame();
    click(first.button());
    await flush();
    first.unmount();
    const reopen = () => mount({ commandRegistry: first.registry }, "", first.workspacePath);
    const second = reopen();
    await frame();
    expect(second.editor().textContent).toBe("");
    if (edited) {
      click(second.tool("Insert text"));
      await flush();
      expect(second.editor().textContent).toBe("next draft");
    }
    second.unmount();
    const current = reopen();
    await frame();
    await act(async () => {
      first.registry.rejectCommand(SESSION, "command-1");
      pending.reject(new Error("admission refused"));
    });
    const expected = edited ? "next draft" : original;
    expect(current.editor().textContent).toBe(expected);
    expect(current.draft()?.text).toBe(expected);
    expect(current.history()).toEqual([]);
    click(current.button());
    await flush();
    expect(current.onSend).toHaveBeenCalledWith(expected, expect.anything());
    expect(current.history()).toEqual([expected]);
  });

  it("clears a draft restored after remount only when the original command is admitted", async () => {
    const original = "awaiting confirmation";
    const first = mount({}, original);
    const pending = Promise.withResolvers<"sent">();
    first.onSend.mockImplementationOnce((text, options) => {
      register(first.registry, text, options);
      return pending.promise;
    });
    await frame();
    click(first.button());
    await flush();
    first.unmount();
    const current = mount({ commandRegistry: first.registry }, "", first.workspacePath);
    await frame();
    await act(async () => pending.reject(new Error("transport lost")));
    expect(current.editor().textContent).toBe(original);
    expect(current.history()).toEqual([]);
    await act(async () => {
      first.registry.reconcileSnapshot(
        snapshot({
          queue: {
            autoDrain: true,
            items: [{ ...queueItem("admitted"), sourceCommandId: "command-1" }],
          },
        }),
      );
    });
    expect(current.editor().textContent).toBe("");
    expect(current.history()).toEqual([original]);
    expect(current.onSend).not.toHaveBeenCalled();
  });

  it("keeps a rejected command's draft available for retry without adding it to history", async () => {
    const view = mount({}, "save this on rejection");
    const pending = Promise.withResolvers<"sent">();
    let command: CommandEnvelope | undefined;
    view.onSend.mockImplementationOnce((text, options) => {
      command = register(view.registry, text, options);
      return pending.promise;
    });
    await frame();
    click(view.button());
    await flush();
    const envelope = command;
    if (!envelope) throw new Error("Command was not created");
    await act(async () => {
      view.registry.applyAck(envelope, {
        commandId: envelope.commandId,
        status: "rejected",
        revisionAtDecision: 2,
      });
      pending.reject(new Error("host rejected command"));
    });
    expect(view.editor().textContent).toBe("save this on rejection");
    expect(view.draft()?.text).toBe("save this on rejection");
    expect(view.history()).toEqual([]);
    expect(view.onSettled).not.toHaveBeenCalled();
    click(view.button());
    await flush();
    expect(view.history()).toEqual(["save this on rejection"]);
  });

  it("waits for IME composition to end before restoring and acknowledging returned input", async () => {
    const acknowledgeReturnedInputs = vi.fn(async (_ids: string[]) => undefined);
    const view = mount({ acknowledgeReturnedInputs }, "正在編輯");
    await frame();
    act(() =>
      view.editor().dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true })),
    );
    view.update({
      snapshot: snapshot({
        queue: {
          autoDrain: true,
          items: [],
          returnedInputs: [
            { sourceCommandId: "ime-return", text: "returned message", attachments: [] },
          ],
        },
      }),
    });
    await flush();
    // Lexical may append a zero-width composition sentinel to the DOM text.
    expect(view.editor().textContent?.replaceAll("\u200b", "")).toBe("正在編輯");
    expect(view.draft()?.text).toBe("正在編輯");
    expect(acknowledgeReturnedInputs).not.toHaveBeenCalled();
    act(() =>
      view.editor().dispatchEvent(new CompositionEvent("compositionend", { bubbles: true })),
    );
    await frame();
    expect(view.editor().textContent?.replaceAll("\u200b", "")).toMatch(
      /^returned message\s*正在編輯$/u,
    );
    expect(view.draft()?.text).toBe("returned message\n\n正在編輯");
    expect(acknowledgeReturnedInputs.mock.calls).toEqual([[["ime-return"]]]);
  });

  it("defers returned input while a command is being projected, reuses its ready attachment, and forwards structured quotes on resend", async () => {
    const attachment = {
      ref: "existing-artifact",
      fileName: "report.pdf",
      mime: "application/pdf",
      bytes: 32,
    };
    const quote = { text: "quoted part", path: "guide.md", comment: "please address this" };
    const returned = snapshot({
      queue: {
        autoDrain: false,
        items: [],
        returnedInputs: [
          {
            sourceCommandId: "returned-command",
            text: "",
            attachments: [attachment],
            conversationQuotes: [quote],
          },
        ],
      },
    });
    const acknowledgeReturnedInputs = vi.fn(async (_ids: string[]) => undefined);
    const view = mount({ snapshot: returned, inputPending: true, acknowledgeReturnedInputs });
    await frame();
    expect(acknowledgeReturnedInputs).not.toHaveBeenCalled();
    expect(view.container.querySelector('[title="report.pdf"]')).toBeNull();
    view.update({ inputPending: false });
    await flush();
    expect(acknowledgeReturnedInputs.mock.calls).toEqual([[["returned-command"]]]);
    expect(view.container.querySelector('[title="report.pdf"]')).not.toBeNull();
    expect(getConversationSelectionReferenceScope(SESSION, view.workspacePath)).toMatchObject([
      { text: "quoted part", sourceKey: "guide.md" },
    ]);
    view.update({ inputPending: false, snapshot: snapshot() });
    click(view.button());
    await flush();
    expect(view.onSend).toHaveBeenCalledWith(
      "",
      expect.objectContaining({
        attachments: [attachment],
        contextAttachmentCount: 1,
        conversationQuotes: [expect.objectContaining({ text: "quoted part", path: "guide.md" })],
      }),
    );
    expect(view.onSend.mock.calls[0]?.[1]?.conversationQuotes?.[0]).not.toHaveProperty("comment");
    expect(view.attachmentPut).not.toHaveBeenCalled();
    expect(view.container.querySelector('[title="report.pdf"]')).toBeNull();
    expect(getConversationSelectionReferenceScope(SESSION, view.workspacePath)).toEqual([]);
  });

  it("sends a quote-only native input with the user annotation and keeps it on a blocked response", async () => {
    const view = mount({ conversationCommands: undefined });
    await frame();
    await act(async () =>
      setConversationSelectionReferenceScope(SESSION, view.workspacePath, [
        {
          id: "quote",
          contentType: "markdown",
          sourceKey: "notes",
          sourceTitle: "Notes",
          text: "selection",
          comment: "user annotation",
        },
      ]),
    );
    view.onSend.mockResolvedValueOnce("blocked");
    click(view.button());
    await flush();
    expect(view.onSend).toHaveBeenCalledWith(
      "",
      expect.objectContaining({
        contextAttachmentCount: 1,
        conversationQuotes: [
          expect.objectContaining({ text: "selection", comment: "user annotation" }),
        ],
      }),
    );
    expect(view.button().disabled).toBe(false);
    click(view.button());
    await flush();
    expect(getConversationSelectionReferenceScope(SESSION, view.workspacePath)).toEqual([]);
    expect(view.button().disabled).toBe(true);
  });
});
