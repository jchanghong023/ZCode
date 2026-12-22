import { AsyncLocalStorage } from "node:async_hooks";
import { execFile, type ExecFileException } from "node:child_process";
import { constants } from "node:os";
import { resolve } from "node:path";
import { createServiceLogger, diagnosticError } from "@zcode/services/logger";
import { z } from "zod";
import { diagnosticOperationId } from "../diagnostic-operation.js";
import { businessRule } from "./errors.js";
import { getEmployeeId } from "./identity.js";

const logger = createServiceLogger("clouddragon");
export { logger as cloudDragonLogger };

interface CloudDragonDiagnosticContext {
  operationId?: string;
  batchId?: string;
  part?: number;
  source?: string;
}

const diagnosticContext = new AsyncLocalStorage<CloudDragonDiagnosticContext>();
const diagnosticSources: Record<string, true> = { manual: true, automatic: true, bootstrap: true };

export function withCloudDragonDiagnostic<T>(context: CloudDragonDiagnosticContext, run: () => T): T {
  const parent = diagnosticContext.getStore();
  const operationId = context.operationId ?? parent?.operationId;
  const parentBatch = operationId === parent?.operationId ? parent?.batchId : undefined;
  const batchId = context.batchId ?? parentBatch;
  const part = context.part ?? (batchId === parentBatch && parentBatch ? parent?.part : undefined);
  const source = context.source ?? parent?.source;
  // 新操作或新批次不继承旧分条；来源等不冲突的字段仍可由外层提供。
  return diagnosticContext.run({
    ...(operationId && { operationId }),
    ...(batchId && {
      batchId,
      ...(part !== undefined && Number.isSafeInteger(part) && part > 0 && { part }),
    }),
    ...(source && Object.hasOwn(diagnosticSources, source) && { source }),
  }, run);
}

const cloudDragonActions = {
  project: ["list"],
  ir: ["list", "fields", "show", "update", "create", "delete"],
  comment: ["list", "add", "delete"],
} as const;
type CloudDragonResource = keyof typeof cloudDragonActions;
type CloudDragonAction = {
  [Resource in CloudDragonResource]: [Resource, (typeof cloudDragonActions)[Resource][number]];
}[CloudDragonResource];

export function isCloudDragonWorkerAction(resource: string | undefined, action: string | undefined) {
  return resource !== undefined && Object.hasOwn(cloudDragonActions, resource) &&
    cloudDragonActions[resource as CloudDragonResource].some((verb) => verb === action);
}
type CloudDragonCommand =
  | "project.list"
  | `ir.${Extract<CloudDragonAction, ["ir", string]>[1]}`
  | `comment.${Extract<CloudDragonAction, ["comment", string]>[1]}`;
type CloudDragonStep = "preflight" | "write" | "readback";

export function cloudDragonReporter(
  operation: CloudDragonCommand,
  command = operation,
  step?: CloudDragonStep,
  shared?: true,
) {
  // 共享的 CLI 调用没有唯一请求归属；其失败仅记录一次，不继承首个调用者的上下文。
  const context = shared ? undefined : diagnosticContext.getStore();
  return (level: "info" | "warn", stage: string, reason: string, details?: Record<string, unknown>) => {
    const operationId = diagnosticOperationId(context?.operationId);
    const batchId = diagnosticOperationId(context?.batchId);
    logger[level](undefined, "云龙操作诊断", {
      ...(operationId && { operationId }),
      ...(batchId && { batchId, ...(context?.part && { part: context.part }) }),
      ...(context?.source && { source: context.source }),
      operation,
      ...(command !== operation && { command }),
      ...(step && { step }),
      ...(shared && { shared }),
      stage,
      reason,
      ...details,
    });
  };
}

const knownCliFailureTypes: Record<string, true> = {
  ApiError: true,
  ArgumentError: true,
  AuthenticationError: true,
  CloudDragonError: true,
  CommentNotWritten: true,
  ConnectionError: true,
  IncompleteResponseError: true,
  NotFoundError: true,
  PermissionError: true,
  RateLimitError: true,
  TimeoutError: true,
};

const failure = z.object({
  ok: z.literal(false),
  error: z.object({
    type: z.string(),
    message: z.string(),
    code: z.unknown().optional(),
    status: z.unknown().optional(),
    trace_id: z.string().max(200).optional(),
  }),
});

function decodeOutput(output: Uint8Array): string | undefined {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(output);
  } catch {
    if (process.platform !== "win32") return;
    try {
      // Windows 子进程的管道可能使用中文代码页，宽松的 UTF-8 解码会破坏项目名称。
      return new TextDecoder("gb18030", { fatal: true }).decode(output);
    } catch {
      return undefined;
    }
  }
}

export function parseJson(output: string | undefined): unknown {
  if (output === undefined) return;
  try {
    return JSON.parse(output.trim());
  } catch {
    return undefined;
  }
}

export function runCloudDragon<T extends { project?: string | undefined }>(
  args: [...CloudDragonAction, ...string[]],
  data: z.ZodType<T>,
  selectedProjectId?: string,
  location?: { operation?: CloudDragonCommand; step?: CloudDragonStep; shared?: true },
): Promise<T> {
  if (process.env["ZCODE_CLOUDDRAGON_MODE"] === "disabled") {
    return Promise.reject(
      Object.assign(businessRule("红区通过交接文件读取需求，不连接云龙。"), {
        cloudDragonFailureType: "ZoneDisabled",
      }),
    );
  }
  const response = z.object({ ok: z.literal(true), data });
  const command = `${args[0]}.${args[1]}` as CloudDragonCommand;
  const report = cloudDragonReporter(location?.operation ?? command, command, location?.step, location?.shared);
  const writingComment = command === "comment.add" || command === "comment.delete";
  const editingIr = command === "ir.update";
  const projectArgs = selectedProjectId ? ["--project", selectedProjectId] : [];
  const mock = process.env["ZCODE_CLOUDDRAGON_MODE"] === "mock";
  const mockCommand =
    process.env["ZCODE_EMBEDDED_CLOUDDRAGON"] === "1"
      ? "__clouddragon"
      : resolve("scripts/mock-clouddragon/cli.mjs");
  const { promise, resolve: succeed, reject } = Promise.withResolvers<T>();
  const executable = mock ? process.execPath : "clouddragon";
  function failed(error: ExecFileException, stderr?: Uint8Array) {
    const result = failure.safeParse(parseJson(stderr && decodeOutput(stderr)));
    const failureType = result.success ? result.data.error.type : undefined;
    const rawStatus = result.success ? result.data.error.status : undefined;
    const cliStatus =
      typeof rawStatus === "number" && Number.isInteger(rawStatus) && rawStatus >= 100 && rawStatus < 600
        ? rawStatus
        : undefined;
    const traceId = result.success ? result.data.error.trace_id?.trim() : undefined;
    const safeTraceId =
      traceId && /^[A-Za-z0-9._,\-: ]{1,200}$/.test(traceId) ? traceId : undefined;
    const timedOut = error.killed === true && error.code !== "ERR_CHILD_PROCESS_STDIO_MAXBUFFER";
    const spawnFailed = error.syscall === "spawn" || error.syscall === `spawn ${executable}`;
    // EACCES/EPERM 也可能来自终止进程；只有启动系统调用失败才证明 CLI 未执行。
    // 退出码 2 是 CLI 的参数拒绝，离线事务回滚有独立回执；鉴权错误名本身不证明未写入。
    const commentNotWritten =
      command === "comment.add" &&
      !timedOut &&
      !error.signal &&
      ((spawnFailed &&
        (error.code === "ENOENT" || error.code === "EACCES" || error.code === "EPERM")) ||
        (error.code === 2 && failureType === "ArgumentError") ||
        (mock && error.code === 1 && failureType === "CommentNotWritten"));
    const message = timedOut
      ? `云龙操作超过 60 秒，已超时。${writingComment ? "评论操作未确认，请先重新读取评论。" : editingIr ? "字段更新未确认，请先重新读取需求。" : ""}`
      : error.code === "ENOENT"
        ? "服务端找不到 clouddragon，请检查安装和 PATH。"
        : error.code === "EACCES" || error.code === "EPERM"
          ? "服务端无法执行 clouddragon，请检查 CLI 执行权限。"
          : failureType === "AuthenticationError"
            ? "云龙鉴权失败，请检查服务端的云龙登录状态。"
            : writingComment
              ? "云龙评论操作未确认，请先重新读取评论。"
              : editingIr
                ? "云龙字段更新未确认。"
                : "云龙读取失败，请检查 clouddragon 后重试。";
    const stage = timedOut ? "timeout" : spawnFailed ? "spawn" : "exit";
    const reason = timedOut ? "process-timeout"
      : spawnFailed ? "spawn-failed"
        : error.syscall === "kill" ? "termination-failed"
          : error.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" ? "output-limit-exceeded"
            : error.signal ? "process-signalled" : "process-exited";
    report("warn", stage, reason, {
      // execFile 的错误消息可能拼入命令行或 stderr；只投影结构化系统错误码。
      ...(typeof error.code === "string" && { error: diagnosticError({ code: error.code }) }),
      ...(typeof error.code === "number" && { exitCode: error.code }),
      ...(error.signal && Object.hasOwn(constants.signals, error.signal) && { signal: error.signal }),
      ...(result.success && {
        failureType: failureType && Object.hasOwn(knownCliFailureTypes, failureType) ? failureType : "Unknown",
        cliError: diagnosticError({ ...result.data.error, name: failureType }),
      }),
      ...(cliStatus !== undefined && { status: cliStatus }),
      ...(safeTraceId !== undefined && { traceId: safeTraceId }),
      ...(writingComment && { writeOutcome: commentNotWritten ? "not-written" : "unconfirmed" }),
    });
    const rejection = Object.assign(businessRule(message), {
      cloudDragonFailureType: failureType,
      cloudDragonTimedOut: timedOut,
    });
    reject(commentNotWritten ? Object.assign(rejection, { retryable: true }) : rejection);
  }
  try {
    execFile(
      executable,
      [...(mock ? [mockCommand] : []), ...projectArgs, ...args],
      {
        encoding: "buffer",
        env: {
          ...process.env,
          PYTHONIOENCODING: "utf-8",
          ...(mock && writingComment && { ZCODE_CLOUDDRAGON_MOCK_ACTOR: getEmployeeId() }),
        },
        maxBuffer: 32 * 1024 * 1024,
        timeout: 60_000,
        windowsHide: true,
      },
      (error, stdout, stderr) => {
        if (error) {
          failed(error, stderr);
          return;
        }
        const output = decodeOutput(stdout);
        if (output === undefined) {
          report("warn", "decode", "invalid-output-encoding");
          reject(businessRule("无法解码 clouddragon 输出，请检查 CLI 的输出编码。"));
          return;
        }
        const json = parseJson(output);
        const result = json === undefined ? undefined : response.safeParse(json);
        if (!result?.success) {
          report("warn", json === undefined ? "parse" : "schema",
            json === undefined ? "invalid-json" : "unexpected-response-shape");
          reject(businessRule("云龙返回了无法读取的数据。"));
          return;
        }
        if (
          selectedProjectId &&
          result.data.data.project !== undefined &&
          result.data.data.project !== selectedProjectId
        ) {
          report("warn", "domain-validation", "project-mismatch");
          reject(businessRule("云龙返回的项目与请求项目不匹配。"));
          return;
        }
        succeed(result.data.data);
      },
    );
  } catch (error) {
    // Bun 会同步抛出部分 spawn 错误；不把其他同步异常归为未写入。
    if (
      command === "comment.add" &&
      error instanceof Error &&
      "syscall" in error &&
      (error.syscall === "spawn" || error.syscall === `spawn ${executable}`)
    ) {
      failed(error as ExecFileException);
    } else {
      const spawnFailed = error instanceof Error && "syscall" in error &&
        (error.syscall === "spawn" || error.syscall === `spawn ${executable}`);
      report("warn", spawnFailed ? "spawn" : "invoke", spawnFailed ? "spawn-failed" : "invoke-failed", {
        error: diagnosticError({ code: error instanceof Error && "code" in error ? error.code : undefined }),
      });
      reject(error);
    }
  }
  return promise;
}
