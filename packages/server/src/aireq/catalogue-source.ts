import { aireqMaterialPath } from "@zcode/services/aireq";
import { decodeHTMLStrict } from "entities";
import { cloudDragonProposalFields, type CloudDragonRequirement } from "./clouddragon.js";
import { sessionRef } from "./session-refs.js";
import { projectSettingsForSource } from "./project-settings.js";
import { productionStore } from "./production-store.js";
import type { ReceivedCatalogue, TransferPackage } from "./file-exchange.js";
import type { Project, RequirementGroup, WorkflowState } from "./workflow-state.js";

export interface AIReqCatalogue {
  projects: Project[];
  requirements: RequirementGroup[];
  details: ReadonlyMap<string, ReadonlyMap<string, CloudDragonRequirement>>;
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
  recoverQueuedBodies = false,
) {
  const next = structuredClone(state);
  const changedDocuments: RequirementGroup[] = [];
  let activityChanged = false;
  const priorMarkdown = new Map<string, string>();
  for (const project of previous?.data.projects ?? []) {
    for (const item of project.requirements) {
      if (item.markdown !== undefined)
        priorMarkdown.set(`${project.id}\u0000${item.source.businessNo}`, item.markdown);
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
    for (const { source: ir, domainName, markdown, irDocument } of project.requirements) {
      const record = mergeSourceRequirement(project.id, ir, domainName, rows.get(ir.businessNo));
      const previousBody = priorMarkdown.get(`${project.id}\u0000${ir.businessNo}`);
      const receivedBody = markdown ?? previousBody;
      if (receivedBody !== undefined) {
        const previousActivity = record.irDocument;
        const receivedActivity = irDocument ?? {};
        const changedActivity =
          !previousActivity ||
          previousActivity.version !== receivedActivity.version ||
          previousActivity.lastConfirmedVersion !== receivedActivity.lastConfirmedVersion ||
          previousActivity.updatedAt !== receivedActivity.updatedAt;
        if (changedActivity) {
          record.irDocument = receivedActivity;
          activityChanged = true;
        }
        if (receivedBody !== previousBody) {
          record.revision++;
          changedDocuments.push(record);
        } else if (recoverQueuedBodies) {
          // 已写盘未提交水位的恢复投递；发布端按字节比对，不会重复写文件。
          changedDocuments.push(record);
        } else if (changedActivity) record.revision++;
      }
      rows.set(ir.businessNo, record);
    }
    byProject.set(project.id, rows);
  }
  next.requirements = [...byProject.values()].flatMap((rows) => [...rows.values()]);
  return { next, changedDocuments, activityChanged };
}
