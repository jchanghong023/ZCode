import { describe, expect, it } from "bun:test";
import {
  extractActivePromptInputTrigger,
  filterPromptInputSuggestions,
  getActivePromptInputTokenTailLength,
  getBestPromptInputSuggestionIndex,
  getPromptInputTokenTail,
  getPromptInputTriggerSignature,
  type PromptInputSuggestionItem,
} from "../../../packages/ui/src/lib/promptInputTriggers.js";

function item(partial: Partial<PromptInputSuggestionItem>): PromptInputSuggestionItem {
  return {
    id: partial.id ?? partial.value ?? "id",
    trigger: "/",
    value: "",
    label: "",
    description: "",
    ...partial,
  };
}

describe("extractActivePromptInputTrigger", () => {
  it.each([
    ["/mo", { trigger: "/", query: "mo" }],
    ["hi /model", { trigger: "/", query: "model" }],
    ["hi $ski", { trigger: "$", query: "ski" }],
    ["hi #sess_1", { trigger: "#", query: "sess_1" }],
    ["hi @src/a.t", { trigger: "@", query: "src/a.t" }],
    ["@", { trigger: "@", query: "" }],
    ["/", { trigger: "/", query: "" }],
    ["看看@浏", { trigger: "@", query: "浏" }],
  ] as const)("detects %j", (text, expected) => {
    expect(extractActivePromptInputTrigger(text)).toEqual(expected);
  });

  it("normalizes yen aliases to the skill trigger without rewriting the query", () => {
    expect(extractActivePromptInputTrigger("hi ¥rev")).toEqual({ trigger: "$", query: "rev" });
    expect(extractActivePromptInputTrigger("hi ￥rev")).toEqual({ trigger: "$", query: "rev" });
  });

  it("does not trigger slash/skill mid-word or after a completed token", () => {
    expect(extractActivePromptInputTrigger("a/model")).toBeNull();
    expect(extractActivePromptInputTrigger("word$skill")).toBeNull();
    expect(extractActivePromptInputTrigger("hi /model done")).toBeNull();
    expect(extractActivePromptInputTrigger("no triggers here")).toBeNull();
    expect(extractActivePromptInputTrigger("")).toBeNull();
  });

  it("rejects Han-adjacent email-shaped mentions but keeps spaced/punctuated ones", () => {
    // 汉字直接紧邻 @ 且 query 呈域名形态时是邮箱，不是提及。
    expect(extractActivePromptInputTrigger("联系邮箱@example.com")).toBeNull();
    expect(extractActivePromptInputTrigger("用户@例子.公司")).toBeNull();
    // 中文标点后 / 空格后的 @foo.bar 不是邮箱形态，保持触发。
    expect(extractActivePromptInputTrigger("看看，@foo.bar")).toEqual({
      trigger: "@",
      query: "foo.bar",
    });
    expect(extractActivePromptInputTrigger("hi @foo.bar")).toEqual({
      trigger: "@",
      query: "foo.bar",
    });
    // 无点的汉字 query 仍是正常提及。
    expect(extractActivePromptInputTrigger("联系@张三")).toEqual({ trigger: "@", query: "张三" });
  });

  it("signature distinguishes trigger and query, null stays null", () => {
    expect(getPromptInputTriggerSignature({ trigger: "@", query: "src" })).toBe("@:src");
    expect(getPromptInputTriggerSignature({ trigger: "/", query: "" })).toBe("/:".slice(0, 2));
    expect(getPromptInputTriggerSignature(null)).toBeNull();
  });
});

describe("getPromptInputTokenTail", () => {
  it("mention tails keep path slashes, other triggers stop at a slash", () => {
    expect(getPromptInputTokenTail("@", "src/a.ts and more")).toBe("src/a.ts");
    expect(getPromptInputTokenTail("/", "abc/def")).toBe("abc");
    expect(getPromptInputTokenTail("$", "skill/sub")).toBe("skill");
    expect(getPromptInputTokenTail("#", "sess_1 rest")).toBe("sess_1");
  });

  it("tails stop at whitespace and rival triggers", () => {
    expect(getPromptInputTokenTail("@", "a b")).toBe("a");
    expect(getPromptInputTokenTail("@", "@x")).toBe("");
    expect(getPromptInputTokenTail("/", " x")).toBe("");
  });
});

describe("getActivePromptInputTokenTailLength", () => {
  it("counts only the candidate-owned suffix of the typed tail", () => {
    const trigger = { trigger: "/" as const, query: "go" };
    expect(getActivePromptInputTokenTailLength(trigger, "al", ["goal"])).toBe(2);
    expect(getActivePromptInputTokenTailLength(trigger, "al", "/goal")).toBe(2);
    // tail 与候选未输入后缀对不上时不得吞掉正文。
    expect(getActivePromptInputTokenTailLength(trigger, "xyz", ["goal"])).toBe(0);
    // 只对齐到较短一侧。
    expect(getActivePromptInputTokenTailLength(trigger, "alextra", ["goal"])).toBe(2);
    expect(getActivePromptInputTokenTailLength(trigger, "a", ["goal"])).toBe(1);
  });

  it("bare trigger never consumes following prose, empty tail is zero", () => {
    expect(
      getActivePromptInputTokenTailLength({ trigger: "@", query: "" }, "file.ts", ["file.ts"]),
    ).toBe(0);
    expect(
      getActivePromptInputTokenTailLength({ trigger: "/", query: "go" }, " rest", ["goal"]),
    ).toBe(0);
  });

  it("picks the longest matching candidate and ignores non-prefix candidates", () => {
    const trigger = { trigger: "/" as const, query: "go" };
    expect(getActivePromptInputTokenTailLength(trigger, "al", ["golf", "goal", "other"])).toBe(2);
    expect(getActivePromptInputTokenTailLength(trigger, "al", ["gogoal"])).toBe(0);
    expect(getActivePromptInputTokenTailLength(trigger, "al", [])).toBe(0);
    // mention 候选带 @ 前缀同样被剥离比较：query "sr"、tail "c/a.ts" 全长命中。
    expect(
      getActivePromptInputTokenTailLength({ trigger: "@", query: "sr" }, "c/a.ts", ["@src/a.ts"]),
    ).toBe(6);
  });
});

describe("filterPromptInputSuggestions", () => {
  const prefix = item({ id: "prefix", value: "model", label: "Model", description: "config" });
  const substring = item({ id: "substr", value: "xmodel", label: "Other", description: "config" });
  const subsequence = item({
    id: "subseq",
    value: "mangoed",
    label: "Tools",
    description: "config",
  });
  const keywordOnly = item({
    id: "kw",
    value: "zzz",
    label: "Zzz",
    description: "config",
    keywords: ["model"],
  });
  const noMatch = item({ id: "none", value: "alpha", label: "Alpha", description: "config" });

  it("ranks value-prefix above substring above subsequence above keywords", () => {
    const result = filterPromptInputSuggestions(
      [noMatch, subsequence, keywordOnly, substring, prefix],
      "mod",
    );
    expect(result.map((s) => s.id)).toEqual(["prefix", "substr", "subseq", "kw"]);
  });

  it("null query yields nothing; blank query returns the list untouched", () => {
    const list = [prefix, noMatch];
    expect(filterPromptInputSuggestions(list, null)).toEqual([]);
    expect(filterPromptInputSuggestions(list, "")).toBe(list);
    expect(filterPromptInputSuggestions(list, "  ")).toBe(list);
  });

  it("is case-insensitive and trims the query", () => {
    expect(filterPromptInputSuggestions([prefix], " MOD ").map((s) => s.id)).toEqual(["prefix"]);
  });

  it("keeps stable order for equal scores", () => {
    const a = item({ id: "a", value: "model-a", label: "Same", description: "d" });
    const b = item({ id: "b", value: "model-b", label: "Same", description: "d" });
    // value 长度相同 -> 同分 -> 原始次序。
    expect(filterPromptInputSuggestions([b, a], "model").map((s) => s.id)).toEqual(["b", "a"]);
  });
});

describe("getBestPromptInputSuggestionIndex", () => {
  const first = item({ id: "1", value: "xmodel", label: "One", description: "d" });
  const second = item({ id: "2", value: "model", label: "Two", description: "d" });

  it("returns the index of the best-scoring item even when it is not first", () => {
    expect(getBestPromptInputSuggestionIndex([first, second], "mod")).toBe(1);
  });

  it("defaults to 0 for blank/null queries and when nothing matches", () => {
    expect(getBestPromptInputSuggestionIndex([first, second], "")).toBe(0);
    expect(getBestPromptInputSuggestionIndex([first, second], null)).toBe(0);
    expect(getBestPromptInputSuggestionIndex([first, second], "qqq")).toBe(0);
    expect(getBestPromptInputSuggestionIndex([], "mod")).toBe(0);
  });
});
