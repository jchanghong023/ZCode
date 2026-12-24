import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { statSync, type BigIntStats } from "node:fs";
import { open, stat, type FileHandle } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import { setTimeout } from "node:timers/promises";

type TransferResult = { status: "confirmed" | "unknown" | "failed"; reason?: string };

const greeneTransferExecutable = "C:\\Program Files (x86)\\GreeneTransClient\\GreeneTransClientTool.exe";

/**
 * 公司黄区固定使用 GreeneTransClient 的 Windows 标准安装位置，不提供路径配置；
 * 非 Windows 使用环境没有这条单向通道，返回 null 让发送明确失败。
 */
export function companyTransferClient(): { executable: string; logPath: string } | null {
  if (process.platform !== "win32") return null;
  const roaming = process.env["APPDATA"]?.trim() || join(homedir(), "AppData", "Roaming");
  return { executable: greeneTransferExecutable, logPath: join(roaming, "GreeneTrans", "log.txt") };
}

export type GreeneTransferCheckpoint = {
  version: 1;
  filename: string;
  offset: number;
  logDevice: string;
  logInode: string;
  logBirthNs: string;
  prefixSha256: string;
};

const observationMs = 30_000;
const pollMs = 100;
const logLimit = 8 * 1024 * 1024;
const witnessSize = 4096;
const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
// 现场日志每条记录前有“日期 时间 进程号 会话号”前缀，例如
// “2026-12-21 12:01:19 7904 1 命令: STOR <文件名>”。前缀里的进程号与会话号用于归属同一连接内的命令与响应。
const recordPattern = /^(?:(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}) (\d+) (\d+) )?(命令|响应|状态|追踪|错误): ?(.*)$/;

// 每个连接的“进程号:会话号”各自记账：并发传输的命令与响应互不借用，也不互相判为交错。
type Session = {
  pending: boolean;
  abortReplyPending: boolean;
  targetPending: boolean;
  ambiguous: boolean;
  baselineBusy?: boolean;
  // 多行响应（如 FEAT 的 211-...）的续行不属于任何文件回执，须整体跳过。
  multiline: string | undefined;
};

class Transcript {
  readonly #sessions = new Map<string | undefined, Session>();
  result: TransferResult | undefined;
  historyContainsTarget = false;
  #unattributed = false;
  #target?: Session;

  constructor(private readonly name: string) {}

  // 共享日志中的带标识会话只影响自己的回执；无标识的冲突仍不能安全归属。
  get ambiguity() {
    if (this.#target?.baselineBusy) return "ambiguous-log-baseline";
    if (this.#unattributed || this.#target?.ambiguous || this.#sessions.get(undefined)?.ambiguous)
      return "ambiguous-log-receipt";
    return undefined;
  }

  finishBaseline() {
    for (const [key, state] of this.#sessions) {
      state.baselineBusy = state.pending || state.abortReplyPending || state.ambiguous || !!state.multiline;
      if (key === undefined && state.baselineBusy) this.#unattributed = true;
    }
    return this.#unattributed;
  }

  read(text: string, historical: boolean) {
    for (const line of text.split(/\r?\n/)) {
      if (!line) continue;
      const record = recordPattern.exec(line);
      if (!record) {
        let busy = false;
        for (const session of this.#sessions.values()) {
          if (session.pending) {
            busy = true;
            break;
          }
        }
        if (busy || /命令:|响应:/.test(line)) this.#unattributed = true;
        continue;
      }
      const [, , pid, session, kind, message = ""] = record;
      const state = this.#state(pid === undefined ? undefined : `${pid}:${session}`);
      // 状态、追踪、错误记录不携带 FTP 回执；只有状态行插入同一会话未完成的命令时才算交错。
      if (kind !== "命令" && kind !== "响应") {
        if (kind === "状态" && state.pending) state.ambiguous = true;
        continue;
      }
      if (kind === "响应" && state.multiline !== undefined) {
        if (message.startsWith(`${state.multiline} `)) state.multiline = undefined;
        continue;
      }
      if (kind === "命令") {
        const command = /^(\S+)(?: (.+))?$/.exec(message);
        if (!command) {
          if (state.pending) state.ambiguous = true;
          continue;
        }
        const target = command[1] === "STOR" && command[2] === this.name;
        if (historical && target) this.historyContainsTarget = true;
        if (state.pending || state.abortReplyPending || state.multiline !== undefined) state.ambiguous = true;
        if (target) {
          if (this.#target) this.#unattributed = true;
          this.#target = state;
        }
        state.targetPending = target;
        state.pending = true;
        continue;
      }
      const multiline = /^([1-5]\d{2})-/.exec(message);
      if (multiline) {
        state.multiline = multiline[1];
        state.pending = false;
        state.targetPending = false;
        continue;
      }
      const response = /^([1-5]\d{2})(?: .*)?$/.exec(message);
      if (!response) {
        if (state.pending) state.ambiguous = true;
        continue;
      }
      const code = Number(response[1]);
      if (code < 200) continue;
      if (!state.pending) {
        if (code === 226) state.abortReplyPending = false;
        continue;
      }
      // FTP 426 后还可能跟一个完成中止操作的 226；它不属于新文件。
      if (code === 426 && !state.targetPending) state.abortReplyPending = true;
      if (!historical && state.targetPending) {
        this.result = message === "226 Transfer complete."
          ? { status: "confirmed" }
          : code >= 400
            ? { status: "failed", reason: `ftp-${code}` }
            : { status: "unknown", reason: "unrecognized-receipt" };
      }
      state.pending = false;
      state.targetPending = false;
    }
  }

  #state(key: string | undefined) {
    let state = this.#sessions.get(key);
    if (!state) {
      state = { pending: false, abortReplyPending: false, targetPending: false, ambiguous: false, multiline: undefined };
      this.#sessions.set(key, state);
    }
    return state;
  }
}

function sameFile(left: BigIntStats, right: BigIntStats) {
  return left.dev === right.dev && left.ino === right.ino && left.birthtimeNs === right.birthtimeNs;
}

async function readAt(handle: FileHandle, offset: number, size: number) {
  const bytes = Buffer.allocUnsafe(size);
  let count = 0;
  while (count < size) {
    const { bytesRead } = await handle.read(bytes, count, size - count, offset + count);
    if (!bytesRead) return undefined;
    count += bytesRead;
  }
  return bytes;
}

class LogWindow {
  #cursor = 0;
  #sampledEnd = 0;
  #witness = Buffer.alloc(0);
  #modified: bigint;
  #prefixSha256: string | undefined;

  constructor(
    private readonly path: string,
    private readonly handle: FileHandle,
    private readonly start: BigIntStats,
    private readonly transcript: Transcript,
  ) {
    this.#modified = start.mtimeNs;
  }

  // 检查历史扫描完成到启动之间没有先写入的尾部；检查与 spawn 之间不让出事件循环。
  atSubmitBoundary() {
    const current = statSync(this.path, { bigint: true });
    return this.#continuous(current)
      && current.size === BigInt(this.#sampledEnd)
      && current.mtimeNs === this.#modified;
  }

  checkpoint(filename: string): GreeneTransferCheckpoint {
    return {
      version: 1,
      filename,
      offset: this.#sampledEnd,
      logDevice: String(this.start.dev),
      logInode: String(this.start.ino),
      logBirthNs: String(this.start.birthtimeNs),
      prefixSha256: this.#prefixSha256 ?? createHash("sha256").digest("hex"),
    };
  }

  async restore(checkpoint: GreeneTransferCheckpoint) {
    const { offset, logDevice, logInode, logBirthNs, prefixSha256 } = checkpoint;
    if (logDevice !== String(this.start.dev) || logInode !== String(this.start.ino)
      || logBirthNs !== String(this.start.birthtimeNs) || this.start.size < BigInt(offset)) return false;
    const bytes = await readAt(this.handle, 0, offset);
    if (!bytes || createHash("sha256").update(bytes).digest("hex") !== prefixSha256) return false;
    // 恢复时也要重建提交前的会话状态，不能把旧命令的响应认作新包回执。
    this.transcript.read(utf8.decode(bytes), true);
    if (this.transcript.finishBaseline() || this.transcript.historyContainsTarget) return false;
    this.#cursor = offset;
    this.#sampledEnd = offset;
    this.#witness = Buffer.from(bytes.subarray(-witnessSize));
    return true;
  }

  async read(historical: boolean, captureCheckpoint = false): Promise<string | undefined> {
    const before = await stat(this.path, { bigint: true });
    if (!this.#continuous(before) || (historical && before.size < this.start.size)) return "log-discontinuity";
    if (before.size > BigInt(logLimit)) return "log-size-limit";
    const size = Number(before.size);
    if (!await this.#matchesWitness()) return "log-discontinuity";
    if (size === this.#sampledEnd) return before.mtimeNs === this.#modified ? undefined : "log-discontinuity";

    const bytes = await readAt(this.handle, this.#cursor, size - this.#cursor);
    if (!bytes || !await this.#matchesWitness()) return "log-discontinuity";
    const witness = await readAt(this.handle, Math.max(0, size - witnessSize), Math.min(size, witnessSize));
    const after = await stat(this.path, { bigint: true });
    if (!witness || after.size < before.size || !this.#continuous(after)
      || (after.size === before.size && after.mtimeNs !== before.mtimeNs)) return "log-discontinuity";
    const overlap = Math.min(witness.length, bytes.length);
    if (!witness.subarray(-overlap).equals(bytes.subarray(-overlap))) {
      return "log-discontinuity";
    }

    const complete = bytes.lastIndexOf(0x0a) + 1;
    if (historical && complete !== bytes.length) return "incomplete-log-baseline";
    if (complete) {
      let text = utf8.decode(bytes.subarray(0, complete));
      if (historical) text = text.replace(/^\uFEFF/, "");
      this.transcript.read(text, historical);
    }
    this.#cursor += complete;
    this.#sampledEnd = size;
    this.#witness = witness;
    this.#modified = before.mtimeNs;
    if (captureCheckpoint) this.#prefixSha256 = createHash("sha256").update(bytes).digest("hex");
    return undefined;
  }

  #continuous(info: BigIntStats) {
    return info.isFile() && sameFile(this.start, info) && info.size >= BigInt(this.#sampledEnd);
  }

  async #matchesWitness() {
    const size = this.#witness.length;
    if (!size) return true;
    const current = await readAt(this.handle, this.#sampledEnd - size, size);
    return current?.equals(this.#witness) === true;
  }
}

/** file is the caller's immutable, never-reused handoff path; its basename is the receipt key. */
export async function submitGreeneTransfer({ executable, logPath, file, signal, onCheckpoint }: {
  executable: string;
  logPath: string;
  file: string;
  signal?: AbortSignal;
  onCheckpoint?: (checkpoint: GreeneTransferCheckpoint) => void | Promise<void>;
}): Promise<TransferResult> {
  if (signal?.aborted) return { status: "failed", reason: "cancelled-before-submit" };
  const path = resolve(file);
  const filename = basename(path);
  const transcript = new Transcript(filename);
  let handle: FileHandle | undefined;
  try {
    let window: LogWindow | undefined;
    let evidenceLoss: string | undefined;
    try {
      handle = await open(logPath, "r");
      const start = await handle.stat({ bigint: true });
      window = new LogWindow(logPath, handle, start, transcript);
      evidenceLoss = await window.read(true, onCheckpoint !== undefined);
      if (transcript.historyContainsTarget) return { status: "unknown", reason: "filename-already-in-log" };
      if (!evidenceLoss && transcript.finishBaseline()) evidenceLoss = "ambiguous-log-baseline";
    } catch {
      evidenceLoss = "log-baseline-unavailable";
    }
    if (signal?.aborted) return { status: "failed", reason: "cancelled-before-submit" };

    if (window && !evidenceLoss) {
      if (onCheckpoint) {
        try {
          await onCheckpoint(window.checkpoint(filename));
        } catch {
          return { status: "failed", reason: "checkpoint-save-failed" };
        }
        if (signal?.aborted) return { status: "failed", reason: "cancelled-before-submit" };
      }
      try {
        if (!window.atSubmitBoundary()) evidenceLoss = "log-baseline-moved";
      } catch {
        evidenceLoss = "log-baseline-unavailable";
      }
      if (onCheckpoint && evidenceLoss) {
        // 已留存的检查点不能跨越提交前已发生的改写或追加。
        return { status: "failed", reason: evidenceLoss };
      }
    }

    // -h 只静默启动器，不表示后台传输完成。
    let child;
    try {
      child = spawn(executable, ["-r", path, "-h"], { shell: false, windowsHide: true, stdio: "ignore" });
    } catch {
      return { status: "failed", reason: "tool-start-failed" };
    }
    const processState: { started: boolean; error: boolean; exit?: number | null } = { started: false, error: false };
    child.once("spawn", () => { processState.started = true; });
    child.once("error", () => { processState.error = true; });
    child.once("exit", (code) => { processState.exit = code; });
    child.unref();

    const deadline = performance.now() + observationMs;
    for (;;) {
      if (processState.error) {
        return processState.started
          ? { status: "unknown", reason: "tool-process-error" }
          : { status: "failed", reason: "tool-start-failed" };
      }
      if (signal?.aborted) return { status: "unknown", reason: "cancelled-after-submit" };
      if (processState.exit !== undefined && processState.exit !== 0) {
        // 没有经确认的退出码语义：已启动的进程可能已把请求交给后台。
        return { status: "unknown", reason: "tool-exit-unconfirmed" };
      }
      if (window && !evidenceLoss) {
        try {
          evidenceLoss = await window.read(false);
        } catch {
          evidenceLoss = "log-unreadable";
        }
        if (signal?.aborted) return { status: "unknown", reason: "cancelled-after-submit" };
        evidenceLoss ??= transcript.ambiguity;
      }
      if (processState.started && evidenceLoss) return { status: "unknown", reason: evidenceLoss };
      if (processState.exit === 0 && transcript.result) return transcript.result;
      const remaining = deadline - performance.now();
      if (remaining <= 0) return { status: "unknown", reason: "receipt-timeout" };
      await setTimeout(Math.min(pollMs, remaining), undefined, { signal }).catch((error: unknown) => {
        if (!signal?.aborted) throw error;
      });
    }
  } finally {
    await handle?.close();
  }
}

/** Read evidence for the original file without running the tool or waiting for new log writes. */
export async function reconcileGreeneTransfer({ logPath, file, checkpoint, signal }: {
  logPath: string;
  file: string;
  checkpoint: GreeneTransferCheckpoint;
  signal?: AbortSignal;
}): Promise<TransferResult> {
  if (signal?.aborted) return { status: "unknown", reason: "reconciliation-cancelled" };
  const filename = basename(resolve(file));
  if (checkpoint.version !== 1 || checkpoint.filename !== filename || !Number.isInteger(checkpoint.offset)
    || checkpoint.offset < 0 || checkpoint.offset > logLimit) {
    return { status: "unknown", reason: "invalid-checkpoint" };
  }
  let handle: FileHandle | undefined;
  try {
    handle = await open(logPath, "r");
    const transcript = new Transcript(filename);
    const window = new LogWindow(logPath, handle, await handle.stat({ bigint: true }), transcript);
    if (!await window.restore(checkpoint)) return { status: "unknown", reason: "log-discontinuity" };
    const evidenceLoss = await window.read(false);
    if (signal?.aborted) return { status: "unknown", reason: "reconciliation-cancelled" };
    if (evidenceLoss) return { status: "unknown", reason: evidenceLoss };
    if (transcript.ambiguity) return { status: "unknown", reason: transcript.ambiguity };
    return transcript.result ?? { status: "unknown", reason: "receipt-missing" };
  } catch {
    return { status: "unknown", reason: "log-unreadable" };
  } finally {
    await handle?.close();
  }
}
