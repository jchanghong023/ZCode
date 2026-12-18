import {
  knowledgeFetchDisplaySchema,
  knowledgeSearchDisplaySchema,
  ompKnowledgeOperation,
  type ToolCallRow,
} from "@zcode/shared/zcode-protocol-v4";
import { z } from "zod";
import { nativeRecord } from "./omp-native-events.js";
import { ompToolText } from "./omp-tool-excerpts.js";

const excerptSchema = z.object({
  library: z.string(),
  path: z.string(),
  line_start: z.number().int().positive(),
  line_end: z.number().int().positive(),
  text: z.string(),
  truncated: z.boolean(),
});
const searchSchema = z.object({
  status: z.enum(["ok", "no_published_index"]),
  next_cursor: z.string().nullish(),
  matches: z.array(excerptSchema).max(16),
});
const fetchSchema = excerptSchema.extend({
  next_ref: z.string().nullable(),
  previous_ref: z.string().nullable(),
});

function parseResultText(text: string): unknown {
  // MCP 文本结果可能超过 64 KiB；展示 schema 已按 4096 字符预算裁剪，
  // 入口整卡拒绝会让工具成功却没有行范围、摘录或分页提示。
  if (text.length > 256 * 1024) return;
  const trimmed = text.trim();
  const fenced = /^```(?:json)?\s*\n([\s\S]*?)\n```$/iu.exec(trimmed);
  try {
    return JSON.parse(fenced?.[1] ?? trimmed);
  } catch {
    return undefined;
  }
}

function* resultCandidates(structured: unknown, content: unknown): Generator<unknown> {
  yield structured;
  if (typeof content === "string") yield parseResultText(content);
  if (!Array.isArray(content)) return;
  for (const block of content.slice(0, 128)) {
    if (block?.type === "text" && typeof block.text === "string") yield parseResultText(block.text);
  }
}

function redactExcerpt(excerpt: z.infer<typeof excerptSchema>, budget: number) {
  const redacted = budget ? ompToolText(excerpt.text, budget) ?? "" : "";
  return {
    library: ompToolText(excerpt.library, 480) ?? "",
    path: ompToolText(excerpt.path, 480) ?? "",
    lineStart: excerpt.line_start,
    lineEnd: excerpt.line_end,
    text: redacted.slice(0, budget),
    truncated: excerpt.truncated || excerpt.text.length > budget || redacted.length > budget,
  };
}

export function ompKnowledgeOutput(
  name: string,
  content: unknown,
  structured: unknown,
): ToolCallRow["output"] {
  const operation = ompKnowledgeOperation(name);
  if (!operation) return;

  // SDK 保留结构化对象，也接受只返回 JSON 文本的 MCP 服务。两种形态都只投影展示字段。
  for (const candidate of resultCandidates(structured, content)) {
    if (operation === "search") {
      const matches = nativeRecord(candidate)?.matches;
      if (!Array.isArray(matches) || matches.length > 16) continue;
      const parsed = searchSchema.safeParse(candidate);
      if (!parsed.success) continue;
      let remaining = 4096;
      const excerpts = parsed.data.matches.map((match) => {
        const excerpt = redactExcerpt(match, remaining);
        remaining -= Math.min(remaining, match.text.length);
        return excerpt;
      });
      const display = knowledgeSearchDisplaySchema.safeParse({
        kind: "knowledge_search",
        status: parsed.data.status,
        matches: excerpts,
        hasNext: Boolean(parsed.data.next_cursor),
      });
      if (display.success) return { text: "", display: display.data };
    } else {
      const parsed = fetchSchema.safeParse(candidate);
      if (!parsed.success) continue;
      const display = knowledgeFetchDisplaySchema.safeParse({
        kind: "knowledge_fetch",
        excerpt: redactExcerpt(parsed.data, 4096),
        hasNext: Boolean(parsed.data.next_ref),
        hasPrevious: Boolean(parsed.data.previous_ref),
      });
      if (display.success) return { text: "", display: display.data };
    }
  }
}
