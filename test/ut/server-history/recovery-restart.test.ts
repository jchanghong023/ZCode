import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  createDraftSession,
  createHarness,
  makeSession,
  type Harness,
} from "../server-native/helpers.js";

let harness: Harness;

beforeEach(() => {
  harness = createHarness("chat");
});

afterEach(() => {
  harness.cleanup();
});

function sessionOf(sessionId: string) {
  const session = harness.runtime.sessions.get(sessionId);
  if (!session) throw new Error(`missing session ${sessionId}`);
  return session;
}

describe("restart recovery of session lifecycle", () => {
  it("a deleted session stays deleted after reopen and its delete receipt remains queryable", async () => {
    const keepId = await createDraftSession(harness, "sess-keep-restart", "cmd-kr-1");
    const dropId = await createDraftSession(harness, "sess-drop-restart", "cmd-dr-1");

    const dropSession = sessionOf(dropId);
    const deleted = await harness.send(
      harness.envelope({
        type: "deleteSession",
        sessionId: dropId,
        commandId: "cmd-dr-delete",
        payload: {},
        baseRevision: dropSession.revision,
      }),
    );
    expect(deleted.status).toBe("accepted");

    harness.reopen();

    expect(harness.runtime.sessions.has(keepId)).toBe(true);
    expect(harness.runtime.sessions.has(dropId)).toBe(false);
    await expect(
      harness.service.subscribeConversationV4({
        workspacePath: harness.workspace.workspacePath,
        workspaceIdentity: harness.workspace.workspaceIdentity,
        sessionId: dropId,
      }),
    ).rejects.toThrow(/会话不存在/);
    await expect(
      harness.service.conversationRowsRangeV4({
        workspacePath: harness.workspace.workspacePath,
        workspaceIdentity: harness.workspace.workspaceIdentity,
        sessionId: dropId,
        limit: 5,
        residency: "resident-only",
      }),
    ).rejects.toThrow(/sessionNotResident/);

    const query = await harness.service.queryConversationCommandsV4({
      workspacePath: harness.workspace.workspacePath,
      workspaceIdentity: harness.workspace.workspaceIdentity,
      commands: [{ sessionId: dropId, commandId: "cmd-dr-delete" }],
    });
    expect(query.results[0]?.result).toMatchObject({ status: "accepted" });
  });

  it("rename persists title, custom source and revision across reopen (chat slash rename)", async () => {
    const sessionId = await createDraftSession(harness, "sess-rename-restart", "cmd-rr-1");
    const ack = await harness.send(
      harness.envelope({
        type: "sendText",
        sessionId,
        commandId: "cmd-rr-rename",
        payload: { text: "/rename 重启保留标题" },
      }),
    );
    expect(ack.status).toBe("accepted");
    const before = sessionOf(sessionId);
    const revisionBefore = before.revision;
    expect(revisionBefore).toBeGreaterThan(0);

    harness.reopen();

    const restored = harness.runtime.sessions.get(sessionId);
    if (!restored) throw new Error("session not restored");
    expect(restored.meta).toEqual({ title: "重启保留标题", titleSource: "custom" });
    expect(restored.revision).toBe(revisionBefore);
    expect(restored.phase).toBe("draft");
    expect(restored.workspaceRef.workspacePath).toBe(harness.workspace.workspacePath);

    // The restored draft is still subscribable and renameable under a new command.
    const renamed = await harness.send(
      harness.envelope({
        type: "sendText",
        sessionId,
        commandId: "cmd-rr-rename-2",
        payload: { text: "/rename 重启后第二次" },
      }),
    );
    expect(renamed.status).toBe("accepted");
    expect(harness.runtime.sessions.get(sessionId)?.meta.title).toBe("重启后第二次");
  });

  it("aireq renameSession persists across reopen", async () => {
    const aireq = createHarness("aireq");
    try {
      const session = makeSession(aireq.workspace, {
        sessionId: "sess-aireq-restart",
        meta: { title: "旧标题", titleSource: "generated" },
      });
      aireq.runtime.sessions.set(session.sessionId, session);

      const ack = await aireq.send(
        aireq.envelope({
          type: "renameSession",
          sessionId: session.sessionId,
          commandId: "cmd-arr-1",
          payload: { title: "重启保留的 AIReq 标题" },
        }),
      );
      expect(ack.status).toBe("accepted");
      const revisionBefore = session.revision;

      aireq.reopen();

      const restored = aireq.runtime.sessions.get(session.sessionId);
      if (!restored) throw new Error("aireq session not restored");
      expect(restored.meta).toEqual({ title: "重启保留的 AIReq 标题", titleSource: "custom" });
      expect(restored.revision).toBe(revisionBefore);
      expect(restored.workspaceKey).toBe(aireq.workspace.workspaceIdentity);
    } finally {
      aireq.cleanup();
    }
  });
});
