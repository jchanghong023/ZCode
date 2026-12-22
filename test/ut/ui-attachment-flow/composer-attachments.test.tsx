// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, expect, it, vi, type Mock } from "bun:test";
import type {
  CommandAck,
  CommandEnvelope,
  ConversationSnapshot,
  SessionConfigState,
} from "../../../packages/shared/src/zcode-protocol-v4/index.js";
import { PROTOCOL_V4_LIMITS } from "../../../packages/shared/src/zcode-protocol-v4/index.js";
import {
  TID_V4_ATTACHMENT_UPLOAD_RETRY,
  TID_V4_COMPOSER_INPUT,
  TID_V4_COMPOSER_SEND,
} from "../../../packages/shared/src/test-ids.js";
import {
  ConversationComposer,
  type ConversationComposerProps,
} from "../../../packages/ui/src/v4/ConversationComposer.js";
import { PendingCommandRegistry } from "../../../packages/ui/src/v4/pendingCommandRegistry.js";
import { useDraftConfigControl } from "../../../packages/ui/src/v4/composer/useDraftConfigControl.js";
import type { ComposerScope } from "../../../packages/ui/src/v4/composer/composerDraftStore.js";
import { useDraftSessionPrewarm } from "../../../packages/ui/src/v4/composer/useDraftSessionPrewarm.js";
import { useConversationDropTarget } from "../../../packages/ui/src/v4/composer/conversationDropTarget.js";
import {
  COMPOSER_ATTACHMENT_AUTO_RETRY_DELAY_MS,
  COMPOSER_ATTACHMENT_COMPLETE_VISIBLE_MS,
} from "../../../packages/ui/src/v4/composer/useComposerAttachments.js";
import { render } from "../support/render.js";
import { EditorProviders, makeEditorServices } from "../ui-editor/harness.js";

type Put = ConversationComposerProps["attachmentPut"];
type PutOptions = NonNullable<Parameters<Put>[1]>;
type Dispatch = Parameters<typeof useDraftSessionPrewarm>[0]["dispatchCommand"];
const A = "session-a";
const B = "session-b";
const SCOPE: ComposerScope = { clientNamespace: "desktop", hostId: "local", projectId: null };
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
function snapshot(sessionId: string, initializing: boolean): ConversationSnapshot {
  return {
    protocolVersion: 1,
    sessionId,
    logEpoch: "epoch-1",
    seq: 1,
    revision: 1,
    config: CONFIG,
    inputRouting: { mode: "startNow" },
    control: {
      phase: "completedSuccess",
      sessionEnded: true,
      canStop: false,
      stopState: "idle",
      stopTargetKind: "assistant",
      activeWorks: [],
      lastError: null,
      apiRetry: null,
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
    ...(initializing
      ? ({ runtimeInitialization: { status: "initializing", attemptId: "boot" } } as const)
      : {}),
  };
}
function required<T extends Element>(root: ParentNode, selector: string): T {
  const element = root.querySelector<T>(selector);
  if (!element) throw new Error(`Missing ${selector}`);
  return element;
}
const tid = (id: string) => `[data-testid="${id}"]`;
const click = (element: HTMLElement) => act(() => element.click());
const flush = () => act(async () => {});
const frame = () => act(async () => vi.advanceTimersToNextFrame());
const completion = () =>
  act(async () => vi.advanceTimersByTime(COMPOSER_ATTACHMENT_COMPLETE_VISIBLE_MS));
const text = (name: string, contents = "hello") =>
  new File([contents], name, { type: "text/plain" });
const append = (name: string) => `Attach ${name}`;
const attachmentRole = (kind: string) => `[data-composer-attachment-kind="${kind}"]`;
let workspaceSequence = 0;

function mount(
  files: readonly File[],
  options: { sessionId?: string | null; dispatch?: Dispatch; initializing?: boolean } = {},
) {
  const workspacePath = `/attachment-flow-${++workspaceSequence}`;
  const services = makeEditorServices();
  const registry = new PendingCommandRegistry({ storage: null });
  const put = vi.fn<Put>();
  const onSend = vi.fn<ConversationComposerProps["onSendText"]>();
  const transportIdentity = {};
  const dispatch = options.dispatch ?? vi.fn<Dispatch>();
  let connectionListener: (() => void) | null = null;
  const subscribe = (listener: () => void) => {
    connectionListener = listener;
    return () => {
      connectionListener = null;
    };
  };
  function Pane({
    sessionId,
    initializing,
    invalidationVersion,
  }: {
    sessionId: string | null;
    initializing: boolean;
    invalidationVersion: number;
  }) {
    const currentSnapshot = sessionId === null ? null : snapshot(sessionId, initializing);
    const draft = useDraftConfigControl({
      workspacePath,
      sessionId,
      sessionConfig: currentSnapshot?.config,
      newTaskComposerScope: SCOPE,
      modelSelectionService: null,
    });
    const prewarm = useDraftSessionPrewarm({
      enabled: sessionId === null && options.dispatch !== undefined,
      workspaceKey: workspacePath,
      paneId: "attachment-pane",
      transportIdentity,
      dispatchCommand: dispatch,
      invalidationVersion,
    });
    const [dropTarget, registerDropTarget] = useConversationDropTarget();
    return (
      <>
        <div
          data-testid="drop-surface"
          data-active={dropTarget?.active}
          onDragOver={dropTarget?.onDragOver}
          onDragLeave={dropTarget?.onDragLeave}
          onDrop={dropTarget?.onDrop}
        >
          <span>Conversation surface</span>
        </div>
        <ConversationComposer
          workspacePath={workspacePath}
          sessionId={sessionId}
          draftMode={sessionId === null}
          snapshot={currentSnapshot}
          composerDraft={draft.composerDraft}
          composerDraftScopeToken={draft.composerDraftScopeToken}
          stageComposerContent={draft.stageComposerContent}
          persistComposerContent={draft.persistComposerContent}
          updateComposerContent={draft.updateComposerContent}
          captureComposerContentLifecycleCommit={draft.captureComposerContentLifecycleCommit}
          captureComposerSubmissionDraftTransaction={
            draft.captureComposerSubmissionDraftTransaction
          }
          onSendText={onSend}
          onStop={() => {}}
          onSelectModel={(provider, model, _source, level) =>
            draft.handleDraftSelectModel(provider, model, level)
          }
          onSelectThought={draft.handleDraftSelectThought}
          onSwitchMode={draft.handleDraftSwitchMode}
          attachmentSessionId={sessionId ?? prewarm.binding?.sessionId}
          attachmentPut={put}
          onConnectionReplaced={subscribe}
          onDropTargetControllerChange={registerDropTarget}
          commandRegistry={registry}
          conversationCommands={[]}
          composerTools={(port) => (
            <>
              {files.map((file) => (
                <button
                  key={file.name}
                  type="button"
                  disabled={port.disabled}
                  onClick={() => port.addFiles([file])}
                >
                  {append(file.name)}
                </button>
              ))}
              <button
                type="button"
                disabled={port.disabled}
                onClick={() => port.appendText("review this draft")}
              >
                Write prompt
              </button>
            </>
          )}
          autoFocusEnabled={false}
          enableSlashAndAtPanels={false}
        />
      </>
    );
  }
  const node = (sessionId: string | null, initializing: boolean, invalidationVersion = 0) => (
    <EditorProviders services={services}>
      <Pane
        sessionId={sessionId}
        initializing={initializing}
        invalidationVersion={invalidationVersion}
      />
    </EditorProviders>
  );
  const view = render(
    node(options.sessionId === undefined ? A : options.sessionId, options.initializing ?? false),
  );
  const chip = (fileName: string) =>
    view.container
      .querySelector(`[title="${fileName}"]`)
      ?.closest("[data-composer-attachment-kind]") ?? null;
  return {
    ...view,
    put,
    onSend,
    registry,
    chip,
    update: (sessionId: string | null, initializing = false, invalidationVersion = 0) =>
      view.rerender(node(sessionId, initializing, invalidationVersion)),
    hide: () => view.rerender(null),
    editor: () => required<HTMLElement>(view.container, tid(TID_V4_COMPOSER_INPUT)),
    send: () => required<HTMLButtonElement>(view.container, tid(TID_V4_COMPOSER_SEND)),
    remove: (root: ParentNode) => click(required(root, "[data-composer-attachment-remove]")),
    replaceConnection: () =>
      act(() => {
        connectionListener?.();
      }),
    tool: (label: string) => {
      const button = [...view.container.querySelectorAll("button")].find(
        (element) => element.textContent === label,
      );
      if (!button) throw new Error(`Missing tool ${label}`);
      return button;
    },
  };
}

function queueUpload(put: Mock<Put>) {
  const started = Promise.withResolvers<{
    params: Parameters<Put>[0];
    options: PutOptions | undefined;
  }>();
  const result = Promise.withResolvers<{ ref: string }>();
  put.mockImplementationOnce((params, options) => {
    started.resolve({ params, options });
    return result.promise;
  });
  return {
    async waitForStart() {
      await act(async () => {
        await started.promise;
      });
      return started.promise;
    },
    resolve: (ref: string) => act(async () => result.resolve({ ref })),
    reject: (error: unknown) => act(async () => result.reject(error)),
  };
}

function drag(type: string, files: File[], relatedTarget: EventTarget | null = null) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, relatedTarget });
  Object.defineProperty(event, "dataTransfer", {
    value: { files, types: ["Files"], dropEffect: "none" },
  });
  return event;
}

beforeEach(() => {
  localStorage.clear();
  vi.useFakeTimers({
    toFake: ["requestAnimationFrame", "cancelAnimationFrame", "setTimeout", "clearTimeout"],
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("uploads an attachment-only draft to its prewarmed session and leaves the destination conversation's attachment alone when send completes", async () => {
  const create = Promise.withResolvers<CommandAck>();
  let creates = 0;
  const dispatch = vi.fn<Dispatch>((type, _payload, target) => {
    if (type === "deleteSession")
      return Promise.resolve({
        commandId: `delete-${target}`,
        status: "noop",
        revisionAtDecision: 2,
      });
    if (type !== "createSession") return Promise.reject(new Error(`Unexpected command: ${type}`));
    creates += 1;
    return creates === 1
      ? create.promise
      : Promise.resolve({
          commandId: "next-draft",
          status: "accepted",
          revisionAtDecision: 3,
          result: { type: "createSession", sessionId: "next-draft" },
        });
  });
  const view = mount([text("draft.txt"), text("other.txt", "new")], { sessionId: B, dispatch });
  await frame();
  const otherUpload = queueUpload(view.put);
  click(view.tool(append("other.txt")));
  expect((await otherUpload.waitForStart()).params.sessionId).toBe(B);
  await otherUpload.resolve(`${B}/other`);
  view.update(null);
  await frame();
  click(view.tool(append("draft.txt")));
  expect(view.chip("draft.txt")?.getAttribute("data-upload-status")).toBe("waitingSession");
  expect(view.send().disabled).toBe(true);
  expect(view.put).toHaveBeenCalledTimes(1);
  const draftUpload = queueUpload(view.put);
  await act(async () =>
    create.resolve({
      commandId: "warm",
      status: "accepted",
      revisionAtDecision: 1,
      result: { type: "createSession", sessionId: "warmed-draft" },
    }),
  );
  expect((await draftUpload.waitForStart()).params).toEqual({
    sessionId: "warmed-draft",
    fileName: "draft.txt",
    mime: "text/plain",
    dataBase64: "aGVsbG8=",
  });
  await draftUpload.resolve("warmed-draft/ref");
  const admission = Promise.withResolvers<"sent">();
  view.onSend.mockImplementationOnce(() => admission.promise);
  click(view.send());
  await flush();
  expect(view.onSend).toHaveBeenCalledExactlyOnceWith(
    "",
    expect.objectContaining({
      attachments: [
        { ref: "warmed-draft/ref", fileName: "draft.txt", mime: "text/plain", bytes: 5 },
      ],
    }),
  );
  view.update(B);
  await frame();
  expect(view.chip("other.txt")?.getAttribute("data-upload-status")).toBe("ready");
  await act(async () => admission.resolve("sent"));
  expect(view.chip("other.txt")?.getAttribute("data-upload-status")).toBe("ready");
  view.update(null);
  await frame();
  expect(view.chip("draft.txt")).toBeNull();
  expect(view.chip("other.txt")).toBeNull();
  view.update(B);
  await frame();
  expect(view.chip("other.txt")?.getAttribute("data-upload-status")).toBe("ready");
  expect(view.put).toHaveBeenCalledTimes(2);
  view.unmount();
  await act(async () => vi.runOnlyPendingTimers());
});

it("keeps a manual retry queued for a replacement prewarm after both automatic attempts fail", async () => {
  const replacement = Promise.withResolvers<CommandAck>();
  let creates = 0;
  const dispatch = vi.fn<Dispatch>((type, _payload, target) => {
    if (type === "deleteSession")
      return Promise.resolve({
        commandId: `delete-${target}`,
        status: "noop",
        revisionAtDecision: 2,
      });
    if (type !== "createSession") return Promise.reject(new Error(`Unexpected command: ${type}`));
    creates += 1;
    return creates === 1
      ? Promise.resolve({
          commandId: "create-before-restart",
          status: "accepted",
          revisionAtDecision: 1,
          result: { type: "createSession", sessionId: "warm-before-restart" },
        })
      : replacement.promise;
  });
  const view = mount([text("retry.txt")], { sessionId: null, dispatch });
  await frame();
  const initial = queueUpload(view.put);
  const automaticRetry = queueUpload(view.put);
  click(view.tool(append("retry.txt")));
  const { params } = await initial.waitForStart();
  expect(params.sessionId).toBe("warm-before-restart");
  await initial.reject(new Error("ECONNRESET"));
  await act(async () => vi.advanceTimersByTime(COMPOSER_ATTACHMENT_AUTO_RETRY_DELAY_MS));
  expect((await automaticRetry.waitForStart()).params).toEqual(params);
  await automaticRetry.reject("ECONNRESET: internal endpoint");
  const chip = required(view.container, attachmentRole("file"));
  expect(chip.getAttribute("data-upload-status")).toBe("failed");
  expect(required(chip, '[role="alert"]').textContent).not.toContain("internal endpoint");
  expect(view.send().disabled).toBe(true);

  view.update(null, false, 1);
  await flush();
  click(required(chip, `[data-testid^="${TID_V4_ATTACHMENT_UPLOAD_RETRY}"]`));
  await act(async () => vi.advanceTimersByTime(COMPOSER_ATTACHMENT_AUTO_RETRY_DELAY_MS));
  expect(chip.getAttribute("data-upload-status")).toBe("waitingSession");
  expect(view.put).toHaveBeenCalledTimes(2);
  expect(view.send().disabled).toBe(true);
  const manualRetry = queueUpload(view.put);
  await act(async () =>
    replacement.resolve({
      commandId: "create-after-restart",
      status: "accepted",
      revisionAtDecision: 3,
      result: { type: "createSession", sessionId: "warm-after-restart" },
    }),
  );
  expect((await manualRetry.waitForStart()).params).toEqual({
    ...params,
    sessionId: "warm-after-restart",
  });
  await manualRetry.resolve("replacement/ref");
  expect(view.send().disabled).toBe(false);
  view.onSend.mockResolvedValueOnce("sent");
  click(view.send());
  await flush();
  expect(view.onSend).toHaveBeenCalledExactlyOnceWith(
    "",
    expect.objectContaining({
      attachments: [
        { ref: "replacement/ref", fileName: "retry.txt", mime: "text/plain", bytes: 5 },
      ],
    }),
  );
  view.unmount();
  await act(async () => vi.runOnlyPendingTimers());
});

it("reconciles an attachment-only submission after reconnect without clearing a newer upload from the same draft", async () => {
  const view = mount([text("sent.txt"), text("keep.txt")]);
  await frame();
  const first = queueUpload(view.put);
  click(view.tool(append("sent.txt")));
  await first.waitForStart();
  await first.resolve(`${A}/sent`);
  const admission = Promise.withResolvers<"sent">();
  const command: CommandEnvelope = {
    commandId: "file-upload-disconnected",
    clientId: "client",
    sessionId: A,
    issuedAt: Date.now(),
    type: "sendText",
    payload: {
      text: "",
      attachments: [{ ref: `${A}/sent`, fileName: "sent.txt", mime: "text/plain", bytes: 5 }],
    },
  };
  view.onSend.mockImplementationOnce((_text, options) => {
    view.registry.record(command);
    options?.onCommandCreated?.(command.commandId);
    return admission.promise;
  });
  click(view.send());
  await flush();
  await act(async () => admission.reject(new Error("connection closed before the ACK")));
  expect(view.chip("sent.txt")?.getAttribute("data-upload-status")).toBe("ready");
  const second = queueUpload(view.put);
  click(view.tool(append("keep.txt")));
  await second.waitForStart();
  await second.resolve(`${A}/keep`);
  view.hide();
  await act(async () =>
    view.registry.applyAck(command, {
      commandId: command.commandId,
      status: "accepted",
      revisionAtDecision: 2,
    }),
  );
  view.update(A);
  await frame();
  expect(view.chip("sent.txt")).toBeNull();
  expect(view.chip("keep.txt")?.getAttribute("data-upload-status")).toBe("ready");
  expect(view.send().disabled).toBe(false);
  expect(view.put).toHaveBeenCalledTimes(2);
});

it("settles a late ACK in the original conversation without consuming a same-named attachment in the current conversation", async () => {
  const name = "notes.txt";
  const view = mount([text(name)]);
  await frame();
  const original = queueUpload(view.put);
  click(view.tool(append(name)));
  expect((await original.waitForStart()).params.sessionId).toBe(A);
  await original.resolve(`${A}/notes`);

  const admission = Promise.withResolvers<"sent">();
  let command: CommandEnvelope | undefined;
  view.onSend.mockImplementationOnce((body, options) => {
    command = {
      commandId: "late-attachment-ack",
      clientId: "client",
      sessionId: A,
      issuedAt: Date.now(),
      type: "sendText",
      payload: { text: body, attachments: options?.attachments },
    };
    view.registry.record(command);
    options?.onCommandCreated?.(command.commandId);
    return admission.promise;
  });
  click(view.send());
  await flush();
  expect(view.onSend).toHaveBeenCalledExactlyOnceWith(
    "",
    expect.objectContaining({
      attachments: [{ ref: `${A}/notes`, fileName: name, mime: "text/plain", bytes: 5 }],
    }),
  );
  await act(async () => admission.reject(new Error("connection lost before ACK")));
  expect(view.chip(name)?.getAttribute("data-upload-status")).toBe("ready");

  view.update(B);
  await frame();
  expect(view.chip(name)).toBeNull();
  const current = queueUpload(view.put);
  click(view.tool(append(name)));
  expect((await current.waitForStart()).params.sessionId).toBe(B);
  await current.resolve(`${B}/notes`);
  const acknowledged = command;
  if (!acknowledged) throw new Error("Attachment send did not create a command");
  await act(async () =>
    view.registry.applyAck(acknowledged, {
      commandId: acknowledged.commandId,
      status: "accepted",
      revisionAtDecision: 2,
    }),
  );
  expect(view.chip(name)?.getAttribute("data-upload-status")).toBe("ready");
  expect(view.send().disabled).toBe(false);

  view.update(A);
  await frame();
  expect(view.chip(name)).toBeNull();
  expect(view.send().disabled).toBe(true);
  view.update(B);
  await frame();
  expect(view.chip(name)?.getAttribute("data-upload-status")).toBe("ready");
  view.onSend.mockResolvedValueOnce("sent");
  click(view.send());
  await flush();
  expect(view.onSend).toHaveBeenLastCalledWith(
    "",
    expect.objectContaining({
      attachments: [{ ref: `${B}/notes`, fileName: name, mime: "text/plain", bytes: 5 }],
    }),
  );
  expect(view.put).toHaveBeenCalledTimes(2);
});

it("ignores stale progress and failures after a connection replacement and permits cancelling the new transfer without reviving its chip", async () => {
  const view = mount([text("report.txt", "")]);
  await frame();
  click(view.tool("Write prompt"));
  const old = queueUpload(view.put);
  click(view.tool(append("report.txt")));
  const first = await old.waitForStart();
  expect(view.send().disabled).toBe(true);
  const next = queueUpload(view.put);
  view.replaceConnection();
  expect(first.options?.signal?.aborted).toBe(true);
  const replacement = await next.waitForStart();
  expect(replacement.params).toEqual(first.params);
  expect(replacement.options?.signal?.aborted).toBe(false);
  await act(async () => {
    replacement.options?.onProgress?.({ phase: "uploading", uploadedBytes: 0, totalBytes: 0 });
    first.options?.onProgress?.({ phase: "committing", uploadedBytes: 0, totalBytes: 0 });
  });
  await old.reject(new Error("connection closed"));
  const chip = required(view.container, attachmentRole("file"));
  expect(chip.getAttribute("data-upload-status")).toBe("uploading");
  expect(chip.querySelector('[role="status"]')?.textContent).toBe("0%");
  expect(view.send().disabled).toBe(true);
  view.remove(chip);
  expect(replacement.options?.signal?.aborted).toBe(true);
  await next.resolve("obsolete-ref");
  expect(view.chip("report.txt")).toBeNull();
  expect(view.send().disabled).toBe(false);
  view.onSend.mockResolvedValueOnce("sent");
  click(view.send());
  await flush();
  expect(view.onSend).toHaveBeenCalledExactlyOnceWith(
    "review this draft",
    expect.not.objectContaining({ attachments: expect.anything() }),
  );
});

it("drops an attachment only after the conversation is ready and cancels its scheduled retry when removed", async () => {
  const view = mount([], { initializing: true });
  const surface = required<HTMLElement>(view.container, tid("drop-surface"));
  const note = text("dropped.log");
  const blockedDrop = drag("drop", [note]);
  act(() => surface.dispatchEvent(blockedDrop));
  expect(blockedDrop.defaultPrevented).toBe(false);
  expect(view.chip(note.name)).toBeNull();
  expect(view.put).not.toHaveBeenCalled();
  view.update(A);
  await frame();
  const over = drag("dragover", [note]);
  act(() => surface.dispatchEvent(over));
  expect(over.defaultPrevented).toBe(true);
  expect(surface.dataset.active).toBe("true");
  act(() => surface.dispatchEvent(drag("dragleave", [note], surface.firstElementChild)));
  expect(surface.dataset.active).toBe("true");
  act(() => document.dispatchEvent(drag("dragleave", [note])));
  expect(surface.dataset.active).toBe("false");
  const first = queueUpload(view.put);
  const acceptedDrop = drag("drop", [note]);
  act(() => surface.dispatchEvent(acceptedDrop));
  expect(acceptedDrop.defaultPrevented).toBe(true);
  expect((await first.waitForStart()).params.fileName).toBe(note.name);
  await first.reject("connection closed");
  const chip = required(view.container, attachmentRole("file"));
  expect(chip.getAttribute("data-upload-status")).toBe("queued");
  view.remove(chip);
  await act(async () => vi.advanceTimersByTime(COMPOSER_ATTACHMENT_AUTO_RETRY_DELAY_MS));
  expect(view.put).toHaveBeenCalledTimes(1);
  expect(view.chip(note.name)).toBeNull();
  expect(view.send().disabled).toBe(true);
});

it("previews the clicked media file, preserves upload progress when opening and closing, and expires the completion indicator", async () => {
  const objectUrl = vi.fn((file: File) => `blob:${file.name}`);
  const revoke = vi.fn<(url: string) => void>();
  vi.stubGlobal(
    "URL",
    class extends URL {
      static createObjectURL = objectUrl;
      static revokeObjectURL = revoke;
    },
  );
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  const image = new File(["png"], "diagram.png", { type: "image/png" });
  const video = new File(["mp4"], "demo.mp4", { type: "video/mp4" });
  const view = mount([image, video]);
  await frame();
  const imageUpload = queueUpload(view.put);
  click(view.tool(append(image.name)));
  await imageUpload.waitForStart();
  await imageUpload.resolve("diagram-ref");
  const videoUpload = queueUpload(view.put);
  click(view.tool(append(video.name)));
  const call = await videoUpload.waitForStart();
  expect(call.params).toMatchObject({ mime: "video/mp4", dataBase64: "bXA0" });
  await act(async () =>
    call.options?.onProgress?.({ phase: "uploading", uploadedBytes: 2, totalBytes: 3 }),
  );
  const videoChip = required<HTMLElement>(view.container, attachmentRole("video"));
  expect(videoChip.querySelector('[role="status"]')?.textContent).toBe("66%");
  click(videoChip);
  const dialog = required<HTMLElement>(document.body, '[role="dialog"]');
  expect(required(dialog, "video").getAttribute("src")).toBe("blob:demo.mp4");
  act(() =>
    dialog.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true })),
  );
  expect(required(dialog, 'img[alt="diagram.png"]').getAttribute("src")).toBe("blob:diagram.png");
  click(required(dialog, "button[aria-label]"));
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(videoChip.querySelector('[role="status"]')?.textContent).toBe("66%");
  await videoUpload.resolve("video-ref");
  expect(videoChip.querySelector('[role="status"]')?.textContent).toBe("100%");
  await completion();
  expect(videoChip.getAttribute("data-upload-status")).toBe("ready");
  expect(videoChip.querySelector('[role="status"]')).toBeNull();
  view.remove(videoChip);
  expect(revoke).toHaveBeenCalledExactlyOnceWith("blob:demo.mp4");
  expect(view.container.querySelector(attachmentRole("image"))).not.toBeNull();
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});

it("pastes multiline text as one sendable attachment and preserves the line count and source label", async () => {
  const view = mount([]);
  await frame();
  const upload = queueUpload(view.put);
  const firstLine = "x".repeat(16 * 1024);
  const clipboardText = `${firstLine}\nlast line`;
  const paste = new Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(paste, "clipboardData", {
    value: {
      files: [],
      types: ["text/plain"],
      getData: (mime: string) => (mime === "text/plain" ? clipboardText : ""),
    },
  });
  act(() => view.editor().dispatchEvent(paste));
  const { params } = await upload.waitForStart();
  expect(paste.defaultPrevented).toBe(true);
  expect(atob(params.dataBase64)).toBe(clipboardText);
  expect(view.editor().textContent).toBe("");
  const chip = required(view.container, attachmentRole("file"));
  expect(chip.textContent).not.toContain(params.fileName);
  expect(chip.textContent).toContain("2");
  await upload.resolve("paste-ref");
  view.onSend.mockResolvedValueOnce("sent");
  click(view.send());
  await flush();
  expect(view.onSend).toHaveBeenCalledExactlyOnceWith(
    "",
    expect.objectContaining({
      attachments: [
        {
          ref: "paste-ref",
          fileName: params.fileName,
          mime: "text/plain",
          bytes: clipboardText.length,
          sourceKind: "clipboard-text",
          messageCount: undefined,
        },
      ],
    }),
  );
  expect(view.container.querySelector(attachmentRole("file"))).toBeNull();
});

it("rejects over-limit PDFs without reading or uploading them and allows the prompt after removal", async () => {
  const pdf = new File(["%PDF-1.7"], "oversize.pdf", { type: "application/pdf" });
  // Exercise the browser file size boundary without allocating a protocol-limit-sized payload.
  Object.defineProperty(pdf, "size", { value: PROTOCOL_V4_LIMITS.attachmentMaxBytes + 1 });
  const read = vi.spyOn(FileReader.prototype, "readAsDataURL");
  const view = mount([pdf]);
  await frame();
  click(view.tool("Write prompt"));
  click(view.tool(append(pdf.name)));
  await flush();
  const chip = required(view.container, attachmentRole("pdf"));
  expect(chip.getAttribute("data-upload-status")).toBe("failed");
  expect(required(chip, '[role="alert"]').textContent).toContain(pdf.name);
  expect(chip.getAttribute("role")).toBeNull();
  expect(view.send().disabled).toBe(true);
  await act(async () => vi.advanceTimersByTime(COMPOSER_ATTACHMENT_AUTO_RETRY_DELAY_MS));
  expect(read).not.toHaveBeenCalled();
  expect(view.put).not.toHaveBeenCalled();
  view.remove(chip);
  expect(view.editor().textContent).toBe("review this draft");
  expect(view.send().disabled).toBe(false);
});
