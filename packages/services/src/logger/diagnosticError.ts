const codeReasons: Readonly<Record<string, string>> = {
  EACCES: "permission-denied",
  EADDRINUSE: "address-in-use",
  EADDRNOTAVAIL: "address-unavailable",
  EAGAIN: "resource-unavailable",
  EBUSY: "resource-busy",
  ECONNABORTED: "connection-aborted",
  ECONNREFUSED: "connection-refused",
  ECONNRESET: "connection-reset",
  EEXIST: "already-exists",
  EHOSTUNREACH: "host-unreachable",
  EINVAL: "invalid-argument",
  EIO: "io-failed",
  EISDIR: "not-a-file",
  ELOOP: "too-many-symlinks",
  EMFILE: "too-many-open-files",
  ENAMETOOLONG: "path-too-long",
  ENETUNREACH: "network-unreachable",
  ENOENT: "not-found",
  ENOSPC: "no-space-left",
  ENOTDIR: "not-a-directory",
  ENOTFOUND: "name-resolution-failed",
  EPERM: "permission-denied",
  EPIPE: "connection-closed",
  EROFS: "read-only",
  ETIMEDOUT: "timed-out",
  ERR_CHILD_PROCESS_STDIO_MAXBUFFER: "output-limit",
  ERR_ENCODING_INVALID_ENCODED_DATA: "invalid-encoding",
  ERR_INVALID_UTF8: "invalid-encoding",
  ERR_MODULE_NOT_FOUND: "module-not-found",
  MODULE_NOT_FOUND: "module-not-found",
  SQLITE_BUSY: "database-busy",
  SQLITE_CANTOPEN: "database-cannot-open",
  SQLITE_CONSTRAINT: "database-constraint",
  SQLITE_CONSTRAINT_TRIGGER: "database-constraint",
  SQLITE_CORRUPT: "database-corrupt",
  SQLITE_FULL: "no-space-left",
  SQLITE_IOERR: "database-io-failed",
  SQLITE_LOCKED: "database-locked",
  SQLITE_NOTADB: "not-a-database",
  SQLITE_READONLY: "read-only",
  BUSINESS_RULE_VIOLATION: "business-rule-rejected",
  AIREQ_BASIS_MISSING: "requirement-basis-missing",
  AIREQ_BASIS_NOT_LANDED: "requirement-basis-not-landed",
  AIREQ_CROSS_ZONE_OVERLAP: "cross-zone-overlap",
  INVALID_ARGUMENT: "invalid-argument",
  INVALID_IDENTITY: "invalid-identity",
  "fault.omp.modelUnavailable": "model-unavailable",
};

const kindReasons: Readonly<Record<string, string>> = {
  AbortError: "cancelled",
  ArgumentError: "invalid-argument",
  AuthenticationError: "authentication-failed",
  ConnectionError: "connection-failed",
  NotFoundError: "not-found",
  PermissionError: "permission-denied",
  RateLimitError: "rate-limited",
  RetryableError: "dependency-failed",
  SyntaxError: "invalid-syntax",
  TimeoutError: "timed-out",
  YAMLParseError: "invalid-yaml",
  ZodError: "invalid-format",
};
 const genericKinds: Readonly<Record<string, true>> = {
  Error: true,
  TypeError: true,
  RangeError: true,
  SystemError: true,
  SQLiteError: true,
};
const textReasons: readonly (readonly [RegExp, string])[] = [
  [/too many requests|rate limit(?:ed| exceeded)?|限流/i, "rate-limited"],
  [/invalid (?:api[- ]?key|credentials)|unauthenticated|unauthorized|authentication (?:error|failed)|鉴权失败/i, "authentication-failed"],
  [/forbidden|access(?: is)? denied|permission denied|权限不足/i, "permission-denied"],
  [/context (?:length|window)|maximum context|prompt is too long|上下文超限/i, "context-limit"],
  [/time[ -]?out|timed out|deadline exceeded|超时/i, "timed-out"],
  [/no space left|disk is full|磁盘空间不足/i, "no-space-left"],
  [/read[ -]only|只读/i, "read-only"],
  [/address already in use|port.+in use|端口.+占用/i, "address-in-use"],
  [/database (?:is )?locked|数据目录正在被占用/i, "database-busy"],
  [/malformed database|database disk image is malformed|file is not a database/i, "database-corrupt"],
  [/no such file|file (?:not found|does not exist)|找不到文件/i, "not-found"],
  [/not a directory|不是目录/i, "not-a-directory"],
  [/connection refused|connect failed|connection reset|socket hang up|failed to fetch/i, "connection-failed"],
  [/non-json data|unterminated|incomplete (?:json|response)|truncated response|unexpected end of (?:json|data)/i, "incomplete-response"],
  [/unable to verify the first certificate|certificate has expired|self.signed certificate/i, "certificate-invalid"],
  [/session (?:is )?(?:busy|changed|disposed)|another live omp (?:owner|process)|会话刚刚更新/i, "native-session-unavailable"],
  [/prompt (?:was |is )?dropped|input (?:was |is )?dropped/i, "input-not-delivered"],
  [/not configured|model not (?:found|available)|模型不可用/i, "not-configured"],
  [/cancelled|canceled|aborted|已取消/i, "cancelled"],
];

 export interface DiagnosticError {
  kind: string;
  code?: string;
  reason: string;
  causeCode?: string;
  causeReason?: string;
}

 type ErrorFields = Partial<
  Record<"name" | "code" | "status" | "statusCode" | "message" | "cause", unknown>
>;

function readError(error: unknown): ErrorFields {
  return error && typeof error === "object" ? (error as ErrorFields) : { message: error };
}

function httpStatus(value: unknown): number | undefined {
  if (typeof value === "string" && /^[45]\d\d$/.test(value)) return Number(value);
  if (typeof value === "number" && Number.isInteger(value) && value >= 400 && value <= 599)
    return value;
}

function statusReason(status: number): string {
  switch (status) {
    case 401:
      return "authentication-failed";
    case 403:
      return "permission-denied";
    case 404:
      return "not-found";
    case 408:
    case 504:
      return "timed-out";
    case 409:
      return "conflict";
    case 413:
      return "input-limit";
    case 429:
      return "rate-limited";
    case 503:
      return "dependency-unavailable";
    default:
      return status >= 500 ? "dependency-failed" : "dependency-rejected";
  }
}

function knownErrorCode(value: string | undefined): string | undefined {
  if (value === undefined) return;
  if (Object.hasOwn(codeReasons, value)) return value;
  // SQLite 扩展码未登记时保留规范主码，不能把任意后缀带入日志。
  const base = /^(SQLITE_[A-Z]+)_[A-Z0-9_]+$/.exec(value)?.[1];
  if (base && Object.hasOwn(codeReasons, base)) return base;
}

function classify(record: ErrorFields): DiagnosticError {
  const name = typeof record.name === "string" ? record.name : "";
  const byKind = Object.hasOwn(kindReasons, name) ? kindReasons[name] : undefined;
  const kind = byKind || Object.hasOwn(genericKinds, name) ? name : "UnknownError";
  const text = typeof record.message === "string" ? record.message.slice(0, 2048) : "";
  const rawCode = typeof record.code === "string" ? record.code : undefined;
  // 只投影已知枚举；依赖的任意错误码、消息或响应体都可能夹带用户数据。
  const code = knownErrorCode(rawCode) ??
    knownErrorCode(/\b(?:SQLITE_[A-Z0-9_]+|E[A-Z]{3,16})\b/.exec(text)?.[0]);
  if (code !== undefined) return { kind, code, reason: codeReasons[code]! };
  const status = httpStatus(record.status) ?? httpStatus(record.statusCode) ??
    httpStatus(record.code) ??
    httpStatus(/\b(?:http(?: error)?|status(?: code)?)\s*[:=(]?\s*([45]\d\d)\b/i.exec(text)?.[1]) ??
    httpStatus(/\b([45]\d\d)\s+(?:unauthorized|forbidden|too many requests)\b/i.exec(text)?.[1]);
  if (status !== undefined) return { kind, code: String(status), reason: statusReason(status) };
  for (const [pattern, reason] of textReasons) if (pattern.test(text)) return { kind, reason };
  return { kind, reason: byKind ?? "unclassified" };
}

/** 生成可持久化的诊断副本，不记录原始文本、响应、路径或堆栈。 */
export function diagnosticError(error: unknown): DiagnosticError {
  const root = readError(error);
  const result = classify(root);
  let cause = root.cause;
  for (let depth = 0; depth < 3 && cause != null; depth++) {
    const record = readError(cause);
    const value = classify(record);
    if (value.code !== undefined || value.reason !== "unclassified") {
      if (value.code !== undefined) result.causeCode = value.code;
      result.causeReason = value.reason;
      break;
    }
    cause = record.cause;
  }
  return result;
}
