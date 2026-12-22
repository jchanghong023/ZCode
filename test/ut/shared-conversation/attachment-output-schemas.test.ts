import { describe, expect, it } from "bun:test";
import { attachmentSourceKindSchema } from "../../../packages/shared/src/attachment-source.js";
import { executionOutputPreviewSchema } from "../../../packages/shared/src/execution-output-preview.js";
import { bashOutputDisplaySchema } from "../../../packages/shared/src/bash-output-display.js";

describe("attachmentSourceKindSchema", () => {
  it("accepts exactly the two file-reference source kinds", () => {
    expect(attachmentSourceKindSchema.safeParse("clipboard-text").success).toBe(true);
    expect(attachmentSourceKindSchema.safeParse("topic-history").success).toBe(true);
    expect(attachmentSourceKindSchema.safeParse("upload").success).toBe(false);
    expect(attachmentSourceKindSchema.safeParse("").success).toBe(false);
    expect(attachmentSourceKindSchema.safeParse(undefined).success).toBe(false);
    expect(attachmentSourceKindSchema.safeParse(3).success).toBe(false);
  });
});

describe("executionOutputPreviewSchema", () => {
  const valid = {
    text: "some output",
    fullText: "some output",
    totalLines: 1,
    totalBytes: 11,
    linesEstimated: false,
  };

  it("accepts a well-formed bounded preview, including empty text", () => {
    expect(executionOutputPreviewSchema.safeParse(valid).success).toBe(true);
    expect(
      executionOutputPreviewSchema.safeParse({
        ...valid,
        text: "",
        fullText: "",
        totalLines: 0,
        totalBytes: 0,
      }).success,
    ).toBe(true);
  });

  it("caps both text fields at 4096 characters", () => {
    expect(
      executionOutputPreviewSchema.safeParse({ ...valid, text: "x".repeat(4_096) }).success,
    ).toBe(true);
    expect(
      executionOutputPreviewSchema.safeParse({ ...valid, text: "x".repeat(4_097) }).success,
    ).toBe(false);
    expect(
      executionOutputPreviewSchema.safeParse({ ...valid, fullText: "x".repeat(4_097) }).success,
    ).toBe(false);
  });

  it("requires nonnegative integer counters and the estimation flag", () => {
    expect(executionOutputPreviewSchema.safeParse({ ...valid, totalLines: -1 }).success).toBe(
      false,
    );
    expect(executionOutputPreviewSchema.safeParse({ ...valid, totalBytes: 1.5 }).success).toBe(
      false,
    );
    const { linesEstimated: _flag, ...withoutFlag } = valid;
    expect(executionOutputPreviewSchema.safeParse(withoutFlag).success).toBe(false);
    expect(
      executionOutputPreviewSchema.safeParse({ ...valid, linesEstimated: "yes" }).success,
    ).toBe(false);
  });

  it("is strict: replayable transport state must not leak into the preview shape", () => {
    expect(executionOutputPreviewSchema.safeParse({ ...valid, cursor: 12 }).success).toBe(false);
    expect(executionOutputPreviewSchema.safeParse({ ...valid, text: 42 }).success).toBe(false);
  });
});

describe("bashOutputDisplaySchema", () => {
  const valid = { kind: "bash_output", output: "hello", truncated: false };

  it("accepts bounded output with and without a retained output path", () => {
    expect(bashOutputDisplaySchema.safeParse(valid).success).toBe(true);
    expect(bashOutputDisplaySchema.safeParse({ ...valid, truncated: true }).success).toBe(true);
    expect(
      bashOutputDisplaySchema.safeParse({ ...valid, outputPath: "/tmp/out.log" }).success,
    ).toBe(true);
    expect(bashOutputDisplaySchema.safeParse({ ...valid, output: "" }).success).toBe(true);
  });

  it("caps output at 150k characters and outputPath at 32768", () => {
    expect(
      bashOutputDisplaySchema.safeParse({ ...valid, output: "x".repeat(150_000) }).success,
    ).toBe(true);
    expect(
      bashOutputDisplaySchema.safeParse({ ...valid, output: "x".repeat(150_001) }).success,
    ).toBe(false);
    expect(
      bashOutputDisplaySchema.safeParse({ ...valid, outputPath: "p".repeat(32_769) }).success,
    ).toBe(false);
    expect(bashOutputDisplaySchema.safeParse({ ...valid, outputPath: "" }).success).toBe(false);
  });

  it("pins the kind literal, requires the truncation flag and rejects extra keys", () => {
    expect(bashOutputDisplaySchema.safeParse({ ...valid, kind: "bash" }).success).toBe(false);
    const { truncated: _flag, ...withoutFlag } = valid;
    expect(bashOutputDisplaySchema.safeParse(withoutFlag).success).toBe(false);
    expect(bashOutputDisplaySchema.safeParse({ ...valid, truncated: "true" }).success).toBe(false);
    expect(bashOutputDisplaySchema.safeParse({ ...valid, fullOutputPath: "/tmp/x" }).success).toBe(
      false,
    );
  });
});
