import { formatUserFacingError } from "@/lib/errorMessage.js";
import type { PanelImperativeHandle } from "react-resizable-panels";
import { AIReqSkillFilePreview } from "./AIReqSkillFilePreview.js";
import { createUuid } from "@zcode/shared";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ChevronDown,
  FileCode2,
  MessageSquare,
  WandSparkles,
  PanelLeftClose,
  PanelLeftOpen,
} from "lucide-react";
import { ResizablePanel, ResizablePanelGroup, ResizableHandle } from "@/components/ui/resizable.js";
import { Button } from "@/components/ui/button.js";
import { Label } from "@/components/ui/label.js";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs.js";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select.js";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible.js";
import { V4PaneConversationProvider } from "@/v4/V4ConversationContext.js";
import { AIReqSessionPane } from "../conversation/AIReqSessionPane.js";
import type { ExternalTextInsertRequest } from "@/v4/ConversationComposer.js";
import { useComposerClientNamespace } from "@/hooks/useServices.js";
import { clearV4ComposerDraft, resolveComposerScope } from "@/v4/composer/composerDraftStore.js";
import { pendingCommandRegistry } from "@/v4/pendingCommandRegistry.js";
import { useAIReqDataSource } from "../data-source.js";
import { useAIReq } from "../AIReqContext.js";
import type {
  AIReqSettingsDraftActions,
  AIReqSkillDesignDraft,
  AIReqSkillDesignPreview,
  AIReqSkillDesignSession,
} from "../contract.js";
import { AIReqSkillBriefForm } from "./AIReqSkillBriefForm.js";
import { AIREQ_PAGE_CONTENT_CLASSNAME } from "../shell/pageLayout.js";
import { cn } from "@/components/lib/utils.js";

type SkillDesignPageProps = {
  active: boolean;
  onDraftActionsChange: (actions: AIReqSettingsDraftActions | null) => void;
};

type ComposerInputPreview = { text: string; summary: string };

const skillDesignPanels = ["skill-brief", "skill-conversation"];

export function AIReqSkillDesignPage({ active, onDraftActionsChange }: SkillDesignPageProps) {
  const source = useAIReqDataSource();
  const aireq = useAIReq();
  const project = aireq?.view?.projects.find((item) => item.id === aireq.selection.projectId);
  const developmentRoot = project ? source.projects?.readDevelopmentRoot(project.id) : undefined;
  return (
    <section
      className={cn(
        AIREQ_PAGE_CONTENT_CLASSNAME,
        "flex min-h-0 flex-1 flex-col overflow-hidden bg-background pb-4 lg:pb-4",
      )}
      aria-label="Skill 设计"
    >
      {source.skillDesign ? (
        <SkillDesignEditor
          key={`${source.backend?.id}:${project?.id ?? "personal"}`}
          projectId={project?.id ?? "personal"}
          projectName={project?.name ?? "未选择项目"}
          workspacePath={developmentRoot ?? source.skillDesign.storage.workspacePath}
          developmentRoot={developmentRoot}
          active={active}
          onDraftActionsChange={onDraftActionsChange}
        />
      ) : (
        <p role="status" className="text-ui-sm text-foreground-subtle">
          技能设计暂不可用，请稍后重试。
        </p>
      )}
    </section>
  );
}

function SkillDesignEditor({
  projectId,
  projectName,
  workspacePath,
  developmentRoot,
  active,
  onDraftActionsChange,
}: {
  projectId: string;
  projectName: string;
  workspacePath: string;
  developmentRoot?: string;
} & SkillDesignPageProps) {
  const source = useAIReqDataSource();
  const design = source.skillDesign!;
  const [session, setSession] = useState<AIReqSkillDesignSession>();
  const [loadError, setLoadError] = useState("");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    // Reconnect reads the existing private session; only opening a new scope may allocate it.
    if (session) return;
    let active = true;
    setLoadError("");
    void (async () => {
      try {
        const next = await design.session(projectId);
        if (active) setSession(next);
      } catch (cause) {
        if (active) setLoadError(formatUserFacingError(cause, "加载技能设计会话失败，请重试。"));
      }
    })();
    return () => {
      active = false;
    };
  }, [design, projectId, attempt, session]);
  if (loadError)
    return (
      <div className="space-y-2">
        <p role="alert" className="text-ui-sm text-destructive">
          {loadError}
        </p>
        <Button variant="outline" onClick={() => setAttempt((value) => value + 1)}>
          重试
        </Button>
      </div>
    );
  if (!session)
    return (
      <p role="status" className="text-ui-sm text-foreground-subtle">
        正在加载技能设计会话…
      </p>
    );
  return (
    <ReadySkillDesignEditor
      key={session.sessionId}
      {...{ projectId, projectName, workspacePath, developmentRoot }}
      active={active}
      onDraftActionsChange={onDraftActionsChange}
      session={session}
    />
  );
}

function ReadySkillDesignEditor({
  projectId,
  projectName,
  workspacePath,
  developmentRoot,
  session: { sessionId, workspaceIdentity, temporaryDirectory },
  active: editorActive,
  onDraftActionsChange,
}: {
  projectId: string;
  projectName: string;
  workspacePath: string;
  developmentRoot?: string;
  session: AIReqSkillDesignSession;
} & SkillDesignPageProps) {
  const source = useAIReqDataSource();
  const design = source.skillDesign!;
  const scope = useMemo(
    () => ({ workspacePath, workspaceIdentity }),
    [workspacePath, workspaceIdentity],
  );
  const clientNamespace = useComposerClientNamespace();
  useEffect(() => {
    // 旧版把对话草稿与待查命令写入浏览器；只清理已确认属于当前账号和项目的私有会话。
    pendingCommandRegistry.discardSession(sessionId);
    clearV4ComposerDraft(
      workspacePath,
      workspaceIdentity,
      sessionId,
      resolveComposerScope(null, workspaceIdentity, clientNamespace),
    );
  }, [clientNamespace, sessionId, workspaceIdentity, workspacePath]);
  const [draft, setDraft] = useState<AIReqSkillDesignDraft>();
  const [preview, setPreview] = useState<AIReqSkillDesignPreview>();
  const [skillPaths, setSkillPaths] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [filling, setFilling] = useState(false);
  const active = useRef(true);
  const draftVersion = useRef(0);
  const pendingDraftSaves = useRef(0);
  const [pendingDraftSaveCount, setPendingDraftSaveCount] = useState(0);
  const draftSave = useRef<Promise<void>>(Promise.resolve());
  const draftSaveError = useRef<unknown>(undefined);
  const [draftUnsettled, setDraftUnsettled] = useState(false);
  const [discardedRevision, setDiscardedRevision] = useState<number>();
  const currentActions = useRef<AIReqSettingsDraftActions | null>(null);
  const [tab, setTab] = useState("chat");
  const briefPanel = useRef<PanelImperativeHandle | null>(null);
  const [briefOpen, setBriefOpen] = useState(true);
  const [composerInputPreview, setComposerInputPreview] = useState<ComposerInputPreview>();
  const [insertRequest, setInsertRequest] = useState<ExternalTextInsertRequest | null>(null);
  const [insertRetry, setInsertRetry] = useState(0);
  const [insertTimedOut, setInsertTimedOut] = useState(false);
  const requestId = useRef(0);
  const pendingInsert = useRef<(ExternalTextInsertRequest & { summary: string }) | null>(null);
  const lastFilledText = useRef<string | undefined>(undefined);
  const [fillError, setFillError] = useState("");
  const [selectedFile, setSelectedFile] = useState("SKILL.md");
  const [saveTarget, setSaveTarget] = useState<"project" | "user">(
    developmentRoot ? "project" : "user",
  );
  const previewRevision = useRef<number | undefined>(undefined);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [savedReceipt, setSavedReceipt] = useState<AIReqSkillDesignPreview["savedReceipt"]>();
  const savedPath = savedReceipt?.revision === preview?.revision ? (savedReceipt?.path ?? "") : "";
  const [viewedFiles, setViewedFiles] = useState<{ revision: number; paths: Set<string> }>();
  const saveOperation = useRef<{ key: string; id: string } | undefined>(undefined);
  const saveInFlight = useRef(false);
  const targetName = preview?.name ?? "";
  const validName = /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(targetName) && targetName.length <= 64;
  const targetDirectory = !preview
    ? undefined
    : saveTarget === "user"
      ? `${design.storage.sharedSkillsDirectory}/${targetName}`
      : developmentRoot
        ? `${developmentRoot}/.omp/skills/${targetName}`
        : undefined;
  const collision = skillPaths.includes(`${targetDirectory}/SKILL.md`);
  const file = preview?.files.find((item) => item.path === selectedFile) ?? preview?.files[0];
  const viewedCount =
    viewedFiles?.revision === preview?.revision
      ? (preview?.files.filter((item) => viewedFiles?.paths.has(item.path)).length ?? 0)
      : 0;
  const allFilesViewed = Boolean(preview?.files.length && viewedCount === preview.files.length);
  // 预览页 forceMount 不代表用户看过；只登记当前可见文件，版本变化后旧记录不再有效。
  useEffect(() => {
    if (!editorActive || tab !== "preview" || !preview || !file) return;
    setViewedFiles((current) => {
      if (current?.revision === preview.revision && current.paths.has(file.path)) return current;
      return {
        revision: preview.revision,
        paths: new Set([
          ...(current?.revision === preview.revision ? current.paths : []),
          file.path,
        ]),
      };
    });
  }, [editorActive, tab, preview, file]);
  const generationStatus = savedPath
    ? `第 ${savedReceipt!.revision} 版已保存`
    : preview
      ? `第 ${preview.revision} 版 · 待确认保存`
      : "";
  const updateDraft = (next: AIReqSkillDesignDraft) => {
    setDraft(next);
    setDraftUnsettled(true);
    setNotice("");
    const version = ++draftVersion.current;
    pendingDraftSaves.current++;
    setPendingDraftSaveCount(pendingDraftSaves.current);
    const save = draftSave.current.then(async () => {
      const { notes: _notes, ...fields } = next;
      await design.saveDraft(sessionId, fields);
    });
    draftSave.current = save.catch(() => {});
    return save
      .then(
        () => {
          if (version === draftVersion.current) {
            draftSaveError.current = undefined;
            if (active.current) setError("");
            if (active.current) setDraftUnsettled(false);
          }
          return true;
        },
        (cause) => {
          if (version === draftVersion.current) {
            draftSaveError.current = cause;
            if (active.current)
              setError(formatUserFacingError(cause, "保存技能说明失败，请重试。"));
          }
          return false;
        },
      )
      .finally(() => {
        pendingDraftSaves.current--;
        if (active.current) setPendingDraftSaveCount(pendingDraftSaves.current);
      });
  };
  const [refreshAttempt, setRefreshAttempt] = useState(0);
  useEffect(() => {
    active.current = true;
    let disposed = false;
    let revision = 0;
    const refresh = async () => {
      const request = ++revision;
      const editVersion = draftVersion.current;
      const canReadDraft = pendingDraftSaves.current === 0 && !draftSaveError.current;
      try {
        const [nextDraft, next, nextSkillPaths] = await Promise.all([
          design.read(sessionId),
          design.readPreview(sessionId),
          design.listSkills(sessionId),
        ]);
        if (disposed || request !== revision) return;
        // 表单编辑由本地序列保护；对话追加 notes 则仍以服务端事实更新。
        setDraft((current) =>
          canReadDraft && pendingDraftSaves.current === 0 && editVersion === draftVersion.current
            ? nextDraft
            : current
              ? { ...current, notes: nextDraft.notes }
              : current,
        );
        if (previewRevision.current !== next?.revision) {
          setSavedReceipt(undefined);
          setNotice("");
          setFillError("");
        }
        previewRevision.current = next?.revision;
        setPreview(next);
        setSavedReceipt(
          next?.savedReceipt?.revision === next?.revision ? next?.savedReceipt : undefined,
        );
        if (next?.savedReceipt?.revision === next?.revision && next?.savedReceipt)
          setSaveTarget(next.savedReceipt.target);
        setSkillPaths(nextSkillPaths);
        if (!draftSaveError.current) setError("");
        setLoading(false);
      } catch (cause) {
        if (disposed || request !== revision) return;
        setError(formatUserFacingError(cause, "加载技能设计数据失败，请重试。"));
        setLoading(false);
      }
    };
    const subscription = design.subscribe((id) => {
      if (id === sessionId) void refresh();
    });
    void refresh();
    return () => {
      disposed = true;
      active.current = false;
      subscription.dispose();
    };
  }, [design, sessionId, refreshAttempt]);
  const handleInsertApplied = useCallback((appliedId: number) => {
    // 切页后旧会话的迟到 ACK 不得改写其他草稿的替换基线。
    if (!active.current) return;
    const pending = pendingInsert.current;
    if (pending?.requestId !== appliedId) return;
    // 只有匹配的实际应用 ACK 才推进下一次填入的替换基线。
    lastFilledText.current = pending.text;
    // 摘要只能跟随原生 editor 已提交且落入原 scope 的 ACK，不能把待处理请求当作正文事实。
    setComposerInputPreview({ text: pending.text, summary: pending.summary });
    pendingInsert.current = null;
    setInsertTimedOut(false);
    setFillError("");
    setInsertRequest(null);
    setNotice("已准备好，尚未发送。请到右侧核对后发送。");
  }, []);
  const fillComposer = async () => {
    setTab("chat");
    // 未结算的请求继续按原 requestId 等待实际应用 ACK；只有结算后才生成另一请求和新基线。
    if (pendingInsert.current) {
      setFillError("");
      setNotice("上一次填入尚未确认，正在等待确认；确认后可再次准备。");
      setInsertRetry((value) => value + 1);
      return;
    }
    if (filling || !draft) return;
    setNotice("");
    setFillError("");
    setFilling(true);
    try {
      await draftSave.current;
      if (draftSaveError.current) throw draftSaveError.current;
      const { notes: _notes, ...fields } = draft;
      const text = await design.prompt(sessionId, fields);
      if (!active.current) return;
      const request: ExternalTextInsertRequest & { summary: string } = {
        requestId: ++requestId.current,
        text,
        mode: "append",
        replaceText: lastFilledText.current,
        summary: fields.goal.trim() || "已整理技能说明，可展开核对全部内容。",
      };
      pendingInsert.current = request;
      setInsertRequest(request);
    } catch (cause) {
      if (active.current) setFillError(formatUserFacingError(cause, "生成聊天说明失败，请重试。"));
    } finally {
      if (active.current) setFilling(false);
    }
  };
  useEffect(() => {
    if (!insertRequest) return;
    const timer = window.setTimeout(() => {
      if (pendingInsert.current?.requestId !== insertRequest.requestId) return;
      // 超时不是明确失败：原请求按同一 requestId 继续等 ACK，只把按钮切成可重试状态。
      setInsertTimedOut(true);
      setNotice("");
      setFillError("聊天输入框尚未就绪，未确认填入成功。请稍后重试；表单内容已保留。");
    }, 8000);
    return () => window.clearTimeout(timer);
  }, [insertRequest]);
  const save = async () => {
    if (
      !targetDirectory ||
      !preview ||
      !validName ||
      !allFilesViewed ||
      collision ||
      savedPath ||
      saveInFlight.current
    )
      return false;
    const revision = preview.revision;
    const key = `${sessionId}:${revision}:${saveTarget}:${targetName}`;
    if (saveOperation.current?.key !== key) saveOperation.current = { key, id: createUuid() };
    const operationId = saveOperation.current.id;
    // React saving 投影尚未刷新时也须拒绝第二次保存；操作 ID 仍由原 owner 幂等裁决。
    saveInFlight.current = true;
    setSaving(true);
    try {
      await draftSave.current;
      if (draftSaveError.current) throw draftSaveError.current;
      const receipt = await design.savePreview(sessionId, saveTarget, revision, operationId);
      if (!active.current || previewRevision.current !== revision) return false;
      setSavedReceipt(receipt);
      setError("");
      setNotice("");
      setFillError("");
      return true;
    } catch (cause) {
      if (active.current) setError(formatUserFacingError(cause, "技能保存失败，请重试。"));
      return false;
    } finally {
      saveInFlight.current = false;
      if (active.current) setSaving(false);
    }
  };
  const unsavedPreview = Boolean(preview && !savedPath && preview.revision !== discardedRevision);
  const dirty = draftUnsettled || unsavedPreview;
  // 说明待结算不能绕过预览校验；失败与在途写入分开，失败后仍可显式丢弃离开。
  const canSave =
    !saving &&
    (!unsavedPreview || Boolean(targetDirectory && validName && allFilesViewed && !collision));
  const canDiscard = pendingDraftSaveCount === 0 && !saving;
  // 禁用保存时在离开弹窗说明当前预览的具体阻断原因，避免用户面对无反馈的按钮。
  const saveBlockedReason = !unsavedPreview
    ? undefined
    : !allFilesViewed
      ? "请取消并返回临时文件预览，逐一核对当前版本的全部文件后保存。"
      : !validName
        ? "技能标识无效，请取消并返回对话调整标识。"
        : collision
          ? "所选目标已有同名技能，请取消并返回对话调整标识或选择其他保存目标。"
          : !targetDirectory
            ? "保存目标不可用，请取消并返回临时文件预览选择有效目标。"
            : undefined;
  currentActions.current = {
    canSave,
    canDiscard,
    save: async () => {
      if (!canSave) return false;
      await draftSave.current;
      if (draftSaveError.current && (!draft || !(await updateDraft(draft)))) return false;
      return unsavedPreview ? save() : true;
    },
    discard: () => {
      if (pendingDraftSaves.current || saving) return;
      // 丢弃仅接纳离开，不清除失败或草稿，也不伪造写入成功；返回后仍可明确重试。
      setDraftUnsettled(false);
      setDiscardedRevision(preview?.revision);
    },
  };
  useEffect(() => {
    onDraftActionsChange(
      dirty
        ? {
            canSave,
            canDiscard,
            saveBlockedReason,
            save: () => currentActions.current?.save() ?? false,
            discard: () => currentActions.current?.discard(),
          }
        : null,
    );
    return () => onDraftActionsChange(null);
  }, [dirty, canSave, canDiscard, saveBlockedReason, onDraftActionsChange]);
  if (loading)
    return (
      <p role="status" className="text-ui-sm text-foreground-subtle">
        正在加载技能设计数据…
      </p>
    );
  if (!draft)
    return (
      <div className="space-y-2">
        <p role="alert" className="text-ui-sm text-destructive">
          {error || "加载技能设计数据失败。"}
        </p>
        <Button variant="outline" onClick={() => setRefreshAttempt((value) => value + 1)}>
          重试
        </Button>
      </div>
    );
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3" data-testid="aireq-skill-design">
      {error && (
        <div className="flex items-center gap-2">
          <p role="alert" className="text-ui-sm text-destructive">
            {error}
          </p>
          {Boolean(draftSaveError.current) && (
            <Button
              variant="ghost"
              disabled={pendingDraftSaveCount > 0 || saving}
              onClick={() => void updateDraft(draft)}
            >
              重试保存说明
            </Button>
          )}
          <Button variant="ghost" onClick={() => setRefreshAttempt((value) => value + 1)}>
            重新读取
          </Button>
        </div>
      )}
      <ResizablePanelGroup
        layoutId="aireq-skill-design-layout-v1"
        panelIds={skillDesignPanels}
        className="min-h-0 flex-1"
      >
        <ResizablePanel
          id="skill-brief"
          panelRef={briefPanel}
          defaultSize="40%"
          minSize="280px"
          maxSize="60%"
          collapsible
          collapsedSize="0px"
          onResize={(size) => setBriefOpen(size.asPercentage > 0)}
        >
          <AIReqSkillBriefForm
            draft={draft}
            briefOpen={briefOpen}
            temporaryDirectory={temporaryDirectory}
            fillError={fillError}
            insertPending={Boolean(insertRequest) && !insertTimedOut}
            notice={notice}
            filling={filling}
            updateDraft={updateDraft}
            fillComposer={fillComposer}
          />
        </ResizablePanel>
        {briefOpen && <ResizableHandle />}
        <ResizablePanel id="skill-conversation" defaultSize="60%" minSize="360px">
          <Tabs
            value={tab}
            onValueChange={setTab}
            className="flex h-full min-h-0 min-w-0 flex-col overflow-hidden rounded-lg border border-border"
          >
            <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border px-3 py-2">
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label={briefOpen ? "收起技能说明" : "展开技能说明"}
                  title={briefOpen ? "收起技能说明" : "展开技能说明"}
                  aria-expanded={briefOpen}
                  aria-controls="skill-design-brief"
                  onClick={() => {
                    if (briefPanel.current?.isCollapsed()) briefPanel.current.expand();
                    else briefPanel.current?.collapse();
                  }}
                >
                  {briefOpen ? (
                    <PanelLeftClose className="size-4" />
                  ) : (
                    <PanelLeftOpen className="size-4" />
                  )}
                </Button>
                <TabsList aria-label="技能设计工作区">
                  <TabsTrigger value="chat">
                    <MessageSquare className="size-3.5" />
                    设计对话
                  </TabsTrigger>
                  <TabsTrigger value="preview">
                    <FileCode2 className="size-3.5" />
                    临时文件预览
                    {preview && (
                      <span className="text-ui-sm text-foreground-subtle">
                        {preview.files.length}
                      </span>
                    )}
                  </TabsTrigger>
                </TabsList>
              </div>
              <span
                role="status"
                className="text-ui-sm text-foreground-subtle"
                data-testid="skill-design-generation-status"
              >
                {generationStatus}
              </span>
            </div>
            <TabsContent
              forceMount
              value="chat"
              className={tab === "chat" ? "flex min-h-0 flex-1 flex-col" : "hidden"}
            >
              <div className="relative min-h-0 flex-1" data-testid="skill-design-chat">
                <V4PaneConversationProvider scope={scope} sessionId={sessionId}>
                  <AIReqSessionPane
                    paneId={`skill-designer-${projectId}`}
                    sessionId={sessionId}
                    rootSessionId={sessionId}
                    workspacePath={scope.workspacePath}
                    workspaceIdentity={scope.workspaceIdentity}
                    embedded
                    pageOnlyInput
                    focused={editorActive && tab === "chat"}
                    conversationEmptyState={
                      <div className="mx-auto flex min-h-64 max-w-md flex-col items-center justify-center gap-3 px-6 py-8 text-center">
                        <WandSparkles className="size-6 text-foreground-subtle" />
                        <h2 className="text-ui-lg font-medium">从一个任务开始设计技能</h2>
                        <p className="text-ui-base leading-6 text-foreground-subtle">
                          {/* 收起说明面板后不再指向不可见的左侧区域。 */}
                          {briefOpen ? "在左侧整理目标，" : "展开“技能说明”整理目标，"}
                          或直接在下方描述需求。 核对内容并发送后，再预览和确认保存。
                        </p>
                      </div>
                    }
                    composerPlaceholder="描述想设计的技能，或补充修改要求…"
                    composerAriaLabel="技能设计对话输入"
                    composerInputPreview={composerInputPreview}
                    externalTextInsertRequest={insertRequest}
                    externalTextInsertRetry={insertRetry}
                    onExternalTextInsertApplied={handleInsertApplied}
                  />
                </V4PaneConversationProvider>
              </div>
            </TabsContent>
            <TabsContent
              forceMount
              value="preview"
              className={tab === "preview" ? "flex min-h-0 flex-1 flex-col" : "hidden"}
            >
              <div
                className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4"
                data-testid="skill-design-preview"
              >
                {!preview ? (
                  <div className="flex h-full flex-col items-center justify-center gap-3 text-center">
                    <FileCode2 className="size-6 text-foreground-subtle" />
                    <p className="text-ui-base">尚未生成临时文件</p>
                    <p className="max-w-sm text-ui-sm text-foreground-subtle">
                      在设计对话中发送技能需求。文件生成后会显示在这里，核对后再选择保存位置。
                    </p>
                    <Button variant="outline" onClick={() => setTab("chat")}>
                      返回设计对话
                    </Button>
                  </div>
                ) : (
                  <>
                    <Select value={file?.path} onValueChange={setSelectedFile}>
                      <SelectTrigger className="w-full" aria-label="选择临时技能文件">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {preview.files.map((item) => (
                          <SelectItem key={item.path} value={item.path}>
                            {item.path}
                            {viewedFiles?.revision === preview.revision &&
                            viewedFiles.paths.has(item.path)
                              ? " · 已预览"
                              : " · 待预览"}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <Collapsible>
                      <CollapsibleTrigger asChild>
                        <Button variant="ghost" size="sm" className="px-0 text-foreground-subtle">
                          <ChevronDown className="size-3" />
                          查看完整文件路径
                        </Button>
                      </CollapsibleTrigger>
                      <CollapsibleContent>
                        <p className="break-all font-mono text-ui-sm text-foreground-subtle">
                          {temporaryDirectory}/{file?.path}
                        </p>
                      </CollapsibleContent>
                    </Collapsible>
                    {file && <AIReqSkillFilePreview file={file} />}
                  </>
                )}
              </div>
              {preview && (
                <div
                  className="shrink-0 space-y-2 border-t border-border p-3"
                  data-testid="skill-design-save-target"
                >
                  <p className="text-ui-sm">
                    候选技能标识：
                    <span className="font-mono">{preview?.name ?? "发送后提供候选标识"}</span>
                  </p>
                  <div className="space-y-1.5">
                    <Label htmlFor="skill-save-scope">保存到</Label>
                    <Select
                      value={saveTarget}
                      disabled={Boolean(savedPath) || saving}
                      onValueChange={(value) => {
                        setSaveTarget(value as "project" | "user");
                        if (!draftSaveError.current) setError("");
                      }}
                    >
                      <SelectTrigger id="skill-save-scope" className="w-full">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="project" disabled={!developmentRoot}>
                          项目技能 · 当前有效项目
                        </SelectItem>
                        <SelectItem value="user">共享技能</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  <p className="text-ui-sm text-foreground-subtle">
                    {saveTarget === "project" ? `当前项目：${projectName}` : "团队共享技能"}
                  </p>
                  <p className="break-all font-mono text-ui-sm text-foreground-subtle">
                    {targetDirectory ??
                      "文件生成后显示保存路径。项目技能需选择有效项目，共享技能可独立保存。"}
                  </p>
                  {preview && (
                    <p className="text-ui-sm text-foreground-subtle">
                      将保存第 {preview.revision} 版的全部 {preview.files.length} 个文件，已预览{" "}
                      {viewedCount}/{preview.files.length}，不覆盖同名技能。
                    </p>
                  )}
                  {preview && !validName && (
                    <p role="alert" className="text-ui-sm text-destructive">
                      标识只能包含小写字母、数字和连字符，最长 64 个字符。
                    </p>
                  )}
                  {collision && !savedPath && (
                    <p role="alert" className="text-ui-sm text-destructive">
                      所选目标已有同名技能，请返回对话调整标识，或选择其他保存目标。
                    </p>
                  )}
                  {savedPath && (
                    <p role="status" className="break-all text-ui-sm text-foreground-subtle">
                      已保存第 {savedReceipt!.revision} 版：{savedReceipt!.path}
                    </p>
                  )}
                  <div className="flex items-center justify-end gap-2">
                    <Button
                      variant="ghost"
                      onClick={() => {
                        setTab("chat");
                      }}
                    >
                      继续讨论修改
                    </Button>
                    <Button
                      disabled={
                        !targetDirectory ||
                        !preview ||
                        collision ||
                        !validName ||
                        !allFilesViewed ||
                        Boolean(savedPath) ||
                        saving
                      }
                      onClick={save}
                    >
                      确认保存技能
                    </Button>
                  </div>
                </div>
              )}
            </TabsContent>
          </Tabs>
        </ResizablePanel>
      </ResizablePanelGroup>
    </div>
  );
}
