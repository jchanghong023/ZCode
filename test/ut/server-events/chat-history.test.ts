import { expect, it } from "bun:test";
import { projectTranscript } from "../../../packages/server/src/production/omp-transcript.js";
import type { OmpTranscriptMessage } from "../../../packages/server/src/production/omp-transcript-tools.js";

it("places a child session's untimestamped local settings output at the previous activity or journal opening time", () => {
  const local: OmpTranscriptMessage = {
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
