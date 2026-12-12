import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";

const ARTIFACT_REF_PREFIX = "zcode-artifact://";
const ARTIFACT_IMAGE_RENDER_PREFIX = "/__zcode_artifact_image__/";
const ARTIFACT_IMAGE_PATTERN =
  /^(!\[[^\]\n]*\]\(\s*<?)(zcode-artifact:\/\/[^\s)>]+)>?(?:\s+(?:"[^"]*"|'[^']*'|\([^)]*\)))?\s*\)$/u;
const artifactMarkdown = unified().use(remarkParse).use(remarkGfm);
type MarkdownRoot = ReturnType<typeof artifactMarkdown.parse>;

function visitArtifactImageSources(
  markdown: string,
  visitSource: (ref: string, start: number, end: number) => void,
): void {
  if (!markdown.includes(ARTIFACT_REF_PREFIX)) return;
  // 由 Markdown 解析器区分实际图片与代码/转义文本；只替换目标地址，不重新序列化正文。
  function visit(node: MarkdownRoot | MarkdownRoot["children"][number]): void {
    if (node.type === "image" && node.url.startsWith(ARTIFACT_REF_PREFIX)) {
      const start = node.position?.start.offset;
      const end = node.position?.end.offset;
      if (start === undefined || end === undefined) return;
      const [, prefix, rawRef] = ARTIFACT_IMAGE_PATTERN.exec(markdown.slice(start, end)) ?? [];
      if (prefix && rawRef) {
        const sourceStart = start + prefix.length;
        visitSource(node.url, sourceStart, sourceStart + rawRef.length);
      }
    } else if ("children" in node) {
      for (const child of node.children) visit(child);
    }
  }
  visit(artifactMarkdown.parse(markdown));
}

export function extractMarkdownArtifactImageRefs(markdown: string): string[] {
  const refs = new Set<string>();
  visitArtifactImageSources(markdown, (ref) => refs.add(ref));
  return [...refs];
}

export function rewriteMarkdownArtifactImageSources(markdown: string): string {
  let result = "";
  let offset = 0;
  visitArtifactImageSources(markdown, (ref, start, end) => {
    result += `${markdown.slice(offset, start)}${ARTIFACT_IMAGE_RENDER_PREFIX}${encodeURIComponent(ref)}`;
    offset = end;
  });
  return offset ? result + markdown.slice(offset) : markdown;
}

export function decodeMarkdownArtifactImageSource(source: string): string | null {
  if (!source.startsWith(ARTIFACT_IMAGE_RENDER_PREFIX)) return null;
  try {
    const ref = decodeURIComponent(source.slice(ARTIFACT_IMAGE_RENDER_PREFIX.length));
    return ref.startsWith(ARTIFACT_REF_PREFIX) ? ref : null;
  } catch {
    return null;
  }
}
