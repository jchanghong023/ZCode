import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { isPlainRecord, readStringField } from "@/ToolCallBlocks/fileSummaryTypes.js";
import { ToolDetailSection } from "@/ToolCallBlocks/session/contract.js";
import type { ToolCallBlockRenderContext } from "@/ToolCallBlocks/shared.js";

export function toolRecordText(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  return value == null ? undefined : JSON.stringify(value, null, 2);
}

export function toolRecordInputText(value: unknown): string | undefined {
  if (isPlainRecord(value) && Object.keys(value).length === 0) return;
  if (Array.isArray(value) && value.length === 0) return;
  return toolRecordText(value) || undefined;
}

export function readToolRecordSummary(name: string, input: unknown): string | undefined {
  if (!isPlainRecord(input)) return;
  switch (name.toLowerCase()) {
    case "eval":
      return readStringField(input, ["title"]);
    case "openspec": {
      const { action, change, id, artifact, path, hook, kind } = input;
      return (
        [action, change ?? id, artifact, path, hook, kind]
          .filter((value): value is string => typeof value === "string" && value.trim().length > 0)
          .join(" · ") || undefined
      );
    }
    case "vibe_wait":
      return Array.isArray(input.sessions)
        ? input.sessions.filter((id) => typeof id === "string" && id.trim()).join(", ") || undefined
        : undefined;
    case "vibe_send":
    case "vibe_kill":
      return readStringField(input, ["session"]);
  }
  return readStringField(input, [
    "title",
    "description",
    "name",
    "id",
    "target",
    "query",
    "pattern",
    "pat",
    "path",
  ]);
}

export function readToolRecordResult(
  context: Pick<ToolCallBlockRenderContext, "toolCallNode" | "isPermissionPreview">,
  text?: string,
) {
  if (context.isPermissionPreview) {
    return { text: undefined, backgrounded: false, truncated: false, emptyLabel: undefined };
  }
  const { raw, status, backgrounded } = context.toolCallNode.toolCall;
  const emptyLabel =
    status !== "completed" || backgrounded
      ? undefined
      : text === ""
        ? "chat.toolCall.fallback.noOutput"
        : text === undefined
          ? "chat.toolCall.fallback.noResult"
          : undefined;
  return {
    text,
    backgrounded: backgrounded === true,
    truncated: isPlainRecord(raw) && Boolean(raw.outputTruncated),
    emptyLabel,
  };
}

export function ToolRecordTruncation() {
  const { intl } = useZCodeIntl();
  return (
    <p className="text-ui-sm text-foreground-subtle">
      {intl.formatMessage({ id: "chat.toolCall.outputTruncated" })}
    </p>
  );
}

export function ToolRecordTextSection({
  label,
  text,
  code = false,
}: {
  label: string;
  text: string;
  code?: boolean;
}) {
  return (
    <ToolDetailSection label={label} value={text}>
      <pre className={`whitespace-pre-wrap wrap-anywhere ${code ? "font-mono" : "font-sans"}`}>
        {code ? <code>{text}</code> : text}
      </pre>
    </ToolDetailSection>
  );
}
