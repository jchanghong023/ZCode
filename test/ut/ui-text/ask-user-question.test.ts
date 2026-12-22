import { describe, expect, it } from "bun:test";
import {
  getAskUserQuestionAnswerText,
  normalizeAskUserQuestionInput,
  readAskUserQuestionAnswers,
} from "../../../packages/ui/src/lib/askUserQuestion.js";

const input = { question: "Which release?", options: ["Stable", "Preview"] };

describe("historical question answers", () => {
  it("reads answers from a content object ahead of wrapper text and nested output", () => {
    expect(
      readAskUserQuestionAnswers({
        output: {
          content: { answers: { "Which release?": "Stable" } },
          text: '"Which release?"="Preview"',
          output: { answers: { "Which release?": "Older answer" } },
        },
      }),
    ).toEqual({ "Which release?": "Stable" });
  });

  it("skips non-answer blocks, then reads the answer text without inventing a blank question", () => {
    expect(
      readAskUserQuestionAnswers({
        output: {
          content: ["[]", { type: "text", text: '" "="ignore me" "Which release?"="Preview"' }],
        },
      }),
    ).toEqual({ "Which release?": "Preview" });
  });

  it("restores a custom answer against the actual prompt recovered from a raw envelope", () => {
    expect(
      readAskUserQuestionAnswers({
        input: { questions: [] },
        output: "[]",
        raw: { rawInput: input, output: { type: "answered_custom", text: "Nightly" } },
      }),
    ).toEqual({ "Which release?": "Nightly" });
  });

  it("keeps an input answer instead of assigning a selection to a missing prompt", () => {
    expect(
      readAskUserQuestionAnswers({
        input: { questions: [], answers: { remembered: "Stable" } },
        output: { type: "answered", selected: "Preview" },
      }),
    ).toEqual({ remembered: "Stable" });
  });

  it("keeps a free-text-only prompt after dropping invalid options and resolves its answer by id", () => {
    const [question] = normalizeAskUserQuestionInput({
      questions: [
        { key: "release", prompt: "Release name?", options: [null, []], inputPlaceholder: "Name" },
      ],
    }).questions;
    expect(question).toMatchObject({
      id: "release",
      options: [],
      customInput: { placeholder: "Name" },
    });
    expect(
      getAskUserQuestionAnswerText(
        question!,
        { "Release name?": null, release: "Nightly" },
        "Unanswered",
      ),
    ).toBe("Nightly");
  });

  it("keeps an archived answer attached to its prompt when no options were recorded", () => {
    const [question] = normalizeAskUserQuestionInput({
      questions: [{ question: "Release notes?" }],
    }).questions;
    expect(question).toMatchObject({
      question: "Release notes?",
      options: [],
      customInput: undefined,
    });
    expect(
      getAskUserQuestionAnswerText(question!, { "Release notes?": "Pending" }, "Unanswered"),
    ).toBe("Pending");
  });
});
