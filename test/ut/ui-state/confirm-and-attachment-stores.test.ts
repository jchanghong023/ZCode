import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import type { ChatComposerAttachment } from "../../../packages/ui/src/lib/chatAttachments.js";
import { useConfirmDialogStore } from "../../../packages/ui/src/store/confirmDialogStore.js";
import {
  readComposerAttachmentScope,
  updateComposerAttachmentScope,
  useComposerAttachmentUploadStore,
  type ComposerAttachmentUploadItem,
} from "../../../packages/ui/src/store/composerAttachmentUploadStore.js";
import {
  registerBaseWorkspaceServices,
  useRegisteredBaseWorkspaceServices,
} from "../../../packages/ui/src/store/baseWorkspaceServices.js";
import type { IServiceAccessor } from "@zcode/services";

function attachment(id: string): ComposerAttachmentUploadItem {
  const base: ChatComposerAttachment = {
    id,
    filename: `${id}.txt`,
    sizeBytes: 3,
    mimeType: "text/plain",
    objectUrl: `blob:${id}`,
  };
  return {
    ...base,
    referenceOwnership: "composer",
    uploadStatus: "ready",
    uploadProgress: 100,
    autoRetryCount: 0,
    connectionReplacementRetryCount: 0,
    showComplete: false,
    localZeroCopy: false,
  };
}

beforeEach(() => {
  useConfirmDialogStore.setState({ pendingRequest: undefined });
  useComposerAttachmentUploadStore.setState({ scopes: {} });
  useRegisteredBaseWorkspaceServices.setState(null, true);
});

afterEach(() => {
  useConfirmDialogStore.setState({ pendingRequest: undefined });
  useComposerAttachmentUploadStore.setState({ scopes: {} });
  useRegisteredBaseWorkspaceServices.setState(null, true);
});

describe("confirm dialog store", () => {
  it("resolves false immediately for an already-aborted signal without opening a dialog", async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(
      useConfirmDialogStore.getState().requestConfirmation(controller.signal),
    ).resolves.toBe(false);
    expect(useConfirmDialogStore.getState().pendingRequest).toBeUndefined();
  });

  it("rejects a concurrent request immediately and leaves the pending one settleable", async () => {
    const first = new AbortController();
    const second = new AbortController();
    const { requestConfirmation, settleConfirmation } = useConfirmDialogStore.getState();

    const firstPromise = requestConfirmation(first.signal);
    const pendingBefore = useConfirmDialogStore.getState().pendingRequest;
    expect(pendingBefore).toBeDefined();

    await expect(requestConfirmation(second.signal)).resolves.toBe(false);
    expect(useConfirmDialogStore.getState().pendingRequest).toBe(pendingBefore);

    settleConfirmation(true);
    await expect(firstPromise).resolves.toBe(true);
    expect(useConfirmDialogStore.getState().pendingRequest).toBeUndefined();
    first.abort();
    second.abort();
  });

  it("settling with nothing pending is a no-op and a settled value cannot be overwritten", async () => {
    const { requestConfirmation, settleConfirmation } = useConfirmDialogStore.getState();
    expect(() => settleConfirmation(true)).not.toThrow();

    const controller = new AbortController();
    const promise = requestConfirmation(controller.signal);
    settleConfirmation(false);
    settleConfirmation(true);
    await expect(promise).resolves.toBe(false);
    controller.abort();
  });

  it("can be reused sequentially after a dialog settles", async () => {
    const { requestConfirmation, settleConfirmation } = useConfirmDialogStore.getState();
    const a = new AbortController();
    const b = new AbortController();
    const first = requestConfirmation(a.signal);
    settleConfirmation(true);
    const second = requestConfirmation(b.signal);
    settleConfirmation(false);
    await expect(first).resolves.toBe(true);
    await expect(second).resolves.toBe(false);
    a.abort();
    b.abort();
  });
});

describe("registered base workspace services", () => {
  it("registration publishes the accessor and a later registration replaces it wholesale", () => {
    expect(useRegisteredBaseWorkspaceServices.getState()).toBeNull();

    // The store only holds the accessor reference; identity is the observable contract.
    const first: IServiceAccessor = { name: "first" } as unknown as IServiceAccessor;
    const second: IServiceAccessor = { name: "second" } as unknown as IServiceAccessor;
    registerBaseWorkspaceServices(first);
    expect(useRegisteredBaseWorkspaceServices.getState()).toBe(first);
    registerBaseWorkspaceServices(second);
    expect(useRegisteredBaseWorkspaceServices.getState()).toBe(second);
  });
});

describe("composer attachment upload scope store", () => {
  it("starts every scope empty and passes the current list to the updater", () => {
    expect(readComposerAttachmentScope("scope-a")).toEqual([]);
    const seen: string[][] = [];
    updateComposerAttachmentScope("scope-a", (current) => {
      seen.push(current.map((item) => item.id));
      return [...current, attachment("a1")];
    });
    updateComposerAttachmentScope("scope-a", (current) => {
      seen.push(current.map((item) => item.id));
      return current;
    });
    expect(seen).toEqual([[], ["a1"]]);
    expect(readComposerAttachmentScope("scope-a").map((item) => item.id)).toEqual(["a1"]);
  });

  it("keeps scopes isolated and drops a scope key entirely when it becomes empty", () => {
    updateComposerAttachmentScope("scope-a", () => [attachment("a1")]);
    updateComposerAttachmentScope("scope-b", () => [attachment("b1"), attachment("b2")]);

    updateComposerAttachmentScope("scope-a", () => []);
    expect(readComposerAttachmentScope("scope-a")).toEqual([]);
    expect(useComposerAttachmentUploadStore.getState().scopes).not.toHaveProperty("scope-a");
    expect(readComposerAttachmentScope("scope-b").map((item) => item.id)).toEqual(["b1", "b2"]);

    updateComposerAttachmentScope("scope-b", (current) =>
      current.filter((item) => item.id !== "b1"),
    );
    expect(readComposerAttachmentScope("scope-b").map((item) => item.id)).toEqual(["b2"]);
  });
});
