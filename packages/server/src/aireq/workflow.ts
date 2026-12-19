import {
  hasDevelopmentOrTestingRole,
  hasDevelopmentAccess,
  type AIReqAllowlist,
  type AIReqCommand,
  type AIReqCommandTarget,
  type AIReqDiscussionAgent,
  type AIReqFileVersion,
  type AIReqObjectRef,
  type AIReqOperationReceipt,
  type AIReqProjectRole,
  type AIReqProjectRoleImportResult,
  type AIReqRequirementOperation,
  type AIReqRestoreDocumentInput,
  type AIReqRemoteWorkflow,
  type AIReqWorkflowResult,
  type AIReqWorkflowTarget,
  type AIReqWorkflowView,
  type AIReqWorkspace,
} from "@zcode/services/aireq";
import { Emitter } from "@zcode/rpc";
import { diagnosticOperationId } from "../diagnostic-operation.js";
import { businessRule } from "./errors.js";
import { onProductionOpen, productionStore, type ProductionStore } from "./production-store.js";
import { createRedZoneReceiver } from "./zone-receiver.js";
import {
  createServiceLogger, diagnosticError, type DiagnosticError,
} from "@zcode/services/logger";
import type { TransferSource } from "./file-exchange.js";
import type { RequirementGroup, WorkflowState } from "./workflow-state.js";
import {
  projectNativeContext,
  projectDirectory,
  projectLiveDocuments,
  projectRequirementSummaries,
  projectRequirement,
  projectSummary,
  readProjectWorkspace,
  readProjectWorkspaces,
} from "./workflow-queries.js";
import { getEmployeeId, isEmployeeId } from "./identity.js";
import {
  readProjectSetting,
  configuredStorageDirectory,
  projectSettingsForSource,
  readProjectSettings,
  syncProjectNames,
} from "./project-settings.js";
import {
  buildRequirementList,
  mergeCatalogue,
  mergeSourceRequirement,
  type AIReqCatalogue,
} from "./catalogue-source.js";
import {
  assertDirectoryAccount,
  isAIReqAdministrator,
  readAllowlistWorkbook,
  readDirectoryAccount,
  readDirectoryEmployeeNumber,
  readEmployeeName,
  readOperationEmployee,
} from "./system-allowlist.js";
import { readOmpDefaultModel } from "./agent-models.js";
import { readAgentPrompt } from "./personalization.js";
import {
  readCloudDragonProjects,
  cloudDragonRequirementDetails,
  type AIReqCloudDomain,
  type CloudDragonRequirement,
  readCloudDragonRequirements,
} from "./clouddragon.js";
import { readRequirementEdits } from "./requirement-operations.js";
import { applyProposalMutation } from "./proposal-mutations.js";
import { readDocumentSnapshot } from "./document-versions.js";
import {
  prepareNativeIrDirectory,
  projectDocumentDirectory,
  projectFileDiagnostic,
  publishImportedRequirement,
  queueSharedDocument,
  sharedPublicationPrefix,
} from "./project-files.js";
import { validateDocumentVersion } from "./document-validation.js";
import type { DocumentReviewRun } from "./document-review.js";
import { createDocumentWorkflowActions, type WorkflowActionDiagnostic } from "./workflow-document-actions.js";
import { changedMaterials, readManagedMaterialDigests, restoreMaterial } from "./document-restore.js";

let state: WorkflowState = {
  revision: 0,
  projects: [],
  projectRoleMembers: [],
  requirements: [],
};
export const workflowChanges = new Emitter<void>();
const exchangeLog = createServiceLogger("aireq.exchange");
const logger = createServiceLogger("aireq.workflow");

onProductionOpen((store) => {
  type StoredRoleMember = WorkflowState["projectRoleMembers"][number];
  type LegacyRoleMember = Omit<StoredRoleMember, "employeeNumber"> & { employeeId: string };
  const persisted = store.get<
    Omit<WorkflowState, "projectRoleMembers"> & {
      projectRoleMembers: (StoredRoleMember | LegacyRoleMember)[];
    }
  >("workflow");
  if (!persisted) return;
  let needsSave = false;
  const allowlist = store.get<AIReqAllowlist>("systemAllowlist");
  const existingAccounts = new Map(
    allowlist?.members.map(({ account, employeeNumber }) => [account, employeeNumber]),
  );
  const projectRoleMembers = persisted.projectRoleMembers.flatMap((entry) => {
    if ("employeeNumber" in entry) return [entry];
    // 旧授权只有账号。首次迁移时只绑定现有白名单已知人员，避免以后误授给复用账号。
    needsSave = true;
    const employeeNumber = existingAccounts.get(entry.employeeId);
    return employeeNumber ? [{ projectId: entry.projectId, role: entry.role, employeeNumber }] : [];
  });
  const saved: WorkflowState = { ...persisted, projectRoleMembers };
  for (const requirement of saved.requirements) {
    for (const review of requirement.documentReviews) {
      if (review.status !== "running") continue;
      review.status = "failed";
      review.report = "服务重启中断了本次评审，请重新发起。";
      needsSave = true;
    }
  }
  if (needsSave) {
    saved.revision += 1;
    store.set("workflow", saved);
  }
  state = saved;
  // 投递留到接收端启动后：先恢复已接纳来源，再消费待投递队列。
});

/** 同一个业务 owner 的事务入口；失败或未产生变更时保留原工作流。 */
function mutateWorkflowState(
  update: (next: WorkflowState) => boolean,
  commitReceipt?: (next: WorkflowState) => void,
  beforeCommit?: () => void,
): WorkflowState {
  const next = structuredClone(state);
  next.revision += 1;
  if (!update(next)) return state;
  beforeCommit?.();
  const store = productionStore();
  store.db.transaction(() => {
    store.set("workflow", next);
    commitReceipt?.(next);
  })();
  state = next;
  workflowChanges.fire();
  return next;
}

const documentActions = createDocumentWorkflowActions({
  logger,
  current: () => state,
  requireSolutionAccess,
  createReceipt: createWorkflowReceipt,
  mutate: mutateWorkflowState,
});
export const { retryWorkflowMaterial, settleDocumentReview } = documentActions;

export function readWorkflowRevision(): number {
  return state.revision;
}

async function refreshProjectList(): Promise<void> {
  const cloudProjects = await readCloudDragonProjects();
  const projects = cloudProjects.map(projectSettingsForSource);
  if (JSON.stringify(projects) !== JSON.stringify(state.projects)) {
    const next = { ...state, projects, revision: state.revision + 1 };
    productionStore().set("workflow", next);
    state = next;
  }
  syncProjectNames(cloudProjects);
}

async function refreshRequirements(
  projectId: string,
): Promise<{ items: CloudDragonRequirement[]; domains: AIReqCloudDomain[] }> {
  const { items, domainNames } = await readCloudDragonRequirements(projectId);
  // ir list --all 返回项目的全部需求域，空域也供新建需求选择。
  const domains: AIReqCloudDomain[] = [...domainNames].map(([id, name]) =>
    name ? { id, name } : { id },
  );
  if (!readProjectSetting(projectId)) throw businessRule("云龙目录已不包含此项目，请重新选择。");
  const current = state.requirements.filter((row) => row.projectId === projectId);
  const byId = new Map(current.map((row) => [row.id, row]));
  const requirements = items.map((item) =>
    mergeSourceRequirement(
      projectId,
      item,
      domainNames.get(item.domain),
      byId.get(item.businessNo),
    ),
  );
  const activeIds = new Set(requirements.map((row) => row.id));
  const active = current.filter((row) => activeIds.has(row.id));
  if (
    requirements.every((row, index) => row === active[index]) &&
    active.length === requirements.length
  )
    return { items, domains };

  const next = {
    ...state,
    revision: state.revision + 1,
    requirements: state.requirements
      .filter((row) => row.projectId !== projectId || !activeIds.has(row.id))
      .concat(requirements),
  };
  productionStore().set("workflow", next);
  state = next;
  return { items, domains };
}

export type { AIReqCatalogue } from "./catalogue-source.js";

let catalogueRead: Promise<AIReqCatalogue> | undefined;
let catalogueCompletedAt: number | undefined;
let previousCatalogue: AIReqCatalogue | undefined;

export async function invalidateCloudCatalogueAfterEdit() {
  // 已在途的项目列表读取可能早于云龙提交，不能供下一次刷新或新页面复用。
  await catalogueRead?.catch(() => undefined);
  catalogueRead = undefined;
}

const redZone = createRedZoneReceiver({
  current: () => state,
  install: (next) => {
    state = next;
  },
  queueShared: queueSharedPublication,
  restore: publishQueuedRedInputs,
  notify: (store, source) => {
    publishQueuedRedInputs(store, source);
    workflowChanges.fire();
  },
});
export const startRedZoneImport = redZone.start;

export function readCatalogue(explicitRefresh = false): Promise<AIReqCatalogue> {
  const store = productionStore();
  publishQueuedRedInputs(store, explicitRefresh ? "manual" : "automatic");
  if (store.zone === "red") return redZone.read(store, explicitRefresh);
  if (
    catalogueRead &&
    // 显式刷新继续合并在途读取，但不能复用已完成的快照，否则用户修正云龙数据后仍读到旧归属。
    (catalogueCompletedAt === undefined ||
      (!explicitRefresh && performance.now() - catalogueCompletedAt < 3_000))
  )
    return catalogueRead;
  catalogueCompletedAt = undefined;
  catalogueRead = (async () => {
    try {
      await refreshProjectList();
    } catch (error) {
      logger.warn(undefined, "Workbench catalogue project list failed", {
        operation: "readCatalogue", stage: "project-list", error: diagnosticError(error),
      });
      throw error;
    }
    const projects = state.projects;
    const projectIds = projects.map(({ id }) => id);
    const reads = await Promise.allSettled(projectIds.map(refreshRequirements));
    const details = new Map<string, ReadonlyMap<string, CloudDragonRequirement>>();
    const domains = new Map<string, readonly AIReqCloudDomain[]>();
    const failures: string[] = [];
    let retained = 0;
    const failureReasons = new Map<string, DiagnosticError>();
    reads.forEach((result, index) => {
      const id = projectIds[index]!;
      if (result.status === "fulfilled") {
        details.set(id, new Map(result.value.items.map((ir) => [ir.businessNo, ir])));
        domains.set(id, result.value.domains);
      } else {
        failures.push(id);
        const error = diagnosticError(result.reason);
        failureReasons.set(JSON.stringify(error), error);
        const prior = previousCatalogue?.details.get(id);
        if (prior) {
          retained++;
          details.set(id, prior);
        }
        const priorDomains = previousCatalogue?.domains?.get(id);
        if (priorDomains) domains.set(id, priorDomains);
      }
    });
    if (failures.length) {
      logger.warn(undefined, "Workbench catalogue returned incomplete project data", {
        operation: "readCatalogue",
        stage: "project-requirements",
        failedProjects: failures.length,
        successfulProjects: projects.length - failures.length,
        retainedProjects: retained,
        errors: [...failureReasons.values()],
      });
    }
    previousCatalogue = {
      projects,
      requirements: state.requirements.filter(({ projectId, id }) =>
        details.get(projectId)?.has(id),
      ),
      details,
      domains,
      failures,
    };
    return previousCatalogue;
  })().finally(() => {
    catalogueCompletedAt = performance.now();
  });
  return catalogueRead;
}

/** 创建需求时校验目标项目与需求域都来自当前页的云龙目录。 */
export function requireCloudDragonDomain(
  projectId: string,
  domainId: string,
  catalogue: AIReqCatalogue,
): void {
  if (!catalogue.projects.some(({ id }) => id === projectId))
    throw businessRule("当前项目不在云龙目录中，请刷新项目后重试。");
  if (!catalogue.domains?.get(projectId)?.some((domain) => domain.id === domainId))
    throw businessRule("该需求域不属于当前项目，请刷新项目后重试。");
}

export function requireCatalogueRequirement(
  { projectId, irId }: AIReqObjectRef,
  catalogue: AIReqCatalogue,
) {
  const item = catalogue.details.get(projectId)?.get(irId);
  if (!item) throw businessRule("当前项目不存在该需求。");
  return item;
}

export function projectIRRequirementDetails(target: AIReqObjectRef, ir: CloudDragonRequirement) {
  const operationHistory: AIReqRequirementOperation[] = readRequirementEdits(target).map(
    (operation) => ({ ...operation, ...readOperationEmployee(operation) }),
  );
  if (productionStore().zone === "yellow") {
    const requirement = state.requirements.find(
      (row) => row.projectId === target.projectId && row.id === target.irId,
    );
    for (const { number, confirmation } of requirement?.documentHistory ?? []) {
      if (!confirmation) continue;
      operationHistory.push({
        type: "confirmRequirements",
        id: `confirm-requirements:${number}`,
        ...readOperationEmployee(confirmation),
        occurredAt: confirmation.confirmedAt,
        version: number,
      });
    }
  }
  operationHistory.sort((first, second) => second.occurredAt.localeCompare(first.occurredAt));
  return { ...cloudDragonRequirementDetails(ir), operationHistory };
}

export function readIRRequirementDetails(target: AIReqObjectRef, catalogue: AIReqCatalogue) {
  return projectIRRequirementDetails(target, requireCatalogueRequirement(target, catalogue));
}

export function captureRequirementList(catalogue: AIReqCatalogue) {
  return buildRequirementList(catalogue, state.requirements);
}

export function readImportedProjectRequirementIds(projectId: string): string[] {
  const ids: string[] = [];
  for (const item of state.requirements) {
    if (
      item.projectId === projectId &&
      redZone.readImportedRequirement(projectId, item.id) !== undefined
    )
      ids.push(item.id);
  }
  return ids;
}

function queueSharedPublication(
  store: ProductionStore,
  next: WorkflowState,
  requirement: RequirementGroup,
  sequence: number,
) {
  if (!next.projects.some((p) => p.id === requirement.projectId && p.storageDirectory)) return;
  queueSharedDocument(store, requirement.projectId, requirement.id, sequence);
}

let priorLandingFailures: Set<string> | undefined;

function publishQueuedRedInputs(store: ProductionStore, source: TransferSource = "automatic") {
  if (store.zone !== "red") return;
  type QueuedDocument = AIReqObjectRef & { sequence?: number };
  let entries: [string, QueuedDocument][];
  try {
    entries = store.entries<QueuedDocument>(sharedPublicationPrefix);
  } catch (error) {
    exchangeLog.warn(undefined, "Transfer document queue unreadable", {
      operation: "land", source, stage: "read-queue", error: diagnosticError(error),
    });
    throw error;
  }
  if (!entries.length) {
    priorLandingFailures = undefined;
    return;
  }
  const landed = new Map<number | undefined, number>();
  let failures: Set<string> | undefined;
  // 只消费接收与配置投递队列；本区方案文件由 OMP 原地维护，不再重发布材料。
  for (const [key, target] of entries) {
    const sequence = target.sequence ?? redZone.importedSequence();
    let stage = "resolve-directory";
    let directoryError: unknown;
    try {
      const directory = configuredStorageDirectory(target.projectId);
      // 根因：目录未配置、来源暂不可读或写入失败时原删除会让待投递正文永久丢失。
      if (!directory) continue;
      const content = redZone.readImportedRequirement(target.projectId, target.irId);
      if (content === undefined) continue;
      const documents = projectDocumentDirectory(directory, directory, (error) => {
        directoryError = error;
      });
      stage = "write-document";
      publishImportedRequirement(documents, target.irId, content);
      // 写盘成功后才清原队列项；失败或中断保留记录，沿原重试路径补投。
      stage = "clear-queue";
      store.db.query("DELETE FROM records WHERE name=?").run(sharedPublicationPrefix + key);
      landed.set(sequence, (landed.get(sequence) ?? 0) + 1);
    } catch (error) {
      const failure = { sequence, stage, error: projectFileDiagnostic(directoryError ?? error) };
      const signature = JSON.stringify(failure);
      if (failures?.has(signature)) continue;
      (failures ??= new Set()).add(signature);
      // 同一待投递故障仍会重试，但工作台轮询不重复记录相同原因。
      if (!priorLandingFailures?.has(signature))
        exchangeLog.warn(undefined, "Transfer document awaiting retry", {
          operation: "land", source, ...failure,
        });
    }
  }
  priorLandingFailures = failures;
  for (const [sequence, documentCount] of landed) {
    exchangeLog.info(undefined, "Transfer documents landed", {
      operation: "land", source, sequence, stage: "landed", documentCount,
    });
  }
}

export function prepareDocumentWorkspace(projectId: string, irId: string): string {
  let stage = "resolve-directory";
  let directoryError: unknown;
  try {
    const project = readProjectSetting(projectId);
    if (!project?.storageDirectory) throw businessRule("请先在项目设置中配置工作目录。");
    const documents = projectDocumentDirectory(project.storageDirectory, project.workDirectory, (error) => {
      directoryError = error;
    });
    // 接收与配置队列负责投递需求正文；这里只纠正旧版托管的目录链接。
    stage = "prepare-directory";
    prepareNativeIrDirectory(documents, irId);
    return project.storageDirectory;
  } catch (error) {
    logger.warn(undefined, "Document workspace preparation failed", {
      operation: "prepareDocumentWorkspace", stage, error: projectFileDiagnostic(directoryError ?? error),
    });
    throw error;
  }
}

export function requireWorkflowRequirement({ projectId, irId }: AIReqObjectRef) {
  const requirement = state.requirements.find(
    (item) => item.projectId === projectId && item.id === irId,
  );
  if (!requirement) throw businessRule("当前项目不存在该需求。");
  return requirement;
}

export function beginManagedMaterialTurn(target: AIReqObjectRef, phase: AIReqDiscussionAgent) {
  const group = requireWorkflowRequirement(target);
  // 新回合开始即作废上轮基线，不能在助手改稿期间恢复。
  if (group.documentRestore) updateRestoreTarget(target, (row) => { delete row.documentRestore; });
  return readManagedMaterialDigests(group, phase);
}

function updateRestoreTarget(
  target: AIReqObjectRef,
  change: (group: RequirementGroup) => void,
  commitReceipt?: () => void,
) {
  mutateWorkflowState((next) => {
    const group = next.requirements.find((row) => row.projectId === target.projectId && row.id === target.irId);
    if (!group) throw businessRule("当前项目不存在该需求。");
    change(group);
    return true;
  }, commitReceipt);
}

export function recordDocumentRestoreBaseline(
  target: AIReqObjectRef,
  phase: AIReqDiscussionAgent,
  sessionId: string,
  before: readonly AIReqFileVersion[],
): boolean {
  const group = requireWorkflowRequirement(target);
  if (group.sessions.find((ref) => ref.phase === phase)?.sessionId !== sessionId) return false;
  const files = changedMaterials(group, phase, before);
  if (!files?.length) return false;
  updateRestoreTarget(target, (row) => {
    row.documentRestore = { sessionId, capturedAt: new Date().toISOString(), files };
  });
  return true;
}

export function restoreDocumentVersion(input: AIReqRestoreDocumentInput, commitReceipt: () => void): void {
  requireSolutionAccess(input.projectId);
  // 基线消耗与回执一并提交，不能让成功状态因缺少回执而无法重试。
  updateRestoreTarget(input, (group) => restoreMaterial(group, input), commitReceipt);
}

export function validateCurrentDocumentVersion(target: AIReqObjectRef) {
  const requirement = requireWorkflowRequirement(target);
  requireSolutionAccess(target.projectId);
  return validateDocumentVersion(requirement, readDocumentSnapshot(requirement));
}

export function readNativeSessionContext(sessionId: string) {
  const context = projectNativeContext(state, sessionId);
  if (
    context &&
    context.ref.phase !== (productionStore().zone === "red" ? "solution" : "requirements")
  )
    throw businessRule("该会话不属于当前部署区。");
  return context;
}

export function readProjectDirectory() {
  return projectDirectory(state);
}
export function readAIReqProjectWorkspace(projectId?: string, catalogue?: AIReqCatalogue) {
  return readProjectWorkspace(projectId, catalogue?.projects);
}
export function readAIReqProjectWorkspaces(
  catalogue?: AIReqCatalogue,
): Record<string, AIReqWorkspace> {
  return readProjectWorkspaces(catalogue?.projects);
}
export function notifyProjectSettingsChanged(): void {
  mutateWorkflowState((next) => {
    next.projects = readProjectSettings().projects;
    return true;
  });
  publishQueuedRedInputs(productionStore());
}

function activeProjectRoleMembers(source: WorkflowState) {
  return source.projectRoleMembers.flatMap(({ employeeNumber, projectId, role }) => {
    const employeeId = readDirectoryAccount(employeeNumber);
    return employeeId ? [{ projectId, employeeId, employeeNumber, role }] : [];
  });
}

function assertAssignableProjectRoleAccount(account: string, where?: string) {
  // 启动追加的管理员也可能在系统白名单中，但其隐含权限不应写入项目名单。
  if (isAIReqAdministrator(account))
    throw businessRule(`${where ? `${where}：` : ""}管理员已拥有所有项目的开发和测试权限。`);
}

export async function importProjectRoleMembers(
  projectId: string,
  role: AIReqProjectRole,
  bytes: Uint8Array,
): Promise<AIReqProjectRoleImportResult> {
  if (!isAIReqAdministrator(getEmployeeId()))
    throw businessRule("只有管理员可以修改项目角色名单。");
  if (!readProjectSetting(projectId)) throw businessRule("请选择已有项目。");
  const rows = await readAllowlistWorkbook(bytes);
  // 文件解析期间项目和白名单都可能变化，核对后直接进入同一个工作流事务。
  if (!readProjectSetting(projectId)) throw businessRule("当前项目不存在，请重新选择。");
  const existing = new Set(
    state.projectRoleMembers
      .filter((entry) => entry.projectId === projectId && entry.role === role)
      .map(({ employeeNumber }) => employeeNumber),
  );
  const additions = rows.flatMap(({ member: { account, employeeNumber }, where }) => {
    if (readDirectoryAccount(employeeNumber) !== account)
      throw businessRule(`${where}的账号和工号与系统白名单不匹配，请核对后重新导入。`);
    assertAssignableProjectRoleAccount(account, where);
    return existing.has(employeeNumber) ? [] : [{ projectId, role, employeeNumber }];
  });
  if (additions.length) {
    mutateWorkflowState((next) => {
      next.projectRoleMembers.push(...additions);
      return true;
    });
  }
  return { added: additions.length, skipped: rows.length - additions.length };
}

export function requireDevelopmentAccess(projectId?: string): void {
  if (
    !hasDevelopmentAccess(
      {
        projectRoleMembers: activeProjectRoleMembers(state),
        roleAdministrator: isAIReqAdministrator(getEmployeeId()),
      },
      getEmployeeId(),
      projectId,
    )
  )
    throw businessRule("只有开发成员可以执行此操作。");
}
export function canAccessSolution(projectId: string): boolean {
  return hasDevelopmentOrTestingRole(
    {
      projectRoleMembers: activeProjectRoleMembers(state),
      roleAdministrator: isAIReqAdministrator(getEmployeeId()),
    },
    projectId,
    getEmployeeId(),
  );
}

export function requireSolutionAccess(projectId: string): void {
  if (!canAccessSolution(projectId)) throw businessRule("此操作需要当前项目的开发或测试角色。");
}

function bindDiscussion(projectId: string, irId: string, phase: AIReqDiscussionAgent): void {
  const index = state.requirements.findIndex(
    (item) => item.projectId === projectId && item.id === irId,
  );
  const requirement = state.requirements[index];
  if (!requirement) return;
  const ref = requirement.sessions.find((item) => item.phase === phase);
  if (!ref || ref.runtimeModel) return;
  // 目录、评论和历史材料只需读取。缺少可用模型时，应由真正的发送操作报错。
  const runtimeModel = readOmpDefaultModel();
  if (!runtimeModel) return;

  const bound = { ...ref, runtimeModel, promptSnapshot: readAgentPrompt(phase) };
  const requirements = state.requirements.slice();
  requirements[index] = {
    ...requirement,
    sessions: requirement.sessions.map((item) => (item === ref ? bound : item)),
  };
  // 目录预留 ID 不应锁定配置。首次讨论只更新 canonical 引用，让旧目录重合并而不推进业务 revision。
  const next = { ...state, requirements };
  productionStore().set("workflow", next);
  state = next;
}

export function ensureProductionDiscussionBinding(sessionId: string): void {
  const target = readNativeSessionContext(sessionId);
  if (!target) throw businessRule("会话不属于当前需求。");
  if (!target.ref.runtimeModel) {
    bindDiscussion(target.ref.projectId, target.ref.irId, target.ref.phase);
    if (!readNativeSessionContext(sessionId)?.ref.runtimeModel)
      throw businessRule("OMP 默认模型不可用，请检查服务端 OMP 配置。");
  }
}

export function readWorkflowState(
  { projectId, irId, discussionPhase }: AIReqWorkflowTarget,
  catalogue: AIReqCatalogue,
  bindSession: boolean,
): Pick<AIReqRemoteWorkflow, "view" | "session"> {
  const activePhase = productionStore().zone === "red" ? "solution" : "requirements";
  if (bindSession && irId && discussionPhase && discussionPhase !== activePhase)
    throw businessRule("该会话不属于当前部署区。");
  discussionPhase ??= activePhase;
  const visible = catalogue.projects.some(({ id }) => id === projectId);
  const solution = projectId !== undefined && canAccessSolution(projectId);
  if (visible && projectId && irId && catalogue.details.get(projectId)?.has(irId)) {
    if (bindSession) bindDiscussion(projectId, irId, discussionPhase);
  }
  const source = mergeCatalogue(catalogue, state);
  const requirements = visible
    ? source.requirements.filter((item) => item.projectId === projectId)
    : [];
  const { liveFacts, materials, srs } = projectLiveDocuments(requirements);
  const view: AIReqWorkflowView = {
    revision: source.revision,
    roleAdministrator: isAIReqAdministrator(getEmployeeId()),
    employeeName: readEmployeeName(getEmployeeId()),
    employeeNumber: readDirectoryEmployeeNumber(getEmployeeId()),
    projectRoleMembers: activeProjectRoleMembers(source).map((member) => ({
      ...member,
      name: readEmployeeName(member.employeeId),
    })),
    projects: source.projects.map((project) => {
      const summary = projectSummary(project);
      const domains = catalogue.domains?.get(project.id);
      return domains ? { ...summary, domains: domains.map((domain) => ({ ...domain })) } : summary;
    }),
    ...projectRequirementSummaries(source),
    ...(catalogue?.failures.length ? { releaseReadFailures: catalogue.failures } : {}),
    requirements: requirements.map((item) =>
      projectRequirement(item, solution, liveFacts.get(item)),
    ),
    srs,
    materials,
  };
  return {
    view,
    session: irId
      ? view.requirements
          .find((item) => item.id === irId)
          ?.sessions.find((item) => item.phase === discussionPhase)
      : undefined,
  };
}

/** Validate and commit a business command in the single workflow owner. */
export function applyWorkflowAction(
  action: AIReqCommand,
  selection: AIReqCommandTarget,
  commitReceipt?: (result: AIReqWorkflowResult) => void,
): { result: AIReqWorkflowResult; review?: DocumentReviewRun } {
  const diagnostic: WorkflowActionDiagnostic = { stage: "validate" };
  try {
    return applyWorkflowActionInOwner(action, selection, commitReceipt, diagnostic);
  } catch (error) {
    logger.warn(undefined, "Workflow command failed", {
      operation: action.type, operationId: diagnosticOperationId(action.operationId),
      stage: diagnostic.stage,
      error: projectFileDiagnostic(diagnostic.stage === "read-document-snapshot" ? diagnostic.directoryError ?? error : error),
    });
    throw error;
  }
}

function createWorkflowReceipt(
  action: AIReqCommand,
  irId?: string,
): AIReqOperationReceipt {
  const at = new Date().toISOString();
  return {
    operationId: action.operationId,
    actorEmployeeId: getEmployeeId(),
    type: action.type,
    status: "completed",
    startedAt: at,
    completedAt: at,
    revision: state.revision + 1,
    ...(irId === undefined ? {} : { irId }),
  };
}

function applyWorkflowActionInOwner(
  action: AIReqCommand,
  selection: AIReqCommandTarget,
  commitReceipt: ((result: AIReqWorkflowResult) => void) | undefined,
  diagnostic: WorkflowActionDiagnostic,
): { result: AIReqWorkflowResult; review?: DocumentReviewRun } {
  const targetProjectId = action.projectId ?? selection.projectId ?? "";
  if (action.type === "reviewDocuments" || action.type === "confirmDocumentVersion")
    return documentActions.apply(action, targetProjectId, action.irId ?? selection.irId, diagnostic, commitReceipt);

  if (!isAIReqAdministrator(getEmployeeId()))
    throw businessRule("只有管理员可以修改项目角色名单。");
  if (!readProjectSetting(action.projectId) || !isEmployeeId(action.employeeId))
    throw businessRule("请选择已有项目并输入有效工号。");
  assertAssignableProjectRoleAccount(action.employeeId);
  const roleEmployeeNumber = assertDirectoryAccount(action.employeeId);
  const exists = state.projectRoleMembers.some(
    (entry) =>
      entry.projectId === action.projectId &&
      entry.employeeNumber === roleEmployeeNumber &&
      entry.role === action.role,
  );
  if (action.type === "addProjectRoleMember" && exists)
    throw businessRule("该工号已在当前角色名单中。");
  if (action.type === "removeProjectRoleMember" && !exists)
    throw businessRule("该工号已不在当前角色名单中，请重新读取。");

  const result: AIReqWorkflowResult = { projectId: targetProjectId, receipt: createWorkflowReceipt(action) };
  diagnostic.stage = "apply";
  mutateWorkflowState(
    (next) => {
      applyProposalMutation(next, action, targetProjectId, roleEmployeeNumber);
      return true;
    },
    () => commitReceipt?.(result),
    () => { diagnostic.stage = "commit"; },
  );
  return { review: undefined, result };
}
