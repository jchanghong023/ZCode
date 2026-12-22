import { describe, expect, it } from "bun:test";
import { getPermissionRequestPreview } from "../../../packages/shared/src/permission-request-preview.js";

const preview = (
  raw: unknown,
  extra: { title?: string; description?: string; kind?: string } = {},
) =>
  getPermissionRequestPreview({
    title: extra.title,
    description: extra.description ?? "desc",
    kind: extra.kind ?? "kind",
    raw,
  });

describe("title resolution", () => {
  it("prefers title, then description, then kind, collapsing whitespace", () => {
    expect(preview(null, { title: "  Run   tests ", description: "d", kind: "k" }).title).toBe(
      "Run tests",
    );
    expect(preview(null, { description: "  Do  it ", kind: "k" }).title).toBe("Do it");
    expect(
      getPermissionRequestPreview({ kind: "shell", raw: null } as Parameters<
        typeof getPermissionRequestPreview
      >[0]).title,
    ).toBe("shell");
  });

  it("falls back to 'permission' when every label normalises to empty; a blank title does not fall through", () => {
    // ?? only skips null/undefined: a whitespace-only title normalises to empty and lands on the fallback.
    expect(preview(null, { title: "   ", description: "real desc" }).title).toBe("permission");
    expect(preview(null, { description: "   " }).title).toBe("permission");
  });
});

describe("command extraction", () => {
  it("reads command keys case-insensitively and joins trailing stringified args", () => {
    expect(preview({ command: "npm", args: ["test", "--watch"] }).command).toBe("npm test --watch");
    expect(preview({ CMD: "ls", argv: ["-la", "/tmp"] }).command).toBe("ls -la /tmp");
    expect(preview({ script: "make build", arguments: [1, true] }).command).toBe(
      "make build 1 true",
    );
    expect(preview({ ShellCommand: "echo hi" }).command).toBe("echo hi");
  });

  it("ignores object args, keeps CRLF-normalised multi-line commands, and skips blank commands", () => {
    expect(preview({ command: "run", args: [{ name: "x" }, "ok"] }).command).toBe("run ok");
    expect(preview({ command: "line1\r\nline2\r\n" }).command).toBe("line1\nline2");
    expect(preview({ command: "   ", cmd: "fallback" }).command).toBe("fallback");
  });

  it("the input/rawInput wrapper is the search root; rawInput beats input", () => {
    // When a wrapper exists, sibling fields of the raw payload are not searched for commands.
    expect(preview({ command: "outer", input: { command: "inner" } }).command).toBe("inner");
    expect(
      preview({ rawInput: { command: "from-raw" }, input: { command: "from-input" } }).command,
    ).toBe("from-raw");
    expect(preview({ input: { command: "from-input" } }).command).toBe("from-input");
    // Within the chosen source, a direct command beats a nested one.
    expect(preview({ input: { command: "outer", nested: { command: "inner" } } }).command).toBe(
      "outer",
    );
  });

  it("finds commands nested under params/toolCall and inside arrays", () => {
    expect(preview({ params: { nested: { command: "deep" } } }).command).toBe("deep");
    expect(preview({ toolCall: [{ command: "array-item" }] }).command).toBe("array-item");
    expect(preview({ wrapper: { list: [{ script: "in-array" }] } }).command).toBe("in-array");
  });

  it("a bare string raw payload is the command; whitespace-only strings are not", () => {
    expect(preview("ls -la").command).toBe("ls -la");
    expect(preview({ input: "make test" }).command).toBe("make test");
    expect(preview("   ")).toMatchObject({ command: null, scope: "generic" });
    // Bare strings under arbitrary keys are not commands.
    expect(preview({ note: "ls -la" }).command).toBeNull();
  });

  it("survives cyclic raw payloads", () => {
    const raw: Record<string, unknown> = { command: "cycle-safe" };
    raw.self = raw;
    expect(preview(raw).command).toBe("cycle-safe");
    const cyclicOnly: Record<string, unknown> = {};
    cyclicOnly.loop = cyclicOnly;
    expect(preview(cyclicOnly)).toMatchObject({ command: null, scope: "generic" });
  });
});

describe("file path extraction", () => {
  it("collects every recognised path key, case-insensitively, in traversal order", () => {
    const result = preview({
      path: "src/a.ts",
      File_Path: "src/b.ts",
      files: ["src/c.ts"],
      targets: "src/d.ts",
      location: ["src/e.ts"],
      filename: "src/f.ts",
    });
    expect(result.filePaths).toEqual([
      "src/a.ts",
      "src/b.ts",
      "src/c.ts",
      "src/d.ts",
      "src/e.ts",
      "src/f.ts",
    ]);
    expect(result.scope).toBe("file");
  });

  it("ignores cwd/directory/workingDirectory at any depth", () => {
    const result = preview({
      cwd: "/should/not/appear",
      directory: "/also/not",
      workingDirectory: "/nor/this",
      input: { path: "real/file.ts", cwd: "/nested/not-either" },
    });
    expect(result.filePaths).toEqual(["real/file.ts"]);
  });

  it("descends into nested records and objects stored under path keys", () => {
    expect(preview({ input: { params: { file_path: "deep/file.ts" } } }).filePaths).toEqual([
      "deep/file.ts",
    ]);
    // A record under a path key contributes its path property plus all string leaf values.
    expect(preview({ target: { path: "one.ts", other: "two.ts" } }).filePaths).toEqual([
      "one.ts",
      "two.ts",
    ]);
    expect(preview({ paths: [{ path: "listed.ts" }] }).filePaths).toEqual(["listed.ts"]);
  });

  it("normalises inline whitespace, deduplicates, and caps at six paths", () => {
    const result = preview({
      paths: ["a  b.ts", "a b.ts", "  spaced.ts  ", "3.ts", "4.ts", "5.ts", "6.ts", "7.ts"],
    });
    expect(result.filePaths).toEqual(["a b.ts", "spaced.ts", "3.ts", "4.ts", "5.ts", "6.ts"]);
  });

  it("non-string scalar path values are ignored (numbers only stringify inside args)", () => {
    expect(preview({ path: 42, files: [true, "kept.ts"] }).filePaths).toEqual(["kept.ts"]);
  });
});

describe("file changes extraction", () => {
  it("collects add/update entries from changes records, deeply nested", () => {
    const result = preview({
      changes: { "a.ts": { type: "add" }, "b.ts": { type: "update" } },
      input: { changes: { "c.ts": { type: "add" } } },
    });
    expect(result.fileChanges).toEqual([
      { path: "a.ts", type: "add" },
      { path: "b.ts", type: "update" },
      { path: "c.ts", type: "add" },
    ]);
    // fileChange is only set when there is exactly one change.
    expect(result.fileChange).toBeNull();
  });

  it("exposes the sole change as fileChange", () => {
    const result = preview({ changes: { "only.ts": { type: "update" } } });
    expect(result.fileChange).toEqual({ path: "only.ts", type: "update" });
  });

  it("ignores unknown change types and non-record change values but still deduplicates", () => {
    const result = preview({
      outer: {
        changes: {
          "a.ts": { type: "delete" },
          "b.ts": "add",
          "c.ts": { type: "add" },
        },
      },
      again: { changes: { "c.ts": { type: "add" }, "c.ts2": { type: "update" } } },
    });
    expect(result.fileChanges).toEqual([
      { path: "c.ts", type: "add" },
      { path: "c.ts2", type: "update" },
    ]);
  });

  it("same path with a different change type is not a duplicate", () => {
    const result = preview({
      one: { changes: { "a.ts": { type: "add" } } },
      two: { changes: { "a.ts": { type: "update" } } },
    });
    expect(result.fileChanges).toEqual([
      { path: "a.ts", type: "add" },
      { path: "a.ts", type: "update" },
    ]);
  });
});

describe("scope selection", () => {
  it("command scope wins over file scope when both are present", () => {
    const result = preview({ command: "rm x", path: "x.ts" });
    expect(result).toMatchObject({ scope: "command", command: "rm x" });
    expect(result.filePaths).toEqual(["x.ts"]);
  });

  it("file scope when only paths exist, generic otherwise", () => {
    expect(preview({ path: "x.ts" }).scope).toBe("file");
    expect(preview(null)).toEqual({
      title: "desc",
      command: null,
      filePaths: [],
      scope: "generic",
      fileChange: null,
      fileChanges: [],
    });
    expect(preview(undefined).scope).toBe("generic");
    expect(preview(42).scope).toBe("generic");
  });
});
