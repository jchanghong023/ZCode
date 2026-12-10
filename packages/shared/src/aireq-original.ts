import rehypeRaw from "rehype-raw";
import rehypeRemark from "rehype-remark";
import rehypeSanitize, { defaultSchema } from "rehype-sanitize";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import remarkRehype from "remark-rehype";
import remarkStringify from "remark-stringify";
import { unified } from "unified";
import { PROTOCOL_V4_LIMITS } from "./zcode-protocol-v4/core.js";

export type OriginalImage = [mediaType: string, extension: string, bytes: Uint8Array<ArrayBuffer>];

const originalMarkdown = unified().use(remarkParse).use(remarkGfm).use(remarkRehype);

export function originalDescriptionHtml(description: string): string {
  if (/<\/?[a-z][a-z0-9-]*(?:\s[^>]*|\/?)>/i.test(description)) return description;
  const tree = originalMarkdown.runSync(originalMarkdown.parse(description));
  return toHtml(tree as Parameters<typeof toHtml>[0]);
}

export function parseOriginal(description: string) {
  const images = new Set<string>();
  let invalidImages = 0;
  const document = unified()
    .use(remarkParse)
    .use(remarkGfm)
    .use(remarkRehype, { allowDangerousHtml: true })
    .use(rehypeRaw)
    .use(rehypeSanitize, {
      ...defaultSchema,
      protocols: { ...defaultSchema.protocols, src: ["http", "https", "data"] },
    })
    .use(rehypeRemark, {
      handlers: {
        img(_state, node) {
          const { src, alt } = node.properties;
          if (typeof src === "string" && src.trim()) images.add(src.trim());
          else invalidImages += 1;
          return typeof alt === "string" && alt.trim() ? { type: "text", value: alt } : undefined;
        },
      },
    })
    .use(remarkStringify)
    .processSync(description);
  return { text: String(document).trim(), images: [...images], invalidImages };
}

function rasterFormat(bytes: Uint8Array): [mediaType: string, extension: string] | undefined {
  if ([137, 80, 78, 71, 13, 10, 26, 10].every((byte, index) => bytes[index] === byte)) {
    return ["image/png", "png"];
  }
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return ["image/jpeg", "jpg"];
  const decoder = new TextDecoder();
  const header = decoder.decode(bytes.subarray(0, 6));
  if (header.startsWith("GIF87a") || header.startsWith("GIF89a")) return ["image/gif", "gif"];
  if (header.startsWith("RIFF") && decoder.decode(bytes.subarray(8, 12)) === "WEBP") {
    return ["image/webp", "webp"];
  }
  if (header.startsWith("BM") && bytes.length >= 14) return ["image/bmp", "bmp"];
  if (/^ftypavi[fs]$/.test(decoder.decode(bytes.subarray(4, 12)))) {
    return ["image/avif", "avif"];
  }
  return undefined;
}

export async function readOriginalImage(response: Response): Promise<OriginalImage> {
  const limit = PROTOCOL_V4_LIMITS.attachmentMaxBytes;
  if (!response.ok || !response.body || Number(response.headers.get("content-length")) > limit) {
    await response.body?.cancel();
    throw new Error("Could not read image as an attachment");
  }
  const reader = response.body.getReader();
  const buffers: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > limit) throw new Error("Image exceeds the attachment limit");
      buffers.push(value);
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const buffer of buffers) {
    bytes.set(buffer, offset);
    offset += buffer.byteLength;
  }
  // 云龙图片可能以 application/octet-stream 返回，使用文件签名识别真实格式。
  const format = rasterFormat(bytes);
  if (!format) throw new Error("Unsupported raster image");
  return [...format, bytes];
}
import { toHtml } from "hast-util-to-html";
