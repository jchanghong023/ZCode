import { describe, expect, it } from "bun:test";
import {
  appendZCodeStreamingToolInputDelta,
  buildZCodeStreamingToolInputPreview,
  isZCodeFileStreamingToolInputPreviewTool,
  markZCodeStreamingToolInputPreviewMaterialized,
  shouldMaterializeZCodeStreamingToolInputPreview,
  ZCODE_ACTIVE_STREAMING_TOOL_INPUT_PREVIEW_MIN_INTERVAL_MS,
  ZCODE_ACTIVE_STREAMING_TOOL_INPUT_PREVIEW_MIN_RAW_GROWTH,
  ZCODE_FILE_STREAMING_TOOL_INPUT_PREVIEW_MIN_INTERVAL_MS,
  type ZCodeStreamingToolInputState,
} from "../../../packages/shared/src/streaming-tool-input-preview.js";

describe("appendZCodeStreamingToolInputDelta", () => {
  it("starts a fresh state from undefined", () => {
    expect(appendZCodeStreamingToolInputDelta(undefined, '{"a":')).toEqual({
      deltaCount: 1,
      rawInput: '{"a":',
    });
  });

  it("accumulates raw input, counts deltas and preserves preview bookkeeping without mutating", () => {
    const state: ZCodeStreamingToolInputState = {
      deltaCount: 3,
      lastPreviewAt: 100,
      lastPreviewRawInputLength: 12,
      rawInput: "abc",
    };
    const next = appendZCodeStreamingToolInputDelta(state, "def");
    expect(next).toEqual({
      deltaCount: 4,
      lastPreviewAt: 100,
      lastPreviewRawInputLength: 12,
      rawInput: "abcdef",
    });
    expect(state).toEqual({
      deltaCount: 3,
      lastPreviewAt: 100,
      lastPreviewRawInputLength: 12,
      rawInput: "abc",
    });
  });

  it("empty delta still advances the delta count (eager first-chunk semantics)", () => {
    const next = appendZCodeStreamingToolInputDelta({ rawInput: "x" }, "");
    expect(next).toEqual({ deltaCount: 1, rawInput: "x" });
  });
});

describe("buildZCodeStreamingToolInputPreview", () => {
  it("complete input wins verbatim, even when it is null or falsy", () => {
    expect(buildZCodeStreamingToolInputPreview('{"a":1}', { a: 1 })).toEqual({
      complete: true,
      input: { a: 1 },
      rawInput: '{"a":1}',
    });
    expect(buildZCodeStreamingToolInputPreview("anything", null)).toEqual({
      complete: true,
      input: null,
      rawInput: "anything",
    });
    expect(buildZCodeStreamingToolInputPreview("", 0)).toEqual({
      complete: true,
      input: 0,
      rawInput: "",
    });
  });

  it("parses a complete JSON payload when no complete input is supplied", () => {
    expect(buildZCodeStreamingToolInputPreview('{"file_path":"a.ts","count":2}')).toEqual({
      complete: true,
      input: { file_path: "a.ts", count: 2 },
      rawInput: '{"file_path":"a.ts","count":2}',
    });
    expect(buildZCodeStreamingToolInputPreview("[1,2]")).toMatchObject({
      complete: true,
      input: [1, 2],
    });
  });

  it("extracts known string fields from truncated JSON, decoding escapes", () => {
    const raw = '{"file_path":"src/a.ts","content":"line1\\nline2 \\"quoted\\"","count":3';
    expect(buildZCodeStreamingToolInputPreview(raw)).toEqual({
      complete: false,
      input: { file_path: "src/a.ts", content: 'line1\nline2 "quoted"' },
      rawInput: raw,
    });
  });

  it("extracts closed fields after a truncated earlier field is not required to be complete", () => {
    const raw = '{"path":"docs/plan.md","plan":"# Title\\nbody \\u2014 draft';
    const preview = buildZCodeStreamingToolInputPreview(raw);
    expect(preview.complete).toBe(false);
    expect(preview.input).toEqual({ path: "docs/plan.md", plan: "# Title\nbody — draft" });
  });

  it("trims a dangling escape or partial unicode escape at the truncation point", () => {
    expect(buildZCodeStreamingToolInputPreview('{"content":"abc\\').input).toEqual({
      content: "abc",
    });
    expect(buildZCodeStreamingToolInputPreview('{"content":"abc\\u20').input).toEqual({
      content: "abc",
    });
    expect(buildZCodeStreamingToolInputPreview('{"content":"abc\\u').input).toEqual({
      content: "abc",
    });
  });

  it("only surfaces allow-listed string fields and ignores numbers and unknown keys", () => {
    const raw = '{"command":"ls -la","secret":"hide-me","retries":4,"script":';
    expect(buildZCodeStreamingToolInputPreview(raw).input).toEqual({ command: "ls -la" });
  });

  it("the scan is textual, so a known key nested in an object still surfaces", () => {
    const raw = '{"nested":{"path":"inner.ts"},"command":"ls"';
    expect(buildZCodeStreamingToolInputPreview(raw).input).toEqual({
      path: "inner.ts",
      command: "ls",
    });
  });

  it("falls back to best-effort unescaping when a closed string is not valid JSON", () => {
    // \\x is not a JSON escape, so JSON.parse of the segment fails; the best-effort
    // decoder still resolves the recognised escapes and leaves \\x untouched.
    expect(buildZCodeStreamingToolInputPreview('{"content":"a\\xb\\nnext"').input).toEqual({
      content: "a\\xb\nnext",
    });
  });

  it("returns an empty object preview for garbage or key-less partial input", () => {
    expect(buildZCodeStreamingToolInputPreview("not json at all")).toEqual({
      complete: false,
      input: {},
      rawInput: "not json at all",
    });
    expect(buildZCodeStreamingToolInputPreview("")).toEqual({
      complete: false,
      input: {},
      rawInput: "",
    });
    expect(buildZCodeStreamingToolInputPreview('{"count":')).toMatchObject({
      complete: false,
      input: {},
    });
  });

  it("does not match a field name that is only a suffix of another key", () => {
    // `"file_path"` must not be satisfied by `"target_file_path"`.
    const raw = '{"target_file_path":"other.ts","file_path":"mine.ts"';
    expect(buildZCodeStreamingToolInputPreview(raw).input).toEqual({ file_path: "mine.ts" });
  });
});

describe("isZCodeFileStreamingToolInputPreviewTool", () => {
  it.each(["Write", "write", "WRITE", " Edit ", "edit"])("%j is a file preview tool", (name) => {
    expect(isZCodeFileStreamingToolInputPreviewTool(name)).toBe(true);
  });

  it.each(["Read", "WriteFile", "EditTool", "apply_patch", "", undefined])(
    "%j is not a file preview tool",
    (name) => {
      expect(isZCodeFileStreamingToolInputPreviewTool(name)).toBe(false);
    },
  );
});

describe("shouldMaterializeZCodeStreamingToolInputPreview", () => {
  it("never materializes in background-summary mode, even on the first delta", () => {
    expect(
      shouldMaterializeZCodeStreamingToolInputPreview(
        { rawInput: "x" },
        {
          mode: "background-summary",
          now: 10_000,
        },
      ),
    ).toBe(false);
  });

  it("materializes the eager first delta(s) regardless of timing and size", () => {
    expect(
      shouldMaterializeZCodeStreamingToolInputPreview(
        { rawInput: "x".repeat(50_000) },
        {
          now: 0,
        },
      ),
    ).toBe(true);
    expect(
      shouldMaterializeZCodeStreamingToolInputPreview({ deltaCount: 1, rawInput: "x" }, { now: 0 }),
    ).toBe(true);
  });

  it("file tools are governed only by the one-second window, however large the chunk", () => {
    const state: ZCodeStreamingToolInputState = {
      deltaCount: 5,
      lastPreviewAt: 1_000,
      lastPreviewRawInputLength: 0,
      rawInput: "x".repeat(200_000),
    };
    expect(
      shouldMaterializeZCodeStreamingToolInputPreview(state, { toolName: "Write", now: 1_999 }),
    ).toBe(false);
    expect(
      shouldMaterializeZCodeStreamingToolInputPreview(state, {
        toolName: " write ",
        now: 1_000 + ZCODE_FILE_STREAMING_TOOL_INPUT_PREVIEW_MIN_INTERVAL_MS,
      }),
    ).toBe(true);
  });

  it("non-file tools materialize immediately once raw growth reaches the threshold", () => {
    const state: ZCodeStreamingToolInputState = {
      deltaCount: 5,
      lastPreviewAt: 5_000,
      lastPreviewRawInputLength: 1_000,
      rawInput: "x".repeat(1_000 + ZCODE_ACTIVE_STREAMING_TOOL_INPUT_PREVIEW_MIN_RAW_GROWTH),
    };
    expect(shouldMaterializeZCodeStreamingToolInputPreview(state, { now: 5_001 })).toBe(true);
  });

  it("non-file tools wait for the interval when growth is below the threshold", () => {
    const state: ZCodeStreamingToolInputState = {
      deltaCount: 5,
      lastPreviewAt: 5_000,
      lastPreviewRawInputLength: 0,
      rawInput: "small",
    };
    expect(shouldMaterializeZCodeStreamingToolInputPreview(state, { now: 5_000 })).toBe(false);
    expect(
      shouldMaterializeZCodeStreamingToolInputPreview(state, {
        now: 5_000 + ZCODE_ACTIVE_STREAMING_TOOL_INPUT_PREVIEW_MIN_INTERVAL_MS - 1,
      }),
    ).toBe(false);
    expect(
      shouldMaterializeZCodeStreamingToolInputPreview(state, {
        now: 5_000 + ZCODE_ACTIVE_STREAMING_TOOL_INPUT_PREVIEW_MIN_INTERVAL_MS,
      }),
    ).toBe(true);
  });

  it("interval alone does not materialize a large non-file payload (raw-growth budget)", () => {
    const state: ZCodeStreamingToolInputState = {
      deltaCount: 5,
      lastPreviewAt: 0,
      lastPreviewRawInputLength: 100_000,
      rawInput: "x".repeat(100_100),
    };
    // growth 100 < threshold, interval elapsed, but total raw exceeds the time budget cap.
    expect(shouldMaterializeZCodeStreamingToolInputPreview(state, { now: 999_999 })).toBe(false);
  });

  it("missing bookkeeping defaults to epoch zero", () => {
    expect(
      shouldMaterializeZCodeStreamingToolInputPreview(
        { deltaCount: 9, rawInput: "ab" },
        { now: 1_000 },
      ),
    ).toBe(true);
    expect(
      shouldMaterializeZCodeStreamingToolInputPreview(
        { deltaCount: 9, rawInput: "ab" },
        { now: 0 },
      ),
    ).toBe(false);
  });
});

describe("markZCodeStreamingToolInputPreviewMaterialized", () => {
  it("stamps the preview time and raw length on the state", () => {
    const state: ZCodeStreamingToolInputState = { rawInput: "hello" };
    markZCodeStreamingToolInputPreviewMaterialized(state, 42);
    expect(state).toEqual({ rawInput: "hello", lastPreviewAt: 42, lastPreviewRawInputLength: 5 });
    // A subsequent materialization decision reuses the stamped values.
    expect(
      shouldMaterializeZCodeStreamingToolInputPreview(
        { ...state, deltaCount: 3 },
        { now: 42 + ZCODE_ACTIVE_STREAMING_TOOL_INPUT_PREVIEW_MIN_INTERVAL_MS },
      ),
    ).toBe(true);
  });
});
