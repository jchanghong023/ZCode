import {
  AIREQ_REQUIREMENT_COMMENT_MAX_LENGTH,
  type AIReqObjectRef,
  type AIReqWorkflowView,
} from "./types.js";

/**
 * 定版正文的分条投影。浏览器只用它核对回读和显示进度，服务端用同一函数
 * 从定版快照生成实际评论正文，不接受浏览器提供的正文字符串。
 */
export function documentCommentParts(
  irId: string,
  version: number,
  content: string,
  batchId: string,
): string[] {
  const header = (part: number, total: number) =>
    `【${irId} · V${version} · 已确认 · 第${part}条／共${total}条 · ${batchId}】\n\n`;
  const limit = AIREQ_REQUIREMENT_COMMENT_MAX_LENGTH;
  if (header(1, 1).length + content.length <= limit) return [header(1, 1) + content];
  // 总分条数不会超过正文长度；预留足够的序号位数，分条后再填入实际总数。
  const available = limit - header(content.length, content.length).length;
  if (available < 2) throw new Error("需求编号过长，无法生成云龙评论。");
  const parts: string[] = [];
  for (let start = 0; start < content.length; ) {
    let end = Math.min(start + available, content.length);
    if (end < content.length) {
      const fragment = content.slice(start, end);
      const lf = fragment.lastIndexOf("\n\n");
      const crlf = fragment.lastIndexOf("\r\n\r\n");
      const paragraphEnd = Math.max(lf < 0 ? 0 : lf + 2, crlf < 0 ? 0 : crlf + 4);
      if (paragraphEnd) end = start + paragraphEnd;
      else if (
        /[\uD800-\uDBFF]/.test(content.charAt(end - 1)) ||
        (content[end - 1] === "\r" && content[end] === "\n")
      )
        end--;
    }
    parts.push(content.slice(start, end));
    start = end;
  }
  return parts.map((part, index) => header(index + 1, parts.length) + part);
}

function readableContent(file: { valid: boolean; error?: string; content?: string }): string | undefined {
  if (!file.valid || file.error || !file.content?.trim() || file.content.includes("\0"))
    return undefined;
  return file.content;
}

/**
 * 当前需求唯一可发送的正文：当前文件即为定版版本时取文件，否则取最近的定版快照。
 * 草稿、读取失败和没有定版记录都返回 undefined，不降级为任意全文。
 */
export function confirmedDocumentContent(
  view: AIReqWorkflowView,
  target: AIReqObjectRef,
): { version: number; content: string } | undefined {
  const requirement = view.requirements.find(
    (item) => item.id === target.irId && item.projectId === target.projectId,
  );
  if (!requirement) return undefined;
  const documentPath = requirement.documentPath;
  const isDocument = (file: { projectId: string; irId: string; path: string; kind: string; srId?: string }) =>
    file.projectId === target.projectId &&
    file.irId === target.irId &&
    file.path === documentPath &&
    file.kind === "ir" &&
    !file.srId;
  if (requirement.documentVersion?.confirmation) {
    const file = view.materials.find(isDocument);
    const content = file && readableContent(file);
    return content === undefined
      ? undefined
      : { version: requirement.documentVersion.number, content };
  }
  const confirmed = requirement.documentHistory.at(-1);
  if (!confirmed?.confirmation) return undefined;
  const file = confirmed.materials.find(isDocument);
  const content = file && readableContent(file);
  return content === undefined ? undefined : { version: confirmed.number, content };
}
