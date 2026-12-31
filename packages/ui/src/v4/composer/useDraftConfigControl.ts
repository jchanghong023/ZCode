/* eslint-disable max-lines -- Composer 草稿 owner 同时收口选择、正文与提交生命周期，保持单一状态边界。 */
// 当前编辑由 Composer 持有；进入已有 Session 从当前快照恢复权限/Plan，在线只响应新变化。
// 菜单点击立即保存 Renderer 意图，Prewarm 与 Submission 只消费它，不反向覆盖。
//
// 模型候选、能力和首选值统一来自目标 Host ModelSelectionView；
// 模式由独立的原生模式目录与 Composer 意图控制。
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { resolveExecutionState } from "@zcode/shared";
import type { ModelSelection } from "@zcode/shared";
import type { SessionConfigState } from "@zcode/shared/zcode-protocol-v4";
import type { IServiceAccessor } from "@zcode/services";
import {
  useModelSelectionServiceView,
  type ModelSelectionRead,
} from "@/hooks/useModelSelectionView.js";
import { submissionModeSchema } from "@zcode/shared/zcode-protocol-v4";
import { useSettings } from "@/hooks/useSettingService.js";
import { completeNewModelSelection } from "@/lib/modelSelection/index.js";
import { parseModelPickerValue } from "@/lib/zcodeCustomModelValue.js";
import { resolveDraftInitialModelSelection } from "@/lib/composerRecent.js";
import { initializeNewTaskDraft } from "@/v4/composer/newTaskDraft.js";
import { useComposerClientNamespace } from "@/hooks/useServices.js";
import { composerScopeKey } from "@/v4/composer/composerDraftStore.js";
import {
  clearV4ComposerDraft,
  persistV4ComposerDraft,
  readV4ComposerDraft,
  V4_DRAFT_SCOPE_ROOT,
  type V4ComposerDraft,
} from "@/v4/composer/composerDraftStore.js";
import { resolveAppFollowupMode } from "@/v4/composer/followupModeSettings.js";
import type { ComposerScope } from "@/v4/composer/composerDraftStore.js";
import { logger } from "@/logger.js";

export function applyDraftModelSelection(
  current: Partial<SessionConfigState>,
  model: ModelSelection,
): Partial<SessionConfigState> {
  const next = {
    ...current,
    modelSelection: {
      providerId: model.providerId,
      modelId: model.modelId,
      ...(model.options ? { options: { ...model.options } } : {}),
    },
    provider: model.providerId,
    model: model.modelId,
  };
  // thought 是模型的附属配置。切模型后保留源 thought 会让首发前配置屏障
  // 在目标模型已切成功后把它当成“同模型显式切 thought”再次写入，必须先清除。
  delete next.thought;
  return next;
}

export type ComposerDraftContent = Pick<V4ComposerDraft, "text" | "editorStateJson" | "mention">;

export interface ComposerSubmissionDraftTransactionResult {
  current: boolean;
  applied: boolean;
  restoredAt?: { scopeToken: symbol; revision: number };
}

export interface ComposerSubmissionDraftTransaction {
  claim: () => boolean;
  restore: () => ComposerSubmissionDraftTransactionResult;
  finalize: () => ComposerSubmissionDraftTransactionResult | null;
  release: () => void;
  matchesTarget: (scopeToken: symbol) => boolean;
}

export interface DraftConfigControl {
  modelSelectionRead: ModelSelectionRead;
  /** Renderer 下一次提交的配置；恢复采用当前权限，在线授权只同步对应字段。 */
  draftConfig: Partial<SessionConfigState>;
  /** 草稿已选 config（partial）；createSession 时经 buildDraftCreateConfigPayload 携带。 */
  draftConfigRef: React.RefObject<Partial<SessionConfigState>>;
  /** 当前草稿生命周期冻结的初始化 config；只供 prewarm/createSession 建立时使用。 */
  resolveInitialDraftConfig: () => Partial<SessionConfigState> | undefined;
  composerDraft: V4ComposerDraft;
  /** 当前 scope incarnation；Root promotion 沿用同一 token，离开再返回会生成新 token。 */
  composerDraftScopeToken: symbol;
  /** 输入热路径只暂存正文，不触发父级 render 或 localStorage。 */
  stageComposerContent: (content: ComposerDraftContent) => void;
  /** 为 effect setup 捕获一次性生命周期收口；切换后仍只写回该 scope incarnation。 */
  captureComposerContentLifecycleCommit: (
    restore?: RestoreComposerDraft,
  ) => (content?: ComposerDraftContent) => void;
  /** 发送事务绑定提交时的 scope；失败恢复和成功结算都不能写入后来切换的 scope。 */
  captureComposerSubmissionDraftTransaction: (
    content: ComposerDraftContent,
  ) => ComposerSubmissionDraftTransaction;
  /** 普通保存只落盘已有正文缓冲，不发布整页配置更新。 */
  persistComposerContent: (content: ComposerDraftContent) => void;
  updateComposerContent: (content: ComposerDraftContent) => void;
  /** 新任务被接纳后，把当前完整 Root Draft 原子式转移到真实 Session scope。 */
  promoteComposerDraft: (createdSessionId: string) => boolean;
  /** 在提交前捕获原意图；只在权威 accepted 后调用返回函数。 */
  captureAcceptedModelSelection: (
    selection: ModelSelection,
    expectedSelection?: ModelSelection,
  ) => () => void;
  handleDraftSelectModel: (modelProvider: string, model: string, reasoningLevel?: string) => void;
  handleDraftSelectThought: (thought: string) => void;
  handleDraftSwitchMode: (mode: string) => void;
  /** 预热身份就绪后观察所属草稿的新授权，不改变 Composer 的 root scope。 */
  observeDraftPermissionGrant: (
    sourceSessionId: string,
    config: Partial<SessionConfigState>,
  ) => void;
}

// 仅在提交占用期间跨 pane 共享版本和当前编辑器。不按正文相等判断是否仍有写权：
// A → B → A 可能创建全新的 hook，甚至已经输入后又主动删空。
type RestoreComposerDraft = (
  content: ComposerDraftContent,
) => ComposerSubmissionDraftTransactionResult["restoredAt"];

interface DraftRevision {
  current: number;
  restore?: RestoreComposerDraft;
}

const claimedRevisions = new Map<string, DraftRevision>();

interface ComposerDraftPersistenceTarget {
  scopeKey: string;
  incarnation: symbol;
  contentRevision: DraftRevision;
  baseDraft: V4ComposerDraft;
  persist: (draft: V4ComposerDraft) => boolean;
}

interface ComposerState {
  scopeKey: string;
  incarnation: symbol;
  workspaceKey: string;
  draft: V4ComposerDraft;
  initialization: "new-task" | "session" | "promotion";
  observedConfig?: {
    sourceSessionId?: string;
    permissionGrantId?: string;
    planTransitionId?: string;
  };
  promotedSessionId?: string;
}

function hasSameComposerDraftContent(left: V4ComposerDraft, right: V4ComposerDraft): boolean {
  return (
    left.text === right.text &&
    left.editorStateJson === right.editorStateJson &&
    left.mention === right.mention
  );
}

export function useDraftConfigControl(params: {
  workspacePath: string;
  workspaceIdentity?: string;
  /** 会话切换恢复文字/模型，权限和 Plan 使用当前快照。 */
  sessionId: string | null;
  /** 草稿 owner 的项目归属；session 模式由宿主按 sessionId 解析。 */
  newTaskComposerScope: ComposerScope;
  sessionConfig?: Partial<SessionConfigState> | null;
  modelSelectionService: IServiceAccessor["modelSelectionService"] | null;
  pageOnly?: boolean;
}): DraftConfigControl {
  const {
    workspacePath,
    workspaceIdentity,
    sessionId,
    newTaskComposerScope,
    sessionConfig,
    modelSelectionService,
    pageOnly = false,
  } = params;
  const workspaceKey = workspaceIdentity?.trim() || workspacePath;
  const { settings: sharedSettings } = useSettings();
  const appFollowupMode = resolveAppFollowupMode(sharedSettings);
  const scopeId = sessionId ?? V4_DRAFT_SCOPE_ROOT;
  const clientNamespace = useComposerClientNamespace();
  // New Task 可以复用同一个 pane；无文字时必须重新取 Recent，不能只清磁盘留旧内存。
  const scopeKey = JSON.stringify([
    workspaceKey,
    scopeId,
    sessionId === null ? composerScopeKey(newTaskComposerScope) : clientNamespace,
  ]);
  const loadedScope = useMemo<ComposerState>(() => {
    const saved = readV4ComposerDraft(
      workspacePath,
      workspaceIdentity,
      scopeId,
      newTaskComposerScope,
      pageOnly,
    );
    return {
      scopeKey,
      incarnation: Symbol(scopeKey),
      workspaceKey,
      draft: saved ?? { text: "", updatedAt: 0 },
      initialization: sessionId === null || !saved ? "new-task" : "session",
    };
  }, [
    scopeKey,
    newTaskComposerScope,
    scopeId,
    pageOnly,
    workspacePath,
    workspaceIdentity,
    workspaceKey,
    sessionId,
  ]);
  const [storedState, setStoredState] = useState(loadedScope);
  const stagedContentRef = useRef<
    | (ComposerDraftPersistenceTarget & {
        content: Pick<V4ComposerDraft, "text" | "editorStateJson" | "mention">;
      })
    | null
  >(null);
  // 首发是同一 pane 的地址迁移，保持其间的新编辑；换页或卸载不保留第二份配置。
  let currentState: ComposerState =
    storedState.scopeKey === scopeKey
      ? storedState
      : storedState.workspaceKey === workspaceKey && storedState.promotedSessionId === sessionId
        ? {
            ...storedState,
            scopeKey,
            initialization: "promotion",
            observedConfig: undefined,
            promotedSessionId: undefined,
          }
        : loadedScope;
  let draft = currentState.draft;
  const modelSelectionRead = useModelSelectionServiceView(
    modelSelectionService,
    true,
    "remote-waiting",
    {
      selection: draft.modelSelection ?? null,
    },
  );
  const modelSelectionView =
    modelSelectionRead.state.status === "ready" ? modelSelectionRead.state.view : null;
  if (currentState.initialization === "new-task" && !draft.mode && modelSelectionView) {
    draft = initializeNewTaskDraft(
      draft,
      workspacePath,
      workspaceIdentity,
      modelSelectionView,
      newTaskComposerScope,
    );
  }
  // 空配置先初始化了权限，旧逻辑便因已有 mode 永久跳过模型初始化。
  // 仅为无模型原意图的 Root 草稿补齐首次可用选择；不重置正文、权限或 Plan，
  // 也不替换失效的旧选择、已有 Session 或分享导入的配置。
  if (sessionId === null && !draft.modelSelection && modelSelectionView) {
    const selection = resolveDraftInitialModelSelection(modelSelectionView, null).selection;
    if (selection) draft = { ...draft, modelSelection: selection };
  }
  if (sessionId && sessionConfig) {
    const previous = currentState.observedConfig;
    const observedConfig = {
      permissionGrantId: sessionConfig.permissionGrant?.interactionId,
      planTransitionId: sessionConfig.planTransition?.toolCallId,
    };
    const firstSnapshot = !previous;
    const mode = submissionModeSchema.safeParse(sessionConfig.mode);
    const currentMode = mode.success && mode.data !== "plan" ? mode.data : "build";
    const currentPlan = resolveExecutionState(sessionConfig).planEnabled;
    if (firstSnapshot && currentState.initialization === "session") {
      draft = {
        ...draft,
        mode: currentMode,
        planEnabled: currentPlan,
        modelSelection: sessionConfig.modelSelection,
      };
    } else if (previous) {
      // 只处理本次打开后出现的新关联；使用最新快照值，不能从历史事件推导固定 yolo/Plan。
      const permissionChanged =
        observedConfig.permissionGrantId &&
        observedConfig.permissionGrantId !== previous.permissionGrantId;
      const planChanged =
        observedConfig.planTransitionId &&
        observedConfig.planTransitionId !== previous.planTransitionId;
      if (permissionChanged || planChanged)
        draft = {
          ...draft,
          ...(permissionChanged ? { mode: currentMode } : {}),
          ...(planChanged ? { planEnabled: currentPlan } : {}),
        };
    }
    if (
      firstSnapshot ||
      observedConfig.permissionGrantId !== previous.permissionGrantId ||
      observedConfig.planTransitionId !== previous.planTransitionId
    ) {
      currentState = { ...currentState, observedConfig };
    }
  }
  if (draft !== currentState.draft) currentState = { ...currentState, draft };
  if (currentState !== storedState) setStoredState(currentState);
  const stateRef = useRef(currentState);
  stateRef.current = currentState;
  // 原因：按 revision 清草稿会把短暂不可用永久写成空选择。这里只派生当前结果，
  // 正文/模式自动保存继续保存 draft 中的原意图；读取未就绪时保留展示，提交由 View 门禁阻断。
  // 已有会话首份配置未恢复时，null selection 的 View 只是新任务默认值，不能显示到此会话。
  const sessionConfigPending = sessionId !== null && !currentState.observedConfig;
  const effectiveSelection =
    modelSelectionView && !sessionConfigPending
      ? (modelSelectionView.effectiveSelection ?? undefined)
      : draft.modelSelection;
  const draftConfig = useMemo<Partial<SessionConfigState>>(
    () => ({
      mode:
        currentState.initialization === "session" && !currentState.observedConfig
          ? undefined
          : draft.mode,
      planEnabled: draft.planEnabled ?? false,
      modelSelection: effectiveSelection,
      provider: effectiveSelection?.providerId ?? "",
      model: effectiveSelection?.modelId ?? "",
      thought: effectiveSelection?.options?.reasoningLevel ?? "",
    }),
    [
      draft.mode,
      draft.planEnabled,
      effectiveSelection,
      currentState.initialization,
      currentState.observedConfig,
    ],
  );
  const draftConfigRef = useRef(draftConfig);
  draftConfigRef.current = draftConfig;
  const createDraftPersistence = useCallback(
    (targetScopeId = stateRef.current.promotedSessionId ?? scopeId) => {
      return (value: V4ComposerDraft) =>
        persistV4ComposerDraft(
          workspacePath,
          workspaceIdentity,
          targetScopeId,
          value,
          newTaskComposerScope,
          pageOnly,
        );
    },
    [workspacePath, workspaceIdentity, newTaskComposerScope, pageOnly, scopeId],
  );
  const draftPersistence = createDraftPersistence();
  const draftPersistenceRef = useRef(draftPersistence);
  draftPersistenceRef.current = draftPersistence;
  const incarnation = currentState.incarnation;
  const scopeContentRevisionRef = useRef(new Map<string, DraftRevision>());
  const promotedRevisionSourceKey =
    currentState.initialization === "promotion" && storedState.scopeKey !== scopeKey
      ? storedState.scopeKey
      : scopeKey;
  const scopePersistenceTarget = useMemo<ComposerDraftPersistenceTarget>(() => {
    const contentRevision = claimedRevisions.get(promotedRevisionSourceKey) ??
      scopeContentRevisionRef.current.get(promotedRevisionSourceKey) ?? { current: 0 };
    scopeContentRevisionRef.current.set(scopeKey, contentRevision);
    return {
      scopeKey,
      incarnation,
      contentRevision,
      baseDraft: stateRef.current.draft,
      persist: createDraftPersistence(),
    };
  }, [createDraftPersistence, incarnation, promotedRevisionSourceKey, scopeKey]);
  const bumpScopeContentRevision = useCallback((target: ComposerDraftPersistenceTarget) => {
    target.contentRevision.current += 1;
  }, []);
  const persistDraft = useCallback(
    (value: V4ComposerDraft) => draftPersistenceRef.current(value),
    [],
  );
  const mountedRef = useRef(false);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  // 未首发的草稿没有 sessionId，但同样拥有独立 scope。只核对挂载与代际，
  // 否则首次发送无法交接草稿，预热期间的编辑和授权也会被当作迟到结果丢弃。
  const isCurrentScope = useCallback(
    () =>
      mountedRef.current &&
      stateRef.current.scopeKey === scopeKey &&
      stateRef.current.incarnation === incarnation,
    [scopeKey, incarnation],
  );
  const mergeStagedContent = useCallback(
    (current: V4ComposerDraft): V4ComposerDraft => {
      const staged = stagedContentRef.current;
      if (!staged || staged.scopeKey !== scopeKey) return current;
      return {
        ...current,
        editorStateJson: undefined,
        mention: undefined,
        ...staged.content,
      };
    },
    [scopeKey],
  );
  useEffect(() => {
    if (!hasSameComposerDraftContent(scopePersistenceTarget.baseDraft, currentState.draft)) {
      bumpScopeContentRevision(scopePersistenceTarget);
    }
    scopePersistenceTarget.baseDraft = currentState.draft;
    scopePersistenceTarget.persist = draftPersistenceRef.current;
    const pending = stagedContentRef.current;
    if (pending?.scopeKey === scopeKey) {
      pending.baseDraft = currentState.draft;
      pending.persist = draftPersistenceRef.current;
    }
  }, [bumpScopeContentRevision, currentState.draft, scopeKey, scopePersistenceTarget]);
  useEffect(
    () => () => {
      const pending = stagedContentRef.current;
      if (!pending || pending.scopeKey !== scopeKey) return;
      pending.persist({
        ...pending.baseDraft,
        editorStateJson: undefined,
        mention: undefined,
        ...pending.content,
      });
      stagedContentRef.current = null;
    },
    [scopeKey],
  );
  const lastPersistedDraftRef = useRef<V4ComposerDraft | null>(null);
  useEffect(() => {
    if (
      draft.mode &&
      draft !== lastPersistedDraftRef.current &&
      stateRef.current.draft === draft &&
      stateRef.current.scopeKey === scopeKey
    ) {
      persistDraft(mergeStagedContent(draft));
      lastPersistedDraftRef.current = draft;
    }
  }, [draft, scopeKey, persistDraft, mergeStagedContent]);
  const updateComposerDraft = useCallback(
    (update: (current: V4ComposerDraft) => V4ComposerDraft) => {
      // 旧 scope 的延迟编辑器回调不能写入刚切换到的会话。
      if (!isCurrentScope()) return;
      const previous = mergeStagedContent(stateRef.current.draft);
      const next = update(previous);
      if (!hasSameComposerDraftContent(previous, next)) {
        bumpScopeContentRevision(scopePersistenceTarget);
      }
      const staged = stagedContentRef.current;
      if (staged?.scopeKey === scopeKey) stagedContentRef.current = null;
      const nextState = { ...stateRef.current, draft: next };
      stateRef.current = nextState;
      scopePersistenceTarget.baseDraft = next;
      scopePersistenceTarget.persist = draftPersistenceRef.current;
      const selection =
        next.modelSelection === previous.modelSelection
          ? draftConfigRef.current.modelSelection
          : next.modelSelection;
      draftConfigRef.current = {
        mode: next.mode,
        planEnabled: next.planEnabled ?? false,
        modelSelection: selection,
        provider: selection?.providerId ?? "",
        model: selection?.modelId ?? "",
        thought: selection?.options?.reasoningLevel ?? "",
      };
      setStoredState(nextState);
      persistDraft(next);
      lastPersistedDraftRef.current = next;
    },
    [
      bumpScopeContentRevision,
      isCurrentScope,
      mergeStagedContent,
      persistDraft,
      scopeKey,
      scopePersistenceTarget,
    ],
  );
  const updateDraftConfig = useCallback(
    (update: (current: Partial<SessionConfigState>) => Partial<SessionConfigState>) => {
      const next = update(draftConfigRef.current);
      const mode = submissionModeSchema.safeParse(next.mode);
      updateComposerDraft((current) => ({
        ...current,
        mode: mode.success ? mode.data : current.mode,
        modelSelection: next.modelSelection,
        // 导入等待目录期间的显式选择也是有效选择，不能再被默认初始化覆盖。
        ...(current.mode ? {} : { mode: mode.success ? mode.data : "build" }),
      }));
    },
    [updateComposerDraft],
  );
  const observeDraftPermissionGrant = useCallback(
    (sourceSessionId: string, config: Partial<SessionConfigState>) => {
      if (sessionId !== null || !isCurrentScope() || stateRef.current.promotedSessionId) return;
      const previous = stateRef.current.observedConfig;
      const permissionGrantId = config.permissionGrant?.interactionId;
      if (
        previous?.sourceSessionId === sourceSessionId &&
        previous.permissionGrantId === permissionGrantId
      )
        return;
      const next = { ...stateRef.current, observedConfig: { sourceSessionId, permissionGrantId } };
      stateRef.current = next;
      setStoredState(next);
      // 草稿此前未观察授权，首发会携带旧 mode 撤销完全访问；只消费同一来源的新授权。
      if (previous?.sourceSessionId !== sourceSessionId || !permissionGrantId) return;
      const mode = submissionModeSchema.safeParse(config.mode);
      if (!mode.success || mode.data === "plan") return;
      logger.info("[v4-composer] 草稿同步完全访问授权", {
        sourceSessionId,
        permissionGrantId,
        mode: mode.data,
      });
      updateComposerDraft((current) => ({ ...current, mode: mode.data }));
    },
    [sessionId, isCurrentScope, updateComposerDraft],
  );
  const captureAcceptedModelSelection = useCallback(
    (selection: ModelSelection, expectedSelection: ModelSelection = selection): (() => void) => {
      const original = stateRef.current.draft.modelSelection;
      const effective = draftConfigRef.current.modelSelection;
      // 对象键顺序不是选择身份；协议重建同一选择时不能因此丢掉 accepted 写回。
      if (
        effective?.providerId !== expectedSelection.providerId ||
        effective.modelId !== expectedSelection.modelId ||
        effective.options?.reasoningLevel !== expectedSelection.options?.reasoningLevel
      )
        return () => {};
      return () => {
        // 自动对应只在本次提交被接纳后固定；旧 ACK 不得覆盖期间的新意图或新 scope。
        if (
          stateRef.current.scopeKey !== scopeKey ||
          stateRef.current.draft.modelSelection !== original
        )
          return;
        updateComposerDraft((current) => ({ ...current, modelSelection: selection }));
      };
    },
    [scopeKey, updateComposerDraft],
  );
  const resolveInitialDraftConfig = useCallback((): Partial<SessionConfigState> | undefined => {
    if (!draftConfigRef.current.mode) return undefined;
    const config = { ...draftConfigRef.current };
    if (appFollowupMode) {
      config.followupMode = appFollowupMode;
    }
    return config;
  }, [appFollowupMode]);

  const stageComposerContent = useCallback(
    (content: Pick<V4ComposerDraft, "text" | "editorStateJson" | "mention">) => {
      // scopeKey 会在 A₁→B→A₂ 后复用；旧输入回调必须同时校验本次挂载身份。
      if (!isCurrentScope()) return;
      stagedContentRef.current = {
        scopeKey,
        incarnation,
        contentRevision: scopePersistenceTarget.contentRevision,
        content,
        baseDraft: stateRef.current.draft,
        persist: draftPersistenceRef.current,
      };
      bumpScopeContentRevision(scopePersistenceTarget);
      if (stateRef.current.promotedSessionId) {
        // 首发接纳到路由切换之间仍是同一 pane；这一窄窗口需同步更新 owner，避免 render 读取 ref。
        const nextDraft = {
          ...stateRef.current.draft,
          editorStateJson: undefined,
          mention: undefined,
          ...content,
        };
        const nextState = { ...stateRef.current, draft: nextDraft };
        stateRef.current = nextState;
        scopePersistenceTarget.baseDraft = nextDraft;
        scopePersistenceTarget.persist = draftPersistenceRef.current;
        setStoredState(nextState);
      }
    },
    [bumpScopeContentRevision, incarnation, isCurrentScope, scopeKey, scopePersistenceTarget],
  );
  const captureComposerContentLifecycleCommit = useCallback((restore?: RestoreComposerDraft) => {
    const target = scopePersistenceTarget;
    const revision = target.contentRevision;
    revision.restore = restore;
    let active = true;
    return (content?: ComposerDraftContent) => {
      if (!active) return;
      active = false;
      if (revision.restore === restore) delete revision.restore;
      if (!content) return;
      const draft = {
        ...target.baseDraft,
        editorStateJson: undefined,
        mention: undefined,
        ...content,
      };
      if (!hasSameComposerDraftContent(target.baseDraft, draft)) bumpScopeContentRevision(target);
      target.baseDraft = draft;
      target.persist(draft);
      const pending = stagedContentRef.current;
      if (pending?.scopeKey === target.scopeKey) stagedContentRef.current = null;
    };
  }, [bumpScopeContentRevision, scopePersistenceTarget]);
  const captureComposerSubmissionDraftTransaction = useCallback(
    (content: ComposerDraftContent): ComposerSubmissionDraftTransaction => {
      const target = scopePersistenceTarget;
      const submittedContent = {
        text: content.text,
        editorStateJson: content.editorStateJson,
        mention: content.mention,
      };
      const capturedRevision = target.contentRevision.current;
      const releaseClaim = () => {
        if (claimedRevisions.get(target.scopeKey) === target.contentRevision) {
          claimedRevisions.delete(target.scopeKey);
        }
      };
      let state: "captured" | "claimed" | "restored" | "finalized" = "captured";
      let claimedRevision: number | null = null;
      let restoredRevision: number | null = null;
      const isCurrent = () =>
        mountedRef.current &&
        stateRef.current.incarnation === target.incarnation &&
        stateRef.current.draft.text === target.baseDraft.text;
      const clearPending = () => {
        const pending = stagedContentRef.current;
        if (pending?.scopeKey === target.scopeKey && pending.incarnation === target.incarnation) {
          stagedContentRef.current = null;
        }
      };
      return {
        matchesTarget: (candidateScopeToken) => candidateScopeToken === target.incarnation,
        claim: () => {
          if (
            state !== "captured" ||
            !isCurrent() ||
            target.contentRevision.current !== capturedRevision
          ) {
            return false;
          }
          const claimedDraft = {
            ...target.baseDraft,
            text: "",
            editorStateJson: undefined,
            mention: undefined,
          };
          target.baseDraft = claimedDraft;
          bumpScopeContentRevision(target);
          claimedRevision = target.contentRevision.current;
          claimedRevisions.set(target.scopeKey, target.contentRevision);
          state = "claimed";
          target.persist(claimedDraft);
          const nextState = { ...stateRef.current, draft: claimedDraft };
          stateRef.current = nextState;
          setStoredState(nextState);
          clearPending();
          return true;
        },
        restore: () => {
          if (state !== "claimed" || claimedRevision === null) {
            return { current: isCurrent(), applied: state === "restored" };
          }
          const current = isCurrent();
          const restored = target.contentRevision.current === claimedRevision;
          if (restored) {
            const restoredDraft = {
              ...target.baseDraft,
              ...submittedContent,
            };
            target.baseDraft = restoredDraft;
            bumpScopeContentRevision(target);
            restoredRevision = target.contentRevision.current;
            if (!current && target.contentRevision.restore) {
              // 新挂载负责合并当前配置、保存并刷新 Lexical；旧实例不再写回过期快照。
              const restoredAt = target.contentRevision.restore(submittedContent);
              restoredRevision = target.contentRevision.current;
              state = "restored";
              clearPending();
              return { current, applied: true, restoredAt };
            } else {
              target.persist(restoredDraft);
            }
            if (current) {
              const nextState = { ...stateRef.current, draft: restoredDraft };
              stateRef.current = nextState;
              setStoredState(nextState);
            }
            state = "restored";
          }
          if (restored) clearPending();
          return { current, applied: restored };
        },
        release: () => {
          releaseClaim();
          state = "finalized";
        },
        finalize: () => {
          // ACK、投影和发送 Promise 可先后到达；事务唯一持有结算状态，副作用只执行一次。
          if (state === "finalized") return null;
          releaseClaim();
          const current = isCurrent();
          const pending = stagedContentRef.current;
          if (pending?.scopeKey === target.scopeKey && pending.incarnation === target.incarnation) {
            target.baseDraft = {
              ...pending.baseDraft,
              editorStateJson: undefined,
              mention: undefined,
              ...pending.content,
            };
            bumpScopeContentRevision(target);
            target.persist(target.baseDraft);
            stagedContentRef.current = null;
            if (current) {
              const nextState = { ...stateRef.current, draft: target.baseDraft };
              stateRef.current = nextState;
              setStoredState(nextState);
            }
          }
          const expectedRevision =
            state === "claimed" ? claimedRevision : state === "restored" ? restoredRevision : null;
          const finalized =
            expectedRevision !== null && target.contentRevision.current === expectedRevision;
          // 占用时已经写空；旧 pane 不得在接纳时再次覆盖重新挂载后保存的配置或内容。
          if (finalized && (current || state === "restored")) {
            const finalizedDraft = {
              ...target.baseDraft,
              text: "",
              editorStateJson: undefined,
              mention: undefined,
            };
            target.baseDraft = finalizedDraft;
            bumpScopeContentRevision(target);
            target.persist(finalizedDraft);
            if (current) {
              const nextState = { ...stateRef.current, draft: finalizedDraft };
              stateRef.current = nextState;
              setStoredState(nextState);
            }
          }
          state = "finalized";
          clearPending();
          return { current, applied: finalized };
        },
      };
    },
    [bumpScopeContentRevision, scopePersistenceTarget],
  );
  const persistComposerContent = useCallback(
    (content: ComposerDraftContent) => {
      if (!isCurrentScope()) return;
      // Bug 根因：350ms 自动保存走配置 setState，导致整页、Logo 和 Timeline 一起刷新。
      // 正文继续由编辑器及既有 staged buffer 持有；配置变更/发送事务仍会合并或结算它。
      // 重挂后尚未编辑的空框发生 blur，并不代表用户改稿。
      if (
        !content.text &&
        claimedRevisions.has(scopeKey) &&
        !mergeStagedContent(stateRef.current.draft).text
      ) return;
      stageComposerContent(content);
      persistDraft(mergeStagedContent(stateRef.current.draft));
    },
    [isCurrentScope, stageComposerContent, persistDraft, mergeStagedContent, scopeKey],
  );
  const updateComposerContent = useCallback(
    (content: Pick<V4ComposerDraft, "text" | "editorStateJson" | "mention">) => {
      updateComposerDraft((current) => ({
        ...current,
        editorStateJson: undefined,
        mention: undefined,
        ...content,
      }));
    },
    [updateComposerDraft],
  );

  const promoteComposerDraft = useCallback(
    (createdSessionId: string) => {
      if (!isCurrentScope() || scopeId !== V4_DRAFT_SCOPE_ROOT) return false;
      const targetSessionId = createdSessionId.trim();
      if (!targetSessionId) return false;
      // 首发 Snapshot 可能迟到：空正文只在内存交接配置，有新文字则先写目标再删来源。
      const draftForPromotion = mergeStagedContent(stateRef.current.draft);
      // 晋升只改变会话归属；仅本页的讨论不得写入或清除本地持久化草稿。
      const written = persistV4ComposerDraft(
        workspacePath,
        workspaceIdentity,
        targetSessionId,
        draftForPromotion,
        newTaskComposerScope,
        pageOnly,
      );
      if (!written) return false;
      const staged = stagedContentRef.current;
      if (staged?.scopeKey === scopeKey) stagedContentRef.current = null;
      const next = {
        ...stateRef.current,
        draft: draftForPromotion,
        promotedSessionId: targetSessionId,
      };
      stateRef.current = next;
      const promotedPersistence = createDraftPersistence(targetSessionId);
      scopePersistenceTarget.baseDraft = draftForPromotion;
      scopePersistenceTarget.persist = promotedPersistence;
      draftPersistenceRef.current = promotedPersistence;
      setStoredState(next);
      clearV4ComposerDraft(
        workspacePath,
        workspaceIdentity,
        V4_DRAFT_SCOPE_ROOT,
        newTaskComposerScope,
        pageOnly,
      );
      return true;
    },
    [
      createDraftPersistence,
      pageOnly,
      scopeId,
      isCurrentScope,
      mergeStagedContent,
      scopeKey,
      scopePersistenceTarget,
      workspaceIdentity,
      workspacePath,
      newTaskComposerScope,
    ],
  );

  const handleDraftSelectModel = useCallback(
    (modelProvider: string, model: string, reasoningLevel?: string) => {
      const modelId = modelProvider ? `${modelProvider}/${model}` : model;
      const parsedSelection = parseModelPickerValue(modelId);
      // 原因：调档后解析尚未返回时，菜单仍使用同 Host 的保留目录；只读 ready view
      // 会把随后主动选模写成无档位意图，永久显示“—”。目录仅用于选模，不放行提交。
      const catalog =
        modelSelectionView ??
        (modelSelectionRead.state.status === "loading" ? modelSelectionRead.state.catalog : null);
      const modelSelection = reasoningLevel
        ? { ...parsedSelection, options: { reasoningLevel } }
        : catalog
          ? (completeNewModelSelection(catalog, parsedSelection) ?? parsedSelection)
          : parsedSelection;
      logger.debug("[v4-draft-config] select model", {
        modelProvider,
        model,
        modelId,
        modelSelectionProviderId: modelSelection.providerId,
        modelSelectionModelId: modelSelection.modelId,
        workspacePath,
        workspaceIdentity: workspaceIdentity ?? null,
      });
      updateDraftConfig((current) => applyDraftModelSelection(current, modelSelection));
    },
    [
      modelSelectionView,
      modelSelectionRead.state,
      updateDraftConfig,
      workspaceIdentity,
      workspacePath,
    ],
  );

  const handleDraftSelectThought = useCallback(
    (thought: string) => {
      updateDraftConfig((current) => {
        const providerId = current.modelSelection?.providerId ?? current.provider?.trim();
        const modelId = current.modelSelection?.modelId ?? current.model?.trim();
        if (!providerId || !modelId) return { ...current, thought };
        const reasoningLevel = thought.trim();
        return {
          ...current,
          modelSelection: {
            providerId,
            modelId,
            ...(reasoningLevel
              ? {
                  options: {
                    ...current.modelSelection?.options,
                    reasoningLevel,
                  },
                }
              : {}),
          },
          thought,
        };
      });
    },
    [updateDraftConfig],
  );

  const handleDraftSwitchMode = useCallback(
    (mode: string) => {
      if (mode === "plan" || mode === "plan-off") {
        updateComposerDraft((current) => ({
          ...current,
          mode: current.mode === "plan" ? "build" : (current.mode ?? "build"),
          planEnabled: mode === "plan",
        }));
        return;
      }
      // 模式与模型同属当前 scope；不再写全局偏好，避免别的任务反向覆盖。
      const parsed = submissionModeSchema.safeParse(mode);
      if (parsed.success) {
        updateComposerDraft((current) => ({
          ...current,
          mode: parsed.data,
        }));
      }
    },
    [updateComposerDraft],
  );

  return {
    modelSelectionRead,
    draftConfig,
    draftConfigRef,
    resolveInitialDraftConfig,
    composerDraft: draft,
    composerDraftScopeToken: incarnation,
    stageComposerContent,
    captureComposerContentLifecycleCommit,
    captureComposerSubmissionDraftTransaction,
    persistComposerContent,
    updateComposerContent,
    promoteComposerDraft,
    captureAcceptedModelSelection,
    handleDraftSelectModel,
    handleDraftSelectThought,
    handleDraftSwitchMode,
    observeDraftPermissionGrant,
  };
}

/**
 * createSession payload 的草稿 config 片段。
 * draftConfig 为空对象时不携带 config；否则原样携带（含调用方传入的空串），
 * 调用方需自行确保其中是有效选择。
 */
export function buildDraftCreateConfigPayload(
  draftConfig: Partial<SessionConfigState>,
  appFollowupMode?: SessionConfigState["followupMode"] | null,
): { config?: Partial<SessionConfigState> } {
  const config: Partial<SessionConfigState> = { ...draftConfig };
  if (appFollowupMode) {
    config.followupMode = appFollowupMode;
  }
  return Object.keys(config).length > 0 ? { config } : {};
}
