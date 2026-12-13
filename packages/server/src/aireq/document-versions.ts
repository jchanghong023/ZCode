import {
  fileVersions,
  type AIReqDocumentVersion,
  type AIReqIRDocumentActivity,
  type AIReqMaterialView,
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

/** 一次读取得到的真实文件视图；校验、定版和评审共用同一份，不落草稿。 */
export interface LiveDocumentSnapshot extends ProjectDocumentRead {
  version?: AIReqDocumentVersion;
  irDocument?: AIReqIRDocumentActivity;
}

/** 版本号只由已确认历史和当前真实文件决定：相同文件沿用旧快照，变化则递增。 */
function currentVersion(
  requirement: RequirementGroup,
  snapshot: Pick<LiveDocumentSnapshot, "materials" | "directoryIssues">,
): AIReqDocumentVersion | undefined {
  // 不完整的目录清单既不是一次删除，也不能用来判断当前文件仍与定版一致。
  if (snapshot.directoryIssues.length) return;
  const confirmed = requirement.documentHistory.at(-1);
  if (!snapshot.materials.length && !confirmed) return;
  if (confirmed && fileVersions(snapshot.materials) === fileVersions(confirmed.materials))
    return {
      number: confirmed.number,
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
  if (!documents) return { materials: [], srs: [], directoryIssues: [] };
  if ("issue" in documents) return { materials: [], srs: [], directoryIssues: [documents.issue] };
  const zone = productionStore().zone;
  const live = readProjectDocuments(documents.path, requirement.projectId, requirement.id, zone);
  const version = currentVersion(requirement, live);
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

/** 交接只读取最近一次确有正式正文的定版快照，不从当前文件取草稿。 */
export function readConfirmedRequirementSnapshot(
  requirement: RequirementGroup,
): { markdown: string; irDocument: AIReqIRDocumentActivity } | undefined {
  for (let index = requirement.documentHistory.length - 1; index >= 0; index--) {
    const confirmed = requirement.documentHistory[index]!;
    const document = confirmed.materials.find(
      (file) => file.path === requirement.documentPath && file.kind === "ir" && !file.srId,
    );
    if (!document) continue;
    if (document.error || document.content === undefined)
      throw businessRule(document.error ?? `无法读取定版材料 ${document.path}。`);
    return {
      markdown: document.content,
      irDocument: {
        version: confirmed.number,
        lastConfirmedVersion: confirmed.number,
        updatedAt: confirmed.confirmation.confirmedAt,
      },
    };
  }
  return undefined;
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
