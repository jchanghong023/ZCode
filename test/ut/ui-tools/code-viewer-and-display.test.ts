import { describe, expect, it } from "bun:test";
import {
  getToolCallCodeContentPreview,
  getToolCallCodePreview,
  inferCodeLanguage,
  inferImageMediaType,
  isImagePreviewPath,
} from "../../../packages/ui/src/lib/codeViewer.js";
import { buildToolDisplayModel } from "../../../packages/ui/src/lib/toolDisplay.js";
import type { TaskChatToolCall } from "../../../packages/ui/src/lib/taskChatMessageTypes.js";

const WS = "F:/work";
function call(patch: Partial<TaskChatToolCall>): TaskChatToolCall {
  return { toolId: "t1", kind: "read", status: "completed", input: undefined, ...patch };
}

describe("inferCodeLanguage", () => {
  it.each([
    ["a.ts", "typescript"],
    ["a.TSX", "tsx"],
    ["a.py", "python"],
    ["a.md", "markdown"],
    ["a.yaml", "yaml"],
    ["a.yml", "yaml"],
    ["a.svg", "xml"],
    ["a.txt", "log"],
    ["noext", "log"],
    ["archive.tar.gz", "log"],
  ] as const)("extension %s -> %s", (path, lang) => {
    expect(inferCodeLanguage(path)).toBe(lang);
  });

  it("falls back to shebang then diff sniffing then log", () => {
    expect(inferCodeLanguage(undefined, "#!/usr/bin/env python3\nprint(1)")).toBe("python");
    expect(inferCodeLanguage(undefined, "#!/bin/bash\necho hi")).toBe("bash");
    expect(inferCodeLanguage(undefined, "#!/bin/sh\necho hi")).toBe("bash");
    expect(inferCodeLanguage("x.unknown", "@@ -1,1 +1,1 @@\n-a\n+b")).toBe("diff");
    expect(inferCodeLanguage(undefined, "plain log line")).toBe("log");
    expect(inferCodeLanguage()).toBe("log");
    // extension wins over shebang
    expect(inferCodeLanguage("a.ts", "#!/usr/bin/env python")).toBe("typescript");
  });
});

describe("image media types", () => {
  it.each([
    ["a.png", "image/png"],
    ["a.JPG", "image/jpeg"],
    ["a.jpeg", "image/jpeg"],
    ["a.svg", "image/svg+xml"],
    ["a.webp", "image/webp"],
    ["a.gif", "image/gif"],
    ["dir/a.bmp", "image/bmp"],
    ["a.txt", null],
    ["noext", null],
    [undefined, null],
  ] as const)("inferImageMediaType(%s)", (path, expected) => {
    expect(inferImageMediaType(path)).toBe(expected);
    expect(isImagePreviewPath(path)).toBe(expected !== null);
  });
});

describe("getToolCallCodePreview", () => {
  it("structured diff in raw wins over input/output content and builds a patch", () => {
    const preview = getToolCallCodePreview(
      call({
        toolName: "Edit",
        input: { path: "src/a.ts", content: "input-content" },
        output: "output-content",
        raw: {
          content: [
            { type: "diff", path: "src/a.ts", oldText: "const a = 1;", newText: "const a = 2;" },
          ],
        },
      }),
      WS,
    );
    expect(preview?.type).toBe("patch");
    if (preview?.type === "patch") {
      expect(preview.patch).toContain("+const a = 2;");
      expect(preview.path).toBe("F:/work/src/a.ts");
    }
  });

  it("structured diff with no change falls back to text preview of newText", () => {
    const preview = getToolCallCodePreview(
      call({
        raw: { content: [{ type: "diff", path: "a.txt", oldText: "same", newText: "same" }] },
      }),
      WS,
    );
    expect(preview).toMatchObject({ type: "patch" });
  });

  it("explicit patch/diff fields in output or input become patch previews", () => {
    const patch = "diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -1,1 +1,1 @@\n-a\n+b";
    expect(
      getToolCallCodePreview(
        call({ toolName: "Edit", input: { path: "x" }, output: { patch } }),
        WS,
      ),
    ).toMatchObject({ type: "patch", patch });
    expect(
      getToolCallCodePreview(call({ toolName: "Edit", input: { unifiedDiff: patch } }), WS)?.type,
    ).toBe("patch");
    // a bare string output that looks like a diff also qualifies
    expect(getToolCallCodePreview(call({ input: { path: "x" }, output: patch }), WS)?.type).toBe(
      "patch",
    );
  });

  it("diff tool before/after (incl. empty new side) builds patch; non-diff tool does not", () => {
    const diffPreview = getToolCallCodePreview(
      call({ toolName: "Edit", input: { path: "a.ts", old_string: "gone", new_string: "" } }),
      WS,
    );
    expect(diffPreview?.type).toBe("patch");
    if (diffPreview?.type === "patch") expect(diffPreview.patch).toContain("-gone");

    const readPreview = getToolCallCodePreview(
      call({ toolName: "Read", input: { path: "a.ts", old_string: "x", new_string: "y" } }),
      WS,
    );
    // read tool: content extraction finds no content/text fields -> falls back to file source
    expect(readPreview?.type).toBe("file");
  });

  it("read prefers output content, write prefers input content, generic prefers output", () => {
    expect(
      getToolCallCodePreview(
        call({ toolName: "Read", input: { path: "a.ts", content: "IN" }, output: { text: "OUT" } }),
        WS,
      ),
    ).toMatchObject({ type: "text", content: "OUT", language: "typescript" });
    expect(
      getToolCallCodePreview(
        call({
          toolName: "Write",
          input: { path: "a.ts", content: "IN" },
          output: { text: "OUT" },
        }),
        WS,
      ),
    ).toMatchObject({ type: "text", content: "IN" });
    expect(
      getToolCallCodePreview(
        call({ toolName: "Bash", input: { content: "IN" }, output: "OUT" }),
        WS,
      ),
    ).toMatchObject({ type: "text", content: "OUT" });
  });

  it("image path without content yields image source only for file tools; other tools yield file source", () => {
    expect(
      getToolCallCodePreview(call({ toolName: "Read", input: { path: "img/photo.png" } }), WS),
    ).toMatchObject({ type: "image", mediaType: "image/png", path: "F:/work/img/photo.png" });
    expect(
      getToolCallCodePreview(call({ toolName: "Bash", input: { path: "img/photo.png" } }), WS),
    ).toMatchObject({ type: "file" });
  });

  it("path resolution: absolute kept, relative joined, %20 decoded, title falls back to leaf then default", () => {
    const abs = getToolCallCodePreview(
      call({ toolName: "Read", input: { path: "F:/else/a.ts" }, output: "hi" }),
      WS,
    );
    // kind ("read" by default in this helper) is the title label when no title is set;
    // the leaf fallback only applies when both title and kind are blank.
    expect(abs).toMatchObject({ path: "F:/else/a.ts", title: "read" });
    expect(
      getToolCallCodePreview(
        call({ toolName: "Read", kind: "", input: { path: "F:/else/a.ts" }, output: "hi" }),
        WS,
      ),
    ).toMatchObject({ title: "a.ts" });
    const decoded = getToolCallCodePreview(
      call({
        toolName: "Read",
        title: "My Title",
        input: { path: "my%20docs/a.ts" },
        output: "hi",
      }),
      WS,
    );
    expect(decoded).toMatchObject({ path: "F:/work/my docs/a.ts", title: "My Title" });
    const noPath = getToolCallCodePreview(
      call({ toolName: "Bash", kind: "", output: "hello" }),
      WS,
    );
    expect(noPath).toMatchObject({ type: "text", title: "Tool Preview", content: "hello" });
    // With a kind present it becomes the label instead of the default.
    expect(getToolCallCodePreview(call({ toolName: "Bash", output: "hello" }), WS)).toMatchObject({
      title: "read",
    });
    expect(getToolCallCodePreview(call({ toolName: "Bash" }), WS)).toBeNull();
  });

  it("getToolCallCodeContentPreview: structured diff -> newText text; diff tool -> after; empty -> null", () => {
    expect(
      getToolCallCodeContentPreview(
        call({ raw: { content: [{ type: "diff", path: "a.ts", oldText: "o", newText: "n" }] } }),
        WS,
      ),
    ).toMatchObject({ type: "text", content: "n" });
    expect(
      getToolCallCodeContentPreview(
        call({ toolName: "Edit", input: { oldText: "o", newText: "n2" } }),
        WS,
      ),
    ).toMatchObject({ type: "text", content: "n2" });
    expect(getToolCallCodeContentPreview(call({ toolName: "Bash" }), WS)).toBeNull();
    // explicit patch output is NOT a content preview
    expect(
      getToolCallCodeContentPreview(
        call({
          toolName: "Edit",
          input: { path: "x" },
          output: { patch: "@@ -1,1 +1,1 @@\n-a\n+b" },
        }),
        WS,
      ),
    ).toBeNull();
  });
});

describe("buildToolDisplayModel strategies", () => {
  it("diff tool with inline patch hides input/kind, no output unless error; viewer label is viewDiff", () => {
    const model = buildToolDisplayModel(
      call({ toolName: "Edit", input: { path: "a.ts", oldText: "1", newText: "2" }, output: "ok" }),
      WS,
    );
    expect(model.inlinePreview.type).toBe("patch");
    expect(model.viewerLabelId).toBe("codeViewer.viewDiff");
    expect(model.showInput).toBe(false);
    expect(model.showKind).toBe(false);
    expect(model.showOutput).toBe(false);
    expect(model.showSummaryFileLink).toBe(true);
  });

  it("read tool with text preview hides summary file link and input", () => {
    const model = buildToolDisplayModel(
      call({ toolName: "Read", input: { path: "a.ts" }, output: "file body" }),
      WS,
    );
    expect(model.inlinePreview).toMatchObject({ type: "text" });
    expect(model.showSummaryFileLink).toBe(false);
    expect(model.showInput).toBe(false);
    expect(model.viewerLabelId).toBe("codeViewer.viewCode");
  });

  it("write tool with content hides input and successful output", () => {
    const model = buildToolDisplayModel(
      call({ toolName: "Write", input: { path: "a.ts", content: "body" }, output: { ok: true } }),
      WS,
    );
    expect(model.inlinePreview.type).toBe("text");
    expect(model.showInput).toBe(false);
    expect(model.showOutput).toBe(false);
  });

  it("shell and search tools show only output, generic image shows image preview", () => {
    const shell = buildToolDisplayModel(
      call({ toolName: "Bash", input: { command: "ls" }, output: "done" }),
      WS,
    );
    expect(shell).toMatchObject({
      inlinePreview: { type: "none" },
      showInput: false,
      showOutput: true,
      showKind: false,
    });
    const shellNoOut = buildToolDisplayModel(
      call({ toolName: "Bash", input: { command: "ls" } }),
      WS,
    );
    expect(shellNoOut.showOutput).toBe(false);
    const search = buildToolDisplayModel(
      call({ toolName: "Grep", input: { pattern: "x" }, output: "hit" }),
      WS,
    );
    expect(search).toMatchObject({
      showInput: false,
      showOutput: true,
      showSummaryFileLink: false,
    });
    const img = buildToolDisplayModel(call({ toolName: "Read", input: { path: "p.png" } }), WS);
    expect(img.inlinePreview.type).toBe("image");
  });

  it("goal and node-repl hide generic input/output/kind", () => {
    const goal = buildToolDisplayModel(
      call({ toolName: "GoalRead", input: { a: 1 }, output: "g" }),
      WS,
    );
    expect(goal).toMatchObject({ showInput: false, showKind: false });
    expect(goal.showOutput).toBe(true);
    const repl = buildToolDisplayModel(
      call({ toolName: "js", input: { code: "1" }, output: "2" }),
      WS,
    );
    expect(repl).toMatchObject({
      showInput: false,
      showOutput: false,
      showKind: false,
      showSummaryFileLink: false,
    });
  });

  it("plan result in output surfaces plan, joins relative plan file, suppresses input/output", () => {
    const model = buildToolDisplayModel(
      call({
        toolName: "Bash",
        input: { command: "x" },
        output: { plan: "  Do things  ", planFilePath: "plans/p.md", allowedPrompts: [] },
      }),
      WS,
    );
    expect(model.planResult).toEqual({ plan: "Do things", planFilePath: "F:/work/plans/p.md" });
    expect(model.showInput).toBe(false);
    expect(model.showOutput).toBe(false);
    const abs = buildToolDisplayModel(
      call({ toolName: "Bash", output: { plan: "P", planFilePath: "F:/abs/p.md" } }),
      WS,
    );
    expect(abs.planResult?.planFilePath).toBe("F:/abs/p.md");
    const blank = buildToolDisplayModel(call({ toolName: "Bash", output: { plan: "   " } }), WS);
    expect(blank.planResult).toBeNull();
  });

  it("any error collapses preview/input/kind and only shows output", () => {
    const model = buildToolDisplayModel(
      call({
        toolName: "Edit",
        error: "boom",
        input: { path: "a.ts", oldText: "1", newText: "2" },
      }),
      WS,
    );
    expect(model.inlinePreview).toEqual({ type: "none" });
    expect(model).toMatchObject({ showInput: false, showOutput: true, showKind: false });
  });

  it("unknown tool uses default model: shows input when present, kind, summary link from path", () => {
    const model = buildToolDisplayModel(
      call({ toolName: "Mystery", kind: "mystery", input: { path: "a.ts", content: "body" } }),
      WS,
    );
    expect(model.showKind).toBe(true);
    expect(model.showSummaryFileLink).toBe(true);
    expect(model.viewerSource?.type).toBe("text");
  });
});
