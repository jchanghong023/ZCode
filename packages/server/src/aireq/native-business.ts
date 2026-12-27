import { businessRule } from "./errors.js";
import { aireqMaterialPath } from "@zcode/services/aireq";
import type { BusinessOmpTurn } from "./workflow-state.js";
import {
  readNativeSessionContext,
  readAIReqProjectWorkspace,
  readAIReqProjectWorkspaces,
  ensureProductionDiscussionBinding,
  prepareDocumentWorkspace,
  workflowChanges,
  requireSolutionAccess,
  requireLandedSolutionBasis,
  beginManagedMaterialTurn,
  recordDocumentRestoreBaseline,
} from "./workflow.js";
import { currentIdentity, withAIReqIdentity } from "./identity.js";
import { productionStore } from "./production-store.js";
import { configuredStorageDirectory, readProjectSetting } from "./project-settings.js";
import { AIREQ_WORKSPACE_IDENTITY } from "./session-refs.js";
import { prepareReviewContext } from "./omp-materials.js";
import type { BusinessOmpReview, DocumentReviewRun } from "./document-review.js";

export class AIReqNativeBusiness {
  private readonly nativeDrafts = new Map<string, { actor: string; exists: () => boolean }>();

  registerNativeDraft(sessionId: string, exists: () => boolean): void {
    if (this.nativeDrafts.get(sessionId)?.exists()) throw businessRule("原生草稿已登记。");
    this.nativeDrafts.set(sessionId, { actor: this.actorKey(), exists });
  }
  actorKey(): string {
    const actor = currentIdentity();
    if (!actor) throw businessRule("连接身份无效，请重新进入工作区。");
    return `${actor.employeeId}:${actor.clientId}`;
  }
  isPublishedNativeSession(sessionId: string): boolean {
    // 资格只取同 owner 当前 canonical 引用；热路径不应按每个项目重复构建工作流投影。
    return readNativeSessionContext(sessionId) !== undefined;
  }
  getNativeBinding(sessionId: string) {
    const ref = readNativeSessionContext(sessionId)?.ref;
    if (ref) {
      // 发布后由工作流引用授权，不再持有私有草稿；命令回执仍由原生服务独立保存。
      this.nativeDrafts.delete(sessionId);
      return ref.runtimeModel;
    }
    const draft = this.nativeDrafts.get(sessionId);
    if (draft && draft.actor !== this.actorKey())
      throw businessRule("会话不存在或当前无法访问，请返回需求重新打开。");
  }
  getDiscussionSkillDirectory(sessionId: string): string | undefined {
    const ref = readNativeSessionContext(sessionId)?.ref;
    if (!ref) return;
    return configuredStorageDirectory(ref.projectId);
  }
  getDiscussionWorkspace(sessionId: string) {
    const ref = readNativeSessionContext(sessionId)?.ref;
    if (!ref) return;
    return {
      ...readAIReqProjectWorkspace(ref.projectId),
      directory: configuredStorageDirectory(ref.projectId),
    };
  }
  getSkillWorkspace(workspace: { workspacePath: string; workspaceIdentity?: string }) {
    const prefix = `${AIREQ_WORKSPACE_IDENTITY}:`;
    const identity = workspace.workspaceIdentity;
    if (!identity?.startsWith(prefix)) return;
    const projectId = identity.slice(prefix.length);
    if (!projectId || projectId === "personal") return;
    const canonical = readAIReqProjectWorkspaces()[projectId];
    if (
      !canonical ||
      canonical.kind !== "proposal" ||
      canonical.identity !== identity ||
      canonical.path !== workspace.workspacePath
    )
      return;
    return {
      workspacePath: workspace.workspacePath,
      directory: configuredStorageDirectory(projectId),
    };
  }
  recentDiscussionTarget(sessionId: string) {
    const target = readNativeSessionContext(sessionId);
    const project = readProjectSetting(target?.ref.projectId);
    if (!target || !project) return;
    const { ref, requirement } = target;
    return {
      projectId: ref.projectId,
      irId: ref.irId,
      releaseId: requirement.releaseId,
      phase: ref.phase,
      projectName: project.name,
      title: requirement.title,
    };
  }
  captureNativeReadPermission(sessionId: string): () => boolean {
    const actor = currentIdentity();
    if (!actor) return () => false;
    return () =>
      withAIReqIdentity(actor, () => {
        const ref = readNativeSessionContext(sessionId)?.ref;
        if (ref) {
          this.nativeDrafts.delete(sessionId);
          return true;
        }
        const draft = this.nativeDrafts.get(sessionId);
        return draft?.actor === this.actorKey() && draft.exists();
      });
  }
  assertNativeWritable(sessionId: string): void {
    if (!currentIdentity()) throw businessRule("连接身份无效，请重新进入工作区。");
    this.requireDiscussion(sessionId);
  }
  prepareNativeInput(sessionId: string): void {
    if (!currentIdentity()) throw businessRule("连接身份无效，请重新进入工作区。");
    const { ref } = this.requireDiscussion(sessionId);
    if (ref.phase === "solution") requireLandedSolutionBasis(ref);
    ensureProductionDiscussionBinding(sessionId);
  }

  private requireDiscussion(sessionId: string) {
    const target = readNativeSessionContext(sessionId);
    if (!target) throw businessRule("会话不属于当前 IR。");
    return target;
  }

  async prepareOmpTurn(sessionId: string, text: string): Promise<BusinessOmpTurn> {
    const { ref } = this.requireDiscussion(sessionId);
    if (ref.phase === "solution") requireLandedSolutionBasis(ref);
    const cwd = prepareDocumentWorkspace(ref.projectId, ref.irId);
    const before = beginManagedMaterialTurn(ref, ref.phase);
    let completed = false;
    const context =
      ref.phase === "requirements"
        ? `当前 IR：${ref.irId}。`
        : `需求正文：${aireqMaterialPath(ref.irId, "requirements.md")}。`;
    const promptSnapshot = ref.promptSnapshot ?? ref.modelConfig?.promptSnapshot;
    return {
      workMode: ref.phase,
      cwd,
      options: { appendSystemPrompt: promptSnapshot ? `${context}\n${promptSnapshot}` : context },
      prompt: text,
      // 原生执行仅在成功且未取消时提交。正常改稿不开放中断恢复入口。
      commit: () => {
        completed = true;
      },
      dispose: async () => {
        if (!completed && before && recordDocumentRestoreBaseline(ref, ref.phase, sessionId, before))
          return;
        workflowChanges.fire();
      },
    };
  }

  assertReviewWritable(run: DocumentReviewRun): void {
    const { ref } = this.requireDiscussion(run.sessionId);
    if (ref.phase === "solution") requireSolutionAccess(ref.projectId);
  }

  async prepareOmpReview(run: DocumentReviewRun, signal?: AbortSignal): Promise<BusinessOmpReview> {
    const store = productionStore();
    const actor = currentIdentity();
    if (!actor) throw businessRule("连接身份无效，请重新进入工作区。");
    return prepareReviewContext(
      store,
      run,
      () =>
        withAIReqIdentity(actor, () => {
          this.assertReviewWritable(run);
          requireLandedSolutionBasis(run);
          return configuredStorageDirectory(run.projectId);
        }),
      signal,
    );
  }
}
