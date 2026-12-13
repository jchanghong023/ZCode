/* eslint-disable max-lines -- codeViewer 集中维护文件、文本、图片和 diff 预览提取；本次只收敛 tool identity，不顺手拆文件以免扩大回归面。 */
import type { BundledLanguage } from "shiki";
import { type MediaPreviewKind } from "@zcode/shared";
import type { TaskChatToolCall as ChatToolCall } from "@/lib/taskChatMessageTypes.js";
import type { CodeViewerWorkspaceScope } from "@/lib/codeViewerWorkspaceScope.js";
import {
  decodeFilePathUriEscapes,
  getPathLeaf,
  isAbsoluteFilePath,
  joinFilePath,
} from "@/lib/path.js";
import {
  buildUnifiedDiff,
  extractBeforeAfter,
  extractStructuredDiff,
} from "@/lib/toolDiffPreview.js";
import {
  isFileContentWriteToolCall,
  isFileDiffToolCall,
  resolveToolCallIdentity,
} from "@/lib/toolIdentity.js";

export { buildUnifiedDiff } from "@/lib/toolDiffPreview.js";

export interface FileCodeViewerSource extends CodeViewerWorkspaceScope {
  type: "file";
  title: string;
  path: string;
}

export interface CodeReviewAnchor {
  requestId: string;
  title: string;
  body: string;
  priority?: 0 | 1 | 2 | 3;
  startLine?: number;
  endLine?: number;
}

export interface CodeReviewCodeViewerSource extends CodeViewerWorkspaceScope {
  type: "code-review";
  title: string;
  path: string;
  review: CodeReviewAnchor;
}

export interface TextCodeViewerSource extends CodeViewerWorkspaceScope {
  type: "text";
  title: string;
  path?: string;
  content: string;
  language: BundledLanguage;
}

export interface PatchCodeViewerSource extends CodeViewerWorkspaceScope {
  type: "patch";
  title: string;
  path?: string;
  patch: string;
  /**
   * 补丁是否带可信文件坐标。由 old_string/new_string 等片段合成的补丁只有片段内序号，
   * 标记为 false 后预览不显示虚构的文件行号。
   */
  lineNumbersKnown?: boolean;
}

export interface MultiFileDiffCodeViewerSource extends CodeViewerWorkspaceScope {
  type: "multi-file-diff";
  title: string;
  path?: string;
  beforeContent: string;
  afterContent: string;
}
export interface ImageCodeViewerSource extends CodeViewerWorkspaceScope {
  type: "image";
  title: string;
  path: string;
  mediaType: string;
}

export interface MediaCodeViewerSource extends CodeViewerWorkspaceScope {
  type: "media";
  title: string;
  path: string;
  kind: MediaPreviewKind;
  mediaType: string;
  url?: string;
}

/** PPTX 引用反向打开用：元素引用仍需要导航意图，但不再有内联 PPTX 查看器。 */
export interface PptxCodeViewerSource extends CodeViewerWorkspaceScope {
  type: "pptx";
  title: string;
  path: string;
  referenceNavigation?: PptxReferencePreviewNavigation;
}

export interface PptxReferencePreviewNavigation {
  requestId: string;
  pageIndex: number;
  expectedSourceFingerprint: string;
}

export type CodeViewerSource =
  | FileCodeViewerSource
  | CodeReviewCodeViewerSource
  | TextCodeViewerSource
  | PatchCodeViewerSource
  | MultiFileDiffCodeViewerSource
  | ImageCodeViewerSource
  | MediaCodeViewerSource
  | PptxCodeViewerSource;

const EXTENSION_TO_LANGUAGE: Record<string, BundledLanguage> = {
  bash: "bash",
  c: "c",
  cc: "cpp",
  cpp: "cpp",
  css: "css",
  diff: "diff",
  go: "go",
  h: "c",
  htm: "html",
  html: "html",
  java: "java",
  js: "javascript",
  json: "json",
  jsx: "jsx",
  md: "markdown",
  mermaid: "mermaid",
  mmd: "mermaid",
  mjs: "javascript",
  py: "python",
  rb: "ruby",
  rs: "rust",
  sh: "bash",
  sql: "sql",
  svg: "xml",
  text: "log",
  toml: "toml",
  ts: "typescript",
  tsx: "tsx",
  txt: "log",
  xml: "xml",
  yaml: "yaml",
  yml: "yaml",
};

const IMAGE_EXTENSION_TO_MEDIA_TYPE: Record<string, string> = {
  apng: "image/apng",
  avif: "image/avif",
  bmp: "image/bmp",
  gif: "image/gif",
  ico: "image/x-icon",
  jpeg: "image/jpeg",
  jpg: "image/jpeg",
  png: "image/png",
  svg: "image/svg+xml",
  webp: "image/webp",
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function normalizeToolLabel(label: string, fallbackPath?: string) {
  const trimmedLabel = label.trim();
  if (trimmedLabel) {
    return trimmedLabel;
  }

  if (fallbackPath) {
    return getPathLeaf(fallbackPath);
  }

  return "Tool Preview";
}

function findStringField(value: unknown, keys: readonly string[]): string | undefined {
  if (!isRecord(value)) {
    return undefined;
  }

  for (const key of keys) {
    const candidate = value[key];
    if (typeof candidate === "string" && candidate.trim()) {
      return candidate;
    }
  }

  return undefined;
}

function looksLikeDiff(text: string): boolean {
  return /^(diff --git|--- |\+\+\+ |@@ )/m.test(text);
}

function extractDiffText(value: unknown): string | undefined {
  if (typeof value === "string" && looksLikeDiff(value)) {
    return value;
  }

  return findStringField(value, ["diff", "patch", "unifiedDiff", "unified_diff"]);
}

function extractContentText(value: unknown): string | undefined {
  if (typeof value === "string") {
    return value;
  }

  return findStringField(value, [
    "content",
    "text",
    "fileContent",
    "contents",
    "code",
    "result",
    "value",
  ]);
}

function extractRawPath(value: unknown): string | undefined {
  return findStringField(value, [
    "path",
    "filePath",
    "file_path",
    "filename",
    "targetPath",
    "target_path",
    "targetFile",
    "target_file",
    "file",
  ]);
}

function buildTextPreview(
  title: string,
  path: string | undefined,
  content: string,
): TextCodeViewerSource {
  return {
    type: "text",
    title,
    path,
    content,
    language: inferCodeLanguage(path, content),
  };
}

function resolveViewerPath(rawPath: string | undefined, workspacePath: string) {
  if (!rawPath) {
    return undefined;
  }

  const decodedPath = decodeFilePathUriEscapes(rawPath);
  if (isAbsoluteFilePath(decodedPath)) {
    return decodedPath;
  }

  return joinFilePath(workspacePath, decodedPath);
}

export function inferCodeLanguage(path?: string, contentHint?: string): BundledLanguage {
  if (path) {
    const leaf = getPathLeaf(path);
    const extension = leaf.includes(".") ? leaf.split(".").pop()?.toLowerCase() : undefined;
    if (extension && EXTENSION_TO_LANGUAGE[extension]) {
      return EXTENSION_TO_LANGUAGE[extension];
    }
  }

  if (contentHint?.startsWith("#!/")) {
    if (contentHint.includes("python")) {
      return "python";
    }

    if (contentHint.includes("bash") || contentHint.includes("sh")) {
      return "bash";
    }
  }

  if (contentHint && looksLikeDiff(contentHint)) {
    return "diff";
  }

  return "log";
}

export function inferImageMediaType(path?: string): string | null {
  if (!path) {
    return null;
  }

  const leaf = getPathLeaf(path);
  const extension = leaf.includes(".") ? leaf.split(".").pop()?.toLowerCase() : undefined;
  if (!extension) {
    return null;
  }

  return IMAGE_EXTENSION_TO_MEDIA_TYPE[extension] ?? null;
}

export function isImagePreviewPath(path?: string): boolean {
  return inferImageMediaType(path) !== null;
}

export function getToolCallCodePreview(
  toolCall: ChatToolCall,
  workspacePath: string,
): CodeViewerSource | null {
  // 结构化 diff 是工具结果的显式变更事实，优先于 input/output 中的全文预览。
  const structuredDiff = extractStructuredDiff(toolCall.raw);
  const resolvedPath = resolveViewerPath(
    structuredDiff?.path ?? extractRawPath(toolCall.input) ?? extractRawPath(toolCall.output),
    workspacePath,
  );
  const viewerTitle = normalizeToolLabel(toolCall.title ?? toolCall.kind, resolvedPath);
  const identity = resolveToolCallIdentity(toolCall);
  const isDiffTool = isFileDiffToolCall(toolCall, identity);
  const isReadTool = identity.family === "file-read";
  const isWriteTool = isFileContentWriteToolCall(toolCall, identity);

  if (structuredDiff) {
    const patch = buildUnifiedDiff(
      structuredDiff.oldText,
      structuredDiff.newText,
      resolvedPath ? getPathLeaf(resolvedPath) : "preview",
    );

    if (patch) {
      return {
        type: "patch",
        title: viewerTitle,
        path: resolvedPath,
        patch,
      };
    }

    return {
      ...buildTextPreview(viewerTitle, resolvedPath, structuredDiff.newText),
    };
  }

  const explicitPatch = extractDiffText(toolCall.output) ?? extractDiffText(toolCall.input);
  if (explicitPatch) {
    return {
      type: "patch",
      title: viewerTitle,
      path: resolvedPath,
      patch: explicitPatch,
    };
  }

  if (isDiffTool) {
    const beforeAfter = extractBeforeAfter(toolCall.input) ?? extractBeforeAfter(toolCall.output);
    if (beforeAfter) {
      const patch = buildUnifiedDiff(
        beforeAfter.before,
        beforeAfter.after,
        resolvedPath ? getPathLeaf(resolvedPath) : "preview",
      );

      if (patch) {
        return {
          type: "patch",
          title: viewerTitle,
          path: resolvedPath,
          patch,
        };
      }

      return {
        ...buildTextPreview(viewerTitle, resolvedPath, beforeAfter.after),
      };
    }
  }

  const preferredContent = isReadTool
    ? (extractContentText(toolCall.output) ?? extractContentText(toolCall.input))
    : isWriteTool
      ? (extractContentText(toolCall.input) ?? extractContentText(toolCall.output))
      : (extractContentText(toolCall.output) ?? extractContentText(toolCall.input));

  if (preferredContent) {
    return buildTextPreview(viewerTitle, resolvedPath, preferredContent);
  }

  if (
    resolvedPath &&
    (isDiffTool || isReadTool || isWriteTool) &&
    isImagePreviewPath(resolvedPath)
  ) {
    return {
      type: "image",
      title: viewerTitle,
      path: resolvedPath,
      mediaType: inferImageMediaType(resolvedPath) ?? "application/octet-stream",
    };
  }

  if (resolvedPath) {
    return {
      type: "file",
      title: viewerTitle,
      path: resolvedPath,
    };
  }

  return null;
}

export function getToolCallCodeContentPreview(
  toolCall: ChatToolCall,
  workspacePath: string,
): TextCodeViewerSource | null {
  const structuredDiff = extractStructuredDiff(toolCall.raw);
  const resolvedPath = resolveViewerPath(
    structuredDiff?.path ?? extractRawPath(toolCall.input) ?? extractRawPath(toolCall.output),
    workspacePath,
  );
  const viewerTitle = normalizeToolLabel(toolCall.title ?? toolCall.kind, resolvedPath);
  const identity = resolveToolCallIdentity(toolCall);
  const isDiffTool = isFileDiffToolCall(toolCall, identity);
  const isReadTool = identity.family === "file-read";
  const isWriteTool = isFileContentWriteToolCall(toolCall, identity);

  if (structuredDiff) {
    return buildTextPreview(viewerTitle, resolvedPath, structuredDiff.newText);
  }

  if (isDiffTool) {
    const beforeAfter = extractBeforeAfter(toolCall.input) ?? extractBeforeAfter(toolCall.output);
    if (beforeAfter) {
      return buildTextPreview(viewerTitle, resolvedPath, beforeAfter.after);
    }
  }

  const preferredContent = isReadTool
    ? (extractContentText(toolCall.output) ?? extractContentText(toolCall.input))
    : isWriteTool
      ? (extractContentText(toolCall.input) ?? extractContentText(toolCall.output))
      : (extractContentText(toolCall.output) ?? extractContentText(toolCall.input));

  if (!preferredContent) {
    return null;
  }

  return buildTextPreview(viewerTitle, resolvedPath, preferredContent);
}
