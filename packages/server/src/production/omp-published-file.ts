import { publishedFileDisplaySchema, type ToolCallRow } from "@zcode/shared/zcode-protocol-v4";
import type { InstanceStore } from "./instance-store.js";
import { nativeRecord, type OmpRateMessage } from "./omp-native-events.js";
import { publishFile } from "./published-files.js";

export const PUBLISH_FILE_TOOL = "publish_file";
export const PUBLISH_FILE_PROMPT =
  "需要向用户交付生成的文件时，必须调用 publish_file 发布文件。如果一次交付多个文件，先将所有交付文件打成一个 ZIP，再仅调用一次 publish_file，不要拆分为多次发布。不要用服务器本地路径或临时服务代替下载。发布失败时，向用户说明原因，不要声称文件已交付。";

const invalidPath = "发布工具只接受一个文件路径字符串。";
const emptyPath = "发布路径不能为空。";
const publicErrors = new Set([
  invalidPath,
  emptyPath,
  "请选择一个文件。",
  "只能发布单个普通文件。",
  "文件不存在。",
  "无法读取文件。",
  "无法保存文件副本。",
  "会话已不可用。",
]);

function originalPathArgs(
  messages: readonly OmpRateMessage[],
  toolCallId: string,
  params: unknown,
): unknown {
  // OMP 会将数组等非法参数修复为字符串。用原生消息的同一调用核对原始类型，
  // 不将被字符串化的列表误作合法文件名。
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index];
    if (message?.role !== "assistant") continue;
    const content = nativeRecord(message)?.content;
    if (Array.isArray(content)) {
      for (const block of content) {
        const call = nativeRecord(block);
        if (call?.type === "toolCall" && call.id === toolCallId && call.name === PUBLISH_FILE_TOOL)
          return call.arguments;
      }
    }
    break;
  }
  return params;
}

export function ompPublishFileTool(
  store: InstanceStore,
  sessionId: string,
  cwd: string,
  messages: () => readonly OmpRateMessage[],
  canPublishFile?: () => boolean,
) {
  // SDK 的 CustomTool 接受普通 JSON Schema，execute 的 signal 位于第五个参数。
  return {
    name: PUBLISH_FILE_TOOL,
    label: "发布文件",
    description: "发布一个普通文件，供用户从聊天中下载；支持的图片会直接在聊天网页中显示。相对路径以当前工作目录为准。",
    loadMode: "essential" as const,
    approval: "write" as const,
    parameters: {
      type: "object",
      properties: { path: { type: "string", description: "要交付的单个文件路径。" } },
      required: ["path"],
      additionalProperties: false,
    },
    async execute(
      toolCallId: string,
      params: unknown,
      _onUpdate: unknown,
      _context: unknown,
      signal?: AbortSignal,
    ) {
      const raw = nativeRecord(originalPathArgs(messages(), toolCallId, params));
      const path = nativeRecord(params)?.path;
      if (typeof raw?.path !== "string" || typeof path !== "string") throw new Error(invalidPath);
      if (!path.trim()) throw new Error(emptyPath);
      const details = await publishFile(store, sessionId, cwd, path, signal, canPublishFile);
      return { content: [{ type: "text" as const, text: "文件已发布，用户可在聊天中下载。" }], details };
    },
  };
}

export function ompPublishedFileOutput(
  toolName: string,
  details: unknown,
): ToolCallRow["output"] {
  if (toolName !== PUBLISH_FILE_TOOL) return;
  const display = publishedFileDisplaySchema.safeParse(details);
  if (display.success) return { text: "", display: display.data };
}

export function ompPublishedFileFailure(content: unknown): string | undefined {
  const block = Array.isArray(content) ? nativeRecord(content[0]) : undefined;
  if (block?.type !== "text" || typeof block.text !== "string") return;
  if (publicErrors.has(block.text)) return block.text;
  // SDK 校验错误附带模型提交的原始参数，不能转发到界面。
  if (block.text.startsWith(`Validation failed for tool "${PUBLISH_FILE_TOOL}":`)) return invalidPath;
}
