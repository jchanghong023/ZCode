import { describe, expect, it, onTestFinished } from "vitest";
import { createDraftSession, createHarness, makeSession } from "../server-native/helpers.js";

describe("restart recovery of session lifecycle", () => {
  it("restores a renamed draft and keeps its deleted neighbor gone while retaining the delete receipt", async () => {
    const harness = createHarness();
    onTestFinished(harness.cleanup);
    const keepId = await createDraftSession(harness, "sess-keep-restart", "cmd-kr-1");
    const dropId = await createDraftSession(harness, "sess-drop-restart", "cmd-dr-1");

    const renamed = await harness.send(
      harness.envelope({
        type: "sendText",
        sessionId: keepId,
        commandId: "cmd-rr-rename",
        payload: { text: "/rename 重启保留标题" },
      }),
    );
    expect(renamed.status).toBe("accepted");
    const revisionBefore = harness.runtime.sessions.get(keepId)!.revision;
    expect(revisionBefore).toBeGreaterThan(0);

    const dropSession = harness.runtime.sessions.get(dropId)!;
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

    const restored = harness.runtime.sessions.get(keepId);
    if (!restored) throw new Error("renamed draft not restored");
    expect(restored.meta).toEqual({ title: "重启保留标题", titleSource: "custom" });
    expect(restored.revision).toBe(revisionBefore);
    expect(restored.phase).toBe("draft");
    expect(restored.workspaceRef.workspacePath).toBe(harness.workspace.workspacePath);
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

    const renamedAgain = await harness.send(
      harness.envelope({
        type: "sendText",
        sessionId: keepId,
        commandId: "cmd-rr-rename-2",
        payload: { text: "/rename 重启后第二次" },
      }),
    );
    expect(renamedAgain.status).toBe("accepted");
    expect(harness.runtime.sessions.get(keepId)?.meta.title).toBe("重启后第二次");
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
