import { computeLineChangeStat } from "@zcode/shared";
import { getPathLeaf } from "@/lib/path.js";
import { resolveFileDisplayDescriptor } from "@/lib/fileDisplay.js";
import { buildUnifiedDiff } from "@/lib/toolDiffPreview.js";
import {
  buildFallbackRawToolCallFileSummary,
  hasWritableToolSemantic,
  inferEditOperation,
  type EditKindSource,
} from "@/ToolCallBlocks/fileSummaryHeuristics.js";
import {
  type EditOperationKind,
  type RawToolCallFileSummary,
  isPlainRecord,
  normalizeSingleFilePatch,
  readFileTextField,
  readRawToolCallInput,
  readRawToolCallChanges,
  readStringField,
  readStructuredDiffBlock,
  readUnifiedDiffField,
} from "@/ToolCallBlocks/fileSummaryTypes.js";

export { inferEditOperation } from "@/ToolCallBlocks/fileSummaryHeuristics.js";

function readFileDiffDisplays(value: unknown): Record<string, unknown>[] {
  if (!isPlainRecord(value)) {
    return [];
  }

  const display = isPlainRecord(value.display) ? value.display : value;
  if (display.kind === "file_diff") {
    return [display];
  }
  if (display.kind !== "file_diffs" || !Array.isArray(display.files)) {
    return [];
  }
  return display.files.filter(isPlainRecord);
}

function readDisplayStructuredPatch(display: Record<string, unknown>, fileLabel: string) {
  const structuredPatch = display.structuredPatch;
  if (!Array.isArray(structuredPatch)) {
    return null;
  }

  const hunks: string[] = [];
  for (const hunk of structuredPatch) {
    if (!isPlainRecord(hunk) || !Array.isArray(hunk.lines)) {
      continue;
    }

    const oldStart = typeof hunk.oldStart === "number" ? hunk.oldStart : 1;
    const oldLines = typeof hunk.oldLines === "number" ? hunk.oldLines : 1;
    const newStart = typeof hunk.newStart === "number" ? hunk.newStart : 1;
    const newLines = typeof hunk.newLines === "number" ? hunk.newLines : 1;
    const lines = hunk.lines.filter((line): line is string => typeof line === "string");
    hunks.push(`@@ -${oldStart},${oldLines} +${newStart},${newLines} @@`);
    hunks.push(...lines);
  }

  return hunks.length > 0
    ? [`--- a/${fileLabel}`, `+++ b/${fileLabel}`, ...hunks].join("\n")
    : null;
}

function readDisplayFileDiffSummaries(
  source: EditKindSource | undefined,
  ...values: unknown[]
): RawToolCallFileSummary[] {
  const summaries: RawToolCallFileSummary[] = [];
  const seenPaths = new Set<string>();
  // Bugfix：display 只证明发生过文件变更，不能一律标成 Edited。write 新建（或 delete）
  // 经结构化 display 时也要显示 Wrote/Deleted，与无 display 时的推断路径保持一致。
  const operationKind = inferEditOperation([], [], source) ?? "edit";
  const actionLabel =
    operationKind === "write" ? "Created" : operationKind === "delete" ? "Deleted" : "Edited";

  for (const value of values) {
    for (const display of readFileDiffDisplays(value)) {
      const path = readStringField(display, ["filePath", "file_path", "path"]);
      if (!path || seenPaths.has(path)) {
        continue;
      }

      seenPaths.add(path);
      const descriptor = resolveFileDisplayDescriptor(path);
      // ZCode agent 的 edit/write/apply_patch 工具会把真实 diff 放在
      // rawOutput.display(file_diff/file_diffs)。summary 和工具轨迹必须复用这份结构化事实，
      // 否则会出现工具行能展开 diff、底部摘要却只能显示“无法预览”的分叉。
      summaries.push({
        path,
        actionLabel,
        operationKind,
        fileName: descriptor.fileName,
        filePath: descriptor.filePath,
        fileIconSrc: descriptor.fileIconSrc,
        changeStat: {
          added:
            typeof display.additions === "number" ? Math.max(0, Math.round(display.additions)) : 0,
          removed:
            typeof display.deletions === "number" ? Math.max(0, Math.round(display.deletions)) : 0,
        },
        patch: readDisplayStructuredPatch(display, getPathLeaf(path)),
        // structuredPatch 自带 oldStart/newStart，是本次改动的真实文件坐标。
        patchLineNumbersKnown: true,
      });
    }
  }

  return summaries;
}

export function readRawToolCallFileSummaries(
  raw: unknown,
  source?: EditKindSource,
): RawToolCallFileSummary[] {
  if (source && !hasWritableToolSemantic(source)) {
    // renderer 分流会把“存在 rawFileSummaries”视为 edit 证据。
    // 如果非写类工具也从 raw.changes 抽摘要，就会把 search / explore / execute 误导到 edit/delete。
    // 这里先按 kind/toolName 过滤，只允许明确写类工具继续读取文件变更摘要。
    return [];
  }

  if (!isPlainRecord(raw)) {
    const displaySummaries = readDisplayFileDiffSummaries(source, source?.output);
    return displaySummaries.length > 0
      ? displaySummaries
      : buildFallbackRawToolCallFileSummary(source);
  }

  const rawInput = readRawToolCallInput(raw);
  const rawOutput = isPlainRecord(raw.rawOutput) ? raw.rawOutput : null;
  const displaySummaries = readDisplayFileDiffSummaries(
    source,
    raw,
    rawInput,
    rawOutput,
    source?.output,
  );
  if (displaySummaries.length > 0) {
    return displaySummaries;
  }

  const rawDiffs = Array.isArray(raw.content)
    ? raw.content
        .map((item) => readStructuredDiffBlock(item))
        .filter(
          (diff): diff is { path?: string; oldText: string; newText: string } =>
            diff !== null && typeof diff.path === "string",
        )
    : [];

  const { directChanges, rawInputChanges, rawOutputChanges } = readRawToolCallChanges(raw);

  const orderedPaths = new Set<string>();
  for (const diff of rawDiffs) {
    if (diff.path) {
      orderedPaths.add(diff.path);
    }
  }
  if (directChanges) {
    for (const path of Object.keys(directChanges)) {
      orderedPaths.add(path);
    }
  }
  if (rawInputChanges) {
    for (const path of Object.keys(rawInputChanges)) {
      orderedPaths.add(path);
    }
  }
  if (rawOutputChanges) {
    for (const path of Object.keys(rawOutputChanges)) {
      orderedPaths.add(path);
    }
  }

  const summaries: RawToolCallFileSummary[] = [];
  for (const path of orderedPaths) {
    const diff = rawDiffs.find((item) => item.path === path);
    const change = rawOutputChanges?.[path] ?? rawInputChanges?.[path] ?? directChanges?.[path];
    const changeType =
      isPlainRecord(change) && typeof change.type === "string" ? change.type : undefined;
    const operationKind: EditOperationKind =
      changeType === "add"
        ? "write"
        : changeType === "update"
          ? "update"
          : changeType === "delete"
            ? "delete"
            : "edit";
    const actionLabel =
      changeType === "add" ? "Created" : changeType === "delete" ? "Deleted" : "Edited";
    const oldText =
      diff?.oldText ??
      (isPlainRecord(change)
        ? readFileTextField(change, [
            "oldText",
            "old_string",
            "oldString",
            "before",
            "old_content",
            "oldContent",
          ])
        : undefined);
    const newText =
      diff?.newText ??
      (isPlainRecord(change)
        ? readFileTextField(change, [
            "newText",
            "new_string",
            "newString",
            "after",
            "new_content",
            "newContent",
            "content",
          ])
        : undefined);
    const descriptor = resolveFileDisplayDescriptor(path);
    let changeStat: { added: number; removed: number } | undefined;
    if (oldText !== undefined && newText !== undefined) {
      changeStat = computeLineChangeStat(oldText, newText);
    } else if (changeType === "add" && newText !== undefined) {
      changeStat = computeLineChangeStat(null, newText);
    } else if (changeType === "delete" && oldText !== undefined) {
      changeStat = computeLineChangeStat(oldText, "");
    }
    const explicitPatch = normalizeSingleFilePatch(readUnifiedDiffField(change), getPathLeaf(path));
    const patch =
      explicitPatch ??
      (oldText || newText
        ? buildUnifiedDiff(oldText ?? "", newText ?? "", getPathLeaf(path))
        : null);
    // OMP 的 changes[path].oldText/newText 是完整快照，结构化 diff 同样带文件坐标；
    // 旧式 old_string/new_string 只是局部替换片段，不能把片段序号当成文件行号。
    const patchLineNumbersKnown =
      explicitPatch !== undefined ||
      diff !== undefined ||
      (isPlainRecord(change) &&
        typeof change.oldText === "string" &&
        typeof change.newText === "string");

    summaries.push({
      path,
      actionLabel,
      operationKind,
      fileName: descriptor.fileName,
      filePath: descriptor.filePath,
      fileIconSrc: descriptor.fileIconSrc,
      changeStat,
      patch,
      patchLineNumbersKnown,
    });
  }

  return summaries.length > 0 ? summaries : buildFallbackRawToolCallFileSummary(source);
}
