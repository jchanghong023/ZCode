import { describe, expect, it } from "bun:test";
import {
  isFileContentWriteToolCall,
  isFileDiffToolCall,
  resolveToolCallIdentity,
} from "../../../packages/ui/src/lib/toolIdentity.js";
import {
  isAmendWorkflowToolCall,
  isCreateWorkflowToolCall,
  isEscalateToolCall,
  isEvalWorkflowSnippetToolCall,
  isFillWorkflowHoleToolCall,
  isGetWorkflowRunToolCall,
  isListModelsToolCall,
  isListSavedWorkflowsToolCall,
  isListWorkflowRunsToolCall,
  isResolveWorkflowQuestionToolCall,
  isResumeWorkflowRunToolCall,
  isSaveWorkflowToolCall,
} from "../../../packages/ui/src/lib/workflowToolNames.js";

describe("resolveToolCallIdentity known names", () => {
  it.each([
    ["Read", "file-read"],
    ["Write", "file-write"],
    ["Edit", "file-write"],
    ["ApplyPatch", "file-write"],
    ["Bash", "shell"],
    ["Grep", "search"],
    ["WebFetch", "web-fetch"],
    ["TodoWrite", "todo"],
    ["GoalRead", "goal"],
    ["AskUserQuestion", "ask-user-question"],
    ["SendMessage", "message"],
    ["TaskOutput", "task-control"],
    ["Agent", "agent"],
    ["Skill", "skill"],
    ["CreateWorkflow", "workflow"],
    ["submit_result", "workflow"],
    ["js_reset", "node-repl"],
    ["mcp__node_repl__js", "node-repl"],
  ] as const)("toolName %s -> family %s, source toolName, not legacy", (toolName, family) => {
    expect(resolveToolCallIdentity({ toolName })).toEqual({
      toolName,
      family,
      source: "toolName",
      isLegacy: false,
    });
  });

  it("is case-insensitive and trims; kind and raw direct are fallbacks in order", () => {
    expect(resolveToolCallIdentity({ toolName: " read " }).family).toBe("file-read");
    expect(resolveToolCallIdentity({ kind: "Write" })).toMatchObject({
      family: "file-write",
      source: "kind",
    });
    expect(resolveToolCallIdentity({ raw: { tool_name: "Bash" } })).toMatchObject({
      family: "shell",
      source: "raw",
    });
    expect(
      resolveToolCallIdentity({ raw: { _meta: { zcode: { toolName: "Grep" } } } }),
    ).toMatchObject({ family: "search", source: "raw-zcode-meta" });
    // toolName wins over kind/raw
    expect(
      resolveToolCallIdentity({ toolName: "Read", kind: "Write", raw: { name: "Bash" } }).family,
    ).toBe("file-read");
  });

  it("fetch/web_fetch legacy names map to web-fetch before known lookup", () => {
    expect(resolveToolCallIdentity({ toolName: "fetch" })).toMatchObject({
      toolName: "fetch",
      family: "web-fetch",
      isLegacy: true,
    });
    expect(resolveToolCallIdentity({ toolName: "web_fetch" }).family).toBe("web-fetch");
  });

  it("unknown -> null toolName unknown family", () => {
    expect(resolveToolCallIdentity({})).toEqual({
      toolName: null,
      family: "unknown",
      source: "unknown",
      isLegacy: false,
    });
    expect(resolveToolCallIdentity({ toolName: "TotallyNewTool" }).family).toBe("unknown");
    expect(resolveToolCallIdentity({ toolName: null, kind: null, raw: ["x"] }).family).toBe(
      "unknown",
    );
  });
});

describe("legacy identity resolution", () => {
  it("kind=explore is specialised before known lookup", () => {
    expect(resolveToolCallIdentity({ kind: "explore", toolName: "Read" })).toMatchObject({
      family: "explore",
      source: "legacy-kind",
      isLegacy: true,
    });
  });

  it("legacy agent via kind/title/raw and subagent_type payload; title Task under think stays legacy agent", () => {
    expect(resolveToolCallIdentity({ kind: "think", title: "Task" })).toMatchObject({
      family: "agent",
      source: "legacy-payload",
    });
    expect(resolveToolCallIdentity({ kind: "spawn_agent" }).family).toBe("agent");
    expect(
      resolveToolCallIdentity({ raw: { _meta: { claudeCode: { toolName: "Task" } } } }),
    ).toMatchObject({
      family: "agent",
      source: "legacy-payload",
    });
    expect(
      resolveToolCallIdentity({ kind: "think", input: { subagent_type: "scout" } }).family,
    ).toBe("agent");
    // payload is checked before title-known: kind=think + title=Read stays a plain Read via title
    expect(resolveToolCallIdentity({ kind: "think", title: "Read" }).family).toBe("file-read");
  });

  it("todo / goal / plan tokens via legacy title", () => {
    // TodoWrite is a known name, so the title candidate resolves before the legacy-todo check.
    expect(resolveToolCallIdentity({ title: "TodoWrite" })).toMatchObject({
      family: "todo",
      source: "title",
    });
    expect(resolveToolCallIdentity({ toolName: "GoalCreate" })).toMatchObject({
      family: "goal",
      toolName: "GoalCreate",
    });
    expect(resolveToolCallIdentity({ kind: "goalupdate" }).family).toBe("goal");
    expect(resolveToolCallIdentity({ title: "EnterPlanMode" })).toMatchObject({
      family: "plan-guidance",
    });
    expect(resolveToolCallIdentity({ toolName: "ExitPlanMode" })).toMatchObject({
      family: "switch-mode",
      toolName: "switch_mode",
    });
    expect(resolveToolCallIdentity({ toolName: "switch_mode" }).family).toBe("switch-mode");
    expect(resolveToolCallIdentity({ title: "Exited Plan Mode" }).family).toBe("switch-mode");
  });

  it("legacy skill and ask-user-question payloads", () => {
    // "skill" as kind resolves through the known-name kind candidate first.
    expect(resolveToolCallIdentity({ kind: "skill" })).toMatchObject({
      family: "skill",
      source: "kind",
    });
    expect(resolveToolCallIdentity({ kind: "other", input: { skill: "review" } }).family).toBe(
      "skill",
    );
    expect(resolveToolCallIdentity({ kind: "ask_question" }).family).toBe("ask-user-question");
    expect(
      resolveToolCallIdentity({
        input: {
          questions: [{ question: "?", header: "h", options: [{ label: "a", description: "d" }] }],
        },
      }),
    ).toMatchObject({ family: "ask-user-question", source: "legacy-payload" });
    // empty questions payload is not an ask tool
    expect(resolveToolCallIdentity({ input: { questions: [] } }).family).toBe("unknown");
  });

  it("legacy kind families: read/edit/shell/search/explore prefixes and separators", () => {
    expect(resolveToolCallIdentity({ kind: "read_file" }).family).toBe("file-read");
    expect(resolveToolCallIdentity({ kind: "view" }).family).toBe("file-read");
    expect(resolveToolCallIdentity({ kind: "edit_file" }).family).toBe("file-write");
    expect(resolveToolCallIdentity({ kind: "apply_patch_x" }).family).toBe("file-write");
    expect(resolveToolCallIdentity({ kind: "bash_exec" }).family).toBe("shell");
    expect(resolveToolCallIdentity({ kind: "grep_search" }).family).toBe("search");
    expect(resolveToolCallIdentity({ kind: "glob" }).family).toBe("search");
    expect(resolveToolCallIdentity({ kind: "inspect_files" }).family).toBe("explore");
    // title prefix read_* also recognised, but only file-read from title prefix
    expect(resolveToolCallIdentity({ title: "Read File" })).toMatchObject({
      family: "file-read",
      source: "legacy-title",
    });
    expect(resolveToolCallIdentity({ title: "Edit File" }).family).toBe("unknown");
  });

  it("claude meta identity is marked legacy and only reached late", () => {
    const id = resolveToolCallIdentity({
      raw: { _meta: { claudeCode: { toolName: "WebSearch" } } },
    });
    expect(id).toMatchObject({ family: "search", source: "raw-claude-meta", isLegacy: true });
  });
});

describe("file write vs diff classification", () => {
  it("Write is content-write, Edit/ApplyPatch are diff", () => {
    expect(isFileContentWriteToolCall({ toolName: "Write" })).toBe(true);
    expect(isFileDiffToolCall({ toolName: "Write" })).toBe(false);
    expect(isFileContentWriteToolCall({ toolName: "Edit" })).toBe(false);
    expect(isFileDiffToolCall({ toolName: "Edit" })).toBe(true);
    expect(isFileDiffToolCall({ toolName: "ApplyPatch" })).toBe(true);
    expect(isFileDiffToolCall({ toolName: "Read" })).toBe(false);
    expect(isFileContentWriteToolCall({ toolName: "Read" })).toBe(false);
  });

  it("legacy write_* kinds are content writes even with a diff-like family", () => {
    expect(isFileContentWriteToolCall({ kind: "write_file" })).toBe(true);
    expect(isFileContentWriteToolCall({ kind: "create_file" })).toBe(true);
    expect(isFileContentWriteToolCall({ kind: "edit_file" })).toBe(false);
    expect(isFileDiffToolCall({ kind: "edit_file" })).toBe(true);
  });

  it("explicit identity argument is honoured", () => {
    const identity = resolveToolCallIdentity({ toolName: "Edit" });
    expect(isFileDiffToolCall({ toolName: "Write" }, identity)).toBe(true);
  });
});

describe("workflow tool names by token", () => {
  const cases: Array<[string, (s: { toolName?: string | null }) => boolean]> = [
    ["SaveWorkflow", isSaveWorkflowToolCall],
    ["save_workflow", isSaveWorkflowToolCall],
    ["ListSavedWorkflows", isListSavedWorkflowsToolCall],
    ["escalate", isEscalateToolCall],
    ["ResolveWorkflowQuestion", isResolveWorkflowQuestionToolCall],
    ["GetWorkflowRun", isGetWorkflowRunToolCall],
    ["list-workflow-runs", isListWorkflowRunsToolCall],
    ["EvalWorkflowSnippet", isEvalWorkflowSnippetToolCall],
    ["ResumeWorkflowRun", isResumeWorkflowRunToolCall],
    ["ListModels", isListModelsToolCall],
    ["CreateWorkflow", isCreateWorkflowToolCall],
    ["AmendWorkflow", isAmendWorkflowToolCall],
    ["FillWorkflowHole", isFillWorkflowHoleToolCall],
  ];
  it.each(cases)("%s matches its own predicate only", (name, predicate) => {
    expect(predicate({ toolName: name })).toBe(true);
    const others = cases.map(([, p]) => p).filter((p) => p !== predicate);
    for (const other of others) expect(other({ toolName: name })).toBe(false);
  });

  it("matches via kind/title/raw names and rejects unrelated / non-string raw", () => {
    expect(isSaveWorkflowToolCall({ kind: "SaveWorkflow" })).toBe(true);
    expect(isSaveWorkflowToolCall({ title: "save workflow" })).toBe(true);
    expect(isSaveWorkflowToolCall({ raw: { name: "SaveWorkflow" } })).toBe(true);
    expect(isSaveWorkflowToolCall({ raw: { tool_name: "SaveWorkflow" } })).toBe(true);
    expect(isSaveWorkflowToolCall({ raw: "SaveWorkflow" })).toBe(false);
    expect(isSaveWorkflowToolCall({ toolName: "SaveWorkflowExtra" })).toBe(false);
    expect(isSaveWorkflowToolCall({})).toBe(false);
  });
});
