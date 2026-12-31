import type { AIReqDiscussionAgent, AIReqFileVersion, AIReqRestoreDocumentInput } from "@zcode/services/aireq";
import { businessRule } from "./errors.js";
import { readDocumentSnapshot, readProjectDocumentSource } from "./document-versions.js";
import { productionStore } from "./production-store.js";
import { readProjectSetting } from "./project-settings.js";
import { restoreManagedMaterial } from "./project-files.js";
import type { RequirementGroup } from "./workflow-state.js";

export interface MaterialTurn {
  directory: string;
  directoryRevision: number;
  files: readonly AIReqFileVersion[];
}

export function captureMaterialTurn(group: RequirementGroup, phase: AIReqDiscussionAgent): MaterialTurn | undefined {
  const project = readProjectSetting(group.projectId);
  if (!project?.storageDirectory) return;
  const files = readManagedMaterialDigests(group, phase);
  if (files) return {
    directory: project.storageDirectory,
    directoryRevision: project.directoryRevision ?? project.revision,
    files,
  };
}

export function completedMaterialChanges(
  group: RequirementGroup,
  phase: AIReqDiscussionAgent,
  sessionId: string,
  before: MaterialTurn,
): RequirementGroup["documentRestore"] {
  if (group.sessions.find((ref) => ref.phase === phase)?.sessionId !== sessionId) return;
  if (!matchesMaterialWorkspace(group.projectId, before)) return;
  const files = changedMaterials(group, phase, before.files);
  if (!files?.length) return;
  return {
    baselineId: crypto.randomUUID(), sessionId, capturedAt: new Date().toISOString(), files,
    directory: before.directory, directoryRevision: before.directoryRevision,
  };
}

/** 本区受管材料在回合首尾的摘要；只读实际文件，不把正文写进工作流。 */
export function readManagedMaterialDigests(
  requirement: RequirementGroup,
  phase: AIReqDiscussionAgent,
): AIReqFileVersion[] | undefined {
  const snapshot = readDocumentSnapshot(requirement);
  if (snapshot.directoryIssues.length || snapshot.materials.some((file) => !file.valid)) return;
  return snapshot.materials
    .filter(
      (file) =>
        phase === "requirements" ? file.kind === "ir" : file.kind !== "ir",
    )
    .map(({ path, sha256, size }) => ({ path, sha256, size }));
}

/** 回合结束时只记录本轮真实变化的材料；没有写入则不留下可恢复基线。 */
export function changedMaterials(group: RequirementGroup, phase: AIReqDiscussionAgent, before: readonly AIReqFileVersion[]) {
  if (!group.documentHistory.length) return;
  const prior = new Map(before.map((file) => [file.path, file.sha256]));
  return readManagedMaterialDigests(group, phase)?.filter(
    (file) => prior.get(file.path) !== file.sha256 &&
      group.documentHistory.some((version) => version.materials.some(
        (old) => old.path === file.path && old.valid && old.sha256 !== file.sha256,
      )),
  );
}

// 工作目录切走再切回，即使路径和文件摘要相同也不再是原回合的写入现场。
export function matchesMaterialWorkspace(
  projectId: string,
  binding: { directory?: string; directoryRevision?: number },
): boolean {
  const project = readProjectSetting(projectId);
  return !!project?.storageDirectory && project.storageDirectory === binding.directory &&
    (project.directoryRevision ?? project.revision) === binding.directoryRevision;
}

/** 停止或失败后凭本轮基线把所选文件恢复到已定版版本；不改写定版记录或个人文件。 */
export function restoreMaterial(requirement: RequirementGroup, { projectId, irId, version, path, expected, baselineId }: AIReqRestoreDocumentInput): void {
  const zone = productionStore().zone;
  const phase = zone === "red" ? "solution" : "requirements";
  const documents = readProjectDocumentSource(projectId);
  if (!documents || "issue" in documents) throw businessRule("需求文档目录不可访问。");
  const live = readDocumentSnapshot(requirement, documents);
  const directoryIssue = live.directoryIssues[0];
  if (directoryIssue) throw businessRule(directoryIssue.reason);
  const current = live.materials.find((file) => file.path === path);
  if (
    !current ||
    !current.valid ||
    (zone === "red" ? current.kind === "ir" : current.kind !== "ir")
  )
    throw businessRule("恢复目标不是本区负责的材料。");
  const historical = requirement.documentHistory.find((item) => item.number === version);
  if (!historical) throw businessRule("所选历史版本不存在，请重新选择。");
  const source = historical.materials.find((file) => file.path === path);
  if (!source?.valid || source.content === undefined)
    throw businessRule("所选历史版本没有该文件的可读正文。");
  const historicalContent = source.content;
  const baseline = requirement.documentRestore;
  if (
    !baseline?.baselineId ||
    !matchesMaterialWorkspace(projectId, baseline) ||
    baseline.sessionId !== requirement.sessions.find((ref) => ref.phase === phase)?.sessionId
  )
    throw businessRule("没有本轮写入基线，请先重新查看材料。");
  // 旧页面即使核对过相同字节，也不能代表用户确认了后续回合产生的新基线。
  if (baseline.baselineId !== baselineId) throw businessRule("恢复基线已变化，请重新核对。");
  const baselineFile = baseline.files.find((file) => file.path === path);
  if (!baselineFile || baselineFile.sha256 !== expected)
    throw businessRule("恢复基线已变化，请重新核对。");
  // 替换文件与数据库提交之间若中断，基线仍有效且正文已是目标版本；重试只提交状态和回执。
  if (current.sha256 !== source.sha256) {
    if (current.sha256 !== expected)
      throw businessRule("目标在核对期间已被修改，请重新读取当前版本。");
    // 写入前底层还会复核路径及目标字节。
    restoreManagedMaterial(documents.path, irId, path, expected, historicalContent);
  }
  baseline.files = baseline.files.filter((file) => file.path !== path);
  if (!baseline.files.length) delete requirement.documentRestore;
}
