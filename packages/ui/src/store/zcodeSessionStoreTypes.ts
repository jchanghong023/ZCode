/**
 * ZCode Session Store 类型定义、接口、常量与默认值工厂
 *
 * 从 zcodeSessionStore.ts 拆分出来，供 store 本体和 selectors / navigation 等子模块共享。
 */
import {
  buildNativeSupplierKey,
  ZCODE_AGENT_PROVIDER,
  type ModelSelectionGhostReason,
  type ModelSelectionResolution,
  type ZCodeProvider,
  type ZCodeTaskMeta,
  type ZCodeConfigOption,
  type ZCodeElicitationRequest,
} from "@zcode/shared";

// ────────────────────────────────────────────
// Interfaces
// ────────────────────────────────────────────

export interface ElicitationAnswerDraft {
  selectedValues: string[];
  customAnswer: string;
}

export interface ElicitationFormDraft {
  questionIndex: number;
  drafts: Record<string, ElicitationAnswerDraft>;
}

export interface TaskUiState {
  elicitationRequest: ZCodeElicitationRequest | null;
  pendingElicitationRequests: ZCodeElicitationRequest[];
  elicitationFormDraftsByRequestId: Record<string, ElicitationFormDraft>;
}

export type ConfigOptionsStatus = "idle" | "loading" | "ready" | "error";

export interface WorkspaceZCodeUIState {
  /**
   * 草稿运行时能力失效版本；Skill 等能力变化时递增。
   * V4 pane 独占预热会话，配置界面只发布失效版本。
   */
  draftRuntimeInvalidationVersion: number;
  /** 按任务保存问答界面状态，切换会话时保留未提交回答。 */
  taskUiByTaskId: Record<string, TaskUiState>;
  taskConfigOptionsByTaskId: Record<string, ZCodeConfigOption[]>;
  taskConfigOptionsStatusByTaskId: Record<string, ConfigOptionsStatus>;
  /** 任务列表的乐观元数据，解决新 task 落盘前左侧列表显示慢半拍的问题 */
  optimisticTaskListByTaskId: Record<string, ZCodeTaskMeta>;
  /** 当前 workspace 选中的 ZCode Agent provider */
  selectedProvider: ZCodeProvider;
  /** 当前模型供应商选中键（native/custom/ghost） */
  selectedSupplierKey: string;
  /** 当前供应商是否为 ghost 态 */
  isGhostSupplier: boolean;
  /** 当前 ghost 态来源 */
  supplierMismatchReason: ModelSelectionGhostReason | null;
}

export interface ZCodeSessionStoreState {
  /** 按 workspace 维护聊天相关 UI 状态 */
  workspaces: Record<string, WorkspaceZCodeUIState>;
  getWorkspaceState: (workspacePath: string, workspaceIdentity?: string) => WorkspaceZCodeUIState;

  invalidateDraftRuntime: (workspacePath: string, workspaceIdentity?: string) => void;
  setModelSelectionResolution: (
    workspacePath: string,
    resolution: Pick<
      ModelSelectionResolution,
      "selectedSupplierKey" | "isGhostSupplier" | "supplierMismatchReason"
    >,
    workspaceIdentity?: string,
  ) => void;
  setTaskElicitationRequest: (
    workspacePath: string,
    taskId: string,
    request: ZCodeElicitationRequest | null,
    workspaceIdentity?: string,
  ) => void;
  removeTaskElicitationRequest: (
    workspacePath: string,
    taskId: string,
    requestId: string,
    workspaceIdentity?: string,
  ) => void;
  setTaskElicitationFormDraft: (
    workspacePath: string,
    taskId: string,
    requestId: string,
    draft: ElicitationFormDraft,
    workspaceIdentity?: string,
  ) => void;
  removeTaskElicitationFormDraft: (
    workspacePath: string,
    taskId: string,
    requestId: string,
    workspaceIdentity?: string,
  ) => void;
  setTaskConfigOptions: (
    workspacePath: string,
    taskId: string,
    options: ZCodeConfigOption[],
    workspaceIdentity?: string,
    status?: ConfigOptionsStatus,
  ) => void;
  /** 首发晋升时把原生任务元数据写入乐观列表，供左侧任务列表立即显示。 */
  upsertOptimisticTaskListItem: (
    workspacePath: string,
    task: ZCodeTaskMeta,
    workspaceIdentity?: string,
  ) => void;
  removeOptimisticTaskListItem: (
    workspacePath: string,
    taskId: string,
    workspaceIdentity?: string,
  ) => void;
  /** 删除任务后同步回收选中态和乐观态，避免右侧继续展示已删除任务 */
  removeTaskState: (workspacePath: string, taskId: string, workspaceIdentity?: string) => void;
}

// ────────────────────────────────────────────
// Constants
// ────────────────────────────────────────────

export const FALLBACK_PROVIDER: ZCodeProvider = ZCODE_AGENT_PROVIDER;

export const DEFAULT_TASK_UI_STATE: TaskUiState = {
  elicitationRequest: null,
  pendingElicitationRequests: [],
  elicitationFormDraftsByRequestId: {},
};

// ────────────────────────────────────────────
// Factory functions
// ────────────────────────────────────────────

export function createDefaultWorkspaceState(
  selectedProvider: ZCodeProvider,
): WorkspaceZCodeUIState {
  return {
    draftRuntimeInvalidationVersion: 0,
    taskUiByTaskId: {},
    taskConfigOptionsByTaskId: {},
    taskConfigOptionsStatusByTaskId: {},
    optimisticTaskListByTaskId: {},
    selectedProvider,
    selectedSupplierKey: buildNativeSupplierKey(selectedProvider),
    isGhostSupplier: false,
    supplierMismatchReason: null,
  };
}

const DEFAULT_WORKSPACE_STATE = createDefaultWorkspaceState(FALLBACK_PROVIDER);

export function getDefaultWorkspaceState(): WorkspaceZCodeUIState {
  // 单 ZCode Agent 迁移后默认 provider 必须收敛到 glm。
  // 这里返回稳定引用，避免未写入 workspace bucket 的连续 selector 读取产生不同快照。
  return DEFAULT_WORKSPACE_STATE;
}
