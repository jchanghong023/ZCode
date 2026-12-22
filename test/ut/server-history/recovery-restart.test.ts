import { describe, expect, it } from "bun:test";
import { createHarness, makeSession } from "../server-native/helpers.js";

describe("restart recovery of session lifecycle", () => {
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
