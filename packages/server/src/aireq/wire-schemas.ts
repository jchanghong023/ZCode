import { z } from "zod";
import {
  AIREQ_ALLOWLIST_UPLOAD_LIMIT,
  AIREQ_EMPLOYEE_ACCOUNT_PATTERN,
  AIREQ_PROPOSAL_COLUMNS,
  AIREQ_REQUIREMENT_COMMENT_MAX_LENGTH,
  AIREQ_TEAM_MODEL_ROLES,
} from "@zcode/services/aireq";
import type { AIReqRemotePath } from "@zcode/services/aireq";

const id = z.string().min(1);
const revision = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const text = z.string();
const projectRole = z.enum(["development", "testing"]);
const memberWorkbook = z
  .instanceof(Uint8Array)
  .refine(({ byteLength }) => byteLength > 0 && byteLength <= AIREQ_ALLOWLIST_UPLOAD_LIMIT);
const commandTargetSchema = z
  .object({
    projectId: id.optional(),
    irId: id.optional(),
  })
  .strict();
const workflowTargetSchema = z
  .object({
    ...commandTargetSchema.shape,
    discussionPhase: z.enum(["requirements", "solution"]).optional(),
  })
  .strict();
const target = z.object({ projectId: id, irId: id }).strict();
const proposalColumn = z.enum(AIREQ_PROPOSAL_COLUMNS);
export const proposalTablePreferencesSchema = z
  .strictObject({
    autoFit: z.boolean().optional(),
    columns: z.array(proposalColumn).min(1).max(AIREQ_PROPOSAL_COLUMNS.length),
    sort: z.strictObject({
      column: proposalColumn,
      direction: z.enum(["ascending", "descending"]),
    }),
  })
  .refine(
    ({ columns, sort }) =>
      new Set(columns).size === columns.length &&
      (columns.includes(sort.column) ||
        (sort.column === "date" && sort.direction === "descending")),
  );
const actionSchema = z.union([
  z.strictObject({
    type: z.enum(["addProjectRoleMember", "removeProjectRoleMember"]),
    operationId: id,
    projectId: id,
    employeeId: z.string().regex(AIREQ_EMPLOYEE_ACCOUNT_PATTERN),
    role: projectRole,
  }),
  z.strictObject({
    ...target.shape,
    operationId: id,
    type: z.literal("confirmDocumentVersion"),
    snapshot: z.string().regex(/^[a-f0-9]{64}$/),
  }),
  z.strictObject({
    ...target.shape,
    operationId: id,
    type: z.literal("reviewDocuments"),
    agent: z.enum(["requirements", "solution"]),
  }),
]);
const opaqueId = id.refine((value) => Boolean(value.trim()) && !value.includes("\0"));
const operationId = id.max(200).refine((value) => Boolean(value.trim()));
const positiveIndex = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const teamModelSelection = z.strictObject({ providerId: opaqueId, modelId: opaqueId });

const requirementCommentArgs = z.tuple([
  target,
  z
    .string()
    .max(AIREQ_REQUIREMENT_COMMENT_MAX_LENGTH)
    .refine((body) => Boolean(body.trim()) && !body.includes("\0")),
]);

/** 精确白名单只接纳实际 RPC，不向本地读取端口开放远程调用。 */
export const argumentSchemas = {
  "allowlist.read": z.tuple([]),
  "allowlist.import": z.tuple([memberWorkbook, z.boolean(), revision]),
  "allowlist.export": z.tuple([]),
  "projectRoles.import": z.tuple([id, projectRole, memberWorkbook]),
  "directory.searchPeople": z.tuple([z.string().max(100)]),
  readPresence: z.tuple([]),
  validateDocumentVersion: z.tuple([target]),
  readWorkflow: z.tuple([workflowTargetSchema]),
  "projects.refreshSnapshot": z.tuple([workflowTargetSchema]),
  readRequirementDetails: z.tuple([target]),
  "requirements.create": z.tuple([
    z.strictObject({
      projectId: id,
      domainId: id,
      title: id.refine((value) => Boolean(value.trim()) && !value.includes("\0")),
      operationId,
    }),
  ]),
  "requirements.delete": z.tuple([target.extend({ operationId })]),
  "documents.restore": z.tuple([
    target.extend({ version: positiveIndex, path: id, expected: id, operationId }),
  ]),
  "requirements.editableFields": z.tuple([target]),
  "requirements.editField": z.tuple([
    target,
    z.strictObject({
      field: z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,127}$/),
      value: z
        .string()
        .max(64_000)
        .refine((value) => !value.includes("\0")),
      format: z.enum(["text", "json"]),
      expected: z.json(),
    }),
  ]),
  readRequirementImage: z.tuple([target, z.string().min(1).max(4096)]),
  "requirementComments.list": z.tuple([target]),
  "requirementComments.add": requirementCommentArgs,
  "requirementComments.addDocumentPart": z.tuple([
    target,
    z.strictObject({ version: positiveIndex, batchId: operationId, part: positiveIndex }),
  ]),
  "requirementComments.delete": z.tuple([target, z.string().min(1).max(36)]),
  "proposals.syncToRedZone": z.tuple([]),
  "handoff.readStatus": z.tuple([]),
  "proposals.acknowledgeBasis": z.tuple([target.extend({ basisId: opaqueId, operationId })]),
  "teamModels.read": z.tuple([]),
  "teamModels.update": z.tuple([
    z.strictObject({
      revision: opaqueId,
      operationId,
      changes: z.discriminatedUnion("kind", [
        z.strictObject({
          kind: z.literal("defaultModel"),
          role: z.enum(AIREQ_TEAM_MODEL_ROLES),
          selection: teamModelSelection.nullable(),
        }),
        z.strictObject({ kind: z.literal("provider"), providerId: opaqueId, enabled: z.boolean() }),
      ]),
    }),
  ]),
  "proposalTable.readPreferences": z.tuple([]),
  "proposalTable.savePreferences": z.tuple([proposalTablePreferencesSchema, z.boolean()]),
  command: z.tuple([actionSchema, commandTargetSchema, revision]),
  // 读取失败可能没有内容摘要；空摘要仍须在工作流中与当前故障的归属和路径匹配。
  retryMaterial: z.tuple([target.extend({ releaseId: text, path: id, sha256: text }).strict()]),
  retrySession: z.tuple([workflowTargetSchema, id]),
  clearDiscussionHistory: z.tuple([workflowTargetSchema, id, id, revision]),
  "projects.saveRepository": z.tuple([
    z
      .object({
        operationId: id,
        expectedRevision: revision,
        projectId: id,
        repositoryUrl: text,
        defaultBranch: text,
        workDirectory: text,
      })
      .strict(),
  ]),
  "prompts.save": z.tuple([z.record(z.string(), text), revision]),
} satisfies Record<AIReqRemotePath, z.ZodType>;
