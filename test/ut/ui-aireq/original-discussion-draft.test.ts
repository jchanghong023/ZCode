// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "bun:test";
import { prepareOriginalDiscussionDraft } from "../../../packages/ui/src/aireq/conversation/originalDiscussionDraft.js";
import type { OriginalImage } from "../../../packages/shared/src/aireq-original.js";

const PNG = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13]);
const JPEG = new Uint8Array([255, 216, 255, 224, 0, 16, 74, 70]);

function pngResponse(): Response {
  return new Response(PNG, { status: 200, headers: { "content-type": "image/png" } });
}

function serverImage(image: OriginalImage): (source: string) => Promise<OriginalImage> {
  return vi.fn(async () => image);
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("prepareOriginalDiscussionDraft", () => {
  it("downloads http images directly, names them by position and strips them from text", async () => {
    const fetchMock = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) =>
      pngResponse(),
    );
    vi.stubGlobal("fetch", fetchMock);
    const readFromServer = serverImage(["image/jpeg", "jpg", JPEG]);
    const input = "说明文字 ![第一张图](https://img.example.test/a.png) 结尾";
    const draft = await prepareOriginalDiscussionDraft(
      input,
      new AbortController().signal,
      readFromServer,
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toBe("https://img.example.test/a.png");
    expect(init).toMatchObject({ referrerPolicy: "no-referrer" });
    expect(readFromServer).not.toHaveBeenCalled();
    expect(draft.files).toHaveLength(1);
    expect(draft.files[0]).toMatchObject({ name: "yunlong-image-1.png", type: "image/png" });
    expect(draft.imageCount).toBe(1);
    expect(draft.text).toContain("说明文字");
    expect(draft.text).toContain("第一张图");
    expect(draft.text).not.toContain("img.example.test");
  });

  it("falls back to the server reader when direct fetch fails or returns non-image", async () => {
    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(new Error("cors"))
      .mockResolvedValueOnce(new Response("not-an-image", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const readFromServer = vi.fn(async () => ["image/jpeg", "jpg", JPEG] as OriginalImage);
    const input = "![一](https://a.test/1.png) ![二](https://a.test/2.png)";
    const draft = await prepareOriginalDiscussionDraft(
      input,
      new AbortController().signal,
      readFromServer,
    );
    expect(readFromServer).toHaveBeenCalledTimes(2);
    expect(draft.files.map((f) => [f.name, f.type])).toEqual([
      ["yunlong-image-1.jpg", "image/jpeg"],
      ["yunlong-image-2.jpg", "image/jpeg"],
    ]);
    expect(draft.imageCount).toBe(2);
  });

  it("data URL failures are not retried through the server", async () => {
    const fetchMock = vi.fn(async () => new Response("garbage", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const readFromServer = serverImage(["image/png", "png", PNG]);
    const dataUrl = `data:image/png;base64,${btoa("garbage")}`;
    const draft = await prepareOriginalDiscussionDraft(
      `![x](${dataUrl})`,
      new AbortController().signal,
      readFromServer,
    );
    expect(readFromServer).not.toHaveBeenCalled();
    expect(draft.files).toEqual([]);
    expect(draft.imageCount).toBe(1);
  });

  it("rejects credentialed and non-http(s)/data urls without fetching", async () => {
    const fetchMock = vi.fn(async () => pngResponse());
    vi.stubGlobal("fetch", fetchMock);
    const readFromServer = serverImage(["image/png", "png", PNG]);
    const draft = await prepareOriginalDiscussionDraft(
      "![a](https://user:pass@img.test/a.png) ![b](ftp://img.test/b.png) ![c](javascript:alert(1))",
      new AbortController().signal,
      readFromServer,
    );
    expect(fetchMock).not.toHaveBeenCalled();
    expect(readFromServer).not.toHaveBeenCalled();
    expect(draft.files).toEqual([]);
    // javascript: urls are stripped by the sanitizer before extraction, so
    // only the two extracted-but-rejected images count.
    expect(draft.imageCount).toBeGreaterThanOrEqual(2);
  });

  it("drops individually failed images but keeps positional numbering of survivors", async () => {
    const fetchMock = vi.fn(async (url: URL) => {
      if (String(url).includes("bad")) throw new Error("gone");
      return pngResponse();
    });
    vi.stubGlobal("fetch", fetchMock);
    const readFromServer = vi.fn(async () => {
      throw new Error("server also fails");
    });
    const draft = await prepareOriginalDiscussionDraft(
      "![1](https://img.test/1.png) ![2](https://img.test/bad.png) ![3](https://img.test/3.png)",
      new AbortController().signal,
      readFromServer,
    );
    expect(draft.files.map((f) => f.name)).toEqual(["yunlong-image-1.png", "yunlong-image-3.png"]);
    expect(draft.imageCount).toBe(3);
  });

  it("caps attachments at eight while still counting all images", async () => {
    const fetchMock = vi.fn(async () => pngResponse());
    vi.stubGlobal("fetch", fetchMock);
    const readFromServer = serverImage(["image/png", "png", PNG]);
    const markdown = Array.from(
      { length: 10 },
      (_, i) => `![图${i}](https://img.test/${i}.png)`,
    ).join(" ");
    const draft = await prepareOriginalDiscussionDraft(
      markdown,
      new AbortController().signal,
      readFromServer,
    );
    expect(draft.files).toHaveLength(8);
    expect(fetchMock).toHaveBeenCalledTimes(8);
    expect(draft.imageCount).toBe(10);
    expect(draft.files.at(-1)?.name).toBe("yunlong-image-8.png");
  });

  it("duplicated image urls are downloaded once", async () => {
    const fetchMock = vi.fn(async () => pngResponse());
    vi.stubGlobal("fetch", fetchMock);
    const draft = await prepareOriginalDiscussionDraft(
      "![a](https://img.test/same.png) ![b](https://img.test/same.png)",
      new AbortController().signal,
      serverImage(["image/png", "png", PNG]),
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(draft.files).toHaveLength(1);
    expect(draft.imageCount).toBe(1);
  });

  it("counts images without a usable src and keeps their alt text", async () => {
    const fetchMock = vi.fn(async () => pngResponse());
    vi.stubGlobal("fetch", fetchMock);
    const draft = await prepareOriginalDiscussionDraft(
      '正文 <img alt="只有替代文字"> 尾巴',
      new AbortController().signal,
      serverImage(["image/png", "png", PNG]),
    );
    expect(draft.files).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(draft.imageCount).toBe(1);
    expect(draft.text).toContain("只有替代文字");
  });

  it("aborted signal stops before any download and rejects", async () => {
    const fetchMock = vi.fn(async () => pngResponse());
    vi.stubGlobal("fetch", fetchMock);
    const controller = new AbortController();
    controller.abort();
    await expect(
      prepareOriginalDiscussionDraft(
        "![a](https://img.test/a.png)",
        controller.signal,
        serverImage(["image/png", "png", PNG]),
      ),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("plain text without images passes through untouched", async () => {
    const fetchMock = vi.fn(async () => pngResponse());
    vi.stubGlobal("fetch", fetchMock);
    const draft = await prepareOriginalDiscussionDraft(
      "纯文字需求，没有图片。",
      new AbortController().signal,
      serverImage(["image/png", "png", PNG]),
    );
    expect(draft.text).toBe("纯文字需求，没有图片。");
    expect(draft.files).toEqual([]);
    expect(draft.imageCount).toBe(0);
  });
});
