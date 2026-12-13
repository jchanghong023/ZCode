// 无缓存的即时只读投影；可变事实只由 workflow owner 持有并在调用时传入。
import type {
  AIReqDocumentVersion,
  AIReqIRDocumentActivity,
  AIReqMaterialView,
  AIReqNativeSessionRef,
  AIReqProject,
  AIReqReleaseSummary,
  AIReqRequirementCounts,
  AIReqRequirementGroup,
  AIReqSystemRequirement,
  AIReqWorkspace,
} from "@zcode/services/aireq";
import { productionStore } from "./production-store.js";
import { AIREQ_WORKSPACE_IDENTITY } from "./session-refs.js";
import { mapProjectSettings, readProjectSetting } from "./project-settings.js";
import {
  liveMaterialDigest,
  readDocumentSnapshot,
  readProjectDocumentSource,
} from "./document-versions.js";
import type {
  NativeSessionRef,
  Project,
  RequirementGroup,
  WorkflowState,
} from "./workflow-state.js";

export function projectSummary(project: Project): AIReqProject {
  const { id, name, revision, defaultBranch, repositoryUrl, workDirectory } = project;
  return {
    id,
    name,
    revision,
    defaultBranch,
    ...(repositoryUrl === undefined ? {} : { repositoryUrl }),
    ...(workDirectory === undefined ? {} : { workDirectory }),
  };
}

function projectSystemRequirement(
  requirement: AIReqSystemRequirement,
): AIReqSystemRequirement {
  const { id, projectId, irId, title, documentPath } = requirement;
  return { id, projectId, irId, title, documentPath };
}

export function projectSessionRef(ref: NativeSessionRef): AIReqNativeSessionRef {
  const { projectId, irId, sessionId, phase } = ref;
  return { projectId, irId, sessionId, phase };
}

/** 红区沿用来源需求文档的记录；黄区的活动信息来自本次文件读取与确认历史。 */
export function irDocumentActivity(
  requirement: RequirementGroup,
  live?: Pick<LiveRequirementFacts, "documentVersion" | "irDocument">,
) {
  if (productionStore().zone === "red") {
    const activity = live?.irDocument ?? requirement.irDocument;
    return activity && { ...activity, path: requirement.documentPath };
  }
  const version = live?.documentVersion?.number ?? live?.irDocument?.version;
  const updatedAt = live?.irDocument?.updatedAt;
  if (version === undefined && updatedAt === undefined) return;
  const confirmed = requirement.documentHistory.at(-1);
  return {
    ...(updatedAt === undefined ? {} : { updatedAt }),
    ...(version === undefined ? {} : { version }),
    lastConfirmedVersion: confirmed?.number,
  };
}

/** 当前版本、来源活动与 SR 清单由文件读取提供，不回写工作流状态。 */
interface LiveRequirementFacts {
  documentVersion?: AIReqDocumentVersion;
  materialDigest?: string;
  irDocument?: AIReqIRDocumentActivity;
  srIds?: string[];
}

export function projectRequirement(
  group: RequirementGroup,
  canAccessSolution: boolean,
  live?: LiveRequirementFacts,
): AIReqRequirementGroup {
  const {
    sourceDescription: _sourceDescription,
    releaseName: _releaseName,
    documentVersion: _documentVersion,
    documentHistory,
    documentReviews,
    sessions,
    ...facts
  } = group;
  const activity = irDocumentActivity(group, live);
  // 已读取的文件投影具有权威性；目录故障不能回退成已迁移的旧版本。
  const documentVersion = live ? live.documentVersion : group.documentVersion;
  const latestSnapshot = documentHistory.at(-1);
  return {
    ...facts,
    documentHistory:
      documentVersion && latestSnapshot && latestSnapshot.number >= documentVersion.number
        ? documentHistory.filter(({ number }) => number < documentVersion.number)
        : documentHistory,
    srIds: live?.srIds ?? group.srIds,
    irDocument: activity,
    sessions: sessions.map(projectSessionRef),
    documentVersion: documentVersion && {
      number: documentVersion.number,
      confirmation: documentVersion.confirmation,
    },
    documentReviews: documentReviews
      .filter((review) => review.agent !== "solution" || canAccessSolution)
      .map(({ materialDigest, ...review }) =>
        live
          ? {
              ...review,
              stale:
                review.version !== documentVersion?.number ||
                materialDigest !== live.materialDigest,
            }
          : review,
      ),
  };
}

export function projectLiveDocuments(requirements: readonly RequirementGroup[]) {
  const liveFacts = new Map<RequirementGroup, LiveRequirementFacts>();
  const materials: AIReqMaterialView[] = [];
  const srs: AIReqSystemRequirement[] = [];
  const sources = new Map<string, ReturnType<typeof readProjectDocumentSource>>();
  const read = (requirement: RequirementGroup) => {
    let source = sources.get(requirement.projectId);
    if (source === undefined) {
      source = readProjectDocumentSource(requirement.projectId);
      sources.set(requirement.projectId, source);
    }
    return readDocumentSnapshot(requirement, source);
  };

  for (const requirement of requirements) {
    const snapshot = read(requirement);
    liveFacts.set(requirement, {
      documentVersion: snapshot.version,
      materialDigest: requirement.documentReviews.length
        ? liveMaterialDigest(snapshot.materials)
        : undefined,
      irDocument: snapshot.irDocument,
      srIds: snapshot.srs.map(({ id }) => id),
    });
    for (const file of snapshot.materials) materials.push(file);
    for (const row of snapshot.srs) srs.push(projectSystemRequirement(row));
    // 在文档区暴露故障路径，但不要把目录当成参与定版的文件。
    for (const { path, reason, srId } of snapshot.directoryIssues) {
      materials.push({
        projectId: requirement.projectId,
        irId: requirement.id,
        path,
        kind: srId === undefined ? "ir" : "solution",
        ...(srId === undefined ? {} : { srId }),
        valid: false,
        sha256: "",
        size: 0,
        error: reason,
      });
    }
  }
  function isConfirmed(requirement: RequirementGroup): boolean {
    const live = liveFacts.get(requirement);
    if (productionStore().zone === "red") {
      // 红区按黄区交接来的需求正文确认统计，不用本区方案定版冒充「曾定版」。
      return (live?.irDocument ?? requirement.irDocument)?.lastConfirmedVersion !== undefined;
    }
    // 黄区按 IR 统计：当前版本或任一历史快照确认过即算一次；新草稿不撤销记录。
    if (requirement.documentHistory.some((snapshot) => Boolean(snapshot.confirmation))) return true;
    // 跨项目统计也采用隔离读取，一个异常目录不会打断整个工作流。
    return Boolean((live ? live.documentVersion : read(requirement).version)?.confirmation);
  }
  return { liveFacts, materials, srs, isConfirmed };
}

function emptyRequirementCounts(): AIReqRequirementCounts {
  return { requirementCount: 0, completedRequirementCount: 0, confirmedRequirementCount: 0 };
}

function countRequirement(
  counts: AIReqRequirementCounts,
  requirement: RequirementGroup,
  confirmed: boolean,
) {
  counts.requirementCount++;
  if (requirement.process === "完成") counts.completedRequirementCount++;
  if (confirmed) counts.confirmedRequirementCount++;
}

export function projectRequirementSummaries(
  { projects, requirements }: Pick<WorkflowState, "projects" | "requirements">,
  isConfirmed: (requirement: RequirementGroup) => boolean,
) {
  const projectCounts = new Map(projects.map(({ id }) => [id, emptyRequirementCounts()]));
  const releases = new Map<string, AIReqReleaseSummary>();
  for (const requirement of requirements) {
    const { projectId, releaseId, releaseName } = requirement;
    const counts = projectCounts.get(projectId);
    if (!counts) continue;
    const confirmed = isConfirmed(requirement);
    countRequirement(counts, requirement, confirmed);
    if (!releaseId) continue;
    const key = JSON.stringify([projectId, releaseId]);
    let release = releases.get(key);
    if (!release) {
      release = {
        id: releaseId,
        projectId,
        title: releaseName ?? "",
        createdAt: "",
        ...emptyRequirementCounts(),
      };
      releases.set(key, release);
    } else if (!release.title && releaseName) {
      release.title = releaseName;
    }
    countRequirement(release, requirement, confirmed);
  }
  // 同一 PI 的任一条 IR 都可能提供名称；分组完仍无名称才显示占位，不把内部 ID 当作名称。
  const summaries = [...releases.values()];
  for (const release of summaries) release.title ||= "未提供名称";
  return {
    projectRequirementCounts: Object.fromEntries(projectCounts),
    releases: summaries.sort(
      (a, b) =>
        b.title.localeCompare(a.title, undefined, { numeric: true }) || a.id.localeCompare(b.id),
    ),
  };
}

/** 原生会话热路径只读取其所属对象，不构建完整工作流投影。 */
export function projectNativeContext(state: WorkflowState, sessionId: string) {
  const requirement = state.requirements.find((item) =>
    item.sessions.some((ref) => ref.sessionId === sessionId),
  );
  const ref = requirement?.sessions.find((item) => item.sessionId === sessionId);
  if (!ref || !requirement || !readProjectSetting(ref.projectId)) return;
  return { ref, requirement };
}

/** 项目树只读 canonical 元数据；不为目录请求派生所有项目的业务报表。 */
export function projectDirectory(state: WorkflowState): {
  projects: Pick<AIReqProject, "id" | "name">[];
  sessions: Pick<NativeSessionRef, "projectId" | "sessionId">[];
  workspaces: Record<string, AIReqWorkspace>;
} {
  const entries = mapProjectSettings((project) => ({
    project: { id: project.id, name: project.name },
    workspace: projectWorkspace(project),
  }));
  const projectIds = new Set(entries.map(({ project }) => project.id));
  const sessions = state.requirements
    .flatMap((item) => item.sessions)
    .filter((ref) => projectIds.has(ref.projectId));
  return {
    projects: entries.map(({ project }) => project),
    sessions: sessions.map(({ projectId, sessionId }) => ({ projectId, sessionId })),
    workspaces: Object.fromEntries(
      entries.map(({ project, workspace }) => [project.id, workspace]),
    ),
  };
}

function projectWorkspace(project?: Readonly<Project>): AIReqWorkspace {
  return {
    path: project?.root,
    identity: `${AIREQ_WORKSPACE_IDENTITY}:${project?.id ?? "personal"}`,
    kind: project ? "proposal" : "unavailable",
  };
}

/** 项目目录、bootstrap 和详情只从同源设置投影工作区。 */
export function readProjectWorkspaces(
  projects?: readonly Project[],
): Record<string, AIReqWorkspace> {
  return Object.fromEntries(
    projects
      ? projects.map((project) => [project.id, projectWorkspace(project)] as const)
      : mapProjectSettings((project) => [project.id, projectWorkspace(project)] as const),
  );
}

export function readProjectWorkspace(
  projectId?: string,
  projects?: readonly Project[],
): AIReqWorkspace {
  return projectWorkspace(
    projects ? projects.find(({ id }) => id === projectId) : readProjectSetting(projectId),
  );
}
