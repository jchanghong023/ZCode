import { describe, expect, it } from "bun:test";
import {
  decodeFilePathUriEscapes,
  getPathLeaf,
  isAbsoluteFilePath,
  joinFilePath,
  toFileUrl,
} from "../../../packages/ui/src/lib/path.js";
import {
  normalizeWorkspaceRelativeFilePath,
  parseMarkdownFileLinkTarget,
  resolveMarkdownFileLink,
} from "../../../packages/ui/src/lib/markdownFileLink.js";
import { toWorkspaceRelativePath } from "../../../packages/ui/src/lib/taskChangeSummary.js";
import { getWorkspaceKey } from "../../../packages/ui/src/lib/workspaceKey.js";
import {
  normalizePath,
  resolveIconName,
  trimTrailingSeparator,
} from "../../../packages/ui/src/lib/fileDisplayHelpers.js";
import {
  FileDisplayIcon,
  FileDisplayInline,
  getFileDisplayPath,
  resolveFileDisplayDescriptor,
} from "../../../packages/ui/src/lib/fileDisplay.js";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

describe("path leaf and absoluteness", () => {
  it("returns the last segment for windows, posix and trailing-separator paths", () => {
    expect(getPathLeaf("C:\\Users\\a\\report.docx")).toBe("report.docx");
    expect(getPathLeaf("/home/a/b.ts/")).toBe("b.ts");
    expect(getPathLeaf("a/b/c")).toBe("c");
    expect(getPathLeaf("\\\\server\\share\\f.png")).toBe("f.png");
  });
  it("falls back to the original input when there is no segment", () => {
    expect(getPathLeaf("/")).toBe("/");
    expect(getPathLeaf("")).toBe("");
    expect(getPathLeaf("///")).toBe("///");
  });
  it("recognises posix, drive-letter and UNC absolutes only", () => {
    expect(isAbsoluteFilePath("/a/b")).toBe(true);
    expect(isAbsoluteFilePath("C:\\a")).toBe(true);
    expect(isAbsoluteFilePath("c:/a")).toBe(true);
    expect(isAbsoluteFilePath("\\\\host\\share")).toBe(true);
    expect(isAbsoluteFilePath("a/b")).toBe(false);
    expect(isAbsoluteFilePath("C:a")).toBe(false);
    expect(isAbsoluteFilePath("\\a")).toBe(false);
    expect(isAbsoluteFilePath("")).toBe(false);
  });
});

describe("decodeFilePathUriEscapes", () => {
  it("decodes %20 but preserves %2F separators", () => {
    expect(decodeFilePathUriEscapes("/ws/my%20proj/a%2Fb.ts")).toBe("/ws/my proj/a%2Fb.ts");
  });
  it("leaves plain paths untouched and survives malformed escapes", () => {
    expect(decodeFilePathUriEscapes("/plain/p.ts")).toBe("/plain/p.ts");
    // decodeURI("%E0%A4%A") throws URIError -> original returned
    expect(decodeFilePathUriEscapes("/x/%E0%A4%A")).toBe("/x/%E0%A4%A");
  });
});

describe("joinFilePath", () => {
  it("returns base for empty child and child itself for absolute child", () => {
    expect(joinFilePath("/ws", "")).toBe("/ws");
    expect(joinFilePath("/ws", "/abs/f.ts")).toBe("/abs/f.ts");
    expect(joinFilePath("/ws", "C:\\abs\\f.ts")).toBe("C:\\abs\\f.ts");
  });
  it("joins with the base separator convention and trims redundant separators", () => {
    expect(joinFilePath("/ws/", "src/a.ts")).toBe("/ws/src/a.ts");
    expect(joinFilePath("C:\\ws\\", "\\src\\a.ts")).toBe("C:\\ws\\src\\a.ts");
    expect(joinFilePath("C:/ws", "src/a.ts")).toBe("C:/ws/src/a.ts");
  });
});

describe("toFileUrl", () => {
  it("builds drive-letter file URLs and escapes # and ?", () => {
    expect(toFileUrl("C:\\dir\\index#v2.html")).toBe("file:///C:/dir/index%23v2.html");
    expect(toFileUrl("C:\\dir\\a?b.txt")).toBe("file:///C:/dir/a%3Fb.txt");
    expect(toFileUrl("D:\\a b\\f.txt")).toBe("file:///D:/a%20b/f.txt");
  });
  it("builds UNC file URLs without an empty host", () => {
    expect(toFileUrl("\\\\server\\share\\f.txt")).toBe("file://server/share/f.txt");
    expect(toFileUrl("\\\\\\\\server\\\\share\\\\f.txt")).toBe("file://server/share/f.txt");
  });
  it("handles posix absolute and relative paths", () => {
    expect(toFileUrl("/home/a/f.txt")).toBe("file:///home/a/f.txt");
    expect(toFileUrl("rel/f.txt")).toBe("rel/f.txt");
  });
});

describe("markdown file link target parsing", () => {
  it("extracts line+column, line-only and hash-line suffixes", () => {
    expect(parseMarkdownFileLinkTarget("src/a.ts:12:3")).toEqual({
      path: "src/a.ts",
      lineNumber: 12,
      columnNumber: 3,
    });
    expect(parseMarkdownFileLinkTarget("src/a.ts:12")).toEqual({
      path: "src/a.ts",
      lineNumber: 12,
      columnNumber: null,
    });
    expect(parseMarkdownFileLinkTarget("src/a.ts#L12-L20")).toEqual({
      path: "src/a.ts",
      lineNumber: 12,
      columnNumber: null,
    });
  });
  it("decodes escapes once and strips balanced quotes", () => {
    expect(parseMarkdownFileLinkTarget("/ws/a%20b/%2520.ts")).toEqual({
      path: "/ws/a b/%20.ts",
      lineNumber: null,
      columnNumber: null,
    });
    expect(parseMarkdownFileLinkTarget('"src/a.ts"').path).toBe("src/a.ts");
  });
  it("parses file:// URLs including windows drive and UNC hosts", () => {
    expect(parseMarkdownFileLinkTarget("file:///C:/ws/a.ts").path).toBe("C:/ws/a.ts");
    expect(parseMarkdownFileLinkTarget("file://server/share/a.ts").path).toBe(
      "//server/share/a.ts",
    );
    expect(parseMarkdownFileLinkTarget("file:///home/a.ts").path).toBe("/home/a.ts");
    expect(parseMarkdownFileLinkTarget("file://localhost/home/a.ts").path).toBe("/home/a.ts");
  });
});

describe("normalizeWorkspaceRelativeFilePath", () => {
  it("normalises dots and internal dotdot", () => {
    expect(normalizeWorkspaceRelativeFilePath("./src/./a.ts")).toBe("src/a.ts");
    expect(normalizeWorkspaceRelativeFilePath("src/sub/../a.ts")).toBe("src/a.ts");
    expect(normalizeWorkspaceRelativeFilePath("src\\a.ts")).toBe("src/a.ts");
    expect(normalizeWorkspaceRelativeFilePath("")).toBe("");
  });
  it("rejects escapes above the workspace root", () => {
    expect(normalizeWorkspaceRelativeFilePath("../secret.ts")).toBeNull();
    expect(normalizeWorkspaceRelativeFilePath("src/../../secret.ts")).toBeNull();
  });
});

describe("resolveMarkdownFileLink", () => {
  const ws = "/repo";
  it("resolves ./ and bare relative hrefs inside the workspace", () => {
    expect(resolveMarkdownFileLink(ws, "./src/a.ts:3")).toEqual({
      path: "/repo/src/a.ts",
      lineNumber: 3,
      columnNumber: null,
    });
    expect(resolveMarkdownFileLink(ws, "src/a.ts")).toEqual({
      path: "/repo/src/a.ts",
      lineNumber: null,
      columnNumber: null,
    });
    expect(resolveMarkdownFileLink(ws, "src/sub/../a.ts")?.path).toBe("/repo/src/a.ts");
  });
  it("rejects relative hrefs escaping the workspace or lacking a workspace", () => {
    expect(resolveMarkdownFileLink(ws, "./../outside.ts")).toBeNull();
    expect(resolveMarkdownFileLink(undefined, "./src/a.ts")).toBeNull();
    expect(resolveMarkdownFileLink(ws, "./")).toBeNull();
  });
  it("passes through absolute paths and windows absolutes, rejects ~ paths", () => {
    expect(resolveMarkdownFileLink(ws, "/elsewhere/a.ts")?.path).toBe("/repo/elsewhere/a.ts");
    expect(resolveMarkdownFileLink(ws, "/repo/src/a.ts")?.path).toBe("/repo/src/a.ts");
    expect(resolveMarkdownFileLink(ws, "/usr/bin/tool")?.path).toBe("/usr/bin/tool");
    expect(resolveMarkdownFileLink(ws, "C:\\ws\\a.ts")?.path).toBe("C:/ws/a.ts");
    expect(resolveMarkdownFileLink(ws, "~/a.ts")).toBeNull();
    expect(resolveMarkdownFileLink(ws, "~other/a.ts")).toBeNull();
  });
  it("treats /C:/ harden form only for windows workspaces", () => {
    expect(resolveMarkdownFileLink("C:\\ws", "/C:/ws/a.ts")?.path).toBe("C:/ws/a.ts");
    expect(resolveMarkdownFileLink(ws, "/C:/ws/a.ts")).toBeNull();
    expect(resolveMarkdownFileLink(undefined, "/C:/ws/a.ts")).toBeNull();
  });
  it("rejects plain names, anchors, parent hrefs and schemes", () => {
    expect(resolveMarkdownFileLink(ws, "a.ts")).toBeNull();
    expect(resolveMarkdownFileLink(ws, "#section")).toBeNull();
    expect(resolveMarkdownFileLink(ws, "../a.ts")).toBeNull();
    expect(resolveMarkdownFileLink(ws, "https://example.com/a.ts")).toBeNull();
  });
  it("uses backslash separator for windows workspaces", () => {
    expect(resolveMarkdownFileLink("C:\\ws", "./src\\a.ts")?.path).toBe("C:\\ws\\src\\a.ts");
  });
});

describe("toWorkspaceRelativePath", () => {
  it("strips exact and case-insensitive workspace prefixes", () => {
    expect(toWorkspaceRelativePath("/repo", "/repo/src/a.ts")).toBe("src/a.ts");
    expect(toWorkspaceRelativePath("/repo/", "/repo/a.ts")).toBe("a.ts");
    expect(toWorkspaceRelativePath("C:\\Repo", "c:\\repo\\src\\a.ts")).toBe("src/a.ts");
    expect(toWorkspaceRelativePath("/repo", "/repo")).toBe("repo");
    expect(toWorkspaceRelativePath("/repo", "/other/a.ts")).toBe("/other/a.ts");
    expect(toWorkspaceRelativePath("/rep", "/repo/a.ts")).toBe("/repo/a.ts");
  });
});

describe("workspace key and file display helpers", () => {
  it("prefers trimmed identity, falls back to path", () => {
    expect(getWorkspaceKey("/ws", " id-1 ")).toBe("id-1");
    expect(getWorkspaceKey("/ws", "  ")).toBe("/ws");
    expect(getWorkspaceKey("/ws")).toBe("/ws");
    expect(getWorkspaceKey("/ws", null)).toBe("/ws");
  });
  it("normalises separators and picks icons by extension", () => {
    expect(normalizePath("C:\\a\\b")).toBe("C:/a/b");
    expect(trimTrailingSeparator("/a/b///")).toBe("/a/b");
    expect(resolveIconName("photo.PNG")).toBe("image");
    expect(resolveIconName("x.tsx")).toBe("code");
    expect(resolveIconName("data.json")).toBe("code");
    expect(resolveIconName("notes.md")).toBe("document");
    expect(resolveIconName("archive.zip")).toBe("document");
  });
  it("builds display descriptors relative to a base path", () => {
    const d = resolveFileDisplayDescriptor("/ws/src/a.tsx", { basePath: "/ws" });
    expect(d.fileName).toBe("a.tsx");
    expect(d.filePath).toBe("src/");
    expect(d.fileIcon).toBe("code");
    expect(d.normalizedPath).toBe("/ws/src/a.tsx");
    const bare = resolveFileDisplayDescriptor("a.tsx");
    expect(bare.filePath).toBeNull();
    const dir = resolveFileDisplayDescriptor("/ws/src", { kind: "directory" });
    expect(dir.fileIcon).toBe("folder");
  });
  it("renders the inline component with and without icon/path spans", () => {
    const withPath = renderToStaticMarkup(
      createElement(FileDisplayInline, { path: "/ws/src/a.tsx", options: { showFilePath: true } }),
    );
    expect(withPath).toContain("a.tsx");
    expect(withPath).toContain("/ws/src/");
    expect(withPath).toContain("<img");
    const bare = renderToStaticMarkup(
      createElement(FileDisplayInline, { path: "/ws/src/a.tsx", options: { showIcon: false } }),
    );
    expect(bare).not.toContain("<img");
    expect(bare).toContain("a.tsx");
    const icon = renderToStaticMarkup(createElement(FileDisplayIcon, { src: "x.svg", size: 24 }));
    expect(icon).toContain('width="24"');
    expect(icon).toContain('src="x.svg"');
  });
  it("getFileDisplayPath strips base or keeps absolute paths", () => {
    expect(getFileDisplayPath("/ws/src/a.ts", "/ws")).toBe("src/a.ts");
    expect(getFileDisplayPath("/ws")).toBe("/ws");
    expect(getFileDisplayPath("src/a.ts")).toBe("src/a.ts");
    expect(getFileDisplayPath("/ws", "/ws")).toBe("ws");
  });
});
