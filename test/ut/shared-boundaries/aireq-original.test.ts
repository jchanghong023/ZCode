import { expect, it } from "bun:test";
import {
  originalDescriptionHtml,
  parseOriginal,
  readOriginalImage,
} from "../../../packages/shared/src/aireq-original.js";
import { PROTOCOL_V4_LIMITS } from "../../../packages/shared/src/zcode-protocol-v4/core.js";

it("renders legacy Markdown for editing without reinterpreting stored rich-text HTML", () => {
  const html = originalDescriptionHtml("## Acceptance\n\n~~Draft~~ **Ready**\n\nChoose A & B.");
  expect(html).toMatch(
    /^<h2>Acceptance<\/h2>\s*<p><del>Draft<\/del> <strong>Ready<\/strong><\/p>\s*<p>Choose A &(?:amp|#38|#x26); B\.<\/p>$/,
  );
  const saved = '<p data-alignment="center">Keep <strong>this layout</strong>.</p>';
  expect(originalDescriptionHtml(saved)).toBe(saved);
});

it("keeps image descriptions in discussion text and attaches safe sources only once in reading order", () => {
  const gif = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==";
  const diagram = "https://assets.example.test/flow.png";
  const raw = [
    `![Flow diagram](${diagram})`,
    `<p>Before <img alt=" " src="${gif}"> after.</p>`,
    `<img src="${diagram}" alt="Same diagram again">`,
    '<img src="javascript:alert(1)" alt="Unavailable diagram">',
  ].join("\n\n");
  const { text, images, invalidImages } = parseOriginal(raw);
  expect(text.replace(/\s+/g, " ")).toBe(
    "Flow diagram Before after. Same diagram again Unavailable diagram",
  );
  expect(images).toEqual([diagram, gif]);
  expect(invalidImages).toBe(1);
});

const ascii = (text: string) => new TextEncoder().encode(text);
const bytes = (...values: number[]) => Uint8Array.of(...values);

it.each([
  ["jpeg", "jpg", bytes(255, 216, 255, 224, 0, 16, ...ascii("JFIF\0"))],
  [
    "gif",
    "gif",
    Uint8Array.from(atob("R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw=="), (char) =>
      char.charCodeAt(0),
    ),
  ],
  ["webp", "webp", bytes(...ascii("RIFF"), 26, 0, 0, 0, ...ascii("WEBPVP8 "))],
  ["bmp", "bmp", bytes(...ascii("BM"), 58, 0, 0, 0, 0, 0, 0, 0, 54, 0, 0, 0)],
  ["avif", "avif", bytes(0, 0, 0, 24, ...ascii("ftypavif\0\0\0\0avifmif1"))],
] as const)(
  "identifies %s bytes in an octet-stream response even when its signature spans chunks",
  async (type, extension, payload) => {
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(payload.subarray(0, 2));
        controller.enqueue(payload.subarray(2));
        controller.close();
      },
    });
    const result = await readOriginalImage(
      new Response(body, { headers: { "content-type": "application/octet-stream" } }),
    );
    expect(result).toEqual([`image/${type}`, extension, payload]);
    expect(body.locked).toBe(false);
  },
);

it.each([
  ["truncated JPEG marker", bytes(255, 216)],
  ["WAVE instead of WebP", bytes(...ascii("RIFF"), 36, 0, 0, 0, ...ascii("WAVEfmt "))],
  ["truncated BMP header", ascii("BM")],
] as const)("does not attach a %s despite the advertised image MIME type", async (_, payload) => {
  await expect(
    readOriginalImage(new Response(payload, { headers: { "content-type": "image/webp" } })),
  ).rejects.toThrow("Unsupported raster image");
});

it("cancels a streamed image that actually exceeds the limit after advertising a smaller size", async () => {
  const limit = PROTOCOL_V4_LIMITS.attachmentMaxBytes;
  const chunk = new Uint8Array(64 * 1024);
  chunk.set(bytes(137, 80, 78, 71, 13, 10, 26, 10));
  let bytesSent = 0;
  let canceled = false;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (bytesSent < limit) {
        const next = chunk.subarray(0, Math.min(chunk.byteLength, limit - bytesSent));
        bytesSent += next.byteLength;
        controller.enqueue(next);
      } else {
        controller.enqueue(chunk.subarray(0, 1));
      }
    },
    cancel() {
      canceled = true;
    },
  });
  await expect(
    readOriginalImage(
      new Response(body, {
        headers: { "content-length": String(limit - 1), "content-type": "image/png" },
      }),
    ),
  ).rejects.toThrow("Image exceeds the attachment limit");
  expect(canceled).toBe(true);
  expect(body.locked).toBe(false);
});
