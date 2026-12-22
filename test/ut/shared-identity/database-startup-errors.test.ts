import { describe, expect, it } from "bun:test";
import {
  canRetryDatabaseStartup,
  classifyDatabaseStartupError,
  databaseMigrationFactsSchema,
  databaseStartupControlSchema,
  databaseStartupErrorCodeSchema,
  databaseStartupErrorDetails,
  databaseStartupErrorDetailsSchema,
  databaseStartupPortPayloadSchema,
  databaseStartupStateSchema,
  startupDiskSummarySchema,
  type DatabaseStartupState,
} from "../../../packages/shared/src/database-startup.js";
import {
  isNonRetryableWorkspacePrepareError,
  isOpenCodeRuntimeCrashError,
  isZCodeFileLockTimeoutError,
  normalizeUnknownError,
  stringifyUnknownValue,
  ZCODE_FILE_LOCK_TIMEOUT_ERROR_CODE,
} from "../../../packages/shared/src/errors.js";

describe("classifyDatabaseStartupError structured codes", () => {
  it.each([
    [{ errcode: 13 }, "storage_full"],
    [{ errcode: 13 + 256 }, "storage_full"], // extended sqlite code: primary byte is 13
    [{ code: "ENOSPC" }, "storage_full"],
    [{ code: "EDQUOT" }, "storage_full"],
    [{ errcode: 3 }, "permission_denied"],
    [{ errcode: 8 + 512 }, "permission_denied"],
    [{ code: "EACCES" }, "permission_denied"],
    [{ code: "EPERM" }, "permission_denied"],
    [{ errcode: 10 }, "io_error"],
    [{ code: "EIO" }, "io_error"],
    [{ errcode: 7 }, "out_of_memory"],
    [{ code: "ENOMEM" }, "out_of_memory"],
    [{ code: "ERR_WORKER_OUT_OF_MEMORY" }, "out_of_memory"],
    [{ errcode: 11 }, "corrupt"],
    [{ errcode: 26 }, "corrupt"],
  ] as const)("maps %j to %s", (error, expected) => {
    expect(classifyDatabaseStartupError(error)).toBe(expected);
  });

  it("uses open_failed / lock_timeout as fallbacks for errcode 14 / 5", () => {
    expect(classifyDatabaseStartupError({ errcode: 14 })).toBe("open_failed");
    expect(classifyDatabaseStartupError({ errcode: 5 })).toBe("lock_timeout");
  });

  it("never infers full disk / OOM from message text alone", () => {
    expect(classifyDatabaseStartupError(new Error("ENOSPC: no space left on device"))).toBe(
      "sql_failed",
    );
    expect(classifyDatabaseStartupError(new Error("out of memory (ENOMEM)"))).toBe("sql_failed");
    expect(classifyDatabaseStartupError("ENOSPC")).toBe("sql_failed");
    expect(classifyDatabaseStartupError(null)).toBe("sql_failed");
    expect(classifyDatabaseStartupError(undefined)).toBe("sql_failed");
    expect(classifyDatabaseStartupError(13)).toBe("sql_failed");
  });

  it("prefers structured primary codes over a generic kind, and inner causes over outer fallbacks", () => {
    expect(classifyDatabaseStartupError({ errcode: 11, kind: "storage_full" })).toBe("corrupt");
    expect(classifyDatabaseStartupError({ errcode: 14, cause: { code: "ENOSPC" } })).toBe(
      "storage_full",
    );
    expect(classifyDatabaseStartupError({ errcode: 5, cause: { errcode: 10 } })).toBe("io_error");
    // ENOSPC (checked first) wins over a corrupt errcode on the same object
    expect(classifyDatabaseStartupError({ errcode: 11, code: "ENOSPC" })).toBe("storage_full");
  });

  it("honors a non-sql_failed kind as the fallback when nothing more specific appears", () => {
    expect(classifyDatabaseStartupError({ kind: "checksum_mismatch" })).toBe("checksum_mismatch");
    expect(classifyDatabaseStartupError({ kind: "transport_closed" })).toBe("transport_closed");
    expect(classifyDatabaseStartupError({ kind: "sql_failed" })).toBe("sql_failed");
    expect(classifyDatabaseStartupError({ kind: "not-a-code" })).toBe("sql_failed");
    // an outer fallback kind is replaced by a later fallback, but a hard code anywhere wins
    expect(classifyDatabaseStartupError({ kind: "open_failed", cause: { errcode: 5 } })).toBe(
      "lock_timeout",
    );
    expect(classifyDatabaseStartupError({ kind: "corrupt", cause: { code: "EIO" } })).toBe(
      "io_error",
    );
  });

  it("walks at most 12 cause levels and survives cycles", () => {
    const deep = (levels: number): Record<string, unknown> => {
      let node: Record<string, unknown> = { code: "ENOSPC" };
      for (let i = 0; i < levels; i++) node = { cause: node };
      return node;
    };
    // target within the first 12 visited nodes resolves; deeper is out of the walk budget
    expect(classifyDatabaseStartupError(deep(10))).toBe("storage_full");
    expect(classifyDatabaseStartupError(deep(20))).toBe("sql_failed");

    const cyclic: Record<string, unknown> = { errcode: 14 };
    cyclic.cause = cyclic;
    expect(classifyDatabaseStartupError(cyclic)).toBe("open_failed");
  });

  it("starts from an Error instance's own code/cause chain", () => {
    const error = Object.assign(new Error("open failed"), { errcode: 13 });
    expect(classifyDatabaseStartupError(error)).toBe("storage_full");
    const wrapped = new Error("wrap", { cause: Object.assign(new Error("io"), { code: "EIO" }) });
    expect(classifyDatabaseStartupError(wrapped)).toBe("io_error");
  });
});

describe("databaseStartupErrorDetails", () => {
  it("extracts only bounded, well-formed fields across the cause chain", () => {
    const error = {
      errcode: 5,
      code: "EIO",
      migrationId: "outer-bad/id",
      cause: { errcode: 261, code: "ENOSPC", migrationId: "2024-01-add-index" },
    };
    expect(databaseStartupErrorDetails(error)).toEqual({
      sqliteCode: 261,
      systemCode: "ENOSPC",
      migrationId: "2024-01-add-index",
    });
  });

  it("drops malformed codes, ids and non-integer sqlite codes", () => {
    expect(
      databaseStartupErrorDetails({ errcode: 1.5, code: "enospc", migrationId: "has space" }),
    ).toEqual({});
    expect(
      databaseStartupErrorDetails({ errcode: "13", code: "HAS SPACE", migrationId: "" }),
    ).toEqual({});
    expect(databaseStartupErrorDetails({ code: "A".repeat(65) })).toEqual({});
    expect(databaseStartupErrorDetails({ migrationId: "x".repeat(129) })).toEqual({});
    expect(databaseStartupErrorDetails("ENOSPC")).toEqual({});
    expect(databaseStartupErrorDetails(null)).toEqual({});
  });

  it("keeps the deepest valid value when outer and inner both qualify", () => {
    expect(databaseStartupErrorDetails({ code: "EIO", cause: { code: "ENOSPC" } }).systemCode).toBe(
      "ENOSPC",
    );
    const cyclic: Record<string, unknown> = { errcode: 7 };
    cyclic.cause = cyclic;
    expect(databaseStartupErrorDetails(cyclic)).toEqual({ sqliteCode: 7 });
  });

  it("the details schema accepts extracted shapes and rejects negotiated overflow at parse time", () => {
    expect(databaseStartupErrorDetailsSchema.safeParse({}).success).toBe(true);
    expect(
      databaseStartupErrorDetailsSchema.safeParse({
        sqliteCode: 1,
        systemCode: "EIO",
        migrationId: "m1",
      }).success,
    ).toBe(true);
    expect(
      databaseStartupErrorDetailsSchema.safeParse({ systemCode: "x".repeat(65) }).success,
    ).toBe(false);
    expect(
      databaseStartupErrorDetailsSchema.safeParse({ migrationId: "x".repeat(129) }).success,
    ).toBe(false);
    expect(databaseStartupErrorDetailsSchema.safeParse({ sqliteCode: 1.5 }).success).toBe(false);
  });
});

describe("database startup schemas", () => {
  it("migration facts reject impossible execution/commit combinations", () => {
    expect(
      databaseMigrationFactsSchema.safeParse({ kind: "none", executedCount: 0, committedCount: 0 })
        .success,
    ).toBe(true);
    expect(
      databaseMigrationFactsSchema.safeParse({
        kind: "initialize",
        executedCount: 2,
        committedCount: 2,
        lastAppliedMigrationId: null,
      }).success,
    ).toBe(true);
    expect(
      databaseMigrationFactsSchema.safeParse({ kind: "none", executedCount: 1, committedCount: 0 })
        .success,
    ).toBe(false);
    expect(
      databaseMigrationFactsSchema.safeParse({
        kind: "upgrade",
        executedCount: 1,
        committedCount: 2,
      }).success,
    ).toBe(false);
    expect(
      databaseMigrationFactsSchema.safeParse({
        kind: "upgrade",
        executedCount: -1,
        committedCount: 0,
      }).success,
    ).toBe(false);
    expect(
      databaseMigrationFactsSchema.safeParse({
        kind: "upgrade",
        executedCount: 0,
        committedCount: 0,
        lastAppliedMigrationId: "bad id!",
      }).success,
    ).toBe(false);
    expect(
      databaseMigrationFactsSchema.safeParse({
        kind: "rebuild",
        executedCount: 0,
        committedCount: 0,
      }).success,
    ).toBe(false);
  });

  it("disk summaries bound numbers and quality", () => {
    const ok = {
      scopeId: "host",
      observedAvailableDropPeakBytes: null,
      minAvailableBytes: 100,
      quality: "partial" as const,
      sampledAt: 42,
    };
    expect(startupDiskSummarySchema.safeParse(ok).success).toBe(true);
    expect(startupDiskSummarySchema.safeParse({ ...ok, minAvailableBytes: -5 }).success).toBe(
      false,
    );
    expect(startupDiskSummarySchema.safeParse({ ...ok, quality: "great" }).success).toBe(false);
    expect(startupDiskSummarySchema.safeParse({ ...ok, scopeId: "x".repeat(129) }).success).toBe(
      false,
    );
  });

  const state = {
    schemaVersion: 1 as const,
    startupId: "s1",
    attemptId: "a1",
    sequence: 0,
    startedAt: 1,
    updatedAt: 2,
    phase: "failed" as const,
    failedPhase: "preparing_host_storage" as const,
    errorCode: "storage_full" as const,
    disk: [],
  };

  it("state schema is strict and validates the nested migration baseline shape", () => {
    expect(databaseStartupStateSchema.safeParse(state).success).toBe(true);
    expect(databaseStartupStateSchema.safeParse({ ...state, extra: 1 }).success).toBe(false);
    expect(databaseStartupStateSchema.safeParse({ ...state, schemaVersion: 2 }).success).toBe(
      false,
    );
    expect(databaseStartupStateSchema.safeParse({ ...state, startupId: "" }).success).toBe(false);
    expect(databaseStartupStateSchema.safeParse({ ...state, sequence: -1 }).success).toBe(false);
    expect(databaseStartupStateSchema.safeParse({ ...state, errorCode: "bogus" }).success).toBe(
      false,
    );
    expect(
      databaseStartupStateSchema.safeParse({
        ...state,
        disk: Array.from({ length: 9 }, () => state.disk[0]),
      }).success,
    ).toBe(false);
    expect(
      databaseStartupStateSchema.safeParse({
        ...state,
        migrationBaselines: [
          { databaseId: "db1", databaseKind: "tasks-index", lastAppliedMigrationId: "m1" },
        ],
      }).success,
    ).toBe(true);
    expect(
      databaseStartupStateSchema.safeParse({
        ...state,
        migrationBaselines: [
          { databaseId: "db1", databaseKind: "other", lastAppliedMigrationId: "m1" },
        ],
      }).success,
    ).toBe(false);
  });

  it("startup error code enum rejects unknown codes", () => {
    expect(databaseStartupErrorCodeSchema.safeParse("storage_full").success).toBe(true);
    expect(databaseStartupErrorCodeSchema.safeParse("disk_on_fire").success).toBe(false);
  });

  it("port payload carries only the bounded startup id", () => {
    expect(databaseStartupPortPayloadSchema.safeParse({ databaseStartupId: "s1" }).success).toBe(
      true,
    );
    expect(databaseStartupPortPayloadSchema.safeParse({ databaseStartupId: "" }).success).toBe(
      false,
    );
    expect(
      databaseStartupPortPayloadSchema.safeParse({ databaseStartupId: "x".repeat(129) }).success,
    ).toBe(false);
    expect(
      databaseStartupPortPayloadSchema.safeParse({ databaseStartupId: "s1", port: 1234 }).success,
    ).toBe(false);
  });

  it("control schema is discriminated and strict", () => {
    expect(databaseStartupControlSchema.safeParse({ action: "snapshot" }).success).toBe(true);
    expect(databaseStartupControlSchema.safeParse({ action: "exit" }).success).toBe(true);
    expect(
      databaseStartupControlSchema.safeParse({ action: "retry", attemptId: "a2" }).success,
    ).toBe(true);
    expect(databaseStartupControlSchema.safeParse({ action: "retry" }).success).toBe(false);
    expect(
      databaseStartupControlSchema.safeParse({ action: "snapshot", attemptId: "a" }).success,
    ).toBe(false);
    expect(databaseStartupControlSchema.safeParse({ action: "restart" }).success).toBe(false);
  });
});

describe("canRetryDatabaseStartup", () => {
  const base: Pick<DatabaseStartupState, "phase" | "failedPhase" | "errorCode"> = {
    phase: "failed",
    failedPhase: "preparing_host_storage",
    errorCode: "storage_full",
  };

  it("allows retry for ordinary failures before services start", () => {
    expect(canRetryDatabaseStartup(base)).toBe(true);
    expect(canRetryDatabaseStartup({ ...base, errorCode: undefined })).toBe(true);
    expect(
      canRetryDatabaseStartup({ ...base, errorCode: "io_error", failedPhase: undefined }),
    ).toBe(true);
    expect(canRetryDatabaseStartup({ ...base, errorCode: "sql_failed" })).toBe(true);
    expect(canRetryDatabaseStartup({ ...base, errorCode: "lock_timeout" })).toBe(true);
  });

  it.each([
    "corrupt",
    "checksum_mismatch",
    "transport_closed",
    "startup_status_timeout",
    "unsupported_runtime",
  ] as const)("refuses retry for %s", (errorCode) => {
    expect(canRetryDatabaseStartup({ ...base, errorCode })).toBe(false);
  });

  it("refuses retry once services partially started or before failure", () => {
    expect(canRetryDatabaseStartup({ ...base, failedPhase: "starting_services" })).toBe(false);
    expect(canRetryDatabaseStartup({ ...base, phase: "ready" })).toBe(false);
    expect(canRetryDatabaseStartup({ ...base, phase: "starting" })).toBe(false);
  });
});

describe("stringifyUnknownValue / normalizeUnknownError", () => {
  it("stringifies primitives deterministically", () => {
    expect(stringifyUnknownValue("text")).toBe("text");
    expect(stringifyUnknownValue(null)).toBe("null");
    expect(stringifyUnknownValue(undefined)).toBe("undefined");
    expect(stringifyUnknownValue(42)).toBe("42");
    expect(stringifyUnknownValue(true)).toBe("true");
    expect(stringifyUnknownValue(10n)).toBe("10");
    expect(stringifyUnknownValue({ a: 1 })).toBe('{"a":1}');
  });

  it("falls back to String() for circular values instead of throwing", () => {
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    expect(stringifyUnknownValue(circular)).toBe("[object Object]");
    expect(normalizeUnknownError(circular).message).toBe("[object Object]");
  });

  it("normalizes Error instances with message/name fallbacks and typed codes", () => {
    expect(normalizeUnknownError(new Error("boom"))).toEqual({ message: "boom" });
    const noMessage = new Error("");
    noMessage.name = "NamedFailure";
    expect(normalizeUnknownError(noMessage).message).toBe("NamedFailure");
    expect(normalizeUnknownError(Object.assign(new Error("x"), { code: 503 }))).toEqual({
      message: "x",
      code: "503",
    });
    expect(normalizeUnknownError(Object.assign(new Error("x"), { code: 7n })).code).toBe("7");
    expect(
      normalizeUnknownError(Object.assign(new Error("x"), { code: { nested: true } })),
    ).toEqual({
      message: "x",
    });
  });

  it("unwraps a nested { error: { message/code } } candidate only when it carries either field", () => {
    expect(normalizeUnknownError({ error: { message: "inner", code: "E1" } })).toEqual({
      message: "inner",
      code: "E1",
    });
    expect(normalizeUnknownError({ error: { code: "E2" } })).toEqual({
      message: '{"code":"E2"}',
      code: "E2",
    });
    // nested error without message/code is not unwrapped
    expect(normalizeUnknownError({ error: { detail: "d" } }).message).toBe(
      '{"error":{"detail":"d"}}',
    );
    expect(normalizeUnknownError({ error: "plain string" }).message).toBe(
      '{"error":"plain string"}',
    );
  });

  it("normalizes plain records, numbers and strings", () => {
    expect(normalizeUnknownError({ message: "m", code: "C" })).toEqual({ message: "m", code: "C" });
    expect(normalizeUnknownError({ message: 42 })).toEqual({ message: "42" });
    expect(normalizeUnknownError({ message: "" }).message).toBe('{"message":""}');
    expect(normalizeUnknownError({ other: 1 }).message).toBe('{"other":1}');
    expect(normalizeUnknownError("just text")).toEqual({ message: "just text" });
    expect(normalizeUnknownError(5)).toEqual({ message: "5" });
    expect(normalizeUnknownError(undefined)).toEqual({ message: "undefined" });
    expect(normalizeUnknownError(null)).toEqual({ message: "null" });
  });

  it("detects the file-lock timeout code through wrappers", () => {
    expect(ZCODE_FILE_LOCK_TIMEOUT_ERROR_CODE).toBe("ZCODE_FILE_LOCK_TIMEOUT");
    expect(
      isZCodeFileLockTimeoutError(
        Object.assign(new Error("waited"), { code: ZCODE_FILE_LOCK_TIMEOUT_ERROR_CODE }),
      ),
    ).toBe(true);
    expect(
      isZCodeFileLockTimeoutError({ error: { code: ZCODE_FILE_LOCK_TIMEOUT_ERROR_CODE } }),
    ).toBe(true);
    expect(isZCodeFileLockTimeoutError(new Error("ZCODE_FILE_LOCK_TIMEOUT"))).toBe(false);
    expect(isZCodeFileLockTimeoutError({ code: "OTHER" })).toBe(false);
    expect(isZCodeFileLockTimeoutError(null)).toBe(false);
  });
});

describe("workspace-prepare retry classification patterns", () => {
  it("flags deterministic missing-binary / config failures case-insensitively", () => {
    for (const message of [
      "Binary Not Found on this host",
      "agent binary 未找到",
      "provider 未正确安装",
      "package is not installed",
      "initialize 前进程已退出",
      "Initialize 超时 after 10s",
      "进程启动失败 (spawn)",
      "Missing optional dependency @openai/codex-darwin-arm64",
      "Gemini API key is missing or not configured",
      "Please fix the configuration file(s)",
      "已暂停自动重试",
    ]) {
      expect(isNonRetryableWorkspacePrepareError(message), message).toBe(true);
    }
  });

  it("does not flag transient or unrelated errors", () => {
    expect(isNonRetryableWorkspacePrepareError("connection closed")).toBe(false);
    expect(isNonRetryableWorkspacePrepareError("network timeout, please retry")).toBe(false);
    expect(isNonRetryableWorkspacePrepareError("")).toBe(false);
    // the MCP-fallback extra pattern is not part of the no-retry list
    expect(isNonRetryableWorkspacePrepareError("session/new 超时")).toBe(false);
  });

  it("flags opencode runtime crashes but not plain connection errors", () => {
    for (const message of [
      "opencode runtime 崩溃",
      "OpenCode Runtime Crashed",
      "Bun has crashed",
      "segmentation fault (core dumped)",
      "panic(main thread) at foo",
      "exited with code=3221226505",
    ]) {
      expect(isOpenCodeRuntimeCrashError(message), message).toBe(true);
    }
    expect(isOpenCodeRuntimeCrashError("connection closed")).toBe(false);
    expect(isOpenCodeRuntimeCrashError("")).toBe(false);
  });
});
