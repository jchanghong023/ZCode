import { z } from "zod";
import { attachmentSourceKindSchema } from "../attachment-source.js";

/** 仅承载已提交内容引用与展示元信息；内容本体不进入 command/topic frame。 */
export const attachmentRefSchema = z
  .object({
    ref: z.string(),
    fileName: z.string(),
    mime: z.string(),
    bytes: z.number(),
    sourceKind: attachmentSourceKindSchema.optional(),
    messageCount: z.number().int().nonnegative().optional(),
    previewRef: z.string().optional(),
  })
  .strict();

export type AttachmentRef = z.infer<typeof attachmentRefSchema>;

/** 浏览器可能不给 .md 提供专用 MIME；不能把明确声明为其它格式的同名文件当成 Markdown。 */
export function isMarkdownAttachment({ mime, fileName }: Pick<AttachmentRef, "mime" | "fileName">) {
  const type = mime.split(";", 1)[0]?.trim().toLowerCase();
  return (
    type === "text/markdown" ||
    ((type === "text/plain" || type === "application/octet-stream") && /\.md$/i.test(fileName))
  );
}
