import { randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { AIReqHandoffStatus, AIReqRequirementListSyncReceipt } from "@zcode/services/aireq";
import { createServiceLogger, diagnosticError } from "@zcode/services/logger";
import { businessRule } from "./errors.js";
import { createTransferPackage, packetFilename, transferContentDigest, transferPackageFilename } from "./file-exchange.js";
import {
  reconcileGreeneTransfer,
  submitGreeneTransfer,
  type GreeneTransferCheckpoint,
} from "./greene-transfer.js";
import type { ProductionStore } from "./production-store.js";
import type { RequirementListSnapshot, RequirementListTransfer } from "./requirement-list-transfer.js";

export const outgoingIntent = "outgoing-intent";
const outgoingCovered = "outgoing-covered";
export const outgoingStatus = "outgoing-status";
const sequenceKey = "outgoing-sequence";
const settledKeep = 5;
const recoveryGate = "outgoing-recovery";
const recoveryFloor = "outgoing-recovery-floor";
const receiptPrefix = "outgoing-receipt:";
const unresolvedPrefix = "outgoing-unresolved:";
const recoveryReason = "交接已暂停：请先核对恢复前的黄区与红区序号并设置下一编号。";
const logger = createServiceLogger("aireq.exchange");

type AttemptResult = Pick<AIReqRequirementListSyncReceipt, "status" | "reason">;
type Attempt = Omit<AIReqRequirementListSyncReceipt, "status"> & {
  status: AIReqRequirementListSyncReceipt["status"] | "pending";
};
interface StoredAttempt extends Attempt {
  file: string;
  digest?: string;
}
interface Unresolved {
  generation: number;
  digest?: string;
  checkpoint?: GreeneTransferCheckpoint;
}
interface CompanyTransfer {
  executable: string;
  logPath: string;
}

export function requireOutgoingRecoveryCleared(store: ProductionStore): void {
  if (store.get(recoveryGate) !== undefined) throw businessRule(recoveryReason);
}

export function readYellowHandoffStatus(store: Pick<ProductionStore, "get">): AIReqHandoffStatus {
  if (store.get(recoveryGate) !== undefined)
    return { zone: "yellow", status: "failed", reason: recoveryReason };
  const recent = store.get<AIReqHandoffStatus>(outgoingStatus);
  const floor = store.get<number>(recoveryFloor);
  // 新交接已触发或旧确认包低于恢复水位、尚未生成新回执时，不借用旧包的编号、时间和数量。
  if (floor !== undefined && (recent?.sequence ?? 0) <= floor && recent?.status === "confirmed")
    return { zone: "yellow", status: "pending" };
  if (recent && recent.status !== "confirmed") return recent;
  if ((store.get<number>(outgoingIntent) ?? 0) > (store.get<number>(outgoingCovered) ?? 0))
    return { zone: "yellow", status: "pending" };
  return recent ?? { zone: "yellow", status: "idle" };
}

export function hasOutgoingWork(store: ProductionStore): boolean {
  const { status } = readYellowHandoffStatus(store);
  return status !== "idle" && status !== "confirmed";
}

async function atomicPublish(directory: string, file: string, bytes: string, signal?: AbortSignal) {
  const staging = join(directory, randomUUID() + ".tmp");
  try {
    await writeFile(staging, bytes, { flag: "wx", mode: 0o600, flush: true, signal });
    signal?.throwIfAborted();
    // The persisted allocator never reuses a name for a different packet.
    await rename(staging, join(directory, file));
  } catch (error) {
    try {
      await rm(staging, { force: true });
    } catch (cleanupError) {
      logger.warn(undefined, "Transfer staging cleanup failed", {
        operation: "send", stage: "cleanup", error: diagnosticError(cleanupError),
      });
    }
    throw error;
  }
}

interface TransferRoute {
  stage: "submit" | "publish-inbox";
  uncertainOnError: boolean;
  submit(
    file: string,
    bytes: string,
    signal: AbortSignal | undefined,
    onCheckpoint: (checkpoint: GreeneTransferCheckpoint) => void,
  ): Promise<AttemptResult>;
  reconcile(
    file: string,
    checkpoint: GreeneTransferCheckpoint | undefined,
    reason: string | undefined,
    signal?: AbortSignal,
  ): Promise<AttemptResult>;
}

const unknownSubmission = "交接工具提交结果无法核实。";

function transferRoute(outbox: string, exchange: string, company?: CompanyTransfer | null): TransferRoute {
  if (company === undefined) {
    return {
      stage: "publish-inbox",
      uncertainOnError: false,
      async submit(file, bytes, signal) {
        await atomicPublish(exchange, file, bytes, signal);
        return { status: "confirmed" };
      },
      async reconcile(file) {
        try {
          const bytes = await readFile(join(exchange, file));
          const sent = await readFile(join(outbox, file));
          if (bytes.equals(sent)) return { status: "confirmed" };
        } catch {
          // 文件已清理或暂时不可读时，也不能认定原包已送达或失败。
        }
        return { status: "unknown", reason: "无法核实收件目录中的原交接包。" };
      },
    };
  }

  // 公司工具不可用仍属公司通道，收件目录里的文件不能作为提交证据。
  if (company === null) {
    return {
      stage: "submit",
      uncertainOnError: false,
      async submit() {
        return { status: "failed", reason: "公司单向传输工具仅在 Windows 环境可用。" };
      },
      async reconcile(_file, _checkpoint, reason) {
        return { status: "unknown", reason: reason ?? unknownSubmission };
      },
    };
  }

  return {
    stage: "submit",
    uncertainOnError: true,
    submit(file, _bytes, signal, onCheckpoint) {
      return submitGreeneTransfer({ ...company, file: join(outbox, file), signal, onCheckpoint });
    },
    async reconcile(file, checkpoint, reason, signal) {
      if (!checkpoint) return { status: "unknown", reason: reason ?? unknownSubmission };
      return reconcileGreeneTransfer({ logPath: company.logPath, file: join(outbox, file), checkpoint, signal });
    },
  };
}

/** Owns immutable numbered packages and their independent evidence. The caller serializes full sends. */
export function fileTransfer(store: ProductionStore, company?: CompanyTransfer | null): RequirementListTransfer {
  const outbox = join(store.root, "handoff-outgoing");
  const route = transferRoute(outbox, store.exchange, company);

  function saveReceipt(receipt: Attempt, file: string, digest?: string): void {
    // 摘要归属本编号的回执，迟到的旧包确认不能改变最新包的去重依据。
    store.set(receiptPrefix + receipt.sequence, { ...receipt, file, digest } satisfies StoredAttempt);
    const recent = store.get<AIReqHandoffStatus>(outgoingStatus);
    if (recent?.sequence === receipt.sequence || receipt.status === "pending")
      store.set(outgoingStatus, { zone: "yellow", ...receipt });
  }

  function cover(generation: number): boolean {
    if (generation <= (store.get<number>(outgoingCovered) ?? 0)) return false;
    store.set(outgoingCovered, generation);
    return true;
  }

  function settle(
    receipt: Attempt,
    file: string,
    { generation, digest, checkpoint }: Unresolved,
    result: AttemptResult,
  ) {
    const settled: AIReqRequirementListSyncReceipt = {
      ...receipt,
      reason: result.reason,
      status: result.status,
      updatedAt: Date.now(),
    };
    store.db.transaction(() => {
      saveReceipt(settled, file, result.status === "confirmed" ? digest : undefined);
      // 公司日志永久缺少取证起点时只保留未知回执；家庭目录仍可按原件逐字节恢复。
      if (result.status !== "submitted" &&
          (result.status !== "unknown" || (company !== undefined && !checkpoint)))
        store.db.query("DELETE FROM records WHERE name=?").run(unresolvedPrefix + receipt.sequence);
      if (result.status === "confirmed") cover(generation);
    })();
    return settled;
  }

  function counts(snapshot: RequirementListSnapshot) {
    let count = 0;
    let documentCount = 0;
    for (const { requirements } of snapshot.projects) {
      count += requirements.length;
      for (const { requirementsMarkdown } of requirements)
        if (requirementsMarkdown !== undefined) documentCount++;
    }
    return { projectCount: snapshot.projects.length, count, documentCount };
  }

  async function pruneSettled() {
    // 历史回执永久保留，只检查仍在磁盘上的文件；待恢复包不占最近五份的名额。
    const settled: { sequence: number; file: string }[] = [];
    try {
      for (const file of await readdir(outbox)) {
        const match = packetFilename.exec(file);
        if (!match) continue;
        const sequence = Number(match[1]);
        const receipt = store.get<StoredAttempt>(receiptPrefix + match[1]);
        if (receipt?.file !== file || receipt.status === "pending" || receipt.status === "submitted" ||
            store.get(unresolvedPrefix + sequence) !== undefined) continue;
        settled.push({ sequence, file });
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT")
        logger.warn(undefined, "Transfer retention scan failed", {
          operation: "retention", stage: "scan", error: diagnosticError(error),
        });
      return;
    }
    settled.sort((a, b) => b.sequence - a.sequence);
    for (const { sequence, file } of settled.slice(settledKeep)) {
      try {
        await rm(join(outbox, file), { force: true });
      } catch (error) {
        logger.warn(undefined, "Transfer retention cleanup failed", {
          operation: "retention", stage: "delete", sequence, error: diagnosticError(error),
        });
      }
    }
  }

  async function recover(signal?: AbortSignal, changed?: (status: Attempt["status"]) => void): Promise<void> {
    const floor = store.get<number>(recoveryFloor) ?? 0;
    let released = false;
    for (const [key, unresolved] of store.entries<Unresolved>(unresolvedPrefix)) {
      signal?.throwIfAborted();
      const sequence = Number(key);
      if (sequence <= floor) {
        // Restoring an older generation requires a new number. Previous external writes are never replayed.
        store.db.query("DELETE FROM records WHERE name=?").run(unresolvedPrefix + key);
        released = true;
        continue;
      }
      const { file, ...receipt } = store.get<StoredAttempt>(receiptPrefix + key)!;
      const result: AttemptResult = receipt.status === "pending"
        ? { status: "failed", reason: "服务在提交交接前中断。" }
        : await route.reconcile(file, unresolved.checkpoint, receipt.reason, signal);
      signal?.throwIfAborted();
      if (result.status === receipt.status && result.reason === receipt.reason) {
        // 升级前遗留的同类未知包也应解除保留，回执时间和原因不变。
        if (result.status === "unknown" && company !== undefined && !unresolved.checkpoint) {
          store.db.query("DELETE FROM records WHERE name=?").run(unresolvedPrefix + key);
          released = true;
        }
        continue;
      }
      const settled = settle(receipt, file, unresolved, result);
      released = true;
      logger.info(undefined, "Transfer evidence recovered", {
        operation: "send", stage: settled.status, sequence, reason: settled.reason,
      });
      changed?.(settled.status);
    }
    if (released) await pruneSettled();
  }

  return {
    async publish(snapshot, { source = "manual", generation = 0, signal, changed } = {}) {
      if (store.zone !== "yellow") throw businessRule("只允许黄区向红区发送交接包。");
      requireOutgoingRecoveryCleared(store);
      await recover(signal, changed);
      signal?.throwIfAborted();
      requireOutgoingRecoveryCleared(store);
      const digest = transferContentDigest(snapshot);
      // 手动探测期间定版的正文可能已经随手动包发出。以完整内容和最新有效回执判重，
      // 仅结清本次自动读取前的意图，不能把传输期间的更新也算进来。
      if (source === "automatic") {
        const last = store.get<number>(sequenceKey) ?? 0;
        const receipt = last > (store.get<number>(recoveryFloor) ?? 0)
          ? store.get<StoredAttempt>(receiptPrefix + last) : undefined;
        if (receipt?.status === "confirmed" && receipt.digest === digest) {
          if (cover(generation)) changed?.("confirmed");
          logger.debug(undefined, "Transfer content unchanged; automatic send skipped", {
            operation: "send", stage: "unchanged", sequence: last,
          });
          return {
            status: "confirmed",
            sequence: last,
            ...counts(snapshot),
            updatedAt: receipt.updatedAt,
          };
        }
      }
      const sequence = (store.get<number>(sequenceKey) ?? 0) + 1;
      const packet = createTransferPackage(snapshot, sequence, source);
      const { projectCount, count, documentCount } = counts(snapshot);
      const file = transferPackageFilename(packet);
      const unresolved: Unresolved = { generation, digest };
      const pending = { status: "pending", sequence, projectCount, count, documentCount, updatedAt: Date.now() } as const;
      store.db.transaction(() => {
        store.set(sequenceKey, sequence);
        store.set(unresolvedPrefix + sequence, unresolved);
        saveReceipt(pending, file);
      })();
      changed?.("pending");
      let stage = "write-outbox";
      let submitted = false;
      let result: AttemptResult;
      try {
        const bytes = JSON.stringify(packet);
        await mkdir(outbox, { recursive: true });
        await atomicPublish(outbox, file, bytes, signal);
        stage = "submit";
        signal?.throwIfAborted();
        requireOutgoingRecoveryCleared(store);
        store.db.transaction(() => saveReceipt({ ...pending, status: "submitted", updatedAt: Date.now() }, file))();
        submitted = true;
        changed?.("submitted");
        stage = route.stage;
        result = await route.submit(file, bytes, signal, (checkpoint) => {
          requireOutgoingRecoveryCleared(store);
          store.set(unresolvedPrefix + sequence, { ...unresolved, checkpoint });
          unresolved.checkpoint = checkpoint;
        });
      } catch (error) {
        logger.warn(undefined, "Transfer package send failed", {
          operation: "send", source, sequence, stage, error: diagnosticError(error),
        });
        result = submitted && route.uncertainOnError
          ? { status: "unknown", reason: unknownSubmission }
          : { status: "failed", reason: signal?.aborted ? "交接已中断。" : "无法写入交接包。" };
      }
      const receipt = settle(pending, file, unresolved, result);
      await pruneSettled();
      const fields = { operation: "send", source, sequence, stage: receipt.status, reason: receipt.reason };
      if (receipt.status === "confirmed") logger.info(undefined, "Transfer package sent", fields);
      else logger.warn(undefined, "Transfer package not confirmed", fields);
      changed?.(receipt.status);
      return receipt;
    },
  };
}
