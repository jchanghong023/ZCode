import type { SubagentRow } from "@zcode/shared/zcode-protocol-v4";

// 错误文本可能包含凭据、完整路径和调用栈。只提取已知类别，绝不把原文交给界面。
export function taskFailureReason(id: string, value: unknown): SubagentRow["failureReason"] {
  if (typeof value !== "string") return;
  const line = value
    .slice(0, 1024)
    .split(/\r?\n/, 1)[0]
    ?.trim()
    .replace(/^Error: /, "");
  if (line === 'Agent "' + id + '" is already owned by another session generation.')
    return "nameConflict";
  if (
    line &&
    /^(?:schema_violation:|invalid output schema:|Output schema validation failed)/i.test(line)
  )
    return "invalidResult";
  if (
    line &&
    /^(?:No (?:available )?model (?:found|available|configured)|Model (?:not found|unavailable):|Could not restore model\b)/i.test(
      line,
    )
  )
    return "modelUnavailable";
}

export function deliveredTaskFailure(id: string, content: unknown): SubagentRow["failureReason"] {
  return taskFailureReason(id, deliveredTaskErrorLine(id, content));
}

// 仅供已配对的 async-result 失败作业使用。多任务通知中严格限定为该 id 的结果块。
export function deliveredTaskErrorLine(id: string, content: unknown): string | undefined {
  const text =
    typeof content === "string"
      ? content
      : Array.isArray(content)
        ? content
            .filter((block) => block?.type === "text" && typeof block.text === "string")
            .map((block) => block.text)
            .join("\n")
        : "";
  // SDK 失败块可能带 meta/error/preview 或 output，不能假设 output 紧跟起始标签。
  const blocks = text.matchAll(
    /<task-result\b([^>]*)>([\s\S]*?)(?:<\/task-result>|(?=<task-result\b)|$)/g
  );
  for (const match of blocks) {
    const attributes = match[1] ?? "";
    const blockId = /\bid="([^"]+)"/.exec(attributes)?.[1];
    const status = /\bstatus="([^"]+)"/.exec(attributes)?.[1];
    if (blockId !== id || !status || !/^failed(?: \(exit \d+\))?$/.test(status)) continue;
    const body = match[2] ?? "";
    const error = /<error>([\s\S]*?)<\/error>/.exec(body)?.[1];
    const errorLine = error?.replace(/^\r?\n/, "").split(/\r?\n/, 1)[0];
    if (errorLine) return errorLine;
    const output = /<(output|preview)\b[^>]*>([\s\S]*?)<\/\1>/.exec(body)?.[2];
    const outputLine = output?.replace(/^\r?\n/, "").split(/\r?\n/, 1)[0];
    if (outputLine) return outputLine;
  }
}
