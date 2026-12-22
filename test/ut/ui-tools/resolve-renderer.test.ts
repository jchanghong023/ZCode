import { describe, expect, it } from "bun:test";
import { resolveToolCallRenderer } from "../../../packages/ui/src/ToolCallBlocks/resolveRenderer.js";
import { EditToolCallBlock } from "../../../packages/ui/src/ToolCallBlocks/renderers/edit.js";
import {
  ReadToolCallBlock,
  buildReadSummary,
} from "../../../packages/ui/src/ToolCallBlocks/renderers/read.js";
import {
  ExecuteToolCallBlock,
  getExecuteSecondaryText,
} from "../../../packages/ui/src/ToolCallBlocks/renderers/execute.js";
import { FallbackToolCallBlock } from "../../../packages/ui/src/ToolCallBlocks/renderers/fallback.js";
import {
  SearchToolCallBlock,
  ToolSearchToolCallBlock,
  getSearchPrimaryText,
} from "../../../packages/ui/src/ToolCallBlocks/renderers/search.js";
import {
  McpToolCallBlock,
  formatMcpIdentifier,
  formatMcpServerLabel,
  formatMcpToolLabel,
  readMcpToolPresentation,
} from "../../../packages/ui/src/ToolCallBlocks/renderers/mcp.js";
import { AgentToolCallBlock } from "../../../packages/ui/src/ToolCallBlocks/renderers/agent.js";
import { TodoToolCallBlock } from "../../../packages/ui/src/ToolCallBlocks/renderers/todo.js";
import { GoalToolCallBlock } from "../../../packages/ui/src/ToolCallBlocks/renderers/goal.js";
import { SkillToolCallBlock } from "../../../packages/ui/src/ToolCallBlocks/renderers/skill.js";
import {
  WebFetchToolCallBlock,
  getWebFetchPrimaryText,
} from "../../../packages/ui/src/ToolCallBlocks/renderers/web-fetch.js";
import { NodeReplToolCallBlock } from "../../../packages/ui/src/ToolCallBlocks/renderers/node-repl.js";
import { PlanGuidanceToolCallBlock } from "../../../packages/ui/src/ToolCallBlocks/renderers/plan-guidance.js";
import { SwitchModeToolCallBlock } from "../../../packages/ui/src/ToolCallBlocks/renderers/switch-mode.js";
import { AskQuestionToolCallBlock } from "../../../packages/ui/src/ToolCallBlocks/renderers/ask-question.js";
import { SendMessageToolCallBlock } from "../../../packages/ui/src/ToolCallBlocks/renderers/send-message.js";
import { RespondToCoordinatorToolCallBlock } from "../../../packages/ui/src/ToolCallBlocks/renderers/respond-to-coordinator.js";
import { TaskOutputToolCallBlock } from "../../../packages/ui/src/ToolCallBlocks/renderers/task-output.js";
import { TaskStopToolCallBlock } from "../../../packages/ui/src/ToolCallBlocks/renderers/task-stop.js";
import { SubmitResultToolCallBlock } from "../../../packages/ui/src/ToolCallBlocks/renderers/submit-result.js";
import { CreateWorkflowToolCallBlock } from "../../../packages/ui/src/ToolCallBlocks/renderers/create-workflow.js";
import { ReadSessionContextToolCallBlock } from "../../../packages/ui/src/ToolCallBlocks/renderers/read-session-context.js";
import { SaveWorkflowToolCallBlock } from "../../../packages/ui/src/ToolCallBlocks/renderers/save-workflow.js";
import { ListSavedWorkflowsToolCallBlock } from "../../../packages/ui/src/ToolCallBlocks/renderers/list-saved-workflows.js";
import { GetWorkflowRunToolCallBlock } from "../../../packages/ui/src/ToolCallBlocks/renderers/get-workflow-run.js";
import { ListWorkflowRunsToolCallBlock } from "../../../packages/ui/src/ToolCallBlocks/renderers/list-workflow-runs.js";
import { EvalWorkflowSnippetToolCallBlock } from "../../../packages/ui/src/ToolCallBlocks/renderers/eval-workflow-snippet.js";
import { ResumeWorkflowRunToolCallBlock } from "../../../packages/ui/src/ToolCallBlocks/renderers/resume-workflow-run.js";
import { ListModelsToolCallBlock } from "../../../packages/ui/src/ToolCallBlocks/renderers/list-models.js";
import { EscalateToolCallBlock } from "../../../packages/ui/src/ToolCallBlocks/renderers/escalate.js";
import { ResolveWorkflowQuestionToolCallBlock } from "../../../packages/ui/src/ToolCallBlocks/renderers/resolve-workflow-question.js";
import {
  SessionToolCallBlock,
  isSessionToolName,
} from "../../../packages/ui/src/ToolCallBlocks/session/session.js";
import {
  readToolRecordResult,
  readToolRecordSummary,
  toolRecordInputText,
  toolRecordText,
} from "../../../packages/ui/src/ToolCallBlocks/renderers/toolRecord.js";
import { readToolCallProgress } from "../../../packages/ui/src/ToolCallBlocks/ToolCallProgressIndicator.js";
import type { ToolCallBlockRenderContext } from "../../../packages/ui/src/ToolCallBlocks/fileSummaryTypes.js";
import type { TaskChatToolCall } from "../../../packages/ui/src/lib/taskChatMessageTypes.js";

function ctx(patch: Partial<TaskChatToolCall>): ToolCallBlockRenderContext {
  const toolCall: TaskChatToolCall = {
    toolId: "t1",
    kind: "read",
    status: "completed",
    input: undefined,
    ...patch,
  };
  return {
    nestedToolRenderer: () => null,
    toolCallNode: { toolCall, childToolCalls: [] },
    workspacePath: "F:/work",
  } as unknown as ToolCallBlockRenderContext;
}

describe("resolveToolCallRenderer by-name precedence", () => {
  it.each([
    ["ListSessions", SessionToolCallBlock],
    ["ReadSession", SessionToolCallBlock],
    ["WaitSessions", SessionToolCallBlock],
    ["ToolSearch", ToolSearchToolCallBlock],
    ["LocalToolSearch", ToolSearchToolCallBlock],
    ["SaveWorkflow", SaveWorkflowToolCallBlock],
    ["ListSavedWorkflows", ListSavedWorkflowsToolCallBlock],
    ["GetWorkflowRun", GetWorkflowRunToolCallBlock],
    ["ListWorkflowRuns", ListWorkflowRunsToolCallBlock],
    ["EvalWorkflowSnippet", EvalWorkflowSnippetToolCallBlock],
    ["ResumeWorkflowRun", ResumeWorkflowRunToolCallBlock],
    ["ListModels", ListModelsToolCallBlock],
    ["escalate", EscalateToolCallBlock],
    ["ResolveWorkflowQuestion", ResolveWorkflowQuestionToolCallBlock],
  ] as const)("toolName %s routes before family", (toolName, renderer) => {
    expect(resolveToolCallRenderer(ctx({ toolName, kind: "whatever" }))).toBe(renderer);
  });

  it("knowledge MCP operations fall back; node-repl beats MCP presentation; generic MCP routes to MCP card", () => {
    expect(resolveToolCallRenderer(ctx({ toolName: "mcp__docs_knowledge_search" }))).toBe(
      FallbackToolCallBlock,
    );
    expect(resolveToolCallRenderer(ctx({ toolName: "mcp__node_repl__js", kind: "mcp" }))).toBe(
      NodeReplToolCallBlock,
    );
    expect(resolveToolCallRenderer(ctx({ toolName: "mcp__server__do_thing" }))).toBe(
      McpToolCallBlock,
    );
    expect(
      resolveToolCallRenderer(
        ctx({
          toolName: "custom",
          raw: { display: { kind: "mcp_tool", serverName: "srv", toolName: "act" } },
        }),
      ),
    ).toBe(McpToolCallBlock);
  });

  it("session name check is exact", () => {
    expect(isSessionToolName("ListSessions")).toBe(true);
    expect(isSessionToolName("listsessions")).toBe(false);
    expect(isSessionToolName("Read")).toBe(false);
  });
});

describe("resolveToolCallRenderer by family", () => {
  it.each([
    ["EnterPlanMode", PlanGuidanceToolCallBlock],
    ["Agent", AgentToolCallBlock],
    ["Task", AgentToolCallBlock],
    ["TodoWrite", TodoToolCallBlock],
    ["AskUserQuestion", AskQuestionToolCallBlock],
    ["SendMessage", SendMessageToolCallBlock],
    ["RespondToCoordinator", RespondToCoordinatorToolCallBlock],
    ["TaskOutput", TaskOutputToolCallBlock],
    ["TaskStop", TaskStopToolCallBlock],
    ["Skill", SkillToolCallBlock],
    ["CreateWorkflow", CreateWorkflowToolCallBlock],
    ["submit_result", SubmitResultToolCallBlock],
    ["ReadSessionContext", ReadSessionContextToolCallBlock],
    ["Read", ReadToolCallBlock],
    ["Write", EditToolCallBlock],
    ["Edit", EditToolCallBlock],
    ["ExitPlanMode", SwitchModeToolCallBlock],
    ["WebFetch", WebFetchToolCallBlock],
    ["Grep", SearchToolCallBlock],
    ["Bash", ExecuteToolCallBlock],
    ["GoalRead", GoalToolCallBlock],
    ["js", NodeReplToolCallBlock],
  ] as const)("toolName %s -> expected renderer", (toolName, renderer) => {
    // kind is blanked so the default "read" kind cannot pre-empt legacy plan-mode names.
    // EnterPlanMode is recognised via the legacy title token, not the tool name.
    const input =
      toolName === "EnterPlanMode" ? { title: toolName, kind: "" } : { toolName, kind: "" };
    expect(resolveToolCallRenderer(ctx(input))).toBe(renderer);
  });

  it("unknown and legacy-unknown fall back", () => {
    expect(resolveToolCallRenderer(ctx({ toolName: "BrandNewTool", kind: "brandnew" }))).toBe(
      FallbackToolCallBlock,
    );
    expect(resolveToolCallRenderer(ctx({ kind: "mystery" }))).toBe(FallbackToolCallBlock);
  });
});

describe("renderer pure helpers: mcp presentation and labels", () => {
  const node = (patch: Partial<TaskChatToolCall>) => ctx(patch).toolCallNode;

  it("display presentation wins verbatim; invalid display falls to legacy name parsing", () => {
    expect(
      readMcpToolPresentation({
        toolCallNode: node({
          toolName: "mcp__srv__act",
          raw: {
            display: { kind: "mcp_tool", serverName: "srv2", toolName: "act2", description: "d" },
          },
        }),
      }),
    ).toMatchObject({ serverName: "srv2", toolName: "act2" });
    expect(
      readMcpToolPresentation({
        toolCallNode: node({
          toolName: "mcp__srv__act",
          raw: { display: { kind: "mcp_tool", serverName: " " } },
        }),
      }),
    ).toMatchObject({ serverName: "srv", toolName: "act" });
  });

  it("legacy decoding: shared tokens stripped once, plugin namespace last segment, single-underscore names kept whole", () => {
    expect(
      readMcpToolPresentation({
        toolCallNode: node({ toolName: "mcp__firebase__firebase_get_env" }),
      }),
    ).toEqual({
      kind: "mcp_tool",
      serverName: "firebase",
      toolName: "get_env",
    });
    expect(
      readMcpToolPresentation({
        toolCallNode: node({ toolName: "mcp__plugin_docs_server__search" }),
      }),
    ).toMatchObject({
      serverName: "server",
      toolName: "search",
    });
    expect(
      readMcpToolPresentation({
        toolCallNode: node({ toolName: "mcp__local_documents_find_page" }),
      }),
    ).toMatchObject({
      toolName: "local_documents_find_page",
    });
    expect(readMcpToolPresentation({ toolCallNode: node({ toolName: "Read" }) })).toBeNull();
    expect(readMcpToolPresentation({ toolCallNode: node({ toolName: "mcp__" }) })).toBeNull();
    expect(readMcpToolPresentation({ toolCallNode: node({}) })).toBeNull();
  });

  it("label formatters: identifier casing, plugin namespace, repeated server prefix de-duped", () => {
    expect(formatMcpIdentifier("get_user-info_now")).toBe("Get user info now");
    expect(formatMcpIdentifier("  ")).toBe("  ");
    expect(formatMcpServerLabel("plugin:docs:server-x")).toBe("Server x");
    expect(formatMcpServerLabel("my_server")).toBe("My server");
    expect(formatMcpToolLabel("firebase_get_env", "Firebase")).toBe("Get env");
    expect(formatMcpToolLabel("get_env", "Firebase")).toBe("Get env");
    expect(formatMcpToolLabel("do_thing", "")).toBe("Do thing");
  });
});

describe("renderer pure helpers: execute / search / webfetch text", () => {
  it("execute secondary text from strings, argv with -lc, parsed_cmd records, command fields", () => {
    expect(getExecuteSecondaryText(" ls -la ")).toBe("ls -la");
    expect(getExecuteSecondaryText("   ")).toBeUndefined();
    expect(getExecuteSecondaryText(["bash", "-lc", "make test"])).toBe("make test");
    expect(getExecuteSecondaryText(["git", "status"])).toBe("git status");
    expect(getExecuteSecondaryText({ parsed_cmd: [{ cmd: " find . " }] })).toBe("find .");
    expect(getExecuteSecondaryText({ parsed_cmd: ["  seq-cmd  "] })).toBe("seq-cmd");
    expect(getExecuteSecondaryText({ command: " ", cmd: "fallback" })).toBe("fallback");
    expect(getExecuteSecondaryText({ script: "echo s" })).toBe("echo s");
    expect(getExecuteSecondaryText(42)).toBeUndefined();
    expect(getExecuteSecondaryText(null)).toBeUndefined();
    expect(getExecuteSecondaryText([1, 2])).toBeUndefined();
  });

  const intl = {
    formatMessage: ({ id }: { id: string }, values?: Record<string, string>) =>
      values ? `${id}:${Object.values(values).join("|")}` : id,
  };

  it("search primary text: string query, parsed_cmd list_files cwd, search/grep/glob patterns, plain fields", () => {
    expect(getSearchPrimaryText(intl as never, "needle")).toContain("findWithQuery:needle");
    expect(getSearchPrimaryText(intl as never, "  ")).toBe("chat.toolCall.search.find");
    expect(getSearchPrimaryText(intl as never, 42)).toBe("chat.toolCall.search.find");
    expect(
      getSearchPrimaryText(intl as never, { cwd: "/proj/", parsed_cmd: [{ type: "list_files" }] }),
    ).toContain("listIn:/proj");
    expect(getSearchPrimaryText(intl as never, { parsed_cmd: [{ type: "list_files" }] })).toBe(
      "chat.toolCall.search.list",
    );
    expect(
      getSearchPrimaryText(intl as never, { parsed_cmd: [{ type: "grep", pattern: " pat " }] }),
    ).toContain("findWithQuery:pat");
    expect(
      getSearchPrimaryText(intl as never, { parsed_cmd: [{ type: "search", query: "q1" }] }),
    ).toContain("findWithQuery:q1");
  });

  it("webfetch primary text is only the trimmed url field", () => {
    expect(getWebFetchPrimaryText({ url: " https://x.test/a ", prompt: "ignore me" })).toBe(
      "https://x.test/a",
    );
    expect(getWebFetchPrimaryText({ prompt: "only prompt" })).toBe("");
    expect(getWebFetchPrimaryText("https://x.test")).toBe("");
    expect(getWebFetchPrimaryText(null)).toBe("");
    expect(getWebFetchPrimaryText([{ url: "x" }])).toBe("");
  });
});

describe("renderer pure helpers: toolRecord text/summary/result", () => {
  it("toolRecordText passes strings, JSON-pretty otherwise, undefined for nullish; input text hides empty containers", () => {
    expect(toolRecordText("raw")).toBe("raw");
    expect(toolRecordText({ a: 1 })).toBe('{\n  "a": 1\n}');
    expect(toolRecordText(null)).toBeUndefined();
    expect(toolRecordText(undefined)).toBeUndefined();
    expect(toolRecordInputText({})).toBeUndefined();
    expect(toolRecordInputText([])).toBeUndefined();
    expect(toolRecordInputText("")).toBeUndefined();
    expect(toolRecordInputText({ a: 1 })).toContain('"a"');
  });

  it("summary: eval title, openspec join skipping blanks with id alias, vibe sessions/session, generic field priority", () => {
    // readStringField preserves surrounding whitespace of the first non-blank value.
    expect(readToolRecordSummary("EVAL", { title: " T " })).toBe(" T ");
    expect(
      readToolRecordSummary("openspec", {
        action: "apply",
        id: "chg-1",
        artifact: " ",
        path: "p",
        kind: "k",
      }),
    ).toBe("apply · chg-1 · p · k");
    expect(readToolRecordSummary("openspec", { action: " " })).toBeUndefined();
    expect(readToolRecordSummary("vibe_wait", { sessions: ["a", " ", "b"] })).toBe("a, b");
    expect(readToolRecordSummary("vibe_wait", { sessions: "a" })).toBeUndefined();
    expect(readToolRecordSummary("vibe_kill", { session: "s9" })).toBe("s9");
    expect(readToolRecordSummary("read", { path: "x.ts", query: "q" })).toBe("q");
    expect(readToolRecordSummary("read", { pattern: "pat", path: "x" })).toBe("pat");
    expect(readToolRecordSummary("read", "not-record")).toBeUndefined();
    expect(readToolRecordSummary("read", {})).toBeUndefined();
  });

  it("result: permission preview blanks everything; truncated flag from raw; completed empty labels", () => {
    const completed = ctx({ status: "completed", raw: { outputTruncated: true } });
    expect(readToolRecordResult(completed, "")).toMatchObject({
      truncated: true,
      emptyLabel: "chat.toolCall.fallback.noOutput",
    });
    expect(readToolRecordResult(completed)).toMatchObject({
      emptyLabel: "chat.toolCall.fallback.noResult",
    });
    expect(readToolRecordResult(completed, "\n")).toMatchObject({ emptyLabel: undefined });
    expect(readToolRecordResult({ ...completed, isPermissionPreview: true } as never, "x")).toEqual(
      {
        text: undefined,
        backgrounded: false,
        truncated: false,
        emptyLabel: undefined,
      },
    );
  });

  it("progress reading validates schema and rejects malformed fractions/messages", () => {
    // updatedAt is required by the shared schema; without it the payload is dropped.
    expect(readToolCallProgress({ progress: { fraction: 0.5, message: "half" } })).toBeNull();
    expect(
      readToolCallProgress({ progress: { fraction: 0.5, message: "half", updatedAt: 123 } }),
    ).toMatchObject({ fraction: 0.5, message: "half" });
    expect(readToolCallProgress({ progress: { fraction: 2, updatedAt: 123 } })).toBeNull();
    expect(readToolCallProgress({ progress: { fraction: "0.5", updatedAt: 123 } })).toBeNull();
    expect(
      readToolCallProgress({
        progress: { fraction: 0.5, message: "x".repeat(201), updatedAt: 123 },
      }),
    ).toBeNull();
    expect(readToolCallProgress({ progress: "x" })).toBeNull();
    expect(readToolCallProgress(null)).toBeNull();
    expect(readToolCallProgress("x")).toBeNull();
  });
});

describe("buildReadSummary paths", () => {
  const readCall = (patch: Partial<TaskChatToolCall>): TaskChatToolCall =>
    ({
      toolId: "r",
      kind: "read",
      status: "completed",
      input: undefined,
      ...patch,
    }) as TaskChatToolCall;

  it("direct input path (filePath aliases) with directory type", () => {
    expect(
      buildReadSummary(readCall({ input: { file_path: "docs/guide.md", type: "directory" } })),
    ).toMatchObject({
      path: "docs/guide.md",
      entryType: "directory",
      fileName: "guide.md",
    });
    expect(buildReadSummary(readCall({ input: { path: "a/b.ts" } }))).toMatchObject({
      entryType: "file",
    });
  });

  it("parsed_cmd read entries join cwd and prefer explicit name", () => {
    expect(
      buildReadSummary(
        readCall({
          input: {
            cwd: "/proj/",
            parsed_cmd: [{ type: "read", path: "src/x.ts", name: "X File" }],
          },
        }),
      ),
    ).toMatchObject({ path: "/proj/src/x.ts", fileName: "X File" });
    expect(
      buildReadSummary(readCall({ input: { parsed_cmd: [{ type: "read", name: "only-name" }] } })),
    ).toMatchObject({ path: "only-name", fileName: "only-name" });
    expect(
      buildReadSummary(readCall({ input: { parsed_cmd: [{ type: "search", path: "s" }] } })),
    ).toBeNull();
  });

  it("raw fallbacks: rawInput path, tagged path/type in rawOutput or content; tagged type wins over rawInput file", () => {
    expect(
      buildReadSummary(readCall({ raw: { rawInput: { path: "raw/a.ts", type: "folder" } } })),
    ).toMatchObject({
      entryType: "directory",
    });
    expect(
      buildReadSummary(
        readCall({
          raw: {
            rawInput: { path: "wrong.ts" },
            rawOutput: { text: "<path>dir/sub</path><type>dir</type>" },
          },
        }),
      ),
    ).toMatchObject({ path: "dir/sub", entryType: "directory" });
    expect(
      buildReadSummary(
        readCall({ raw: { content: [{ type: "text", text: "<path>only/content</path>" }] } }),
      ),
    ).toMatchObject({ path: "only/content" });
    expect(buildReadSummary(readCall({}))).toBeNull();
  });
});
