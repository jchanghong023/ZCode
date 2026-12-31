// HTTP IP 页面没有原生 randomUUID；复用 shared UUID，保留操作 ID 的分配与重试时点。
import { createUuid } from "@zcode/shared";
import {
  AIREQ_CONTRACT_VERSION,
  type AIReqDataSource,
  type AIReqPresenceSnapshot,
  type AIReqIdentity,
  type AIReqRemoteBootstrap,
  type AIReqRemoteWorkflow,
  type AIReqRemotePath,
  type AIReqRemoteArgs,
  type AIReqRemoteResult,
  type AIReqSelection,
  type AIReqWorkflowTarget,
  type AIReqWorkflowView,
} from "../contract.js";
import type { IServiceAccessor } from "../contract.js";
// 读取投影随 view 释放；重建 accessor 时仍可解析屏幕上旧 view，避免卸载草稿/报告。
const snapshots = new WeakMap<
  AIReqWorkflowView,
  { key: string; resolvedKey?: string; value: AIReqRemoteWorkflow }
>();

// PI 只是列表范围；同一 IR 转版后仍使用刚读回的会话，不能因范围修正而丢失工作区。
function snapshotKey({ projectId, irId, srId, discussionPhase }: AIReqSelection) {
  return JSON.stringify([projectId, irId, srId, discussionPhase]);
}

function rememberSnapshot(target: AIReqWorkflowTarget, value: AIReqRemoteWorkflow) {
  const phase = target.discussionPhase ? undefined : value.session?.phase;
  snapshots.set(value.view, {
    key: snapshotKey(target),
    // 服务端选定阶段后规范化同一个链接，不必再读一次；其他阶段仍不能复用旧快照。
    ...(phase ? { resolvedKey: snapshotKey({ ...target, discussionPhase: phase }) } : {}),
    value,
  });
  return value.view;
}

/** 本地选择可能额外携带 SR；请求只发送会话目标。 */
function sessionTarget({
  projectId,
  irId,
  discussionPhase,
}: AIReqWorkflowTarget): AIReqWorkflowTarget {
  return { projectId, irId, discussionPhase };
}

export async function createRemoteAIReqDataSource(
  services: IServiceAccessor,
  identity: AIReqIdentity,
): Promise<AIReqDataSource> {
  const clientId = identity.clientId;
  const presenceListeners = new Set<(snapshot: AIReqPresenceSnapshot) => void>();
  const workflowListeners = new Set<() => void>();
  const modelListeners = new Set<() => void>();
  const resolveSnapshot = (
    view: AIReqWorkflowView | undefined,
    target: AIReqWorkflowTarget,
  ): AIReqRemoteWorkflow | undefined => {
    const snapshot = view ? snapshots.get(view) : undefined;
    if (!snapshot) return undefined;
    const key = snapshotKey(target);
    return snapshot.key === key || snapshot.resolvedKey === key ? snapshot.value : undefined;
  };
  let disposed = false;
  let metadataRefreshRequired: "failed" | "project-refresh-committed" | undefined;
  let projectRefreshFlight: Promise<void> | undefined;
  let invalidationGeneration = 0;
  let initializing = true;
  // 每行只在进入可见区域后读取字段，限制同时运行的云龙 CLI 数量。
  const fieldReadLanes = Array.from({ length: 4 }, () => Promise.resolve());
  let nextFieldLane = 0;
  let promptDraftRevision = 0;
  let preferenceWrite = Promise.resolve();
  const emit = (listeners: Set<() => void>) => {
    for (const listener of listeners) listener();
  };
  const subscribe = (listeners: Set<() => void>, listener: () => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };
  const call = <P extends AIReqRemotePath>(
    path: P,
    args: AIReqRemoteArgs<P>,
  ): Promise<AIReqRemoteResult<P>> => {
    if (disposed) return Promise.reject(new Error("AIReq连接已关闭"));
    return services.aiReqService.call(identity, path, args);
  };
  const readBootstrap = async (): Promise<AIReqRemoteBootstrap> => {
    const incoming = await services.aiReqService.bootstrap(identity);
    if (incoming.contractVersion !== AIREQ_CONTRACT_VERSION)
      throw new Error(`当前服务版本不兼容，请刷新页面或联系管理员。`);
    return incoming;
  };
  let metadata: AIReqRemoteBootstrap;
  const projectWorkspace = (projectId: string) =>
    Object.hasOwn(metadata.projects.workspaces, projectId)
      ? metadata.projects.workspaces[projectId]
      : undefined;
  let promptDraft: AIReqRemoteBootstrap["prompts"]["saved"];
  let refreshFlight: Promise<void> | undefined;
  const refreshMetadata = (): Promise<void> => {
    if (refreshFlight) return refreshFlight;
    refreshFlight = (async () => {
      try {
        for (;;) {
          // 云龙目录按页提交：后发读取必须等刷新 RPC 结束，已发出的旧读取不重排。
          while (projectRefreshFlight) await projectRefreshFlight;
          const generation = invalidationGeneration;
          try {
            const incoming = await readBootstrap();
            if (disposed) throw new Error("AIReq连接已关闭");
            if (generation !== invalidationGeneration) continue;
            if (JSON.stringify(promptDraft) === JSON.stringify(metadata.prompts.saved))
              promptDraft = { ...incoming.prompts.saved };
            metadata = incoming;
            metadataRefreshRequired = undefined;
            break;
          } catch (cause) {
            if (disposed) throw cause;
            if (generation !== invalidationGeneration) continue;
            if (metadataRefreshRequired === "project-refresh-committed")
              throw Object.assign(
                new Error("项目目录已刷新，但页面配置读取失败，请重试读取。", { cause }),
                { code: "BUSINESS_RULE_VIOLATION" },
              );
            metadataRefreshRequired = "failed";
            throw cause;
          }
        }
      } finally {
        refreshFlight = undefined;
      }
    })();
    return refreshFlight;
  };
  // 先订阅再读；初始化期间的事件只推进失效代次，不访问尚未就绪的配置。
  const subscription = services.aiReqService.onDidChange((frame) => {
    if (disposed) return;
    if (frame.type === "presence") {
      for (const listener of presenceListeners) listener(frame.snapshot);
      return;
    }
    invalidationGeneration += 1;
    if (initializing) return;
    void refreshMetadata().then(
      () => {
        if (disposed) return;
        emit(modelListeners);
        emit(workflowListeners);
      },
      () => {
        if (!disposed) emit(workflowListeners);
      },
    );
  });
  try {
    for (;;) {
      const generation = invalidationGeneration;
      const incoming = await readBootstrap();
      if (generation !== invalidationGeneration) continue;
      metadata = incoming;
      promptDraft = { ...metadata.prompts.saved };
      initializing = false;
      break;
    }
  } catch (cause) {
    disposed = true;
    subscription.dispose();
    throw cause;
  }
  const source: AIReqDataSource = {
    readSystemAllowlist: () => call("allowlist.read", []),
    importSystemAllowlist: (bytes, replace, revision) =>
      call("allowlist.import", [bytes, replace, revision]),
    exportSystemAllowlist: () => call("allowlist.export", []),
    importProjectRoleMembers: (projectId, role, bytes) =>
      call("projectRoles.import", [projectId, role, bytes]),
    searchDirectoryPeople: (query) => call("directory.searchPeople", [query]),
    presence: {
      read: () => call("readPresence", []),
      subscribe(listener) {
        presenceListeners.add(listener);
        return () => {
          presenceListeners.delete(listener);
        };
      },
    },
    clientId,
    get backend() {
      return metadata.backend;
    },
    get capabilities() {
      return metadata.capabilities;
    },
    get initialProjectId() {
      return metadata.initialProjectId;
    },
    async refreshIdentity() {
      await refreshMetadata();
      emit(modelListeners);
      emit(workflowListeners);
    },
    async readWorkflow(target) {
      for (;;) {
        if (projectRefreshFlight) await projectRefreshFlight;
        else if (refreshFlight) await refreshFlight;
        else if (metadataRefreshRequired) await refreshMetadata();
        else break;
      }
      return rememberSnapshot(target, await call("readWorkflow", [sessionTarget(target)]));
    },
    async refreshProjects(target) {
      const requestedTarget = sessionTarget(target);
      const refresh = (projectRefreshFlight ?? Promise.resolve()).then(() =>
        call("projects.refreshSnapshot", [requestedTarget]),
      );
      // 只等待线端提交，不把失败传给普通读取，也不让后续读取等刷新自己的 bootstrap。
      const settled = refresh
        .then(
          () => {
            invalidationGeneration += 1;
            metadataRefreshRequired = "project-refresh-committed";
          },
          () => undefined,
        )
        .finally(() => {
          if (projectRefreshFlight === settled) projectRefreshFlight = undefined;
        });
      projectRefreshFlight = settled;
      const result = await refresh;
      // 提交后配置回读若失败，不安装混用新目录和旧配置的视图；普通重试只回读。
      await refreshMetadata();
      // 目录按页面提交，不一定产生服务端广播；激活文档也必须重新核对 IR 和版本。
      if (!disposed) emit(workflowListeners);
      return rememberSnapshot(target, result);
    },
    listRecentDiscussions: () => services.zcodeAgentService.listRecentAIReqDiscussions(),
    readRequirementDetails: ({ projectId, irId }) =>
      call("readRequirementDetails", [{ projectId, irId }]),
    createRequirement: (input) => call("requirements.create", [input]),
    deleteRequirement: (input) => call("requirements.delete", [input]),
    async restoreDocument(input) {
      await call("documents.restore", [input]);
    },
    readRequirementEditFields({ projectId, irId }) {
      const lane = nextFieldLane++ % fieldReadLanes.length;
      const read = fieldReadLanes[lane]!.then(() =>
        call("requirements.editableFields", [{ projectId, irId }]),
      );
      fieldReadLanes[lane] = read.then(
        () => undefined,
        () => undefined,
      );
      return read;
    },
    async editRequirementField({ projectId, irId }, edit) {
      try {
        return await call("requirements.editField", [{ projectId, irId }, edit]);
      } finally {
        // 未确认回执也可能已经提交同页回读，订阅重读只读取实际状态。
        if (!disposed) emit(workflowListeners);
      }
    },
    readRequirementImage: ({ projectId, irId }, source) =>
      call("readRequirementImage", [{ projectId, irId }, source]),
    readRequirementComments: ({ projectId, irId }) =>
      call("requirementComments.list", [{ projectId, irId }]),
    addRequirementComment: ({ projectId, irId }, body) =>
      call("requirementComments.add", [{ projectId, irId }, body]),
    addRequirementDocumentComment: (target, part) =>
      call("requirementComments.addDocumentPart", [target, part]),
    deleteRequirementComment: ({ projectId, irId }, commentId) =>
      call("requirementComments.delete", [{ projectId, irId }, commentId]),
    syncRequirementList: () => call("proposals.syncToRedZone", []),
    readHandoffStatus: () => call("handoff.readStatus", []),
    acknowledgeBasis: (input) => call("proposals.acknowledgeBasis", [input]),
    readTeamModels: () => call("teamModels.read", []),
    updateTeamModels: (input) => call("teamModels.update", [input]),
    async readProposalTablePreferences() {
      await preferenceWrite;
      return call("proposalTable.readPreferences", []);
    },
    saveProposalTablePreferences(preferences, initializeOnly = false) {
      const save = preferenceWrite.then(() =>
        call("proposalTable.savePreferences", [preferences, initializeOnly]),
      );
      preferenceWrite = save.then(
        () => undefined,
        () => undefined,
      );
      return save;
    },
    subscribeWorkflow: (listener) => subscribe(workflowListeners, listener),
    command: async (action, target, revision) => {
      // 表单可能开始于更早的视图；只把它当成 CAS 基线，不让后台重读悄悄升级。
      const { operationId, expectedRevision, ...intent } = action;
      const { projectId, irId } = target;
      const result = await call("command", [
        { ...intent, operationId: operationId ?? createUuid() },
        {
          ...(projectId !== undefined ? { projectId } : {}),
          ...(irId !== undefined ? { irId } : {}),
        },
        expectedRevision ?? revision,
      ]);
      // 先登记失效再启动单飞回读；紧随回执的普通读取会等待这次回读，不越过它。
      metadataRefreshRequired = "failed";
      void refreshMetadata().catch(() => undefined);
      return result;
    },
    resolveSession: (view, target) => resolveSnapshot(view, target)?.session,
    resolveWorkspace(view, target) {
      const resolved = resolveSnapshot(view, target);
      if (resolved) return resolved.workspace;
      if (target.projectId && !target.irId) {
        const workspace = projectWorkspace(target.projectId);
        if (workspace) return workspace;
      }
      return { identity: `aireq-remote:${clientId}`, kind: "unavailable" };
    },
    retryMaterial: (request) => call("retryMaterial", [request]),
    validateDocumentVersion: (target) => call("validateDocumentVersion", [target]),
    retrySession: async (target, sessionId) => {
      await call("retrySession", [sessionTarget(target), sessionId]);
    },
    clearDiscussionHistory: async (target, sessionId, logEpoch, seq) => {
      await call("clearDiscussionHistory", [sessionTarget(target), sessionId, logEpoch, seq]);
    },
    dispose() {
      presenceListeners.clear();
      disposed = true;
      subscription.dispose();
    },
    projects: {
      saveRepository: async (input) => {
        await call("projects.saveRepository", [input]);
        await refreshMetadata();
      },
      readDevelopmentRoot: (projectId) => {
        const workspace = projectWorkspace(projectId);
        return workspace?.kind === "unavailable" ? undefined : workspace?.path;
      },
    },
    prompts: {
      read: () => ({
        saved: metadata.prompts.saved,
        draft: promptDraft,
        revision: metadata.prompts.revision,
      }),
      updateDraft(value) {
        promptDraft = { ...value };
        promptDraftRevision += 1;
      },
      save: async (value, expectedRevision) => {
        const revision = promptDraftRevision;
        await call("prompts.save", [value, expectedRevision]);
        await refreshMetadata();
        if (revision === promptDraftRevision) promptDraft = { ...metadata.prompts.saved };
      },
    },
  };
  return source;
}
