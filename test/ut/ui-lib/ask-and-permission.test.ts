import { describe, expect, it } from "bun:test";
import {
  getAskUserQuestionAnswerText,
  normalizeAskUserQuestionInput,
  readAskUserQuestionAnswers,
  readAskUserQuestionInput,
} from "../../../packages/ui/src/lib/askUserQuestion.js";
import {
  getPermissionOptionDisplayKind,
  shouldPreferPermissionOptionName,
  sortPermissionOptions,
} from "../../../packages/ui/src/lib/permissionRequest.js";
import { mergeTaskWithOptimisticMeta } from "../../../packages/ui/src/lib/zcodeTaskMetaMerge.js";
import { PERMISSION_FULL_ACCESS_OPTION_ID } from "@zcode/shared/zcode-protocol-v4";

describe("normalizeAskUserQuestionInput", () => {
  it("normalises the single-question agent shape into the questions pipeline", () => {
    const d = normalizeAskUserQuestionInput({
      header: "Choice",
      question: "Pick a color?",
      options: [{ label: "Red", description: "warm" }, { label: "Blue" }],
    });
    expect(d.questions).toEqual([
      expect.objectContaining({
        id: "question-0",
        question: "Pick a color?",
        type: "single",
        options: [
          expect.objectContaining({
            id: "Red",
            label: "Red",
            description: "warm",
            requiresInput: false,
          }),
          expect.objectContaining({ id: "Blue", label: "Blue" }),
        ],
      }),
    ]);
    expect(d.questions[0]?.customInput).toBeUndefined();
  });
  it("normalises string options, id fallbacks and multi-select flags", () => {
    const d = normalizeAskUserQuestionInput({
      questions: [
        { question: "Q1", type: "multiple", options: ["A", "B"] },
        { id: "q2", prompt: "Q2", multiSelect: true, options: [{ value: "v1", name: "One" }] },
        { question: "Q3", multiple: true, options: [{ optionId: "oid", title: "T" }] },
        { noQuestion: true },
        "not-a-record",
      ],
    });
    expect(d.questions.map((q) => q.type)).toEqual(["multiple", "multiple", "multiple"]);
    expect(d.questions[0]?.options.map((o) => o.id)).toEqual(["option-0", "option-1"]);
    expect(d.questions[1]).toMatchObject({
      id: "q2",
      question: "Q2",
      options: [expect.objectContaining({ id: "v1", label: "One" })],
    });
    expect(d.questions[2]?.options[0]).toMatchObject({ id: "oid", label: "T" });
  });
  it("extracts a trailing custom-input option (flag, placeholder and implicit label) out of options", () => {
    const byFlag = normalizeAskUserQuestionInput({
      questions: [
        { question: "Q", options: [{ label: "A" }, { label: "Custom", requiresInput: true }] },
      ],
    });
    expect(byFlag.questions[0]?.options.map((o) => o.label)).toEqual(["A"]);
    expect(byFlag.questions[0]?.customInput).toMatchObject({
      label: "Custom",
      requiresInput: true,
      placeholder: "Custom",
    });
    const byLabel = normalizeAskUserQuestionInput({
      questions: [{ question: "Q", options: [{ label: "A" }, { label: "其他（请补充）" }] }],
    });
    expect(byLabel.questions[0]?.customInput?.label).toBe("其他（请补充）");
    const byPlaceholder = normalizeAskUserQuestionInput({
      questions: [{ question: "Q", customInputPlaceholder: "Type here", options: ["A"] }],
    });
    expect(byPlaceholder.questions[0]?.customInput).toMatchObject({
      id: "custom-0",
      label: "Type here",
      placeholder: "Type here",
    });
    expect(byPlaceholder.questions[0]?.options).toHaveLength(1);
    // a non-trailing "other" option stays a normal option
    const middle = normalizeAskUserQuestionInput({
      questions: [{ question: "Q", options: [{ label: "Other" }, { label: "B" }] }],
    });
    expect(middle.questions[0]?.customInput).toBeUndefined();
    expect(middle.questions[0]?.options).toHaveLength(2);
    // option with placeholder implies requiresInput even mid-list
    const ph = normalizeAskUserQuestionInput({
      questions: [{ question: "Q", options: [{ label: "A", placeholder: "fill" }] }],
    });
    expect(ph.questions[0]?.customInput).toMatchObject({
      label: "A",
      placeholder: "fill",
      requiresInput: true,
    });
    expect(ph.questions[0]?.options).toEqual([]);
  });
  it("keeps answers only when they are a plain record and handles empty inputs", () => {
    expect(normalizeAskUserQuestionInput(null)).toEqual({ questions: [] });
    expect(normalizeAskUserQuestionInput("str")).toEqual({ questions: [] });
    expect(normalizeAskUserQuestionInput({ questions: [], answers: { Q: "A" } }).answers).toEqual({
      Q: "A",
    });
    expect(
      normalizeAskUserQuestionInput({ questions: [], answers: ["x"] }).answers,
    ).toBeUndefined();
  });
  it("falls back to JSON for label-less record options", () => {
    const d = normalizeAskUserQuestionInput({
      questions: [{ question: "Q", options: [{ weird: 1 }] }],
    });
    expect(d.questions[0]?.options[0]?.label).toBe(JSON.stringify({ weird: 1 }));
  });
});

describe("readAskUserQuestionInput / answers", () => {
  const single = { question: "Pick?", options: ["A", "B"] };
  it("prefers explicit input, then raw.rawInput, then raw.input", () => {
    expect(readAskUserQuestionInput({ input: single })).toBe(single);
    const rawInput = { questions: [{ question: "Q", options: [] }] };
    expect(readAskUserQuestionInput({ input: { nope: 1 }, raw: { rawInput } })).toBe(rawInput);
    const rawSingle = { question: "Raw?", options: [] };
    expect(readAskUserQuestionInput({ raw: { input: rawSingle } })).toBe(rawSingle);
    const fallback = { nope: true };
    expect(readAskUserQuestionInput({ input: fallback })).toBe(fallback);
  });
  it("reads structured answers from output, input and nested raw content", () => {
    expect(readAskUserQuestionAnswers({ output: { answers: { Pick: "A" } } })).toEqual({
      Pick: "A",
    });
    expect(
      readAskUserQuestionAnswers({ output: JSON.stringify({ answers: { Pick: "B" } }) }),
    ).toEqual({ Pick: "B" });
    expect(readAskUserQuestionAnswers({ input: { answers: { Pick: "A" } } })).toEqual({
      Pick: "A",
    });
    expect(
      readAskUserQuestionAnswers({ output: { content: [{ answers: { Pick: "nested" } }] } }),
    ).toEqual({ Pick: "nested" });
    expect(
      readAskUserQuestionAnswers({
        raw: { content: JSON.stringify({ answers: { Pick: "raw" } }) },
      }),
    ).toEqual({ Pick: "raw" });
    expect(
      readAskUserQuestionAnswers({ output: { rawOutput: { answers: { Pick: "ro" } } } }),
    ).toEqual({ Pick: "ro" });
    expect(readAskUserQuestionAnswers({})).toBeUndefined();
    expect(readAskUserQuestionAnswers({ output: "no answers here" })).toBeUndefined();
  });
  it('parses claude-style \'"Q"="A"\' text answers', () => {
    expect(readAskUserQuestionAnswers({ output: `"Pick?"="A"` })).toEqual({ "Pick?": "A" });
    expect(readAskUserQuestionAnswers({ raw: { rawOutput: `"Pick?"="B"` } })).toEqual({
      "Pick?": "B",
    });
  });
  it("parses zcode answered/answered_custom outputs against the input question", () => {
    expect(
      readAskUserQuestionAnswers({ input: single, output: { type: "answered", selected: "A" } }),
    ).toEqual({ "Pick?": "A" });
    expect(
      readAskUserQuestionAnswers({
        input: single,
        output: JSON.stringify({ type: "answered_custom", text: "mine" }),
      }),
    ).toEqual({ "Pick?": "mine" });
    expect(
      readAskUserQuestionAnswers({ input: single, output: { type: "answered", selected: 42 } }),
    ).toBeUndefined();
    expect(
      readAskUserQuestionAnswers({ input: single, output: { type: "skipped" } }),
    ).toBeUndefined();
  });
  it("formats answer text: arrays join with ，, blanks fall back, numbers stringify", () => {
    const q = { id: "q1", question: "Pick?", type: "single" as const, options: [] };
    expect(getAskUserQuestionAnswerText(q, { "Pick?": "A" }, "none")).toBe("A");
    expect(getAskUserQuestionAnswerText(q, { q1: "by id" }, "none")).toBe("by id");
    expect(getAskUserQuestionAnswerText(q, { "Pick?": ["A", " B ", ""] }, "none")).toBe("A，B");
    expect(getAskUserQuestionAnswerText(q, { "Pick?": [] }, "none")).toBe("none");
    expect(getAskUserQuestionAnswerText(q, { "Pick?": "  " }, "none")).toBe("none");
    expect(getAskUserQuestionAnswerText(q, { "Pick?": 7 }, "none")).toBe("7");
    expect(getAskUserQuestionAnswerText(q, undefined, "none")).toBe("none");
    expect(getAskUserQuestionAnswerText(q, { "Pick?": null }, "none")).toBe("none");
  });
});

describe("permission option display kind and ordering", () => {
  it("classifies kinds by allow/approve/reject/deny + always substrings", () => {
    expect(getPermissionOptionDisplayKind("allow_once")).toBe("allowOnce");
    expect(getPermissionOptionDisplayKind("approve")).toBe("allowOnce");
    expect(getPermissionOptionDisplayKind("ALWAYS ALLOW")).toBe("allowAlways");
    expect(getPermissionOptionDisplayKind("reject")).toBe("rejectOnce");
    expect(getPermissionOptionDisplayKind("deny always")).toBe("rejectAlways");
    expect(getPermissionOptionDisplayKind("custom_kind")).toBe("custom");
    expect(getPermissionOptionDisplayKind("")).toBe("custom");
  });
  it("prefers non-generic option names, whitespace-normalised", () => {
    expect(shouldPreferPermissionOptionName({ kind: "allow_once", name: "Allow once" })).toBe(
      false,
    );
    expect(shouldPreferPermissionOptionName({ kind: "allow_once", name: "  Allow   Once " })).toBe(
      false,
    );
    expect(shouldPreferPermissionOptionName({ kind: "allow_once", name: "Run echo hi" })).toBe(
      true,
    );
    expect(shouldPreferPermissionOptionName({ kind: "reject", name: "Deny" })).toBe(false);
    expect(shouldPreferPermissionOptionName({ kind: "custom", name: "Anything" })).toBe(true);
    expect(shouldPreferPermissionOptionName({ kind: "allow_once", name: "   " })).toBe(false);
    expect(shouldPreferPermissionOptionName({ kind: "allow_always", name: "Always allow" })).toBe(
      false,
    );
  });
  it("sorts allowOnce < allowAlways < full-access(1.5) < rejectOnce < rejectAlways < custom, stably", () => {
    const opt = (optionId: string, kind: string, name = kind) =>
      ({ optionId, kind, name }) as never;
    const input: Array<Parameters<typeof sortPermissionOptions>[0][number]> = [
      opt("rej-always", "reject_always"),
      opt("custom1", "custom"),
      opt(PERMISSION_FULL_ACCESS_OPTION_ID, "allow_always"),
      opt("allow-always", "allow_always"),
      opt("allow-once", "allow_once"),
      opt("rej-once", "reject_once"),
      opt("custom2", "weird"),
    ];
    const sorted = sortPermissionOptions(input).map((o: { optionId: string }) => o.optionId);
    expect(sorted).toEqual([
      "allow-once",
      "allow-always",
      PERMISSION_FULL_ACCESS_OPTION_ID,
      "rej-once",
      "rej-always",
      "custom1",
      "custom2",
    ]);
    // input untouched
    expect(input[0]?.optionId).toBe("rej-always");
    expect(sortPermissionOptions([])).toEqual([]);
  });
});

describe("mergeTaskWithOptimisticMeta", () => {
  const task = (over: Record<string, unknown> = {}) =>
    ({
      taskId: "t1",
      title: "Real title",
      updatedAt: 100,
      status: "running",
      ...over,
    }) as never;
  it("keeps the newer task and fills missing fields from the optimistic one", () => {
    const merged = mergeTaskWithOptimisticMeta(
      task(),
      task({
        title: "Opt",
        updatedAt: 50,
        model: "m1",
        provider: "glm",
        changeSummary: { insertions: 1 } as never,
        status: undefined,
      }),
    );
    expect(merged.title).toBe("Real title");
    expect(merged.model).toBe("m1");
    expect(merged.provider).toBe("glm");
    expect(merged.status).toBe("running");
  });
  it("prefers the optimistic task when newer, but never lets a placeholder title overwrite a real one", () => {
    const merged = mergeTaskWithOptimisticMeta(
      task({ title: "Real title" }),
      task({ title: "New session", updatedAt: 200 }),
    );
    expect(merged.title).toBe("Real title");
    const mergedEmpty = mergeTaskWithOptimisticMeta(
      task({ title: "Real" }),
      task({ title: "  ", updatedAt: 200 }),
    );
    expect(mergedEmpty.title).toBe("Real");
    const genuine = mergeTaskWithOptimisticMeta(
      task(),
      task({ title: "Generated", updatedAt: 200 }),
    );
    expect(genuine.title).toBe("Generated");
  });
  it("on equal updatedAt keeps the longer title, and overridden titles win over newer plain ones", () => {
    const eq = mergeTaskWithOptimisticMeta(
      task({ title: "Short" }),
      task({ title: "A much longer title", updatedAt: 100 }),
    );
    expect(eq.title).toBe("A much longer title");
    const overridden = mergeTaskWithOptimisticMeta(
      task({ title: "User named", titleOverridden: true, updatedAt: 100 }),
      task({ title: "Auto generated", updatedAt: 999 }),
    );
    expect(overridden.title).toBe("User named");
    expect(overridden.titleOverridden).toBe(true);
  });
  it("preserves unreadAt presence semantics: explicit optimistic value (even undefined own-prop) wins, otherwise preferred then fallback", () => {
    const withUnread = mergeTaskWithOptimisticMeta(
      task({ unreadAt: "2024-01-01T00:00:00Z" } as never),
      task({ updatedAt: 200 }),
    );
    expect(withUnread.unreadAt).toBe<unknown>("2024-01-01T00:00:00Z");
    const optHasOwn = {
      taskId: "t1",
      title: "Newer",
      updatedAt: 200,
      unreadAt: undefined,
    } as never;
    const cleared = mergeTaskWithOptimisticMeta(
      task({ unreadAt: "2024-01-01T00:00:00Z" } as never),
      optHasOwn,
    );
    expect(cleared.unreadAt).toBeUndefined();
    const neither = mergeTaskWithOptimisticMeta(task(), task({ updatedAt: 200 }));
    expect(neither.unreadAt).toBeUndefined();
  });
});
