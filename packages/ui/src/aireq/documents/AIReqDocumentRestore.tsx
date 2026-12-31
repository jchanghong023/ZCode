import { useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog.js";
import { Button } from "@/components/ui/button.js";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select.js";
import { formatUserFacingError } from "@/lib/errorMessage.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { createUuid } from "@zcode/shared";
import {
  type AIReqDocumentRestoreBaseline,
  type AIReqMaterialView,
  type AIReqRequirementGroup,
  type AIReqRestoreDocumentInput,
} from "../contract.js";
import { AIReqMarkdownDocument } from "../proposals/AIReqMarkdownDocument.js";
import { materialName } from "./materialName.js";

interface Props {
  group: AIReqRequirementGroup;
  path: string;
  current: AIReqMaterialView;
  baseline: AIReqDocumentRestoreBaseline;
  baselineFile: AIReqDocumentRestoreBaseline["files"][number];
  canRestore: boolean;
  restoreDocument(input: AIReqRestoreDocumentInput): Promise<void>;
  reload(): Promise<void>;
  onClose(): void;
  onRestored(version: number): void;
}

interface VersionChoice {
  number: number;
  confirmedAt: string;
  content: string;
}

function countDifference(before: string, after: string) {
  const a = before.split("\n");
  const b = after.split("\n");
  // 恢复核对会读入整份材料且不设大小上限：先裁掉公共前后缀，再用只保留一条对角线
  // 的 Myers 差异算法求最短编辑脚本长度，避免原整表 LCS 的 O(n*m) 内存卡死或崩溃。
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start += 1;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA -= 1;
    endB -= 1;
  }
  const n = endA - start;
  const m = endB - start;
  if (n === 0) return { added: m, removed: 0 };
  if (m === 0) return { added: 0, removed: n };
  const furthest = new Int32Array(2 * (n + m) + 1);
  const offset = n + m;
  for (let d = 0; d <= n + m; d += 1) {
    for (let k = -d; k <= d; k += 2) {
      let x: number;
      if (k === -d || (k !== d && furthest[offset + k - 1]! < furthest[offset + k + 1]!))
        x = furthest[offset + k + 1]!;
      else x = furthest[offset + k - 1]! + 1;
      let y = x - k;
      while (x < n && y < m && a[start + x] === b[start + y]) {
        x += 1;
        y += 1;
      }
      furthest[offset + k] = x;
      // 编辑脚本长度 d 与行数差可还原增删行数：d = added + removed，m - n = added - removed。
      if (x >= n && y >= m)
        return { added: (d + m - n) / 2, removed: (d - m + n) / 2 };
    }
  }
  return { added: m, removed: n };
}

/** 停止或失败后的人工核对：只比较只读投影，恢复需再次显式确认。 */
export function AIReqDocumentRestore({
  group,
  path,
  current,
  baseline,
  baselineFile,
  canRestore,
  restoreDocument,
  reload,
  onClose,
  onRestored,
}: Props) {
  const { locale } = useZCodeIntl();
  const zh = locale === "zh-CN";
  const [version, setVersion] = useState<number>();
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const cancel = useRef<HTMLButtonElement>(null);
  const confirm = useRef<HTMLButtonElement>(null);

  const choices: VersionChoice[] = group.documentHistory
    .map((snapshot) => {
      const file = snapshot.materials.find((item) => item.path === path && item.content?.trim());
      return file
        ? {
            number: snapshot.number,
            confirmedAt: snapshot.confirmation?.confirmedAt,
            content: file.content!,
          }
        : undefined;
    })
    .filter((choice): choice is VersionChoice => choice !== undefined)
    .sort((a, b) => b.number - a.number);
  const selected = choices.find((choice) => choice.number === version) ?? choices[0];
  const unchanged = baselineFile.sha256 === current.sha256;
  const allowed = canRestore && unchanged && Boolean(selected) && !busy;

  useLayoutEffect(() => {
    cancel.current?.focus({ preventScroll: true });
  }, []);
  useLayoutEffect(() => {
    if (confirming) confirm.current?.focus({ preventScroll: true });
  }, [confirming]);

  async function restore() {
    if (!selected || !allowed) return;
    const operationId = createUuid();
    setBusy(true);
    setError(undefined);
    setConfirming(false);
    try {
      const input: AIReqRestoreDocumentInput = {
        projectId: group.projectId,
        irId: group.id,
        version: selected.number,
        path,
        baselineId: baseline.baselineId,
        expected: baselineFile.sha256,
        operationId,
      };
      await restoreDocument(input);
      // 恢复已提交即宣告实际结果，不再声称“文件已重新读取”；重读失败由面板的读取错误提示。
      onRestored(selected.number);
      onClose();
      await reload();
    } catch (cause) {
      setError(
        formatUserFacingError(cause, zh ? "恢复被拒绝，请重新核对。" : "Restore was rejected. Check again."),
      );
      await reload();
    } finally {
      setBusy(false);
    }
  }

  const selectedContent = selected?.content;
  const difference = useMemo(
    () =>
      selectedContent === undefined
        ? undefined
        : countDifference(current.content ?? "", selectedContent),
    [current.content, selectedContent],
  );
  const fileTitle = `${materialName(path, zh)} · ${path}`;
  const versionTitle = selected ? `V${selected.number}` : "";

  return (
    <section
      role="region"
      aria-label={zh ? "人工核对与恢复" : "Manual check and restore"}
      className="mx-auto flex min-w-0 flex-col gap-3 border-t border-border/60 pt-3 pb-4"
      data-testid="document-restore"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <p role="status" className="text-ui-sm text-foreground">
          {zh ? "停止或失败后的写入核对" : "Review writes left after a stop or failure"}
        </p>
        <p className="text-ui-caption text-foreground-subtle">
          {zh ? "写入基线" : "Captured"}{" "}
          <time dateTime={baseline.capturedAt}>
            {new Date(baseline.capturedAt).toLocaleString(locale, { timeZone: "Asia/Shanghai" })}
          </time>
        </p>
      </div>
      <p className="wrap-anywhere text-ui-caption text-foreground-subtle" data-testid="restore-target">
        {versionTitle
          ? zh
            ? `目标文件 ${path} · 旧版 ${versionTitle}`
            : `Target ${path} · older version ${versionTitle}`
          : zh
            ? `目标文件 ${path}`
            : `Target ${path}`}
      </p>
      {choices.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <Select value={String(selected?.number)} onValueChange={(value) => setVersion(Number(value))}>
            <SelectTrigger
              variant="outline"
              className="h-8 max-w-full min-w-0 text-ui-caption"
              aria-label={zh ? "选择恢复版本" : "Choose restore version"}
              data-testid="restore-version-select"
            >
              <SelectValue>{zh ? `旧版 ${versionTitle}` : `Older version ${versionTitle}`}</SelectValue>
            </SelectTrigger>
            <SelectContent position="popper" align="start">
              {choices.map((choice) => (
                <SelectItem key={choice.number} value={String(choice.number)}>
                  {`V${choice.number} · ${zh ? "已定版" : "Confirmed"}`}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {difference && (
            <span role="status" className="text-ui-caption text-foreground-subtle">
              <span className="text-diff-added">+{difference.added}</span>{" "}
              <span className="text-diff-removed">-{difference.removed}</span>
            </span>
          )}
        </div>
      )}
      <div className="grid min-w-0 grid-cols-1 gap-3 lg:grid-cols-2">
        <div
          role="region"
          aria-label={zh ? "当前文件内容" : "Current file content"}
          className="min-w-0 rounded-md border border-border bg-card p-3"
          data-testid="restore-current"
        >
          <p className="mb-2 text-ui-sm font-medium">{zh ? "当前文件" : "Current file"}</p>
          <div className="max-h-64 min-w-0 overflow-auto">
            <AIReqMarkdownDocument className="h-auto min-w-0 wrap-anywhere">
              {current.content ?? ""}
            </AIReqMarkdownDocument>
          </div>
        </div>
        <div
          role="region"
          aria-label={selected ? `${versionTitle} ${zh ? "旧版内容" : "older content"}` : (zh ? "旧版内容" : "Older content")}
          className="min-w-0 rounded-md border border-border bg-card p-3"
          data-testid="restore-historical"
        >
          <p className="mb-2 text-ui-sm font-medium">
            {zh ? `旧版 ${versionTitle}` : `Older version ${versionTitle}`}
          </p>
          <div className="max-h-64 min-w-0 overflow-auto">
            {selected ? (
              <AIReqMarkdownDocument className="h-auto min-w-0 wrap-anywhere">
                {selected.content}
              </AIReqMarkdownDocument>
            ) : (
              <p role="status" className="text-ui-sm text-foreground-subtle">
                {zh ? "所选版本没有此文件的正文。" : "This file has no content in that version."}
              </p>
            )}
          </div>
        </div>
      </div>
      <p role="status" className="text-ui-caption text-foreground-subtle">
        {zh
          ? "恢复只改写上面这个文件，不编辑定版历史，也不自动定版；期间有其他修改或已定版时会被拒绝。"
          : "Restore replaces only this file. It never edits version history or confirms a version, and is rejected if the file changed or was confirmed meanwhile."}
      </p>
      {!unchanged && (
        <p role="alert" className="text-ui-sm text-destructive">
          {zh ? "文件已有后续修改，请重新核对。" : "The file changed since the capture. Review it again."}
        </p>
      )}
      {!canRestore && (
        <p role="status" className="text-ui-sm text-foreground-subtle">
          {zh ? "你没有恢复此文件的权限。" : "You cannot restore this file."}
        </p>
      )}
      {error && (
        <p role="alert" className="wrap-anywhere text-ui-sm text-destructive">
          {error}
        </p>
      )}
      <div className="flex flex-wrap items-center justify-end gap-2">
        <Button type="button" variant="ghost" ref={cancel} onClick={onClose} data-testid="restore-cancel">
          {zh ? "取消" : "Cancel"}
        </Button>
        <Button
          type="button"
          variant="warning"
          disabled={!allowed}
          onClick={() => setConfirming(true)}
          data-testid="restore-submit"
        >
          {zh ? "恢复所选文件" : "Restore selected file"}
        </Button>
      </div>
      <AlertDialog open={confirming} onOpenChange={setConfirming}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{zh ? "确认恢复旧版？" : "Restore the older version?"}</AlertDialogTitle>
            <AlertDialogDescription>
              {zh
                ? `将 ${fileTitle} 恢复为 ${versionTitle} 的内容。不会修改定版历史，也不会自动定版；若期间有其他修改、已定版或权限变化，恢复会被拒绝。`
                : `Replace ${fileTitle} with the content of ${versionTitle}. Version history is untouched and no version is confirmed. Restore is rejected if the file changed, was confirmed, or permissions changed meanwhile.`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{zh ? "取消" : "Cancel"}</AlertDialogCancel>
            <AlertDialogAction ref={confirm} onClick={() => void restore()} data-testid="restore-confirm">
              {zh ? "确认恢复" : "Confirm restore"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}
