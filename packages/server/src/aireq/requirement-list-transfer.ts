import type {
  AIReqIRDocumentActivity,
  AIReqRequirementListSyncReceipt,
} from "@zcode/services/aireq";
import type { CloudDragonRequirement } from "./clouddragon.js";

export type TransferSource = "manual" | "automatic";

interface RequirementListEntry {
  source: CloudDragonRequirement;
  domainName?: string;
  irDocument?: AIReqIRDocumentActivity;
  requirementsMarkdown?: string;
}

export interface RequirementListSnapshot {
  projects: {
    projectId: string;
    projectName: string;
    requirements: RequirementListEntry[];
  }[];
}

export interface RequirementListTransfer {
  /** Package one captured catalogue and report only the evidence available in yellow. */
  publish(
    snapshot: RequirementListSnapshot,
    options?: {
      source?: TransferSource;
      generation?: number;
      signal?: AbortSignal;
      changed?: (status: AIReqRequirementListSyncReceipt["status"] | "pending") => void;
    },
  ): Promise<AIReqRequirementListSyncReceipt>;
}
