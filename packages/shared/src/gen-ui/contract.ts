import { z } from "zod";

const GEN_UI_STATE_MAX_BYTES = 16 * 1024;
const GEN_UI_STATE_MAX_ENTRIES = 100;
const GEN_UI_CONTEXT_MAX_BYTES = 64 * 1024;

/** This is a wire-format check. The executor owns normalization and filesystem authorization. */
const genUiPathSchema = z
  .string()
  .min(1)
  .max(4096)
  .refine((path) => {
    if (path.includes("\0") || /[\r\n]/u.test(path)) return false;
    const segments = path.split(/[\\/]/u);
    return (
      /^(?:\/|[A-Za-z]:[\\/]|\\\\)/u.test(path) &&
      !segments.includes("..") &&
      /^[a-z0-9]+(?:-[a-z0-9]+)*\.html$/u.test(segments.at(-1) ?? "")
    );
  }, "Expected an absolute executor path to a lowercase-hyphenated HTML file");
export const genUiReferenceSchema = z
  .object({
    path: genUiPathSchema,
    title: z.string().max(250).optional(),
    mode: z.enum(["wide"]).optional(),
  })
  .strict();
export type GenUiReference = z.infer<typeof genUiReferenceSchema>;

function serializeJson(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) => {
    if (
      typeof item === "undefined" ||
      typeof item === "function" ||
      typeof item === "symbol" ||
      typeof item === "bigint" ||
      (typeof item === "number" && !Number.isFinite(item))
    ) {
      throw new Error("Widget state must contain JSON values only");
    }
    return item;
  });
}

export const genUiModelContextSchema = z
  .array(z.object({ path: genUiPathSchema, state: z.unknown() }).strict())
  .max(GEN_UI_STATE_MAX_ENTRIES)
  .transform((entries, context) => {
    try {
      const serialized = serializeJson(entries);
      if (
        new TextEncoder().encode(serialized).byteLength > GEN_UI_CONTEXT_MAX_BYTES ||
        entries.some(
          (entry) =>
            new TextEncoder().encode(serializeJson(entry.state)).byteLength >
            GEN_UI_STATE_MAX_BYTES,
        )
      ) {
        throw new Error("Gen UI model context exceeds its size limit");
      }
      return JSON.parse(serialized) as Array<{ path: string; state: unknown }>;
    } catch (error) {
      context.addIssue({
        code: "custom",
        message: error instanceof Error ? error.message : "Invalid Gen UI model context",
      });
      return z.NEVER;
    }
  });
