// @vitest-environment jsdom
import { describe, expect, it } from "bun:test";
import { Providers, renderWithProviders } from "./helpers.js";

describe("MessageResponse 流式浮现分词回退", () => {
  it("Intl.Segmenter 不可用时仍按字/词浮现且全文不丢失", async () => {
    const intlRecord = Intl as unknown as Record<string, unknown>;
    const originalSegmenter = intlRecord.Segmenter;
    intlRecord.Segmenter = undefined;
    try {
      // 必须在模块求值前替换 Segmenter：分词器按模块级缓存，动态导入保证此处测试文件独立命中回退路径
      const { MessageResponse } =
        await import("../../../packages/ui/src/components/ai-elements/message.js");
      const { container, rerender, platform } = renderWithProviders(
        <MessageResponse streaming>{"你好世界正在输出"}</MessageResponse>,
      );
      expect(container.textContent).toContain("你好世界正在输出");
      rerender(
        <Providers platform={platform}>
          <MessageResponse streaming>{"你好世界正在输出后续"}</MessageResponse>
        </Providers>,
      );
      expect(container.textContent).toContain("输出后续");
      expect(container.querySelectorAll("[data-zcode-reveal='new']").length).toBeGreaterThan(0);
    } finally {
      intlRecord.Segmenter = originalSegmenter;
    }
  });
});
