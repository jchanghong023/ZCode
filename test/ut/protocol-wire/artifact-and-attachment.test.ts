import { expect, it } from "bun:test";
import { PROTOCOL_V4_LIMITS } from "../../../packages/shared/src/zcode-protocol-v4/core.js";
import {
  v4AttachmentPreviewSourceParamsSchema,
  v4AttachmentReadResultSchema,
  v4ConversationAttachmentReadResultSchema,
} from "../../../packages/shared/src/zcode-protocol-v4/transport.js";
import {
  readWorkflowArtifactField,
  v4ConversationWorkflowRunArtifactDataParamsSchema,
  v4ConversationWorkflowRunArtifactDataResultSchema,
  v4ConversationWorkflowRunArtifactReadParamsSchema,
  v4ConversationWorkflowRunArtifactReadResultSchema,
  v4ConversationWorkflowRunArtifactsResultSchema,
  workflowRunArtifactSummarySchema,
} from "../../../packages/shared/src/zcode-protocol-v4/workflow-artifacts.js";

const artifact = { sessionId: "session-7", runId: "run-4", artifactId: "report" };
const chunkLimit = PROTOCOL_V4_LIMITS.attachmentChunkMaxBytes;

it("reads full report rows and requests only the dashboard fields after the last journal sequence", () => {
  const page = v4ConversationWorkflowRunArtifactDataResultSchema.parse({
    items: [
      { sequence: 12, siteId: "report#1", ordinal: 2, item: { rows: [{ amount: 5 }] } },
      { sequence: 31, siteId: "report#1", ordinal: 3, item: { rows: [{ amount: 9 }] } },
    ],
    hasMore: true,
  });
  expect(page.items.map((row) => readWorkflowArtifactField(row.item, "rows.0.amount"))).toEqual([
    5, 9,
  ]);
  expect(page.hasMore).toBe(true);
  const next = { ...artifact, afterSequence: 31, fields: ["rows.0.amount"], limit: 500 };
  expect(
    v4ConversationWorkflowRunArtifactDataParamsSchema.parse({
      ...artifact,
      afterSequence: page.items.at(-1)?.sequence,
      fields: ["rows.0.amount"],
      limit: 500,
    }),
  ).toEqual(next);
  for (const change of [
    { fields: [] },
    { fields: Array.from({ length: 33 }, (_, i) => `rows.${i}`) },
    { fields: ["x".repeat(257)] },
    { limit: 501 },
    { afterSequence: -1 },
    { atLogEpoch: "irrelevant" },
  ]) {
    expect(
      v4ConversationWorkflowRunArtifactDataParamsSchema.safeParse({ ...next, ...change }).success,
    ).toBe(false);
  }
});

const reportRow = { sequence: 31, siteId: "report#1", ordinal: 3 };

it("decodes dashboard projections without requiring a full report item", () => {
  const projection = { ...reportRow, fields: { "rows.0.amount": 9, "rows.0.label": null } };
  const noMatchingFields = { ...reportRow, sequence: 32, ordinal: 4, fields: {} };
  const page = v4ConversationWorkflowRunArtifactDataResultSchema.parse({
    items: [projection, noMatchingFields],
    hasMore: false,
  });
  expect(page.items).toStrictEqual([projection, noMatchingFields]);
});

it.each([
  ["neither representation", reportRow],
  ["both representations", { ...reportRow, item: null, fields: {} }],
] as const)("rejects a report row with %s", (_, row) => {
  const result = v4ConversationWorkflowRunArtifactDataResultSchema.safeParse({
    items: [row],
    hasMore: false,
  });
  expect(result.success).toBe(false);
  expect(result.error?.issues[0]?.path.slice(0, 2)).toEqual(["items", 0]);
});

it("delivers null as an explicit full report item", () => {
  const row = { ...reportRow, item: null };
  const page = v4ConversationWorkflowRunArtifactDataResultSchema.parse({
    items: [row],
    hasMore: false,
  });
  expect(page.items).toStrictEqual([row]);
});

it("keeps historical versions in the artifact directory but out of live refresh summaries", () => {
  const summary = {
    id: "report",
    kind: "markdown",
    version: 2,
    contentType: "text/markdown",
    primary: true,
  };
  const directory = {
    ...summary,
    versions: [
      { version: 1, publishedAt: 100 },
      { version: 2, publishedAt: 200 },
    ],
    itemCount: 0,
  };
  expect(workflowRunArtifactSummarySchema.parse(summary)).toEqual<typeof summary>(summary);
  expect(workflowRunArtifactSummarySchema.safeParse(directory).success).toBe(false);
  expect(
    v4ConversationWorkflowRunArtifactsResultSchema.parse({ artifacts: [directory] }).artifacts[0]
      ?.versions,
  ).toEqual(directory.versions);
  expect(
    v4ConversationWorkflowRunArtifactsResultSchema.safeParse({
      artifacts: [{ ...directory, versions: [{ version: 2 }] }],
    }).success,
  ).toBe(false);
  const read = { ...artifact, version: 1, offset: 0, limit: chunkLimit };
  expect(v4ConversationWorkflowRunArtifactReadParamsSchema.parse(read)).toEqual(read);
  for (const change of [
    { version: 0 },
    { version: 17 },
    { offset: -1 },
    { limit: chunkLimit + 1 },
    { path: "/report.md" },
  ]) {
    expect(
      v4ConversationWorkflowRunArtifactReadParamsSchema.safeParse({ ...read, ...change }).success,
    ).toBe(false);
  }
});

it.each([
  ["artifact", v4ConversationWorkflowRunArtifactReadResultSchema, "text/markdown"],
  ["share", v4ConversationAttachmentReadResultSchema, "application/zip"],
] as const)(
  "bounds decoded %s chunks without applying the preview MIME allowlist",
  (_, schema, mediaType) => {
    const bytes = Buffer.alloc(chunkLimit + 1, 97);
    const reply = {
      mediaType,
      dataBase64: bytes.subarray(0, chunkLimit).toString("base64"),
      totalBytes: bytes.length,
      nextOffset: chunkLimit,
    };
    expect(schema.parse(reply)).toEqual(reply);
    const end = { ...reply, dataBase64: "", nextOffset: null };
    expect(schema.parse(end)).toEqual(end);
    for (const [change, path] of [
      [{ dataBase64: bytes.toString("base64") }, "dataBase64"],
      [{ dataBase64: "AA" }, "dataBase64"],
      [{ dataBase64: "AA?=" }, "dataBase64"],
      [{ nextOffset: bytes.length + 1 }, "nextOffset"],
    ] as const) {
      expect(
        schema.safeParse({ ...reply, ...change }).error?.issues.map((issue) => issue.path),
      ).toEqual([[path]]);
    }
  },
);

it("allows larger PDF previews than text and image previews, but caps each decoded chunk", () => {
  const chunk = {
    dataBase64: "YQ==",
    nextOffset: 1,
    totalBytes: PROTOCOL_V4_LIMITS.attachmentMaxBytes + 1,
  };
  expect(
    v4AttachmentReadResultSchema.parse({ ...chunk, mediaType: "application/pdf" }).totalBytes,
  ).toBe(chunk.totalBytes);
  for (const mediaType of [" Text/Plain; charset=UTF-8", "image/png"]) {
    expect(
      v4AttachmentReadResultSchema.safeParse({ ...chunk, mediaType }).error?.issues[0]?.path,
    ).toEqual(["totalBytes"]);
  }
  const dataBase64 = Buffer.alloc(chunkLimit + 1).toString("base64");
  expect(
    v4AttachmentReadResultSchema.safeParse({ ...chunk, mediaType: "application/pdf", dataBase64 })
      .error?.issues[0]?.path,
  ).toEqual(["dataBase64"]);
});

it("rejects partial row-scoped video preview lookups even when attachment zero is selected", () => {
  const request = { sessionId: "session-7", ref: "video-4", clientMode: "web-remote-replayable" };
  const target = { rowId: 12, entityId: "user-row-12" };
  const rowScoped = { ...request, target, attachmentIndex: 0 };
  expect(v4AttachmentPreviewSourceParamsSchema.parse(rowScoped)).toEqual<typeof rowScoped>(rowScoped);
  expect(
    v4AttachmentPreviewSourceParamsSchema.safeParse({ ...request, target }).error?.issues[0]?.path,
  ).toEqual(["attachmentIndex"]);
  expect(
    v4AttachmentPreviewSourceParamsSchema.safeParse({ ...request, attachmentIndex: 0 }).error
      ?.issues[0]?.path,
  ).toEqual(["target"]);
});
