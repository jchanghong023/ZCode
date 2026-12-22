import { describe, expect, it } from "bun:test";
import {
  decodeFilePathUriEscapes,
  getPathLeaf,
  isAbsoluteFilePath,
  joinFilePath,
  toFileUrl,
} from "../../../packages/ui/src/lib/path.js";
import { toWorkspaceRelativePath } from "../../../packages/ui/src/lib/taskChangeSummary.js";
import {
  normalizePath,
  resolveIconName,
  trimTrailingSeparator,
} from "../../../packages/ui/src/lib/fileDisplayHelpers.js";
import {
  resolveFileDisplayDescriptor,
  FOLDER_FILE_ICON_SRC,
} from "../../../packages/ui/src/lib/fileDisplay.js";
import {
  getToolCallErrorText,
  normalizeWrappedErrorText,
} from "../../../packages/ui/src/lib/toolError.js";
import { formatUserFacingError } from "../../../packages/ui/src/lib/errorMessage.js";
import { mapToolStatus } from "../../../packages/ui/src/lib/mapToolStatus.js";
import type { TaskChatToolCall } from "../../../packages/ui/src/lib/taskChatMessageTypes.js";

function call(
  patch: Partial<TaskChatToolCall>,
): Pick<TaskChatToolCall, "error" | "output" | "raw" | "status"> {
  return { status: "failed", ...patch };
}

describe("path helpers", () => {
  it.each([
    ["F:\\work\\src\\a.ts", "a.ts"],
    ["/home/u/project/readme.md", "readme.md"],
    ["/home/u/project/", "project"],
    ["a.txt", "a.txt"],
    ["", ""],
    ["/", "/"],
    ["F:\\", "F:"],
  ])("getPathLeaf(%j) = %j", (input, expected) => {
    expect(getPathLeaf(input)).toBe(expected);
  });

  it("isAbsoluteFilePath recognises posix, drive and UNC but not relative", () => {
    expect(isAbsoluteFilePath("/abs/x")).toBe(true);
    expect(isAbsoluteFilePath("C:\\win\\x")).toBe(true);
    expect(isAbsoluteFilePath("c:/win/x")).toBe(true);
    expect(isAbsoluteFilePath("\\\\server\\share\\x")).toBe(true);
    expect(isAbsoluteFilePath("rel/x")).toBe(false);
    expect(isAbsoluteFilePath("./x")).toBe(false);
    expect(isAbsoluteFilePath("C:relative")).toBe(false);
  });

  it("decodeFilePathUriEscapes decodes spaces but preserves %2F separators and bad escapes", () => {
    expect(decodeFilePathUriEscapes("F:/my%20work/a%20b.txt")).toBe("F:/my work/a b.txt");
    expect(decodeFilePathUriEscapes("a%2Fb.txt")).toBe("a%2Fb.txt");
    expect(decodeFilePathUriEscapes("plain.txt")).toBe("plain.txt");
    // malformed percent sequence: decodeURI throws -> original preserved
    expect(decodeFilePathUriEscapes("%E0%A4%A")).toBe("%E0%A4%A");
  });

  it("joinFilePath handles empty child, absolute child and separator styles", () => {
    expect(joinFilePath("/work", "")).toBe("/work");
    expect(joinFilePath("/work", "/abs/x")).toBe("/abs/x");
    expect(joinFilePath("/work/", "src/a.ts")).toBe("/work/src/a.ts");
    expect(joinFilePath("C:\\work", "src\\a.ts")).toBe("C:\\work\\src\\a.ts");
    expect(joinFilePath("C:\\work\\", "\\src\\a.ts")).toBe("C:\\work\\src\\a.ts");
    expect(joinFilePath("/work", "/src/a.ts")).toBe("/src/a.ts");
  });

  it("toFileUrl encodes # and ? in filenames and handles UNC host correctly", () => {
    expect(toFileUrl("F:\\work\\index#v2.html")).toBe("file:///F:/work/index%23v2.html");
    expect(toFileUrl("/home/u/a?b.txt")).toBe("file:///home/u/a%3Fb.txt");
    expect(toFileUrl("\\\\server\\share\\a b.txt")).toBe("file://server/share/a%20b.txt");
    expect(toFileUrl("relative/a.txt")).toBe("relative/a.txt");
  });

  it("toWorkspaceRelativePath: exact, prefix, case-insensitive windows, outside, equal", () => {
    expect(toWorkspaceRelativePath("F:/work", "F:/work/src/a.ts")).toBe("src/a.ts");
    expect(toWorkspaceRelativePath("F:/work/", "F:\\work\\src\\a.ts")).toBe("src/a.ts");
    expect(toWorkspaceRelativePath("F:/work", "F:/work")).toBe("work");
    expect(toWorkspaceRelativePath("f:/Work", "F:/work/src/a.ts")).toBe("src/a.ts");
    expect(toWorkspaceRelativePath("F:/work", "/else/a.ts")).toBe("/else/a.ts");
    // prefix must be a path boundary, not a string prefix
    expect(toWorkspaceRelativePath("F:/work", "F:/work-evil/a.ts")).toBe("F:/work-evil/a.ts");
    expect(toWorkspaceRelativePath("F:/work", "F:/work/")).toBe("work");
  });

  it("fileDisplayHelpers normalize / trim / icon names", () => {
    expect(normalizePath("a\\b\\c")).toBe("a/b/c");
    expect(trimTrailingSeparator("a/b///")).toBe("a/b");
    expect(trimTrailingSeparator("a\\")).toBe("a\\");
    expect(resolveIconName("photo.PNG")).toBe("image");
    expect(resolveIconName("x.svg")).toBe("image");
    expect(resolveIconName("main.tsx")).toBe("code");
    expect(resolveIconName("data.json")).toBe("code");
    expect(resolveIconName("notes.md")).toBe("document");
    expect(resolveIconName("archive.zip")).toBe("document");
  });

  it("resolveFileDisplayDescriptor derives name, dir path and folder icon", () => {
    expect(resolveFileDisplayDescriptor("F:/work/src/a.ts")).toMatchObject({
      fileName: "a.ts",
      filePath: "F:/work/src/",
      normalizedPath: "F:/work/src/a.ts",
      fileIcon: "code",
    });
    expect(resolveFileDisplayDescriptor("a.ts").filePath).toBeNull();
    expect(resolveFileDisplayDescriptor("F:/work/src", { basePath: "F:/work" })).toMatchObject({
      filePath: null,
    });
    expect(resolveFileDisplayDescriptor("F:/work/src/a.ts", { basePath: "F:/work" }).filePath).toBe(
      "src/",
    );
    const folder = resolveFileDisplayDescriptor("checks", { kind: "directory" });
    expect(folder.fileIcon).toBe("folder");
    expect(folder.fileIconSrc).toBe(FOLDER_FILE_ICON_SRC);
  });
});

describe("normalizeWrappedErrorText", () => {
  it("unwraps fenced and tagged wrappers, trims, keeps plain text", () => {
    expect(normalizeWrappedErrorText("```ts\nSyntaxError: x\n```")).toBe("SyntaxError: x");
    expect(normalizeWrappedErrorText("<tool_use_error> boom </tool_use_error>")).toBe("boom");
    expect(normalizeWrappedErrorText("<TOOL_USE_ERROR>boom</TOOL_USE_ERROR>")).toBe("boom");
    expect(normalizeWrappedErrorText("```\n<tool_use_error>boom</tool_use_error>\n```")).toBe(
      "boom",
    );
    expect(normalizeWrappedErrorText("  plain error  ")).toBe("plain error");
    expect(normalizeWrappedErrorText("")).toBe("");
    // unclosed fence is not stripped
    expect(normalizeWrappedErrorText("```\nopen")).toBe("```\nopen");
  });
});

describe("getToolCallErrorText precedence", () => {
  it("direct error wins over output/raw and is unwrapped", () => {
    expect(
      getToolCallErrorText(
        call({ error: " <tool_use_error>direct</tool_use_error> ", output: { error: "other" } }),
      ),
    ).toBe("direct");
    expect(getToolCallErrorText(call({ error: "  ", output: { message: "from-output" } }))).toBe(
      "from-output",
    );
  });

  it("output record error/message, then tagged output string", () => {
    expect(getToolCallErrorText(call({ output: { error: "e1", message: "m1" } }))).toBe("e1");
    expect(getToolCallErrorText(call({ output: { message: "m1" } }))).toBe("m1");
    expect(getToolCallErrorText(call({ output: "<tool_use_error>tagged</tool_use_error>" }))).toBe(
      "tagged",
    );
    // A tag embedded in surrounding text is detected but not unwrapped: only a
    // whole-string tag is stripped by normalizeWrappedErrorText.
    expect(
      getToolCallErrorText(call({ output: "prefix <tool_use_error>tagged</tool_use_error>" })),
    ).toBe("prefix <tool_use_error>tagged</tool_use_error>");
    // plain string output without tag/error is not treated as error by itself
    expect(getToolCallErrorText(call({ output: "just output" }))).toBeUndefined();
  });

  it("rawOutput error/message and tagged rawOutput", () => {
    expect(getToolCallErrorText(call({ raw: { rawOutput: { error: "raw-e" } } }))).toBe("raw-e");
    expect(getToolCallErrorText(call({ raw: { rawOutput: { message: "raw-m" } } }))).toBe("raw-m");
    expect(
      getToolCallErrorText(call({ raw: { rawOutput: "<tool_use_error>rt</tool_use_error>" } })),
    ).toBe("rt");
  });

  it("failed raw status surfaces rawOutput text even when top status is completed", () => {
    expect(
      getToolCallErrorText(
        call({ status: "completed", raw: { status: "failed", rawOutput: "disk full" } }),
      ),
    ).toBe("disk full");
    // not failed -> rawOutput plain text is not an error
    expect(
      getToolCallErrorText(
        call({ status: "completed", raw: { status: "completed", rawOutput: "ok" } }),
      ),
    ).toBeUndefined();
  });

  it("failed tool scans content blocks, nested and flat, skipping non-records", () => {
    expect(
      getToolCallErrorText(
        call({
          raw: {
            content: ["skip", null, { text: "block text" }],
          },
        }),
      ),
    ).toBe("block text");
    expect(
      getToolCallErrorText(
        call({
          raw: { content: [{ content: { error: "", message: "nested" } }] },
        }),
      ),
    ).toBe("nested");
    // completed tool does not scan content blocks
    expect(
      getToolCallErrorText(call({ status: "completed", raw: { content: [{ text: "hi" }] } })),
    ).toBeUndefined();
    expect(getToolCallErrorText(call({ raw: "not-a-record" }))).toBeUndefined();
    expect(getToolCallErrorText(call({}))).toBeUndefined();
  });
});

describe("formatUserFacingError", () => {
  const fb = "fallback-msg";
  it("maps known codes, reasonCode, and message-embedded codes without leaking details", () => {
    expect(
      formatUserFacingError(
        { code: "ECONNREFUSED", message: "connect ECONNREFUSED 127.0.0.1:9" },
        fb,
      ),
    ).toBe("连接暂不可用，请稍后重试。");
    expect(formatUserFacingError({ reasonCode: "ETIMEDOUT", message: "x" }, fb)).toBe(
      "请求超时，请稍后重试。",
    );
    expect(formatUserFacingError("Error: Error: ECONNRESET socket closed", fb)).toBe(
      "连接已中断，请重新连接。",
    );
    expect(
      formatUserFacingError({ code: "fault.command.invalidArguments", message: "secret path" }, fb),
    ).toBe("命令参数无效，请检查后重试。");
  });

  it("business violation and known public messages pass through; unknown falls back", () => {
    expect(
      formatUserFacingError({ code: "BUSINESS_RULE_VIOLATION", message: "余额不足" }, fb),
    ).toBe("余额不足");
    expect(formatUserFacingError("当前服务暂不支持此操作。", fb)).toBe("当前服务暂不支持此操作。");
    expect(formatUserFacingError({ message: "附件不存在。" }, fb)).toBe(
      "附件已不可用，请重新添加文件。",
    );
    expect(formatUserFacingError(new Error("stack with /secret/path"), fb)).toBe(fb);
    expect(formatUserFacingError(null, fb)).toBe(fb);
    expect(formatUserFacingError(42, fb)).toBe(fb);
    expect(formatUserFacingError({ code: "BUSINESS_RULE_VIOLATION", message: "  " }, fb)).toBe(fb);
  });
});

describe("mapToolStatus", () => {
  it.each([
    ["pending", "input-streaming"],
    ["in_progress", "input-available"],
    ["completed", "output-available"],
    ["failed", "output-error"],
    ["stopped", "output-error"],
    ["denied", "output-denied"],
    ["whatever", "input-streaming"],
    ["", "input-streaming"],
  ] as const)("maps %s -> %s", (input, expected) => {
    expect(mapToolStatus(input)).toBe(expected);
  });
});
