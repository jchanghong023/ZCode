// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "bun:test";
import { saveBrowserFile } from "../../../packages/web/src/platform/saveBrowserFile.js";

const MAX_DOWNLOAD_BYTES = 50 * 1024 * 1024;
const originalCreate = URL.createObjectURL;
const originalRevoke = URL.revokeObjectURL;
const originalFetch = globalThis.fetch;

interface CapturedAnchor {
  href: string;
  download: string;
  inBody: boolean;
}

let createObjectURL: Mock<(blob: Blob) => string>;
let revokeObjectURL: Mock<(url: string) => void>;
let anchors: CapturedAnchor[];
let blobs: Blob[];
let clickError: Error | undefined;

function stubAnchorClick(): void {
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(
    function (this: HTMLAnchorElement) {
      anchors.push({
        href: this.href,
        download: this.download,
        inBody: document.body.contains(this),
      });
      if (clickError) throw clickError;
    },
  );
}

function fakeResponse(overrides: {
  ok?: boolean;
  contentLength?: string | null;
  body?: unknown;
  bytes?: ArrayBuffer;
}): Response {
  return {
    ok: overrides.ok ?? true,
    status: overrides.ok === false ? 404 : 200,
    headers: { get: () => overrides.contentLength ?? null },
    body: overrides.body ?? null,
    arrayBuffer: async () => overrides.bytes ?? new ArrayBuffer(0),
  } as unknown as Response;
}

function readerOf(chunks: Uint8Array[]) {
  let index = 0;
  const cancel = vi.fn(async () => undefined);
  return {
    cancel,
    getReader: () => ({
      read: async () =>
        index < chunks.length
          ? { done: false, value: chunks[index++]! }
          : { done: true, value: undefined },
      cancel,
    }),
  };
}

beforeEach(() => {
  document.body.replaceChildren();
  anchors = [];
  blobs = [];
  clickError = undefined;
  createObjectURL = vi.fn((blob: Blob) => {
    blobs.push(blob);
    return "blob:mock-download";
  });
  revokeObjectURL = vi.fn((_url: string) => undefined);
  Object.assign(URL, { createObjectURL, revokeObjectURL });
  stubAnchorClick();
});

afterEach(() => {
  vi.useRealTimers();
  Object.assign(URL, { createObjectURL: originalCreate, revokeObjectURL: originalRevoke });
  globalThis.fetch = originalFetch;
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

describe("saveBrowserFile 直接字节", () => {
  it("把字节交给下载器、清洗文件名，成功后延迟回收对象 URL", async () => {
    vi.useFakeTimers();
    const bytes = new TextEncoder().encode("你好 download");

    const result = await saveBrowserFile({
      data: bytes.buffer as ArrayBuffer,
      suggestedName: "C:\\users\\a/<b>ad:name?.txt",
    });

    expect(result).toEqual({ success: true });
    expect(blobs).toHaveLength(1);
    expect(blobs[0]!.type).toBe("application/octet-stream");
    expect(await blobs[0]!.text()).toBe("你好 download");
    expect(anchors).toEqual([
      { href: "blob:mock-download", download: "_b_ad_name_.txt", inBody: true },
    ]);
    // 锚点在派发后即从文档移除，但对象 URL 保留一段有界窗口供浏览器消费。
    expect(document.body.querySelectorAll("a")).toHaveLength(0);
    expect(revokeObjectURL).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(39_999);
    expect(revokeObjectURL).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(revokeObjectURL).toHaveBeenCalledTimes(1);
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:mock-download");
  });

  it.each([
    ["a/b/c.txt", "c.txt"],
    ["a\\b\\c.txt", "c.txt"],
    ["a/b/", "download"],
    ["", "download"],
    ["   ", "download"],
    ["  spaced.txt  ", "spaced.txt"],
    ['a<b>c:d"e|f?g*h.txt', "a_b_c_d_e_f_g_h.txt"],
    ["ctrl\u0001\u001fchar.txt", "ctrl__char.txt"],
    ["报告 📄.pdf", "报告 📄.pdf"],
    ["..", ".."],
    [".hidden", ".hidden"],
  ])("文件名 %j 清洗为 %j", async (suggestedName, expected) => {
    const result = await saveBrowserFile({
      data: new ArrayBuffer(1),
      suggestedName,
    });
    expect(result.success).toBe(true);
    expect(anchors[0]?.download).toBe(expected);
  });

  it("恰好上限的字节允许，超过上限不创建对象 URL", async () => {
    const oversized = await saveBrowserFile({
      data: new ArrayBuffer(MAX_DOWNLOAD_BYTES + 1),
      suggestedName: "too-big.bin",
    });
    expect(oversized).toEqual({ success: false, error: "file_too_large" });
    expect(createObjectURL).not.toHaveBeenCalled();
    expect(anchors).toEqual([]);

    const exact = await saveBrowserFile({
      data: new ArrayBuffer(MAX_DOWNLOAD_BYTES),
      suggestedName: "exact.bin",
    });
    expect(exact).toEqual({ success: true });
    expect(createObjectURL).toHaveBeenCalledTimes(1);
  });

  it("锚点派发抛错时立即回收对象 URL 并报告 save_failed", async () => {
    clickError = new Error("click blocked");

    const result = await saveBrowserFile({
      data: new ArrayBuffer(3),
      suggestedName: "x.bin",
    });

    expect(result).toEqual({ success: false, error: "save_failed" });
    expect(revokeObjectURL).toHaveBeenCalledTimes(1);
    expect(document.body.querySelectorAll("a")).toHaveLength(0);
  });

  it("创建对象 URL 抛错时不派发下载并报告失败", async () => {
    createObjectURL.mockImplementationOnce(() => {
      throw new Error("quota");
    });

    const result = await saveBrowserFile({
      data: new ArrayBuffer(3),
      suggestedName: "x.bin",
    });

    expect(result).toEqual({ success: false, error: "save_failed" });
    expect(anchors).toEqual([]);
    expect(revokeObjectURL).not.toHaveBeenCalled();
  });
});

describe("saveBrowserFile 按 sourceUrl 拉取", () => {
  it("无 body 时经 arrayBuffer 读取，并按 content-length 预检放行", async () => {
    const bytes = new TextEncoder().encode("payload").buffer as ArrayBuffer;
    const fetchSpy = vi.fn(async (_url: string, _init?: RequestInit) =>
      fakeResponse({ contentLength: String(bytes.byteLength), bytes }),
    );
    globalThis.fetch = fetchSpy as unknown as typeof fetch;

    const result = await saveBrowserFile({
      sourceUrl: "/files/report.txt",
      suggestedName: "report.txt",
    });

    expect(result).toEqual({ success: true });
    expect(fetchSpy.mock.calls[0]?.[0]).toBe(
      new URL("/files/report.txt", window.location.href).href,
    );
    expect(fetchSpy.mock.calls[0]?.[1]?.signal).toBeInstanceOf(AbortSignal);
    expect(await blobs[0]!.text()).toBe("payload");
  });

  it("有 body 时逐块拼接，空块与多块顺序不丢失", async () => {
    const source = readerOf([
      new TextEncoder().encode("ab"),
      new Uint8Array(0),
      new TextEncoder().encode("cd"),
    ]);
    globalThis.fetch = (async () =>
      fakeResponse({
        body: source.getReader() ? { getReader: source.getReader } : null,
      })) as unknown as typeof fetch;

    const result = await saveBrowserFile({
      sourceUrl: "https://example.test/blob",
      suggestedName: "blob.bin",
    });

    expect(result).toEqual({ success: true });
    expect(await blobs[0]!.text()).toBe("abcd");
  });

  it("content-length 超限时在读取 body 前拒绝", async () => {
    const source = readerOf([new Uint8Array(1)]);
    const getReader = vi.fn(source.getReader);
    globalThis.fetch = (async () =>
      fakeResponse({
        contentLength: String(MAX_DOWNLOAD_BYTES + 1),
        body: { getReader },
      })) as unknown as typeof fetch;

    const result = await saveBrowserFile({
      sourceUrl: "https://example.test/big",
      suggestedName: "big.bin",
    });

    expect(result).toEqual({ success: false, error: "file_too_large" });
    expect(getReader).not.toHaveBeenCalled();
    expect(createObjectURL).not.toHaveBeenCalled();
  });

  it("流式读取中越界即停止并取消 reader", async () => {
    const chunk = new Uint8Array(Math.floor(MAX_DOWNLOAD_BYTES / 2) + 1);
    const source = readerOf([chunk, chunk]);
    globalThis.fetch = (async () =>
      fakeResponse({ body: { getReader: source.getReader } })) as unknown as typeof fetch;

    const result = await saveBrowserFile({
      sourceUrl: "https://example.test/big",
      suggestedName: "big.bin",
    });

    expect(result).toEqual({ success: false, error: "file_too_large" });
    expect(source.cancel).toHaveBeenCalled();
    expect(createObjectURL).not.toHaveBeenCalled();
  });

  it("无 body 且 arrayBuffer 超限时拒绝，不信任缺失的 content-length", async () => {
    globalThis.fetch = (async () =>
      fakeResponse({
        contentLength: "not-a-number",
        bytes: new ArrayBuffer(MAX_DOWNLOAD_BYTES + 1),
      })) as unknown as typeof fetch;

    const result = await saveBrowserFile({
      sourceUrl: "data:text/plain,hello",
      suggestedName: "hello.txt",
    });

    expect(result).toEqual({ success: false, error: "file_too_large" });
  });

  it("HTTP 非 2xx 与网络拒绝都归一为 save_failed", async () => {
    globalThis.fetch = (async () => fakeResponse({ ok: false })) as unknown as typeof fetch;
    await expect(
      saveBrowserFile({ sourceUrl: "https://example.test/missing", suggestedName: "m.bin" }),
    ).resolves.toEqual({ success: false, error: "save_failed" });

    globalThis.fetch = (async () => {
      throw new Error("offline");
    }) as unknown as typeof fetch;
    await expect(
      saveBrowserFile({ sourceUrl: "https://example.test/missing", suggestedName: "m.bin" }),
    ).resolves.toEqual({ success: false, error: "save_failed" });
    expect(createObjectURL).not.toHaveBeenCalled();
  });

  it.each(["file:///etc/passwd", "javascript:alert(1)", "ftp://example.test/x", "ws://x.test/y"])(
    "拒绝非 http/https/data/blob 协议 %s 且不发请求",
    async (sourceUrl) => {
      const fetchSpy = vi.fn(async () => fakeResponse({}));
      globalThis.fetch = fetchSpy as unknown as typeof fetch;

      const result = await saveBrowserFile({ sourceUrl, suggestedName: "x.bin" });

      expect(result).toEqual({ success: false, error: "save_failed" });
      expect(fetchSpy).not.toHaveBeenCalled();
    },
  );

  it("拉取在 30 秒无进展时被中止并报告失败", async () => {
    vi.useFakeTimers();
    let signal: AbortSignal | undefined;
    globalThis.fetch = ((_url: string, init?: RequestInit) => {
      signal = init?.signal ?? undefined;
      return new Promise<Response>((_resolve, reject) => {
        signal?.addEventListener(
          "abort",
          () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })),
          { once: true },
        );
      });
    }) as unknown as typeof fetch;

    const pending = saveBrowserFile({
      sourceUrl: "https://example.test/slow",
      suggestedName: "slow.bin",
    });
    await vi.advanceTimersByTimeAsync(29_999);
    expect(signal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);

    await expect(pending).resolves.toEqual({ success: false, error: "save_failed" });
    expect(signal?.aborted).toBe(true);
    expect(createObjectURL).not.toHaveBeenCalled();
  });
});
