import { describe, expect, it } from "bun:test";
import {
  formatAgentMessage,
  getAgentActivityContent,
  getAgentColor,
  getAgentKindLabel,
  getAgentPrimaryText,
  getAgentPrompt,
  readBackgroundAgentInfo,
} from "../../../packages/ui/src/ToolCallBlocks/renderers/agentHelpers.js";
import {
  formatWorkflowArgValue,
  isWorkflowAmendPredecessorLive,
  readWorkflowAdjustableSettings,
  readWorkflowAmendPredecessor,
  readWorkflowAmendScriptInherited,
  readWorkflowAmendTarget,
  readWorkflowCardKeptScript,
  readWorkflowKindMessageId,
  readWorkflowMaxConcurrency,
  readWorkflowName,
  readWorkflowPrelaunchKindMessageId,
  readWorkflowRetuneCall,
  readWorkflowSaved,
  readWorkflowScript,
  readWorkflowSubagentModel,
  workflowScriptNamesModels,
} from "../../../packages/ui/src/ToolCallBlocks/renderers/createWorkflowInput.js";
import {
  readWorkflowDisplay,
  readFallbackOutputText,
  formatWorkflowFeedbackTooltip,
  workflowDiagnosticLines,
} from "../../../packages/ui/src/ToolCallBlocks/renderers/createWorkflowDisplay.js";
import {
  readWorkflowHoleTarget,
  workflowFillCounts,
} from "../../../packages/ui/src/ToolCallBlocks/renderers/createWorkflowHoleInput.js";
import {
  snippetResponse,
  snippetValue,
} from "../../../packages/ui/src/ToolCallBlocks/renderers/workflow-snippet-presentation.js";
import type { ToolCallBlockRenderContext } from "../../../packages/ui/src/ToolCallBlocks/fileSummaryTypes.js";
import type { TaskChatToolCall } from "../../../packages/ui/src/lib/taskChatMessageTypes.js";

type AgentCall = ToolCallBlockRenderContext["toolCallNode"]["toolCall"];
function agent(patch: Partial<TaskChatToolCall>): AgentCall {
  return {
    toolId: "a1",
    kind: "agent",
    status: "completed",
    input: undefined,
    ...patch,
  } as AgentCall;
}
const intl = (map: Record<string, string>) => ({
  formatMessage: ({ id }: { id: string }) => map[id] ?? id,
});

describe("agentHelpers formatAgentMessage", () => {
  it("returns translation, falls back when key leaks through", () => {
    expect(formatAgentMessage(intl({ "x.y": "Translated" }) as never, "x.y", "FB")).toBe(
      "Translated",
    );
    expect(formatAgentMessage(intl({}) as never, "x.y", "FB")).toBe("FB");
  });
});

describe("agentHelpers kind label / color", () => {
  it("authoritative type wins, then output record, nickname, input, raw meta", () => {
    expect(
      getAgentKindLabel(agent({ input: { subagent_type: "input-type" } }), "FB", "auth-type"),
    ).toBe("auth-type");
    expect(
      getAgentKindLabel(
        agent({ output: { agentType: "out-type" }, input: { subagent_type: "in" } }),
        "FB",
      ),
    ).toBe("out-type");
    expect(
      getAgentKindLabel(agent({ output: [{ type: "text", text: '{"nickname":"Nick"}' }] }), "FB"),
    ).toBe("Nick");
    expect(getAgentKindLabel(agent({ input: { agent_type: "in-type" } }), "FB")).toBe("in-type");
    expect(
      getAgentKindLabel(agent({ raw: { _meta: { zcode: { subagent_type: "raw-type" } } } }), "FB"),
    ).toBe("raw-type");
    expect(getAgentKindLabel(agent({ input: { nickname: "  " } }), "FB")).toBe("");
  });

  it("fallback only when inputPreviewComplete or native task with v4Status; otherwise empty (streaming)", () => {
    expect(getAgentKindLabel(agent({}), "fallback-label")).toBe("");
    expect(
      getAgentKindLabel(agent({ raw: { inputPreviewComplete: true } }), "fallback-label"),
    ).toBe("fallback-label");
    expect(getAgentKindLabel(agent({ raw: { inputPreviewComplete: true } }), "")).toBe(
      "general-purpose",
    );
    expect(getAgentKindLabel(agent({ toolName: "task", raw: { v4Status: "running" } }), "fb")).toBe(
      "fb",
    );
    expect(getAgentKindLabel(agent({ toolName: "task", raw: {} }), "fb")).toBe("");
  });

  it("color: raw meta > raw > input > output, only known subagent colors", () => {
    expect(
      getAgentColor(agent({ raw: { _meta: { zcode: { color: "cyan" } }, color: "red" } })),
    ).toBe("cyan");
    expect(getAgentColor(agent({ raw: { color: "pink" }, input: { color: "blue" } }))).toBe("pink");
    expect(getAgentColor(agent({ input: { agent_color: "green" } }))).toBe("green");
    expect(getAgentColor(agent({ output: { color: "yellow" } }))).toBe("yellow");
    expect(getAgentColor(agent({ input: { color: "not-a-color" } }))).toBeUndefined();
    expect(getAgentColor(agent({}))).toBeUndefined();
  });
});

describe("agentHelpers background / activity / primary / prompt", () => {
  it("readBackgroundAgentInfo: background flags and output_file extraction from meta and text", () => {
    expect(readBackgroundAgentInfo(agent({ input: { run_in_background: true } }))).toEqual({
      outputFile: undefined,
    });
    expect(
      readBackgroundAgentInfo(
        agent({
          raw: { _meta: { zcode: { taskNotification: { outputFile: "/tmp/out.jsonl" } } } },
        }),
      ),
    ).toEqual({ outputFile: "/tmp/out.jsonl" });
    expect(
      readBackgroundAgentInfo(agent({ output: "done\noutput_file: /tmp/x.jsonl\nmore" })),
    ).toEqual({ outputFile: "/tmp/x.jsonl" });
    expect(readBackgroundAgentInfo(agent({ input: { runInBackground: false } }))).toBeNull();
    expect(readBackgroundAgentInfo(agent({}))).toBeNull();
  });

  it("activity content prefers taskNotification result/summary, then content, then output text", () => {
    expect(
      getAgentActivityContent(
        agent({
          content: "content text",
          raw: { _meta: { zcode: { taskNotification: { result: "notif result" } } } },
        }),
      ),
    ).toBe("notif result");
    expect(getAgentActivityContent(agent({ content: "  body  " }))).toBe("body");
    expect(getAgentActivityContent(agent({ output: [{ type: "text", text: "out" }] }))).toBe("out");
    expect(getAgentActivityContent(agent({}))).toBeUndefined();
  });

  it("primary text: nickname > non-implementation title > input desc/task > subagent/agent type > output desc/name > fallback", () => {
    expect(
      getAgentPrimaryText(agent({ title: "Real title", input: { nickname: "Nick" } }), "FB"),
    ).toBe("Nick");
    expect(getAgentPrimaryText(agent({ title: "  Named job  " }), "FB")).toBe("Named job");
    expect(
      getAgentPrimaryText(agent({ title: "Agent", input: { description: "desc" } }), "FB"),
    ).toBe("desc");
    expect(
      getAgentPrimaryText(agent({ title: "spawn_agent", input: { subagent_type: "scout" } }), "FB"),
    ).toBe("scout");
    expect(getAgentPrimaryText(agent({ input: { agent_type: "typed" } }), "FB")).toBe("typed");
    expect(getAgentPrimaryText(agent({ output: { summary: "out summary" } }), "FB")).toBe(
      "out summary",
    );
    expect(getAgentPrimaryText(agent({ output: { name: "out name" } }), "FB")).toBe("out name");
    expect(getAgentPrimaryText(agent({}), "FB")).toBe("FB");
  });

  it("prompt: tasks batch with context joins named work; string input trimmed; steps numbered", () => {
    expect(
      getAgentPrompt(
        agent({
          input: {
            context: "CTX",
            tasks: [
              { name: "A", task: "do A" },
              { name: "B", steps: ["s1", " s2 "] },
              { task: "anon" },
              "junk",
              { name: "C" },
            ],
          },
        }),
      ),
    ).toBe("CTX\n\nA\n\ndo A\n\nB\n\n1. s1\n2. s2\n\nanon");
    expect(getAgentPrompt(agent({ input: "  raw prompt  " }))).toBe("raw prompt");
    expect(getAgentPrompt(agent({ input: { message: "m" } }))).toBe("m");
    expect(getAgentPrompt(agent({ input: { tasks: [] } }))).toBeUndefined();
    expect(getAgentPrompt(agent({}))).toBeUndefined();
  });
});

describe("createWorkflowInput readers", () => {
  it("name/script/amend target/predecessor/subagent model trim and type-guard", () => {
    expect(readWorkflowName({ name: "  wf " })).toBe("wf");
    expect(readWorkflowName({ name: " " })).toBeUndefined();
    expect(readWorkflowName("x")).toBeUndefined();
    expect(readWorkflowScript({ script: " abc " })).toBe(" abc ");
    expect(readWorkflowScript({ script: "" })).toBeUndefined();
    expect(readWorkflowAmendTarget({ run_id: " run-9 " })).toBe("run-9");
    expect(
      readWorkflowAmendPredecessor({ predecessor: { status: " running ", name: "old" } }),
    ).toEqual({
      status: "running",
      name: "old",
    });
    expect(readWorkflowAmendPredecessor({ predecessor: "x" })).toBeUndefined();
    expect(readWorkflowSubagentModel({ subagent_model: " p/m " })).toBe("p/m");
    expect(readWorkflowSubagentModel({ subagent_model: null })).toBeUndefined();
  });

  it("kind message ids across phases and vocabularies, retuning override", () => {
    expect(readWorkflowKindMessageId(null, false)).toBe("chat.toolCall.workflow.ran");
    expect(readWorkflowKindMessageId({ v4Status: "pendingApproval" }, true)).toBe(
      "chat.toolCall.workflow.awaitingConfirmation",
    );
    expect(readWorkflowKindMessageId({ v4Status: "inputStreaming" }, true)).toBe(
      "chat.toolCall.workflow.writing",
    );
    expect(readWorkflowKindMessageId({}, true)).toBe("chat.toolCall.workflow.running");
    expect(readWorkflowKindMessageId({ v4Status: "running" }, true, false, true)).toBe(
      "chat.toolCall.workflow.writing",
    );
    expect(readWorkflowKindMessageId(null, false, true)).toBe("chat.toolCall.workflow.amend.ran");
    expect(readWorkflowKindMessageId(null, false, "hole")).toBe("chat.toolCall.workflow.hole.ran");
    expect(readWorkflowKindMessageId({ v4Status: "inputStreaming" }, true, "hole")).toBe(
      "chat.toolCall.workflow.hole.writing",
    );
  });

  it("prelaunch kind ids: compile errors > failed > writing(revising) > awaiting", () => {
    const base = { compileErrors: false, failed: false, writing: false, revising: false };
    expect(
      readWorkflowPrelaunchKindMessageId({ ...base, compileErrors: true, failed: true }, false),
    ).toBe("chat.toolCall.workflow.draft");
    expect(readWorkflowPrelaunchKindMessageId({ ...base, failed: true }, true)).toBe(
      "chat.toolCall.workflow.amend.ran",
    );
    expect(
      readWorkflowPrelaunchKindMessageId({ ...base, writing: true, revising: true }, "hole"),
    ).toBe("chat.toolCall.workflow.hole.revising");
    expect(readWorkflowPrelaunchKindMessageId({ ...base, writing: true }, false)).toBe(
      "chat.toolCall.workflow.writing",
    );
    expect(readWorkflowPrelaunchKindMessageId(base, false)).toBe(
      "chat.toolCall.workflow.awaitingConfirmation",
    );
  });

  it("max concurrency only positive integers; retune shape strictness", () => {
    expect(readWorkflowMaxConcurrency({ max_concurrency: 4 })).toBe(4);
    for (const bad of [0, -1, 1.5, "4", null, undefined, Number.NaN]) {
      expect(readWorkflowMaxConcurrency({ max_concurrency: bad })).toBeUndefined();
    }
    expect(readWorkflowRetuneCall({ run_id: "r1", max_concurrency: 3 })).toEqual({
      runId: "r1",
      requested: 3,
    });
    expect(readWorkflowRetuneCall({ run_id: "r1", max_concurrency: null })).toEqual({
      runId: "r1",
      requested: null,
    });
    expect(
      readWorkflowRetuneCall({ run_id: "r1", max_concurrency: 3, script: "x" }),
    ).toBeUndefined();
    expect(
      readWorkflowRetuneCall({ run_id: "r1", max_concurrency: 3, path: "p.ts" }),
    ).toBeUndefined();
    expect(readWorkflowRetuneCall({ run_id: "r1", max_concurrency: 3, name: "n" })).toBeUndefined();
    expect(
      readWorkflowRetuneCall({ run_id: "r1", max_concurrency: 3, subagent_model: "p/m" }),
    ).toBeUndefined();
    expect(readWorkflowRetuneCall({ max_concurrency: 3 })).toBeUndefined();
    expect(readWorkflowRetuneCall({ run_id: "r1" })).toBeUndefined();
    expect(readWorkflowRetuneCall("nope")).toBeUndefined();
  });

  it("adjustable settings, model bindings, script-inherited (predecessor flag and absent sources), card trimmed guard", () => {
    expect(
      readWorkflowAdjustableSettings({
        adjustable_settings: { subagent_model: true, concurrency_ceiling: 8 },
      }),
    ).toEqual({ subagentModel: true, defaultConcurrency: 8 });
    expect(
      readWorkflowAdjustableSettings({
        adjustable_settings: { subagent_model: 1, concurrency_ceiling: 0 },
      }),
    ).toEqual({
      subagentModel: false,
    });
    expect(readWorkflowAdjustableSettings({})).toBeUndefined();
    expect(workflowScriptNamesModels({ model_bindings: { a: "p/m" } })).toBe(true);
    expect(workflowScriptNamesModels({ model_bindings: {} })).toBe(false);
    expect(workflowScriptNamesModels({ model_bindings: [] })).toBe(false);

    expect(
      readWorkflowAmendScriptInherited({ predecessor: { script_inherited: true }, script: "s" }),
    ).toBe(true);
    expect(readWorkflowAmendScriptInherited({ run_id: "r" })).toBe(true);
    expect(readWorkflowAmendScriptInherited({ path: "p.ts" })).toBe(false);
    expect(readWorkflowAmendScriptInherited({ script: "s" })).toBe(false);
    expect(readWorkflowAmendScriptInherited("nope")).toBe(false);
    expect(readWorkflowCardKeptScript({ input: { run_id: "r" } })).toBe(true);
    expect(
      readWorkflowCardKeptScript({
        input: { run_id: "r" },
        snapshotRefs: [{ field: "input" } as never],
      }),
    ).toBe(false);
    expect(
      readWorkflowCardKeptScript({
        input: { run_id: "r" },
        snapshotRefs: [{ field: "output" } as never],
      }),
    ).toBe(true);
    expect(isWorkflowAmendPredecessorLive({ status: "running", name: undefined })).toBe(true);
    expect(isWorkflowAmendPredecessorLive({ status: "pending", name: undefined })).toBe(true);
    expect(isWorkflowAmendPredecessorLive({ status: "settled", name: undefined })).toBe(false);
    expect(isWorkflowAmendPredecessorLive(undefined)).toBe(false);
  });

  it("saved source requires name, args defaults to {}, formatWorkflowArgValue handles strings/objects/cycles", () => {
    expect(
      readWorkflowSaved({ saved: { name: " wf ", path: " /p ", scope: " user ", args: { a: 1 } } }),
    ).toEqual({
      name: "wf",
      path: "/p",
      scope: "user",
      args: { a: 1 },
    });
    expect(readWorkflowSaved({ saved: { name: "wf", args: [1] } })).toEqual({
      name: "wf",
      path: undefined,
      scope: undefined,
      args: {},
    });
    expect(readWorkflowSaved({ saved: { name: " " } })).toBeUndefined();
    expect(readWorkflowSaved({})).toBeUndefined();

    expect(formatWorkflowArgValue("plain")).toBe("plain");
    expect(formatWorkflowArgValue(42)).toBe("42");
    expect(formatWorkflowArgValue(true)).toBe("true");
    expect(formatWorkflowArgValue(null)).toBe("null");
    expect(formatWorkflowArgValue({ a: [1] })).toBe('{"a":[1]}');
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(formatWorkflowArgValue(cyclic)).toBe("[object Object]");
    expect(formatWorkflowArgValue(undefined)).toBe("undefined");
  });
});

describe("createWorkflowDisplay helpers", () => {
  it("readWorkflowDisplay parses strict schema, rejects missing/extra/invalid", () => {
    const display = {
      kind: "create_workflow",
      ok: false,
      errorCount: 1,
      diagnostics: [{ line: 3, column: 2, code: 7, message: "bad" }],
    };
    expect(readWorkflowDisplay({ display })).toEqual<typeof display>(display);
    expect(readWorkflowDisplay({ display: { ...display, extra: 1 } })).toBeNull();
    expect(readWorkflowDisplay({ display: { kind: "create_workflow", ok: true } })).toBeNull();
    expect(readWorkflowDisplay(null)).toBeNull();
    expect(readWorkflowDisplay({})).toBeNull();
    const withFill = {
      ...display,
      ok: true,
      errorCount: 0,
      diagnostics: [],
      fill: { siteId: "hole#1234abcd", name: "step", draftPath: "d.ts", line: 5 },
    };
    expect(readWorkflowDisplay({ display: withFill })).toEqual<typeof withFill>(withFill);
  });

  it("readFallbackOutputText priority response>output>text>content, trimmed, null for blanks/non-strings", () => {
    expect(readFallbackOutputText("  hi ")).toBe("hi");
    expect(readFallbackOutputText("   ")).toBeNull();
    expect(readFallbackOutputText({ content: "c", text: "t", output: "o", response: "r" })).toBe(
      "r",
    );
    expect(readFallbackOutputText({ content: "c", text: "t" })).toBe("t");
    expect(readFallbackOutputText({ response: " ", output: "o2" })).toBe("o2");
    expect(readFallbackOutputText({ response: 9 })).toBeNull();
    expect(readFallbackOutputText(42)).toBeNull();
  });

  it("tooltip formats L:C lines; diagnostic lines dedup positive only in first-seen order", () => {
    expect(
      formatWorkflowFeedbackTooltip("Lede", [
        { line: 1, column: 2, message: "a" },
        { line: 1, column: 9, message: "b" },
      ]),
    ).toBe("Lede\nL1:C2 a\nL1:C9 b");
    expect(formatWorkflowFeedbackTooltip("Only", [])).toBe("Only");
    expect(
      workflowDiagnosticLines([
        { line: 3, column: 1, message: "x" },
        { line: 0, column: 1, message: "y" },
        { line: 3, column: 2, message: "z" },
        { line: -2, column: 1, message: "w" },
        { line: 5, column: 1, message: "v" },
      ]),
    ).toEqual([3, 5]);
  });
});

describe("workflow hole target and fill counts", () => {
  it("display fill beats input hole; input fallbacks; invalid lines dropped", () => {
    expect(
      readWorkflowHoleTarget(
        { run_id: " r ", hole_id: "h-in", hole: { name: "n-in", draft_path: "d-in.ts", line: 9 } },
        { siteId: "h-fill", name: "n-fill", draftPath: "d-fill.ts", line: 4 },
      ),
    ).toEqual({ runId: "r", holeId: "h-in", name: "n-fill", draftPath: "d-fill.ts", line: 4 });
    expect(readWorkflowHoleTarget({ hole_id: "h" })).toEqual({
      runId: undefined,
      holeId: "h",
      name: undefined,
      draftPath: undefined,
      line: undefined,
    });
    expect(readWorkflowHoleTarget({ hole: { line: 0 } })?.line).toBeUndefined();
    expect(readWorkflowHoleTarget({ hole: { line: 2.5 } })?.line).toBeUndefined();
    expect(readWorkflowHoleTarget("nope")).toBeUndefined();
    expect(readWorkflowHoleTarget({ run_id: "r" }, { siteId: "hs", name: "n" })?.holeId).toBe("hs");
  });

  it("fill counts phases by fill marker and distinct non-synthetic non-hole lanes", () => {
    const graph = {
      phases: [
        { id: "p1", fill: "h1" },
        { id: "p2", fill: "other" },
        { id: "p3", fill: "h1" },
      ],
      steps: [
        { id: "s1", fill: "h1", kind: "ask", lane: "lane-a" },
        { id: "s2", fill: "h1", kind: "ask", lane: "lane-a" },
        { id: "s3", fill: "h1", kind: "ask", lane: "lane-b" },
        { id: "s4", fill: "h1", kind: "hole", lane: "lane-c" },
        { id: "s5", fill: "other", kind: "ask", lane: "lane-d" },
      ],
    } as never;
    expect(workflowFillCounts(graph, "h1")).toEqual({ phases: 2, agents: 2 });
    expect(workflowFillCounts(undefined, "h1")).toEqual({ phases: 0, agents: 0 });
    expect(workflowFillCounts({ steps: [] } as never, "h1")).toEqual({ phases: 0, agents: 0 });
  });
});

describe("workflow snippet presentation", () => {
  const display = (over: Record<string, unknown> = {}) =>
    ({
      kind: "eval_workflow_snippet",
      ok: true,
      diagnostics: [],
      logs: [],
      response: "",
      durationMs: 5,
      ...over,
    }) as never;

  it("ok: strips duration prefix and return-value wrapper, empty/no-value -> undefined, logs suffix removed", () => {
    expect(
      snippetResponse(
        display({ response: 'The snippet completed in 5ms.\nReturn value:\n{"a":1}' }),
      ),
    ).toBe('{"a":1}');
    expect(
      snippetResponse(
        display({ response: "The snippet completed in 5ms.\nIt returned no value." }),
      ),
    ).toBeUndefined();
    expect(
      snippetResponse(display({ response: "The snippet completed in 5ms.\n" })),
    ).toBeUndefined();
    expect(snippetResponse(display({ response: "plain result" }))).toBe("plain result");
    const withLogs = display({
      logs: ["line1", "line2"],
      response: "The snippet completed in 5ms.\nresult\n\nLogs:\n- line1\n- line2",
    });
    expect(snippetResponse(withLogs)).toBe("result");
    const truncatedLogs = display({
      logs: ["line1"],
      response: "The snippet completed in 5ms.\nresult\n\nLogs:\n- line1\n- … (logs truncated)",
    });
    expect(snippetResponse(truncatedLogs)).toBe("result");
  });

  it("failed: diagnostic NOTE wrapper -> undefined only with diagnostics + exact suffix; other failure text kept", () => {
    const note =
      "\n\nNOTE: The snippet was NOT executed — fix the errors above and call the tool again.";
    expect(
      snippetResponse(
        display({
          ok: false,
          diagnostics: [{ line: 1, column: 1, code: 1, message: "x" }],
          response: `The snippet has errors:\nbad${note}`,
        }),
      ),
    ).toBeUndefined();
    // no diagnostics -> kept verbatim
    expect(
      snippetResponse(
        display({ ok: false, diagnostics: [], response: `The snippet has errors:\nbad${note}` }),
      ),
    ).toBe(`The snippet has errors:\nbad${note}`);
    // runtime failure (not compile NOTE) -> kept, logs suffix stripped when present
    expect(
      snippetResponse(
        display({
          ok: false,
          logs: ["boom"],
          response: "The snippet failed (Error).\nstack\n\nLogs:\n- boom",
        }),
      ),
    ).toBe("The snippet failed (Error).\nstack");
    expect(snippetResponse(display({ ok: false, response: "  " }))).toBeUndefined();
  });

  it("snippetValue pretty-prints JSON, otherwise raw text", () => {
    expect(snippetValue('{"a":1}')).toEqual({ code: '{\n  "a": 1\n}', language: "json" });
    expect(snippetValue("[1,2]")).toEqual({ code: "[\n  1,\n  2\n]", language: "json" });
    expect(snippetValue("not json")).toEqual({ code: "not json", language: "text" });
    expect(snippetValue("")).toEqual({ code: "", language: "text" });
  });
});
