import { AsyncLocalStorage } from "node:async_hooks";
import { AIReqPresence } from "./presence.js";
import { digestValue } from "./content-digest.js";
import { businessRule } from "./errors.js";
import { readCloudDragonImage } from "./clouddragon-images.js";
import { productionStore } from "./production-store.js";
import { Emitter } from "@zcode/rpc";
import { IZCodeAgentService, type ServiceCollection } from "@zcode/services";
import { createServiceLogger, diagnosticError } from "@zcode/services/logger";
import { diagnosticOperationId } from "../diagnostic-operation.js";
import {
  IAIReqService as AIReqDescriptor,
  AIREQ_CONTRACT_VERSION,
  type AIReqIdentity,
  type AIReqHandoffStatus,
  type AIReqRequirementListSyncReceipt,
  type AIReqTeamModelsInput,
  type IAIReqService,
  type AIReqRemoteBootstrap,
  type AIReqRemoteEvent,
  type AIReqRemotePath,
  type AIReqRemoteArgs,
  type AIReqRemoteResult,
  type AIReqWorkflowTarget,
  type AIReqCommand,
  type AIReqCommandTarget,
  type AIReqWorkflowResult,
  type AIReqObjectRef,
  type AIReqRequirementFieldEdit,
  type AIReqCreateRequirementInput,
  type AIReqDeleteRequirementInput,
  type AIReqDocumentCommentPart,
  type AIReqRestoreDocumentInput,
} from "@zcode/services/aireq";
import { AIReqNativeBusiness } from "./native-business.js";
import {
  withAIReqIdentity, validateAIReqIdentity, currentIdentity,
  createAIReqConnectionEmployeeBinding, type AIReqConnectionEmployeeBinding,
} from "./identity.js";
import { AIREQ_BACKEND } from "./backend.js";
import {
  readWorkflowState,
  requireDevelopmentAccess,
  requireSolutionAccess,
  readIRRequirementDetails,
  projectIRRequirementDetails,
  requireCatalogueRequirement,
  requireCloudDragonDomain,
  requireWorkflowRequirement,
  readCatalogue,
  readWorkbenchCatalogue,
  assertCloudCatalogueCurrent,
  invalidateCloudCatalogueAfterEdit,
  type AIReqCatalogue,
  retryWorkflowMaterial,
  readAIReqProjectWorkspace,
  readAIReqProjectWorkspaces,
  readWorkflowRevision,
  validateCurrentDocumentVersion,
  restoreDocumentVersion,
  applyWorkflowAction,
  importProjectRoleMembers,
  workflowChanges,
  notifyProjectSettingsChanged,
  readImportedProjectRequirementIds,
  captureRequirementList,
  acknowledgeBasis,
  readRedHandoffStatus,
} from "./workflow.js";
import * as prompts from "./personalization.js";
import { addDocumentCommentPart } from "./document-comment-parts.js";
import { saveProjectRepository } from "./project-settings.js";
import {
  addCloudDragonComment,
  cloudDragonDeleteSupported,
  createCloudDragonRequirement,
  deleteCloudDragonRequirement,
  deleteCloudDragonComment,
  editCloudDragonRequirement,
  readCloudDragonComments,
  readCloudDragonEditableFields,
  withCloudDragonDiagnostic,
} from "./clouddragon.js";
import {
  clearRequirementMutation,
  moveRequirementEditHistory,
  readRequirementMutation,
  recordRequirementEdit,
  saveRequirementMutation,
} from "./requirement-operations.js";
import { installCloudRequirement } from "./catalogue-source.js";
import { validateAIReqRemoteCall } from "./validation.js";
import {
  assertAIReqEmployeeAllowed,
  readDirectoryEmployeeNumber,
  readEmployeeName,
  exportSystemAllowlist,
  importSystemAllowlist,
  onSystemAllowlistChanged,
  readSystemAllowlist,
  searchDirectoryPeople,
} from "./system-allowlist.js";
import { createProposalTablePreferencesStore } from "./proposal-table-preferences.js";
import type { RequirementListTransfer } from "./requirement-list-transfer.js";
import { HandoffQueue } from "./handoff-queue.js";
import { readYellowHandoffStatus } from "./handoff-sender.js";
import type { AIReqTeamModelSettings } from "./team-models.js";
import type { AIReqNativeReviewWork } from "./document-review.js";
import { DocumentReviewDispatcher } from "./document-review-dispatch.js";

const logger = createServiceLogger("aireq");
const exchangeLog = createServiceLogger("aireq.exchange");
const remoteOwners = new WeakMap<IAIReqService, AIReqService>();
const commands = [
  "addProjectRoleMember",
  "removeProjectRoleMember",
  "reviewDocuments",
  "confirmDocumentVersion",
] as const;

interface CataloguePage {
  catalogue?: AIReqCatalogue;
}
type StoredCommand = { digest: string; result: AIReqWorkflowResult };

const RECONNECT_GRACE_MS = 30 * 60_000;

/** The shared service instance outlives its connection scopes. */
export class AIReqService extends AIReqNativeBusiness implements IAIReqService {
  private readonly changed = new Emitter<AIReqRemoteEvent>();
  readonly onDidChange = this.changed.event;
  readonly presence = new AIReqPresence(
    (snapshot) => this.changed.fire({ type: "presence", snapshot }),
    readEmployeeName,
  );
  readonly remote: IAIReqService = {
    bootstrap: (identity) => this.bootstrap(identity),
    call: (identity, path, args) => this.call(identity, path, args),
    onDidChange: this.onDidChange,
  };
  private readonly pendingOperations = new Map<
    string,
    { digest: string; result?: Promise<unknown> }
  >();
  private readonly store = productionStore();
  private readonly currentPage = new AsyncLocalStorage<CataloguePage>();
  private readonly defaultPage: CataloguePage = {};
  private readonly pages = new Map<
    string,
    {
      page: CataloguePage;
      connections: number;
      cleanup?: ReturnType<typeof setTimeout>;
    }
  >();
  private readonly methods = new Map<string, (...args: unknown[]) => unknown>();
  private readonly handoff?: HandoffQueue;
  private readonly subscriptions: { dispose(): void }[];
  private readonly businessCalls = new Set<Promise<unknown>>();
  private acceptingCalls = true;

  constructor(requirementTransfer: RequirementListTransfer, teamModels?: AIReqTeamModelSettings) {
    super();
    const proposalTablePreferences = createProposalTablePreferencesStore(this.store);
    const syncing = new WeakMap<CataloguePage, Promise<AIReqRequirementListSyncReceipt>>();
    const notifyWorkflow = () => this.changed.fire({ type: "workflow" });
    if (this.store.zone === "yellow") {
      this.handoff = new HandoffQueue(
        this.store, requirementTransfer, () => readCatalogue(true), captureRequirementList, notifyWorkflow,
      );
    }
    remoteOwners.set(this.remote, this);
    this.subscriptions = [
      workflowChanges.event(notifyWorkflow),
      onSystemAllowlistChanged(() => {
        notifyWorkflow();
        this.presence.refreshEmployeeNames();
      }),
    ];
    const add = (path: string, fn: (...args: never[]) => unknown) =>
      this.methods.set(path, (...args) => Reflect.apply(fn, undefined, args));
    add("readPresence", () => this.presence.read());
    add("allowlist.read", readSystemAllowlist);
    add("allowlist.import", importSystemAllowlist);
    add("allowlist.export", exportSystemAllowlist);
    add("projectRoles.import", importProjectRoleMembers);
    add("directory.searchPeople", searchDirectoryPeople);
    add("readRequirementDetails", async (target: AIReqObjectRef) =>
      readIRRequirementDetails(target, await this.catalogueForPage()),
    );
    const editTarget = async (target: AIReqObjectRef, page: CataloguePage) => {
      if (this.store.zone !== "yellow") throw businessRule("红区 IR 字段来自交接，只能查看。");
      requireSolutionAccess(target.projectId);
      const catalogue = await this.catalogueForPage(false, page);
      assertCloudCatalogueCurrent(catalogue, target.projectId);
      const { domain } = requireCatalogueRequirement(target, catalogue);
      return { ...target, domain };
    };
    const editingRequirements = new Set<string>();
    const mutateRequirement = async (
      input: AIReqCreateRequirementInput | AIReqDeleteRequirementInput,
    ) => {
      if (this.store.zone !== "yellow") throw businessRule("红区只能查看交接的需求。");
      const actor = currentIdentity()!;
      const { projectId, operationId } = input;
      requireSolutionAccess(projectId);
      const previous = readRequirementMutation(actor, operationId, input);
      if (previous) return previous;
      const catalogue = (this.currentPage.getStore() ?? this.defaultPage).catalogue;
      if (!catalogue) throw businessRule("请先加载当前项目后再操作。");
      assertCloudCatalogueCurrent(catalogue, projectId);
      if ("domainId" in input) requireCloudDragonDomain(projectId, input.domainId, catalogue);
      const deletion = "irId" in input
        ? { projectId, irId: input.irId, domain: requireCatalogueRequirement(input, catalogue).domain }
        : undefined;
      const key = deletion && JSON.stringify([projectId, deletion.irId]);
      if (key && editingRequirements.has(key)) throw businessRule("该需求正在处理，请稍后操作。");
      // 云龙不参与本地事务；先留下待核对回执，防止断线或重启后再次创建或删除。
      saveRequirementMutation(actor, operationId, input, { status: "pending" });
      if (key) editingRequirements.add(key);
      try {
        const result = await ("domainId" in input
          ? createCloudDragonRequirement(input)
          : deleteCloudDragonRequirement(deletion!)
        ).catch((error) => {
          // 已调用但结果未知时端口返回 pending；仅明确未提交才可释放操作编号。
          clearRequirementMutation(actor, operationId);
          throw error;
        });
        saveRequirementMutation(actor, operationId, input, result);
        await invalidateCloudCatalogueAfterEdit();
        return result;
      } finally {
        if (key) editingRequirements.delete(key);
      }
    };
    add("requirements.create", mutateRequirement);
    add("requirements.delete", mutateRequirement);
    add("requirements.editableFields", async (target: AIReqObjectRef) => {
      const page = this.currentPage.getStore() ?? this.defaultPage;
      const scope = await editTarget(target, page);
      return readCloudDragonEditableFields(
        scope,
        (page.catalogue?.synchronizedDetails ?? page.catalogue?.details)?.get(target.projectId),
      );
    });
    add(
      "requirements.editField",
      async (target: AIReqObjectRef, edit: AIReqRequirementFieldEdit) => {
        const page = this.currentPage.getStore() ?? this.defaultPage;
        const key = JSON.stringify([target.projectId, target.irId]);
        if (editingRequirements.has(key)) throw businessRule("此需求正在保存，请稍后操作。");
        editingRequirements.add(key);
        try {
          const scope = await editTarget(target, page);
          const { ir, status, changes } = await editCloudDragonRequirement(
            scope,
            edit,
            page.catalogue?.domains?.get(scope.projectId),
          );
          await invalidateCloudCatalogueAfterEdit();
          let projectId = target.projectId;
          // 云龙 update 回执不含项目归属。目录定位失败时只在现有目录能唯一确认目标域属于某项目时搬移并记史，
          // 确认不了就仍记在旧业务号键下，宁可不显示在新位置也不丢审计，绝不按猜测量绑定跨项目。
          const recordHistory = (destination: AIReqObjectRef) => {
            moveRequirementEditHistory(target, destination);
            // 规格只把云龙写入回执确认的实际变更计入操作历史；冲突回执携带的 changes 仅供核对，不记史。
            if (status === "confirmed" && changes) recordRequirementEdit(destination, changes);
          };
          const historyDestination = (): AIReqObjectRef => {
            const owners = [...(page.catalogue?.domains ?? [])].filter(([, domains]) =>
              domains.some((domain) => domain.id === ir.domain),
            );
            return owners.length === 1
              ? { projectId: owners[0]![0], irId: ir.businessNo }
              : target;
          };
          if (ir.domain !== scope.domain || ir.businessNo !== scope.irId) {
            // 换域可能跨项目或重编号，按云龙目录重新定位，保留原业务号上的本地文档。
            const refreshed = await readCatalogue(true).catch(() => undefined);
            if (!refreshed || refreshed.failures.length) {
              recordHistory(historyDestination());
              throw businessRule("云龙已更新需求空间，项目目录未能回读，请刷新项目核对。");
            }
            const matches = [...refreshed.details].filter(([, issues]) => {
              const candidate = issues.get(ir.businessNo);
              return candidate?.domain === ir.domain && candidate["id"] === ir["id"];
            });
            this.handoff?.observe(refreshed);
            page.catalogue = refreshed;
            const destination =
              matches.find(([id]) => id === projectId) ??
              (matches.length === 1 ? matches[0] : undefined);
            if (!destination) {
              recordHistory(historyDestination());
              throw businessRule("当前云龙目录未找到移域后的需求，请刷新项目核对。");
            }
            projectId = destination[0];
          } else if (page.catalogue) {
            const original = page.catalogue;
            page.catalogue = installCloudRequirement(original, projectId, ir);
            this.handoff?.observe(page.catalogue, original);
          }
          const destination = { projectId, irId: ir.businessNo };
          recordHistory(destination);
          return {
            status,
            target: destination,
            detail: projectIRRequirementDetails(destination, ir),
          };
        } finally {
          editingRequirements.delete(key);
        }
      },
    );
    add("readRequirementImage", async (target: AIReqObjectRef, source: string) => {
      if (this.store.zone !== "yellow") throw businessRule("红区不连接云龙。");
      const { description } = requireCatalogueRequirement(target, await this.catalogueForPage());
      return readCloudDragonImage(description, source);
    });
    const commentTarget = async (target: AIReqObjectRef) => {
      if (this.store.zone === "red") throw businessRule("红区不连接云龙评论。");
      const catalogue = await this.catalogueForPage();
      assertCloudCatalogueCurrent(catalogue, target.projectId);
      const { domain } = requireCatalogueRequirement(target, catalogue);
      return { ...target, domain };
    };
    add("requirementComments.list", async (target: AIReqObjectRef) =>
      readCloudDragonComments(await commentTarget(target)),
    );
    add("requirementComments.add", async (target: AIReqObjectRef, body: string) =>
      addCloudDragonComment(await commentTarget(target), body),
    );
    add(
      "requirementComments.addDocumentPart",
      async (target: AIReqObjectRef, part: AIReqDocumentCommentPart) => {
        const scope = await commentTarget(target);
        requireDevelopmentAccess(scope.projectId);
        return addDocumentCommentPart(
          requireWorkflowRequirement(target),
          scope,
          part,
          addCloudDragonComment,
        );
      },
    );
    add("requirementComments.delete", async (target: AIReqObjectRef, commentId: string) =>
      deleteCloudDragonComment(await commentTarget(target), commentId),
    );
    add("handoff.readStatus", () => this.readHandoffStatus());
    add("proposals.acknowledgeBasis", acknowledgeBasis);
    add("teamModels.read", () => {
      if (!teamModels) throw businessRule("团队模型配置不可用。");
      return teamModels.read(currentIdentity()!.employeeId);
    });
    add("teamModels.update", (input: AIReqTeamModelsInput) => {
      if (!teamModels) throw businessRule("团队模型配置不可用。");
      return teamModels.update(currentIdentity()!.employeeId, input);
    });
    add("proposals.syncToRedZone", () => {
      try {
        requireDevelopmentAccess();
        if (!this.handoff) throw businessRule("只允许黄区向红区发送交接包。");
        const page = this.currentPage.getStore() ?? this.defaultPage;
        const pending = syncing.get(page);
        if (pending) return pending;
        // 排队期间页面可能刷新；固定受理时的云龙目录，但把材料读取留到实际传输前。
        const catalogue = page.catalogue;
        if (!catalogue) throw businessRule("当前页面尚未加载云龙目录，请刷新项目后重试全量同步。");
        assertCloudCatalogueCurrent(catalogue);
        const handoff = this.handoff;
        // 校验当前云龙可读，但交接仍固定本页已经接纳的范围，不用探测结果偷偷替换它。
        const sync = readCatalogue(true).then((available) => {
          if (available.failures.length)
            throw businessRule("部分云龙项目读取失败，请刷新项目后重试全量同步。");
          return handoff.manual(catalogue);
        }).finally(() => {
          syncing.delete(page);
        });
        syncing.set(page, sync);
        return sync;
      } catch (error) {
        exchangeLog.warn(undefined, "Manual transfer not admitted", {
          operation: "send", source: "manual", stage: "admission", error: diagnosticError(error),
        });
        throw error;
      }
    });
    add("proposalTable.readPreferences", proposalTablePreferences.read);
    add("proposalTable.savePreferences", proposalTablePreferences.save);
    const readWorkflow = async (target: AIReqWorkflowTarget) => {
      const catalogue = await this.catalogueForPage();
      if (target.irId && !catalogue.cloudCatalogue) await teamModels?.refreshDefaultIfChanged();
      return this.workflow(target, catalogue, true);
    };
    add("readWorkflow", readWorkflow);
    add("projects.refreshSnapshot", async (target: AIReqWorkflowTarget) =>
      this.workflow(target, await this.catalogueForPage(true)),
    );
    add("validateDocumentVersion", validateCurrentDocumentVersion);
    add("documents.restore", async (input: AIReqRestoreDocumentInput) => {
      requireCatalogueRequirement(input, await this.catalogueForPage());
      requireSolutionAccess(input.projectId);
      const { employeeId, clientId } = currentIdentity()!;
      const key = "document-restore-receipt:" + JSON.stringify([employeeId, clientId, input.operationId]);
      const digest = digestValue([input.projectId, input.irId, input.version, input.path, input.expected]);
      const committed = this.store.get<string>(key);
      if (committed !== undefined) {
        if (committed !== digest) throw businessRule("操作编号不能复用于不同输入，请重新操作。");
        return;
      }
      restoreDocumentVersion(input, () => this.store.set(key, digest));
    });
    add("command", (action: AIReqCommand, target: AIReqCommandTarget, revision: number) =>
      this.command(action, target, revision),
    );
    add("retryMaterial", retryWorkflowMaterial);
    add("retrySession", async (selection: AIReqWorkflowTarget, sessionId: string) => {
      const { session } = this.workflow(selection, await this.catalogueForPage());
      if (session?.sessionId !== sessionId) throw businessRule("会话已切换或不存在。");
      // 根因：绑定缺失时 getNativeBinding 返回 undefined，丢弃它会把不可重试会话误报成功。
      if (!this.getNativeBinding(sessionId))
        throw businessRule("会话不存在或当前无法访问，请返回需求重新打开。");
    });
    add(
      "clearDiscussionHistory",
      async (selection: AIReqWorkflowTarget, sessionId: string, logEpoch: string, seq: number) => {
        const { session } = this.workflow(selection, await this.catalogueForPage());
        if (!selection.discussionPhase || session?.sessionId !== sessionId)
          throw businessRule("会话已切换或不存在。");
        if (!this.clearDiscussionHistory) throw new Error("讨论原生运行时未装配。");
        this.clearDiscussionHistory(sessionId, logEpoch, seq);
      },
    );
    add("projects.saveRepository", (input: Parameters<typeof saveProjectRepository>[0]) =>
      this.saveRepository(input),
    );
    add("prompts.save", (value: prompts.AgentPrompts, revision: number) => {
      prompts.saveAgentPrompts(value, revision);
      this.changed.fire({ type: "prompts" });
    });
  }
  readHandoffStatus(): AIReqHandoffStatus {
    return this.handoff ? readYellowHandoffStatus(this.store) : readRedHandoffStatus();
  }

  activeHandoffCount(): number {
    return this.handoff?.active ?? 0;
  }

  pauseHandoff(): void {
    this.handoff?.pause();
  }

  activeBusinessCallCount(): number {
    return this.businessCalls.size;
  }

  async stopHandoff(force = false): Promise<void> {
    this.acceptingCalls = false;
    await Promise.all([this.handoff?.stop(force), Promise.allSettled(this.businessCalls)]);
    for (const subscription of this.subscriptions) subscription.dispose();
    for (const entry of this.pages.values()) clearTimeout(entry.cleanup);
    this.pages.clear();
    this.changed.dispose();
  }

  private trackBusinessCall<T>(operation: Promise<T>): Promise<T> {
    this.businessCalls.add(operation);
    return operation.finally(() => { this.businessCalls.delete(operation); });
  }

  private saveRepository(input: Parameters<typeof saveProjectRepository>[0]): Promise<unknown> {
    try {
      return this.submitRepositorySave(input);
    } catch (error) {
      logger.warn(undefined, "Project configuration admission failed", {
        operation: "projects.saveRepository", operationId: diagnosticOperationId(input.operationId),
        stage: "admission", error: diagnosticError(error),
      });
      throw error;
    }
  }

  private submitRepositorySave(input: Parameters<typeof saveProjectRepository>[0]): Promise<unknown> {
    const identity = currentIdentity();
    const operationId = input.operationId;
    if (!identity || !operationId.trim() || operationId.length > 200)
      throw businessRule("操作身份无效，请重新进入工作区。");
    requireDevelopmentAccess(input.projectId);
    const key =
      "repository-receipt:" + JSON.stringify([identity.employeeId, identity.clientId, operationId]);
    const digest = digestValue({ ...input, expectedRevision: undefined });
    const committed = this.store.get<string>(key);
    if (committed !== undefined) {
      if (committed !== digest) throw businessRule("操作编号不能复用于不同输入，请重新操作。");
      return Promise.resolve(null);
    }
    const prior = this.pendingOperations.get(key);
    if (prior) {
      if (prior.digest !== digest) throw businessRule("操作编号不能复用于不同输入，请重新操作。");
      if (prior.result) return prior.result;
    }
    const page = this.currentPage.getStore() ?? this.defaultPage;
    if (!page.catalogue?.projects.some(({ id }) => id === input.projectId))
      throw businessRule("当前页面未加载该云龙项目，请刷新项目后重试。");
    const result = saveProjectRepository(
      input,
      readImportedProjectRequirementIds,
      () => this.store.set(key, digest),
      () => requireDevelopmentAccess(input.projectId),
    ).then((changed) => {
      if (changed) notifyProjectSettingsChanged();
      this.pendingOperations.delete(key);
    });
    this.pendingOperations.set(key, { digest, result });
    void result.catch(() => {
      const record = this.pendingOperations.get(key);
      if (record?.result === result) record.result = undefined;
    });
    return result;
  }
  private readonly reviews = new DocumentReviewDispatcher(this);
  private clearDiscussionHistory?: (sessionId: string, logEpoch: string, seq: number) => void;

  bindDiscussionHistoryRuntime(
    clear: (sessionId: string, logEpoch: string, seq: number) => void,
  ): void {
    if (this.clearDiscussionHistory) throw new Error("讨论原生运行时已装配。");
    this.clearDiscussionHistory = clear;
  }

  bindReviewRuntime(enqueue: (work: AIReqNativeReviewWork) => void): void {
    this.reviews.bind(enqueue);
  }
  bindCataloguePage(
    identity: AIReqIdentity,
    pageId?: string,
    onClose?: (listener: () => void) => unknown,
    employeeNumber = readDirectoryEmployeeNumber(identity.employeeId),
  ): CataloguePage {
    if (!pageId || !onClose) return {};
    // 账号可以换人；此前页面采纳的目录不能被接手该账号的新工号复用。
    const key = JSON.stringify([employeeNumber ?? identity.employeeId, identity.clientId, pageId]);
    const entry = this.pages.get(key) ?? { page: {}, connections: 0 };
    this.pages.set(key, entry);
    clearTimeout(entry.cleanup);
    entry.connections++;
    onClose(() => {
      if (--entry.connections === 0 && this.acceptingCalls) {
        entry.cleanup = setTimeout(() => this.pages.delete(key), RECONNECT_GRACE_MS);
        entry.cleanup.unref();
      }
    });
    return entry.page;
  }

  private async catalogueForPage(
    refresh = false,
    page = this.currentPage.getStore() ?? this.defaultPage,
  ): Promise<AIReqCatalogue> {
    if (!refresh && page.catalogue && this.store.zone === "yellow") return page.catalogue;
    const previous = page.catalogue;
    // 云龙端口共享在途读取；首次普通读取可以接纳部分结果，显式刷新则必须完整成功。
    const catalogue = await (refresh ? readCatalogue(true) : readWorkbenchCatalogue());
    if (!catalogue.cloudCatalogue) this.handoff?.observe(catalogue);
    if (refresh && catalogue.failures.length)
      throw businessRule("部分云龙项目读取失败，请重试刷新项目。");
    if (page.catalogue && page.catalogue !== previous) return page.catalogue;
    page.catalogue = catalogue;
    return catalogue;
  }

  private workflow(selection: AIReqWorkflowTarget, catalogue: AIReqCatalogue, bindSession = false) {
    if (
      selection.projectId &&
      catalogue.failures.includes(selection.projectId) &&
      !catalogue.details.has(selection.projectId)
    )
      throw businessRule("当前项目的云龙需求暂未读取，请刷新项目后重试。");
    const workflow = readWorkflowState(selection, catalogue, bindSession);
    return {
      ...workflow,
      workspace: readAIReqProjectWorkspace(selection.projectId, catalogue),
    };
  }
  private command(action: AIReqCommand, selection: AIReqCommandTarget, revision: number) {
    const identity = currentIdentity()!;
    let key: string;
    let digest: string;
    let stage = "admission";
    try {
      if (!(commands as readonly string[]).includes(action.type))
        throw businessRule("此操作不可用，请刷新页面后重试。");
      if (!action.operationId.trim()) throw businessRule("操作参数无效，请刷新页面后重试。");
      key =
        "command-receipt:" +
        JSON.stringify([identity.employeeId, identity.clientId, action.operationId]);
      // 预期版本只约束首次接纳；重读后的同一业务请求先返原回执，避免丢失 ACK 后重复创建。
      const usesWorkflowRevision =
        action.type !== "confirmDocumentVersion" && action.type !== "reviewDocuments";
      digest = digestValue([action, usesWorkflowRevision ? selection : undefined]);
      stage = "read-receipt";
      const prior = this.store.get<StoredCommand>(key);
      stage = "admission";
      if (prior) {
        if (prior.digest !== digest) throw businessRule("操作编号已被其他请求使用，请重新操作。");
        return prior.result;
      }
      if (usesWorkflowRevision && revision !== readWorkflowRevision())
        throw businessRule("需求版本已变化，请重新读取当前版本。");
    } catch (error) {
      logger.warn(undefined, "Workflow command not admitted", {
        operation: (commands as readonly string[]).includes(action.type) ? action.type : "command",
        operationId: diagnosticOperationId(action.operationId), stage, error: diagnosticError(error),
      });
      throw error;
    }
    let handoffIntent = false;
    const { result, review } = applyWorkflowAction(action, selection, (receipt) => {
      this.store.set(key, { digest, result: receipt } satisfies StoredCommand);
      if (this.handoff && action.type === "confirmDocumentVersion" && receipt.receipt.status === "completed") {
        this.handoff.recordIntent();
        handoffIntent = true;
      }
    });
    if (handoffIntent) this.handoff!.wake();
    if (review) this.reviews.enqueue(review, identity, action.operationId);
    return result;
  }
  async bootstrap(identity: AIReqIdentity, page = this.defaultPage): Promise<AIReqRemoteBootstrap> {
    if (!this.acceptingCalls) throw businessRule("服务正在停止，未接纳新的工作台请求。");
    const operation = withAIReqIdentity(identity, () => withCloudDragonDiagnostic({ source: "bootstrap" }, async (): Promise<AIReqRemoteBootstrap> => {
      assertAIReqEmployeeAllowed(identity.employeeId);
      const catalogue = await this.catalogueForPage(false, page);
      return {
        contractVersion: AIREQ_CONTRACT_VERSION,
        backend: { id: AIREQ_BACKEND.id },
        capabilities: {
          workflowCommands: [...commands],
          canSendToRedZone: this.store.zone === "yellow",
          canAccessCloudComments: this.store.zone === "yellow",
          canEditCloudRequirements: this.store.zone === "yellow",
          // 正式云龙可以编辑 IR，但删除接口尚未确认，必须沿用删除端口的能力判断。
          canDeleteCloudRequirements: this.store.zone === "yellow" && cloudDragonDeleteSupported(),
          canConfigureProjectRepository: this.store.zone === "red",
        },
        prompts: prompts.readAgentPrompts(),
        projects: { workspaces: readAIReqProjectWorkspaces(catalogue) },
      };
    }));
    return this.trackBusinessCall(operation);
  }
  async call<P extends AIReqRemotePath>(
    identity: AIReqIdentity,
    path: P,
    args: AIReqRemoteArgs<P>,
    page = this.defaultPage,
  ): Promise<AIReqRemoteResult<P>> {
    if (!this.acceptingCalls) throw businessRule("服务正在停止，未接纳新的工作台请求。");
    const operation = withAIReqIdentity(identity, () =>
      this.currentPage.run(page, async () => {
        assertAIReqEmployeeAllowed(identity.employeeId);
        validateAIReqRemoteCall(path, args);
        const method = this.methods.get(path);
        if (!method) throw businessRule("此操作不可用，请刷新页面后重试。");
        const first = args[0];
        const operationId = typeof first === "object" && first !== null && "operationId" in first &&
          typeof first.operationId === "string" ? first.operationId : undefined;
        return withCloudDragonDiagnostic({ source: "manual", operationId }, async () => {
          const result = await method(...args);
          if (path === "projects.saveRepository" || path === "prompts.save") {
            logger.info(undefined, "Business operation succeeded", {
              operation: path, operationId: diagnosticOperationId(operationId), stage: "completed",
            });
          }
          return structuredClone(result ?? null) as AIReqRemoteResult<P>;
        });
      }),
    );
    return path === "proposals.syncToRedZone" ? operation : this.trackBusinessCall(operation);
  }
}

/** Fixed identity facade around the existing native service, before its connection-scope wrapper. */
export function getConnectionServices(
  services: ServiceCollection,
  identity: AIReqIdentity,
  pageId?: string,
  onClose?: (listener: () => void) => unknown,
  employeeOrNumber?: string | AIReqConnectionEmployeeBinding,
): Map<string, unknown> {
  const fixed = Object.freeze(validateAIReqIdentity(identity));
  const employee =
    typeof employeeOrNumber === "object"
      ? employeeOrNumber
      : createAIReqConnectionEmployeeBinding(
          employeeOrNumber ?? readDirectoryEmployeeNumber(identity.employeeId),
        );
  const native = services.get(IZCodeAgentService);
  const business = remoteOwners.get(services.get(AIReqDescriptor));
  if (!business) throw new Error("AIReq共享业务owner尚未装配。");
  const page = business.bindCataloguePage(fixed, pageId, onClose, employee.employeeNumber);
  const assertCurrentEmployee = () => {
    // 关闭通知送达前，不允许旧门面按同账号的新工号访问业务数据。
    if (!employee.sync(readDirectoryEmployeeNumber(fixed.employeeId)))
      throw businessRule("连接身份已变化，请重新进入工作区。");
  };
  const facade = new Proxy(native, {
    get(target, key) {
      const value = Reflect.get(target, key, target);
      if (typeof value !== "function" || String(key).startsWith("on")) return value;
      return (...args: unknown[]) =>
        withAIReqIdentity(fixed, () => {
          assertAIReqEmployeeAllowed(fixed.employeeId);
          assertCurrentEmployee();
          const request = args[0];
          // 握手由客户端自报；原生命令还须匹配 HTTP 连接固定身份，避免换握手冒用另一 clientId。
          if (
            key === "sendConversationCommandV4" &&
            (request as { envelope?: { clientId?: string } } | undefined)?.envelope?.clientId !==
              fixed.clientId
          )
            throw businessRule("连接身份已变化，请重新进入工作区。");
          if (request && typeof request === "object") {
            const input = request as {
              sessionId?: string;
              envelope?: { sessionId?: string };
            };
            const sessionId = input.sessionId ?? input.envelope?.sessionId;
            // 业务 owner 区分私有草稿与已发布 ref；原生层继续核实 workspace 和附件采用行。
            if (sessionId) business.getNativeBinding(sessionId);
          }
          if (key === "getSkillReferenceCatalog") {
            return target
              .getSkillReferenceCatalog(
                request as Parameters<typeof target.getSkillReferenceCatalog>[0],
              )
              .then(({ skills }) => ({ skills }));
          }
          if (key === "listRecentAIReqDiscussions") {
            return (async () => {
              if (args.length !== 0) throw businessRule("最近讨论查询不接收参数。");
              if (!page.catalogue) await business.bootstrap(fixed, page);
              const entries = await target.listRecentAIReqDiscussions!();
              return entries.filter((entry) =>
                page.catalogue?.details.get(entry.projectId)?.has(entry.irId),
              );
            })();
          }
          return Reflect.apply(value, target, args);
        });
    },
  });
  const overrides = new Map<string, unknown>();
  // 普通业务与原生会话必须属于同一连接身份，不能仅相信每次RPC正文自报的操作者。
  const connectionIdentity = (value: AIReqIdentity): AIReqIdentity => {
    const incoming = validateAIReqIdentity(value);
    if (incoming.employeeId !== fixed.employeeId || incoming.clientId !== fixed.clientId)
      throw businessRule("连接身份已变化，请重新进入工作区。");
    assertCurrentEmployee();
    return fixed;
  };
  const scopedBusiness: IAIReqService = {
    bootstrap: (value) => business.bootstrap(connectionIdentity(value), page),
    call: (value, path, args, ...extra: unknown[]) => {
      if (extra.length !== 0) {
        throw Object.assign(new Error("业务调用只接收身份、操作路径和参数。"), {
          code: "INVALID_ARGUMENT",
          publicMessage: true,
        });
      }
      return business.call(connectionIdentity(value), path, args, page);
    },
    onDidChange: business.onDidChange,
  };
  overrides.set(AIReqDescriptor.channelName, scopedBusiness);
  overrides.set(IZCodeAgentService.channelName, facade);
  return overrides;
}

/** HTTP is the only writer of observed connection identities and source IPs. */
export function registerAIReqConnection(
  services: ServiceCollection,
  identity: AIReqIdentity,
  ip: string | null,
  employeeNumber = readDirectoryEmployeeNumber(identity.employeeId),
): () => void {
  const fixed = validateAIReqIdentity(identity);
  const owner = remoteOwners.get(services.get(AIReqDescriptor));
  if (!owner) throw new Error("AIReq连接owner尚未装配。");
  return owner.presence.connect(fixed.employeeId, ip, employeeNumber);
}
