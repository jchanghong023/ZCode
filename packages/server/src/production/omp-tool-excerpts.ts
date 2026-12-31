import { stripVTControlCharacters } from "node:util";
import { PROTOCOL_V4_LIMITS, type ToolCallRow } from "@zcode/shared/zcode-protocol-v4";
import { nativeRecord as record } from "./omp-native-events.js";

const limit = 4096;
const clipped = "\n…（内容已截断）…";
const redact = "{redacted}";

// Tool content has already passed through the SDK, but its stdout, exceptions and
// third-party result text are not themselves a public data contract.
function redactToolText(text: string): string {
  return (
    stripVTControlCharacters(text)
      .replace(/(?![\t\n])\p{Cc}/gu, "")
      .replace(
        /-----BEGIN [^-\n]*PRIVATE KEY-----[\s\S]*?(?:-----END [^-\n]*PRIVATE KEY-----|$)/gu,
        redact,
      )
      // The host, path, userinfo and parameters may all identify internal resources.
      .replace(/\b[A-Za-z][A-Za-z0-9+.-]*:\/\/[^\s"'`<>]+/gu, "{address}")
      .replace(
        /\b(?:localhost|[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:local|internal|intranet|invalid|lan|corp|localhost)|(?:\d{1,3}\.){3}\d{1,3})(?::\d{1,5})?\b/giu,
        "{address}",
      )
      .replace(
        /\[(?:[\da-f]{0,4}:){2,}[\da-f:.]*\](?::\d+)?|(?<![\w:])(?:[\da-f]{0,4}:){2,7}[\da-f]{0,4}(?![\w:])/giu,
        "{address}",
      )
      .replace(/(^|[\s"'`(=:;])(?:[A-Za-z]:[\\/]|\\\\|\/)[^\s"'`<>()[\]{};,]+/gu, "$1{path}")
      .replace(/\b[\w.+-]+@[\w.-]+\.[a-z]{2,}\b/giu, "{email}")
      .replace(
        /^([ \t]*(?:set-cookie|cookie|authorization|proxy-authorization)[ \t]*:).*/gimu,
        `$1 ${redact}`,
      )
      // 只在字段开头尝试匹配，避免对长输出的每个后缀反复扫描。
      .replace(
        /(?<![\w.-])([\w.-]*(?:(?:api|access|private|signing|ssh)[_.-]?key|auth(?:orization)?|token|pass(?:word|wd|phrase)?|secret|credential|cookie|session[_.-]?(?:id|key))[\w.-]*["']?\s*[:=]\s*)(?:(?:Bearer|Basic)\s+)?(?:\{redacted\}|"(?:[^"\\]|\\.)*(?:"|$)|'(?:[^'\\]|\\.)*(?:'|$)|[^\s,;\]}]+)/giu,
        `$1${redact}`,
      )
      .replace(
        /(--(?:api[-_]?key|auth(?:orization)?|token|pass(?:word|wd)?|secret|cookie|user|header)\s+|-H\s+)(?:"[^"\n]*(?:"|$)|'[^'\n]*(?:'|$)|[^\s;]+)/giu,
        `$1${redact}`,
      )
      .replace(/\b(?:Bearer|Basic)\s+[^\s"'`,;\]}]+/giu, redact)
      .replace(
        /\b(?:sk|rk|pk)-(?:[A-Za-z0-9_-]{12,})\b|\bgh[pousr]_[A-Za-z0-9]{20,}\b|\bgithub_pat_[A-Za-z0-9_]{20,}\b|\b(?:AKIA|ASIA)[A-Z0-9]{16}\b|\bAIza[0-9A-Za-z_-]{30,}\b|\bxox[baprs]-[A-Za-z0-9-]{10,}\b|\beyJ[A-Za-z0-9_-]+\.eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/gu,
        redact,
      )
  );
}

// 编辑快照不能用普通摘录的 4096 字符前缀计算差异。按整对快照预算脱敏，
// 超预算或差异被脱敏完全抹去时只保留路径，不向消费方提供伪完整快照。
export function ompEditPreview(oldText: string, newText: string, remaining: number) {
  const size = Buffer.byteLength(oldText) + Buffer.byteLength(newText);
  if (size > remaining) return;
  const before = redactToolText(oldText);
  const after = redactToolText(newText);
  if (before === after && oldText !== newText) return;
  const bytes = Math.max(size, Buffer.byteLength(before) + Buffer.byteLength(after));
  if (bytes <= remaining) return { bytes, change: { oldText: before, newText: after } };
}

function withoutBrokenEnd(text: string): string {
  return /[\uD800-\uDBFF]$/u.test(text) ? text.slice(0, -1) : text;
}

export function ompToolText(value: unknown, max = limit): string | undefined {
  if (typeof value !== "string") return;
  // Scan the whole small overrun so a credential overlapping the display boundary
  // is cleaned before we cut it; never expose the partial end of an oversized line.
  const scan = max + limit;
  let source = value;
  if (value.length > scan) {
    source = value.slice(0, scan);
    const line = source.lastIndexOf("\n");
    if (line >= max) source = source.slice(0, line);
  }
  const text = redactToolText(source);
  return value.length <= scan && text.length <= max
    ? text
    : withoutBrokenEnd(text.slice(0, max)) + clipped;
}

function contentText(content: unknown, max: number): string | undefined {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return;
  if (!content.length) return "";
  let text: string | undefined;
  let read = 0;
  for (const value of content) {
    const block = record(value);
    if (block?.type === "text" && typeof block.text === "string") {
      text =
        text === undefined ? block.text : `${text}\n${block.text.slice(0, max + 1 - text.length)}`;
      if (text.length > max) return text;
    }
    if (++read === 128 && read < content.length)
      return text === undefined ? undefined : text + clipped;
  }
  return text;
}

export function ompToolTextExcerpt(content: unknown): ToolCallRow["output"] {
  const text = ompToolText(contentText(content, 2 * limit));
  if (text !== undefined) return { text };
}

export function ompBashOutput(content: unknown): ToolCallRow["output"] {
  const { toolOutputFinalHeadBytes: head, toolOutputFinalTailBytes: tail } = PROTOCOL_V4_LIMITS;
  const scan = 2 * (head + tail);
  const source = contentText(content, scan);
  if (source === undefined) return;
  if (!source) return { text: "" };
  // Keep UTF-8 head/tail inside the existing output budget. If the scan is itself
  // truncated, don't start the tail in the middle of an uninspected line.
  const oversized = source.length > scan;
  const tailRegion = oversized ? source.slice(-tail - limit) : "";
  const tailLine = tailRegion.indexOf("\n");
  const text = redactToolText(oversized ? source.slice(0, head + limit) : source);
  const safeTail = tailLine < 0 ? "" : redactToolText(tailRegion.slice(tailLine + 1));
  const bytes = Buffer.from(text);
  const truncated = oversized || bytes.length > head + tail;
  let output = text;
  if (truncated) {
    const tailBytes = oversized ? Buffer.from(safeTail) : bytes;
    let headEnd = Math.min(head, bytes.length);
    let tailStart = Math.max(0, tailBytes.length - tail);
    while ((bytes[headEnd]! & 0xc0) === 0x80) headEnd--;
    while ((tailBytes[tailStart]! & 0xc0) === 0x80) tailStart++;
    output = `${bytes.toString("utf8", 0, headEnd)}\n…（输出已截断）…\n${tailBytes.toString("utf8", tailStart)}`;
  }
  return { text: "", display: { kind: "bash_output", output, truncated } };
}

const searchFields: Readonly<Record<string, readonly string[]>> = {
  find: ["query", "path", "grep_keywords"],
  grep: ["pattern", "path", "case", "gitignore", "skip"],
  glob: ["path", "pattern", "hidden", "gitignore", "limit"],
  "ast-grep": ["pat", "path", "lang", "skip"],
  web_search: ["query", "queries"],
  fetch: ["url", "urls", "prompt"],
};

function fields(value: unknown, names: readonly string[]) {
  const input = record(value);
  if (!input) return;
  const output: Record<string, unknown> = {};
  for (const name of names) {
    const field = input[name];
    if (typeof field === "string")
      output[name] = ompToolText(field, name === "code" || name === "command" ? limit : 512);
    else if (typeof field === "boolean" || (typeof field === "number" && Number.isFinite(field)))
      output[name] = field;
    else if (Array.isArray(field)) {
      const items = field
        .slice(0, 16)
        .flatMap((item: unknown) => (typeof item === "string" ? [ompToolText(item, 256)] : []));
      if (field.length > 16) items.push(clipped.trim());
      if (items.length) output[name] = items;
    }
  }
  return Object.keys(output).length ? output : undefined;
}

export function ompGeneralInput(name: string, args: unknown, personal: boolean) {
  const input = record(args);
  if (!input) return;
  switch (name) {
    case "eval":
      return fields(
        input,
        personal
          ? ["title", "language", "code", "timeout", "reset"]
          : ["title", "language", "timeout", "reset"],
      );
    case "bash":
      return personal ? fields(input, ["command", "description", "name", "timeout"]) : undefined;
    case "openspec":
      return fields(input, [
        "action",
        "kind",
        "change",
        "id",
        "artifact",
        "path",
        "schema",
        "hook",
        "overview",
        "strict",
        "preview",
      ]);
    case "task": {
      const taskFields = ["name", "task", "agent", "model", "steps", "isolated", "effort"];
      if (!Array.isArray(input.tasks)) return fields(input, taskFields);
      const tasks = input.tasks
        .slice(0, 16)
        .flatMap((item: unknown) => fields(item, taskFields) ?? []);
      const group = fields(input, ["context"]);
      if (tasks.length || group)
        return {
          ...group,
          ...(tasks.length && { tasks }),
          ...(input.tasks.length > 16 && { truncated: true }),
        };
      return;
    }
    case "wait":
      return;
    case "publish_file":
      return personal ? fields(input, ["path"]) : undefined;
    case "vibe_spawn":
      return fields(input, ["cli", "name", "prompt"]);
    case "vibe_send":
    case "vibe_kill":
      return fields(input, ["session"]);
    case "vibe_wait":
      return fields(input, ["sessions", "timeout"]);
    default:
      return fields(
        input,
        Object.hasOwn(searchFields, name)
          ? searchFields[name]!
          : ["title", "description", "query", "pattern", "action", "limit"],
      );
  }
}

function waitOutput(details: unknown): ToolCallRow["output"] {
  const snapshot = record(details);
  if (!Array.isArray(snapshot?.jobs)) return;
  const lines = snapshot.jobs.slice(0, 24).flatMap((value: unknown) => {
    const job = record(value);
    if (!job || !["running", "completed", "failed", "cancelled"].includes(String(job.status)))
      return [];
    const id = ompToolText(job.agentUrlId ?? job.id, 128);
    const detail = ompToolText(
      job.status === "running" ? job.stage : job.status === "failed" ? job.errorText : undefined,
      256,
    );
    return id ? [`${id}: ${job.status}${detail ? ` — ${detail}` : ""}`] : [];
  });
  if (snapshot.jobs.length > 24) lines.push(clipped.trim());
  if (lines.length) return { text: lines.join("\n") };
}

export function ompGeneralOutput(
  name: string,
  content: unknown,
  details: unknown,
  personal: boolean,
): ToolCallRow["output"] {
  if (personal && name === "bash") return ompBashOutput(content);
  const wait = name === "wait" ? waitOutput(details) : undefined;
  if (wait) return wait;
  const raw = contentText(content, 2 * limit);
  if (raw === "" || (name === "eval" && raw?.trim() === "(no output)")) return { text: "" };
  if (!personal) return;
  const text = ompToolText(raw);
  if (text !== undefined) return { text };
}

export function ompBackgroundWork(name: string, details: unknown) {
  if (name !== "task" && name !== "bash" && name !== "eval") return;
  const async = record(record(details)?.async);
  if (async?.type !== name || async.state !== "running") return;
  const workId = ompToolText(async.jobId, 128);
  return { backgrounded: true as const, ...(workId && workId === async.jobId && { workId }) };
}

export function ompFailureExcerpt(content: unknown): string | undefined {
  const raw = contentText(content, 2 * limit);
  if (!raw) return;
  // SDK validation errors append the complete submitted argument object after the
  // diagnostic. Do not expose it or subsequent stack/traceback source lines.
  const diagnostic = raw
    .slice(0, 2 * limit)
    .split(/\n(?:Received arguments:|Arguments:|Raw arguments:|Traceback \(|\s+at )/iu, 1)[0];
  return ompToolText(diagnostic, 1024)?.trim() || undefined;
}
