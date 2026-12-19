import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { rename, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { createServiceLogger, diagnosticError } from "@zcode/services/logger";
import {
  cloudProjectSchema,
  cloudRequirementSchema,
  type CloudDragonRequirement,
} from "./clouddragon.js";
import { digestValue } from "./content-digest.js";
import { businessRule } from "./errors.js";
import type { ProductionStore } from "./production-store.js";
import type {
  RequirementListSnapshot,
  RequirementListTransfer,
} from "./requirement-list-transfer.js";

export const transferFilename = "aireq-transfer.json";
const acceptedTransferFilename = "aireq-transfer-accepted.json";
const pendingTransferFilename = "aireq-transfer-pending.json";

export type TransferSource = "manual" | "automatic";
const transferSource = new AsyncLocalStorage<TransferSource>();
export function withTransferSource<T>(source: TransferSource, run: () => T): T {
  return transferSource.run(source, run);
}

const logger = createServiceLogger("aireq.exchange");

function transferValidationFailure(
  source: TransferSource,
  location: "incoming" | "accepted" | "pending",
  stage: "parse" | "validate",
  reason:
    | "invalid-json"
    | "invalid-envelope"
    | "digest-mismatch"
    | "sequence-conflict"
    | "duplicate-project-or-requirement",
  message: string,
  sequence?: number,
): never {
  logger.warn(undefined, "Transfer package rejected", {
    operation: "receive", source, location, stage, sequence, reason,
  });
  throw businessRule(message);
}

const requirement = z.strictObject({
  source: cloudRequirementSchema.refine(
    (ir) => !Object.hasOwn(ir, "comments"),
    "交接包不能包含云龙评论。",
  ),
  domainName: z.string().optional(),
  markdown: z.string().optional(),
  irDocument: z
    .strictObject({
      version: z.number().int().positive().optional(),
      lastConfirmedVersion: z.number().int().positive().optional(),
      updatedAt: z.iso.datetime().optional(),
    })
    .optional(),
});
const payload = z.strictObject({
  format: z.union([z.literal(1), z.literal(2)]),
  sequence: z.number().int().positive().safe(),
  projects: z.array(cloudProjectSchema.extend({ requirements: z.array(requirement) }).strict()),
});
const envelope = z.strictObject({ digest: z.string().regex(/^[\da-f]{64}$/), data: payload });
const pendingEnvelope = envelope.extend({ sourceDigest: envelope.shape.digest });
const acceptedEnvelope = pendingEnvelope.partial({ sourceDigest: true });
export type TransferPackage = z.infer<typeof envelope>;
export type PendingTransfer = z.infer<typeof pendingEnvelope>;
export type AcceptedTransfer = z.infer<typeof acceptedEnvelope>;

export interface ReceivedCatalogue {
  sequence: number;
  digest: string;
  projects: {
    id: string;
    name: string;
    requirements: { source: CloudDragonRequirement; domainName?: string }[];
  }[];
}

export function catalogueFromTransfer({
  data,
  digest,
  sourceDigest,
}: AcceptedTransfer): ReceivedCatalogue {
  return {
    sequence: data.sequence,
    digest: sourceDigest ?? digest,
    projects: data.projects.map((project) => ({
      ...project,
      requirements: project.requirements.map(({ source, domainName }) => ({ source, domainName })),
    })),
  };
}

type AcceptedRequirement = TransferPackage["data"]["projects"][number]["requirements"][number];

/** 只有格式 2 且版本与最近定版一致的正文才有定版依据；旧包和草稿只能更新目录。 */
export function confirmedRequirementBody(
  item: AcceptedRequirement,
  format: number,
): { markdown: string; irDocument: NonNullable<AcceptedRequirement["irDocument"]>; version: number } | undefined {
  if (format !== 2 || item.markdown === undefined) return;
  const activity = item.irDocument;
  if (!activity || activity.version === undefined || activity.version < 1)
    return;
  if (activity.lastConfirmedVersion !== activity.version) return;
  return { markdown: item.markdown, irDocument: activity, version: activity.version };
}

function mergeAcceptedMarkdown(
  packet: TransferPackage,
  previous: TransferPackage | undefined,
): PendingTransfer {
  if (!previous) return { ...packet, sourceDigest: packet.digest };
  const previousByIr = new Map<string, AcceptedRequirement>();
  for (const project of previous.data.projects) {
    for (const item of project.requirements)
      previousByIr.set(`${project.id}\u0000${item.source.businessNo}`, item);
  }
  let carriedBody = false;
  const data = {
    ...packet.data,
    projects: packet.data.projects.map((project) => ({
      ...project,
      requirements: project.requirements.map((item) => {
        // 正文与来源信息属于同一次保存，只有未附正文时才一起沿用。
        if (item.markdown !== undefined) return item;
        const carried = previousByIr.get(`${project.id}\u0000${item.source.businessNo}`);
        if (carried?.markdown === undefined) return item;
        carriedBody = true;
        return { ...item, markdown: carried.markdown, irDocument: carried.irDocument };
      }),
    })),
  };
  return carriedBody
    ? { data, digest: digestValue(data), sourceDigest: packet.digest }
    : { ...packet, sourceDigest: packet.digest };
}

function readTransfer<T extends TransferPackage>(
  path: string,
  schema: z.ZodType<T>,
  location: "incoming" | "accepted" | "pending",
  source: TransferSource,
): T | undefined {
  const incoming = location === "incoming";
  let bytes: string;
  try {
    bytes = readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    logger.warn(undefined, "Transfer package unreadable", {
      operation: "receive", source, location, stage: "read", error: diagnosticError(error),
    });
    throw businessRule(
      incoming ? "无法读取红区收件目录中的交接包。" : "无法读取红区已接纳的交接正文。",
    );
  }

  const formatMessage = incoming ? "交接包数据格式无效。" : "已接纳交接正文的数据格式无效。";
  let parsed: unknown;
  try {
    parsed = JSON.parse(bytes);
  } catch {
    return transferValidationFailure(source, location, "parse", "invalid-json", formatMessage);
  }
  const result = schema.safeParse(parsed);
  if (!result.success) {
    const candidate = (parsed as { data?: { sequence?: unknown } } | null)?.data?.sequence;
    const sequence = typeof candidate === "number" && candidate > 0 && Number.isSafeInteger(candidate)
      ? candidate
      : undefined;
    return transferValidationFailure(source, location, "validate", "invalid-envelope", formatMessage, sequence);
  }
  const packet = result.data;
  if (digestValue(packet.data) !== packet.digest)
    transferValidationFailure(
      source, location, "validate", "digest-mismatch",
      incoming ? "交接包完整性校验失败。" : "已接纳交接正文完整性校验失败。",
      packet.data.sequence,
    );
  return packet;
}

export function readAcceptedTransfer(store: ProductionStore, source: TransferSource): AcceptedTransfer | undefined {
  return readTransfer(join(store.root, acceptedTransferFilename), acceptedEnvelope, "accepted", source);
}

export function readPendingTransfer(store: ProductionStore, source: TransferSource): PendingTransfer | undefined {
  return readTransfer(join(store.root, pendingTransferFilename), pendingEnvelope, "pending", source);
}

export function stageTransfer(
  store: ProductionStore,
  packet: TransferPackage,
  previous: TransferPackage | undefined,
  source: TransferSource,
): PendingTransfer {
  const { sequence } = packet.data;
  const staging = join(store.root, randomUUID() + ".tmp");
  let stage = "merge-pending";
  try {
    const pending = mergeAcceptedMarkdown(packet, previous);
    stage = "write-pending";
    writeFileSync(staging, JSON.stringify(pending), { flag: "wx", mode: 0o600, flush: true });
    stage = "rename-pending";
    renameSync(staging, join(store.root, pendingTransferFilename));
    return pending;
  } catch (error) {
    logger.warn(undefined, "Transfer package could not be staged", {
      operation: "receive", source, stage, sequence, error: diagnosticError(error),
    });
    if (stage !== "merge-pending") {
      try {
        rmSync(staging, { force: true });
      } catch (cleanupError) {
        logger.warn(undefined, "Transfer staging cleanup failed", {
          operation: "receive", source, sequence, stage: "cleanup", error: diagnosticError(cleanupError),
        });
        throw cleanupError;
      }
    }
    throw error;
  }
}

export function promotePendingTransfer(store: ProductionStore): void {
  renameSync(join(store.root, pendingTransferFilename), join(store.root, acceptedTransferFilename));
}

function checkedPayload(snapshot: RequirementListSnapshot, sequence: number) {
  const data = payload.parse({
    format: 2,
    sequence,
    projects: snapshot.projects.map((project) => ({
      id: project.projectId,
      name: project.projectName,
      requirements: project.requirements.map((item) => {
        const { comments: _comments, ...source } = item.source;
        return {
          source,
          domainName: item.domainName,
          markdown: item.requirementsMarkdown,
          irDocument: item.irDocument,
        };
      }),
    })),
  });
  return { data, digest: digestValue(data) };
}

export function fileTransfer(store: ProductionStore): RequirementListTransfer {
  return {
    async publish(snapshot) {
      const source = transferSource.getStore() ?? "manual";
      let stage = "validate";
      let sequence: number | undefined;
      try {
        if (store.zone !== "yellow") throw businessRule("只允许黄区向红区发送交接包。");
        stage = "allocate-sequence";
        sequence = (store.get<number>("outgoing-sequence") ?? 0) + 1;
        stage = "validate";
        const packet = checkedPayload(snapshot, sequence);
        // 序号先落库，进程在更名后中断也不会为新内容复用已经发布的序号。
        stage = "persist-sequence";
        store.set("outgoing-sequence", sequence);
        const staging = join(store.exchange, randomUUID() + ".tmp");
        let writeError: unknown;
        try {
          stage = "write";
          await writeFile(staging, JSON.stringify(packet), { flag: "wx", flush: true });
          stage = "rename";
          await rename(staging, join(store.exchange, transferFilename));
        } catch (error) {
          writeError = error;
          throw error;
        } finally {
          await unlink(staging).catch((error: NodeJS.ErrnoException) => {
            if (error.code === "ENOENT") return;
            // 清理也失败时，不能让它覆盖日志中的原始写入或更名故障。
            if (writeError !== undefined) {
              logger.warn(undefined, "Transfer file write failed", {
                operation: "send", source, sequence, stage, error: diagnosticError(writeError),
              });
            }
            stage = "cleanup";
            throw error;
          });
        }
        logger.info(undefined, "Transfer package sent", {
          operation: "send", source, sequence, stage: "published",
        });
        let count = 0;
        let documentCount = 0;
        for (const project of packet.data.projects) {
          count += project.requirements.length;
          for (const item of project.requirements) {
            if (item.markdown !== undefined) documentCount++;
          }
        }
        return { status: "completed", projectCount: packet.data.projects.length, count, documentCount };
      } catch (error) {
        logger.warn(undefined, "Transfer package send failed", {
          operation: "send", source, sequence, stage, error: diagnosticError(error),
        });
        throw error;
      }
    },
  };
}

/** A package is only a candidate until its metadata and imports commit together in the red workflow. */
export function readNewTransfer(
  store: ProductionStore,
  current: ReceivedCatalogue | undefined,
  source: TransferSource,
): TransferPackage | undefined {
  const packet = readTransfer(join(store.exchange, transferFilename), envelope, "incoming", source);
  if (!packet) return;
  const { data, digest } = packet;
  if (current && data.sequence <= current.sequence) {
    if (current.sequence === data.sequence && digest !== current.digest)
      transferValidationFailure(source, "incoming", "validate", "sequence-conflict",
        "同一交接序号的内容冲突。", data.sequence);
    return;
  }
  if (
    new Set(data.projects.map((p) => p.id)).size !== data.projects.length ||
    data.projects.some(
      (p) =>
        new Set(p.requirements.map((ir) => ir.source.businessNo)).size !== p.requirements.length,
    )
  )
    transferValidationFailure(source, "incoming", "validate", "duplicate-project-or-requirement",
      "交接包包含重复项目或 IR。", data.sequence);
  return packet;
}
