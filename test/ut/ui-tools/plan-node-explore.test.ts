import { describe, expect, it } from "bun:test";
import {
  extractPlanToolCallContent,
  getPlanFileLabel,
} from "../../../packages/ui/src/lib/planToolCall.js";
import { buildNodeReplDisplayModel } from "../../../packages/ui/src/lib/nodeReplToolDisplay.js";
import { isShellToolCallAwaitingCommand } from "../../../packages/ui/src/lib/exploreToolCall.js";
import type { TaskChatToolCall } from "../../../packages/ui/src/lib/taskChatMessageTypes.js";

const WS = "F:/work";
function call(patch: Partial<TaskChatToolCall>): TaskChatToolCall {
  return { toolId: "t", kind: "js", status: "completed", input: undefined, ...patch };
}

describe("extractPlanToolCallContent precedence", () => {
  it("input plan wins over inputText/output/raw; relative plan file joined, absolute kept", () => {
    expect(
      extractPlanToolCallContent(
        {
          input: { plan: "  IN  ", planFilePath: "plans/a.md" },
          inputText: '{"plan":"TEXT"}',
          output: { plan: "OUT" },
        },
        WS,
      ),
    ).toEqual({ markdown: "IN", planFilePath: "F:/work/plans/a.md" });
    expect(
      extractPlanToolCallContent({ input: { plan: "P", planFilePath: "F:/else/a.md" } }, WS)
        .planFilePath,
    ).toBe("F:/else/a.md");
    // string input is itself markdown
    expect(extractPlanToolCallContent({ input: "  # Plan " }, WS)).toEqual({ markdown: "# Plan" });
  });

  it("inputText JSON parsed when input has none; malformed streaming JSON falls through to output", () => {
    expect(
      extractPlanToolCallContent({ inputText: '{"text":"T","planFilePath":"p.md"}' }, WS),
    ).toEqual({ markdown: "T", planFilePath: "F:/work/p.md" });
    expect(
      extractPlanToolCallContent({ inputText: '{"plan":"partial', output: { content: "OUT" } }, WS),
    ).toEqual({ markdown: "OUT" });
    expect(extractPlanToolCallContent({ inputText: "not json" }, WS)).toEqual({});
  });

  it("raw fallback: rawInput, rawOutput, then content entries (nested content preferred per entry)", () => {
    expect(
      extractPlanToolCallContent(
        { raw: { rawInput: { plan: "RI" }, rawOutput: { plan: "RO" } } },
        WS,
      ),
    ).toEqual({
      markdown: "RI",
    });
    expect(extractPlanToolCallContent({ raw: { rawOutput: { plan: "RO" } } }, WS)).toEqual({
      markdown: "RO",
    });
    expect(
      extractPlanToolCallContent(
        {
          raw: { content: ["junk", { content: { plan: "nested" } }, { plan: "later" }] },
        },
        WS,
      ),
    ).toEqual({ markdown: "nested" });
    expect(extractPlanToolCallContent({ raw: "str" }, WS)).toEqual({});
    expect(extractPlanToolCallContent({}, WS)).toEqual({});
  });

  it("blank plan fields are skipped; getPlanFileLabel leaf or undefined", () => {
    expect(extractPlanToolCallContent({ input: { plan: "  ", text: "T2" } }, WS)).toEqual({
      markdown: "T2",
    });
    expect(getPlanFileLabel("F:/work/plans/a.md")).toBe("a.md");
    expect(getPlanFileLabel(undefined)).toBeUndefined();
    expect(getPlanFileLabel("")).toBeUndefined();
  });
});

describe("buildNodeReplDisplayModel", () => {
  it("run operation: code from input or JSON-string input, leading blank lines stripped, title filtered", () => {
    const model = buildNodeReplDisplayModel(
      call({
        toolName: "js",
        title: "Compute revenue",
        input: { title: "node_repl run", code: "\n\nconst x = 1;" },
        output: "=> 42",
      }),
    );
    expect(model.operation).toBe("run");
    expect(model.userTitle).toBe("Compute revenue");
    expect(model.code).toBe("const x = 1;");
    expect(model.resultText).toBe("42");

    const fromString = buildNodeReplDisplayModel(
      call({ toolName: "js", input: '{"code":"print(1)","dir":"/mod"}', output: { result: "ok" } }),
    );
    expect(fromString).toMatchObject({
      code: "print(1)",
      moduleDirectory: "/mod",
      resultText: "ok",
    });
  });

  it("reset and add-module-dir operations via builtin and MCP-prefixed names", () => {
    expect(buildNodeReplDisplayModel(call({ toolName: "js_reset" })).operation).toBe("reset");
    expect(
      buildNodeReplDisplayModel(call({ toolName: "mcp__node_repl__js_reset" })).operation,
    ).toBe("reset");
    expect(
      buildNodeReplDisplayModel(
        call({ toolName: "mcp__node_repl__js_add_node_module_dir", input: { path: "/libs" } }),
      ),
    ).toMatchObject({ operation: "add-module-dir", moduleDirectory: "/libs" });
    expect(
      buildNodeReplDisplayModel(call({ toolName: "js_add_node_module_dir", input: { dir: "/d2" } }))
        .moduleDirectory,
    ).toBe("/d2");
    expect(buildNodeReplDisplayModel(call({ kind: "something-else" })).operation).toBe("run");
  });

  it("implementation titles (js/javascript/node repl) are suppressed; raw input title rescues snapshot", () => {
    expect(
      buildNodeReplDisplayModel(call({ title: "JavaScript REPL", input: { code: "1" } })).userTitle,
    ).toBeUndefined();
    expect(
      buildNodeReplDisplayModel(
        call({ title: "js", raw: { rawInput: { title: "Real job", code: "2" } } }),
      ).userTitle,
    ).toBe("Real job");
  });

  it("result text extraction: completion markers stripped anywhere, nested content/logs/value, numbers", () => {
    expect(
      buildNodeReplDisplayModel(call({ output: { logs: "log line", result: "=> 7" } })).resultText,
    ).toBe("log line\n7");
    expect(
      buildNodeReplDisplayModel(
        call({
          output: [
            { type: "text", text: "hello" },
            { type: "text", value: "world" },
          ],
        }),
      ).resultText,
    ).toBe("hello\nworld");
    expect(buildNodeReplDisplayModel(call({ output: 42 })).resultText).toBe("42");
    expect(buildNodeReplDisplayModel(call({ output: { stdout: "std" } })).resultText).toBe("std");
  });

  it("persisted-output envelope becomes persistedResult + preview text; empty preview omitted", () => {
    const text =
      "<persisted-output>\nOutput too large (2.1 MB). Full output saved to: /tmp/out.txt\n\nPreview (first 100):\npreview body\n</persisted-output>";
    expect(buildNodeReplDisplayModel(call({ output: text }))).toMatchObject({
      resultText: "preview body",
      persistedResult: { artifactPath: "/tmp/out.txt", sizeLabel: "2.1 MB" },
    });
    const emptyPreview =
      "<persisted-output>\nOutput too large (9 KB). Full output saved to: /tmp/o\n\nPreview (x):\n\n</persisted-output>";
    const model = buildNodeReplDisplayModel(call({ output: emptyPreview }));
    expect(model.persistedResult?.artifactPath).toBe("/tmp/o");
    expect(model.resultText).toBeUndefined();
  });

  it("images: legacy base64 and MCP content forms, dedup, invalid mime dropped, placeholder lines removed only with images", () => {
    const model = buildNodeReplDisplayModel(
      call({
        output: {
          content: [
            { type: "image", data: "AAAA", mimeType: "image/png" },
            { type: "image", data: "AAAA", mimeType: "image/png" },
            { type: "image", data: "BBBB", mimeType: "text/plain" },
            { type: "text", text: "[Attached image/1]\nvisible" },
          ],
          images: [{ base64: "CCCC", mimeType: "image/jpeg", src: "data:x" }],
        },
      }),
    );
    expect(model.images).toEqual([
      { base64: "AAAA", mimeType: "image/png" },
      { base64: "CCCC", mimeType: "image/jpeg", src: "data:x" },
    ]);
    expect(model.resultText).toBe("visible");
    const noImages = buildNodeReplDisplayModel(call({ output: "[Attached image/1]\nvisible" }));
    expect(noImages.resultText).toBe("[Attached image/1]\nvisible");
    const onlyPlaceholder = buildNodeReplDisplayModel(
      call({
        output: {
          content: [
            { type: "image", data: "AA", mimeType: "image/gif" },
            { type: "text", text: "[Attached image/1]" },
          ],
        },
      }),
    );
    expect(onlyPlaceholder.resultText).toBeUndefined();
  });

  it("error: direct error wins, failed status extracts nested error with name prefix and stack, completed ignores output errors", () => {
    expect(buildNodeReplDisplayModel(call({ error: "  direct fail " })).error).toEqual({
      summary: "direct fail",
    });
    const failed = buildNodeReplDisplayModel(
      call({
        status: "failed",
        output: { error: { name: "TypeError", message: "bad type", stack: "at x" } },
      }),
    );
    expect(failed.error).toEqual({ summary: "TypeError: bad type", stack: "at x" });
    const alreadyPrefixed = buildNodeReplDisplayModel(
      call({ status: "failed", output: { message: "TypeError: bad", name: "TypeError" } }),
    );
    expect(alreadyPrefixed.error?.summary).toBe("TypeError: bad");
    const completed = buildNodeReplDisplayModel(
      call({ status: "completed", output: { error: "ignored" } }),
    );
    expect(completed.error).toBeUndefined();
    expect(
      buildNodeReplDisplayModel(call({ status: "failed", output: "string failure" })).error,
    ).toEqual({
      summary: "string failure",
    });
  });

  it("browser turn-end display source is detected deeply (and cycles do not hang)", () => {
    expect(
      buildNodeReplDisplayModel(
        call({
          raw: { result: { nested: [{ kind: "node_repl_images", source: "browser_turn_end" }] } },
        }),
      ).displaySource,
    ).toBe("browser_turn_end");
    const cyclic: Record<string, unknown> = { kind: "other" };
    cyclic.self = cyclic;
    expect(buildNodeReplDisplayModel(call({ raw: cyclic })).displaySource).toBeUndefined();
    expect(buildNodeReplDisplayModel(call({})).images).toEqual([]);
  });
});

describe("isShellToolCallAwaitingCommand", () => {
  it("shell kinds with no extractable command await; any command form clears", () => {
    expect(isShellToolCallAwaitingCommand({ kind: "Bash", input: undefined })).toBe(true);
    expect(isShellToolCallAwaitingCommand({ kind: "Bash", input: {} })).toBe(true);
    expect(isShellToolCallAwaitingCommand({ kind: "Bash", input: { command: "ls" } })).toBe(false);
    expect(isShellToolCallAwaitingCommand({ kind: "Bash", input: { command: "  " } })).toBe(true);
    expect(isShellToolCallAwaitingCommand({ kind: "Bash", input: "git status" })).toBe(false);
    expect(isShellToolCallAwaitingCommand({ kind: "Bash", input: { cmd: "pwd" } })).toBe(false);
    expect(isShellToolCallAwaitingCommand({ kind: "Bash", input: { script: "echo hi" } })).toBe(
      false,
    );
  });

  it("unwraps shell -lc / powershell wrappers and argv arrays; separators alone are not commands", () => {
    expect(
      isShellToolCallAwaitingCommand({ kind: "Bash", input: { command: '/bin/zsh -lc "ls -la"' } }),
    ).toBe(false);
    expect(
      isShellToolCallAwaitingCommand({ kind: "Bash", input: { command: "bash -lc ls" } }),
    ).toBe(false);
    expect(
      isShellToolCallAwaitingCommand({
        kind: "Bash",
        input: { command: "powershell -Command Get-Date" },
      }),
    ).toBe(false);
    expect(
      isShellToolCallAwaitingCommand({ kind: "Bash", input: { command: ["bash", "-lc", "ls"] } }),
    ).toBe(false);
    expect(isShellToolCallAwaitingCommand({ kind: "Bash", input: [{ cmd: "make" }] })).toBe(false);
    expect(isShellToolCallAwaitingCommand({ kind: "Bash", input: { command: "&& ;" } })).toBe(true);
    expect(isShellToolCallAwaitingCommand({ kind: "Bash", input: { parsed_cmd: "find ." } })).toBe(
      false,
    );
  });

  it("non-shell tools never await a command", () => {
    expect(isShellToolCallAwaitingCommand({ kind: "Read", input: undefined })).toBe(false);
    expect(isShellToolCallAwaitingCommand({ kind: "Grep", input: {} })).toBe(false);
  });
});
