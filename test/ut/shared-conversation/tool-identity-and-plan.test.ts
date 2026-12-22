import { describe, expect, it } from "bun:test";
import {
  getZCodeToolFamilyForName,
  isZCodeFileContentWriteToolName,
  normalizeZCodeToolName,
} from "../../../packages/shared/src/tool-identity.js";
import {
  getCompactToolCallStatusMessageId,
  isCompactToolCallRunningState,
} from "../../../packages/shared/src/tool-call-summary.js";
import {
  extractPlanStepsFromToolInput,
  extractPlanStepsFromToolOutput,
  isTodoPlanToolName,
} from "../../../packages/shared/src/tool-plan-adapter.js";

describe("normalizeZCodeToolName", () => {
  it("canonicalises casing and surrounding whitespace", () => {
    expect(normalizeZCodeToolName("read")).toBe("Read");
    expect(normalizeZCodeToolName("  WRITE ")).toBe("Write");
    expect(normalizeZCodeToolName("websearch")).toBe("WebSearch");
    expect(normalizeZCodeToolName("WEB_SEARCH")).toBe("web_search");
    expect(normalizeZCodeToolName("Submit_Result")).toBe("submit_result");
    expect(normalizeZCodeToolName("mcp__NODE_REPL__JS")).toBe("mcp__node_repl__js");
  });

  it("returns null for empty and unknown names", () => {
    expect(normalizeZCodeToolName(null)).toBeNull();
    expect(normalizeZCodeToolName(undefined)).toBeNull();
    expect(normalizeZCodeToolName("")).toBeNull();
    expect(normalizeZCodeToolName("   ")).toBeNull();
    expect(normalizeZCodeToolName("ReadFile")).toBeNull();
    expect(normalizeZCodeToolName("mcp__other__tool")).toBeNull();
  });
});

describe("getZCodeToolFamilyForName", () => {
  it.each([
    ["Read", "file-read"],
    ["Write", "file-write"],
    ["Edit", "file-write"],
    ["ApplyPatch", "file-write"],
    ["Bash", "shell"],
    ["Glob", "search"],
    ["Grep", "search"],
    ["WebSearch", "search"],
    ["web_search", "search"],
    ["WebFetch", "web-fetch"],
    ["TodoRead", "todo"],
    ["TodoWrite", "todo"],
    ["GoalRead", "goal"],
    ["ReadSessionContext", "session-context"],
    ["AskUserQuestion", "ask-user-question"],
    ["SendMessage", "message"],
    ["RespondToCoordinator", "message"],
    ["TaskOutput", "task-control"],
    ["TaskStop", "task-control"],
    ["js", "node-repl"],
    ["js_reset", "node-repl"],
    ["mcp__node_repl__js_reset", "node-repl"],
    ["mcp__node_repl__js_add_node_module_dir", "node-repl"],
    ["Agent", "agent"],
    ["Task", "agent"],
    ["Skill", "skill"],
    ["CreateWorkflow", "workflow"],
    ["AmendWorkflow", "workflow"],
    ["FillWorkflowHole", "workflow"],
    ["submit_result", "workflow"],
  ] as const)("maps %s to the %s family", (name, family) => {
    expect(getZCodeToolFamilyForName(name)).toBe(family);
    expect(getZCodeToolFamilyForName(name.toLowerCase())).toBe(family);
  });

  it("returns null for unknown tools", () => {
    expect(getZCodeToolFamilyForName("UnknownTool")).toBeNull();
    expect(getZCodeToolFamilyForName(undefined)).toBeNull();
  });
});

describe("isZCodeFileContentWriteToolName", () => {
  it("only the Write tool qualifies, case-insensitively", () => {
    expect(isZCodeFileContentWriteToolName("Write")).toBe(true);
    expect(isZCodeFileContentWriteToolName("write")).toBe(true);
    expect(isZCodeFileContentWriteToolName("Edit")).toBe(false);
    expect(isZCodeFileContentWriteToolName("ApplyPatch")).toBe(false);
    expect(isZCodeFileContentWriteToolName(null)).toBe(false);
  });
});

describe("compact tool call states", () => {
  it("only streaming and input-available count as running", () => {
    expect(isCompactToolCallRunningState("input-streaming")).toBe(true);
    expect(isCompactToolCallRunningState("input-available")).toBe(true);
    expect(isCompactToolCallRunningState("output-available")).toBe(false);
    expect(isCompactToolCallRunningState("output-error")).toBe(false);
    expect(isCompactToolCallRunningState("output-denied")).toBe(false);
    expect(isCompactToolCallRunningState("something-else")).toBe(false);
    expect(isCompactToolCallRunningState("")).toBe(false);
  });

  it("maps each state to its status message id", () => {
    expect(getCompactToolCallStatusMessageId("input-streaming")).toBe(
      "chat.toolCall.status.pending",
    );
    expect(getCompactToolCallStatusMessageId("input-available")).toBe(
      "chat.toolCall.status.running",
    );
    expect(getCompactToolCallStatusMessageId("output-available")).toBe(
      "chat.toolCall.status.completed",
    );
    expect(getCompactToolCallStatusMessageId("output-error")).toBe("chat.toolCall.status.failed");
    expect(getCompactToolCallStatusMessageId("output-denied")).toBe("chat.toolCall.status.denied");
  });

  it("a raw stopped status overrides any state", () => {
    expect(getCompactToolCallStatusMessageId("output-available", "stopped")).toBe(
      "chat.toolCall.status.stopped",
    );
    expect(getCompactToolCallStatusMessageId("unknown", "stopped")).toBe(
      "chat.toolCall.status.stopped",
    );
  });

  it("unknown states fall back to pending, and stopped matching is exact", () => {
    expect(getCompactToolCallStatusMessageId("mystery")).toBe("chat.toolCall.status.pending");
    expect(getCompactToolCallStatusMessageId("")).toBe("chat.toolCall.status.pending");
    expect(getCompactToolCallStatusMessageId("output-error", "Stopped")).toBe(
      "chat.toolCall.status.failed",
    );
  });
});

describe("isTodoPlanToolName", () => {
  it.each([
    "TodoWrite",
    "TodoRead",
    "todo_write",
    "todo-read",
    "update_plan",
    "update-plan",
    "Update Plan",
    "mcp__x__TodoWrite",
    "  TodoWrite  ",
  ])("%j is a todo/plan tool", (name) => {
    expect(isTodoPlanToolName(name)).toBe(true);
  });

  it.each(["Todo", "Todos", "TodoWriteExtra", "xTodoWrite", "WriteTodo", "Read", "", "plan"])(
    "%j is not a todo/plan tool",
    (name) => {
      expect(isTodoPlanToolName(name)).toBe(false);
    },
  );

  it("rejects null and undefined", () => {
    expect(isTodoPlanToolName(null)).toBe(false);
    expect(isTodoPlanToolName(undefined)).toBe(false);
  });
});

describe("extractPlanStepsFromToolInput", () => {
  const todo = { title: "TodoWrite" };

  it("returns null when the tool fingerprint is not a todo/plan tool", () => {
    expect(
      extractPlanStepsFromToolInput({
        title: "Write",
        input: { todos: [{ content: "ship it", status: "pending" }] },
      }),
    ).toBeNull();
    expect(extractPlanStepsFromToolInput({ input: { todos: ["a"] } })).toBeNull();
  });

  it("matches on kind when the title does not", () => {
    expect(
      extractPlanStepsFromToolInput({
        title: "tool",
        kind: "update_plan",
        input: { steps: ["first", "second"] },
      }),
    ).toEqual([
      { id: "first", title: "first", status: "in_progress" },
      { id: "second", title: "second", status: "pending" },
    ]);
  });

  it("parses record steps, preferring content over the other title fields", () => {
    expect(
      extractPlanStepsFromToolInput({
        ...todo,
        input: {
          todos: [
            { id: " 1 ", content: "Write tests", status: "completed" },
            { step: "Run suite", status: "in-progress" },
            { title: "Ship", status: "PENDING" },
            { text: "Announce", status: "pending" },
            { activeForm: "Celebrating", status: "pending" },
          ],
        },
      }),
    ).toEqual([
      { id: "1", title: "Write tests", status: "completed" },
      { id: "Run suite", title: "Run suite", status: "in_progress" },
      { id: "Ship", title: "Ship", status: "pending" },
      { id: "Announce", title: "Announce", status: "pending" },
      { id: "Celebrating", title: "Celebrating", status: "pending" },
    ]);
  });

  it("prefers the todos collection, then plan, steps, items", () => {
    const input = {
      items: ["from-items"],
      steps: ["from-steps"],
      plan: ["from-plan"],
      todos: ["from-todos"],
    };
    expect(extractPlanStepsFromToolInput({ ...todo, input })?.[0]?.title).toBe("from-todos");
    const { todos: _todos, ...withoutTodos } = input;
    expect(extractPlanStepsFromToolInput({ ...todo, input: withoutTodos })?.[0]?.title).toBe(
      "from-plan",
    );
  });

  it("accepts a JSON-string input", () => {
    expect(
      extractPlanStepsFromToolInput({
        ...todo,
        input: JSON.stringify({ todos: [{ content: "a", status: "pending" }] }),
      }),
    ).toEqual([{ id: "a", title: "a", status: "pending" }]);
  });

  it("rejects the whole extraction when any step is unusable", () => {
    // Missing status on one record step.
    expect(
      extractPlanStepsFromToolInput({
        ...todo,
        input: { todos: [{ content: "ok", status: "pending" }, { content: "no-status" }] },
      }),
    ).toBeNull();
    // Unknown status.
    expect(
      extractPlanStepsFromToolInput({
        ...todo,
        input: { todos: [{ content: "ok", status: "blocked" }] },
      }),
    ).toBeNull();
    // Blank string step and non-record step.
    expect(extractPlanStepsFromToolInput({ ...todo, input: { todos: ["ok", "  "] } })).toBeNull();
    expect(extractPlanStepsFromToolInput({ ...todo, input: { todos: ["ok", 42] } })).toBeNull();
  });

  it("returns null for empty collections and non-plan shapes", () => {
    expect(extractPlanStepsFromToolInput({ ...todo, input: { todos: [] } })).toBeNull();
    expect(extractPlanStepsFromToolInput({ ...todo, input: { other: ["a"] } })).toBeNull();
    expect(extractPlanStepsFromToolInput({ ...todo, input: "{broken json" })).toBeNull();
    expect(extractPlanStepsFromToolInput({ ...todo, input: 42 })).toBeNull();
    expect(extractPlanStepsFromToolInput({ ...todo, input: null })).toBeNull();
    expect(extractPlanStepsFromToolInput({ ...todo, input: ["a", "b"] })).toBeNull();
  });

  it("trims string steps and uses the trimmed text as id and title", () => {
    expect(extractPlanStepsFromToolInput({ ...todo, input: { plan: ["  spaced  "] } })).toEqual([
      { id: "spaced", title: "spaced", status: "in_progress" },
    ]);
  });
});

describe("extractPlanStepsFromToolOutput", () => {
  const todo = { title: "TodoWrite" };

  it("parses a direct object, a JSON string, and nested content/output/result payloads", () => {
    const steps = [{ content: "a", status: "pending" }];
    const expected = [{ id: "a", title: "a", status: "pending" }];
    expect(extractPlanStepsFromToolOutput({ ...todo, output: { todos: steps } })).toEqual<typeof expected>(expected);
    expect(
      extractPlanStepsFromToolOutput({ ...todo, output: JSON.stringify({ todos: steps }) }),
    ).toEqual<typeof expected>(expected);
    expect(
      extractPlanStepsFromToolOutput({ ...todo, output: { content: { todos: steps } } }),
    ).toEqual<typeof expected>(expected);
    expect(
      extractPlanStepsFromToolOutput({
        ...todo,
        output: { content: JSON.stringify({ todos: steps }) },
      }),
    ).toEqual<typeof expected>(expected);
    expect(
      extractPlanStepsFromToolOutput({ ...todo, output: { output: { plan: steps } } }),
    ).toEqual<typeof expected>(expected);
    expect(
      extractPlanStepsFromToolOutput({
        ...todo,
        output: { result: JSON.stringify({ items: steps }) },
      }),
    ).toEqual<typeof expected>(expected);
  });

  it("falls through a candidate whose steps are invalid to the next candidate", () => {
    const output = {
      content: { todos: [{ content: "broken" }] },
      result: { todos: [{ content: "fixed", status: "completed" }] },
    };
    expect(extractPlanStepsFromToolOutput({ ...todo, output })).toEqual([
      { id: "fixed", title: "fixed", status: "completed" },
    ]);
  });

  it("returns null for non-todo tools and unusable outputs", () => {
    expect(
      extractPlanStepsFromToolOutput({
        title: "Bash",
        output: { todos: [{ content: "a", status: "pending" }] },
      }),
    ).toBeNull();
    expect(extractPlanStepsFromToolOutput({ ...todo, output: "plain text" })).toBeNull();
    expect(extractPlanStepsFromToolOutput({ ...todo, output: 42 })).toBeNull();
    expect(extractPlanStepsFromToolOutput({ ...todo, output: undefined })).toBeNull();
  });
});
