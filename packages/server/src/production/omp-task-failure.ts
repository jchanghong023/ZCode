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
    /^(?:No (?:available )?model (?:found|available|configured)|Model (?:not found|unavailable):)/i.test(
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
  const results = text.matchAll(
    /^<task-result id="([^"]+)" [^>\r\n]*status="failed(?: \(exit \d+\))?"[^>\r\n]*>\r?\n<output>\r?\n([^\r\n]+)/gm,
  );
  for (const match of results) if (match[1] === id) return match[2];
}
