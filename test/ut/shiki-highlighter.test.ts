import { describe, expect, it, vi } from "vitest";

const { createHighlighter, resolveDocumentLanguage, resolveDocumentTheme } = vi.hoisted(() => ({
  createHighlighter: vi.fn(),
  resolveDocumentLanguage: vi.fn((language: string) => (language === "text" ? "text" : "ts")),
  resolveDocumentTheme: vi.fn((theme?: string) => theme ?? "github-light"),
}));

vi.mock("@/document-highlighting/bundle.js", () => ({ createHighlighter }));
vi.mock("@/document-highlighting/index.js", () => ({
  resolveDocumentLanguage,
  resolveDocumentTheme,
}));
vi.mock("@/logger.js", () => ({
  logger: { error: vi.fn(), warn: vi.fn(), debug: vi.fn(), info: vi.fn() },
}));
vi.mock("@/lib/memoryDiagnostics.js", () => ({
  uiMemoryDiagnosticsRegistry: { register: vi.fn() },
}));

function fakeHighlighter() {
  return {
    getLoadedLanguages: () => ["ts"],
    // 直接把完整正文作为 token 内容：一旦缓存复用错文本，断言就能看到中间段被串改。
    codeToTokens: (code: string) => ({
      fg: "#ffffff",
      tokens: [[{ content: code, color: "#ffffff" }]],
    }),
  };
}

async function loadHighlighter() {
  vi.resetModules();
  createHighlighter.mockReset();
  const module = await import("../../packages/ui/src/lib/shikiHighlighter.js");
  return module;
}

describe("shiki highlighter cache", () => {
  it("并发的等长碰撞正文各自逐字收到正确 token，不要求旧条目驻留", async () => {
    const { highlightCode } = await loadHighlighter();
    const gate = Promise.withResolvers<void>();
    createHighlighter.mockImplementation(async () => {
      await gate.promise;
      return fakeHighlighter();
    });
    const head = "x".repeat(100);
    const tail = "y".repeat(100);
    const first = `${head}${"AAA".repeat(20)}${tail}`;
    const second = `${head}${"BBB".repeat(20)}${tail}`;
    expect(first).toHaveLength(second.length);

    const firstCallback = vi.fn();
    const secondCallback = vi.fn();
    expect(highlightCode(first, "ts", "github-light", firstCallback)).toBeNull();
    expect(highlightCode(second, "ts", "github-light", secondCallback)).toBeNull();
    await vi.waitFor(() => expect(createHighlighter).toHaveBeenCalledTimes(1));
    gate.resolve();
    await vi.waitFor(() => {
      expect(firstCallback).toHaveBeenCalled();
      expect(secondCallback).toHaveBeenCalled();
    });
    expect(firstCallback.mock.calls[0]![0].tokens[0]![0]!.content).toContain("AAA");
    expect(secondCallback.mock.calls[0]![0].tokens[0]![0]!.content).toContain("BBB");

    // 同一摘要键只有一个槽位，最后写入的正文仍可命中自己的 token。
    expect(highlightCode(second, "ts", "github-light")).toEqual(secondCallback.mock.calls[0]![0]);
  });

  it("浏览超过缓存容量的 diff 后保留近期使用的高亮，淘汰项仍可重新高亮", async () => {
    const { highlightCode } = await loadHighlighter();
    createHighlighter.mockImplementation(async () => fakeHighlighter());
    const codes = Array.from({ length: 64 }, (_, i) => `const value = ${i};`);
    const tokenize = (code: string) =>
      new Promise<string>((resolve) => {
        highlightCode(code, "ts", "github-light", ({ tokens }) => {
          resolve(tokens[0]![0]!.content);
        });
      });
    await Promise.all(codes.map(tokenize));
    const recent = codes[0]!;
    const oldest = codes[1]!;

    expect(highlightCode(recent, "ts", "github-light")).not.toBeNull();
    await tokenize("const newDiff = true;");
    expect(highlightCode(recent, "ts", "github-light")?.tokens[0]?.[0]?.content).toBe(recent);
    expect(highlightCode(oldest, "ts", "github-light")).toBeNull();
    expect(await tokenize(oldest)).toBe(oldest);
  });

  it("少量大 diff 超出正文预算时仍会淘汰旧高亮", async () => {
    const { highlightCode } = await loadHighlighter();
    createHighlighter.mockImplementation(async () => fakeHighlighter());
    const codes = Array.from({ length: 6 }, (_, i) => `${i}${" ".repeat(99_999)}`);

    await Promise.all(
      codes.map(
        (code) =>
          new Promise<void>((resolve) => {
            highlightCode(code, "ts", "github-light", () => resolve());
          }),
      ),
    );

    expect(highlightCode(codes[0]!, "ts", "github-light")).toBeNull();
    expect(highlightCode(codes[5]!, "ts", "github-light")?.tokens[0]?.[0]?.content).toBe(codes[5]);
  });

  it("高亮器初始化拒绝后不驻留，下一次正常触发可重试", async () => {
    const { highlightCode } = await loadHighlighter();
    createHighlighter
      .mockRejectedValueOnce(new Error("engine init failed"))
      .mockImplementationOnce(async () => fakeHighlighter());
    const code = "const answer = 42;";

    const failed = vi.fn();
    expect(highlightCode(code, "ts", "github-light", failed)).toBeNull();
    await vi.waitFor(() => expect(createHighlighter).toHaveBeenCalledTimes(1));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(failed).not.toHaveBeenCalled();

    const retried = vi.fn();
    expect(highlightCode(code, "ts", "github-light", retried)).toBeNull();
    await vi.waitFor(() => expect(retried).toHaveBeenCalled());
    expect(createHighlighter).toHaveBeenCalledTimes(2);
    expect(retried.mock.calls[0]![0].tokens[0]![0]!.content).toBe(code);
  });
});
