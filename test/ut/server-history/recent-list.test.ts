import { afterEach, beforeEach, describe, expect, it } from "vitest";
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
  tuiSource?: { root: string; file?: string; nativeId?: string };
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
    ...(options.tuiSource ? { tuiSource: options.tuiSource } : {}),
  });
  harness.runtime.sessions.set(sessionId, session);
  return session;
}

describe("recent chat sessions limits and grouping", () => {
  it("caps four sessions per project in the recent list but mentions keep every session", async () => {
    const dirA = `${harness.root}-a`;
    const dirB = `${harness.root}-b`;
    for (let index = 0; index < 6; index += 1)
      inject(`sess-a-${index}`, {
        directory: dirA,
        createdAt: 1_000 + index,
        lastActivityAt: 600 - index * 100,
      });
    inject("sess-b-0", { directory: dirB, createdAt: 900, lastActivityAt: 550 });
    inject("sess-b-1", { directory: dirB, createdAt: 800, lastActivityAt: 450 });
    inject("sess-a-0", { directory: dirA, createdAt: 1_000, lastActivityAt: 600, active: true });

    const recent = await harness.service.listRecentChatSessions?.();
    const recentIds = recent?.map((group) => group.sessions.map((entry) => entry.sessionId));
    // Groups appear in global activity order of their newest member.
    expect(recentIds).toEqual([
      ["sess-a-0", "sess-a-1", "sess-a-2", "sess-a-3"],
      ["sess-b-0", "sess-b-1"],
    ]);
    expect(recent?.[0]?.sessions[0]).toMatchObject({
      sessionId: "sess-a-0",
      running: true,
      lastActivityAt: 600,
    });
    expect(recent?.[0]?.sessions[1]).toMatchObject({ running: false, lastActivityAt: 500 });

    const mentioned = await harness.service.listChatMentionDirectories?.();
    expect(mentioned?.[0]?.sessions.map((candidate) => candidate.entry.sessionId)).toEqual([
      "sess-a-0",
      "sess-a-1",
      "sess-a-2",
      "sess-a-3",
      "sess-a-4",
      "sess-a-5",
    ]);
    expect(mentioned?.[0]?.sessions[0]?.directory).toBe(dirA);
    expect(mentioned?.[1]?.sessions.map((candidate) => candidate.entry.sessionId)).toEqual([
      "sess-b-0",
      "sess-b-1",
    ]);
  });

  it("caps the recent list at ten projects while mentions search all directories", async () => {
    for (let index = 0; index < 12; index += 1)
      inject(`sess-p-${index}`, {
        directory: `${harness.root}-p${index}`,
        createdAt: 1_000,
        lastActivityAt: 1_200 - index * 100,
      });

    const recent = await harness.service.listRecentChatSessions?.();
    expect(recent).toHaveLength(10);
    expect(recent?.[0]?.sessions[0]?.sessionId).toBe("sess-p-0");
    expect(recent?.at(-1)?.sessions[0]?.sessionId).toBe("sess-p-9");

    const mentioned = await harness.service.listChatMentionDirectories?.();
    expect(mentioned).toHaveLength(12);
    expect(mentioned?.at(-1)?.sessions[0]?.sessionId).toBe("sess-p-11");
  });

  it("breaks activity ties by creation time then session id", async () => {
    const dir = `${harness.root}-tie`;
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

describe("recent chat sessions exclusions", () => {
  it("hides empty drafts, non-real-user rows, directory-less and foreign-owned sessions", async () => {
    const dir = `${harness.root}-keep`;
    inject("sess-keep", { directory: dir, lastActivityAt: 300 });
    inject("sess-empty", { directory: dir, lastActivityAt: 900, rows: [] });
    inject("sess-synthetic", {
      directory: dir,
      lastActivityAt: 800,
      rows: [userRow(1, "系统行", { origin: "synthetic" })],
    });
    inject("sess-no-dir", { withoutDirectory: true, lastActivityAt: 700 });
    inject("sess-foreign", {
      directory: dir,
      lastActivityAt: 600,
      tuiSource: { root: "/somewhere/else", file: "/somewhere/else/s.jsonl", nativeId: "n-1" },
    });
    inject("sess-owned-tui-idle", {
      directory: dir,
      lastActivityAt: 500,
      tuiSource: { root: harness.root, file: "/x/s.jsonl", nativeId: "n-2" },
    });

    const recent = await harness.service.listRecentChatSessions?.();
    expect(recent?.flatMap((group) => group.sessions.map((entry) => entry.sessionId))).toEqual([
      "sess-keep",
    ]);

    const mentioned = await harness.service.listChatMentionDirectories?.();
    expect(
      mentioned?.flatMap((group) => group.sessions.map((candidate) => candidate.entry.sessionId)),
    ).toEqual(["sess-keep"]);
  });

  it("a live web session is listed as running, but any tui-backed session is hidden without a history reader", async () => {
    const dir = `${harness.root}-busy`;
    inject("sess-live", { directory: dir, lastActivityAt: 500, active: true });
    inject("sess-busy", {
      directory: dir,
      lastActivityAt: 400,
      active: true,
      tuiSource: { root: harness.root, file: "/x/s.jsonl", nativeId: "n-3" },
    });

    const recent = await harness.service.listRecentChatSessions?.();
    expect(recent?.flatMap((group) => group.sessions)).toMatchObject([
      { sessionId: "sess-live", running: true, lastActivityAt: 500 },
    ]);
  });
});
