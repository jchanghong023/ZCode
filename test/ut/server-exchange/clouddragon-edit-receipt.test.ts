import { setServiceLogWriter } from "@zcode/services/logger";
import { afterEach, beforeEach, expect, it, vi } from "bun:test";
import { diagnosticOperationId } from "../../../packages/server/src/diagnostic-operation.js";
import {
  addCloudDragonComment,
  createCloudDragonRequirement,
  editCloudDragonRequirement,
  readCloudDragonComments,
  withCloudDragonDiagnostic,
} from "../../../packages/server/src/aireq/clouddragon.js";

const { execFile } = vi.hoisted(() => ({ execFile: vi.fn() }));
vi.mock("node:child_process", () => ({ execFile }));

const logs: { level: string; details: Record<"operation", unknown> }[] = [];
beforeEach(() => {
  logs.length = 0;
  vi.stubEnv("ZCODE_CLOUDDRAGON_MODE", "real");
  setServiceLogWriter((level, prefix, [, details]) => {
    if (
      prefix.includes("clouddragon") &&
      details &&
      typeof details === "object" &&
      "operation" in details
    )
      logs.push({ level, details });
  });
});
afterEach(() => {
  setServiceLogWriter(undefined);
  vi.unstubAllEnvs();
  execFile.mockReset();
});

function expectLog(level: "info" | "warn", details: Record<string, unknown>) {
  expect(logs).toContainEqual({ level, details: expect.objectContaining(details) });
}

const target = { projectId: "gmockedit", irId: "IR20990101000123", domain: "900001" };
const ir = {
  businessNo: target.irId,
  domain: target.domain,
  name: "需求",
  description: "正文",
  creator: "a00000001",
  submitter: "a00000001",
  createDate: "2099-01-01",
};

function cloudReplies(field: string, current: unknown, replies: Record<string, unknown>) {
  const portalField = field === "name" ? "title" : field;
  const fields = {
    business_no: target.irId,
    domain: { id: target.domain },
    fields: [
      {
        field,
        portal_field: portalField,
        label: "字段",
        type: "",
        required: false,
        options: [],
        current,
      },
    ],
  };
  execFile.mockImplementation((_file, args: string[], _options, done) => {
    const command = args[args.indexOf("ir") + 1]!;
    const data = command === "fields" ? fields : replies[command];
    if (data === undefined) throw new Error(`意外命令 ${command}`);
    const output = Buffer.isBuffer(data) ? data : Buffer.from(JSON.stringify({ ok: true, data }));
    done(null, output, Buffer.alloc(0));
  });
}

it("旧值在预检后被外部清空时，即使草稿已写入也返回冲突并重新读取", async () => {
  cloudReplies("name", "需求", {
    update: { ir: { ...ir, name: "草稿" }, before: { title: null }, changed: { title: "草稿" } },
    show: { ir: { ...ir, name: "稍后更新" } },
  });

  await expect(
    editCloudDragonRequirement(target, {
      field: "name",
      value: "草稿",
      format: "text",
      expected: "需求",
    }),
  ).resolves.toMatchObject({
    status: "conflict",
    ir: { name: "稍后更新" },
    changes: [{ field: "title", before: null, after: "草稿" }],
  });
  expectLog("warn", {
    operation: "ir.update",
    stage: "receipt",
    reason: "prior-value-changed",
    outcome: "conflict",
  });
});

it("CLI 回执中的新值与回读不一致时，不确认写入", async () => {
  cloudReplies("name", "需求", {
    update: { ir, before: { name: "需求" }, changed: { name: "草稿" } },
  });

  await expect(
    editCloudDragonRequirement(target, {
      field: "name",
      value: "草稿",
      format: "text",
      expected: "需求",
    }),
  ).resolves.toMatchObject({ status: "unconfirmed", ir: { name: "需求" } });
  expectLog("warn", {
    operation: "ir.update",
    stage: "receipt",
    reason: "requested-value-not-observed",
    outcome: "unconfirmed",
  });
});

it("未声明类型的布尔字段按字段定义核对门户布尔回读", async () => {
  const field = "isRelatedDoc";
  cloudReplies(field, null, {
    update: { ir: { ...ir, [field]: true }, before: { [field]: null }, changed: { [field]: true } },
  });

  await expect(
    editCloudDragonRequirement(target, {
      field,
      value: "true",
      format: "text",
      expected: null,
    }),
  ).resolves.toMatchObject({ status: "confirmed", ir: { [field]: true } });
});

it("门户按 ISO UTC 零点保存相同日期时，仍能确认编辑", async () => {
  const field = "expectedImplementationDate";
  cloudReplies(field, "2099-01-01T00:00:00.000Z", {
    update: {
      ir: { ...ir, [field]: "2099-03-01T00:00:00.000Z" },
      before: { [field]: "2099-01-01T00:00:00.000Z" },
      changed: { [field]: "2099-03-01T00:00:00.000Z" },
    },
  });

  await expect(
    editCloudDragonRequirement(target, {
      field,
      value: "2099-03-01",
      format: "text",
      expected: "2099-01-01T00:00:00.000Z",
    }),
  ).resolves.toMatchObject({ status: "confirmed", ir: { [field]: "2099-03-01T00:00:00.000Z" } });
});

it("按名称换域后，用云龙返回的域 ID 确认", async () => {
  cloudReplies("domain", "900001", {
    update: {
      ir: { ...ir, domain: "900002" },
      before: { domain: "900001" },
      changed: { domain: "900002" },
    },
  });

  await expect(
    editCloudDragonRequirement(
      target,
      { field: "domain", value: "目标需求域", format: "text", expected: "900001" },
      [{ id: "900002", name: "目标需求域" }],
    ),
  ).resolves.toMatchObject({ status: "confirmed", ir: { domain: "900002" } });
});

it.each([
  { code: "ENOENT", syscall: "spawn clouddragon", synchronous: false },
  { code: "EACCES", syscall: "spawn clouddragon", synchronous: false },
  { code: "EPERM", syscall: "spawn", synchronous: true },
])("CLI 未启动（$code）时，评论分条允许在回读之后补发", async ({ code, syscall, synchronous }) => {
  const failure = Object.assign(new Error("spawn failure"), { code, syscall });
  execFile.mockImplementationOnce((_file, _args, _options, done) => {
    if (synchronous) throw failure;
    done(failure, Buffer.alloc(0), Buffer.alloc(0));
  });
  await expect(addCloudDragonComment(target, "正文")).rejects.toMatchObject({
    code: "BUSINESS_RULE_VIOLATION",
    retryable: true,
  });
  expectLog("warn", {
    operation: "comment.add",
    stage: "spawn",
    error: expect.objectContaining({ code }),
    writeOutcome: "not-written",
  });
});

it.each([
  {
    label: "超时",
    detail: { killed: true, signal: "SIGTERM" },
    type: "ArgumentError",
    stage: "timeout",
  },
  {
    label: "终止权限失败",
    detail: { code: "EPERM", syscall: "kill" },
    type: "ArgumentError",
    stage: "exit",
  },
  { label: "鉴权错误名", detail: { code: 1 }, type: "AuthenticationError", stage: "exit" },
  {
    label: "非离线 CLI 的回滚错误名",
    detail: { code: 1 },
    type: "CommentNotWritten",
    stage: "exit",
  },
  { label: "非白名单错误名", detail: { code: 1 }, type: "raw-private-type", stage: "exit" },
])("$label 不足以允许补发评论原条", async ({ detail, type, stage }) => {
  const body = "raw-comment-body";
  const status = type === "AuthenticationError" ? 401 : 502;
  const stderrMessage = `raw stderr: HTTP ${status} https://internal.example/a00000001`;
  const errorMessage = "raw execFile failure";
  execFile.mockImplementationOnce((_file, _args, _options, done) => {
    const stderr = Buffer.from(
      JSON.stringify({ ok: false, error: { type, message: stderrMessage } }),
    );
    done(Object.assign(new Error(errorMessage), detail), Buffer.alloc(0), stderr);
  });
  await expect(addCloudDragonComment(target, body)).rejects.not.toHaveProperty("retryable", true);
  expectLog("warn", {
    operation: "comment.add",
    step: "write",
    stage,
    failureType: type === "raw-private-type" ? "Unknown" : type,
    cliError: expect.objectContaining({
      code: String(status),
      reason: status === 401 ? "authentication-failed" : "dependency-failed",
    }),
    ...(detail.signal && { signal: detail.signal }),
    ...(typeof detail.code === "number" && { exitCode: detail.code }),
    writeOutcome: "unconfirmed",
  });
  expect(JSON.stringify(logs)).not.toMatch(
    /raw-comment-body|raw stderr|internal\.example|a00000001|raw execFile failure|raw-private-type/,
  );
});

it("相同值无需写入，但回读期间被改动时仍返回冲突", async () => {
  cloudReplies("name", "需求", { show: { ir: { ...ir, name: "外部修改" } } });

  await expect(
    editCloudDragonRequirement(target, {
      field: "name",
      value: "需求",
      format: "text",
      expected: "需求",
    }),
  ).resolves.toMatchObject({ status: "conflict", ir: { name: "外部修改" } });
  expectLog("info", {
    operation: "ir.update",
    stage: "readback",
    reason: "value-changed-without-write",
    outcome: "conflict",
  });
});

it("写入回执 JSON 与回读 schema 的故障可分别诊断", async () => {
  cloudReplies("name", "需求", { update: Buffer.from("raw bad JSON"), show: { ir: {} } });

  await expect(
    editCloudDragonRequirement(target, {
      field: "name",
      value: "草稿",
      format: "text",
      expected: "需求",
    }),
  ).rejects.toThrow("云龙更新结果未确认");
  expectLog("warn", {
    operation: "ir.update",
    step: "write",
    stage: "parse",
    reason: "invalid-json",
  });
  expectLog("warn", {
    operation: "ir.update",
    command: "ir.show",
    step: "readback",
    stage: "schema",
    reason: "unexpected-response-shape",
  });
  expectLog("info", {
    operation: "ir.update",
    stage: "readback",
    outcome: "unconfirmed",
    usableReceipt: false,
  });
  expect(JSON.stringify(logs)).not.toContain("raw bad JSON");
});

it("创建已获回执但回查目录无效时，默认日志可串联待核对结果", async () => {
  const operationId = "3d85b6dc-fb9c-4567-a7cb-6e6d58ec7a61";
  cloudReplies("name", null, {
    create: { id: "opaque-cloud-id", business_no: null },
    list: { project: target.projectId, domains: [{ id: target.domain, count: 2, items: [ir] }] },
  });

  const result = await withCloudDragonDiagnostic({ operationId, source: "manual" }, () =>
    createCloudDragonRequirement({
      projectId: target.projectId,
      domainId: target.domain,
      title: "secret title",
    }),
  );
  expect(result).toEqual({ status: "pending", id: "opaque-cloud-id" });
  expectLog("warn", {
    operationId,
    source: "manual",
    operation: "ir.create",
    command: "ir.list",
    step: "readback",
    stage: "domain-validation",
    reason: "domain-count-mismatch",
  });
  expectLog("info", {
    operationId,
    operation: "ir.create",
    stage: "readback",
    outcome: "pending",
    writeAcknowledged: true,
  });
  expect(JSON.stringify(logs)).not.toMatch(/opaque-cloud-id|secret title|a00000001/);
});

it("嵌套异步上下文不混用新批次与旧分条，共享回读失败只记录一次", async () => {
  const operationId = "private-operation-input";
  const batchId = "4e19b226-9778-487c-aeb7-f35b792031ab";
  const nextBatch = "41438509-6375-4694-aec6-e77ea2cb16e7";
  const failLists: (() => void)[] = [];
  execFile.mockImplementation((_file, args: string[], _options, done) => {
    const error = Object.assign(new Error("write not confirmed"), { code: 1 });
    const fail = () => done(error, Buffer.alloc(0), Buffer.alloc(0));
    if (args[args.indexOf("comment") + 1] === "list") failLists.push(fail);
    else fail();
  });

  await withCloudDragonDiagnostic({ operationId, batchId, part: 2, source: "manual" }, async () => {
    await expect(
      withCloudDragonDiagnostic({ batchId: nextBatch }, async () => {
        await Promise.resolve();
        return addCloudDragonComment(target, "private child body");
      }),
    ).rejects.toThrow();
    await expect(addCloudDragonComment(target, "private parent body")).rejects.toThrow();

    const first = readCloudDragonComments(target);
    const second = withCloudDragonDiagnostic({ operationId: nextBatch }, () =>
      readCloudDragonComments(target),
    );
    const waiting = Promise.allSettled([first, second]);
    for (const fail of failLists) fail();
    expect((await waiting).map(({ status }) => status)).toEqual(["rejected", "rejected"]);
  });

  const projected = diagnosticOperationId(operationId);
  expectLog("warn", {
    operation: "comment.add",
    operationId: projected,
    batchId,
    part: 2,
    source: "manual",
  });
  const child = logs.find(({ details }) => "batchId" in details && details.batchId === nextBatch);
  expect(child).toMatchObject({
    details: { operation: "comment.add", operationId: projected, source: "manual" },
  });
  expect(child?.details).not.toHaveProperty("part");
  const listFailures = logs.filter(({ details }) => details.operation === "comment.list");
  expect(listFailures).toEqual([
    {
      level: "warn",
      details: expect.objectContaining({ operation: "comment.list", shared: true, stage: "exit" }),
    },
  ]);
  expect(listFailures[0]?.details).not.toHaveProperty("operationId");
  expect(listFailures[0]?.details).not.toHaveProperty("batchId");
  expect(listFailures[0]?.details).not.toHaveProperty("source");
  expect(JSON.stringify(logs)).not.toMatch(
    /private-operation-input|private child body|private parent body/,
  );
});
