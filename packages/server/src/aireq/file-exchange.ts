import { randomUUID } from "node:crypto";
import { readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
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
import type { RequirementListSnapshot, TransferSource } from "./requirement-list-transfer.js";

export const packetFilename = /^aireq-transfer-([1-9]\d*)-([\da-f]{64})\.json$/;
const acceptedTransferFilename = "aireq-transfer-accepted.json";
const pendingTransferFilename = "aireq-transfer-pending.json";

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
    | "identity-mismatch"
    | "invalid-confirmed-body"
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
// 原包不变，冲突 IR 另存本地有效正文；两者随同一次暂存和更名恢复，收件协议不接收本地字段。
const pendingEnvelope = envelope.extend({
  sourceDigest: envelope.shape.digest,
  retained: z.array(z.strictObject({ projectId: z.string(), irId: z.string(), markdown: z.string() })).optional(),
});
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

export function transferPackageFilename({ data, digest }: TransferPackage): string {
  return `aireq-transfer-${data.sequence}-${digest}.json`;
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
  source: TransferSource,
  retained?: PendingTransfer["retained"],
): PendingTransfer {
  const { sequence } = packet.data;
  const staging = join(store.root, randomUUID() + ".tmp");
  let stage = "write-pending";
  try {
    const pending = { ...packet, sourceDigest: packet.digest, ...(retained?.length ? { retained } : {}) };
    writeFileSync(staging, JSON.stringify(pending), { flag: "wx", mode: 0o600, flush: true });
    stage = "rename-pending";
    renameSync(staging, join(store.root, pendingTransferFilename));
    return pending;
  } catch (error) {
    logger.warn(undefined, "Transfer package could not be staged", {
      operation: "receive", source, stage, sequence, error: diagnosticError(error),
    });
    try {
      rmSync(staging, { force: true });
    } catch (cleanupError) {
      logger.warn(undefined, "Transfer staging cleanup failed", {
        operation: "receive", source, sequence, stage: "cleanup", error: diagnosticError(cleanupError),
      });
    }
    throw error;
  }
}

export function promotePendingTransfer(store: ProductionStore): void {
  renameSync(join(store.root, pendingTransferFilename), join(store.root, acceptedTransferFilename));
}

function transferProjects(snapshot: RequirementListSnapshot) {
  return snapshot.projects.map((project) => ({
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
  }));
}

/** 内容摘要不含序号，用于判断自动检查是否需要生成新包。 */
export function transferContentDigest(snapshot: RequirementListSnapshot): string {
  return digestValue(transferProjects(snapshot));
}

export function createTransferPackage(
  snapshot: RequirementListSnapshot,
  sequence: number,
  source: TransferSource,
): TransferPackage {
  const data = payload.parse({ format: 2, sequence, projects: transferProjects(snapshot) });
  validateProjects(data, source);
  return { data, digest: digestValue(data) };
}

function validateProjects(data: TransferPackage["data"], source: TransferSource): void {
  if (
    new Set(data.projects.map((p) => p.id)).size !== data.projects.length ||
    data.projects.some(
      (p) => new Set(p.requirements.map((ir) => ir.source.businessNo)).size !== p.requirements.length,
    )
  )
    transferValidationFailure(source, "incoming", "validate", "duplicate-project-or-requirement",
      "交接包包含重复项目或 IR。", data.sequence);
  if (
    data.format === 2 &&
    data.projects.some((project) => project.requirements.some((item) =>
      (item.markdown !== undefined || item.irDocument !== undefined) &&
      (!item.markdown?.trim() || !confirmedRequirementBody(item, data.format)?.irDocument.updatedAt)
    ))
  )
    transferValidationFailure(source, "incoming", "validate", "invalid-confirmed-body",
      "交接包含缺失或未定版的需求正文。", data.sequence);
}

/** Validate candidates newest first. One damaged arrival must not hide another complete package. */
export function readNewTransfer(
  store: ProductionStore,
  current: ReceivedCatalogue | undefined,
  source: TransferSource,
  onCandidateFailure?: (error: unknown, sequence: number) => void,
): TransferPackage | undefined {
  let names;
  try {
    names = readdirSync(store.exchange);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    logger.warn(undefined, "Transfer inbox unreadable", {
      operation: "receive", source, stage: "scan", error: diagnosticError(error),
    });
    throw businessRule("无法读取红区收件目录。");
  }

  const candidates = new Map<number, string[]>();
  for (const name of names) {
    const match = packetFilename.exec(name);
    if (!match) continue;
    const sequence = Number(match[1]);
    if (!Number.isSafeInteger(sequence) || sequence < (current?.sequence ?? 1)) continue;
    const group = candidates.get(sequence);
    if (group) group.push(name);
    else candidates.set(sequence, [name]);
  }
  let rejected: { error: unknown; sequence: number } | undefined;
  for (const sequence of [...candidates.keys()].sort((a, b) => b - a)) {
    let candidate: TransferPackage | undefined;
    let conflicted = false;
    for (const name of candidates.get(sequence)!) {
      if (sequence === current?.sequence && name === `aireq-transfer-${sequence}-${current.digest}.json`)
        continue; // The accepted digest already identifies the complete local copy.
      try {
        const packet = readTransfer(join(store.exchange, name), envelope, "incoming", source);
        if (!packet) continue;
        if (name !== transferPackageFilename(packet))
          transferValidationFailure(source, "incoming", "validate", "identity-mismatch",
            "交接包文件名与编号或摘要不一致。", sequence);
        validateProjects(packet.data, source);
        if (candidate || sequence === current?.sequence) {
          conflicted = true;
          transferValidationFailure(source, "incoming", "validate", "sequence-conflict",
            "同一交接序号的内容冲突。", sequence);
        }
        candidate = packet;
      } catch (error) {
        if (conflicted) {
          rejected = { error, sequence };
          break;
        }
        rejected ??= { error, sequence };
      }
    }
    if (candidate && !conflicted) return candidate;
  }
  if (rejected) {
    onCandidateFailure?.(rejected.error, rejected.sequence);
    throw rejected.error;
  }
}
