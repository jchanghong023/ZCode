import { expect, it } from "vitest";
import { businessRule } from "../../../packages/server/src/aireq/errors.js";
import type { AIReqNativeBridge } from "../../../packages/server/src/aireq/contract.js";
import { createTuiHarness } from "../server-history/harness.js";
import { createDraftSession, createHarness, makeSession } from "../server-native/helpers.js";

it("does not report a pending rename as committed and publishes just one receipt to its actor", async ({
  onTestFinished,
}) => {
  const harness = createHarness();
  onTestFinished(harness.cleanup);
  const sessionId = await createDraftSession(harness);
  const entered = Promise.withResolvers<void>();
  const finishRename = Promise.withResolvers<undefined>();
  harness.engine.rename.mockImplementationOnce(() => {
    entered.resolve();
    return finishRename.promise;
  });
  const commandId = "rename-pending";
  const envelope = harness.envelope({
    type: "sendText",
    sessionId,
    commandId,
    payload: { text: "/rename 新的可见标题" },
  });
  const key = { sessionId, commandId };
  const query = { ...harness.workspace, commands: [key] };
  const first = harness.send(envelope);
  await entered.promise;
  const retry = harness.send(envelope);
  try {
    await expect(harness.service.queryConversationCommandsV4(query)).resolves.toEqual({
      results: [{ key, result: "unknown" }],
    });
    expect(harness.runtime.sessions.get(sessionId)?.meta.title).toBe("");
  } finally {
    finishRename.resolve(undefined);
  }

  const ack = await first;
  await expect(retry).resolves.toEqual(ack);
  expect(ack).toMatchObject({
    status: "accepted",
    result: {
      type: "localCommand",
      name: "rename",
      output: "会话已重命名为「新的可见标题」。",
    },
  });
  expect(harness.engine.rename).toHaveBeenCalledOnce();
  expect(harness.runtime.sessions.get(sessionId)?.meta.title).toBe("新的可见标题");
  await expect(harness.service.queryConversationCommandsV4(query)).resolves.toEqual({
    results: [{ key, result: ack }],
  });
  harness.setActor("another-actor");
  await expect(harness.service.queryConversationCommandsV4(query)).resolves.toEqual({
    results: [{ key, result: "unknown" }],
  });
});

it("admits draft receipts via the discussion alias without exposing session receipts across that alias", async ({
  onTestFinished,
}) => {
  const harness = createTuiHarness();
  onTestFinished(harness.cleanup);
  const { standalone } = harness.service as unknown as {
    standalone: { discussionDirectory: () => string; actorKey: () => string };
  };
  standalone.discussionDirectory = () => harness.root;
  const sessionId = "discussion-draft";
  const draftKey = { sessionId: null, commandId: "create-discussion" };
  const draft = await harness.send(
    harness.envelope({
      type: "createSession",
      ...draftKey,
      payload: { sessionId },
    }),
  );
  expect(draft).toMatchObject({ status: "accepted", result: { type: "createSession", sessionId } });
  const sessionKey = { sessionId, commandId: "discussion-info" };
  const info = await harness.send(
    harness.envelope({
      type: "sendText",
      ...sessionKey,
      payload: { text: "/session info" },
    }),
  );
  expect(info).toMatchObject({ status: "accepted", result: { name: "session" } });

  const commands = [sessionKey, draftKey];
  const canonical = { workspacePath: harness.root, commands };
  await expect(harness.service.queryConversationCommandsV4(canonical)).resolves.toEqual({
    results: [
      { key: sessionKey, result: info },
      { key: draftKey, result: draft },
    ],
  });
  await expect(
    harness.service.queryConversationCommandsV4({ workspacePath: ".", commands }),
  ).resolves.toEqual({
    results: [
      { key: sessionKey, result: "unknown" },
      { key: draftKey, result: draft },
    ],
  });

  const originalActor = standalone.actorKey;
  standalone.actorKey = () => "different-discussion-participant";
  await expect(harness.service.queryConversationCommandsV4(canonical)).resolves.toEqual({
    results: [
      { key: sessionKey, result: "unknown" },
      { key: draftKey, result: "unknown" },
    ],
  });
  standalone.actorKey = originalActor;
  harness.runtime.sessions.delete(sessionId);
  await expect(harness.service.queryConversationCommandsV4(canonical)).resolves.toEqual({
    results: [
      { key: sessionKey, result: "unknown" },
      { key: draftKey, result: draft },
    ],
  });
});

it("rechecks the parent and native binding before disclosing a recorded subagent command decision", async ({
  onTestFinished,
}) => {
  const harness = createHarness("aireq");
  onTestFinished(harness.cleanup);
  const session = makeSession(harness.workspace);
  harness.runtime.sessions.set(session.sessionId, session);
  const { business } = harness.service as unknown as { business: AIReqNativeBridge };
  let readable = true;
  business.captureNativeReadPermission = () => () => readable;
  const key = { sessionId: session.sessionId, commandId: "subagent-team-command" };
  const rejected = await harness.service.sendConversationSubagentTextV4({
    ...harness.workspace,
    ...key,
    agentId: "child",
    text: "/team",
  });
  expect(rejected).toMatchObject({
    status: "rejected",
    reasonCode: "fault.command.unsupportedSlashCommand",
    message: "请在个人主会话使用 /team。",
  });
  const query = { ...harness.workspace, commands: [key] };
  await expect(harness.service.queryConversationCommandsV4(query)).resolves.toEqual({
    results: [{ key, result: rejected }],
  });

  readable = false;
  await expect(harness.service.queryConversationCommandsV4(query)).resolves.toEqual({
    results: [{ key, result: "unknown" }],
  });

  readable = true;
  business.getNativeBinding = () => {
    throw businessRule("工作流不再能访问此会话。");
  };
  await expect(harness.service.queryConversationCommandsV4(query)).resolves.toEqual({
    results: [{ key, result: "unknown" }],
  });

  const failure = new Error("Workflow store unavailable");
  business.getNativeBinding = () => {
    throw failure;
  };
  await expect(harness.service.queryConversationCommandsV4(query)).rejects.toBe(failure);
});

it("returns actionable slash usage and session information locally without writing to the conversation", async ({
  onTestFinished,
}) => {
  const harness = createHarness();
  onTestFinished(harness.cleanup);
  const sessionId = await createDraftSession(harness);
  const cases = [
    ["bad-session-arguments", "/session details", "用法：/session 或 /session info。"],
    ["multiline-rename", "/rename 第一行\n第二行", "用法：/rename <title>。"],
  ] as const;
  for (const [commandId, text, message] of cases) {
    const ack = await harness.send(
      harness.envelope({ type: "sendText", sessionId, commandId, payload: { text } }),
    );
    expect(ack).toMatchObject({
      status: "rejected",
      reasonCode: "fault.command.invalidArguments",
      message,
    });
  }
  const info = await harness.send(
    harness.envelope({
      type: "sendText",
      sessionId,
      commandId: "cmd-session-info-alias",
      payload: { text: "  /session\tinfo  " },
    }),
  );
  expect(info).toMatchObject({
    status: "accepted",
    result: {
      type: "localCommand",
      name: "session",
      output: `会话：未命名会话\n会话 ID：${sessionId}\n模型：test-model\n状态：draft`,
    },
  });
  await expect(
    harness.service.conversationRowsRangeV4({ ...harness.workspace, sessionId, limit: 10 }),
  ).resolves.toMatchObject({ rows: [], atRevision: 0 });
  expect(harness.engine.run).not.toHaveBeenCalled();
  expect(harness.engine.rename).not.toHaveBeenCalled();
});

it("requires an existing session for slash assistance rather than turning the command into a first chat message", async ({
  onTestFinished,
}) => {
  const harness = createHarness();
  onTestFinished(harness.cleanup);
  const sessionId = "sess-not-created";
  const commandId = "cmd-session-help-first-input";
  const ack = await harness.send(
    harness.envelope({
      type: "createSession",
      sessionId: null,
      commandId,
      payload: {
        sessionId,
        firstInput: { text: "/session info" },
      },
    }),
  );
  expect(ack).toMatchObject({
    status: "rejected",
    reasonCode: "guard.command.sessionRequired",
    message: "此命令需要已有会话。",
  });
  const key = { sessionId: null, commandId };
  await expect(
    harness.service.queryConversationCommandsV4({ ...harness.workspace, commands: [key] }),
  ).resolves.toEqual({ results: [{ key, result: ack }] });
  expect(harness.runtime.sessions.has(sessionId)).toBe(false);
  expect(harness.engine.run).not.toHaveBeenCalled();
});
