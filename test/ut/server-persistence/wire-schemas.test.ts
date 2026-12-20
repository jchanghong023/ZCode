import { describe, expect, it } from "vitest";
import {
  AIREQ_ALLOWLIST_UPLOAD_LIMIT,
  AIREQ_PROPOSAL_COLUMNS,
  AIREQ_REQUIREMENT_COMMENT_MAX_LENGTH,
} from "@zcode/services/aireq";
import {
  argumentSchemas,
  proposalTablePreferencesSchema,
} from "../../../packages/server/src/aireq/wire-schemas.js";

const target = { projectId: "project-1", irId: "IR900001" };
const ok = (path: keyof typeof argumentSchemas, args: unknown) =>
  expect(argumentSchemas[path].safeParse(args).success, path).toBe(true);
const bad = (path: keyof typeof argumentSchemas, args: unknown) =>
  expect(argumentSchemas[path].safeParse(args).success, path).toBe(false);

describe("proposalTablePreferencesSchema", () => {
  it("accepts sort column present in columns, with or without autoFit", () => {
    expect(
      proposalTablePreferencesSchema.safeParse({
        columns: ["title", "date"],
        sort: { column: "date", direction: "ascending" },
      }).success,
    ).toBe(true);
    expect(
      proposalTablePreferencesSchema.safeParse({
        autoFit: true,
        columns: ["title"],
        sort: { column: "title", direction: "descending" },
      }).success,
    ).toBe(true);
  });

  it("allows the date-descending fallback sort even when date is not a visible column", () => {
    expect(
      proposalTablePreferencesSchema.safeParse({
        columns: ["title"],
        sort: { column: "date", direction: "descending" },
      }).success,
    ).toBe(true);
  });

  it("rejects duplicate columns, hidden sort columns, and date-ascending fallback", () => {
    expect(
      proposalTablePreferencesSchema.safeParse({
        columns: ["title", "title"],
        sort: { column: "title", direction: "ascending" },
      }).success,
    ).toBe(false);
    expect(
      proposalTablePreferencesSchema.safeParse({
        columns: ["title"],
        sort: { column: "owner", direction: "ascending" },
      }).success,
    ).toBe(false);
    expect(
      proposalTablePreferencesSchema.safeParse({
        columns: ["title"],
        sort: { column: "date", direction: "ascending" },
      }).success,
    ).toBe(false);
  });

  it("rejects empty/overlong/unknown columns, strict extra keys, and bad sort shapes", () => {
    const base = { columns: ["title"], sort: { column: "title", direction: "ascending" } };
    expect(proposalTablePreferencesSchema.safeParse({ ...base, columns: [] }).success).toBe(false);
    expect(
      proposalTablePreferencesSchema.safeParse({
        ...base,
        columns: [...AIREQ_PROPOSAL_COLUMNS, "title"],
      }).success,
    ).toBe(false);
    expect(proposalTablePreferencesSchema.safeParse({ ...base, columns: ["nope"] }).success).toBe(
      false,
    );
    expect(proposalTablePreferencesSchema.safeParse({ ...base, extra: 1 }).success).toBe(false);
    expect(
      proposalTablePreferencesSchema.safeParse({
        ...base,
        sort: { column: "title", direction: "ascending", extra: 1 },
      }).success,
    ).toBe(false);
    expect(
      proposalTablePreferencesSchema.safeParse({
        ...base,
        sort: { column: "title", direction: "up" },
      }).success,
    ).toBe(false);
    // 全部合法列恰达上限时仍可接受（去重后排序列在内）。
    expect(
      proposalTablePreferencesSchema.safeParse({
        columns: [...AIREQ_PROPOSAL_COLUMNS],
        sort: { column: "date", direction: "ascending" },
      }).success,
    ).toBe(true);
  });

  it("is wired into proposalTable.savePreferences with a boolean flag", () => {
    ok("proposalTable.savePreferences", [
      { columns: ["id"], sort: { column: "id", direction: "ascending" } },
      false,
    ]);
    bad("proposalTable.savePreferences", [
      { columns: ["id", "id"], sort: { column: "id", direction: "ascending" } },
      false,
    ]);
    bad("proposalTable.savePreferences", [
      { columns: ["id"], sort: { column: "id", direction: "ascending" } },
      "yes",
    ]);
  });
});

describe("member workbook and revision bounds", () => {
  it("accepts 1 byte and exactly the limit, rejects empty and limit+1 workbooks", () => {
    ok("allowlist.import", [new Uint8Array(1), true, 0]);
    ok("allowlist.import", [new Uint8Array(AIREQ_ALLOWLIST_UPLOAD_LIMIT), false, 3]);
    bad("allowlist.import", [new Uint8Array(0), true, 0]);
    bad("allowlist.import", [new Uint8Array(AIREQ_ALLOWLIST_UPLOAD_LIMIT + 1), true, 0]);
    bad("allowlist.import", [[1, 2, 3], true, 0]);
    bad("projectRoles.import", ["p1", "development", new Uint8Array(0)]);
    ok("projectRoles.import", ["p1", "testing", new Uint8Array(4)]);
    bad("projectRoles.import", ["p1", "admin", new Uint8Array(4)]);
  });

  it("bounds revisions to nonnegative safe integers", () => {
    ok("allowlist.import", [new Uint8Array(1), true, Number.MAX_SAFE_INTEGER]);
    bad("allowlist.import", [new Uint8Array(1), true, -1]);
    bad("allowlist.import", [new Uint8Array(1), true, 1.5]);
    bad("allowlist.import", [new Uint8Array(1), true, Number.MAX_SAFE_INTEGER + 1]);
    bad("allowlist.import", [new Uint8Array(1), true, "3"]);
  });
});

describe("targets and tuples", () => {
  it("zero-arg paths reject any argument and accept none", () => {
    for (const path of [
      "allowlist.read",
      "readPresence",
      "proposalTable.readPreferences",
      "proposals.syncToRedZone",
      "handoff.readStatus",
      "teamModels.read",
    ] as const) {
      ok(path, []);
      bad(path, [target]);
      bad(path, undefined);
    }
  });

  it("target requires both ids non-empty and rejects extras", () => {
    ok("validateDocumentVersion", [target]);
    bad("validateDocumentVersion", [{ projectId: "p" }]);
    bad("validateDocumentVersion", [{ projectId: "", irId: "IR1" }]);
    bad("validateDocumentVersion", [{ ...target, extra: 1 }]);
    bad("readRequirementDetails", ["p", "IR1"]);
  });

  it("workflow target allows optional ids and discussionPhase only", () => {
    ok("readWorkflow", [{}]);
    ok("readWorkflow", [{ discussionPhase: "solution" }]);
    ok("readWorkflow", [{ projectId: "p", irId: "IR1", discussionPhase: "requirements" }]);
    bad("readWorkflow", [{ discussionPhase: "review" }]);
    bad("readWorkflow", [{ projectId: "" }]);
    bad("readWorkflow", [{ tenant: "x" }]);
    ok("retrySession", [{ irId: "IR1" }, "session-1"]);
    bad("retrySession", [{ irId: "IR1" }]);
  });

  it("searchPeople caps length at 100 including empty", () => {
    ok("directory.searchPeople", [""]);
    ok("directory.searchPeople", ["x".repeat(100)]);
    bad("directory.searchPeople", ["x".repeat(101)]);
    bad("directory.searchPeople", [42]);
  });
});

describe("basis acknowledgement and team models", () => {
  it("only accepts the current basis reference with an explicit operation id", () => {
    const input = { ...target, basisId: "basis-2", operationId: "ack-2" };
    ok("proposals.acknowledgeBasis", [input]);
    bad("proposals.acknowledgeBasis", [target]);
    bad("proposals.acknowledgeBasis", [{ ...input, basisId: " " }]);
    bad("proposals.acknowledgeBasis", [{ ...input, operationId: " " }]);
    bad("proposals.acknowledgeBasis", [{ ...input, acknowledgedBy: "a12345678" }]);
    bad("proposals.acknowledgeBasis", [input, 2]);
  });

  it("allows selecting or restoring the default model and enabling or disabling providers", () => {
    const base = { revision: "r1", operationId: "change-1" };
    const selection = { providerId: "p1", modelId: "m1" };
    const defaults = { kind: "defaultModel", role: "slow", selection };
    const provider = { kind: "provider", providerId: "p1", enabled: false };
    ok("teamModels.update", [{ ...base, changes: defaults }]);
    ok("teamModels.update", [{ ...base, changes: { ...defaults, selection: null } }]);
    ok("teamModels.update", [{ ...base, changes: provider }]);
    bad("teamModels.update", [{ ...base, revision: 1, changes: defaults }]);
    bad("teamModels.update", [{ ...base, revision: "", changes: defaults }]);
    bad("teamModels.update", [{ revision: base.revision, changes: defaults }]);
    bad("teamModels.update", [{ ...base, changes: [provider] }]);
    bad("teamModels.update", [{ ...base, changes: { ...defaults, role: "review" } }]);
    bad("teamModels.update", [{ ...base, changes: { kind: "defaultModel", selection } }]);
    bad("teamModels.update", [{ ...base, changes: { ...provider, enabled: "false" } }]);
    bad("teamModels.update", [{ ...base, changes: { ...provider, apiKey: "secret" } }]);
    bad("teamModels.update", [
      { ...base, changes: { ...defaults, selection: { ...selection, reasoningLevel: "high" } } },
    ]);
  });
});

describe("requirement creation / mutation args", () => {
  it("create rejects blank or NUL titles and blank/overlong operation ids", () => {
    const base = { projectId: "p", domainId: "1", title: "标题", operationId: "op-1" };
    ok("requirements.create", [base]);
    bad("requirements.create", [{ ...base, title: "   " }]);
    bad("requirements.create", [{ ...base, title: "a\0b" }]);
    bad("requirements.create", [{ ...base, title: "" }]);
    bad("requirements.create", [{ ...base, operationId: "  " }]);
    bad("requirements.create", [{ ...base, operationId: "x".repeat(201) }]);
    ok("requirements.create", [{ ...base, operationId: "x".repeat(200) }]);
    bad("requirements.create", [{ ...base, extra: 1 }]);
  });

  it("delete/restore require operationId and positive safe version indexes", () => {
    ok("requirements.delete", [{ ...target, operationId: "op-1" }]);
    bad("requirements.delete", [target]);
    const restore = {
      ...target,
      version: 1,
      path: "docs/areq/x.md",
      expected: "abc",
      operationId: "op-1",
    };
    ok("documents.restore", [restore]);
    bad("documents.restore", [{ ...restore, version: 0 }]);
    bad("documents.restore", [{ ...restore, version: -2 }]);
    bad("documents.restore", [{ ...restore, version: 1.2 }]);
    bad("documents.restore", [{ ...restore, version: Number.MAX_SAFE_INTEGER + 1 }]);
    ok("documents.restore", [{ ...restore, version: Number.MAX_SAFE_INTEGER }]);
    bad("documents.restore", [{ ...restore, operationId: " " }]);
    bad("documents.restore", [{ ...restore, expected: "" }]);
  });

  it("editField enforces field grammar, NUL/length limits on value, format enum and json", () => {
    const base = { field: "owner", value: "v", format: "text", expected: null };
    ok("requirements.editField", [target, base]);
    ok("requirements.editField", [
      target,
      { ...base, field: "A-1_b", format: "json", expected: { a: [1] } },
    ]);
    bad("requirements.editField", [target, { ...base, field: "1owner" }]);
    bad("requirements.editField", [target, { ...base, field: "has space" }]);
    bad("requirements.editField", [target, { ...base, field: "" }]);
    bad("requirements.editField", [target, { ...base, field: `a${"b".repeat(128)}` }]);
    bad("requirements.editField", [target, { ...base, value: "a\0b" }]);
    bad("requirements.editField", [target, { ...base, value: "x".repeat(64_001) }]);
    ok("requirements.editField", [target, { ...base, value: "x".repeat(64_000) }]);
    bad("requirements.editField", [target, { ...base, format: "html" }]);
    bad("requirements.editField", [target, { ...base, expected: undefined }]);
    bad("requirements.editField", [target, { ...base, extra: 1 }]);
  });

  it("image path and comment delete id lengths are bounded", () => {
    ok("readRequirementImage", [target, "a/b.png"]);
    bad("readRequirementImage", [target, ""]);
    bad("readRequirementImage", [target, "x".repeat(4097)]);
    ok("requirementComments.delete", [target, "x".repeat(36)]);
    bad("requirementComments.delete", [target, "x".repeat(37)]);
    bad("requirementComments.delete", [target, ""]);
  });
});

describe("requirement comments", () => {
  it("add requires trimmed non-NUL body within the max length", () => {
    ok("requirementComments.add", [target, " 正文 "]);
    ok("requirementComments.add", [target, "x".repeat(AIREQ_REQUIREMENT_COMMENT_MAX_LENGTH)]);
    bad("requirementComments.add", [target, ""]);
    bad("requirementComments.add", [target, "   \n\t "]);
    bad("requirementComments.add", [target, "a\0b"]);
    bad("requirementComments.add", [target, "x".repeat(AIREQ_REQUIREMENT_COMMENT_MAX_LENGTH + 1)]);
    bad("requirementComments.add", [{ projectId: "p" }, "正文"]);
  });

  it("addDocumentPart requires positive version/part and a non-blank batch id", () => {
    const base = { version: 2, batchId: "batch-1", part: 1 };
    ok("requirementComments.addDocumentPart", [target, base]);
    bad("requirementComments.addDocumentPart", [target, { ...base, version: 0 }]);
    bad("requirementComments.addDocumentPart", [target, { ...base, part: 0 }]);
    bad("requirementComments.addDocumentPart", [target, { ...base, part: 2.5 }]);
    bad("requirementComments.addDocumentPart", [target, { ...base, batchId: "  " }]);
    bad("requirementComments.addDocumentPart", [target, { ...base, batchId: "" }]);
    bad("requirementComments.addDocumentPart", [target, { ...base, extra: 1 }]);
    ok("requirementComments.list", [target]);
  });
});

describe("command actions", () => {
  const revision = 4;
  it("accepts each action variant with a matching strict target and revision", () => {
    ok("command", [
      {
        type: "addProjectRoleMember",
        operationId: "op-1",
        projectId: "p1",
        employeeId: "a10000001",
        role: "development",
      },
      {},
      revision,
    ]);
    ok("command", [
      {
        type: "removeProjectRoleMember",
        operationId: "op-2",
        projectId: "p1",
        employeeId: "123456789",
        role: "testing",
      },
      { projectId: "p1" },
      0,
    ]);
    ok("command", [
      {
        ...target,
        operationId: "op-3",
        type: "confirmDocumentVersion",
        snapshot: "a".repeat(64),
      },
      target,
      revision,
    ]);
    ok("command", [
      { ...target, operationId: "op-4", type: "reviewDocuments", agent: "solution" },
      { irId: "IR900001" },
      revision,
    ]);
  });

  it("rejects bad employee ids, roles, snapshots, agents, unknown actions and extra keys", () => {
    const member = {
      type: "addProjectRoleMember",
      operationId: "op-1",
      projectId: "p1",
      employeeId: "a10000001",
      role: "development",
    };
    bad("command", [{ ...member, employeeId: "A10000001" }, {}, revision]);
    bad("command", [{ ...member, employeeId: "a100001" }, {}, revision]);
    bad("command", [{ ...member, role: "admin" }, {}, revision]);
    bad("command", [{ ...member, extra: 1 }, {}, revision]);
    bad("command", [{ ...member, type: "deleteEverything" }, {}, revision]);
    bad("command", [
      { ...target, operationId: "op", type: "confirmDocumentVersion", snapshot: "A".repeat(64) },
      target,
      revision,
    ]);
    bad("command", [
      { ...target, operationId: "op", type: "confirmDocumentVersion", snapshot: "a".repeat(63) },
      target,
      revision,
    ]);
    bad("command", [
      { ...target, operationId: "op", type: "confirmDocumentVersion", snapshot: "g".repeat(64) },
      target,
      revision,
    ]);
    bad("command", [
      { ...target, operationId: "op", type: "reviewDocuments", agent: "research" },
      target,
      revision,
    ]);
    bad("command", [member, { projectId: "p1", tenant: "x" }, revision]);
    bad("command", [member, {}, -1]);
    bad("command", [member, {}]);
  });
});

describe("remaining strict paths", () => {
  it("retryMaterial allows empty releaseId/sha256 text but rejects extra keys and missing path", () => {
    const base = { ...target, releaseId: "", path: "docs/x.md", sha256: "" };
    ok("retryMaterial", [base]);
    ok("retryMaterial", [{ ...base, releaseId: "r1", sha256: "abc" }]);
    bad("retryMaterial", [{ ...base, extra: 1 }]);
    bad("retryMaterial", [{ ...target, releaseId: "", sha256: "" }]);
    bad("retryMaterial", [{ ...base, path: "" }]);
  });

  it("clearDiscussionHistory tuple shape and saveRepository strictness", () => {
    ok("clearDiscussionHistory", [{}, "s1", "s2", 0]);
    bad("clearDiscussionHistory", [{}, "s1", 0]);
    bad("clearDiscussionHistory", [{ discussionPhase: "bad" }, "s1", "s2", 0]);
    const repo = {
      operationId: "op-1",
      expectedRevision: 2,
      projectId: "p1",
      repositoryUrl: "",
      defaultBranch: "",
      workDirectory: "",
    };
    ok("projects.saveRepository", [repo]);
    bad("projects.saveRepository", [{ ...repo, extra: 1 }]);
    bad("projects.saveRepository", [{ ...repo, expectedRevision: -1 }]);
    bad("projects.saveRepository", [{ ...repo, projectId: "" }]);
  });

  it("prompts.save accepts string records (including empty) and rejects non-string values", () => {
    ok("prompts.save", [{ requirements: "追加", solution: "" }, 1]);
    ok("prompts.save", [{}, 0]);
    bad("prompts.save", [{ requirements: 3 }, 1]);
    bad("prompts.save", [["requirements"], 1]);
    bad("prompts.save", [{ requirements: "x" }, -1]);
    bad("prompts.save", [{ requirements: "x" }]);
  });
});
