import { Database } from "bun:sqlite";
import {
  appendFileSync,
  closeSync,
  mkdirSync,
  openSync,
  readSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { format } from "node:util";
import { diagnosticError, setServiceLogWriter, type ServiceLogLevel } from "@zcode/services/logger";
import { StartupDiagnostics, StartupError, type DiagnosticContext } from "./startup-diagnostics.js";

const limit = 50 * 1024 * 1024;
const retain = 40 * 1024 * 1024;
export const serviceLogLevels = ["debug", "info", "warn", "error"] as const;
export const serviceLogDiagnosticMarker = "\t@diagnostic=";

export function serviceLogPath(root: string, level: ServiceLogLevel) {
  return join(root, "logs", `${level}_aireq.log`);
}

// 多读一个字节，恰好从完整记录开头截取时不能再丢掉这一条。
function replaceTail(path: string, temporary: string, size: number, batch: Buffer) {
  let tail: Buffer;
  if (batch.length >= retain) {
    let start = batch.length - retain;
    while ((batch[start]! & 0xc0) === 0x80) start++;
    tail = batch.subarray(start);
  } else {
    const bytes = retain - batch.length + 1;
    const buffer = Buffer.allocUnsafe(retain + 1);
    const fd = openSync(path, "r");
    try {
      let offset = 0;
      while (offset < bytes) {
        const count = readSync(fd, buffer, offset, bytes - offset, size - bytes + offset);
        if (!count) throw new StartupError("log-file-truncated", "日志文件在裁剪期间被截断");
        offset += count;
      }
    } finally {
      closeSync(fd);
    }
    batch.copy(buffer, bytes);
    const newline = buffer.subarray(0, bytes).indexOf(10);
    if (!batch.length && (newline < 0 || newline === bytes - 1)) {
      let start = 1;
      while ((buffer[start]! & 0xc0) === 0x80) start++;
      tail = buffer.subarray(start);
    } else {
      tail = buffer.subarray(newline < 0 ? bytes : newline + 1);
    }
  }
  writeFileSync(temporary, tail, { mode: 0o600 });
  renameSync(temporary, path);
}

export function startServiceLogs(
  root: string,
  startup = new StartupDiagnostics("offline"),
  context: DiagnosticContext = {},
) {
  const { zone } = startup.setContext(context);
  const directory = join(root, "logs");
  const temporary = join(root, ".aireq-log-write.tmp");
  const files = new Map<ServiceLogLevel, string>();
  const pending = new Map<ServiceLogLevel, string[]>();
  let timer: NodeJS.Timeout | undefined;
  let characters = 0;
  let lock: Database | undefined;

  let lastFlushFailure: string | undefined;

  try {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    // 仅借用 SQLite 的进程锁，不建表、不写业务库。进程退出后系统自动释放锁。
    lock = new Database(join(root, ".aireq-log-lock.sqlite"), { create: true });
    lock.exec("PRAGMA busy_timeout=250");
    lock
      .transaction(() => {
        for (const level of serviceLogLevels) {
          const path = serviceLogPath(root, level);
          files.set(level, path);
          closeSync(openSync(path, "a", 0o600));
          const size = statSync(path).size;
          if (size >= limit) replaceTail(path, temporary, size, Buffer.alloc(0));
        }
      })
      .immediate();
  } catch (error) {
    lock?.close();
    startup.write("log-init", error);
    return;
  }

  const append = lock.transaction(() => {
    for (const [level, lines] of pending) {
      const path = files.get(level)!;
      const batch = Buffer.from(lines.join(""));
      const size = statSync(path).size;
      if (size + batch.length < limit) appendFileSync(path, batch);
      else replaceTail(path, temporary, size, batch);
    }
  });

  function flush() {
    clearTimeout(timer);
    timer = undefined;
    if (!characters) return;
    try {
      append.immediate();
      lastFlushFailure = undefined;
    } catch (error) {
      // 持续故障每 500 ms 可触发一次；只保留状态变化，恢复后再次失败可重新记录。
      const key =
        error instanceof StartupError ? error.reason : JSON.stringify(diagnosticError(error));
      if (lastFlushFailure !== key) {
        lastFlushFailure = key;
        startup.write("log-flush", error);
      }
    } finally {
      pending.clear();
      characters = 0;
    }
  }

  setServiceLogWriter((level, prefix, args) => {
    const raw = format(`${prefix} [product:aireq]${zone ? ` [zone:${zone}]` : ""}`, ...args)
      .replaceAll("\r", "\\r")
      .replaceAll("\n", "\\n")
      .replaceAll("\t", "\\t");
    // Explicitly separate structured diagnostic fields from arbitrary human-readable messages.
    const details = args.at(-1);
    let metadata = "";
    if (details && typeof details === "object") {
      const fields = details as Record<string, unknown>;
      const { operation, stage, sequence } = fields;
      // doctor 不解析日志正文；保留结构化错误链，否则底层系统码和云龙退出码会在写入时丢失。
      const cause = fields.error && typeof fields.error === "object" ? fields.error as Record<string, unknown> : {};
      const cli = fields.cliError && typeof fields.cliError === "object" ? fields.cliError as Record<string, unknown> : {};
      const reason = fields.reason ?? cause.reason ?? cli.reason;
      const rawCode = fields.code ?? cause.code ?? cli.code ?? fields.status;
      const code = rawCode === undefined ? undefined : diagnosticError({ code: rawCode }).code;
      if (operation !== undefined || stage !== undefined || reason !== undefined || sequence !== undefined || code !== undefined) {
        metadata = serviceLogDiagnosticMarker + JSON.stringify({
          operation: typeof operation === "string" ? operation.slice(0, 80) : undefined,
          stage: typeof stage === "string" ? stage.slice(0, 80) : undefined,
          reason: typeof reason === "string" ? reason.slice(0, 80) : undefined,
          code,
          causeCode: cause.causeCode === undefined ? undefined : diagnosticError({ code: cause.causeCode }).code,
          causeReason: typeof cause.causeReason === "string" ? cause.causeReason.slice(0, 80) : undefined,
          exitCode: typeof fields.exitCode === "number" && Number.isSafeInteger(fields.exitCode) ? fields.exitCode : undefined,
          sequence: typeof sequence === "number" && Number.isSafeInteger(sequence) ? sequence : undefined,
        });
      }
    }
    const line = `${raw}${metadata}\n`;
    // 常规批次远小于上限；超长单条单独裁剪，避免截断同批次的其他记录。
    if (characters + line.length >= retain / 3) flush();
    const lines = pending.get(level);
    if (lines) lines.push(line);
    else pending.set(level, [line]);
    characters += line.length;
    if (characters >= 256 * 1024) flush();
    else timer ??= setTimeout(flush, 500).unref();
  });

  function stop() {
    process.off("exit", stop);
    setServiceLogWriter(undefined);
    flush();
    lock?.close();
  }
  process.once("exit", stop);
  return stop;
}
