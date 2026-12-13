import type { CSSProperties, HTMLAttributes, ReactNode } from "react";
import { cn } from "@/components/lib/utils.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import {
  getPatchPreviewLineContent,
  parseTruncatedMarkerOmittedLineCount,
  type PatchPreviewLineNumbers,
} from "@/lib/patchDiffPreview.js";
import type { CodePreviewSettings } from "@/store/index.js";

export type LightweightDiffLineKind = "added" | "removed" | "context";

export interface LightweightDiffLineParts {
  content: string;
  kind: LightweightDiffLineKind;
  marker: string;
  raw: string;
}

type LightweightDiffLineStyles = {
  gutterStyle?: CSSProperties;
  lineNumberClassName: string;
  rowStyle?: CSSProperties;
};

export interface LightweightDiffPreviewProps extends Omit<
  HTMLAttributes<HTMLDivElement>,
  "children"
> {
  codePreviewSettings: Pick<
    CodePreviewSettings,
    "fontSizePx" | "showLineNumbers" | "wrapLongLines"
  >;
  lines: readonly string[];
  /**
   * 与 `lines` 对齐的旧/新文件行号。缺失或为 null 时不显示该侧序号，
   * 不能用预览里的第几行冒充文件行号。
   */
  lineNumbers?: readonly PatchPreviewLineNumbers[];
  renderLineContent?: (line: LightweightDiffLineParts, index: number) => ReactNode;
}

export function getLightweightDiffLineParts(line: string): LightweightDiffLineParts {
  if (line.startsWith("+")) {
    return {
      content: getPatchPreviewLineContent(line),
      kind: "added",
      marker: "+",
      raw: line,
    };
  }

  if (line.startsWith("-")) {
    return {
      content: getPatchPreviewLineContent(line),
      kind: "removed",
      marker: "-",
      raw: line,
    };
  }

  if (line.startsWith(" ")) {
    return {
      content: getPatchPreviewLineContent(line),
      kind: "context",
      marker: " ",
      raw: line,
    };
  }

  return {
    content: getPatchPreviewLineContent(line),
    kind: "context",
    marker: "",
    raw: line,
  };
}

function getLightweightDiffLineStyles(kind: LightweightDiffLineKind): LightweightDiffLineStyles {
  if (kind === "added") {
    return {
      lineNumberClassName: "text-diff-added",
      rowStyle: {
        backgroundColor: "color-mix(in srgb, var(--color-diff-added) 14%, transparent)",
        boxShadow: "inset 3px 0 0 var(--color-diff-added)",
      },
      gutterStyle: {
        backgroundColor: "color-mix(in srgb, var(--color-diff-added) 18%, var(--color-background))",
        boxShadow: "inset 3px 0 0 var(--color-diff-added)",
        color: "var(--color-diff-added)",
      },
    };
  }

  if (kind === "removed") {
    return {
      lineNumberClassName: "text-diff-removed",
      rowStyle: {
        backgroundColor: "color-mix(in srgb, var(--color-diff-removed) 14%, transparent)",
        boxShadow: "inset 3px 0 0 var(--color-diff-removed)",
      },
      gutterStyle: {
        backgroundColor:
          "color-mix(in srgb, var(--color-diff-removed) 18%, var(--color-background))",
        boxShadow: "inset 3px 0 0 var(--color-diff-removed)",
        color: "var(--color-diff-removed)",
      },
    };
  }

  return {
    lineNumberClassName: "text-foreground-subtlest",
    gutterStyle: {
      backgroundColor: "var(--color-background)",
    },
  };
}

export function LightweightDiffPreview({
  className,
  codePreviewSettings,
  lines,
  lineNumbers,
  renderLineContent,
  ...props
}: LightweightDiffPreviewProps) {
  const { intl } = useZCodeIntl();

  return (
    <div
      className={cn("w-full min-w-0 overflow-auto bg-background", className)}
      data-lightweight-diff-preview
      {...props}
    >
      <div
        className={cn(
          "min-w-full font-mono leading-relaxed text-foreground",
          !codePreviewSettings.wrapLongLines && "w-max",
        )}
        data-lightweight-diff-scroll-content
        style={{ fontSize: codePreviewSettings.fontSizePx }}
      >
        {lines.map((line, index) => {
          const omittedLineCount = parseTruncatedMarkerOmittedLineCount(line);

          if (omittedLineCount !== null) {
            return (
              <div className="px-3 py-1 text-foreground-subtle" key={index}>
                {intl.formatMessage(
                  { id: "diff.preview.truncatedLines" },
                  { count: String(omittedLineCount) },
                )}
              </div>
            );
          }

          // Bugfix：统一 diff 里以 `\ ` 开头的行是「文件末尾无换行」的协议标记，
          // 不是代码内容。此前会被当成上下文行参与行号和语法高亮，误导用户；
          // 这里与截断标记同样渲染为弱化提示行，不占行号、不走高亮。
          if (line.startsWith("\\ ")) {
            return (
              <div className="px-3 py-1 text-foreground-subtle" key={index}>
                {intl.formatMessage({ id: "diff.preview.noNewline" })}
              </div>
            );
          }

          const lineParts = getLightweightDiffLineParts(line);
          const lineStyles = getLightweightDiffLineStyles(lineParts.kind);
          const lineNumber = lineNumbers?.[index];

          return (
            <div
              className="flex min-w-full w-full"
              data-diff-line-kind={lineParts.kind}
              data-diff-new-line={lineNumber?.newLineNumber ?? undefined}
              data-diff-old-line={lineNumber?.oldLineNumber ?? undefined}
              key={index}
              style={lineStyles.rowStyle}
            >
              {/* 不换行时由内层滚动面统一计算 max-content 宽度。
              如果每行各自 w-max，横向滚动到右侧时短行背景会提前结束，产生黑色断层。 */}
              {codePreviewSettings.showLineNumbers ? (
                // 删除行只标原文件行号，新增行只标修改后文件行号，上下文两列都有；
                // 这样灰度色块和行号都指向真实文件位置，跨 hunk 时按新 hunk 重新定位。
                <span
                  aria-hidden="true"
                  className={cn(
                    "sticky left-0 z-[1] flex w-20 shrink-0 select-none border-r border-border tabular-nums",
                    lineStyles.lineNumberClassName,
                  )}
                  data-diff-line-gutter
                  style={lineStyles.gutterStyle}
                >
                  <span className="w-10 px-1.5 text-right">
                    {lineNumber?.oldLineNumber ?? ""}
                  </span>
                  <span className="w-10 px-1.5 text-right">
                    {lineNumber?.newLineNumber ?? ""}
                  </span>
                </span>
              ) : null}
              <code
                className={cn(
                  "block flex-1 px-3",
                  codePreviewSettings.wrapLongLines
                    ? "whitespace-pre-wrap break-words"
                    : "whitespace-pre",
                )}
              >
                {/* 轻量 diff 用行背景、状态条和行号颜色表达增删；
                不能把 unified diff 的 `+/-/空格` 协议 marker 当成代码内容显示出来。
                颜色之外再给读屏一条行级线索，避免增删只靠颜色可辨。 */}
                {lineParts.kind === "added" ? (
                  <span className="sr-only">
                    {intl.formatMessage({ id: "diff.preview.added" })}
                  </span>
                ) : lineParts.kind === "removed" ? (
                  <span className="sr-only">
                    {intl.formatMessage({ id: "diff.preview.removed" })}
                  </span>
                ) : null}
                {renderLineContent?.(lineParts, index) ?? (lineParts.content || " ")}
              </code>
            </div>
          );
        })}
      </div>
    </div>
  );
}
