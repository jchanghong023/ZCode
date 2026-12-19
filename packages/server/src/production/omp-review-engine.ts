import type { ModelSelection } from "@zcode/shared/model-selection";
import { mkdir, realpath } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";
import type { ProductionStore } from "../aireq/contract.js";
import type { OmpModelCatalogue } from "./omp.js";
import type { OmpRoleSettings, OmpSessionManager, SdkModules } from "./omp-sdk.js";
import { openNativeReviewJournal, runNativeReview, type OmpReviewRequest } from "./omp-review.js";
import { modelUnavailable, reviewNotRecoverable } from "./omp-errors.js";
import type { OmpSubagents } from "./omp-subagents.js";
import { sameJournal } from "./omp-child-journal.js";
import { actualChildModel } from "./omp-native-events.js";
import { projectTranscript } from "./tui-chat-history.js";

type ReviewAssignment = { agentId: string; journal: { file: string; nativeId: string } };

function assignmentKey(sessionId: string, turnId: string) {
  return "omp-review-journal:" + JSON.stringify([sessionId, turnId]);
}

async function restoreJournal<T>(read: Promise<T>): Promise<T> {
  try {
    return await read;
  } catch (cause) {
    // 已登记的日志缺失才是无法恢复；未知 I/O 错误留给上层脱敏。
    if ((cause as NodeJS.ErrnoException)?.code === "ENOENT") throw reviewNotRecoverable(cause);
    throw cause;
  }
}

function parentBindingKey(parentKey: string) {
  return "omp-review-parent:" + parentKey;
}

function isManagedJournal(root: string, file: string): boolean {
  const path = relative(root, file);
  return Boolean(path) && path !== ".." && !path.startsWith(".." + sep) && !isAbsolute(path);
}

export class OmpReviews {
  constructor(
    private readonly sdk: SdkModules,
    private readonly store: ProductionStore,
    private readonly getOwner: OmpSubagents["getOwner"],
  ) {}

  selection(
    settings: OmpRoleSettings,
    { models, preferred }: OmpModelCatalogue,
    slowOverride?: string,
  ): ModelSelection {
    const { model, thinkingLevel } = this.sdk.resolveModelOverride(
      [slowOverride ?? "@slow"],
      { getAvailable: () => models },
      settings,
    );
    if (model) {
      return {
        providerId: model.provider,
        modelId: model.id,
        ...(thinkingLevel !== undefined && { options: { reasoningLevel: thinkingLevel } }),
      };
    }
    if (slowOverride || !preferred) throw modelUnavailable();
    return preferred;
  }

  child(sessionId: string, turnId: string) {
    return this.store.get<ReviewAssignment>(assignmentKey(sessionId, turnId));
  }

  unlinkParent(parentKey: string): void {
    // 只解除当前父日志关联，按轮次保存的历史评审指派不变。
    this.store.set(parentBindingKey(parentKey), null);
  }

  async run(request: OmpReviewRequest) {
    const { cwd, signal, parentJournal, sessionId, turnId } = request;
    const { EventBus, SessionManager } = this.sdk;
    const parentKey = JSON.stringify(["aireq", sessionId, null]);
    const recordKey = "omp-file:" + parentKey;
    const bindingKey = parentBindingKey(parentKey);
    const sessionDir = join(this.store.root, "omp-sessions", "aireq");
    signal.throwIfAborted();
    const stored = this.store.get<string>(recordKey);
    const binding = parentJournal ?? this.store.get<ReviewAssignment["journal"]>(bindingKey);
    const storedFile = stored ? await restoreJournal(realpath(stored)) : undefined;
    if (!storedFile) await mkdir(sessionDir, { recursive: true });
    const root = await realpath(sessionDir);
    let manager: OmpSessionManager;
    if (storedFile) {
      // 项目可移动，父日志仍须匹配已登记的原生身份与受管文件。
      if (!binding?.nativeId || !isManagedJournal(root, storedFile)) throw reviewNotRecoverable();
      if (
        relative(storedFile, binding.file) &&
        relative(storedFile, await restoreJournal(realpath(binding.file)))
      )
        throw reviewNotRecoverable();
      manager = await restoreJournal(
        SessionManager.open(storedFile, undefined, undefined, {
          throwIfMissing: true,
          readOnly: true,
          suppressBreadcrumb: true,
        }),
      );
    } else {
      if (binding) throw reviewNotRecoverable();
      manager = SessionManager.create(cwd, root);
    }
    let journal: ReviewAssignment["journal"];
    try {
      const header = manager.getHeader();
      const file = manager.getSessionFile();
      if (!header?.id || !file?.endsWith(".jsonl") || (binding && header.id !== binding.nativeId))
        throw reviewNotRecoverable();
      if (storedFile) {
        journal = { file: storedFile, nativeId: header.id };
      } else {
        await manager.ensureOnDisk();
        const createdFile = await realpath(file);
        if (!isManagedJournal(root, createdFile)) throw reviewNotRecoverable();
        journal = { file: createdFile, nativeId: header.id };
        this.store.db.transaction(() => {
          this.store.set(recordKey, createdFile);
          this.store.set(bindingKey, journal);
        })();
      }
    } finally {
      await manager.close();
    }
    signal.throwIfAborted();
    const owner = this.getOwner(parentKey);
    const live =
      owner &&
      !owner.closing &&
      !owner.session.isDisposed &&
      owner.nativeId === journal.nativeId &&
      (await sameJournal(owner.file, journal.file))
        ? owner
        : undefined;
    return runNativeReview(
      this.sdk,
      {
        ...request,
        onChild: (child) => {
          if (child.status === "running")
            this.store.set(assignmentKey(sessionId, turnId), { agentId: child.id, journal });
          request.onChild(child);
        },
      },
      {
        ...journal,
        eventBus: live?.bus ?? new EventBus(),
        instanceKey: live?.session.instanceKey,
        agentId: live?.session.getAgentId?.(),
      },
    );
  }

  async transcript(sessionId: string, turnId: string, agentId: string) {
    const assignment = this.child(sessionId, turnId);
    if (assignment?.agentId !== agentId) return null;
    const opened = await openNativeReviewJournal(
      this.sdk.SessionManager.open,
      assignment.journal,
      agentId,
    );
    if (!opened) return null;
    try {
      const header = opened.manager.getHeader();
      if (!header?.id) return null;
      const messages = opened.manager.buildSessionContext({ transcript: true }).messages;
      const { rows } = projectTranscript(messages, 0, {
        personal: false,
        filePreviewRoot: header.cwd,
      });
      return { rows, actualModel: actualChildModel(messages), nativeId: header.id, revision: opened.revision };
    } finally {
      await opened.manager.close();
    }
  }
}
