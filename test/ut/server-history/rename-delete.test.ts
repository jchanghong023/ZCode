import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { workspaceKeyOf } from "../../../packages/server/src/native/runtime.js";
import { TuiChatConflict } from "../../../packages/server/src/production/tui-chat-history.js";
import {
  createDraftSession,
  createHarness,
  makeSession,
  userRow,
  type Envelope,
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

function slashRename(sessionId: string, commandId: string, text: string, extra: object = {}) {
  return harness.send(
    harness.envelope({
      type: "sendText",
      sessionId,
      commandId,
      payload: { text, ...extra },
    }),
  );
}

describe("/rename validation", () => {
  it("rejects multi-line titles and builtin commands carrying attachments", async () => {
    const sessionId = await createDraftSession(harness, "sess-rename-valid", "cmd-rv-1");

    const multiline = await slashRename(sessionId, "cmd-rv-multi", "/rename 第一行\n第二行");
    expect(multiline).toMatchObject({
      status: "rejected",
      reasonCode: "fault.command.invalidArguments",
    });

    const withAttachment = await slashRename(sessionId, "cmd-rv-att", "/rename 带附件标题", {
      attachments: [{ ref: "att-x", fileName: "a.txt", mime: "text/plain", bytes: 1 }],
    });
    expect(withAttachment).toMatchObject({
      status: "rejected",
      reasonCode: "fault.command.capabilityUnsupported",
    });

    expect(sessionOf(sessionId).meta.title).not.toBe("带附件标题");
    expect(harness.engine.rename).not.toHaveBeenCalled();
    expect(harness.engine.run).not.toHaveBeenCalled();
  });

  it("trims surrounding whitespace from the slash rename title", async () => {
    const sessionId = await createDraftSession(harness, "sess-rename-trim", "cmd-rt-1");
    const ack = await slashRename(sessionId, "cmd-rt-2", "/rename   两边空格标题  ");
    expect(ack).toMatchObject({
      status: "accepted",
      result: { type: "localCommand", name: "rename", output: "会话已重命名为「两边空格标题」。" },
    });
    expect(sessionOf(sessionId).meta).toEqual({ title: "两边空格标题", titleSource: "custom" });
  });
});

describe("rename engine failures", () => {
  it("a TUI conflict is a remembered busy rejection and does not rename", async () => {
    const sessionId = await createDraftSession(harness, "sess-rename-conflict", "cmd-rc-1");
    harness.engine.rename.mockRejectedValueOnce(new TuiChatConflict("日志正由 TUI 占用"));

    const envelope = harness.envelope({
      type: "sendText",
      sessionId,
      commandId: "cmd-rconf-1",
      payload: { text: "/rename 冲突标题" },
    });
    const first = await harness.send(envelope);
    expect(first).toMatchObject({
      status: "rejected",
      reasonCode: "guard.session.busy",
      message: "日志正由 TUI 占用",
    });
    expect(sessionOf(sessionId).meta.title).not.toBe("冲突标题");

    const replayed = await harness.send(envelope);
    expect(replayed).toEqual(first);
    expect(harness.engine.rename).toHaveBeenCalledTimes(1);

    const retried = await slashRename(sessionId, "cmd-rconf-2", "/rename 冲突后标题");
    expect(retried.status).toBe("accepted");
    expect(sessionOf(sessionId).meta.title).toBe("冲突后标题");
  });

  it("an unexpected rename failure surfaces as unknown and the same command can be retried", async () => {
    const sessionId = await createDraftSession(harness, "sess-rename-boom", "cmd-rb-1");
    harness.engine.rename.mockRejectedValueOnce(new Error("journal write exploded"));

    const envelope = harness.envelope({
      type: "sendText",
      sessionId,
      commandId: "cmd-rboom-1",
      payload: { text: "/rename 稍后标题" },
    });
    await expect(harness.send(envelope)).rejects.toThrow(/journal write exploded/);
    expect(sessionOf(sessionId).meta.title).not.toBe("稍后标题");

    const query = await harness.service.queryConversationCommandsV4({
      workspacePath: harness.workspace.workspacePath,
      workspaceIdentity: harness.workspace.workspaceIdentity,
      commands: [{ sessionId, commandId: "cmd-rboom-1" }],
    });
    expect(query.results[0]).toMatchObject({ result: "unknown" });

    const retried = await harness.send(envelope);
    expect(retried.status).toBe("accepted");
    expect(sessionOf(sessionId).meta.title).toBe("稍后标题");
    expect(harness.engine.rename).toHaveBeenCalledTimes(2);
  });
});

describe("deleteSession failures and aftermath", () => {
  it("a generic delete failure is a remembered busy rejection and the session stays usable", async () => {
    const sessionId = await createDraftSession(harness, "sess-del-fail", "cmd-df-1");
    const session = sessionOf(sessionId);
    session.rows.push(userRow(1, "待删失败"));
    harness.engine.deleteChat.mockRejectedValueOnce(new Error("disk busy"));

    const envelope = harness.envelope({
      type: "deleteSession",
      sessionId,
      commandId: "cmd-dfail-1",
      payload: {},
      baseRevision: session.revision,
    });
    const first = await harness.send(envelope);
    expect(first).toMatchObject({
      status: "rejected",
      reasonCode: "guard.session.busy",
      message: "无法删除会话，请刷新后核对。",
    });
    expect(harness.runtime.sessions.has(sessionId)).toBe(true);

    const replayed = await harness.send(envelope);
    expect(replayed).toEqual(first);
    expect(harness.engine.deleteChat).toHaveBeenCalledTimes(1);

    const recent = await harness.service.listRecentChatSessions?.();
    expect(recent?.[0]?.sessions.map((entry) => entry.sessionId)).toContain(sessionId);

    const retried = await harness.send(
      harness.envelope({
        type: "deleteSession",
        sessionId,
        commandId: "cmd-dfail-2",
        payload: {},
        baseRevision: session.revision,
      }),
    );
    expect(retried.status).toBe("accepted");
    expect(harness.runtime.sessions.has(sessionId)).toBe(false);
  });

  it("a TUI conflict message is passed through on delete", async () => {
    const sessionId = await createDraftSession(harness, "sess-del-conflict", "cmd-dc-1");
    harness.engine.deleteChat.mockRejectedValueOnce(new TuiChatConflict("回收站正被另一窗口操作"));

    const ack = await harness.send(
      harness.envelope({
        type: "deleteSession",
        sessionId,
        commandId: "cmd-dconf-1",
        payload: {},
        baseRevision: sessionOf(sessionId).revision,
      }),
    );
    expect(ack).toMatchObject({
      status: "rejected",
      reasonCode: "guard.session.busy",
      message: "回收站正被另一窗口操作",
    });
    expect(harness.runtime.sessions.has(sessionId)).toBe(true);
  });

  it("a session without a chat directory cannot be deleted and never reaches the engine", async () => {
    const session = makeSession(harness.workspace, { sessionId: "sess-del-nodir" });
    harness.runtime.sessions.set(session.sessionId, session);

    const ack = await harness.send(
      harness.envelope({
        type: "deleteSession",
        sessionId: session.sessionId,
        commandId: "cmd-dnodir-1",
        payload: {},
        baseRevision: session.revision,
      }),
    );
    expect(ack).toMatchObject({ status: "rejected", reasonCode: "guard.session.busy" });
    expect(harness.engine.deleteChat).not.toHaveBeenCalled();
    expect(harness.runtime.sessions.has(session.sessionId)).toBe(true);
  });

  it("deleting from another workspace throws and keeps the session", async () => {
    const sessionId = await createDraftSession(harness, "sess-del-iso", "cmd-di-1");
    const foreignPath = join(harness.root, "foreign");
    const foreign = {
      workspacePath: foreignPath,
      workspaceIdentity: workspaceKeyOf({ workspacePath: foreignPath }),
    };
    const envelope = {
      ...harness.envelope({
        type: "deleteSession",
        sessionId,
        commandId: "cmd-diso-1",
        payload: {},
        baseRevision: sessionOf(sessionId).revision,
      }),
      workspace: {
        workspacePath: foreign.workspacePath,
        workspaceIdentity: foreign.workspaceIdentity,
        workspaceKey: foreign.workspaceIdentity,
      },
    } as Envelope;

    await expect(
      harness.service.sendConversationCommandV4({ ...foreign, envelope } as never),
    ).rejects.toThrow(/会话不存在/);
    expect(harness.engine.deleteChat).not.toHaveBeenCalled();
    expect(harness.runtime.sessions.has(sessionId)).toBe(true);
  });

  it("after deletion the session leaves recent lists and reads, while its receipt stays queryable", async () => {
    const sessionId = await createDraftSession(harness, "sess-del-after", "cmd-da-1");
    const session = sessionOf(sessionId);
    session.rows.push(userRow(1, "马上删除"));
    const before = await harness.service.listRecentChatSessions?.();
    expect(before?.[0]?.sessions.map((entry) => entry.sessionId)).toEqual([sessionId]);

    const deleted = await harness.send(
      harness.envelope({
        type: "deleteSession",
        sessionId,
        commandId: "cmd-da-del",
        payload: {},
        baseRevision: session.revision,
      }),
    );
    expect(deleted.status).toBe("accepted");

    expect(await harness.service.listRecentChatSessions?.()).toEqual([]);
    await expect(
      harness.service.subscribeConversationV4({
        workspacePath: harness.workspace.workspacePath,
        workspaceIdentity: harness.workspace.workspaceIdentity,
        sessionId,
      }),
    ).rejects.toThrow(/会话不存在/);
    await expect(
      harness.service.conversationRowsRangeV4({
        workspacePath: harness.workspace.workspacePath,
        workspaceIdentity: harness.workspace.workspaceIdentity,
        sessionId,
        limit: 5,
        residency: "resident-only",
      }),
    ).rejects.toThrow(/sessionNotResident/);
    await expect(
      harness.send(
        harness.envelope({
          type: "deleteSession",
          sessionId,
          commandId: "cmd-da-del-again",
          payload: {},
          baseRevision: 0,
        }),
      ),
    ).rejects.toThrow(/会话不存在/);

    const query = await harness.service.queryConversationCommandsV4({
      workspacePath: harness.workspace.workspacePath,
      workspaceIdentity: harness.workspace.workspaceIdentity,
      commands: [{ sessionId, commandId: "cmd-da-del" }],
    });
    expect(query.results[0]?.result).toMatchObject({ status: "accepted" });
  });
});

describe("aireq renameSession guards", () => {
  it("renameSession for a missing session throws instead of acking", async () => {
    const aireq = createHarness("aireq");
    try {
      await expect(
        aireq.send(
          aireq.envelope({
            type: "renameSession",
            sessionId: "sess-missing-rename",
            commandId: "cmd-amr-1",
            payload: { title: "不存在" },
          }),
        ),
      ).rejects.toThrow(/会话不存在/);
      expect(aireq.engine.rename).not.toHaveBeenCalled();
    } finally {
      aireq.cleanup();
    }
  });

  it("renameSession in chat mode is unsupported and never reaches the engine rename port", async () => {
    const sessionId = await createDraftSession(harness, "sess-chat-renamecmd", "cmd-crc-1");
    const ack = await harness.send(
      harness.envelope({
        type: "renameSession",
        sessionId,
        commandId: "cmd-crc-2",
        payload: { title: "不应生效" },
      }),
    );
    expect(ack).toMatchObject({
      status: "rejected",
      reasonCode: "fault.command.capabilityUnsupported",
    });
    expect(sessionOf(sessionId).meta.title).not.toBe("不应生效");
    expect(harness.engine.rename).not.toHaveBeenCalled();
  });

  it("a failed aireq rename (engine conflict) leaves the previous title intact", async () => {
    const aireq = createHarness("aireq");
    try {
      const session = makeSession(aireq.workspace, {
        sessionId: "sess-aireq-conflict",
        meta: { title: "原标题", titleSource: "generated" },
      });
      aireq.runtime.sessions.set(session.sessionId, session);
      aireq.engine.rename.mockRejectedValueOnce(new TuiChatConflict("原生日志被占用"));

      const ack = await aireq.send(
        aireq.envelope({
          type: "renameSession",
          sessionId: session.sessionId,
          commandId: "cmd-arc-1",
          payload: { title: "新标题" },
        }),
      );
      expect(ack).toMatchObject({
        status: "rejected",
        reasonCode: "guard.session.busy",
        message: "原生日志被占用",
      });
      expect(session.meta.title).toBe("原标题");
    } finally {
      aireq.cleanup();
    }
  });
});
