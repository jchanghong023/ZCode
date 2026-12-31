import type { ModelSelection } from "@zcode/shared/model-selection";
import { realpath } from "node:fs/promises";
import { relative } from "node:path";
import {
  businessDirectory,
  currentBusinessJournal,
  managedJournalFile,
  prepareBusinessDirectory,
  storedBusinessJournal,
  type ParentJournal,
} from "./omp-managed-journal.js";
import type { InstanceStore } from "./instance-store.js";
import type { OmpModelCatalogue } from "./omp.js";
import type { OmpRoleSettings, OmpSessionManager, SdkModules } from "./omp-sdk.js";
import { openNativeReviewJournal, runNativeReview, type OmpReviewRequest } from "./omp-review.js";
import { modelUnavailable, reviewNotRecoverable } from "./omp-errors.js";
import type { OmpSubagents } from "./omp-subagents.js";
import { sameJournal } from "./omp-child-journal.js";
import { actualChildModel } from "./omp-native-events.js";
import { projectTranscript } from "./omp-transcript.js";

type ReviewAssignment = { agentId: string; journal: ParentJournal };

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

export class OmpReviews {
  constructor(
    private readonly sdk: SdkModules,
    private readonly store: InstanceStore,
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
    const assignment = this.store.get<ReviewAssignment>(assignmentKey(sessionId, turnId));
    if (!assignment) return;
    const journal = currentBusinessJournal(this.store, assignment.journal);
    if (journal?.nativeId) return { ...assignment, journal };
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
    signal.throwIfAborted();
    const stored = this.store.get<string | ParentJournal>(recordKey);
    const binding = parentJournal ?? this.store.get<ParentJournal>(bindingKey);
    let manager: OmpSessionManager;
    let storedFile: string | undefined;
    if (stored) {
      // 父日志和回合绑定分别迁到当前根，不能因为旧根仍存在就打开原件。
      const record = currentBusinessJournal(this.store, typeof stored === "string" ? { file: stored } : stored);
      if (!record || !binding?.nativeId || (typeof stored !== "string" && stored.nativeId !== binding.nativeId))
        throw reviewNotRecoverable();
      storedFile = (await restoreJournal(managedJournalFile(this.store.root, "aireq", record.file)))?.actual;
      if (!storedFile) throw reviewNotRecoverable();
      const bound = currentBusinessJournal(this.store, binding);
      // 旧版允许同一文件的目录别名；仅在未迁根且实际指向当前文件时接受。
      if (bound ? relative(storedFile, bound.file) :
        stored !== storedFile || relative(storedFile, await restoreJournal(realpath(binding.file))))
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
      await prepareBusinessDirectory(this.store);
      manager = SessionManager.create(cwd, businessDirectory(this.store));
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
        const created = await managedJournalFile(this.store.root, "aireq", file);
        if (!created) throw reviewNotRecoverable();
        journal = { file: created.actual, nativeId: header.id };
        const saved = storedBusinessJournal(this.store, journal.file, header.id);
        this.store.db.transaction(() => {
          this.store.set(recordKey, saved);
          this.store.set(bindingKey, saved);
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
            this.store.set(assignmentKey(sessionId, turnId), {
              agentId: child.id,
              journal: storedBusinessJournal(this.store, journal.file, journal.nativeId),
            });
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
      this.store.root,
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
