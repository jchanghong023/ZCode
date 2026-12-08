import type {
  AIReqIRDocumentActivity,
  AIReqRequirementListSyncReceipt,
} from "@zcode/services/aireq";
import type { CloudDragonRequirement } from "./clouddragon.js";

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
  /** Update the catalogue and imported requirements by project and IR in separate storage from red-zone files. */
  publish(snapshot: RequirementListSnapshot): Promise<AIReqRequirementListSyncReceipt>;
}
