import { appendFile, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { setServiceLogWriter } from "@zcode/services/logger";
import {
  projectTranscript,
  TuiChatHistory,
  type OmpTuiMessage,
} from "../../../packages/server/src/production/tui-chat-history.js";
import { engineHarness } from "../server-engine/harness.js";

it("reconciles distinct plain and Skill submissions by their journal entry even when their displayed text repeats", async () => {
  const { engine, sdk, cwd, sessions, journal, open } = await engineHarness();
  const text = "/skill:review draft";
  const file = await journal(join(sessions, "review.jsonl"), { id: "review", cwd }, [
    { type: "message", id: "plain", message: { role: "user", content: text } },
  ]);
  const history = engine.tuiChatHistory();
  const [entry] = await history.list(1, 1);
  if (!entry) throw new Error("Expected the review history");
  const first = (await history.open({ file }, cwd, entry.sessionId, false))?.snapshot;
  if (!first) throw new Error("Expected the initial snapshot");

  const nativeEntries = [
    {
      type: "custom_message",
      id: "skill-web-entry",
      customType: "skill-prompt",
      attribution: "user",
      details: { prompt: text, webSkillInputId: "web-submission" },
    },
    {
      type: "custom_message",
      id: "skill-terminal-entry",
      customType: "skill-prompt",
      attribution: "user",
      details: { prompt: text },
    },
    {
      type: "message",
      id: "todo-call",
      message: {
        role: "assistant",
        content: [{ type: "toolCall", id: "plan", name: "todo" }],
        stopReason: "toolUse",
      },
    },
    {
      type: "message",
      id: "todo-result",
      message: {
        role: "toolResult",
        toolCallId: "plan",
        toolName: "todo",
        isError: false,
        details: { phases: [{ tasks: [{ content: "Read the draft", status: "in_progress" }] }] },
      },
    },
    {
      type: "message",
      id: "bad-todo",
      message: {
        role: "toolResult",
        toolCallId: "bad",
        toolName: "todo",
        isError: false,
        details: { phases: [{ tasks: [{ content: "Corrupt checkpoint", status: "invalid" }] }] },
      },
    },
  ];
  await appendFile(file, nativeEntries.map((record) => JSON.stringify(record)).join("\n") + "\n");
  const replay = new TuiChatHistory({
    ...sdk,
    SessionManager: {
      ...sdk.SessionManager,
      async open(...args) {
        const manager = await open(...args);
        return {
          ...manager,
          buildSessionContext(options) {
            const context = manager.buildSessionContext(options);
            const messages = manager.getBranchView().flatMap((record): OmpTuiMessage[] => {
              if (record.type === "message" && record.message) return [record.message];
              if (record.type === "custom_message")
                return [
                  {
                    role: "custom",
                    customType: record.customType,
                    attribution: record.attribution,
                    details: record.details as OmpTuiMessage["details"],
                  },
                ];
              return [];
            });
            return { ...context, messages, models: { default: "reviewer/small" } };
          },
        };
      },
    },
  });
  const rows = first.rows.map((row) =>
    row.kind === "userInput" ? { ...row, entityId: "stable-user-id" } : row,
  );
  const snapshot = (await replay.open(first.source, cwd, entry.sessionId, false, rows))?.snapshot;
  if (!snapshot) throw new Error("Expected a refreshed snapshot after the journal append");
  expect(
    snapshot.rows.filter((row) => row.kind === "userInput").map(({ text: draft }) => draft),
  ).toEqual([text, text, text]);
  expect(
    [...(snapshot.userEntryRows ?? [])].map(([id, index]) => [id, snapshot.rows[index]?.rowId]),
  ).toEqual([
    ["plain", 1],
    ["skill-web-entry", 3],
  ]);
  expect(snapshot.selection).toEqual({ providerId: "reviewer", modelId: "small" });
  expect(snapshot.plan).toEqual({
    items: [{ id: "0:0", content: "Read the draft", status: "inProgress" }],
    updatedAt: snapshot.lastActivityAt,
  });
});

it("keeps browsing readable projects within the caps and aggregates invalid journal locations without leaking paths", async () => {
  const { root, sessions, cwd, sdk, journal } = await engineHarness();
  const projectB = join(root, "project-b");
  const projectC = join(root, "project-c");
  const notDirectory = join(root, "regular-file");
  await Promise.all([mkdir(projectB), mkdir(projectC), writeFile(notDirectory, "not a directory")]);
  const path = await journal(join(sessions, "source.jsonl"), { id: "source", cwd });
  const outside = await journal(join(root, "outside.jsonl"), { id: "outside", cwd });
  const list = [
    ["relative", "relative-project", path],
    ["file-project", notDirectory, path],
    ["outside-one", cwd, outside],
    ["outside-two", cwd, outside],
    ["primary", cwd, path],
    ["older-primary", cwd, path],
    ["second", projectB, path],
    ["third-unselected", projectC, path],
  ] as const;
  const warnings: unknown[] = [];
  setServiceLogWriter((_level, _prefix, args) => {
    warnings.push(args[1]);
  });
  onTestFinished(() => setServiceLogWriter(undefined));
  const history = new TuiChatHistory({
    ...sdk,
    SessionManager: {
      ...sdk.SessionManager,
      async listAll() {
        return list.map(([id, cwd, path], index) => ({
          id,
          cwd,
          path,
          firstMessage: id,
          created: new Date(0),
          modified: new Date(100 - index),
        }));
      },
    },
  });
  expect((await history.list(2, 2)).map(({ nativeId }) => nativeId)).toEqual([
    "primary",
    "older-primary",
    "second",
  ]);
  expect((await history.list(3, 1)).map(({ nativeId }) => nativeId)).toEqual([
    "primary",
    "second",
    "third-unselected",
  ]);
  expect(warnings).toEqual(
    Array.from({ length: 2 }, () => ({
      operation: "list",
      stage: "resolve-session-file",
      error: { kind: "Error", reason: "session-file-outside-history-root" },
      count: 2,
    })),
  );
});

it("reports both the invalid header and failed release when a read handle cannot be closed after validation", async () => {
  const { sessions, cwd, sdk, journal, open } = await engineHarness();
  const file = await journal(join(sessions, "old.jsonl"), { id: "old" });
  const closeFailure = Object.assign(new Error("disk unavailable"), { code: "EIO" });
  const warnings: unknown[] = [];
  setServiceLogWriter((_level, _prefix, args) => {
    warnings.push(args[1]);
  });
  onTestFinished(() => setServiceLogWriter(undefined));
  const history = new TuiChatHistory({
    ...sdk,
    SessionManager: {
      ...sdk.SessionManager,
      async open(...args) {
        const manager = await open(...args);
        return {
          ...manager,
          async close() {
            await manager.close();
            throw closeFailure;
          },
        };
      },
    },
  });
  await expect(history.open({ file, nativeId: "old" }, cwd, "web-old", false)).rejects.toBe(
    closeFailure,
  );
  expect(warnings).toMatchObject([
    {
      operation: "open",
      stage: "validate-session",
      error: { reason: "session-header-or-directory-mismatch" },
    },
    { operation: "open", stage: "close-session", error: { code: "EIO" } },
  ]);
});

it("places a child session's untimestamped local settings output at the previous activity or journal opening time", () => {
  const local: OmpTuiMessage = {
    role: "custom",
    customType: "slash-command-output",
    display: true,
    excludeFromContext: true,
    content: "Session: internal-id\nTitle: private title\nCWD: private project\nFast tier: off",
  };
  const { rows } = projectTranscript(
    [
      local,
      { role: "user", timestamp: 200, content: "Confirm the review scope" },
      { role: "assistant", timestamp: 280, stopReason: "stop" },
      local,
    ],
    100,
    { childTranscript: true },
  );
  expect(
    rows
      .filter((row) => row.kind === "turnHeader")
      .map(({ executionKind, startedAt, endedAt, state }) => [
        executionKind,
        startedAt,
        endedAt,
        state,
      ]),
  ).toEqual([
    ["controlOnly", 100, 100, "completedSuccess"],
    ["agent", 200, 280, "completedSuccess"],
    ["controlOnly", 280, 280, "completedSuccess"],
  ]);
  expect(
    rows
      .filter((row) => row.kind === "assistantText")
      .map(({ text, createdAt }) => [text, createdAt]),
  ).toEqual([
    ["Fast tier: off", 100],
    ["Fast tier: off", 280],
  ]);
});
