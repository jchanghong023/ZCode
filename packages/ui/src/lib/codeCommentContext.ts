export interface CodeCommentRange {
  startLine: number;
  endLine: number;
}

export interface CodeCommentComposerAttachment extends CodeCommentPreview {
  workspacePath: string;
  workspaceIdentity?: string;
}

export interface CodeCommentPreview extends CodeCommentRange {
  id: string;
  sourcePath?: string;
  sourceTitle: string;
  selectedText: string;
  comment: string;
}

interface ParsedCodeCommentPrompt {
  visibleContent: string;
  codeCommentAttachments: CodeCommentComposerAttachment[];
}

function getSourceTitle(path: string) {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? path;
}

function parseLineRange(value: string): CodeCommentRange | null {
  const normalized = value.trim().replace(/^L/i, "");
  const match = /^(\d+)(?:\s*-\s*L?(\d+))?$/.exec(normalized);
  if (!match) {
    return null;
  }

  const startLine = Number(match[1]);
  const endLine = Number(match[2] ?? match[1]);
  if (!Number.isFinite(startLine) || !Number.isFinite(endLine)) {
    return null;
  }

  return {
    startLine,
    endLine,
  };
}

function parseCodeCommentItem(
  rawItem: string,
  index: number,
  workspacePath: string,
  workspaceIdentity?: string,
): CodeCommentComposerAttachment | null {
  const fileMatch = /^File:\s*(.+)$/m.exec(rawItem);
  const linesMatch = /^Lines:\s*(.+)$/m.exec(rawItem);
  const selectedTextMatch =
    /Selected text:\s*\n```(?:[^\n`]*)?\n([\s\S]*?)\n```\s*\nComment:\s*\n?([\s\S]*)$/m.exec(
      rawItem,
    );
  if (!fileMatch || !linesMatch || !selectedTextMatch) {
    return null;
  }

  const filePath = fileMatch[1];
  const lines = linesMatch[1];
  const selectedText = selectedTextMatch[1];
  const rawComment = selectedTextMatch[2];
  if (!filePath || !lines || selectedText === undefined || rawComment === undefined) {
    return null;
  }

  const range = parseLineRange(lines);
  if (!range) {
    return null;
  }

  const sourcePath = filePath.trim();
  const comment = rawComment.trim();

  return {
    id: `parsed-code-comment-${index + 1}-${range.startLine}-${range.endLine}`,
    workspacePath,
    ...(workspaceIdentity ? { workspaceIdentity } : {}),
    sourcePath,
    sourceTitle: getSourceTitle(sourcePath),
    startLine: range.startLine,
    endLine: range.endLine,
    selectedText: selectedText.trim(),
    comment,
  };
}

export function parsePromptCodeComments(
  content: string,
  options: {
    workspacePath: string;
    workspaceIdentity?: string;
  },
): ParsedCodeCommentPrompt {
  // 这里不能使用 multiline 的 `$`，否则非贪婪匹配会在第一行 `## Comment 1` 后提前停止，
  // 导致持久化消息无法解析回 comment 附件，只能把原始 markdown 暴露在聊天气泡里。
  const blockMatch = /(?:^|\n\n)# Code comments:\s*\n\n([\s\S]*?)\s*$/.exec(content);
  if (!blockMatch || blockMatch.index < 0) {
    return {
      visibleContent: content,
      codeCommentAttachments: [],
    };
  }

  const rawBlock = blockMatch[1];
  if (rawBlock === undefined) {
    return {
      visibleContent: content,
      codeCommentAttachments: [],
    };
  }
  const rawItems = rawBlock
    .split(/\n(?=## Comment(?:\s+\d+)?\n)/)
    .map((item) => item.trim())
    .filter(Boolean);
  const codeCommentAttachments = rawItems
    .map((item, index) =>
      parseCodeCommentItem(item, index, options.workspacePath, options.workspaceIdentity),
    )
    .filter((item): item is CodeCommentComposerAttachment => item !== null);

  if (codeCommentAttachments.length === 0) {
    return {
      visibleContent: content,
      codeCommentAttachments: [],
    };
  }

  return {
    visibleContent: content.slice(0, blockMatch.index).trimEnd(),
    codeCommentAttachments,
  };
}
