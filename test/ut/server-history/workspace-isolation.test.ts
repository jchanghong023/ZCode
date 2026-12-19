import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { workspaceKeyOf } from "../../../packages/server/src/native/runtime.js";
import {
  createDraftSession,
  createHarness,
  makeSession,
  userRow,
  type Envelope,
  type Harness,
} from "../server-native/helpers.js";

function foreignWorkspace(harness: Harness) {
  const workspacePath = join(harness.root, "elsewhere");
  return { workspacePath, workspaceIdentity: workspaceKeyOf({ workspacePath }) };
}

describe("standalone workspace isolation", () => {
  it("limits row reads and subscriptions to the owning workspace without seeding or mutating sessions", async () => {
    const harness = createHarness();
    onTestFinished(harness.cleanup);
    const sessionId = await createDraftSession(harness, "sess-iso-rows", "cmd-iso-rows-1");
    const session = harness.runtime.sessions.get(sessionId)!;
    session.rows.push(userRow(1, "隔离内容"));
    const foreign = foreignWorkspace(harness);

    await expect(
      harness.service.conversationRowsRangeV4({
        workspacePath: foreign.workspacePath,
        workspaceIdentity: foreign.workspaceIdentity,
        sessionId,
        limit: 5,
      }),
    ).rejects.toThrow(/会话不存在/);
    await expect(
      harness.service.conversationRowsRangeV4({
        workspacePath: harness.workspace.workspacePath,
        workspaceIdentity: "workspace:forged-identity",
        sessionId,
        limit: 5,
      }),
    ).rejects.toThrow(/会话不存在/);
    await expect(
      harness.service.conversationRowsRangeV4({
        workspacePath: foreign.workspacePath,
        workspaceIdentity: foreign.workspaceIdentity,
        sessionId,
        limit: 5,
        residency: "resident-only",
      }),
    ).rejects.toThrow(/会话不存在/);

    expect(harness.runtime.sessions.size).toBe(1);
    expect(session.rows).toHaveLength(1);

    // The correct workspace (identity omitted is allowed in standalone chat) still reads.
    const page = await harness.service.conversationRowsRangeV4({
      workspacePath: harness.workspace.workspacePath,
      sessionId,
      limit: 5,
    });
    expect(page.rows.map((row) => row.rowId)).toEqual([1]);

    await expect(
      harness.service.subscribeConversationV4({
        workspacePath: foreign.workspacePath,
        workspaceIdentity: foreign.workspaceIdentity,
        sessionId,
      }),
    ).rejects.toThrow(/会话不存在/);
    await expect(
      harness.service.subscribeConversationV4({
        workspacePath: harness.workspace.workspacePath,
        workspaceIdentity: "workspace:forged-identity",
        sessionId,
      }),
    ).rejects.toThrow(/会话不存在/);
    await expect(
      harness.service.subscribeConversationV4({
        workspacePath: harness.workspace.workspacePath,
        workspaceIdentity: harness.workspace.workspaceIdentity,
        sessionId: "sess-never-created",
      }),
    ).rejects.toThrow(/会话不存在/);

    expect(harness.runtime.sessions.has("sess-never-created")).toBe(false);
    expect(harness.runtime.sessions.size).toBe(1);

    const ok = await harness.service.subscribeConversationV4({
      workspacePath: harness.workspace.workspacePath,
      sessionId,
    });
    expect(ok.ack.mode).toBe("snapshot");
    await harness.service.unsubscribeConversationV4({
      workspacePath: harness.workspace.workspacePath,
      workspaceIdentity: harness.workspace.workspaceIdentity,
      subscriptionId: ok.ack.subscriptionId,
    });
  });

  it("rejects a foreign write before admission and keeps accepted receipts private", async () => {
    const harness = createHarness();
    onTestFinished(harness.cleanup);
    const sessionId = await createDraftSession(harness, "sess-iso-send", "cmd-iso-send-1");
    const foreign = foreignWorkspace(harness);
    const base = harness.envelope({
      type: "sendText",
      sessionId,
      commandId: "cmd-iso-send-foreign",
      payload: { text: "/rename 不应生效" },
    });
    const envelope = {
      ...base,
      workspace: {
        workspacePath: foreign.workspacePath,
        workspaceIdentity: foreign.workspaceIdentity,
        workspaceKey: foreign.workspaceIdentity,
      },
    } as Envelope;

    await expect(
      harness.service.sendConversationCommandV4({ ...foreign, envelope }),
    ).rejects.toThrow(/会话不存在/);
    const session = harness.runtime.sessions.get(sessionId)!;
    expect(session.meta.title).not.toBe("不应生效");
    expect(harness.engine.rename).not.toHaveBeenCalled();
    expect(harness.engine.run).not.toHaveBeenCalled();
    expect(session.queuedInputs).toEqual([]);

    const ack = await harness.send(
      harness.envelope({
        type: "sendText",
        sessionId,
        commandId: "cmd-iso-query-rename",
        payload: { text: "/rename 隔离回执" },
      }),
    );
    expect(ack.status).toBe("accepted");

    const own = await harness.service.queryConversationCommandsV4({
      workspacePath: harness.workspace.workspacePath,
      workspaceIdentity: harness.workspace.workspaceIdentity,
      commands: [{ sessionId, commandId: "cmd-iso-query-rename" }],
    });
    expect(own.results[0]?.result).toMatchObject({ status: "accepted" });

    const leaked = await harness.service.queryConversationCommandsV4({
      workspacePath: foreign.workspacePath,
      workspaceIdentity: foreign.workspaceIdentity,
      commands: [{ sessionId, commandId: "cmd-iso-query-rename" }],
    });
    expect(leaked.results[0]).toMatchObject({ result: "unknown" });
  });
});

describe("workspace isolation in aireq mode", () => {
  it("subscribe only seeds for bound discussion workspaces and rejects foreign paths", async () => {
    const aireq = createHarness("aireq");
    try {
      const workspace = aireq.workspace;
      const foreignPath = join(aireq.root, "other-project");
      const foreign = {
        workspacePath: foreignPath,
        workspaceIdentity: workspaceKeyOf({ workspacePath: foreignPath }),
      };

      // No business binding for this id: subscribe must not invent a session.
      await expect(
        aireq.service.subscribeConversationV4({
          workspacePath: workspace.workspacePath,
          workspaceIdentity: workspace.workspaceIdentity,
          sessionId: "sess-unbound",
        }),
      ).rejects.toThrow(/会话不存在/);
      expect(aireq.runtime.sessions.has("sess-unbound")).toBe(false);

      const session = makeSession(workspace, { sessionId: "sess-bound" });
      aireq.runtime.sessions.set(session.sessionId, session);
      await expect(
        aireq.service.subscribeConversationV4({
          workspacePath: foreign.workspacePath,
          workspaceIdentity: foreign.workspaceIdentity,
          sessionId: "sess-bound",
        }),
      ).rejects.toThrow(/会话不存在/);

      const ok = await aireq.service.subscribeConversationV4({
        workspacePath: workspace.workspacePath,
        workspaceIdentity: workspace.workspaceIdentity,
        sessionId: "sess-bound",
      });
      expect(ok.ack.mode).toBe("snapshot");
      expect(aireq.runtime.sessions.get("sess-bound")).toBe(session);
    } finally {
      aireq.cleanup();
    }
  });
});
