import { expect, it } from "bun:test";
import {
  buildConversationPreviewArtifactCandidates,
  extractConversationPreviewFileReferences,
} from "../../../packages/shared/src/conversation-preview-artifacts.js";
import { getPermissionRequestPreview } from "../../../packages/shared/src/permission-request-preview.js";

it("ignores a malformed file URL without consuming nearby resolvable preview links", () => {
  const workspace = "D:/workspace";
  const valid = "[Final report](<file:///D:/workspace/Review%20Notes.pdf:10:2>)";
  const content = `Broken file://server:22/report.pdf; use ${valid} or appendix.pdf instead.`;
  expect(
    extractConversationPreviewFileReferences(content, workspace).map((ref) => ({
      path: ref.path,
      displayedText: content.slice(ref.start, ref.end),
    })),
  ).toEqual([
    { path: `${workspace}/Review Notes.pdf`, displayedText: valid },
    { path: `${workspace}/appendix.pdf`, displayedText: "appendix.pdf" },
  ]);
});

it("does not admit escaped journals as active edits or use them to suppress real workspace edits", () => {
  const workspacePath = "/workspace/review";
  const result = buildConversationPreviewArtifactCandidates({
    assistantText: "Updated notes.md and steps.md; exported report.pdf",
    productTurnId: "turn-review",
    workspacePath,
    fileChanges: [
      { path: "../notes.md", state: "active" },
      { path: "steps.md", state: "active" },
      { path: "../steps.md", state: "reverted" },
    ],
  });
  expect(result.map((card) => [card.displayName, card.sourceRef])).toEqual([
    ["report.pdf", `${workspacePath}/report.pdf`],
    ["steps.md", `${workspacePath}/steps.md`],
  ]);
});

function permission(raw: unknown) {
  return getPermissionRequestPreview({ kind: "write", description: "Review edits", raw });
}

it("keeps the shell preview useful when one adapter supplies non-array args and another supplies the argv list", () => {
  expect(
    permission({
      input: { command: " git status ", args: "--ignored", argv: [" ", "--short"] },
      files: ["README.md"],
    }),
  ).toMatchObject({ command: "git status --short", scope: "command", filePaths: ["README.md"] });
  expect(permission({ input: { command: "git status", args: { cwd: "/work" } } })).toMatchObject({
    command: "git status",
    scope: "command",
    filePaths: [],
  });
});

it("finds a command and a singular file update after traversing repeated cyclic input arrays", () => {
  const targets: unknown[] = [];
  targets.push(targets, { path: "docs/readme.md" }, ["docs/guide.md"]);
  const calls: unknown[] = [];
  calls.push(
    calls,
    { targets },
    {
      command: "git diff",
      args: ["--stat"],
      changes: { "docs/guide.md": { type: "update" } },
    },
  );
  expect(permission({ input: calls })).toEqual({
    title: "Review edits",
    command: "git diff --stat",
    filePaths: ["docs/readme.md", "docs/guide.md"],
    scope: "command",
    fileChange: { path: "docs/guide.md", type: "update" },
    fileChanges: [{ path: "docs/guide.md", type: "update" }],
  });
});

it.each([
  ["named target", { target: { path: "src/six.ts", previous: "src/omitted.ts" } }],
  ["target pair", { target: { from: "src/six.ts", to: "src/omitted.ts" } }],
  ["nested call batch", { operations: [[{ file: "src/six.ts" }, { file: "src/omitted.ts" }]] }],
])(
  "limits displayed paths in a %s without suppressing separately listed changes",
  (_, finalOperation) => {
    const firstFiles = ["src/one.ts", "src/two.ts", "src/three.ts", "src/four.ts", "src/five.ts"];
    expect(
      permission({
        files: firstFiles,
        toolCall: [
          finalOperation,
          { path: "src/later.ts", changes: { "src/later.ts": { type: "add" } } },
        ],
      }),
    ).toMatchObject({
      scope: "file",
      filePaths: [...firstFiles, "src/six.ts"],
      fileChange: { path: "src/later.ts", type: "add" },
      fileChanges: [{ path: "src/later.ts", type: "add" }],
    });
  },
);
