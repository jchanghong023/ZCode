import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "bun:test";
import type { SubagentRow } from "@zcode/shared/zcode-protocol-v4";
import { SessionRuntime } from "../../../packages/server/src/native/runtime.js";
import { NativeZCodeAgentService } from "../../../packages/server/src/native/zcodeAgent.js";
import { NativeStorage } from "../../../packages/server/src/production/native-storage.js";
import { engineHarness } from "../server-engine/harness.js";
import { makeSession } from "../server-native/helpers.js";

const unavailable = "fault.conversation.subagentUnavailable";

async function fixture() {
  const h = await engineHarness();
  const target = { workspacePath: h.cwd, sessionId: "parent-session" };
  const turnId = "turn-with-child";
  const callId = "inspect-call";
  const worker = "inspector";
  const rootId = "native-parent";
  const row: SubagentRow = {
    kind: "subagent",
    rowId: 1,
    createdAt: 1_700_000_000_000,
    createdAtSeq: 1,
    turnId,
    subagentType: "复核员",
    summaryText: "复核",
    status: "success",
    agentId: worker,
    parentToolCallId: callId,
  };
  const parent = makeSession(target, {
    sessionId: target.sessionId,
    chatDirectory: h.cwd,
    rows: [row],
    phase: "completedSuccess",
    revision: 8,
    seq: 8,
  });
  new NativeStorage(h.store, "discussion").saveSession(parent);
  const options = { actorKey: () => "operator", discussionDirectory: () => h.cwd };
  const connect = () =>
    new NativeZCodeAgentService(new SessionRuntime(), undefined, options, {
      engine: h.engine,
      store: h.store,
    });
  const service = connect();
  const [assignment] = await service.listConversationSubagentsV4(target);
  if (!assignment) throw new Error("Missing persisted child assignment");
  const agentId = assignment.id;
  const range = { ...target, agentId, limit: 1 };
  const submission = { ...target, agentId, commandId: "insert-note", text: "请补充结论" };
  async function writeJournals() {
    const journalName = "parent.jsonl";
    const directory = join(h.store.root, "omp-sessions", "discussion");
    const file = await h.journal(join(directory, journalName), { cwd: h.cwd, id: rootId }, [
      {
        type: "message",
        id: "parent-message",
        message: { role: "user", content: "父会话私有正文" },
      },
    ]);
    const child = await h.journal(
      join(directory, "parent", `${worker}.jsonl`),
      {
        cwd: h.cwd,
        id: "native-child",
        parentSession: rootId,
      },
      [
        { type: "session_init", id: "assigned-call", parentToolCallId: callId },
        { type: "message", id: "child-task", message: { role: "user", content: "核对材料" } },
        {
          type: "message",
          id: "child-message",
          message: { role: "assistant", content: "已归档的子对话结论" },
        },
      ],
    );
    h.store.set("omp-turn-journal:" + JSON.stringify(["chat", target.sessionId, turnId]), {
      file: journalName,
      nativeId: rootId,
    });
    return () => Promise.all([readFile(file, "utf8"), readFile(child, "utf8")]);
  }
  async function receipt(connection = service, commandId = submission.commandId) {
    const { results } = await connection.queryConversationCommandsV4({
      ...target,
      commands: [{ sessionId: target.sessionId, commandId }],
    });
    return results[0]?.result;
  }
  return { ...h, target, service, connect, range, submission, receipt, writeJournals };
}

it("keeps an assignment with no journal read-only, then opens only its bound child without changing the old decision", async () => {
  const { service, connect, range, submission, receipt, writeJournals } = await fixture();
  await expect(service.conversationSubagentRowsRangeV4(range)).resolves.toBeNull();
  const rejected = await service.sendConversationSubagentTextV4(submission);
  expect(rejected).toMatchObject({
    status: "rejected",
    reasonCode: unavailable,
    revisionAtDecision: 8,
  });

  const readLogs = await writeJournals();
  const original = await readLogs();
  const reopened = connect();
  await expect(reopened.conversationSubagentRowsRangeV4(range)).resolves.toMatchObject({
    rows: [{ kind: "assistantText", text: "已归档的子对话结论" }],
  });
  await expect(receipt(reopened)).resolves.toEqual(rejected);
  await expect(reopened.sendConversationSubagentTextV4(submission)).resolves.toEqual(rejected);
  await expect(
    reopened.sendConversationSubagentTextV4({ ...submission, text: "替换正文" }),
  ).rejects.toThrow(/不能用于不同输入/);
  expect(await readLogs()).toEqual(original);
});

it("releases a pending child decision after the receipt store rejects its first write", async () => {
  const { service, store, submission, connect, receipt, writeJournals } = await fixture();
  const readLogs = await writeJournals();
  const original = await readLogs();
  store.db.exec(`CREATE TEMP TRIGGER unavailable_child_receipt BEFORE INSERT ON records
    WHEN NEW.name LIKE 'native:discussion:receipt:%'
    BEGIN SELECT RAISE(ABORT, 'child receipt store unavailable'); END;`);
  try {
    const [first, different, duplicate] = await Promise.allSettled([
      service.sendConversationSubagentTextV4(submission),
      service.sendConversationSubagentTextV4({ ...submission, text: "不同正文" }),
      service.sendConversationSubagentTextV4(submission),
    ]);
    expect(first).toMatchObject({
      status: "rejected",
      reason: { message: "child receipt store unavailable" },
    });
    expect(different).toMatchObject({
      status: "rejected",
      reason: { message: expect.stringMatching(/不能用于不同输入/) },
    });
    expect(duplicate).toEqual(first);
    await expect(receipt()).resolves.toBe("unknown");
  } finally {
    store.db.exec("DROP TRIGGER unavailable_child_receipt");
  }

  const rejected = await service.sendConversationSubagentTextV4(submission);
  expect(rejected).toMatchObject({
    status: "rejected",
    reasonCode: unavailable,
    revisionAtDecision: 8,
  });
  const reopened = connect();
  await expect(receipt(reopened)).resolves.toEqual(rejected);
  await expect(reopened.sendConversationSubagentTextV4(submission)).resolves.toEqual(rejected);
  expect(await readLogs()).toEqual(original);
});

it("does not recycle a possibly admitted command if its final decision cannot be saved", async () => {
  const { service, store, submission, connect, receipt, writeJournals } = await fixture();
  const readLogs = await writeJournals();
  const original = await readLogs();
  store.db.exec(`CREATE TEMP TRIGGER unavailable_child_decision BEFORE UPDATE ON records
    WHEN NEW.name LIKE 'native:discussion:receipt:%'
    BEGIN SELECT RAISE(ABORT, 'final child receipt unavailable'); END;`);
  try {
    await expect(service.sendConversationSubagentTextV4(submission)).rejects.toThrow(
      "final child receipt unavailable",
    );
    await expect(receipt()).resolves.toBe("unknown");
  } finally {
    store.db.exec("DROP TRIGGER unavailable_child_decision");
  }

  const reopened = connect();
  await expect(reopened.sendConversationSubagentTextV4(submission)).resolves.toMatchObject({
    status: "failed",
    reasonCode: "fault.command.queryUnavailable",
    revisionAtDecision: 8,
  });
  await expect(
    reopened.sendConversationSubagentTextV4({ ...submission, text: "尝试覆盖原消息" }),
  ).rejects.toThrow(/不能用于不同输入/);
  await expect(receipt(reopened)).resolves.toBe("unknown");
  const fresh = { ...submission, commandId: "different-command" };
  const rejected = await reopened.sendConversationSubagentTextV4(fresh);
  expect(rejected).toMatchObject({ status: "rejected", reasonCode: unavailable });
  await expect(receipt(reopened, fresh.commandId)).resolves.toEqual(rejected);
  expect(await readLogs()).toEqual(original);
});
