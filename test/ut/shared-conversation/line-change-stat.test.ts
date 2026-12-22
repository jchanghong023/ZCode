import { describe, expect, it } from "bun:test";
import { computeLineChangeStat } from "../../../packages/shared/src/lineChangeStat.js";

describe("computeLineChangeStat", () => {
  it("treats a null before-content as a pure addition of every line", () => {
    expect(computeLineChangeStat(null, "a\nb\nc")).toEqual({ added: 3, removed: 0 });
    expect(computeLineChangeStat(null, "")).toEqual({ added: 0, removed: 0 });
    expect(computeLineChangeStat(null, "only")).toEqual({ added: 1, removed: 0 });
  });

  it("empty before string behaves like no lines, and empty after removes everything", () => {
    expect(computeLineChangeStat("", "a\nb")).toEqual({ added: 2, removed: 0 });
    expect(computeLineChangeStat("a\nb\nc", "")).toEqual({ added: 0, removed: 3 });
    expect(computeLineChangeStat("", "")).toEqual({ added: 0, removed: 0 });
  });

  it("identical contents have no changes, with or without a trailing newline", () => {
    expect(computeLineChangeStat("a\nb\nc", "a\nb\nc")).toEqual({ added: 0, removed: 0 });
    expect(computeLineChangeStat("a\nb\nc\n", "a\nb\nc")).toEqual({ added: 0, removed: 0 });
    expect(computeLineChangeStat("a\nb\nc", "a\nb\nc\n")).toEqual({ added: 0, removed: 0 });
  });

  it("counts a single changed line in the middle as one add and one remove", () => {
    expect(computeLineChangeStat("a\nb\nc\nd", "a\nB\nc\nd")).toEqual({ added: 1, removed: 1 });
  });

  it("pure insertions and deletions around a common core", () => {
    expect(computeLineChangeStat("a\nd", "a\nb\nc\nd")).toEqual({ added: 2, removed: 0 });
    expect(computeLineChangeStat("a\nb\nc\nd", "a\nd")).toEqual({ added: 0, removed: 2 });
    expect(computeLineChangeStat("a\nb", "x\na\nb\ny")).toEqual({ added: 2, removed: 0 });
  });

  it("uses LCS for reordered content instead of reporting the whole file", () => {
    // Common subsequence b,c survives; only a -> d is a real change.
    expect(computeLineChangeStat("a\nb\nc", "b\nc\nd")).toEqual({ added: 1, removed: 1 });
    // Moving the last line to the front keeps 3 of 4 lines unchanged.
    expect(computeLineChangeStat("a\nb\nc\nd", "d\na\nb\nc")).toEqual({ added: 1, removed: 1 });
  });

  it("duplicate lines are matched by count, not by identity alone", () => {
    expect(computeLineChangeStat("x\nx\nx", "x\nx")).toEqual({ added: 0, removed: 1 });
    expect(computeLineChangeStat("x\nx", "x\nx\nx\nx")).toEqual({ added: 2, removed: 0 });
    expect(computeLineChangeStat("a\nx\nb\nx\nc", "a\nx\nx\nc")).toEqual({
      added: 0,
      removed: 1,
    });
  });

  it("CRLF and LF versions of the same text are equal line-by-line", () => {
    expect(computeLineChangeStat("a\r\nb\r\nc\r\n", "a\nb\nc")).toEqual({ added: 0, removed: 0 });
    expect(computeLineChangeStat("a\nb\nc", "a\r\nB\r\nc\r\n")).toEqual({ added: 1, removed: 1 });
    expect(computeLineChangeStat("a\r\nb\r\n", "a\r\nb\r\nc\r\n")).toEqual({
      added: 1,
      removed: 0,
    });
  });

  it("blank lines are real lines", () => {
    expect(computeLineChangeStat("a\n\nb", "a\nb")).toEqual({ added: 0, removed: 1 });
    expect(computeLineChangeStat("a\nb", "a\n\nb")).toEqual({ added: 1, removed: 0 });
    // Trailing blank line: "a\n\n" is lines [a, ""] after the final newline pop.
    expect(computeLineChangeStat("a\n", "a\n\n")).toEqual({ added: 1, removed: 0 });
    expect(computeLineChangeStat("\n", "")).toEqual({ added: 0, removed: 1 });
  });

  it("a lone carriage return inside a line is content, not a line ending", () => {
    expect(computeLineChangeStat("a\rb\nc", "a\rb\nc")).toEqual({ added: 0, removed: 0 });
    expect(computeLineChangeStat("a\rb", "a\rc")).toEqual({ added: 1, removed: 1 });
  });

  it("falls back to whole-tail counts when the trimmed middle exceeds the LCS cell budget", () => {
    // 350 shared lines interleaved with 350 changed lines on each side (700x700 trimmed
    // middle, over the 400_000-cell budget): LCS would report 350/350, the fallback
    // reports the full tails.
    const common = Array.from({ length: 350 }, (_, i) => `common-${i}`);
    const beforeLines: string[] = [];
    const afterLines: string[] = [];
    for (let i = 0; i < 350; i += 1) {
      beforeLines.push(common[i]!, `old-${i}`);
      afterLines.push(common[i]!, `new-${i}`);
    }
    // Distinct sentinel lines at both ends keep prefix/suffix trimming out of the middle.
    expect(
      computeLineChangeStat(
        ["before-start", ...beforeLines, "before-end"].join("\n"),
        ["after-start", ...afterLines, "after-end"].join("\n"),
      ),
    ).toEqual({ added: 702, removed: 702 });
  });

  it("still uses LCS just under the cell budget", () => {
    const common = Array.from({ length: 250 }, (_, i) => `common-${i}`);
    const beforeLines: string[] = [];
    const afterLines: string[] = [];
    for (let i = 0; i < 250; i += 1) {
      beforeLines.push(common[i]!, `old-${i}`);
      afterLines.push(common[i]!, `new-${i}`);
    }
    // 500 x 500 = 250_000 cells, under the 400_000 budget: shared lines are not counted.
    expect(computeLineChangeStat(beforeLines.join("\n"), afterLines.join("\n"))).toEqual({
      added: 250,
      removed: 250,
    });
  });
});
