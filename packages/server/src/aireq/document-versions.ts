import {
  fileVersions,
  type AIReqDocumentVersion,
  type AIReqIRDocumentActivity,
  type AIReqMaterialView,
} from "@zcode/services/aireq";
import { businessRule } from "./errors.js";
import { projectDocumentDirectory, readProjectDocuments } from "./project-files.js";
import { readProjectSetting } from "./project-settings.js";
import { productionStore } from "./production-store.js";
import { readOperationEmployee } from "./system-allowlist.js";
import type { RequirementGroup, SystemRequirement } from "./workflow-state.js";

/** 一次读取得到的真实文件视图；校验、定版和评审共用同一份，不落草稿。 */
export interface LiveDocumentSnapshot {
  materials: AIReqMaterialView[];
  srs: SystemRequirement[];
  requirementUpdatedAt?: string;
  version?: AIReqDocumentVersion;
  irDocument?: AIReqIRDocumentActivity;
}

/** 版本号只由已确认历史和当前真实文件决定：相同文件沿用旧快照，变化则递增。 */
export function currentVersion(
  requirement: RequirementGroup,
  snapshot: Pick<LiveDocumentSnapshot, "materials" | "srs">,
): AIReqDocumentVersion | undefined {
  const confirmed = requirement.documentHistory.at(-1);
  if (!snapshot.materials.length && !confirmed) return;
  if (confirmed && fileVersions(snapshot.materials) === fileVersions(confirmed.materials))
    return {
      number: confirmed.number,
      ...(confirmed.confirmation ? { confirmation: confirmed.confirmation } : {}),
    };
  return { number: confirmed ? confirmed.number + 1 : 1 };
}

export function readDocumentSnapshot(requirement: RequirementGroup): LiveDocumentSnapshot {
  const project = readProjectSetting(requirement.projectId);
  if (!project?.storageDirectory) return { materials: [], srs: [] };
  const documents = projectDocumentDirectory(project.storageDirectory, project.workDirectory);
  const live = readProjectDocuments(
    documents,
    requirement.projectId,
    requirement.id,
    productionStore().zone,
  );
  const version = currentVersion(requirement, live);
  const confirmed = requirement.documentHistory.at(-1);
  // 黄区的来源活动信息来自文件时间与确认历史，而不是另存的材料副本。
  const irDocument =
    productionStore().zone === "yellow" && (live.requirementUpdatedAt || version)
      ? {
          ...(live.requirementUpdatedAt ? { updatedAt: live.requirementUpdatedAt } : {}),
          ...(version ? { version: version.number } : {}),
          ...(confirmed ? { lastConfirmedVersion: confirmed.number } : {}),
        }
      : requirement.irDocument;
  return { ...live, version, irDocument };
}

/** 只追加确认快照；正文始终来自项目文件，不保存未确认草稿。 */
export function recordConfirmedVersion(
  requirement: RequirementGroup,
  snapshot: LiveDocumentSnapshot,
  employeeId: string,
  confirmedAt: string,
): boolean {
  const version = snapshot.version;
  if (!version) throw businessRule("当前需求还没有可定版的文档。");
  if (version.confirmation) return false;
  requirement.documentHistory.push({
    number: version.number,
    confirmation: { ...readOperationEmployee({ employeeId }), confirmedAt },
    materials: snapshot.materials,
    srs: snapshot.srs,
  });
  delete requirement.documentVersion;
  requirement.revision += 1;
  return true;
}

export function liveMaterialDigest(materials: readonly AIReqMaterialView[]): string {
  return fileVersions(materials);
}

/** 评审是否仍对应当前文件：版本或正文清单任一变化即过期。 */
export function refreshReviewStaleness(
  requirement: RequirementGroup,
  snapshot: LiveDocumentSnapshot,
): void {
  const digest = liveMaterialDigest(snapshot.materials);
  const version = currentVersion(requirement, snapshot)?.number;
  for (const review of requirement.documentReviews)
    review.stale = review.version !== version || review.materialDigest !== digest;
}

export function liveSrIds(snapshot: LiveDocumentSnapshot): string[] {
  return snapshot.srs.map(({ id }) => id);
}
