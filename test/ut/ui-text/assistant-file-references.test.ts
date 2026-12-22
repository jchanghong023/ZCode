import { describe, expect, it } from "bun:test";
import { extractAssistantFileReferences } from "../../../packages/ui/src/lib/assistantFileReferences.js";

const workspace = "/home/demo/project";

function references(text: string) {
  return extractAssistantFileReferences(text, workspace).map(({ start, end, ...reference }) => ({
    ...reference,
    source: text.slice(start, end),
  }));
}

describe("assistant file reference spans", () => {
  it("orders references by their position, not by syntax, and keeps punctuation out of the path", () => {
    const url = "file://files.example.test/share/handout%20v2.pdf:12:3";
    const link = "[Slides](<“./slides/demo.pptx”>)";
    const citation = '::zcode-file-citation{path="./docs/summary.docx" artifact_kind=document}';
    expect(references(`intro.md\n${url}.\n${link}\n${citation}`)).toEqual([
      { kind: "markdown", path: `${workspace}/intro.md`, raw: "intro.md", source: "intro.md" },
      {
        kind: "pdf",
        path: "//files.example.test/share/handout v2.pdf",
        raw: url,
        source: `${url}.`,
      },
      {
        kind: "pptx",
        path: `${workspace}/slides/demo.pptx`,
        raw: "./slides/demo.pptx",
        source: link,
      },
      {
        kind: "docx",
        path: `${workspace}/docs/summary.docx`,
        raw: "./docs/summary.docx",
        source: citation,
      },
    ]);
  });

  it("reserves an entire citation's span even when it must not create a card", () => {
    const text = [
      '<pre>::zcode-file-citation{path="./examples/example.pdf"}</pre>',
      '::zcode-file-citation{purpose="[manual](./docs/manual.pdf)"}',
      '::zcode-file-citation{path="./page.html"}',
      '::zcode-file-citation{path="./sheet.xlsx" artifact_kind=document}',
      '::zcode-file-citation{path="https://example.test/external.pdf"}',
      "actual.pdf",
    ].join("\n");
    expect(references(text)).toEqual([
      { kind: "pdf", path: `${workspace}/actual.pdf`, raw: "actual.pdf", source: "actual.pdf" },
    ]);
  });

  it("keeps one-sided quotes and quoted home paths from becoming unintended local cards", () => {
    const text = '“./missing-closer.pdf\nmissing-opener.pdf”\n"~demo/private.pdf"\n"./known.pdf"';
    expect(references(text)).toEqual([
      { kind: "pdf", path: `${workspace}/known.pdf`, raw: "./known.pdf", source: "./known.pdf" },
    ]);
  });

  it("resolves a scheme-like directory name relative to the workspace, but refuses an escaping link", () => {
    const link = "[Timeline](release.v2:reports/timeline.pdf)";
    const text = `${link} and [Outside](../outside.pdf)`;
    expect(references(text)).toEqual([
      {
        kind: "pdf",
        path: `${workspace}/release.v2:reports/timeline.pdf`,
        raw: "release.v2:reports/timeline.pdf",
        source: link,
      },
    ]);
  });
});
