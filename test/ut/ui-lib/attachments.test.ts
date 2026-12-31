import { afterEach, beforeEach, describe, expect, it, vi } from "bun:test";
import {
  basenameFromPath,
  countClipboardTextLines,
  createClipboardTextAttachmentFilename,
  formatAttachmentSize,
  inferAttachmentMimeType,
  isTextLikeAttachment,
  shouldPreferSpreadsheetClipboardText,
} from "../../../packages/ui/src/lib/chatAttachmentMetadata.js";
import {
  createChatComposerAttachment,
  createChatComposerPathAttachment,
  createClipboardTextComposerAttachment,
  isImageChatComposerAttachment,
  isMediaChatComposerAttachment,
  isPdfChatComposerAttachment,
  isVideoChatComposerAttachment,
  revokeChatComposerAttachment,
  serializeChatComposerAttachment,
  shouldCreateClipboardTextAttachment,
  type ChatComposerAttachment,
} from "../../../packages/ui/src/lib/chatAttachments.js";
import {
  OversizedInlineImageAttachmentError,
  OversizedInlinePdfAttachmentError,
  OversizedInlineVideoAttachmentError,
} from "../../../packages/ui/src/lib/chatAttachmentErrors.js";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

// Deterministic FileReader boundary: encodes whatever File bytes it is given.
class StubFileReader {
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  result: string | null = null;
  readAsDataURL(file: File) {
    void file.arrayBuffer().then((buf) => {
      this.result = `data:${file.type || "application/octet-stream"};base64,${Buffer.from(buf).toString("base64")}`;
      this.onload?.();
    });
  }
}

const LIMIT = 20 * 1024 * 1024;
const att = (over: Partial<ChatComposerAttachment>): ChatComposerAttachment => ({
  id: "a1",
  filename: "f.bin",
  mimeType: "application/octet-stream",
  sizeBytes: 3,
  ...over,
});

describe("clipboard text metadata helpers", () => {
  it("prefers spreadsheet text on tabs or excel html markers only when text exists", () => {
    expect(shouldPreferSpreadsheetClipboardText("a\tb", "")).toBe(true);
    expect(shouldPreferSpreadsheetClipboardText("", "<table>")).toBe(false);
    expect(shouldPreferSpreadsheetClipboardText("cell", "<table><tr><td>x</td></tr></table>")).toBe(
      true,
    );
    expect(
      shouldPreferSpreadsheetClipboardText("cell", "urn:schemas-microsoft-com:office:excel"),
    ).toBe(true);
    expect(shouldPreferSpreadsheetClipboardText("cell", "<p>plain</p>")).toBe(false);
    expect(shouldPreferSpreadsheetClipboardText("cell", "")).toBe(false);
  });
  it("counts lines across CRLF/CR/LF without double counting", () => {
    expect(countClipboardTextLines("")).toBe(0);
    expect(countClipboardTextLines("one")).toBe(1);
    expect(countClipboardTextLines("a\nb\nc")).toBe(3);
    expect(countClipboardTextLines("a\r\nb\r\nc")).toBe(3);
    expect(countClipboardTextLines("a\rb")).toBe(2);
    expect(countClipboardTextLines("a\n")).toBe(2);
  });
  it("builds timestamped pasted-text filenames", () => {
    expect(createClipboardTextAttachmentFilename(new Date(2024, 0, 5, 9, 7, 3))).toBe(
      "pasted-text-20240105-090703.txt",
    );
  });
  it("extracts basenames across separators", () => {
    expect(basenameFromPath("/a/b/c.txt")).toBe("c.txt");
    expect(basenameFromPath("C:\\a\\b.txt")).toBe("b.txt");
    expect(basenameFromPath("file.txt")).toBe("file.txt");
    expect(basenameFromPath("/a/b/")).toBe("b");
  });
});

describe("attachment mime inference and text-likeness", () => {
  it("maps known extensions case-insensitively and falls back to octet-stream", () => {
    expect(inferAttachmentMimeType("a.MD")).toBe("text/markdown");
    expect(inferAttachmentMimeType("a.json")).toBe("application/json");
    expect(inferAttachmentMimeType("a.csv")).toBe("text/csv");
    expect(inferAttachmentMimeType("a.log")).toBe("text/plain");
    expect(inferAttachmentMimeType("a.jpeg")).toBe("image/jpeg");
    expect(inferAttachmentMimeType("a.m4v")).toBe("video/x-m4v");
    expect(inferAttachmentMimeType("a.mkv")).toBe("video/x-matroska");
    expect(inferAttachmentMimeType("a.pdf")).toBe("application/pdf");
    expect(inferAttachmentMimeType("a.unknown")).toBe("application/octet-stream");
    expect(inferAttachmentMimeType("noext")).toBe("application/octet-stream");
  });
  it("classifies text-like attachments by mime first, then extension", () => {
    expect(isTextLikeAttachment({ filename: "a.bin", mimeType: "text/plain" })).toBe(true);
    expect(isTextLikeAttachment({ filename: "a.py", mimeType: "application/octet-stream" })).toBe(
      true,
    );
    expect(isTextLikeAttachment({ filename: "a.YAML", mimeType: "" })).toBe(true);
    expect(isTextLikeAttachment({ filename: "a.png", mimeType: "image/png" })).toBe(false);
    expect(isTextLikeAttachment({ filename: "a.bin", mimeType: "" })).toBe(false);
  });
  it("formats sizes in KB below 1MiB and MB above", () => {
    expect(formatAttachmentSize(0)).toBe("0 KB");
    expect(formatAttachmentSize(512)).toBe("1 KB");
    expect(formatAttachmentSize(1024)).toBe("1 KB");
    expect(formatAttachmentSize(1536)).toBe("2 KB");
    expect(formatAttachmentSize(1024 * 1024)).toBe("1.0 MB");
    expect(formatAttachmentSize(10 * 1024 * 1024)).toBe("10 MB");
    expect(formatAttachmentSize(Math.round(1.5 * 1024 * 1024))).toBe("1.5 MB");
  });
});

describe("composer attachment creation", () => {
  it("creates path attachments with inferred mime and zero size", () => {
    const a = createChatComposerPathAttachment("/ws/docs/report.pdf");
    expect(a).toMatchObject({
      filename: "report.pdf",
      localPath: "/ws/docs/report.pdf",
      mimeType: "application/pdf",
      sizeBytes: 0,
    });
    expect(a.file).toBeUndefined();
  });
  it("creates clipboard text attachments with counts and source kind", () => {
    const a = createClipboardTextComposerAttachment("a\nb\nc", {
      now: new Date(2024, 0, 5, 9, 7, 3),
    });
    expect(a).toMatchObject({
      filename: "pasted-text-20240105-090703.txt",
      mimeType: "text/plain",
      charCount: 5,
      lineCount: 3,
      sourceKind: "clipboard-text",
    });
    expect(a.file).toBeInstanceOf(File);
    expect(shouldCreateClipboardTextAttachment("x".repeat(15 * 1024))).toBe(true);
    expect(shouldCreateClipboardTextAttachment("x".repeat(15 * 1024 - 1))).toBe(false);
  });
  it("creates file attachments, object-url only for media, revoked on demand", () => {
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:fake");
    const revokeObjectURL = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    const img = createChatComposerAttachment(new File(["x"], "pic.png", { type: "image/png" }));
    expect(img.objectUrl).toBe("blob:fake");
    revokeChatComposerAttachment(img);
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:fake");
    const doc = createChatComposerAttachment(
      new File(["x"], "doc.pdf", { type: "application/pdf" }),
    );
    expect(doc.objectUrl).toBeUndefined();
    // mime inferred when File.type empty, pdf params normalised
    const noType = createChatComposerAttachment(new File(["x"], "a.pdf", { type: "" }));
    expect(noType.mimeType).toBe("application/pdf");
    const withParams = createChatComposerAttachment(
      new File(["x"], "a.pdf", { type: "application/pdf; charset=binary" }),
    );
    expect(withParams.mimeType).toBe("application/pdf");
    expect(() => revokeChatComposerAttachment(doc)).not.toThrow();
  });
  it("classifies media kinds incl. pdf parameters", () => {
    expect(isImageChatComposerAttachment(att({ mimeType: "image/png" }))).toBe(true);
    expect(isVideoChatComposerAttachment(att({ mimeType: "video/mp4" }))).toBe(true);
    expect(isMediaChatComposerAttachment(att({ mimeType: "video/mp4" }))).toBe(true);
    expect(isMediaChatComposerAttachment(att({ mimeType: "application/pdf" }))).toBe(false);
    expect(isPdfChatComposerAttachment(att({ mimeType: "application/pdf; page=1" }))).toBe(true);
    expect(isPdfChatComposerAttachment(att({ mimeType: "APPLICATION/PDF" }))).toBe(true);
    expect(isPdfChatComposerAttachment(att({ mimeType: "text/plain" }))).toBe(false);
  });
});

describe("serializeChatComposerAttachment", () => {
  beforeEach(() => {
    vi.stubGlobal("FileReader", StubFileReader);
  });
  it("rejects oversized inline images/PDFs/videos before reading content", async () => {
    await expect(
      serializeChatComposerAttachment(
        att({ filename: "big.png", mimeType: "image/png", sizeBytes: LIMIT + 1 }),
      ),
    ).rejects.toBeInstanceOf(OversizedInlineImageAttachmentError);
    await expect(
      serializeChatComposerAttachment(
        att({ filename: "big.pdf", mimeType: "application/pdf", sizeBytes: LIMIT + 1 }),
      ),
    ).rejects.toBeInstanceOf(OversizedInlinePdfAttachmentError);
    await expect(
      serializeChatComposerAttachment(
        att({ filename: "big.mp4", mimeType: "video/mp4", sizeBytes: LIMIT + 1 }),
      ),
    ).rejects.toBeInstanceOf(OversizedInlineVideoAttachmentError);
  });
  it("passes local paths through without inlining for every kind", async () => {
    await expect(
      serializeChatComposerAttachment(
        att({
          filename: "big.png",
          mimeType: "image/png",
          localPath: "/ws/big.png",
          sizeBytes: LIMIT + 1,
        }),
      ),
    ).resolves.toEqual({
      kind: "image",
      filename: "big.png",
      localPath: "/ws/big.png",
      mimeType: "image/png",
      sizeBytes: LIMIT + 1,
    });
    await expect(
      serializeChatComposerAttachment(
        att({ filename: "v.mp4", mimeType: "video/mp4", localPath: "/ws/v.mp4", sizeBytes: 5 }),
      ),
    ).resolves.toMatchObject({ kind: "video", localPath: "/ws/v.mp4" });
    await expect(
      serializeChatComposerAttachment(
        att({
          filename: "d.pdf",
          mimeType: "application/pdf",
          localPath: "/ws/d.pdf",
          sizeBytes: 5,
        }),
      ),
    ).resolves.toMatchObject({ kind: "pdf", localPath: "/ws/d.pdf" });
    await expect(
      serializeChatComposerAttachment(
        att({
          filename: "f.zip",
          localPath: "/ws/f.zip",
          sizeBytes: 5,
          sourceKind: "topic-history",
          messageCount: 3,
        }),
      ),
    ).resolves.toEqual({
      kind: "file",
      filename: "f.zip",
      localPath: "/ws/f.zip",
      mimeType: "application/octet-stream",
      sourceKind: "topic-history",
      messageCount: 3,
      sizeBytes: 5,
    });
  });
  it("inlines small media as base64 stripped of the data-url prefix", async () => {
    const img = att({
      filename: "a.png",
      mimeType: "image/png",
      sizeBytes: 3,
      file: new File(["abc"], "a.png", { type: "image/png" }),
    });
    const out = await serializeChatComposerAttachment(img);
    expect(out).toMatchObject({ kind: "image", filename: "a.png" });
    const b64 = out.kind === "image" && "dataBase64" in out ? out.dataBase64 : undefined;
    expect(typeof b64).toBe("string");
    if (typeof b64 === "string") {
      expect(Buffer.from(b64, "base64").toString()).toBe("abc");
    }
    const pdf = att({
      filename: "a.pdf",
      mimeType: "application/pdf;charset=x",
      sizeBytes: 2,
      file: new File(["%PDF"], "a.pdf", { type: "application/pdf" }),
    });
    const pdfOut = await serializeChatComposerAttachment(pdf);
    expect(pdfOut).toMatchObject({ kind: "pdf", mimeType: "application/pdf" });
    const vid = att({
      filename: "a.mp4",
      mimeType: "video/mp4",
      sizeBytes: 2,
      file: new File(["xy"], "a.mp4", { type: "video/mp4" }),
    });
    await expect(serializeChatComposerAttachment(vid)).resolves.toMatchObject({ kind: "video" });
  });
  it("propagates FileReader failures, non-string results and malformed data urls", async () => {
    const imgFile = new File(["abc"], "a.png", { type: "image/png" });
    const imgAtt = att({ filename: "a.png", mimeType: "image/png", sizeBytes: 3, file: imgFile });
    class ErrorReader {
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      error: Error | null = new Error("read blew up");
      result: string | null = null;
      readAsDataURL() {
        this.onerror?.();
      }
    }
    vi.stubGlobal("FileReader", ErrorReader);
    await expect(serializeChatComposerAttachment(imgAtt)).rejects.toThrow("read blew up");
    class ArrayBufferReader {
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      result: ArrayBuffer | null = new ArrayBuffer(1);
      readAsDataURL() {
        this.onload?.();
      }
    }
    vi.stubGlobal("FileReader", ArrayBufferReader);
    await expect(serializeChatComposerAttachment(imgAtt)).rejects.toThrow("读取附件失败");
    class NoCommaReader {
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      result: string | null = "no-comma-here";
      readAsDataURL() {
        this.onload?.();
      }
    }
    vi.stubGlobal("FileReader", NoCommaReader);
    await expect(serializeChatComposerAttachment(imgAtt)).rejects.toThrow("附件数据格式不正确");
  });
  it("errors clearly when inline content is missing", async () => {
    await expect(
      serializeChatComposerAttachment(
        att({ filename: "a.png", mimeType: "image/png", sizeBytes: 1 }),
      ),
    ).rejects.toThrow("附件缺少可读取内容");
  });
  it("preserves original text bytes including BOM, invalid UTF-8, empty files and long paste", async () => {
    const body = "\uFEFF" + "x".repeat(100 * 1024) + "末尾";
    const raw = Buffer.concat([Buffer.from(body), Buffer.from([0xff])]);
    for (const [item, bytes] of [
      [createChatComposerAttachment(new File([raw], "file.log", { type: "text/plain" })), raw],
      [createClipboardTextComposerAttachment(body), Buffer.from(body)],
      [createChatComposerAttachment(new File([], "empty.txt")), Buffer.alloc(0)],
    ] as const) {
      await expect(serializeChatComposerAttachment(item)).resolves.toMatchObject({
        kind: "file",
        sizeBytes: bytes.length,
        dataBase64: bytes.toString("base64"),
      });
    }
  });
  it("rejects oversized text before reading and keeps binary metadata-only", async () => {
    const file = new File(["test"], "huge.txt", { type: "text/plain" });
    Object.defineProperty(file, "size", { value: LIMIT + 1 });
    await expect(serializeChatComposerAttachment(createChatComposerAttachment(file))).rejects.toThrow(
      "proto.payloadTooLarge",
    );
    const bin = att({
      filename: "a.bin",
      mimeType: "application/octet-stream",
      sizeBytes: 2,
      file: new File(["zz"], "a.bin"),
    });
    const binOut = await serializeChatComposerAttachment(bin);
    expect(binOut.kind).toBe("file");
    expect(binOut).not.toHaveProperty("dataBase64");
    expect("textContent" in binOut ? binOut.textContent : undefined).toBeUndefined();
  });
});
