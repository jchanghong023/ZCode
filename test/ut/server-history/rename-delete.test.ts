import { describe, expect, it, onTestFinished } from "bun:test";
import { OmpJournalBusy } from "../../../packages/server/src/production/omp-journal.js";
import {
  createDraftSession,
  createHarness,
  makeSession,
  type Harness,
} from "../server-native/helpers.js";

let harness: Harness;

function useChatHarness() {
  harness = createHarness("chat");
  onTestFinished(harness.cleanup);
}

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
  it("rejects invalid slash renames and accepts a trimmed single-line title", async () => {
    useChatHarness();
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

    const ack = await slashRename(sessionId, "cmd-rt-2", "/rename   两边空格标题  ");
    expect(ack).toMatchObject({
      status: "accepted",
      result: { type: "localCommand", name: "rename", output: "会话已重命名为「两边空格标题」。" },
    });
    expect(sessionOf(sessionId).meta).toEqual({ title: "两边空格标题", titleSource: "custom" });
  });
});

describe("rename engine failures", () => {
  it("an OMP journal conflict is a remembered busy rejection and does not rename", async () => {
    useChatHarness();
    const sessionId = await createDraftSession(harness, "sess-rename-conflict", "cmd-rc-1");
    harness.engine.rename.mockRejectedValueOnce(new OmpJournalBusy("原生日志正在使用"));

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
      message: "原生日志正在使用",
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
    useChatHarness();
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

describe("aireq renameSession guards", () => {
  it("renameSession in free discussion is unsupported and never reaches the engine rename port", async () => {
    useChatHarness();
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

  it("rejects a missing aireq session or a rename conflict without changing its title", async () => {
    const aireq = createHarness("aireq");
    onTestFinished(aireq.cleanup);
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

    const session = makeSession(aireq.workspace, {
      sessionId: "sess-aireq-conflict",
      meta: { title: "原标题", titleSource: "generated" },
    });
    aireq.runtime.sessions.set(session.sessionId, session);
    aireq.engine.rename.mockRejectedValueOnce(new OmpJournalBusy("原生日志被占用"));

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
  });
});
