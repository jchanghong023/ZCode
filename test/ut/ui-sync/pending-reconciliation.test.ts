import { expect, it, vi } from "bun:test";
import type {
  CommandAck,
  CommandEnvelope,
  CommandKey,
  CommandsQueryParams,
  CommandsQueryResult,
} from "../../../packages/shared/src/zcode-protocol-v4/index.js";
import {
  readComposerRecent,
  type FullAccessRecentReceipt,
} from "../../../packages/ui/src/lib/composerRecent.js";
import {
  PendingCommandRegistry,
  PENDING_COMMAND_TTL_MS,
} from "../../../packages/ui/src/v4/pendingCommandRegistry.js";
import { makeSnapshot } from "../protocol/helpers.js";
import { marker, user } from "../ui-timeline/fixtures.js";

function memoryStorage() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
    removeItem: (key: string) => {
      values.delete(key);
    },
  };
}

function input(commandId: string, sessionId = "session-a", issuedAt = 1): CommandEnvelope {
  return {
    sessionId,
    commandId,
    clientId: "browser-a",
    type: "sendText",
    issuedAt,
    payload: { text: commandId },
  };
}

function receipt(command: CommandEnvelope, over: Partial<CommandAck> = {}): CommandAck {
  return { commandId: command.commandId, status: "accepted", revisionAtDecision: 8, ...over };
}

function key({ sessionId, commandId }: CommandEnvelope): CommandKey {
  return { sessionId, commandId };
}

function discard(command: CommandEnvelope, delivery: "startNow" | "queue" | "guide"): CommandAck {
  return receipt(command, {
    status: "failed",
    reasonCode: "fault.command.inputDiscardedOnRestart",
    result: { type: "inputDisposition", delivery },
  });
}

it("keeps the original input and expiry across duplicate registration and reload", () => {
  const storage = memoryStorage();
  let now = 100;
  const registry = new PendingCommandRegistry({ storage, now: () => now });
  const initial = input("same-id");
  registry.record(initial);
  registry.record({ ...initial, payload: { text: "different text" } });
  registry.applyAck(initial, discard(initial, "startNow"));
  now += PENDING_COMMAND_TTL_MS - 1;
  const resumed = new PendingCommandRegistry({ storage, now: () => now });
  expect(resumed.listRecoverable(initial.sessionId)).toMatchObject([
    { replay: { payload: { text: "same-id" } } },
  ]);
  const later = input("later", "session-a", 2);
  resumed.record(later);
  now += 1;
  expect(resumed.list(initial.sessionId).map((entry) => entry.commandId)).toEqual([
    later.commandId,
  ]);
  expect(
    new PendingCommandRegistry({ storage, now: () => now })
      .list(initial.sessionId)
      .map((entry) => entry.commandId),
  ).toEqual([later.commandId]);
});

it.each(["queue", "guide"] as const)(
  "settles restart-discarded %s inputs without offering a replay",
  (delivery) => {
    const registry = new PendingCommandRegistry({ storage: null });
    const direct = input("direct-receipt");
    const queried = input("query-receipt");
    registry.record(direct);
    registry.record(queried);
    const directResolution = vi.fn();
    const queryResolution = vi.fn();
    registry.subscribeResolution(direct.commandId, directResolution);
    registry.subscribeResolution(queried.commandId, queryResolution);
    registry.applyAck(direct, discard(direct, delivery));
    registry.applyQuery({ results: [{ key: key(queried), result: discard(queried, delivery) }] });
    expect(directResolution).toHaveBeenCalledExactlyOnceWith("discarded");
    expect(queryResolution).toHaveBeenCalledExactlyOnceWith("discarded");
    expect(registry.list(direct.sessionId)).toEqual([]);
    expect(registry.consumeReplay(key(direct))).toBeNull();
    expect(registry.consumeReplay(key(queried))).toBeNull();
  },
);

it("settles returned input, compact activity, and transcript evidence without clearing an identically keyed command in another session", () => {
  const storage = memoryStorage();
  const registry = new PendingCommandRegistry({ storage });
  const returned = input("returned");
  const compact: CommandEnvelope = { ...input("compact"), type: "compact", payload: {} };
  const transcript = input("transcript");
  const elsewhere = input(returned.commandId, "session-b");
  const stillPending = input("still-pending");
  for (const command of [returned, compact, transcript, elsewhere, stillPending])
    registry.record(command);
  const resolved = vi.fn();
  registry.subscribeResolution(compact.commandId, resolved);
  const snapshot = makeSnapshot({
    sessionId: "session-a",
    queue: {
      items: [],
      autoDrain: false,
      returnedInputs: [
        { sourceCommandId: returned.commandId, text: "recoverable draft", attachments: [] },
      ],
    },
    rows: {
      firstRowId: 1,
      totalCount: 2,
      window: [
        marker({
          rowId: 1,
          sourceCommandId: compact.commandId,
          marker: { type: "compact", origin: "manual", status: "running" },
        }),
        user({ rowId: 2, sourceCommandId: transcript.commandId }),
      ],
    },
  });
  registry.reconcileSnapshot(snapshot);
  registry.reconcileSnapshot(snapshot);
  registry.applyAck(returned, discard(returned, "startNow"));
  expect(resolved).toHaveBeenCalledExactlyOnceWith("authoritative");
  expect(registry.listRecoverable("session-a")).toEqual([]);
  const reloaded = new PendingCommandRegistry({ storage });
  expect(reloaded.list("session-a").map((entry) => entry.commandId)).toEqual([
    stillPending.commandId,
  ]);
  expect(reloaded.list("session-b")).toMatchObject([
    { commandId: elsewhere.commandId, replay: { payload: { text: elsewhere.commandId } } },
  ]);
});

it("remaps a recovered create receipt from the global bucket until its initial input is projected", () => {
  const storage = memoryStorage();
  const registry = new PendingCommandRegistry({ storage });
  const create: CommandEnvelope = {
    ...input("create"),
    sessionId: null,
    type: "createSession",
    payload: { firstInput: { text: "first question" } },
  };
  registry.record(create);
  registry.applyAck(create, discard(create, "startNow"));
  expect(registry.listRecoverable(null)).toMatchObject([{ commandId: create.commandId }]);
  registry.applyQuery({
    results: [
      {
        key: key(create),
        result: receipt(create, {
          status: "duplicate",
          result: { type: "createSession", sessionId: "created-session" },
        }),
      },
    ],
  });
  const reloaded = new PendingCommandRegistry({ storage });
  expect(reloaded.list(null)).toEqual([]);
  expect(reloaded.listRecoverable("created-session")).toEqual([]);
  expect(reloaded.list("created-session")).toMatchObject([
    { commandId: create.commandId, replay: { payload: create.payload } },
  ]);
  reloaded.reconcileSnapshot(
    makeSnapshot({
      sessionId: "created-session",
      rows: {
        firstRowId: 1,
        totalCount: 1,
        window: [user({ rowId: 1, text: "first question", sourceCommandId: create.commandId })],
      },
    }),
  );
  expect(reloaded.list("created-session")).toEqual([]);
});

it("does not reuse an interrupted reconciliation across browser namespaces or permanently after failure", async () => {
  const registry = new PendingCommandRegistry({ storage: null });
  const first = input("actor-a");
  const second = input("actor-b");
  registry.record(first, { clientNamespace: "actor-a" });
  registry.record(second, { clientNamespace: "actor-b", settleOnAdmission: true });
  const blocked = Promise.withResolvers<CommandsQueryResult>();
  const queryA = vi
    .fn<(params: CommandsQueryParams) => Promise<CommandsQueryResult>>()
    .mockReturnValueOnce(blocked.promise)
    .mockResolvedValueOnce({
      results: [
        {
          key: key(first),
          result: receipt(first, { status: "rejected", reasonCode: "guard.readOnly" }),
        },
      ],
    });
  const queryB = vi
    .fn<(params: CommandsQueryParams) => Promise<CommandsQueryResult>>()
    .mockResolvedValue({
      results: [{ key: key(second), result: receipt(second) }],
    });
  const pending = registry.reconcileSession(first.sessionId, queryA, undefined, "actor-a");
  const coalesced = registry.reconcileSession(first.sessionId, queryA, undefined, "actor-a");
  await registry.reconcileSession(second.sessionId, queryB, undefined, "actor-b");
  expect(queryA).toHaveBeenCalledExactlyOnceWith({ commands: [key(first)] });
  expect(queryB).toHaveBeenCalledExactlyOnceWith({ commands: [key(second)] });
  expect(registry.list(first.sessionId).map((entry) => entry.commandId)).toEqual([first.commandId]);
  const settlements = Promise.allSettled([pending, coalesced]);
  const offline = new Error("transport disconnected");
  blocked.reject(offline);
  expect(await settlements).toEqual<unknown>(
    Array.from({ length: 2 }, () => ({ status: "rejected", reason: offline })),
  );
  await registry.reconcileSession(first.sessionId, queryA, undefined, "actor-a");
  expect(queryA).toHaveBeenNthCalledWith(2, { commands: [key(first)] });
  expect(registry.list(first.sessionId)).toEqual([]);
});

it("does not treat another client winning an approval conflict as this browser's permission preference", () => {
  const storage = memoryStorage();
  const registry = new PendingCommandRegistry({ storage });
  const approval: CommandEnvelope = {
    ...input("approval"),
    type: "resolveInteraction",
    payload: { interactionId: "interaction", answer: { optionId: "fullAccess" } },
  };
  const grant: FullAccessRecentReceipt = {
    mode: "yolo",
    order: 1,
    scope: { clientNamespace: "browser-a", hostId: "host", projectId: null },
  };
  registry.record(approval, { fullAccess: grant });
  registry.applyAck(
    approval,
    receipt(approval, {
      status: "duplicate",
      result: {
        type: "resolveInteraction",
        resolvedBy: { clientId: "browser-b", optionId: "fullAccess" },
      },
    }),
  );
  expect(registry.list(approval.sessionId)).toEqual([]);
  expect(readComposerRecent("", undefined, storage, grant.scope)).toBeNull();
});

it("waits for scoped approval attribution and persists a single preference when ACK and query race", async () => {
  const storage = memoryStorage();
  const registry = new PendingCommandRegistry({ storage });
  const approval: CommandEnvelope = {
    ...input("approval"),
    type: "resolveInteraction",
    payload: { interactionId: "interaction", answer: { optionId: "fullAccess" } },
  };
  const attribution = Promise.withResolvers<FullAccessRecentReceipt>();
  const grant: FullAccessRecentReceipt = {
    mode: "yolo",
    order: 1,
    scope: { clientNamespace: "browser-a", hostId: "host", projectId: "project" },
  };
  registry.record(approval, undefined, () => attribution.promise);
  const accepted = receipt(approval, {
    result: {
      type: "resolveInteraction",
      resolvedBy: { clientId: approval.clientId, optionId: "fullAccess" },
    },
  });
  registry.applyAck(approval, accepted);
  registry.applyQuery({
    results: [{ key: key(approval), result: { ...accepted, status: "duplicate" } }],
  });
  expect(registry.list(approval.sessionId)).toMatchObject([{ commandId: approval.commandId }]);
  expect(readComposerRecent("", undefined, storage, grant.scope)).toBeNull();
  attribution.resolve(grant);
  await vi.waitFor(() => expect(registry.list(approval.sessionId)).toEqual([]));
  expect(readComposerRecent("", undefined, storage, grant.scope)).toEqual({ mode: "yolo" });
  expect(
    readComposerRecent("", undefined, storage, { ...grant.scope, projectId: "other" }),
  ).toBeNull();
});
