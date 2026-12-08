import type { ModelSelection } from "@zcode/shared/model-selection";
import { mkdir, realpath } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";
import type { ProductionStore } from "../aireq/contract.js";
import type { OmpModelCatalogue, OmpSessionManager, SdkModules } from "./omp.js";
import { openNativeReviewJournal, runNativeReview, type OmpReviewRequest } from "./omp-review.js";
import { modelUnavailable } from "./omp-errors.js";
import { sameJournal, type OmpSubagents } from "./omp-subagents.js";
import { projectTranscript } from "./tui-chat-history.js";

type ReviewAssignment = { agentId: string; journal: { file: string; nativeId: string } };

function assignmentKey(sessionId: string, turnId: string) {
  return "omp-review-journal:" + JSON.stringify([sessionId, turnId]);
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

  async selection(
    cwd: string,
    { models, preferred }: OmpModelCatalogue,
    slowOverride?: string,
  ): Promise<ModelSelection> {
    if (slowOverride) {
      const model = models.find(({ provider, id }) => `${provider}/${id}` === slowOverride);
      if (!model) throw modelUnavailable();
      return { providerId: model.provider, modelId: model.id };
    }
    const settings = await this.sdk.loadSessionSettings(cwd);
    const { model, thinkingLevel } = this.sdk.resolveModelOverride(
      ["@slow"],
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
    if (!preferred) throw modelUnavailable();
    return preferred;
  }

  child(sessionId: string, turnId: string) {
    return this.store.get<ReviewAssignment>(assignmentKey(sessionId, turnId));
  }

  async run(request: OmpReviewRequest) {
    const { cwd, signal, parentJournal, sessionId, turnId } = request;
    const { EventBus, SessionManager } = this.sdk;
    const parentKey = JSON.stringify(["aireq", sessionId, null]);
    const recordKey = "omp-file:" + parentKey;
    const bindingKey = "omp-review-parent:" + parentKey;
    const sessionDir = join(this.store.root, "omp-sessions", "aireq");
    signal.throwIfAborted();
    const stored = this.store.get<string>(recordKey);
    const binding = parentJournal ?? this.store.get<ReviewAssignment["journal"]>(bindingKey);
    if (!stored) await mkdir(sessionDir, { recursive: true });
    const root = await realpath(sessionDir);
    const storedFile = stored ? await realpath(stored) : undefined;
    let manager: OmpSessionManager;
    if (storedFile) {
      // The project can move without changing the managed parent journal or native identity.
      if (
        !binding?.nativeId ||
        !isManagedJournal(root, storedFile) ||
        !(await sameJournal(storedFile, binding.file))
      )
        throw new Error("OMP 评审会话不可恢复。");
      manager = await SessionManager.open(storedFile, undefined, undefined, {
        throwIfMissing: true,
        readOnly: true,
        suppressBreadcrumb: true,
      });
    } else {
      if (binding) throw new Error("OMP 评审会话不可恢复。");
      manager = SessionManager.create(cwd, root);
    }
    let journal: ReviewAssignment["journal"];
    try {
      const header = manager.getHeader();
      const file = manager.getSessionFile();
      if (!header?.id || !file?.endsWith(".jsonl") || (binding && header.id !== binding.nativeId))
        throw new Error("OMP 评审会话不可恢复。");
      if (storedFile) {
        journal = { file: storedFile, nativeId: header.id };
      } else {
        await manager.ensureOnDisk();
        const createdFile = await realpath(file);
        if (!isManagedJournal(root, createdFile)) throw new Error("OMP 评审会话不可恢复。");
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
        modelRegistry: live?.session.modelRegistry,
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
      const nativeId = opened.manager.getHeader()?.id;
      if (!nativeId) return null;
      const { rows } = projectTranscript(
        opened.manager.buildSessionContext({ transcript: true }).messages,
        0,
      );
      return { rows, nativeId, revision: opened.revision };
    } finally {
      await opened.manager.close();
    }
  }
}
