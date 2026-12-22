import { expect, it, vi } from "bun:test";
import type {
  CommandAck,
  CommandEnvelope,
} from "../../../packages/shared/src/zcode-protocol-v4/index.js";
import {
  prepareComposerRecentReceipt,
  readComposerRecent,
  type FullAccessRecentReceipt,
} from "../../../packages/ui/src/lib/composerRecent.js";
import { PendingCommandRegistry } from "../../../packages/ui/src/v4/pendingCommandRegistry.js";
import { makeSnapshot } from "../protocol/helpers.js";
import { user } from "../ui-timeline/fixtures.js";

function memoryStorage() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: vi.fn((key: string, value: string) => {
      values.set(key, value);
    }),
    removeItem: (key: string) => {
      values.delete(key);
    },
  };
}

const scope = { clientNamespace: "browser-a", hostId: "engineering-host", projectId: "project-1" };
function input(commandId = "message-1"): CommandEnvelope {
  return {
    commandId,
    clientId: scope.clientNamespace,
    sessionId: "session-1",
    type: "sendText",
    issuedAt: 1,
    payload: { text: "Review the release checklist" },
  };
}
function key({ sessionId, commandId }: CommandEnvelope) {
  return { sessionId, commandId };
}
function ack(command: CommandEnvelope, over: Partial<CommandAck> = {}): CommandAck {
  return { commandId: command.commandId, status: "accepted", revisionAtDecision: 2, ...over };
}
function restartDiscard(command: CommandEnvelope) {
  return ack(command, {
    status: "failed",
    reasonCode: "fault.command.inputDiscardedOnRestart",
    result: { type: "inputDisposition", delivery: "startNow" },
  });
}

it.each(["ack", "query", "projection"] as const)(
  "keeps the pending submission when %s cannot save composer preferences, then settles on repeated evidence",
  (delivery) => {
    const storage = memoryStorage();
    const registry = new PendingCommandRegistry({ storage });
    const command = input();
    const selection = {
      mode: "build" as const,
      modelSelection: { providerId: "provider-a", modelId: "model-a" },
    };
    registry.record(command, {
      composer: prepareComposerRecentReceipt(scope, selection),
      settleOnAdmission: true,
    });
    const resolution = vi.fn();
    registry.subscribeResolution(command.commandId, resolution);
    const snapshot = makeSnapshot({
      rows: {
        firstRowId: 1,
        totalCount: 1,
        window: [user({ rowId: 1, sourceCommandId: command.commandId })],
      },
    });
    const deliver = () => {
      if (delivery === "ack") registry.applyAck(command, ack(command));
      else if (delivery === "query")
        registry.applyQuery({ results: [{ key: key(command), result: ack(command) }] });
      else registry.reconcileSnapshot(snapshot);
    };

    storage.setItem.mockImplementationOnce(() => {
      throw new Error("storage denied");
    });
    deliver();
    expect(registry.list(command.sessionId)).toMatchObject([
      { commandId: command.commandId, replay: { payload: command.payload } },
    ]);
    expect(registry.listRecoverable(command.sessionId)).toEqual([]);
    expect(readComposerRecent("", undefined, storage, scope)).toBeNull();
    expect(resolution).not.toHaveBeenCalled();

    deliver();
    expect(readComposerRecent("", undefined, storage, scope)).toEqual(selection);
    expect(resolution).toHaveBeenCalledExactlyOnceWith(
      delivery === "projection" ? "authoritative" : "accepted",
    );
    expect(registry.list(command.sessionId)).toEqual([]);
  },
);

it("keeps a dismissed restart warning hidden across duplicate receipts and restores replay when dispatch did not start", () => {
  const storage = memoryStorage();
  const command = input();
  const original = new PendingCommandRegistry({ storage });
  original.record(command);
  original.applyAck(command, restartDiscard(command));
  original.dismissRecovery(command.sessionId, command.commandId);
  const reloaded = new PendingCommandRegistry({ storage });
  reloaded.applyQuery({ results: [{ key: key(command), result: restartDiscard(command) }] });
  expect(reloaded.listRecoverable(command.sessionId)).toEqual([]);
  expect(reloaded.consumeReplay(key(command))).toBeNull();

  reloaded.restoreReplayRecovery(key(command));
  expect(reloaded.listRecoverable(command.sessionId)).toMatchObject([
    { commandId: command.commandId },
  ]);
  const reservation = reloaded.consumeReplay(key(command));
  expect(reservation).toMatchObject({ type: "sendText", payload: command.payload });
  reloaded.restoreReplayRecovery(key(command));
  expect(reloaded.consumeReplay(key(command))).toMatchObject({
    type: "sendText",
    payload: command.payload,
  });
});

it("replays a legacy failed session creation without claiming its old session ID or workspace ID", () => {
  const storage = memoryStorage();
  const command: CommandEnvelope = {
    ...input("legacy-create"),
    sessionId: null,
    type: "createSession",
    payload: {
      sessionId: "old-session",
      workspaceId: "old-workspace",
      firstInput: { text: "Write a release checklist" },
    },
  };
  const initial = new PendingCommandRegistry({ storage });
  initial.record(command);
  initial.applyAck(command, restartDiscard(command));
  const reloaded = new PendingCommandRegistry({ storage });
  const replay = reloaded.consumeReplay(key(command));
  expect(replay).toMatchObject({ type: "createSession", sessionId: null });
  expect(replay?.payload).toEqual({ firstInput: { text: "Write a release checklist" } });
  expect(reloaded.list(null)).toMatchObject([{ replay: { payload: command.payload } }]);
});

it("keeps a confirmed resend recoverable under its new identity when reconciliation finds a rejection", async () => {
  const storage = memoryStorage();
  const original = input();
  const registry = new PendingCommandRegistry({ storage });
  registry.record(original);
  registry.applyAck(original, restartDiscard(original));
  const replay = registry.consumeReplay(key(original));
  if (!replay) throw new Error("The discarded message did not provide a replay");
  const retry = { ...input("message-retried"), payload: replay.payload };
  registry.record(retry, undefined, undefined, replay.reservation);
  const reloaded = new PendingCommandRegistry({ storage });
  await reloaded.reconcileSession(retry.sessionId, async ({ commands }) => ({
    results: commands.map((item) => ({
      key: item,
      result: ack(retry, { status: "rejected", reasonCode: "guard.readOnly" }),
    })),
  }));
  expect(reloaded.consumeReplay(key(original))).toBeNull();
  expect(reloaded.listRecoverable(retry.sessionId)).toMatchObject([
    { commandId: retry.commandId, replay: { payload: original.payload } },
  ]);
});

it("settles an admitted approval after its scope lookup fails without storing a default permission", async () => {
  const storage = memoryStorage();
  const registry = new PendingCommandRegistry({ storage });
  const command: CommandEnvelope = {
    ...input("approve-write"),
    type: "resolveInteraction",
    payload: { interactionId: "approve-1", answer: { optionId: "fullAccess" } },
  };
  const attribution = Promise.withResolvers<FullAccessRecentReceipt>();
  registry.record(command, undefined, () => attribution.promise);
  registry.applyAck(
    command,
    ack(command, {
      result: {
        type: "resolveInteraction",
        resolvedBy: { clientId: command.clientId, optionId: "fullAccess" },
      },
    }),
  );
  expect(registry.list(command.sessionId)).toMatchObject([{ commandId: command.commandId }]);
  attribution.reject(new Error("project identity no longer available"));
  await vi.waitFor(() => expect(registry.list(command.sessionId)).toEqual([]));
  expect(readComposerRecent("", undefined, storage, scope)).toBeNull();
  expect(registry.consumeReplay(key(command))).toBeNull();
});

it("retains a valid recovery draft alongside damaged entries in older browser storage", () => {
  const storage = memoryStorage();
  const command = input();
  const initial = new PendingCommandRegistry({ storage });
  initial.record(command);
  initial.applyAck(command, restartDiscard(command));
  const written = storage.setItem.mock.lastCall;
  if (!written) throw new Error("The recoverable draft was not persisted");
  const [storageKey, raw] = written;
  const entries: unknown[] = JSON.parse(raw);
  storage.setItem(
    storageKey,
    JSON.stringify([null, "truncated-entry", ...entries, { commandId: "incomplete" }]),
  );
  const reloaded = new PendingCommandRegistry({ storage });

  expect(reloaded.listRecoverable(command.sessionId)).toMatchObject([
    { commandId: command.commandId, replay: { payload: command.payload } },
  ]);
  expect(reloaded.consumeReplay(key(command))?.payload).toEqual<unknown>(command.payload);
});

it("can reconcile an unacknowledged submission after refresh and stops querying once its input is projected", async () => {
  const storage = memoryStorage();
  const command = input();
  const original = new PendingCommandRegistry({ storage });
  const visibleAtNotification: string[][] = [];
  const unsubscribe = original.subscribe(() => {
    const observed = new PendingCommandRegistry({ storage });
    visibleAtNotification.push(observed.list(command.sessionId).map((entry) => entry.commandId));
  });
  original.record(command);
  unsubscribe();
  expect(visibleAtNotification).toEqual([[command.commandId]]);

  const afterRefresh = new PendingCommandRegistry({ storage });
  const queryMissing = vi.fn(async () => ({
    results: [{ key: key(command), result: "unknown" as const }],
  }));
  await afterRefresh.reconcileSession(command.sessionId, queryMissing);
  expect(queryMissing).toHaveBeenCalledExactlyOnceWith({ commands: [key(command)] });
  expect(afterRefresh.consumeReplay(key(command))).toBeNull();

  const afterAnotherRefresh = new PendingCommandRegistry({ storage });
  const queryAdmitted = vi.fn(async () => ({
    results: [{ key: key(command), result: ack(command, { status: "duplicate" }) }],
  }));
  await afterAnotherRefresh.reconcileSession(command.sessionId, queryAdmitted);
  expect(queryAdmitted).toHaveBeenCalledExactlyOnceWith({ commands: [key(command)] });

  const resolution = vi.fn();
  afterAnotherRefresh.subscribeResolution(command.commandId, resolution);
  afterAnotherRefresh.reconcileSnapshot(
    makeSnapshot({
      rows: {
        firstRowId: 1,
        totalCount: 1,
        window: [user({ rowId: 1, sourceCommandId: command.commandId })],
      },
    }),
  );
  expect(resolution).toHaveBeenCalledExactlyOnceWith("authoritative");
  const afterSettlement = new PendingCommandRegistry({ storage });
  const queryAfterSettlement = vi.fn(async () => ({ results: [] }));
  await afterSettlement.reconcileSession(command.sessionId, queryAfterSettlement);
  expect(queryAfterSettlement).not.toHaveBeenCalled();
});

it("keeps page-only commands reconcilable in their owning page but invisible to another page and durable storage", async () => {
  const storage = memoryStorage();
  const browserCommand = input("browser-submit");
  const pageCommand = input("page-submit");
  new PendingCommandRegistry({ storage }).record(browserCommand);
  const page = new PendingCommandRegistry({ storage: null });
  page.record(pageCommand, { settleOnAdmission: true });

  const durableQuery = vi.fn(async () => ({ results: [] }));
  await new PendingCommandRegistry({ storage }).reconcileSession(
    pageCommand.sessionId,
    durableQuery,
  );
  expect(durableQuery).toHaveBeenCalledExactlyOnceWith({ commands: [key(browserCommand)] });
  const otherPageQuery = vi.fn(async () => ({ results: [] }));
  await new PendingCommandRegistry({ storage: null }).reconcileSession(
    pageCommand.sessionId,
    otherPageQuery,
  );
  expect(otherPageQuery).not.toHaveBeenCalled();

  const resolution = vi.fn();
  page.subscribeResolution(pageCommand.commandId, resolution);
  const pageQuery = vi.fn(async () => ({
    results: [{ key: key(pageCommand), result: ack(pageCommand) }],
  }));
  await page.reconcileSession(pageCommand.sessionId, pageQuery);
  expect(pageQuery).toHaveBeenCalledExactlyOnceWith({ commands: [key(pageCommand)] });
  expect(resolution).toHaveBeenCalledExactlyOnceWith("accepted");

  pageQuery.mockClear();
  await page.reconcileSession(pageCommand.sessionId, pageQuery);
  expect(pageQuery).not.toHaveBeenCalled();
});
