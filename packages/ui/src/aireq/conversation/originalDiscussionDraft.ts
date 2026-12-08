import { parseOriginal, readOriginalImage, type OriginalImage } from "@zcode/shared/aireq-original";
import { MAX_CHAT_ATTACHMENTS } from "@/lib/chatAttachments.js";

type ReadImage = (source: string) => Promise<OriginalImage>;

async function readImage(
  source: string,
  index: number,
  signal: AbortSignal,
  readFromServer: ReadImage,
): Promise<File> {
  const url = new URL(source);
  if (!["http:", "https:", "data:"].includes(url.protocol) || url.username || url.password) {
    throw new Error("Unsupported image URL");
  }
  let image: OriginalImage;
  try {
    image = await readOriginalImage(await fetch(url, { signal, referrerPolicy: "no-referrer" }));
  } catch (error) {
    signal.throwIfAborted();
    if (url.protocol === "data:") throw error;
    image = await readFromServer(source);
  }
  signal.throwIfAborted();
  const [type, extension, bytes] = image;
  return new File([bytes], `yunlong-image-${index + 1}.${extension}`, { type });
}

export async function prepareOriginalDiscussionDraft(
  description: string,
  signal: AbortSignal,
  readFromServer: ReadImage,
) {
  const { text, images, invalidImages } = parseOriginal(description);
  const files: File[] = [];
  const downloadSignal = AbortSignal.any([signal, AbortSignal.timeout(12_000)]);
  let offset = 0;
  while (offset < images.length && files.length < MAX_CHAT_ATTACHMENTS && !downloadSignal.aborted) {
    const batch = images.slice(offset, offset + MAX_CHAT_ATTACHMENTS - files.length);
    const downloads = await Promise.allSettled(
      batch.map((source, index) =>
        readImage(source, offset + index, downloadSignal, readFromServer),
      ),
    );
    files.push(
      ...downloads.flatMap((result) => (result.status === "fulfilled" ? [result.value] : [])),
    );
    offset += batch.length;
  }
  signal.throwIfAborted();
  return { text, files, imageCount: images.length + invalidImages };
}
