import { AIREQ_ROLE_ADMINISTRATOR } from "@zcode/services/aireq";
import { expect } from "vitest";
import { connectST, waitUntil, type STClient } from "./client.js";
import { config, requireConfig } from "./config.js";
import {
  getMaterials,
  getProposal,
  proposalSelection,
  type ProposalTarget,
} from "./proposal-flow.js";

export async function submitSTHandoff() {
  const administrator = await connectST(AIREQ_ROLE_ADMINISTRATOR);
  try {
    await administrator.bootstrap();
    return await administrator.call("proposals.syncToRedZone", []);
  } finally {
    await administrator.close();
  }
}

export async function syncRequirementToRed(
  yellow: STClient,
  red: STClient,
  target: ProposalTarget,
) {
  requireConfig(
    config.isolatedRedZoneSync ? true : undefined,
    "ST_ISOLATED_RED_ZONE_SYNC=1（整个云龙目录和红区接收端均为隔离测试环境）",
  );
  const selection = proposalSelection(target);
  const source = await yellow.read(selection);
  const requirement = getProposal(source, target);
  const document = getMaterials(source, target).find(
    ({ path }) => path === requirement.documentPath,
  );
  const receipt = await submitSTHandoff();
  expect(receipt.status).toBe("completed");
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
      if (!document) return true;
      const activity = received.irDocument;
      return (
        activity?.path === document.path &&
        activity?.version === requirement.irDocument?.version &&
        activity?.lastConfirmedVersion === requirement.irDocument?.lastConfirmedVersion &&
        activity?.updatedAt === requirement.irDocument?.updatedAt &&
        getMaterials(remote, target).some(
          ({ kind, path, content }) =>
            kind === "ir" && path === document.path && content === document.content,
        )
      );
    },
  );
}
