import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { workspaceKeyOf } from "../../../packages/server/src/native/runtime.js";
import { makeActiveTurn, makeSession, userRow } from "../server-native/helpers.js";
import { createTuiHarness, fakeSnapshot, tuiSummary, type TuiHarness } from "./harness.js";

let harness: TuiHarness;

beforeEach(() => {
  harness = createTuiHarness();
});

afterEach(() => {
  harness.cleanup();
});

function targetFor(directory: string, sessionId: string) {
  return {
    workspacePath: directory,
    workspaceIdentity: workspaceKeyOf({ workspacePath: directory }),
    sessionId,
  };
}

describe("TUI history listing and opening", () => {
  it("lists a journal-only session in recent chats and opens it on subscribe", async () => {
    const directory = join(harness.root, "proj-a");
    harness.summaries.push(
      tuiSummary({
        sessionId: "tui-web-1",
        nativeId: "native-1",
        directory,
        title: "摘要标题",
        lastActivityAt: 5_000,
      }),
    );
    harness.snapshots.set(
      "tui-web-1",
      fakeSnapshot({
        tuiRoot: harness.tuiRoot,
        nativeId: "native-1",
        rows: [userRow(1, "从日志恢复的问题"), userRow(2, "第二句")],
        title: "日志自定义标题",
        customTitle: true,
        lastActivityAt: 5_000,
      }),
    );

    const recent = await harness.service.listRecentChatSessions?.();
    expect(recent).toHaveLength(1);
    expect(recent?.[0]?.sessions[0]).toMatchObject({
      sessionId: "tui-web-1",
      title: "摘要标题",
      running: false,
      lastActivityAt: 5_000,
    });
    expect(harness.runtime.sessions.has("tui-web-1")).toBe(false);

    const ack = await harness.service.subscribeConversationV4(targetFor(directory, "tui-web-1"));
    expect(ack.ack.mode).toBe("snapshot");
    expect(harness.openSpy).toHaveBeenCalledTimes(1);

    const session = harness.runtime.sessions.get("tui-web-1");
    if (!session) throw new Error("tui session not opened");
    expect(session.rows.map((row) => row.kind === "userInput" && row.text)).toEqual([
      "从日志恢复的问题",
      "第二句",
    ]);
    expect(session.meta).toEqual({ title: "日志自定义标题", titleSource: "custom" });
    expect(session.phase).toBe("completedSuccess");
    expect(session.chatDirectory).toBe(directory);
    expect(session.tuiSource?.nativeId).toBe("native-1");
    expect(harness.engine.run).not.toHaveBeenCalled();
  });

  it("refuses to open a journal session from another workspace directory", async () => {
    const directory = join(harness.root, "proj-a");
    const other = join(harness.root, "proj-b");
    harness.summaries.push(tuiSummary({ sessionId: "tui-web-2", nativeId: "native-2", directory }));
    harness.snapshots.set(
      "tui-web-2",
      fakeSnapshot({ tuiRoot: harness.tuiRoot, nativeId: "native-2" }),
    );
    await harness.service.listRecentChatSessions?.();
    harness.openSpy.mockClear();

    await expect(
      harness.service.subscribeConversationV4(targetFor(other, "tui-web-2")),
    ).rejects.toThrow(/会话不存在/);
    expect(harness.openSpy).not.toHaveBeenCalled();
    expect(harness.runtime.sessions.has("tui-web-2")).toBe(false);
  });

  it("merges a paired web session with its journal summary exactly once", async () => {
    const directory = join(harness.root, "proj-pair");
    const paired = makeSession(
      { workspacePath: directory, workspaceIdentity: workspaceKeyOf({ workspacePath: directory }) },
      {
        sessionId: "sess-local",
        chatDirectory: directory,
        tuiSource: {
          root: harness.tuiRoot,
          file: join(harness.tuiRoot, "native-1.jsonl"),
          nativeId: "native-1",
          version: "v1:old",
        },
        meta: { title: "网页标题不应出现在合并条目", titleSource: "generated" },
        rows: [
          userRow(1, "第一行标题\n第二行不要", {
            attachments: [{ ref: "att-1", fileName: "a.txt", mime: "text/plain", bytes: 3 }],
          }),
        ],
        lastActivityAt: 4_000,
      },
    );
    harness.runtime.sessions.set(paired.sessionId, paired);
    harness.summaries.push(
      tuiSummary({
        sessionId: "tui-web-1",
        nativeId: "native-1",
        directory,
        title: "日志摘要",
        customTitle: false,
        lastActivityAt: 4_500,
      }),
    );

    const recent = await harness.service.listRecentChatSessions?.();
    expect(recent).toHaveLength(1);
    expect(recent?.[0]?.sessions).toHaveLength(1);
    // Not a custom journal title: an attachment-bearing web row names it by its first line.
    expect(recent?.[0]?.sessions[0]).toMatchObject({
      sessionId: "sess-local",
      title: "第一行标题",
      running: false,
      lastActivityAt: 4_500,
    });

    paired.activeTurn = makeActiveTurn("turn-paired");
    const whileRunning = await harness.service.listRecentChatSessions?.();
    const flat = whileRunning?.flatMap((group) => group.sessions) ?? [];
    expect(flat).toHaveLength(1);
    expect(flat[0]).toMatchObject({ sessionId: "sess-local", running: true });
  });

  it("the mention list indexes older journal sessions that the recent cap hid", async () => {
    const directory = join(harness.root, "proj-many");
    for (let index = 0; index < 6; index += 1) {
      const sessionId = `tui-web-many-${index}`;
      harness.summaries.push(
        tuiSummary({
          sessionId,
          nativeId: `native-many-${index}`,
          directory,
          lastActivityAt: 6_000 - index * 100,
          createdAt: 1_000 + index,
        }),
      );
      harness.snapshots.set(
        sessionId,
        fakeSnapshot({
          tuiRoot: harness.tuiRoot,
          nativeId: `native-many-${index}`,
          rows: [userRow(1, `历史 ${index}`)],
        }),
      );
    }

    const recent = await harness.service.listRecentChatSessions?.();
    expect(recent?.[0]?.sessions.map((entry) => entry.sessionId)).toEqual([
      "tui-web-many-0",
      "tui-web-many-1",
      "tui-web-many-2",
      "tui-web-many-3",
    ]);

    // Fifth entry was capped out of the recent index: opening it fails closed.
    await expect(
      harness.service.subscribeConversationV4(targetFor(directory, "tui-web-many-4")),
    ).rejects.toThrow(/会话不存在/);
    expect(harness.runtime.sessions.has("tui-web-many-4")).toBe(false);

    const mentioned = await harness.service.listChatMentionDirectories?.();
    expect(mentioned?.[0]?.sessions).toHaveLength(6);

    const ack = await harness.service.subscribeConversationV4(
      targetFor(directory, "tui-web-many-4"),
    );
    expect(ack.ack.mode).toBe("snapshot");
    expect(harness.runtime.sessions.get("tui-web-many-4")?.rows).toMatchObject([
      { text: "历史 4" },
    ]);
  });

  it("a journal from a foreign root is neither listed nor subscribable", async () => {
    const directory = join(harness.root, "proj-foreign");
    const session = makeSession(
      { workspacePath: directory, workspaceIdentity: workspaceKeyOf({ workspacePath: directory }) },
      {
        sessionId: "sess-foreign",
        chatDirectory: directory,
        tuiSource: { root: "/elsewhere/root", file: "/elsewhere/root/s.jsonl", nativeId: "n-x" },
        rows: [userRow(1, "别人的历史")],
      },
    );
    harness.runtime.sessions.set(session.sessionId, session);

    expect(await harness.service.listRecentChatSessions?.()).toEqual([]);
    await expect(
      harness.service.subscribeConversationV4(targetFor(directory, "sess-foreign")),
    ).rejects.toThrow(/会话不存在/);
  });
});

describe("TUI projection refresh on re-read", () => {
  function injectProjectedSession() {
    const directory = join(harness.root, "proj-refresh");
    const session = makeSession(
      { workspacePath: directory, workspaceIdentity: workspaceKeyOf({ workspacePath: directory }) },
      {
        sessionId: "sess-web",
        chatDirectory: directory,
        tuiSource: {
          root: harness.tuiRoot,
          file: join(harness.tuiRoot, "native-9.jsonl"),
          nativeId: "native-9",
          version: "v1:old",
        },
        revision: 3,
        meta: { title: "旧投影标题", titleSource: "custom" },
        rows: [userRow(1, "旧行")],
        phase: "draft" as never,
      },
    );
    harness.runtime.sessions.set(session.sessionId, session);
    harness.snapshots.set(
      "sess-web",
      fakeSnapshot({
        tuiRoot: harness.tuiRoot,
        nativeId: "native-9",
        version: "v2:new",
        rows: [userRow(1, "新投影行"), userRow(2, "第二行")],
        title: "新投影标题",
        customTitle: true,
        lastActivityAt: 9_000,
      }),
    );
    return { directory, session };
  }

  it("replaces the web projection when the journal version moves, and is a no-op when it does not", async () => {
    const { directory, session } = injectProjectedSession();

    const page = await harness.service.conversationRowsRangeV4({
      ...targetFor(directory, "sess-web"),
      limit: 10,
    });
    expect(page.rows.map((row) => row.rowId)).toEqual([1, 2]);
    expect(session.meta).toEqual({ title: "新投影标题", titleSource: "custom" });
    expect(session.phase).toBe("completedSuccess");
    expect(session.revision).toBe(4);
    expect(session.lastActivityAt).toBe(9_000);
    expect(session.tuiSource?.version).toBe("v2:new");

    const again = await harness.service.conversationRowsRangeV4({
      ...targetFor(directory, "sess-web"),
      limit: 10,
    });
    expect(again.rows.map((row) => row.rowId)).toEqual([1, 2]);
    expect(session.revision).toBe(4);
    expect(harness.openSpy).toHaveBeenCalledTimes(2);
  });

  it("a failing journal re-read rejects and keeps the previous projection intact", async () => {
    const { directory, session } = injectProjectedSession();
    await harness.service.conversationRowsRangeV4({
      ...targetFor(directory, "sess-web"),
      limit: 10,
    });
    const rowsBefore = [...session.rows];
    const revisionBefore = session.revision;

    harness.setOpenError(new Error("journal unreadable"));
    const newer = harness.snapshots.get("sess-web");
    if (newer) newer.source = { ...newer.source, version: "v3:next" };

    await expect(
      harness.service.conversationRowsRangeV4({ ...targetFor(directory, "sess-web"), limit: 10 }),
    ).rejects.toThrow(/会话不存在/);
    expect(session.rows).toEqual(rowsBefore);
    expect(session.revision).toBe(revisionBefore);
    expect(session.meta.title).toBe("新投影标题");
  });

  it("the refreshed projection survives a restart without re-running the journal", async () => {
    const { directory } = injectProjectedSession();
    await harness.service.conversationRowsRangeV4({
      ...targetFor(directory, "sess-web"),
      limit: 10,
    });

    harness.reopen();
    const restored = harness.runtime.sessions.get("sess-web");
    if (!restored) throw new Error("projected session not restored");
    expect(restored.meta).toEqual({ title: "新投影标题", titleSource: "custom" });
    expect(restored.rows.map((row) => row.kind === "userInput" && row.text)).toEqual([
      "新投影行",
      "第二行",
    ]);

    const page = await harness.service.conversationRowsRangeV4({
      ...targetFor(directory, "sess-web"),
      limit: 10,
    });
    expect(page.rows).toHaveLength(2);
    expect(restored.tuiSource?.version).toBe("v2:new");
  });
});
