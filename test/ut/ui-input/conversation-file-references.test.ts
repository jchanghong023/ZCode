import { describe, expect, it } from "bun:test";
import { extractConversationPreviewFileReferences } from "@zcode/shared";
import {
  buildAssistantPreviewCardsFromReferences,
  extractAssistantFileReferences,
} from "../../../packages/ui/src/lib/assistantPreviewCards.js";
import { projectZCodeFileCitations } from "../../../packages/ui/src/lib/zcodeFileCitation.js";
import {
  buildFileMentionMarkdown,
  buildSkillMentionMarkdown,
  parseMentionMarkdown,
} from "../../../packages/ui/src/mentions/mentionMarkdown.js";
import {
  createActivePromptInputTokenSnapshot,
  getActivePromptInputTokenReplacementRange,
} from "../../../packages/ui/src/mentions/activePromptInputToken.js";

const workspace = "F:/work";

describe.each([
  ["message previews", extractAssistantFileReferences],
  ["shared artifact candidates", extractConversationPreviewFileReferences],
] as const)("%s", (_surface, extract) => {
  it("keeps the file path separate from the line, column and URL fragment", () => {
    expect(extract("[report](file:///F:/work/a%20b.md:10:3#L10)", workspace)).toMatchObject([
      { kind: "markdown", path: "F:/work/a b.md" },
    ]);
  });

  it.each(["https://example.com:3000/", "http://[::1]:3000/(report).pdf"])(
    "preserves the file reference after %s",
    (url) => {
      const content = `See ${url} and then notes.pdf`;
      expect(extract(content, workspace)).toEqual([
        {
          start: content.indexOf("notes.pdf"),
          end: content.length,
          path: "F:/work/notes.pdf",
          kind: "pdf",
          raw: "notes.pdf",
        },
      ]);
    },
  );

  it("does not treat a web Markdown link or a file URL embedded in its query as a local file", () => {
    expect(
      extract(
        "[Remote](HTTPS://example.com/report.pdf) and https://example.com/?src=file:///F:/work/report.pdf",
        workspace,
      ),
    ).toEqual([]);
  });
});

it("offers the changed markdown file linked with a line number as a preview card", () => {
  const content = "See file:///F:/work/report.md:10";
  const references = extractAssistantFileReferences(content, workspace);
  expect(
    buildAssistantPreviewCardsFromReferences(content, workspace, references, {
      changedFilePaths: ["F:/work/report.md"],
    }),
  ).toMatchObject([{ type: "markdown", path: "F:/work/report.md" }]);
});

it("only hides unfinished citations that still follow the parameter grammar", () => {
  const prefix = "See report. :::zcode-file-citation{";
  for (const parameters of [
    "path=“F:/work/rep",
    'path="report.pdf", arti',
    'path="report.pdf" purpose=',
  ]) {
    expect(projectZCodeFileCitations(prefix + parameters, { streaming: true }).visibleText).toBe(
      "See report. ",
    );
  }
  for (const prose of [
    "this is normal prose",
    'path="report.pdf" see the report',
    'please read "this document',
  ]) {
    expect(projectZCodeFileCitations(prefix + prose, { streaming: true }).visibleText).toBe(
      prefix + prose,
    );
  }
});

it("round-trips parenthesized image, directory and skill paths without leaving text behind", () => {
  const image = buildFileMentionMarkdown("app/(dashboard)/chart (1).png", "chart (1).png");
  const dir = buildFileMentionMarkdown("app/(dashboard)", "(dashboard)", "directory");
  const skill = buildSkillMentionMarkdown("review", "plugins/(testing)/review/SKILL.md");
  expect(parseMentionMarkdown(`${image} ${dir} ${skill}`)).toEqual([
    { type: "file", label: "chart (1).png", href: "./app/(dashboard)/chart (1).png" },
    { type: "text", text: " " },
    { type: "directory", label: "(dashboard)" },
    { type: "text", text: " " },
    { type: "skill", label: "review" },
  ]);
});

it.each([
  ["@src/deep keep this", "@src", "@src/deep"],
  ["@keep this", "@", "@"],
])("replaces the active mention in %s without losing adjacent prose", (text, prefix, token) => {
  const selection = { text, textBeforeCursor: prefix, cursorOffset: prefix.length, nodeKey: "t" };
  const range = getActivePromptInputTokenReplacementRange(
    createActivePromptInputTokenSnapshot(selection),
    selection,
  );
  expect(range).toEqual({ start: 0, end: token.length });
});
