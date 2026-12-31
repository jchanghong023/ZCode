// @vitest-environment jsdom
import { act, type ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "bun:test";
import type {
  AttachmentRef,
  V4AttachmentPutParams,
} from "../../../packages/shared/src/zcode-protocol-v4/index.js";
import type { ZCodePromptAttachment } from "../../../packages/shared/src/index.js";
import {
  buildScopeKey,
  isTransientAttachmentUploadError,
  useComposerAttachments,
  type ComposerAttachmentsApi,
  type UseComposerAttachmentsOptions,
} from "../../../packages/ui/src/v4/composer/useComposerAttachments.js";
import { uploadComposerAttachment } from "../../../packages/ui/src/v4/composer/attachmentUpload.js";
import type { AttachmentPutFn } from "../../../packages/ui/src/v4/composer/attachmentUpload.js";
import { OversizedInlineVideoAttachmentError } from "../../../packages/ui/src/lib/chatAttachments.js";
import { ZCodeIntlProvider } from "../../../packages/ui/src/i18n/IntlProvider.js";
import { captureImageComposerTarget } from "../../../packages/ui/src/image-preview-editor/index.js";
import {
  updateComposerAttachmentScope,
  type ComposerAttachmentUploadItem,
} from "../../../packages/ui/src/store/composerAttachmentUploadStore.js";
import type { ChatComposerPasteEvent } from "../../../packages/ui/src/LexicalChatInput.js";
import { flush, renderHook } from "./harness.js";

const hoisted = vi.hoisted(() => ({ toast: vi.fn() }));

vi.mock("@/components/ui/toast.js", () => ({ toast: hoisted.toast }));

type PutImpl =
  NonNullable<Parameters<AttachmentPutFn>[1]> extends infer _O
    ? (
        params: V4AttachmentPutParams,
        options?: Parameters<AttachmentPutFn>[1],
      ) => Promise<{ ref: string }>
    : never;

let counter = 0;

async function settle(rounds = 4): Promise<void> {
  for (let index = 0; index < rounds; index += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await flush(3);
  }
}

function textFile(name: string, content = "hello"): File {
  return new File([content], name, { type: "text/plain" });
}

function setup(overrides: Partial<UseComposerAttachmentsOptions> = {}, putImpl?: PutImpl) {
  counter += 1;
  const putCalls: V4AttachmentPutParams[] = [];
  const put: AttachmentPutFn = async (params, options) => {
    putCalls.push(params);
    if (putImpl) return putImpl(params, options);
    return { ref: `ref-${putCalls.length}` };
  };
  const connection = { listener: null as (() => void) | null };
  const subscribe = (listener: () => void) => {
    connection.listener = listener;
    return () => {
      connection.listener = null;
    };
  };
  const props: UseComposerAttachmentsOptions = {
    workspacePath: `/ws-att-${counter}`,
    scopeId: `scope-${counter}`,
    attachmentSessionId: "sess-att",
    attachmentPut: put,
    onConnectionReplaced: subscribe,
    ...overrides,
  };
  const hooked = renderHook(
    (p: UseComposerAttachmentsOptions) => useComposerAttachments(p),
    props,
    (node: ReactElement) => <ZCodeIntlProvider>{node}</ZCodeIntlProvider>,
  );
  return {
    ...hooked,
    props,
    putCalls,
    connection,
    fireConnectionReplaced: () => {
      if (!connection.listener) throw new Error("attachments did not subscribe");
      act(() => connection.listener?.());
    },
    currentApi(): ComposerAttachmentsApi {
      return hooked.current();
    },
  };
}

beforeEach(() => {
  hoisted.toast.mockClear();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("uploadComposerAttachment (pure dispatch)", () => {
  it("returns a zero-copy ref for localPath without calling put", async () => {
    const put = vi.fn<AttachmentPutFn>(async () => ({ ref: "unused" }));
    const attachment = {
      kind: "file",
      filename: "big.bin",
      mimeType: "application/octet-stream",
      localPath: "/tmp/big.bin",
      sizeBytes: 123,
    } as unknown as ZCodePromptAttachment;
    await expect(uploadComposerAttachment(put, "sess-1", attachment)).resolves.toEqual({
      ref: "/tmp/big.bin",
      fileName: "big.bin",
      mime: "application/octet-stream",
      bytes: 123,
    });
    expect(put).not.toHaveBeenCalled();
  });

  it("uploads dataBase64 through put and computes bytes from the base64 length incl. padding", async () => {
    const put = vi.fn<AttachmentPutFn>(async () => ({ ref: "artifact-1" }));
    const attachment = {
      kind: "file",
      filename: "a.txt",
      mimeType: "text/plain",
      dataBase64: "aGVsbG8=", // "hello", one padding char
    } as unknown as ZCodePromptAttachment;
    await expect(uploadComposerAttachment(put, "sess-1", attachment)).resolves.toEqual({
      ref: "artifact-1",
      fileName: "a.txt",
      mime: "text/plain",
      bytes: 5,
    });
    expect(put).toHaveBeenCalledWith(
      { sessionId: "sess-1", fileName: "a.txt", mime: "text/plain", dataBase64: "aGVsbG8=" },
      undefined,
    );

    const padded = {
      kind: "file",
      filename: "b.txt",
      mimeType: "text/plain",
      dataBase64: "aGk=", // "hi"
    } as unknown as ZCodePromptAttachment;
    await uploadComposerAttachment(put, "sess-1", padded);
    await uploadComposerAttachment(put, "sess-1", {
      ...(padded as object),
      filename: "c.txt",
      dataBase64: "aGk",
    } as unknown as ZCodePromptAttachment);
  });

  it("encodes textContent for the web fallback path", async () => {
    const put = vi.fn<AttachmentPutFn>(async () => ({ ref: "artifact-text" }));
    const attachment = {
      kind: "file",
      filename: "note.txt",
      mimeType: "text/plain",
      textContent: "hello",
    } as unknown as ZCodePromptAttachment;
    const ref = await uploadComposerAttachment(put, "sess-1", attachment);
    expect(put).toHaveBeenCalledWith(
      expect.objectContaining({ dataBase64: "aGVsbG8=" }),
      undefined,
    );
    expect(ref?.bytes).toBe(5);
  });

  it("passes sourceKind/messageCount only for file-kind attachments with a source", async () => {
    const put = vi.fn<AttachmentPutFn>(async () => ({ ref: "artifact-src" }));
    const attachment = {
      kind: "file",
      filename: "clip.txt",
      mimeType: "text/plain",
      textContent: "x",
      sourceKind: "clipboard-text",
      messageCount: 3,
    } as unknown as ZCodePromptAttachment;
    await expect(uploadComposerAttachment(put, "sess-1", attachment)).resolves.toMatchObject({
      sourceKind: "clipboard-text",
      messageCount: 3,
    });

    const image = {
      kind: "image",
      filename: "p.png",
      mimeType: "image/png",
      localPath: "/tmp/p.png",
      sizeBytes: 9,
      sourceKind: "clipboard-text",
    } as unknown as ZCodePromptAttachment;
    const imageRef = await uploadComposerAttachment(put, "sess-1", image);
    expect(imageRef && "sourceKind" in imageRef).toBe(false);
  });

  it("discards content-less attachments (null) without calling put", async () => {
    const put = vi.fn<AttachmentPutFn>(async () => ({ ref: "unused" }));
    const attachment = {
      kind: "file",
      filename: "meta-only.bin",
      mimeType: "application/octet-stream",
      sizeBytes: 10,
    } as unknown as ZCodePromptAttachment;
    await expect(uploadComposerAttachment(put, "sess-1", attachment)).resolves.toBeNull();
    expect(put).not.toHaveBeenCalled();
  });

  it("propagates put failures to the caller", async () => {
    const put = vi.fn<AttachmentPutFn>(async () => {
      throw new Error("put exploded");
    });
    const attachment = {
      kind: "file",
      filename: "a.txt",
      mimeType: "text/plain",
      dataBase64: "aGk=",
    } as unknown as ZCodePromptAttachment;
    await expect(uploadComposerAttachment(put, "sess-1", attachment)).rejects.toThrow(
      "put exploded",
    );
  });

  it("forwards upload options (signal/progress) to put", async () => {
    const put = vi.fn<AttachmentPutFn>(async () => ({ ref: "artifact-opt" }));
    const controller = new AbortController();
    const onProgress = vi.fn();
    const attachment = {
      kind: "file",
      filename: "a.txt",
      mimeType: "text/plain",
      dataBase64: "aGk=",
    } as unknown as ZCodePromptAttachment;
    await uploadComposerAttachment(put, "sess-1", attachment, {
      signal: controller.signal,
      onProgress,
    });
    expect(put).toHaveBeenCalledWith(expect.anything(), {
      signal: controller.signal,
      onProgress,
    });
  });
});

describe("isTransientAttachmentUploadError", () => {
  it("classifies abort, oversized and protocol errors as non-transient", () => {
    const abort = new Error("aborted");
    abort.name = "AbortError";
    expect(isTransientAttachmentUploadError(abort)).toBe(false);
    expect(
      isTransientAttachmentUploadError(
        new OversizedInlineVideoAttachmentError({
          filename: "v.mp4",
          sizeBytes: 10,
          maxSizeBytes: 5,
        }),
      ),
    ).toBe(false);
    expect(isTransientAttachmentUploadError(new Error("payloadTooLarge"))).toBe(false);
    expect(isTransientAttachmentUploadError(new Error("ENOENT: no such file"))).toBe(false);
    expect(isTransientAttachmentUploadError(new Error("附件缺少可读取内容"))).toBe(false);
    const notStaged = new Error("remote not staged");
    Object.assign(notStaged, { code: "remoteAttachmentNotStaged" });
    expect(isTransientAttachmentUploadError(notStaged)).toBe(false);
  });

  it("treats ordinary network failures as transient", () => {
    expect(isTransientAttachmentUploadError(new Error("network reset"))).toBe(true);
    expect(isTransientAttachmentUploadError("string failure")).toBe(true);
  });
});

describe("useComposerAttachments — intake and upload lifecycle", () => {
  it("releases discarded uploads after settlement without releasing returned refs twice", async () => {
    const released: string[] = [];
    const hooked = setup({}, async ({ fileName }, options) => {
      options?.onCommitted?.(async () => {
        released.push(fileName);
      });
      return { ref: fileName };
    });
    const api = hooked.currentApi;
    for (const outcome of ["discard", "accepted", "declined"] as const) {
      const file = textFile(`${outcome}.txt`, "\uFEFF" + "a".repeat(100 * 1024));
      act(() => {
        api().addAttachmentFiles([file]);
      });
      await settle();
      const item = api().attachments[0]!;
      expect(item.attachmentRef?.bytes).toBe(file.size);
      expect(hooked.putCalls.at(-1)?.dataBase64).toBe(
        Buffer.from(await file.arrayBuffer()).toString("base64"),
      );
      const settleSend = outcome === "discard" ? undefined : api().reserveAttachments();
      act(() => api().removeAttachment(item.id));
      if (settleSend) {
        expect(released).not.toContain(file.name);
        settleSend(outcome === "accepted");
      }
      if (outcome === "accepted") {
        act(() => {
          api().restoreSessionOwnedAttachments([item.attachmentRef!]);
        });
        act(() => api().removeAttachment(api().attachments[0]!.id));
      }
    }
    expect(released).toEqual(["discard.txt", "accepted.txt", "declined.txt"]);
  });

  it("keeps a declined draft ready to resend and releases its handle once on acceptance", async () => {
    const release = vi.fn(async () => {});
    const hooked = setup({}, async (_, options) => {
      options?.onCommitted?.(release);
      return { ref: "original" };
    });
    const api = hooked.currentApi;
    act(() => {
      api().addAttachmentFiles([textFile("retry.txt")]);
    });
    await settle();
    const declined = api().reserveAttachments();
    declined(false);
    expect(release).not.toHaveBeenCalled();
    await expect(api().prepareForSend()).resolves.toEqual([
      expect.objectContaining({ ref: "original" }),
    ]);
    const accepted = api().reserveAttachments();
    expect(release).not.toHaveBeenCalled();
    accepted(true);
    expect(release).toHaveBeenCalledOnce();
    act(() => api().clearAttachments());
    expect(release).toHaveBeenCalledOnce();
    expect(hooked.putCalls).toHaveLength(1);
  });

  it("releases a late commit after removal without restoring the chip", async () => {
    const commit = Promise.withResolvers<void>();
    const release = vi.fn(async () => {});
    const hooked = setup({}, async (_, options) => {
      await commit.promise;
      options?.onCommitted?.(release);
      return { ref: "late" };
    });
    act(() => {
      hooked.currentApi().addAttachmentFiles([textFile("late.txt")]);
    });
    await settle();
    expect(hooked.putCalls).toHaveLength(1);
    act(() => hooked.currentApi().removeAttachment(hooked.currentApi().attachments[0]!.id));
    commit.resolve();
    await settle();
    expect(release).toHaveBeenCalledOnce();
    expect(hooked.currentApi().attachments).toHaveLength(0);
  });

  it("waits for a session, then uploads automatically when the session arrives", async () => {
    const hooked = setup({ attachmentSessionId: null });
    let ids: string[] = [];
    act(() => {
      ids = hooked.currentApi().addAttachmentFiles([textFile("note.txt", "hello")]);
    });
    expect(ids).toHaveLength(1);
    expect(hooked.currentApi().attachments[0]).toMatchObject({
      filename: "note.txt",
      uploadStatus: "waitingSession",
    });
    expect(hooked.currentApi().hasUnreadyAttachments).toBe(true);
    expect(hooked.putCalls).toHaveLength(0);
    await expect(hooked.currentApi().prepareForSend()).resolves.toBeNull();

    hooked.rerenderProps({ ...hooked.props, attachmentSessionId: "sess-late" });
    await settle();
    expect(hooked.putCalls).toEqual([
      expect.objectContaining({ sessionId: "sess-late", fileName: "note.txt" }),
    ]);
    const item = hooked.currentApi().attachments[0];
    expect(item).toMatchObject({ uploadStatus: "ready", uploadProgress: 100 });
    expect(item?.attachmentRef?.ref).toBe("ref-1");
    await expect(hooked.currentApi().prepareForSend()).resolves.toEqual([
      expect.objectContaining({ ref: "ref-1", fileName: "note.txt", bytes: 5 }),
    ]);
  });

  it("uploads at most two attachments concurrently and starts the third after one finishes", async () => {
    const pending: Array<PromiseWithResolvers<{ ref: string }>> = [];
    const hooked = setup({ attachmentSessionId: "sess-conc" }, () => {
      const next = Promise.withResolvers<{ ref: string }>();
      pending.push(next);
      return next.promise;
    });
    act(() => {
      hooked
        .currentApi()
        .addAttachmentFiles([
          textFile("1.txt", "a"),
          textFile("2.txt", "b"),
          textFile("3.txt", "c"),
        ]);
    });
    await settle();
    expect(hooked.putCalls).toHaveLength(2);
    expect(hooked.currentApi().attachments.map((item) => item.uploadStatus)).toContain("uploading");

    await act(async () => {
      pending[0]?.resolve({ ref: "ref-first" });
    });
    await settle();
    expect(hooked.putCalls).toHaveLength(3);

    await act(async () => {
      pending[1]?.resolve({ ref: "ref-second" });
      pending[2]?.resolve({ ref: "ref-third" });
    });
    await settle();
    expect(hooked.currentApi().attachments.every((item) => item.uploadStatus === "ready")).toBe(
      true,
    );
  });

  it("reports upload progress capped below 100 until ready, and committing phase", async () => {
    const gate = Promise.withResolvers<{ ref: string }>();
    let progressFn:
      | ((p: {
          phase: "uploading" | "committing";
          uploadedBytes: number;
          totalBytes: number;
        }) => void)
      | undefined;
    const hooked = setup({ attachmentSessionId: "sess-prog" }, (_params, options) => {
      progressFn = options?.onProgress;
      return gate.promise;
    });
    act(() => {
      hooked.currentApi().addAttachmentFiles([textFile("big.txt", "x".repeat(100))]);
    });
    await settle();
    expect(hooked.currentApi().attachments[0]?.uploadStatus).toBe("uploading");

    act(() => progressFn?.({ phase: "uploading", uploadedBytes: 50, totalBytes: 100 }));
    expect(hooked.currentApi().attachments[0]).toMatchObject({
      uploadStatus: "uploading",
      uploadProgress: 49,
    });

    act(() => progressFn?.({ phase: "committing", uploadedBytes: 100, totalBytes: 100 }));
    expect(hooked.currentApi().attachments[0]).toMatchObject({
      uploadStatus: "committing",
      uploadProgress: 99,
    });

    await act(async () => {
      gate.resolve({ ref: "ref-progress" });
    });
    await settle();
    expect(hooked.currentApi().attachments[0]).toMatchObject({
      uploadStatus: "ready",
      uploadProgress: 100,
      showComplete: true,
    });
  });

  it("auto-retries a transient failure once after the delay, then succeeds", async () => {
    vi.useFakeTimers();
    let calls = 0;
    const hooked = setup({ attachmentSessionId: "sess-retry" }, async () => {
      calls += 1;
      if (calls === 1) throw new Error("network reset");
      return { ref: "ref-after-retry" };
    });
    act(() => {
      hooked.currentApi().addAttachmentFiles([textFile("note.txt")]);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    await flush(8);
    const failed = hooked.currentApi().attachments[0];
    expect(failed).toMatchObject({
      uploadStatus: "queued",
      uploadErrorKind: "transient",
      autoRetryCount: 1,
    });
    expect(calls).toBe(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    await flush(8);
    expect(calls).toBe(2);
    expect(hooked.currentApi().attachments[0]?.uploadStatus).toBe("ready");
  });

  it("marks permanent failures failed without auto-retry; manual retry re-uploads", async () => {
    vi.useFakeTimers();
    let calls = 0;
    let shouldFail = true;
    const hooked = setup({ attachmentSessionId: "sess-perm" }, async () => {
      calls += 1;
      if (shouldFail) throw new Error("payloadTooLarge");
      return { ref: "ref-manual-retry" };
    });
    let ids: string[] = [];
    act(() => {
      ids = hooked.currentApi().addAttachmentFiles([textFile("note.txt")]);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    await flush(8);
    expect(hooked.currentApi().attachments[0]).toMatchObject({
      uploadStatus: "failed",
      uploadErrorKind: "permanent",
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect(calls).toBe(1);
    await expect(hooked.currentApi().prepareForSend()).resolves.toBeNull();

    shouldFail = false;
    act(() => hooked.currentApi().retryAttachment(ids[0] as string));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    await flush(8);
    expect(hooked.currentApi().attachments[0]).toMatchObject({
      uploadStatus: "ready",
      autoRetryCount: 0,
    });

    // Retrying a ready (or unknown) attachment is a no-op.
    const before = calls;
    act(() => hooked.currentApi().retryAttachment(ids[0] as string));
    act(() => hooked.currentApi().retryAttachment("missing-id"));
    expect(calls).toBe(before);
  });

  it("removing an attachment aborts its in-flight upload", async () => {
    const gate = Promise.withResolvers<{ ref: string }>();
    let seenSignal: AbortSignal | undefined;
    const hooked = setup({ attachmentSessionId: "sess-abort" }, (_params, options) => {
      seenSignal = options?.signal;
      return gate.promise;
    });
    let ids: string[] = [];
    act(() => {
      ids = hooked.currentApi().addAttachmentFiles([textFile("note.txt")]);
    });
    await settle();
    expect(hooked.currentApi().attachments[0]?.uploadStatus).toBe("uploading");
    act(() => hooked.currentApi().removeAttachment(ids[0] as string));
    expect(seenSignal?.aborted).toBe(true);
    expect(hooked.currentApi().hasAttachments).toBe(false);
    await act(async () => {
      gate.resolve({ ref: "ref-late" });
    });
    await settle();
    expect(hooked.currentApi().hasAttachments).toBe(false);
  });

  it("fails content-less binary files permanently instead of sending a fake ref", async () => {
    const hooked = setup({ attachmentSessionId: "sess-bin" });
    act(() => {
      hooked
        .currentApi()
        .addAttachmentFiles([new File(["raw"], "data.bin", { type: "application/octet-stream" })]);
    });
    await settle();
    expect(hooked.putCalls).toHaveLength(0);
    expect(hooked.currentApi().attachments[0]).toMatchObject({
      uploadStatus: "failed",
      uploadErrorKind: "permanent",
    });
  });

  it("enforces the 8-attachment limit with a warning toast and revokes the overflow", async () => {
    const hooked = setup({ attachmentSessionId: null });
    let ids: string[] = [];
    act(() => {
      ids = hooked
        .currentApi()
        .addAttachmentFiles(Array.from({ length: 10 }, (_, index) => textFile(`f${index}.txt`)));
    });
    expect(ids).toHaveLength(8);
    expect(hooked.currentApi().attachments).toHaveLength(8);
    expect(hoisted.toast).toHaveBeenCalledWith(
      expect.stringContaining("8"),
      expect.objectContaining({ variant: "warning" }),
    );

    act(() => {
      hooked.currentApi().addAttachmentFiles([textFile("overflow.txt")]);
    });
    expect(hooked.currentApi().attachments).toHaveLength(8);
  });

  it("ignores intake while disabled", async () => {
    const hooked = setup({ disabled: true });
    let ids: string[] = ["sentinel"];
    act(() => {
      ids = hooked.currentApi().addAttachmentFiles([textFile("note.txt")]);
    });
    expect(ids).toEqual([]);
    expect(hooked.currentApi().hasAttachments).toBe(false);
  });

  it("keeps attachment scopes separate across scope switches and restores them on return", async () => {
    const hooked = setup({ attachmentSessionId: null });
    act(() => {
      hooked.currentApi().addAttachmentFiles([textFile("a.txt")]);
    });
    const scopeKeyA = hooked.currentApi().scopeKey;
    hooked.rerenderProps({ ...hooked.props, scopeId: "other-scope" });
    expect(hooked.currentApi().attachments).toHaveLength(0);
    act(() => {
      hooked.currentApi().addAttachmentFiles([textFile("b.txt")]);
    });
    expect(hooked.currentApi().attachments[0]?.filename).toBe("b.txt");
    hooked.rerenderProps({ ...hooked.props, scopeId: hooked.props.scopeId });
    expect(hooked.currentApi().attachments[0]?.filename).toBe("a.txt");
    expect(hooked.currentApi().scopeKey).toBe(scopeKeyA);
  });

  it("clearAttachments with ids only removes the frozen selection, even after a scope switch", async () => {
    const hooked = setup({ attachmentSessionId: null });
    let frozenIds: string[] = [];
    act(() => {
      frozenIds = hooked
        .currentApi()
        .addAttachmentFiles([textFile("keep-later.txt"), textFile("send.txt")]);
    });
    const frozenScope = hooked.currentApi().scopeKey;
    hooked.rerenderProps({ ...hooked.props, scopeId: "post-send-scope" });
    act(() => {
      hooked.currentApi().addAttachmentFiles([textFile("new.txt")]);
    });
    act(() => hooked.currentApi().clearAttachments([frozenIds[1] as string], frozenScope));
    expect(hooked.currentApi().attachments[0]?.filename).toBe("new.txt");

    hooked.rerenderProps(hooked.props);
    expect(hooked.currentApi().attachments.map((item) => item.filename)).toEqual([
      "keep-later.txt",
    ]);

    act(() => hooked.currentApi().clearAttachments());
    expect(hooked.currentApi().hasAttachments).toBe(false);
  });

  it("setAttachmentError surfaces and clears the input-area error line", async () => {
    const hooked = setup();
    act(() => hooked.currentApi().setAttachmentError("读取失败"));
    expect(hooked.currentApi().attachmentError).toBe("读取失败");
    act(() => hooked.currentApi().setAttachmentError(null));
    expect(hooked.currentApi().attachmentError).toBeNull();
  });
});

describe("useComposerAttachments — host-path attachments", () => {
  function seedPathItem(
    item: Partial<ComposerAttachmentUploadItem> & { id: string },
    workspaceIdentity?: string,
  ) {
    counter += 1;
    const workspacePath = `/ws-att-path-${counter}`;
    const scopeId = `scope-path-${counter}`;
    const seeded: ComposerAttachmentUploadItem = {
      filename: "notes.txt",
      mimeType: "text/plain",
      sizeBytes: 5,
      localPath: "/host/notes.txt",
      referenceOwnership: "composer",
      uploadStatus: "waitingSession",
      uploadProgress: 0,
      autoRetryCount: 0,
      connectionReplacementRetryCount: 0,
      showComplete: false,
      localZeroCopy: false,
      ...item,
    };
    updateComposerAttachmentScope(buildScopeKey(workspacePath, workspaceIdentity, scopeId), () => [
      seeded,
    ]);
    return { workspacePath, scopeId };
  }

  it("sends a local host path zero-copy on a local target without calling put", async () => {
    const { workspacePath, scopeId } = seedPathItem({ id: "path-local", localZeroCopy: true });
    const hooked = setup({ workspacePath, scopeId, attachmentSessionId: "sess-local" });
    await settle();
    expect(hooked.putCalls).toHaveLength(0);
    expect(hooked.currentApi().attachments[0]).toMatchObject({
      uploadStatus: "ready",
      showComplete: false,
    });
    expect(hooked.currentApi().attachments[0]?.attachmentRef?.ref).toBe("/host/notes.txt");
    await expect(hooked.currentApi().prepareForSend()).resolves.toEqual([
      expect.objectContaining({ ref: "/host/notes.txt" }),
    ]);
  });

  it("refuses a host path for a remote target (fail closed, permanent, no put)", async () => {
    const { workspacePath, scopeId } = seedPathItem({ id: "path-remote" }, "remote-ws-1");
    const hooked = setup({
      workspacePath,
      scopeId,
      attachmentSessionId: "sess-remote",
      workspaceIdentity: "remote-ws-1",
      remoteSessionId: "remote-1",
    });
    await settle();
    expect(hooked.putCalls).toHaveLength(0);
    expect(hooked.currentApi().attachments[0]).toMatchObject({
      uploadStatus: "failed",
      uploadErrorKind: "permanent",
    });
    await expect(hooked.currentApi().prepareForSend()).resolves.toBeNull();
  });

  it("an oversized inline video fails permanently with the formatted size guidance", async () => {
    if (typeof URL.createObjectURL !== "function") {
      URL.createObjectURL = () => "blob:stub";
      URL.revokeObjectURL = () => undefined;
    }
    const hooked = setup({ attachmentSessionId: "sess-video" });
    const bigVideo = new File([new Uint8Array(21 * 1024 * 1024)], "big.mp4", {
      type: "video/mp4",
    });
    act(() => {
      hooked.currentApi().addAttachmentFiles([bigVideo]);
    });
    await settle();
    expect(hooked.putCalls).toHaveLength(0);
    const item = hooked.currentApi().attachments[0];
    expect(item).toMatchObject({ uploadStatus: "failed", uploadErrorKind: "permanent" });
    expect(item?.uploadError).toContain("big.mp4");
  });
});

describe("useComposerAttachments — paste, drag, input and image target", () => {
  function pasteEvent(partial: {
    files?: File[];
    text?: string;
    html?: string;
  }): ChatComposerPasteEvent & { preventDefault: ReturnType<typeof vi.fn> } {
    const preventDefault = vi.fn();
    const event = {
      clipboardData: {
        files: partial.files ?? [],
        types: partial.files?.length ? ["Files"] : ["text/plain"],
        getData: (kind: string) =>
          kind === "text/html" ? (partial.html ?? "") : (partial.text ?? ""),
      },
      preventDefault,
      stopPropagation: vi.fn(),
    };
    return event as unknown as ChatComposerPasteEvent & { preventDefault: typeof preventDefault };
  }

  it("paste of files prevents the default editor insertion and adds attachments", async () => {
    const hooked = setup({ attachmentSessionId: null });
    const event = pasteEvent({ files: [textFile("pasted.txt")] });
    act(() => hooked.currentApi().handlePaste(event));
    expect(event.preventDefault).toHaveBeenCalled();
    expect(hooked.currentApi().attachments[0]?.filename).toBe("pasted.txt");
  });

  it("long text paste becomes a clipboard-text attachment; short text is left to the editor", async () => {
    const hooked = setup({ attachmentSessionId: null });
    const short = pasteEvent({ text: "short" });
    act(() => hooked.currentApi().handlePaste(short));
    expect(short.preventDefault).not.toHaveBeenCalled();
    expect(hooked.currentApi().hasAttachments).toBe(false);

    const long = pasteEvent({ text: "x".repeat(16 * 1024) });
    act(() => hooked.currentApi().handlePaste(long));
    expect(long.preventDefault).toHaveBeenCalled();
    const item = hooked.currentApi().attachments[0];
    expect(item?.sourceKind).toBe("clipboard-text");
    expect(item?.charCount).toBe(16 * 1024);
  });

  it("spreadsheet paste (tabular text + synthetic image) prefers the long text over the image file", async () => {
    const hooked = setup({ attachmentSessionId: null });
    const spreadsheetText = `${"cell\tvalue\n".repeat(2000)}`;
    const event = pasteEvent({
      files: [textFile("excel-screenshot.png")],
      text: spreadsheetText,
      html: "<table><tr><td>x</td></tr></table>",
    });
    act(() => hooked.currentApi().handlePaste(event));
    expect(event.preventDefault).toHaveBeenCalled();
    expect(hooked.currentApi().attachments).toHaveLength(1);
    expect(hooked.currentApi().attachments[0]?.sourceKind).toBe("clipboard-text");
    expect(hooked.currentApi().attachments[0]?.filename).not.toBe("excel-screenshot.png");
  });

  it("openAttachmentPicker configures and clicks the hidden input, but not at the limit", async () => {
    const hooked = setup({ attachmentSessionId: null });
    const input = document.createElement("input");
    input.type = "file";
    const click = vi.fn();
    input.click = click;
    hooked.currentApi().attachmentInputRef.current = input;

    act(() => hooked.currentApi().openAttachmentPicker("photo"));
    expect(input.accept).toBe("image/*");
    expect(input.multiple).toBe(true);
    expect(click).toHaveBeenCalledTimes(1);

    act(() => {
      hooked
        .currentApi()
        .addAttachmentFiles(Array.from({ length: 8 }, (_, index) => textFile(`f${index}.txt`)));
    });
    act(() => hooked.currentApi().openAttachmentPicker("file"));
    expect(click).toHaveBeenCalledTimes(1);
    expect(hoisted.toast).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ variant: "warning" }),
    );
  });

  it("drag-over shows feedback only for file payloads; drop adds files and clears feedback", async () => {
    const hooked = setup({ attachmentSessionId: null });
    const over = {
      dataTransfer: { types: ["Files"], items: [{ kind: "file" }], dropEffect: "" },
      preventDefault: vi.fn(),
    };
    act(() => hooked.currentApi().handleDragOverComposer(over as never));
    expect(hooked.currentApi().isDraggingOverComposer).toBe(true);
    expect(over.dataTransfer.dropEffect).toBe("copy");

    const textOnly = {
      dataTransfer: { types: ["text/plain"], items: [{ kind: "string" }], dropEffect: "" },
      preventDefault: vi.fn(),
    };
    act(() => hooked.currentApi().handleDragOverComposer(textOnly as never));
    expect(textOnly.preventDefault).not.toHaveBeenCalled();

    const drop = {
      dataTransfer: { files: [textFile("dropped.txt")] },
      preventDefault: vi.fn(),
    };
    act(() => hooked.currentApi().handleDropComposer(drop as never));
    expect(hooked.currentApi().isDraggingOverComposer).toBe(false);
    expect(hooked.currentApi().attachments[0]?.filename).toBe("dropped.txt");

    act(() => hooked.currentApi().handleDragOverComposer(over as never));
    expect(hooked.currentApi().isDraggingOverComposer).toBe(true);
    const inside = document.createElement("div");
    const child = document.createElement("span");
    inside.appendChild(child);
    const leaveInside = {
      relatedTarget: child,
      currentTarget: inside,
    };
    act(() => hooked.currentApi().handleDragLeaveComposer(leaveInside as never));
    expect(hooked.currentApi().isDraggingOverComposer).toBe(true);
    const leaveOutside = { relatedTarget: document.body, currentTarget: inside };
    act(() => hooked.currentApi().handleDragLeaveComposer(leaveOutside as never));
    expect(hooked.currentApi().isDraggingOverComposer).toBe(false);
  });

  it("file input change adds the picked files and resets the input value", async () => {
    const hooked = setup({ attachmentSessionId: null });
    const input = document.createElement("input");
    input.type = "file";
    Object.defineProperty(input, "files", {
      value: [textFile("picked.txt")],
      configurable: true,
    });
    // (jsdom file inputs only accept the empty string programmatically.)
    act(() =>
      hooked.currentApi().handleAttachmentInputChange({
        currentTarget: input,
      } as never),
    );
    expect(input.value).toBe("");
    expect(hooked.currentApi().attachments[0]?.filename).toBe("picked.txt");
  });

  it("registers as the image composer target only while listening is enabled", async () => {
    const hooked = setup({ attachmentSessionId: null, listenAddToChatEvents: true });
    await settle();
    const target = captureImageComposerTarget();
    expect(target).not.toBeNull();
    let appended = false;
    act(() => {
      appended = target?.append(textFile("from-preview.txt")) ?? false;
    });
    expect(appended).toBe(true);
    expect(hooked.currentApi().attachments[0]?.filename).toBe("from-preview.txt");

    hooked.unmount();
    expect(captureImageComposerTarget()).toBeNull();

    const gated = setup({ attachmentSessionId: null, listenAddToChatEvents: false });
    await settle();
    expect(captureImageComposerTarget()).toBeNull();
    gated.unmount();
  });
});

describe("useComposerAttachments — connection replacement and session-owned restore", () => {
  it("connection replacement parks ready attachments back to waitingSession and re-uploads on wake", async () => {
    const hooked = setup({ attachmentSessionId: "sess-conn" });
    act(() => {
      hooked.currentApi().addAttachmentFiles([textFile("note.txt")]);
    });
    await settle();
    expect(hooked.currentApi().attachments[0]?.uploadStatus).toBe("ready");
    expect(hooked.putCalls).toHaveLength(1);

    hooked.fireConnectionReplaced();
    // With a live session the epoch wake re-queues it immediately in the same flush.
    expect(hooked.currentApi().attachments[0]).toMatchObject({
      uploadStatus: "queued",
      uploadErrorKind: "connectionReplaced",
      connectionReplacementRetryCount: 1,
    });
    expect(hooked.currentApi().attachments[0]?.attachmentRef).toBeUndefined();

    // Same session id: the epoch bump alone must wake the re-upload.
    await settle();
    expect(hooked.putCalls).toHaveLength(2);
    expect(hooked.currentApi().attachments[0]?.uploadStatus).toBe("ready");
  });

  it("gives up re-uploading after the bounded connection-replacement retries", async () => {
    const hooked = setup({ attachmentSessionId: null });
    act(() => {
      hooked.currentApi().addAttachmentFiles([textFile("note.txt")]);
    });
    for (let attempt = 0; attempt < 6; attempt += 1) {
      hooked.fireConnectionReplaced();
    }
    expect(hooked.currentApi().attachments[0]).toMatchObject({
      uploadStatus: "failed",
      uploadErrorKind: "connectionReplaced",
    });
    // A failed attachment is no longer disturbed by further replacements.
    const count = hooked.currentApi().attachments[0]?.connectionReplacementRetryCount;
    hooked.fireConnectionReplaced();
    expect(hooked.currentApi().attachments[0]?.connectionReplacementRetryCount).toBe(count);
  });

  it("restores session-owned refs as ready chips without re-uploading, deduped by ref", async () => {
    const hooked = setup({ attachmentSessionId: null });
    const refs: AttachmentRef[] = [
      { ref: "owned-1", fileName: "already.txt", mime: "text/plain", bytes: 4 },
      {
        ref: "owned-2",
        fileName: "clip.txt",
        mime: "text/plain",
        bytes: 2,
        sourceKind: "clipboard-text",
        messageCount: 2,
      } as AttachmentRef,
    ];
    let restored = false;
    act(() => {
      restored = hooked.currentApi().restoreSessionOwnedAttachments(refs);
    });
    expect(restored).toBe(true);
    expect(hooked.putCalls).toHaveLength(0);
    expect(hooked.currentApi().attachments).toHaveLength(2);
    expect(hooked.currentApi().attachments[1]).toMatchObject({
      uploadStatus: "ready",
      referenceOwnership: "session",
      sourceKind: "clipboard-text",
    });

    // Non-empty scope without merge refuses a second restore.
    act(() => {
      restored = hooked.currentApi().restoreSessionOwnedAttachments(refs);
    });
    expect(restored).toBe(false);
    expect(hooked.currentApi().attachments).toHaveLength(2);

    // Merge dedupes by ref instead of duplicating chips on a resend.
    act(() => {
      restored = hooked.currentApi().restoreSessionOwnedAttachments(refs, true);
    });
    expect(restored).toBe(true);
    expect(hooked.currentApi().attachments).toHaveLength(2);

    // Empty restore is a trivially successful no-op.
    act(() => {
      restored = hooked.currentApi().restoreSessionOwnedAttachments([]);
    });
    expect(restored).toBe(true);

    // Session-owned refs survive a connection replacement untouched.
    hooked.fireConnectionReplaced();
    expect(hooked.currentApi().attachments[0]).toMatchObject({
      uploadStatus: "ready",
      referenceOwnership: "session",
    });
    await expect(hooked.currentApi().prepareForSend()).resolves.toEqual(
      expect.arrayContaining([expect.objectContaining({ ref: "owned-1" })]),
    );
  });
});
