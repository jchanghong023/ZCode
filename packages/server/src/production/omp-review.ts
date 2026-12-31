import { createHash } from "node:crypto";
import { mkdir, realpath, stat } from "node:fs/promises";
import { basename, join, relative } from "node:path";
import type { ModelSelection } from "@zcode/shared";
import {
  modelFromChildEvent,
  nativeRecord,
  type OmpSubagentEventBus,
} from "./omp-native-events.js";
import type { OmpJournal } from "./omp-subagents.js";
import { managedJournalFile, type ParentJournal } from "./omp-managed-journal.js";
import type { OmpSessionManager, SdkModules } from "./omp-sdk.js";

export type OmpReviewChild = {
  id: string;
  name: string;
  status: "running" | "success" | "failed" | "cancelled";
  report?: string;
  actualModel?: string;
};

export type OmpReviewRequest = {
  sessionId: string;
  turnId: string;
  cwd: string;
  parentJournal?: OmpJournal;
  prompt: string;
  instructions: string;
  selection: ModelSelection;
  signal: AbortSignal;
  onChild(event: OmpReviewChild): void;
};

export type ReviewSdk = {
  runSubprocess(options: Record<string, unknown>): Promise<{
    id: string;
    output: string;
    exitCode: number;
    requests: number;
    resolvedThinkingLevel?: string;
  }>;
  isolatedSettings(overrides: Record<string, unknown>): unknown;
  discoverContextFiles(cwd: string): Promise<Array<{ path: string; content: string }>>;
};

type ReviewParent = ParentJournal & {
  instanceKey?: string;
  agentId?: string;
  eventBus: OmpSubagentEventBus;
};

const reviewName = "aireq-document-review";

function unavailableReview(): Error {
  return Object.assign(new Error("OMP 评审未完成，请核对评审模型后重新发起。"), {
    publicMessage: true,
  });
}

export async function runNativeReview(
  sdk: ReviewSdk,
  request: OmpReviewRequest,
  parent: ReviewParent,
): Promise<string> {
  const id = `review-${createHash("sha256")
    .update(JSON.stringify([parent.nativeId, request.turnId]))
    .digest("hex")}`;
  const { signal, selection } = request;
  signal.throwIfAborted();
  // SDK 会过滤 task 子代理的 AGENTS.md；通过评审指令显式传入按主会话规则发现的文件。
  const contextFiles = await sdk.discoverContextFiles(request.cwd);
  signal.throwIfAborted();
  const systemPrompt = [
    ...contextFiles
      .filter(({ path }) => basename(path) === "AGENTS.md")
      .map(({ path, content }) => `<file path=${JSON.stringify(path)}>\n${content}\n</file>`),
    request.instructions,
  ].join("\n\n");
  const artifactsDir = parent.file.slice(0, -".jsonl".length);
  await mkdir(artifactsDir, { recursive: true });
  signal.throwIfAborted();

  const selector = `${selection.providerId}/${selection.modelId}`;
  const effort = selection.options?.reasoningLevel;
  // Scope the SDK's per-call authority to the already admitted reviewer model. It
  // rejects unavailable models rather than switching to a configured task/parent fallback.
  const settings = sdk.isolatedSettings({
    modelRoles: { [reviewName]: selector },
    "task.perCallModelAllow": [selector],
  });
  let started = false;
  const detach = parent.eventBus.on("task:subagent:lifecycle", (event) => {
    if (
      started ||
      !event ||
      typeof event !== "object" ||
      !("id" in event) ||
      event.id !== id ||
      !("status" in event) ||
      event.status !== "started"
    )
      return;
    started = true;
    request.onChild({ id, name: reviewName, status: "running" });
  });
  let actualModel: string | undefined;
  const detachMessages = parent.eventBus.on("task:subagent:event", (value) => {
    const frame = nativeRecord(value);
    if (!started || frame?.id !== id) return;
    const model = modelFromChildEvent(frame.event);
    if (model && model !== actualModel) {
      actualModel = model;
      request.onChild({ id, name: reviewName, status: "running", actualModel });
    }
  });
  try {
    const result = await sdk.runSubprocess({
      id,
      index: 0,
      cwd: request.cwd,
      task: request.prompt,
      description: "文档评审",
      agent: {
        name: reviewName,
        description: "独立评审已保存的文档快照",
        source: "project",
        systemPrompt,
        tools: [],
        memory: false,
        advisor: false,
        prewalk: false,
      },
      settings,
      modelOverride: selector,
      perCallModelGrants: { settings, agentName: reviewName },
      callerSelectedModel: true,
      ...(effort !== undefined && effort !== "default" ? { thinkingLevel: effort } : {}),
      // 使用评审启动时的 SDK 模型目录，不复用已运行父会话持有的旧目录。
      restrictToolNames: true,
      enableMCP: false,
      enableLsp: false,
      enableIrc: false,
      noContextFiles: true,
      skills: [],
      rules: [],
      promptTemplates: [],
      keepAlive: false,
      signal,
      sessionFile: parent.file,
      artifactsDir,
      rootSessionId: parent.nativeId,
      parentSessionKey: parent.instanceKey,
      parentAgentId: parent.agentId,
      subagentEventBus: parent.eventBus,
    });
    signal.throwIfAborted();
    if (
      !started ||
      result.id !== id ||
      result.exitCode !== 0 ||
      !result.requests ||
      !result.output.trim()
    )
      throw unavailableReview();
    if (effort !== undefined && effort !== "default" && result.resolvedThinkingLevel !== effort)
      throw unavailableReview();
    request.onChild({ id, name: reviewName, status: "success", report: result.output });
    return result.output;
  } catch (error) {
    if (started)
      request.onChild({ id, name: reviewName, status: signal.aborted ? "cancelled" : "failed" });
    throw error;
  } finally {
    detachMessages();
    detach();
  }
}

export async function openNativeReviewJournal(
  open: SdkModules["SessionManager"]["open"],
  parent: ParentJournal,
  agentId: string,
  rootDir?: string,
): Promise<{ manager: OmpSessionManager; revision: number } | null> {
  if (!/^review-[a-f0-9]{64}$/.test(agentId)) return null;
  const options = { throwIfMissing: true, readOnly: true, suppressBreadcrumb: true } as const;
  try {
    const parentFile = rootDir
      ? (await managedJournalFile(rootDir, "aireq", parent.file))?.actual
      : await realpath(parent.file);
    if (!parentFile) return null;
    const root = await open(parentFile, undefined, undefined, options);
    try {
      if (root.getHeader()?.id !== parent.nativeId) return null;
    } finally {
      await root.close();
    }
    const expected = join(parentFile.slice(0, -".jsonl".length), `${agentId}.jsonl`);
    const childFile = await realpath(expected);
    if (relative(expected, childFile)) return null;
    const info = await stat(childFile);
    if (!info.isFile()) return null;
    const manager = await open(childFile, undefined, undefined, options);
    let linked = false;
    try {
      const header = manager.getHeader();
      if (!header || header.id === parent.nativeId) return null;
      // OMP records the parent path passed to runSubprocess. Never resolve a path from the child journal.
      linked = header.parentSession === parent.file ||
        (parent.recordedPath !== undefined && header.parentSession === parent.recordedPath);
      return linked ? { manager, revision: Math.max(0, Math.trunc(info.mtimeMs)) } : null;
    } finally {
      if (!linked) await manager.close();
    }
  } catch {
    return null;
  }
}
