import { describe, expect, it } from "bun:test";
import { readToolResultDisplay } from "../../../packages/ui/src/ToolCallBlocks/toolResultDisplay.js";

describe("readToolResultDisplay local kinds", () => {
  it("local_agent_message: success/failed, optional error/message, rejects blanks-wrong-types and bad status", () => {
    expect(
      readToolResultDisplay({
        display: { kind: "local_agent_message", status: "success", message: "hi" },
      }),
    ).toEqual({ kind: "local_agent_message", status: "success", message: "hi" });
    expect(
      readToolResultDisplay({
        display: { kind: "local_agent_message", status: "failed", error: "boom", message: "shown" },
      }),
    ).toEqual({ kind: "local_agent_message", status: "failed", error: "boom", message: "shown" });
    // whitespace-only present field: readOptionalString returns null -> whole display rejected
    expect(
      readToolResultDisplay({
        display: { kind: "local_agent_message", status: "failed", error: "boom", message: "   " },
      }),
    ).toBeUndefined();
    expect(
      readToolResultDisplay({ display: { kind: "local_agent_message", status: "running" } }),
    ).toBeUndefined();
    expect(
      readToolResultDisplay({
        display: { kind: "local_agent_message", status: "success", error: 42 },
      }),
    ).toBeUndefined();
    // Present-but-empty error is treated like whitespace-only: rejected.
    expect(
      readToolResultDisplay({
        display: { kind: "local_agent_message", status: "success", error: "" },
      }),
    ).toBeUndefined();
  });

  it("task_stop: requires taskId/taskType/message, optional command/truncated booleans validated", () => {
    const base = { kind: "task_stop", taskId: "t1", taskType: "agent", message: "stopped" };
    expect(readToolResultDisplay({ display: base })).toEqual<typeof base>(base);
    expect(
      readToolResultDisplay({ display: { ...base, command: "do x", truncated: true } }),
    ).toMatchObject({ command: "do x", truncated: true });
    expect(readToolResultDisplay({ display: { ...base, taskId: " " } })).toBeUndefined();
    expect(readToolResultDisplay({ display: { ...base, message: "" } })).toBeUndefined();
    expect(readToolResultDisplay({ display: { ...base, command: 5 } })).toBeUndefined();
    expect(readToolResultDisplay({ display: { ...base, truncated: "yes" } })).toBeUndefined();
    const { taskType: _drop, ...noType } = base;
    expect(readToolResultDisplay({ display: noType })).toBeUndefined();
  });

  it("task_output: retrievalStatus enum, taskStatus <=64, output <=2000, truncated only true", () => {
    const base = { kind: "task_output", retrievalStatus: "success" as const };
    expect(readToolResultDisplay({ display: base })).toEqual<typeof base>(base);
    expect(
      readToolResultDisplay({
        display: {
          ...base,
          retrievalStatus: "not_ready",
          taskStatus: "running",
          output: "partial",
          truncated: true,
        },
      }),
    ).toMatchObject({ retrievalStatus: "not_ready", truncated: true });
    expect(
      readToolResultDisplay({ display: { ...base, retrievalStatus: "done" } }),
    ).toBeUndefined();
    expect(
      readToolResultDisplay({ display: { ...base, taskStatus: "x".repeat(65) } }),
    ).toBeUndefined();
    expect(
      readToolResultDisplay({ display: { ...base, taskStatus: "x".repeat(64) } }),
    ).toBeDefined();
    expect(
      readToolResultDisplay({ display: { ...base, output: "x".repeat(2001) } }),
    ).toBeUndefined();
    expect(readToolResultDisplay({ display: { ...base, output: "x".repeat(2000) } })).toBeDefined();
    expect(readToolResultDisplay({ display: { ...base, truncated: false } })).toBeUndefined();
    expect(readToolResultDisplay({ display: { ...base, output: 1 } })).toBeUndefined();
  });

  it("respond_to_coordinator: only success/failed", () => {
    expect(
      readToolResultDisplay({ display: { kind: "respond_to_coordinator", status: "success" } }),
    ).toEqual({
      kind: "respond_to_coordinator",
      status: "success",
    });
    expect(
      readToolResultDisplay({ display: { kind: "respond_to_coordinator", status: "pending" } }),
    ).toBeUndefined();
  });
});

describe("readToolResultDisplay candidate precedence and workflow kinds", () => {
  it("searches result, raw, metadata, rawOutput, output in that order; first valid wins", () => {
    const good = { kind: "respond_to_coordinator", status: "failed" as const };
    expect(readToolResultDisplay({ result: { display: good }, display: { kind: "nope" } })).toEqual<typeof good>(
      good,
    );
    // invalid result.display falls through to later candidates
    expect(
      readToolResultDisplay({
        result: { display: { kind: "respond_to_coordinator", status: "pending" } },
        output: { display: good },
      }),
    ).toEqual<typeof good>(good);
    expect(readToolResultDisplay({ metadata: { display: good } })).toEqual<typeof good>(good);
    expect(readToolResultDisplay({ rawOutput: { display: good } })).toEqual<typeof good>(good);
    expect(readToolResultDisplay("string")).toBeUndefined();
    expect(readToolResultDisplay(null)).toBeUndefined();
    expect(readToolResultDisplay({ display: "not-record" })).toBeUndefined();
    expect(readToolResultDisplay({ display: { kind: "unknown_kind" } })).toBeUndefined();
  });

  it("workflow display kinds are schema-validated (strict): valid shapes pass, extra/missing fields rejected", () => {
    const listModels = {
      kind: "list_models",
      current: "p/m1",
      models: [
        { id: "p/m1", providerId: "p", modelId: "m1", reasoningLevels: ["high"] },
        { id: "p/m2", providerId: "p", modelId: "m2", reasoningLevels: [] },
      ],
    };
    expect(readToolResultDisplay({ display: listModels })).toEqual<typeof listModels>(listModels);
    expect(readToolResultDisplay({ display: { ...listModels, surprise: 1 } })).toBeUndefined();
    expect(
      readToolResultDisplay({
        display: {
          kind: "list_models",
          models: [{ id: "x", providerId: "p", reasoningLevels: [] }],
        },
      }),
    ).toBeUndefined();

    expect(
      readToolResultDisplay({ display: { kind: "resume_workflow_run", runId: "r-1" } }),
    ).toEqual({
      kind: "resume_workflow_run",
      runId: "r-1",
    });
    expect(
      readToolResultDisplay({ display: { kind: "resume_workflow_run", runId: "" } }),
    ).toBeUndefined();
    expect(readToolResultDisplay({ display: { kind: "list_workflow_runs", runs: [] } })).toEqual({
      kind: "list_workflow_runs",
      runs: [],
    });
    expect(
      readToolResultDisplay({
        display: {
          kind: "saved_workflow_list",
          workflows: [{ name: "w", scope: "user", path: "/w.ts", argNames: ["a"] }],
        },
      }),
    ).toMatchObject({ kind: "saved_workflow_list" });
  });

  it("eval_workflow_snippet display via schema: complete shape passes, malformed shapes rejected", () => {
    const snippet = {
      kind: "eval_workflow_snippet",
      ok: true,
      diagnostics: [],
      logs: ["hello"],
      response: "done",
      durationMs: 12,
    };
    expect(readToolResultDisplay({ display: snippet })).toEqual<typeof snippet>(snippet);
    expect(readToolResultDisplay({ display: { kind: "eval_workflow_snippet" } })).toBeUndefined();
    expect(readToolResultDisplay({ display: { ...snippet, ok: "yes" } })).toBeUndefined();
    expect(readToolResultDisplay({ display: { ...snippet, durationMs: -1 } })).toBeUndefined();
    expect(
      readToolResultDisplay({ display: { ...snippet, response: "x".repeat(4001) } }),
    ).toBeUndefined();
  });
});
