import { describe, expect, it } from "bun:test";
import { isShellToolCallAwaitingCommand } from "../../../packages/ui/src/lib/exploreToolCall.js";
import { buildNodeReplDisplayModel } from "../../../packages/ui/src/lib/nodeReplToolDisplay.js";
import { extractPlanToolCallContent } from "../../../packages/ui/src/lib/planToolCall.js";
import type { TaskChatToolCall } from "../../../packages/ui/src/lib/taskChatMessageTypes.js";
import { buildToolDisplayModel } from "../../../packages/ui/src/lib/toolDisplay.js";
import { getToolCallErrorText } from "../../../packages/ui/src/lib/toolError.js";

const workspace = "/workspace";

function call(overrides: Partial<TaskChatToolCall>): TaskChatToolCall {
  return { toolId: "call", kind: "other", status: "completed", input: undefined, ...overrides };
}

describe("tool cards with partially projected input", () => {
  it.each([
    [{ command: "bash -lc '  '" }, true],
    [{ command: ["git", "status", "--short"] }, false],
    [{ parsed_cmd: [null, { cmd: " " }, { name: "git" }] }, true],
    [{ parsed_cmd: [null, { cmd: " " }, { cmd: "git status" }] }, false],
  ])("uses executable command content for the awaiting state: %j", (input, awaiting) => {
    expect(isShellToolCallAwaitingCommand({ kind: "execute", input })).toBe(awaiting);
  });

  it("ignores a metadata-only plan and finds the following legacy markdown with its own path", () => {
    expect(
      extractPlanToolCallContent(
        {
          inputText: '{"planFilePath":"stale.md"}',
          raw: {
            content: [
              { content: { planFilePath: "unrelated.md" } },
              {
                type: "text",
                text: "\n## Migration\n- Validate the schema\n",
                planFilePath: "plans/migrate.md",
              },
            ],
          },
        },
        workspace,
      ),
    ).toEqual({
      markdown: "## Migration\n- Validate the schema",
      planFilePath: "/workspace/plans/migrate.md",
    });
  });

  it("renders a plan returned without a saved path without duplicating Parameters or Result", () => {
    const model = buildToolDisplayModel(
      call({
        toolName: "ExitPlanMode",
        input: { planFilePath: "stale.md" },
        output: { plan: "  # Run the migration  ", allowedPrompts: [] },
      }),
      workspace,
    );
    expect(model.planResult).toEqual({ plan: "# Run the migration", planFilePath: undefined });
    expect(model).toMatchObject({ showInput: false, showOutput: false });
  });

  it("preserves a Read tool's text inline even when the viewer has an explicit diff", () => {
    const patch = "@@ -1 +1 @@\n-before\n+after";
    const model = buildToolDisplayModel(
      call({
        toolName: "Read",
        input: { path: "docs/notes.txt" },
        output: { patch, content: "after" },
      }),
      workspace,
    );
    expect(model).toMatchObject({
      inlinePreview: {
        type: "text",
        source: { path: "/workspace/docs/notes.txt", content: "after" },
      },
      viewerSource: { type: "patch", path: "/workspace/docs/notes.txt", patch },
      showSummaryFileLink: false,
      showInput: false,
    });
  });

  it("keeps a legacy fetch result in the result-only layout", () => {
    const model = buildToolDisplayModel(
      call({
        kind: "WebFetch",
        input: { url: "https://example.test/docs", path: "docs/index.md" },
        output: { content: "Documentation" },
      }),
      workspace,
    );
    expect(model).toMatchObject({
      inlinePreview: { type: "none" },
      showInput: false,
      showOutput: true,
      showKind: false,
      showSummaryFileLink: false,
    });
  });

  it("uses the failed Write's diagnostic instead of silent metadata and stale inline text", () => {
    const failed = call({
      toolName: "Write",
      input: { path: "draft.md", content: "Unsaved draft" },
      raw: {
        status: "failed",
        rawOutput: " ",
        content: [
          { type: "diff", path: "draft.md", oldText: "Old draft", newText: "Unsaved draft" },
          { type: "text", content: { text: "Read-only workspace" } },
        ],
      },
    });
    expect(getToolCallErrorText(failed)).toBe("Read-only workspace");
    expect(buildToolDisplayModel(failed, workspace)).toMatchObject({
      inlinePreview: { type: "none" },
      showInput: false,
      showOutput: true,
      showKind: false,
    });
  });

  it("recovers REPL source and the outer diagnostic from a partially projected failure", () => {
    const model = buildNodeReplDisplayModel(
      call({
        toolName: "js",
        status: "failed",
        input: '{"code":',
        raw: { rawInput: { code: "await loadReport()", title: "Read report" } },
        output: { name: "TypeError", message: "Report format is unsupported", error: {} },
      }),
    );
    expect(model).toMatchObject({
      code: "await loadReport()",
      userTitle: "Read report",
      error: { summary: "TypeError: Report format is unsupported" },
    });
  });
});
