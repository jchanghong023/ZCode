import { expect, test } from "vitest";
import {
  extractMarkdownArtifactImageRefs,
  rewriteMarkdownArtifactImageSources,
} from "@zcode/shared";

test("制品图片地址只从解析后的图片中提取并改写", () => {
  const examples = [
    "`![行内](zcode-artifact://sample/inline.png)`",
    "",
    "多行 `` 保留 ` ![跨行](zcode-artifact://sample/multiline.png)",
    "直到匹配分隔符 ``",
    "",
    "> ```text",
    "> ![引用块中的围栏](zcode-artifact://sample/fenced.png)",
    "> ```",
    "",
    "    ![缩进代码块](zcode-artifact://sample/indented.png)",
    "",
    "\\![转义](zcode-artifact://sample/escaped.png)",
    "[普通链接](zcode-artifact://sample/link.png)",
    "![普通图片](https://example.test/image.png)",
    "",
    "未闭合的 ``` 后面仍有图片：",
  ].join("\n");
  const markdown = `${examples} ![zcode-artifact://sample/photo.png](<zcode-artifact://sample/photo.png> "标题")`;

  expect(extractMarkdownArtifactImageRefs(markdown)).toEqual(["zcode-artifact://sample/photo.png"]);
  expect(rewriteMarkdownArtifactImageSources(markdown)).toBe(
    `${examples} ![zcode-artifact://sample/photo.png](</__zcode_artifact_image__/zcode-artifact%3A%2F%2Fsample%2Fphoto.png> "标题")`,
  );
});
