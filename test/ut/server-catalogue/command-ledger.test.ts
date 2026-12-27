import { onTestFinished, expect, it } from "bun:test";
import { createDraftSession, createHarness } from "../server-native/helpers.js";

it("does not report a pending rename as committed and publishes just one receipt to its actor", async () => {
  const harness = createHarness("aireq");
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
    type: "renameSession",
    sessionId,
    commandId,
    payload: { title: "新的可见标题" },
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
  expect(ack.status).toBe("accepted");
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

it("admits draft receipts via the discussion alias without exposing session receipts across that alias", async () => {
  const harness = createHarness();
  onTestFinished(harness.cleanup);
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
  expect(info).toMatchObject({
    status: "rejected",
    reasonCode: "fault.command.unsupportedSlashCommand",
  });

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

  harness.setActor("different-discussion-participant");
  await expect(harness.service.queryConversationCommandsV4(canonical)).resolves.toEqual({
    results: [
      { key: sessionKey, result: "unknown" },
      { key: draftKey, result: "unknown" },
    ],
  });
  harness.setActor("actor-1");
  harness.runtime.sessions.delete(sessionId);
  await expect(harness.service.queryConversationCommandsV4(canonical)).resolves.toEqual({
    results: [
      { key: sessionKey, result: "unknown" },
      { key: draftKey, result: draft },
    ],
  });
});

it("rejects non-skill slash commands without writing to either conversation type", async () => {
  for (const mode of ["chat", "aireq"] as const) {
    const harness = createHarness(mode);
    onTestFinished(harness.cleanup);
    const sessionId = await createDraftSession(harness);
    for (const [commandId, text] of [
      ["unsupported-team", " /team "],
      ["unsupported-session", "  /session\tinfo  "],
      ["unsupported-rename", "/rename 新标题"],
    ] as const) {
      const ack = await harness.send(
        harness.envelope({ type: "sendText", sessionId, commandId, payload: { text } }),
      );
      expect(ack).toMatchObject({
        status: "rejected",
        reasonCode: "fault.command.unsupportedSlashCommand",
      });
    }
    await expect(
      harness.service.conversationRowsRangeV4({ ...harness.workspace, sessionId, limit: 10 }),
    ).resolves.toMatchObject({ rows: [], atRevision: 0 });
    expect(harness.engine.run).not.toHaveBeenCalled();
    expect(harness.engine.rename).not.toHaveBeenCalled();
  }
});

it("rejects a non-skill slash command as first input without creating a session", async () => {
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
    reasonCode: "fault.command.unsupportedSlashCommand",
  });
  const key = { sessionId: null, commandId };
  await expect(
    harness.service.queryConversationCommandsV4({ ...harness.workspace, commands: [key] }),
  ).resolves.toEqual({ results: [{ key, result: ack }] });
  expect(harness.runtime.sessions.has(sessionId)).toBe(false);
  expect(harness.engine.run).not.toHaveBeenCalled();
});
