import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "bun:test";
import type { SubagentRow } from "@zcode/shared/zcode-protocol-v4";
import { SessionRuntime } from "../../../packages/server/src/native/runtime.js";
import { NativeZCodeAgentService } from "../../../packages/server/src/native/zcodeAgent.js";
import { NativeStorage } from "../../../packages/server/src/production/native-storage.js";
import { engineHarness } from "../server-engine/harness.js";
import { makeSession } from "../server-native/helpers.js";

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
  const storage = new NativeStorage(h.store, "discussion");
  storage.saveSession(parent);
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
  const commandId = "retired-child-command";
  storage.saveReceipt(
    JSON.stringify(["operator", h.cwd, parent.workspaceKey, target.sessionId, commandId]),
    { digest: "subagent:old", ack: { commandId, status: "accepted", revisionAtDecision: 8 } },
  );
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
  return { target, commandId, service, connect, range, writeJournals };
}

it("opens archived child history without reviving a retired child command receipt", async () => {
  const { target, commandId, service, connect, range, writeJournals } = await fixture();
  await expect(service.conversationSubagentRowsRangeV4(range)).resolves.toBeNull();

  const readLogs = await writeJournals();
  const original = await readLogs();
  const reopened = connect();
  await expect(reopened.conversationSubagentRowsRangeV4(range)).resolves.toMatchObject({
    rows: [{ kind: "assistantText", text: "已归档的子对话结论" }],
  });
  const key = { sessionId: target.sessionId, commandId };
  await expect(
    reopened.queryConversationCommandsV4({ ...target, commands: [key] }),
  ).resolves.toEqual({ results: [{ key, result: "unknown" }] });
  expect(await readLogs()).toEqual(original);
});

