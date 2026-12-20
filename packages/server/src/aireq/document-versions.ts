import {
  fileVersions,
  type AIReqDocumentVersion,
  type AIReqIRDocumentActivity,
  type AIReqMaterialView,
  type AIReqRequirementBasis,
} from "@zcode/services/aireq";
import { businessRule } from "./errors.js";
import {
  inspectProjectDocumentDirectory,
  readProjectDocuments,
  type ProjectDocumentRead,
} from "./project-files.js";
import { readProjectSetting } from "./project-settings.js";
import { productionStore } from "./production-store.js";
import { readOperationEmployee } from "./system-allowlist.js";
import type { RequirementGroup } from "./workflow-state.js";
import { projectRequirementBasis, requirementMaterialDigest } from "./requirement-basis.js";

/** 一次读取得到的真实文件视图；校验、定版和评审共用同一份，不落草稿。 */
export interface LiveDocumentSnapshot extends ProjectDocumentRead {
  version?: AIReqDocumentVersion;
  irDocument?: AIReqIRDocumentActivity;
  basis?: AIReqRequirementBasis;
}

/** 版本号只由已确认历史和当前真实文件决定：相同文件沿用旧快照，变化则递增。 */
function currentVersion(
  requirement: RequirementGroup,
  snapshot: Pick<LiveDocumentSnapshot, "materials" | "directoryIssues">,
  basisId: string | undefined,
): AIReqDocumentVersion | undefined {
  // 不完整的目录清单既不是一次删除，也不能用来判断当前文件仍与定版一致。
  if (snapshot.directoryIssues.length) return;
  const confirmed = requirement.documentHistory.at(-1);
  if (!snapshot.materials.length && !confirmed) return;
  if (confirmed && basisId === confirmed.basis?.id &&
      fileVersions(snapshot.materials) === fileVersions(confirmed.materials))
    return {
      number: confirmed.number,
      ...(confirmed.basis ? { basis: confirmed.basis } : {}),
      ...(confirmed.confirmation ? { confirmation: confirmed.confirmation } : {}),
    };
  return { number: confirmed ? confirmed.number + 1 : 1 };
}

export function readProjectDocumentSource(projectId: string) {
  const project = readProjectSetting(projectId);
  return project?.storageDirectory
    ? inspectProjectDocumentDirectory(project.storageDirectory, project.workDirectory)
    : null;
}

export function readDocumentSnapshot(
  requirement: RequirementGroup,
  documents = readProjectDocumentSource(requirement.projectId),
): LiveDocumentSnapshot {
  if (!documents || "issue" in documents) return {
    materials: [],
    srs: [],
    directoryIssues: documents ? [documents.issue] : [],
    basis: projectRequirementBasis(requirement),
  };
  const zone = productionStore().zone;
  const live = readProjectDocuments(documents.path, requirement.projectId, requirement.id, zone);
  const basis = projectRequirementBasis(
    requirement,
    requirement.redBasis ? readProjectSetting(requirement.projectId)?.storageDirectory : undefined,
    requirement.redBasis ? requirementMaterialDigest(requirement, live.materials) : undefined,
  );
  const version = currentVersion(requirement, live, basis?.id);
  const confirmed = requirement.documentHistory.at(-1);
  // 黄区的来源活动信息来自文件时间与确认历史，而不是另存的材料副本。
  const irDocument =
    zone === "yellow" && (live.requirementUpdatedAt || version)
      ? {
          ...(live.requirementUpdatedAt ? { updatedAt: live.requirementUpdatedAt } : {}),
          ...(version ? { version: version.number } : {}),
          ...(confirmed ? { lastConfirmedVersion: confirmed.number } : {}),
        }
      : requirement.irDocument;
  return { ...live, version, irDocument, basis };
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
    ...(snapshot.basis ? { basis: snapshot.basis } : {}),
  });
  delete requirement.documentVersion;
  requirement.revision += 1;
  return true;
}

/** 交接只读取最近一次确有正式正文的定版快照，不从当前文件取草稿。 */
export function readConfirmedRequirementSnapshot(
  requirement: RequirementGroup,
): { markdown: string; irDocument: AIReqIRDocumentActivity } | undefined {
  const confirmed = requirement.documentHistory.at(-1);
  if (!confirmed) return;
  const document = confirmed.materials.find(
    (file) => file.path === requirement.documentPath && file.kind === "ir" && !file.srId,
  );
  if (!document || document.content === undefined || document.error || !document.valid)
    throw businessRule(document?.error ?? `无法读取定版材料 ${requirement.documentPath}。`);
  if (!document.content.trim() || document.content.includes("\0"))
    throw businessRule("该定版版本的需求正文不可读，请刷新后核对。");
  return {
    markdown: document.content,
    irDocument: {
      version: confirmed.number,
      lastConfirmedVersion: confirmed.number,
      updatedAt: confirmed.confirmation.confirmedAt,
    },
  };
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
  const version = currentVersion(requirement, snapshot, snapshot.basis?.id)?.number;
  for (const review of requirement.documentReviews)
    review.stale = review.version !== version || review.materialDigest !== digest || review.basisId !== snapshot.basis?.id;
}
