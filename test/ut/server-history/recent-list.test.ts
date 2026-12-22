import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import type { WireConversationRow } from "@zcode/shared/zcode-protocol-v4";
import {
  createHarness,
  makeActiveTurn,
  makeSession,
  userRow,
  type Harness,
} from "../server-native/helpers.js";

let harness: Harness;

beforeEach(() => {
  harness = createHarness("chat");
});

afterEach(() => {
  harness.cleanup();
});

interface InjectOptions {
  directory?: string;
  createdAt?: number;
  lastActivityAt?: number;
  title?: string;
  rows?: WireConversationRow[];
  active?: boolean;
  withoutDirectory?: boolean;
}

function inject(sessionId: string, options: InjectOptions = {}) {
  const session = makeSession(harness.workspace, {
    sessionId,
    ...(options.withoutDirectory ? {} : { chatDirectory: options.directory ?? harness.root }),
    meta: { title: options.title ?? `标题-${sessionId}`, titleSource: "generated" },
    createdAt: options.createdAt ?? 1_000,
    lastActivityAt: options.lastActivityAt ?? options.createdAt ?? 1_000,
    rows: options.rows ?? [userRow(1, "问一句")],
    ...(options.active ? { activeTurn: makeActiveTurn(`turn-${sessionId}`) } : {}),
  });
  harness.runtime.sessions.set(sessionId, session);
  return session;
}

describe("recent free-discussion sessions limits and grouping", () => {
  it("keeps the complete mentions list while capping recent discussions at twenty", async () => {
    for (let index = 0; index <= 20; index++) {
      inject(`discussion-${index}`, { lastActivityAt: 1_000 + index });
    }
    const mentionGroups = await harness.service.listChatMentionDirectories();
    const mentions = mentionGroups.flatMap(({ sessions }) => sessions.map(({ entry }) => entry));
    expect(mentions.map(({ sessionId }) => sessionId)).toEqual(
      Array.from({ length: 21 }, (_, index) => `discussion-${20 - index}`),
    );
    expect(mentions.every(({ workspacePath, workspaceIdentity }) =>
      workspacePath === harness.root && workspaceIdentity === harness.workspace.workspaceIdentity,
    )).toBe(true);
    const recent = (await harness.service.listRecentChatSessions()).flatMap(({ sessions }) => sessions);
    expect(recent.map(({ sessionId }) => sessionId)).toEqual(mentions.slice(0, 20).map(({ sessionId }) => sessionId));
    await expect(harness.service.conversationRowsRangeV4({ ...harness.workspace, sessionId: "discussion-0", limit: 5 })).resolves.toMatchObject({ rows: [{ text: "问一句" }] });
  });

  it("breaks activity ties by creation time then session id", async () => {
    const dir = harness.root;
    inject("sess-tie-b", { directory: dir, createdAt: 500, lastActivityAt: 1_000 });
    inject("sess-tie-a", { directory: dir, createdAt: 500, lastActivityAt: 1_000 });
    inject("sess-tie-new", { directory: dir, createdAt: 900, lastActivityAt: 1_000 });
    inject("sess-tie-old", { directory: dir, createdAt: 100, lastActivityAt: 1_000 });

    const recent = await harness.service.listRecentChatSessions?.();
    expect(recent?.[0]?.sessions.map((entry) => entry.sessionId)).toEqual([
      "sess-tie-new",
      "sess-tie-a",
      "sess-tie-b",
      "sess-tie-old",
    ]);
  });
});

describe("recent free-discussion sessions exclusions", () => {
  it("hides empty drafts, non-real-user rows, directory-less and foreign-owned sessions", async () => {
    const dir = harness.root;
    inject("sess-keep", { directory: dir, lastActivityAt: 300 });
    inject("sess-empty", { directory: dir, lastActivityAt: 900, rows: [] });
    inject("sess-synthetic", {
      directory: dir,
      lastActivityAt: 800,
      rows: [userRow(1, "系统行", { origin: "synthetic" })],
    });
    inject("sess-no-dir", { withoutDirectory: true, lastActivityAt: 700 });
    inject("sess-foreign", { directory: `${harness.root}-foreign`, lastActivityAt: 600 });
    const recent = await harness.service.listRecentChatSessions?.();
    expect(recent?.flatMap((group) => group.sessions.map((entry) => entry.sessionId))).toEqual([
      "sess-keep",
    ]);

    const mentioned = await harness.service.listChatMentionDirectories?.();
    expect(
      mentioned?.flatMap((group) => group.sessions.map((candidate) => candidate.entry.sessionId)),
    ).toEqual(["sess-keep"]);
  });

  it("lists a live discussion as running and excludes other directories", async () => {
    const dir = harness.root;
    inject("sess-live", { directory: dir, lastActivityAt: 500, active: true });
    inject("sess-busy", { directory: `${dir}-foreign`, lastActivityAt: 400, active: true });
    const recent = await harness.service.listRecentChatSessions?.();
    expect(recent?.flatMap((group) => group.sessions)).toMatchObject([
      { sessionId: "sess-live", running: true, lastActivityAt: 500 },
    ]);
  });
});
