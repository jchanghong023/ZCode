import { aireqMaterialPath } from "@zcode/services/aireq";
import { businessRule } from "./errors.js";
import { readConfirmedRequirementSnapshot } from "./document-versions.js";
import type { RequirementListSnapshot } from "./requirement-list-transfer.js";
import { decodeHTMLStrict } from "entities";
import { cloudDragonProposalFields, type CloudDragonRequirement } from "./clouddragon.js";
import { sessionRef } from "./session-refs.js";
import { projectSettingsForSource, readProjectSetting } from "./project-settings.js";
import { productionStore } from "./production-store.js";
import { confirmedRequirementBody, type ReceivedCatalogue, type TransferPackage } from "./file-exchange.js";
import type { Project, RequirementGroup, WorkflowState } from "./workflow-state.js";

const mergedCatalogues = new WeakMap<
  AIReqCatalogue,
  { live: WorkflowState; merged: WorkflowState }
>();

export function mergeCatalogue(catalogue: AIReqCatalogue, state: WorkflowState): WorkflowState {
  const cached = mergedCatalogues.get(catalogue);
  if (cached?.live === state) return cached.merged;
  const requirementKey = (item: RequirementGroup) => JSON.stringify([item.projectId, item.id]);
  const current = new Map(state.requirements.map((item) => [requirementKey(item), item]));
  const merged = {
    ...state,
    projects: catalogue.projects.map((project) => {
      const live = readProjectSetting(project.id);
      return live ? { ...live, name: project.name } : project;
    }),
    requirements: catalogue.requirements.map((item) => {
      const live = current.get(requirementKey(item));
      return live && live !== item
        ? {
            ...item,
            revision: live.revision,
            irDocument: live.irDocument,
            documentHistory: live.documentHistory,
            documentReviews: live.documentReviews,
            documentRestore: live.documentRestore,
            sessions: live.sessions,
            srIds: live.srIds,
          }
        : item;
    }),
  };
  mergedCatalogues.set(catalogue, { live: state, merged });
  return merged;
}

export function buildRequirementList(catalogue: AIReqCatalogue, requirements: readonly RequirementGroup[]): RequirementListSnapshot {
  if (catalogue.failures.length)
    throw businessRule("部分云龙项目读取失败，请刷新项目后重试全量同步。");
  const projects: RequirementListSnapshot["projects"] = catalogue.projects.map(({ id, name }) => ({
    projectId: id,
    projectName: name,
    requirements: [],
  }));
  const byProject = new Map(
    projects.map((project) => [
      project.projectId,
      { project, current: new Map<string, RequirementGroup>() },
    ]),
  );
  for (const row of requirements) {
    if (catalogue.details.get(row.projectId)?.has(row.id))
      byProject.get(row.projectId)?.current.set(row.id, row);
  }
  for (const item of catalogue.requirements) {
    const target = byProject.get(item.projectId);
    if (!target) continue;
    const source = catalogue.details.get(item.projectId)?.get(item.id);
    if (!source || source.businessNo !== item.id)
      throw businessRule("交接缺少与 IR 业务号相符的云龙原始记录。");
    // 云龙目录只固定范围和来源字段；即使 IR 移出目录，工作流也保留其材料和确认历史。
    const requirement = target.current.get(item.id)!;
    // 交接只取最近一次确有正式正文的定版快照；当前文件里的草稿不参与交接。
    const confirmed = readConfirmedRequirementSnapshot(requirement);
    target.project.requirements.push({
      source,
      domainName: item.cloudFields?.domain,
      ...(confirmed
        ? { requirementsMarkdown: confirmed.markdown, irDocument: confirmed.irDocument }
        : {}),
    });
  }
  return { projects };
}

export interface AIReqCloudDomain {
  id: string;
  name?: string;
}
export interface AIReqCatalogue {
  projects: Project[];
  requirements: RequirementGroup[];
  details: ReadonlyMap<string, ReadonlyMap<string, CloudDragonRequirement>>;
  /** 云龙目录的完整需求域，包含尚无 IR 的空域；按项目 ID 分组。 */
  domains?: ReadonlyMap<string, readonly AIReqCloudDomain[]>;
  synchronizedDetails?: AIReqCatalogue["details"];
  failures: string[];
}

export function installCloudRequirement(
  catalogue: AIReqCatalogue,
  projectId: string,
  item: CloudDragonRequirement,
): AIReqCatalogue {
  const projectDetails = catalogue.details.get(projectId);
  if (!projectDetails?.has(item.businessNo)) return catalogue;
  return {
    ...catalogue,
    // PI 保存可能暂时保留旧迭代；选项继续以完整同步时观察到的关系为依据。
    synchronizedDetails: catalogue.synchronizedDetails ?? catalogue.details,
    details: new Map(catalogue.details).set(
      projectId,
      new Map(projectDetails).set(item.businessNo, item),
    ),
    requirements: catalogue.requirements.map((row) => {
      if (row.projectId !== projectId || row.id !== item.businessNo) return row;
      const domainName = row.cloudFields?.domain;
      return mergeSourceRequirement(
        projectId,
        item,
        typeof domainName === "string" ? domainName : undefined,
        row,
      );
    }),
  };
}

export function mergeSourceRequirement(
  projectId: string,
  item: CloudDragonRequirement,
  domainName: string | undefined,
  existing: RequirementGroup | undefined,
): RequirementGroup {
  // 业务号仅用于关联；云龙标题缺失时不将其伪装成需求名称。
  const title = item.name?.trim() ?? "";
  // 先剥掉真正的标签再解码实体，避免 &lt;name&gt; 等本来要展示的文字被当成标签丢掉。
  const originalText =
    decodeHTMLStrict(
      item.description
        .replace(/<br\s*\/?\s*>|<\/(?:p|div|li)>/gi, "\n")
        .replace(/<\/?[a-z][^>]*>/gi, ""),
    )
      .replaceAll("\u00a0", " ")
      .trim() || title;
  const submittedBy = item.submitter.trim() || item.creator.trim();
  const personnel = {
    delivererOwner: item.delivererOwner || undefined,
    owner: item.owner || undefined,
    seId: item.seId || undefined,
    de: item.de || undefined,
    te: item.te || undefined,
  };
  const process = item.process || undefined;
  const releaseId = item.pi?.trim() ?? "";
  const releaseName = releaseId ? item.piName?.trim() || undefined : undefined;
  const sourceDate = item.createDate.trim();
  const createdAt = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(sourceDate)
    ? sourceDate.replace(" ", "T") + "+08:00"
    : sourceDate;
  const cloudFields = cloudDragonProposalFields(item, domainName);
  if (existing) {
    if (
      existing.title === title &&
      existing.originalText === originalText &&
      existing.sourceDescription === item.description &&
      existing.submittedBy === submittedBy &&
      existing.delivererOwner === personnel.delivererOwner &&
      existing.owner === personnel.owner &&
      existing.seId === personnel.seId &&
      existing.de === personnel.de &&
      existing.te === personnel.te &&
      existing.process === process &&
      existing.releaseId === releaseId &&
      existing.releaseName === releaseName &&
      existing.createdAt === createdAt &&
      JSON.stringify(existing.cloudFields) === JSON.stringify(cloudFields)
    )
      return existing;
    return {
      ...existing,
      title,
      originalText,
      sourceDescription: item.description,
      submittedBy,
      ...personnel,
      process,
      releaseId,
      releaseName,
      createdAt,
      cloudFields,
      revision: existing.revision + 1,
    };
  }
  return {
    id: item.businessNo,
    projectId,
    releaseId,
    releaseName,
    title,
    originalText,
    sourceDescription: item.description,
    submittedBy,
    ...personnel,
    process,
    createdAt,
    cloudFields,
    documentPath: aireqMaterialPath(item.businessNo, "requirements.md"),
    revision: 1,
    srIds: [],
    sessions: [
      sessionRef(
        projectId,
        item.businessNo,
        productionStore().zone === "red" ? "solution" : "requirements",
      ),
    ],
    documentHistory: [],
    documentReviews: [],
  };
}

export function projectionForRed(
  source: ReceivedCatalogue | undefined,
  state: WorkflowState,
): AIReqCatalogue {
  const directory = source?.projects ?? [];
  const details = new Map(
    directory.map((project) => [
      project.id,
      new Map(project.requirements.map(({ source: ir }) => [ir.businessNo, ir])),
    ]),
  );
  return {
    projects: directory.map(projectSettingsForSource),
    details,
    failures: [],
    requirements: state.requirements.filter((ir) => details.get(ir.projectId)?.has(ir.id)),
  };
}

export function mergeRedSnapshot(
  state: WorkflowState,
  accepted: TransferPackage,
  previous: TransferPackage | undefined,
) {
  const next = structuredClone(state);
  const changedDocuments: RequirementGroup[] = [];
  let activityChanged = false;
  const priorBodies = new Map<string, { markdown: string; version: number }>();
  const priorFormat = previous?.data.format ?? 1;
  for (const project of previous?.data.projects ?? []) {
    for (const item of project.requirements) {
      const body = confirmedRequirementBody(item, priorFormat);
      if (body)
        priorBodies.set(`${project.id}\u0000${item.source.businessNo}`, {
          markdown: body.markdown,
          version: body.version,
        });
    }
  }
  const byProject = new Map<string, Map<string, RequirementGroup>>();
  for (const known of next.requirements) {
    const rows = byProject.get(known.projectId) ?? new Map<string, RequirementGroup>();
    rows.set(known.id, known);
    byProject.set(known.projectId, rows);
  }
  next.projects = accepted.data.projects.map(projectSettingsForSource);
  for (const project of accepted.data.projects) {
    const rows = byProject.get(project.id) ?? new Map<string, RequirementGroup>();
    for (const item of project.requirements) {
      const { source: ir, domainName } = item;
      const record = mergeSourceRequirement(project.id, ir, domainName, rows.get(ir.businessNo));
      const key = `${project.id}\u0000${ir.businessNo}`;
      // 旧格式、草稿版本或比已接纳版本更旧的包只更新目录，不带入正文。
      const body = confirmedRequirementBody(item, accepted.data.format);
      const prior = priorBodies.get(key);
      const currentVersion = record.irDocument?.version;
      if (
        !body ||
        (prior !== undefined && body.version < prior.version) ||
        (currentVersion !== undefined && body.version < currentVersion)
      ) {
        rows.set(ir.businessNo, record);
        continue;
      }
      const previousActivity = record.irDocument;
      const changedActivity =
        !previousActivity ||
        previousActivity.version !== body.irDocument.version ||
        previousActivity.lastConfirmedVersion !== body.irDocument.lastConfirmedVersion ||
        previousActivity.updatedAt !== body.irDocument.updatedAt;
      if (changedActivity) {
        record.irDocument = body.irDocument;
        activityChanged = true;
      }
      if (body.markdown !== prior?.markdown) {
        record.revision++;
        changedDocuments.push(record);
      } else if (changedActivity) record.revision++;
      rows.set(ir.businessNo, record);
    }
    byProject.set(project.id, rows);
  }
  next.requirements = [...byProject.values()].flatMap((rows) => [...rows.values()]);
  return { next, changedDocuments, activityChanged };
}
