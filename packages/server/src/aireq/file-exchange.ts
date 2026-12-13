import { randomUUID } from "node:crypto";
import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { rename, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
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
type PendingTransfer = z.infer<typeof pendingEnvelope>;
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

function readLocalTransfer<T extends TransferPackage>(
  path: string,
  schema: z.ZodType<T>,
): T | undefined {
  let bytes: string;
  try {
    bytes = readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw businessRule("无法读取红区已接纳的交接正文。");
  }
  let packet: T;
  try {
    packet = schema.parse(JSON.parse(bytes));
  } catch {
    throw businessRule("已接纳交接正文的数据格式无效。");
  }
  if (digestValue(packet.data) !== packet.digest)
    throw businessRule("已接纳交接正文完整性校验失败。");
  return packet;
}

export function readAcceptedTransfer(store: ProductionStore): AcceptedTransfer | undefined {
  return readLocalTransfer(join(store.root, acceptedTransferFilename), acceptedEnvelope);
}

export function readPendingTransfer(store: ProductionStore): PendingTransfer | undefined {
  return readLocalTransfer(join(store.root, pendingTransferFilename), pendingEnvelope);
}

export function stageTransfer(
  store: ProductionStore,
  packet: TransferPackage,
  previous: TransferPackage | undefined,
): PendingTransfer {
  const pending = mergeAcceptedMarkdown(packet, previous);
  const staging = join(store.root, randomUUID() + ".tmp");
  try {
    writeFileSync(staging, JSON.stringify(pending), { flag: "wx", mode: 0o600, flush: true });
    renameSync(staging, join(store.root, pendingTransferFilename));
  } catch (error) {
    rmSync(staging, { force: true });
    throw error;
  }
  return pending;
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
      if (store.zone !== "yellow") throw businessRule("只允许黄区向红区发送交接包。");
      const sequence = (store.get<number>("outgoing-sequence") ?? 0) + 1;
      const packet = checkedPayload(snapshot, sequence);
      // 序号先落库，进程在更名后中断也不会为新内容复用已经发布的序号。
      store.set("outgoing-sequence", sequence);
      const staging = join(store.exchange, randomUUID() + ".tmp");
      try {
        await writeFile(staging, JSON.stringify(packet), { flag: "wx", flush: true });
        await rename(staging, join(store.exchange, transferFilename));
      } finally {
        await unlink(staging).catch((error: NodeJS.ErrnoException) => {
          if (error.code !== "ENOENT") throw error;
        });
      }
      const items = packet.data.projects.flatMap((project) => project.requirements);
      return {
        status: "completed",
        projectCount: packet.data.projects.length,
        count: items.length,
        documentCount: items.filter((item) => item.markdown !== undefined).length,
      };
    },
  };
}

/** A package is only a candidate until its metadata and imports commit together in the red workflow. */
export function readNewTransfer(
  store: ProductionStore,
  current: ReceivedCatalogue | undefined,
): TransferPackage | undefined {
  let bytes: string;
  try {
    bytes = readFileSync(join(store.exchange, transferFilename), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw businessRule("无法读取红区收件目录中的交接包。");
  }
  let packet: TransferPackage;
  try {
    packet = envelope.parse(JSON.parse(bytes));
  } catch {
    throw businessRule("交接包数据格式无效。");
  }
  const { data, digest } = packet;
  if (digestValue(data) !== digest) throw businessRule("交接包完整性校验失败。");
  if (current && data.sequence <= current.sequence) {
    if (current.sequence === data.sequence && digest !== current.digest)
      throw businessRule("同一交接序号的内容冲突。");
    return;
  }
  if (
    new Set(data.projects.map((p) => p.id)).size !== data.projects.length ||
    data.projects.some(
      (p) =>
        new Set(p.requirements.map((ir) => ir.source.businessNo)).size !== p.requirements.length,
    )
  )
    throw businessRule("交接包包含重复项目或 IR。");
  return packet;
}
