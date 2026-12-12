import { type AIReqDiscussionAgent, type AIReqMaterialView } from "@zcode/services/aireq";
import { readAgentPrompt } from "./personalization.js";
import { liveMaterialDigest, type LiveDocumentSnapshot } from "./document-versions.js";
import { businessRule } from "./errors.js";
import type { RequirementGroup, WorkflowState } from "./workflow-state.js";

const prompts: Record<AIReqDiscussionAgent, string> = {
  requirements:
    "独立评审当前需求文档。核对业务目标、范围、验收条件及异常场景，按文件和章节给出可执行的意见。只返回报告，不修改文件。",
  solution:
    "独立审查当前方案文档。对照需求核对覆盖范围、技术设计、SR 依赖、开发任务和测试方案，按文件和章节给出可执行的意见。只返回报告，不修改文件。",
};
const titles = { requirements: "需求评审", solution: "方案审查" };

export interface BusinessOmpReview {
  cwd: string;
  prompt: string;
  instructions: string;
}

/** A review admitted by workflow, dispatched through its parent native session. */
export interface AIReqNativeReviewWork {
  sessionId: string;
  workspace: { workspacePath: string; workspaceIdentity: string };
  id: string;
  clientId: string;
  title: string;
  version: number;
  prepareOmp(signal?: AbortSignal): Promise<BusinessOmpReview>;
  settle: (status: "completed" | "failed", report: string) => string;
}

export interface DocumentReviewRun {
  id: string;
  projectId: string;
  irId: string;
  sessionId: string;
  version: number;
  agent: AIReqDiscussionAgent;
  title: string;
  prompt: string;
  promptSnapshot: string;
  materials: AIReqMaterialView[];
}

export function acceptDocumentReview(
  state: WorkflowState,
  requirement: RequirementGroup,
  agent: AIReqDiscussionAgent,
  employeeId: string,
  at: string,
  snapshot: LiveDocumentSnapshot,
): DocumentReviewRun {
  const { materials } = snapshot;
  const version = snapshot.version?.number;
  if (!version || !materials.length) throw businessRule("请先生成要评审的文档。");
  // 快照会保留不可读条目供检查；评审必须在登记运行状态前拒绝缺少正文的材料。
  const unreadable = materials.find((file) => !file.valid || file.content === undefined);
  if (unreadable) throw businessRule(unreadable.error ?? `无法读取材料 ${unreadable.path}。`);
  const id = `document-review-${state.revision}`;
  const promptSnapshot = readAgentPrompt(
    agent === "requirements" ? "requirements-review" : "solution-review",
  );
  requirement.documentReviews.push({
    id,
    agent,
    version,
    requestedBy: employeeId,
    requestedAt: at,
    status: "running",
    stale: false,
    materialDigest: liveMaterialDigest(materials),
  });
  return {
    id,
    projectId: requirement.projectId,
    irId: requirement.id,
    sessionId: requirement.sessions.find((session) => session.phase === agent)!.sessionId,
    agent,
    version,
    title: titles[agent],
    prompt: prompts[agent],
    promptSnapshot,
    materials,
  };
}
