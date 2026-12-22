import { join } from "node:path";
import { describe, expect, it } from "bun:test";
import {
  existingFilesInputSchema,
  filePathInputSchema,
  fileRangeInputSchema,
  isInsideDirectory,
  mediaTypeOf,
  requireSingleFileRequest,
  workspaceFileSearchInputSchema,
} from "../../../packages/server/src/web-file-contract.js";

const root = join("C:", "srv", "root");

describe("isInsideDirectory", () => {
  it("accepts the root itself and nested descendants", () => {
    expect(isInsideDirectory(root, root)).toBe(true);
    expect(isInsideDirectory(root, join(root, "a", "b.txt"))).toBe(true);
    expect(isInsideDirectory(root, join(root, "a", "..", "b.txt"))).toBe(true);
  });

  it("keeps a literal `..foo` name inside instead of treating it as escape", () => {
    expect(isInsideDirectory(root, join(root, "..foo"))).toBe(true);
    expect(isInsideDirectory(root, join(root, "..foo", "x.txt"))).toBe(true);
  });

  it("rejects parents, siblings sharing a prefix, and other drives", () => {
    expect(isInsideDirectory(root, join(root, "..", "secret.txt"))).toBe(false);
    expect(isInsideDirectory(root, join("C:", "srv"))).toBe(false);
    expect(isInsideDirectory(root, `${root}-evil${join("x.txt")}`)).toBe(false);
    expect(isInsideDirectory(root, join("D:", "srv", "root", "x.txt"))).toBe(false);
  });
});

describe("request schemas", () => {
  it("bounds workspace search limit to the shared display cap and rejects fractions", () => {
    expect(
      workspaceFileSearchInputSchema.parse({ rootPath: "r", query: "q", limit: 0 }),
    ).toMatchObject({ limit: 0 });
    expect(
      workspaceFileSearchInputSchema.parse({ rootPath: "r", query: "q", limit: 1000 }),
    ).toMatchObject({ limit: 1000 });
    expect(() =>
      workspaceFileSearchInputSchema.parse({ rootPath: "r", query: "q", limit: 1001 }),
    ).toThrow();
    expect(() =>
      workspaceFileSearchInputSchema.parse({ rootPath: "r", query: "q", limit: 1.5 }),
    ).toThrow();
    expect(() =>
      workspaceFileSearchInputSchema.parse({ rootPath: "r", query: "q", limit: -1 }),
    ).toThrow();
  });

  it("rejects unknown keys and missing required fields in every request shape", () => {
    expect(() =>
      workspaceFileSearchInputSchema.parse({ rootPath: "r", query: "q", extra: 1 }),
    ).toThrow();
    expect(() => workspaceFileSearchInputSchema.parse({ rootPath: "r" })).toThrow();
    expect(() => filePathInputSchema.parse({ path: "p", extra: 1 })).toThrow();
    expect(() => filePathInputSchema.parse({})).toThrow();
    expect(existingFilesInputSchema.parse({ paths: ["a", "b"] })).toEqual({
      paths: ["a", "b"],
    });
    expect(() => existingFilesInputSchema.parse({ paths: "a" })).toThrow();
    expect(() => existingFilesInputSchema.parse({ paths: [1] })).toThrow();
  });

  it("requires non-negative integer ranges", () => {
    expect(fileRangeInputSchema.parse({ path: "p", offset: 0, length: 0 })).toEqual({
      path: "p",
      offset: 0,
      length: 0,
    });
    expect(() => fileRangeInputSchema.parse({ path: "p", offset: -1, length: 1 })).toThrow();
    expect(() => fileRangeInputSchema.parse({ path: "p", offset: 0, length: 2.5 })).toThrow();
  });

  it("requireSingleFileRequest throws a public invalid-argument error unless exactly one arg", () => {
    expect(() => requireSingleFileRequest(1)).not.toThrow();
    for (const count of [0, 2, -1]) {
      try {
        requireSingleFileRequest(count);
        expect.unreachable();
      } catch (error) {
        expect(error).toMatchObject({
          message: "文件操作必须接收一个请求对象。",
          code: "INVALID_ARGUMENT",
          publicMessage: true,
        });
      }
    }
  });
});

function bytes(...parts: Array<number | number[] | string | Buffer>): Buffer {
  const chunks: Buffer[] = [];
  for (const part of parts) {
    if (typeof part === "string") chunks.push(Buffer.from(part, "latin1"));
    else if (Array.isArray(part)) chunks.push(Buffer.from(part));
    else if (typeof part === "number") chunks.push(Buffer.from([part]));
    else chunks.push(part);
  }
  return Buffer.concat(chunks);
}

describe("mediaTypeOf signature detection", () => {
  it.each([
    ["png", bytes([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]), "image/png"],
    ["jpeg", bytes([0xff, 0xd8, 0xff, 0xe0]), "image/jpeg"],
    ["gif87", bytes("GIF87a...."), "image/gif"],
    ["gif89", bytes("GIF89a...."), "image/gif"],
    ["webp", bytes("RIFF", [0, 0, 0, 0], "WEBP"), "image/webp"],
    ["bmp", bytes("BM", Buffer.alloc(12)), "image/bmp"],
    ["tiff-le", bytes([0x49, 0x49, 0x2a, 0]), "image/tiff"],
    ["tiff-be", bytes([0x4d, 0x4d, 0, 0x2a]), "image/tiff"],
    ["pdf", bytes("%PDF-1.7"), "application/pdf"],
    ["wav", bytes("RIFF", [0, 0, 0, 0], "WAVE"), "audio/wav"],
    ["avi", bytes("RIFF", [0, 0, 0, 0], "AVI "), "video/x-msvideo"],
    ["flac", bytes("fLaC...."), "audio/flac"],
    ["ogg", bytes("OggS...."), "audio/ogg"],
    ["mp3-id3", bytes("ID3...."), "audio/mpeg"],
    ["mp3-frame", bytes([0xff, 0xfb, 0x90, 0]), "audio/mpeg"],
    ["webm", bytes([0x1a, 0x45, 0xdf, 0xa3], "....webm...."), "video/webm"],
  ])("detects %s by container signature", (_name, input, expected) => {
    expect(mediaTypeOf(input as Buffer)).toBe(expected);
  });

  it.each(["avif", "avis"])("detects ftyp brand %s as avif", (brand) => {
    expect(mediaTypeOf(bytes([0, 0, 0, 24], "ftyp", brand))).toBe("image/avif");
  });
  it.each(["heic", "heix"])("detects ftyp brand %s as heic", (brand) => {
    expect(mediaTypeOf(bytes([0, 0, 0, 24], "ftyp", brand))).toBe("image/heic");
  });
  it.each([
    ["M4A ", "audio/mp4"],
    ["M4B ", "audio/mp4"],
    ["M4V ", "video/x-m4v"],
    ["qt  ", "video/quicktime"],
    ["isom", "video/mp4"],
    ["iso2", "video/mp4"],
    ["mp41", "video/mp4"],
    ["mp42", "video/mp4"],
    ["avc1", "video/mp4"],
    ["dash", "video/mp4"],
    ["MSNV", "video/mp4"],
  ])("detects ftyp brand %s", (brand, expected) => {
    expect(mediaTypeOf(bytes([0, 0, 0, 24], "ftyp", brand))).toBe(expected);
  });

  it("does not upgrade plain text, truncated or unknown signatures by extension-like content", () => {
    expect(mediaTypeOf(Buffer.from("hello ftypisom", "utf8"))).toBeUndefined();
    expect(mediaTypeOf(bytes([0x89, 0x50, 0x4e]))).toBeUndefined();
    expect(mediaTypeOf(bytes([0, 0, 0, 24], "ftyp", "zzzz"))).toBeUndefined();
    expect(mediaTypeOf(bytes([0xff, 0xf8, 0x90, 0]))).toBeUndefined();
    expect(mediaTypeOf(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]))).toBeUndefined();
    expect(mediaTypeOf(Buffer.alloc(0))).toBeUndefined();
    // EBML container without a webm marker is not claimed as webm.
    expect(
      mediaTypeOf(bytes([0x1a, 0x45, 0xdf, 0xa3], "....mkv.....", [0xff, 0xfe])),
    ).toBeUndefined();
    // Invalid UTF-8 binary is not media.
    expect(mediaTypeOf(Buffer.from([0xff, 0x1f, 0x00, 0x80]))).toBeUndefined();
  });

  it("recognizes only well-formed SVG documents carrying the SVG xmlns", () => {
    expect(
      mediaTypeOf(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><rect/></svg>', "utf8")),
    ).toBe("image/svg+xml");
    expect(
      mediaTypeOf(
        Buffer.from(
          "<?xml version=\"1.0\"?>\n<svg xmlns='http://www.w3.org/2000/svg'></svg>\n",
          "utf8",
        ),
      ),
    ).toBe("image/svg+xml");
    expect(mediaTypeOf(Buffer.from("<svg><rect/></svg>", "utf8"))).toBeUndefined();
    expect(
      mediaTypeOf(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg">', "utf8")),
    ).toBeUndefined();
    expect(
      mediaTypeOf(Buffer.from('text <svg xmlns="http://www.w3.org/2000/svg"></svg>', "utf8")),
    ).toBeUndefined();
  });
});
