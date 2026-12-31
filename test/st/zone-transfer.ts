import { AIREQ_ROLE_ADMINISTRATOR, type AIReqWorkflowView } from "@zcode/services/aireq";
import { expect } from "bun:test";
import { connectST, waitUntil, type STClient } from "./client.js";
import { config, requireConfig } from "./config.js";
import {
  getMaterials,
  getProposal,
  proposalSelection,
  type ProposalTarget,
} from "./proposal-flow.js";

// 黄区定版成功就会自动交接全目录；用例须在占用夹具、配置项目或写草稿之前检查隔离。
export function requireIsolatedRedZoneSync() {
  requireConfig(
    config.isolatedRedZoneSync ? true : undefined,
    "ST_ISOLATED_RED_ZONE_SYNC=1（整个云龙目录和红区接收端均为隔离测试环境）",
  );
}

export async function submitSTHandoff() {
  requireIsolatedRedZoneSync();
  const administrator = await connectST(AIREQ_ROLE_ADMINISTRATOR);
  try {
    await administrator.bootstrap();
    return await administrator.call("proposals.syncToRedZone", []);
  } finally {
    await administrator.close();
  }
}

export interface ConfirmedRequirementBody {
  path: string;
  content: string;
  version: number;
  lastConfirmedVersion: number;
  updatedAt: string;
}

/**
 * 交接只携带最近一次有正式正文的定版快照：现行文件已定版时取现行材料，
 * 定版后又改出草稿时回看历史快照；没有定版依据则没有正文。
 * 时间取定版确认时刻，版本取定版编号，不能把草稿现行文件当作历史快照。
 */
export function confirmedRequirementBodies(
  view: AIReqWorkflowView,
  projectId: string,
): Map<string, ConfirmedRequirementBody> {
  const bodies = new Map<string, ConfirmedRequirementBody>();
  for (const requirement of view.requirements) {
    if (requirement.projectId !== projectId) continue;
    const current = requirement.documentVersion;
    if (current?.confirmation) {
      const file = view.materials.find(
        ({ projectId, irId, kind, srId, path }) =>
          projectId === requirement.projectId &&
          irId === requirement.id &&
          kind === "ir" &&
          !srId &&
          path === requirement.documentPath,
      );
      if (!file || typeof file.content !== "string") continue;
      bodies.set(requirement.id, {
        path: requirement.documentPath,
        content: file.content,
        version: current.number,
        lastConfirmedVersion: current.number,
        updatedAt: current.confirmation.confirmedAt,
      });
      continue;
    }
    const snapshot = requirement.documentHistory.at(-1);
    if (!snapshot) continue;
    const file = snapshot.materials.find(
      ({ kind, srId, path }) => kind === "ir" && !srId && path === requirement.documentPath,
    );
    if (!file || typeof file.content !== "string") continue;
    bodies.set(requirement.id, {
      path: requirement.documentPath,
      content: file.content,
      version: snapshot.number,
      lastConfirmedVersion: snapshot.number,
      updatedAt: snapshot.confirmation.confirmedAt,
    });
  }
  return bodies;
}

export async function syncRequirementToRed(
  yellow: STClient,
  red: STClient,
  target: ProposalTarget,
) {
  requireIsolatedRedZoneSync();
  const selection = proposalSelection(target);
  const source = await yellow.read(selection);
  const requirement = getProposal(source, target);
  const expected = confirmedRequirementBodies(source.view, target.projectId).get(target.irId);
  const receipt = await submitSTHandoff();
  expect(receipt).toMatchObject({ status: "confirmed", sequence: expect.any(Number) });
  return waitUntil(
    `Red accepts the handoff for ${target.projectId}/${target.irId}`,
    () => red.call("projects.refreshSnapshot", [selection]),
    (remote) => {
      const received = remote.view.requirements.find(
        ({ projectId, id }) => projectId === target.projectId && id === target.irId,
      );
      if (
        !received ||
        received.releaseId !== target.releaseId ||
        received.documentPath !== requirement.documentPath ||
        received.originalText !== requirement.originalText
      )
        return false;
      if (!expected) {
        // 无定版依据时只同步目录，红区不能出现正文或来源活动记录。
        return (
          received.irDocument === undefined &&
          received.basis === undefined &&
          !getMaterials(remote, target).some(
            ({ kind, path }) => kind === "ir" && path === requirement.documentPath,
          )
        );
      }
      const activity = received.irDocument;
      return (
        activity?.path === expected.path &&
        received.basis?.landed === true &&
        received.basis.version === expected.version &&
        activity?.version === expected.version &&
        activity?.lastConfirmedVersion === expected.lastConfirmedVersion &&
        activity?.updatedAt === expected.updatedAt &&
        getMaterials(remote, target).some(
          ({ kind, path, content }) =>
            kind === "ir" && path === expected.path && content === expected.content,
        )
      );
    },
  );
}
