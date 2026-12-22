import { expect } from "bun:test";
import {
  aireqMaterialPath,
  readSrDependencies,
  type AIReqDiscussionAgent,
  type AIReqDocumentReview,
  type AIReqMaterialView,
  type AIReqRemoteWorkflow,
  type AIReqRequirementGroup,
  type AIReqProjectRoleMember,
  type AIReqWorkflowResult,
} from "@zcode/services/aireq";
import { unique, waitUntil, type STClient } from "./client.js";
import { requireAccepted, openNative } from "./native.js";

export interface ProposalTarget {
  projectId: string;
  releaseId: string;
  irId: string;
}

export function proposalSelection({ projectId, irId }: ProposalTarget) {
  return { projectId, irId };
}

export async function grantProjectRole(
  admin: STClient,
  selection: ReturnType<typeof proposalSelection>,
  member: AIReqProjectRoleMember,
) {
  const added = await admin.command({ type: "addProjectRoleMember", ...member }, selection);
  expect(added.receipt.status, added.receipt.error).toBe("completed");
  return async () => {
    const removed = await admin.command({ type: "removeProjectRoleMember", ...member }, selection);
    expect(removed.receipt.status, removed.receipt.error).toBe("completed");
  };
}

/** Read only public workflow objects. */
export function getProposal(
  remote: AIReqRemoteWorkflow,
  target: ProposalTarget,
): AIReqRequirementGroup {
  const group = remote.view.requirements.find(
    (item) => item.projectId === target.projectId && item.id === target.irId,
  );
  expect(group, "the created IR should remain readable under its original project").toBeDefined();
  expect(group!.releaseId).toBe(target.releaseId);
  return group!;
}

export function getMaterials(
  remote: AIReqRemoteWorkflow,
  target: ProposalTarget,
): AIReqMaterialView[] {
  return remote.view.materials
    .filter(({ projectId, irId }) => projectId === target.projectId && irId === target.irId)
    .sort((a, b) => a.path.localeCompare(b.path));
}

export async function expectBusinessRejection(
  operation: Promise<AIReqWorkflowResult>,
  expectedMessage?: string,
) {
  const outcome = await operation.then(
    (result) => ({ ok: true as const, result }),
    (error: unknown) => ({ ok: false as const, error }),
  );
  if (outcome.ok === false) {
    // 仅凭“抛了错误”会把断线、超时或测试客户端封装错误当成业务拒绝；
    // 抛错路径必须匹配调用方已知的业务文案，回执路径必须是服务端 failed 状态。
    expect(outcome.error).toBeInstanceOf(Error);
    if (!expectedMessage) throw new Error("ST 抛错拒绝缺少可核对的业务文案");
    expect((outcome.error as Error).message).toContain(expectedMessage);
    return;
  }
  expect(outcome.result?.receipt?.status).toBe("failed");
  expect(outcome.result.receipt.error).toMatch(/\S/);
}

export async function discuss(
  c: STClient,
  target: ProposalTarget,
  text: string,
  discussionPhase: AIReqDiscussionAgent = "requirements",
) {
  const remote = await c.read({ ...proposalSelection(target), discussionPhase });
  expect(remote.session?.phase).toBe(discussionPhase);
  const session = await openNative(c, remote);
  try {
    requireAccepted(await session.send("sendText", { text }));
    expect((await session.waitIdle()).control.phase).toBe("completedSuccess");
  } finally {
    await session.close();
  }
}

export async function completeBusinessMaterial(c: STClient, target: ProposalTarget) {
  await discuss(
    c,
    target,
    "请生成需求文档：按项目和 Release 导出原始需求为 UTF-8 CSV，覆盖特殊字符、空结果与失败重试的验收。",
  );
  const path = aireqMaterialPath(target.irId, "requirements.md");
  return waitUntil(
    "the requirements discussion saves a readable requirements document",
    () => c.read(proposalSelection(target)),
    (remote) =>
      getMaterials(remote, target).some(
        (file) => file.path === path && Boolean(file.content?.trim()),
      ),
  );
}

export async function completeSolutionMaterial(c: STClient, target: ProposalTarget) {
  const root = `docs/areq/${target.irId}`;
  const dependencyPath = aireqMaterialPath(target.irId, "sr-dependencies.json");
  const fileNames = ["proposal.md", "design.md", "tasks.md", "test-plan.md", "spec.md"];
  await discuss(
    c,
    target,
    `请在当前项目工作目录写入方案材料。读取 ${root}/requirements.md，从 SR-001 开始按当前 IR 顺序编号，保留已有 SR 编号；在 ${root}/<SR 编号>/ 中写入 ${fileNames.join("、")}，并在 proposal.md 中链接到 ../requirements.md。在 ${dependencyPath} 写入完整的「SR 编号 → 直接前置 SR 编号数组」JSON 映射；不要改写需求正文。`,
    "solution",
  );
  return waitUntil(
    "the solution discussion saves its complete file set",
    () => c.read(proposalSelection(target)),
    (remote) => {
      const group = getProposal(remote, target);
      const files = getMaterials(remote, target);
      const dependencies = readSrDependencies(
        group,
        files.find((file) => file.path === dependencyPath),
      );
      return (
        group.srIds.includes("SR-001") &&
        group.srIds.every((id) =>
          fileNames.every((name) => {
            const path = aireqMaterialPath(target.irId, name, id);
            return files.some((file) => file.path === path && Boolean(file.content?.trim()));
          }),
        ) &&
        dependencies.document !== undefined
      );
    },
  );
}

export async function reviewDocuments(
  c: STClient,
  target: ProposalTarget,
  agent: AIReqDiscussionAgent,
  options: { expectedRevision?: number; operationId?: string } = {},
) {
  const selection = proposalSelection(target);
  const existing = getProposal(await c.read(selection), target).documentReviews;
  const operationId = options.operationId ?? unique("review-documents");
  const action = { type: "reviewDocuments", ...selection, agent, ...options, operationId } as const;
  const result = await c.command(action, selection);
  expect(result.receipt.status, result.receipt.error).not.toBe("failed");
  const getReview = (remote: AIReqRemoteWorkflow) =>
    getProposal(remote, target).documentReviews.find(
      (review) => !existing.some(({ id }) => id === review.id) && review.agent === agent,
    );
  const remote = await waitUntil(
    `the independent ${agent} review finishes`,
    () => c.read(selection),
    (value) => {
      const review = getReview(value);
      return !!review && review.status !== "running";
    },
  );
  const review = getReview(remote)!;
  expect(review).toMatchObject({
    agent,
    requestedBy: c.identity.employeeId,
    status: "completed",
    stale: false,
  });
  expect(review.report).toMatch(/\S/);
  expect(Number.isFinite(Date.parse(review.requestedAt))).toBe(true);
  return { remote, review, result, action };
}

export async function reviewInvocation(
  c: STClient,
  target: ProposalTarget,
  review: AIReqDocumentReview,
) {
  const remote = await c.read({ ...proposalSelection(target), discussionPhase: review.agent });
  const native = await openNative(c, remote);
  try {
    const snapshot = await native.waitIdle();
    const rows = snapshot.rows.window;
    const turn = rows.find((row) => row.kind === "turnHeader" && row.sourceCommandId === review.id);
    expect(turn).toBeDefined();
    const subagent = rows.find(
      (row) => row.kind === "subagent" && row.status === "success" && row.turnId === turn?.turnId,
    );
    expect(subagent).toMatchObject({ summaryText: expect.stringContaining(review.report!) });
    const agent = c.services.zcodeAgentService;
    const parent = { ...native.workspace, sessionId: native.sessionId };
    const reviewId = `"reviewId":${JSON.stringify(review.id)}`;
    for (const child of await agent.listConversationSubagentsV4(parent)) {
      const transcript = await agent.conversationSubagentRowsRangeV4({
        ...parent,
        agentId: child.id,
        limit: 100,
      });
      const input = transcript?.rows.find(
        (row) => row.kind === "userInput" && row.text.includes(reviewId),
      );
      if (input?.kind !== "userInput") continue;
      expect(child).toMatchObject({ status: "success", canSend: false });
      expect(transcript?.status).toBe("success");
      const reply = transcript?.rows.find(
        (row) =>
          row.kind === "assistantText" &&
          row.state === "complete" &&
          row.text.includes(review.report!),
      );
      if (reply?.kind !== "assistantText") throw new Error("原生评审子对话没有完整报告");
      expect(transcript?.rows.some((row) => row.kind === "toolCall")).toBe(false);
      return { id: child.id, prompt: input.text, model: reply.model };
    }
    throw new Error("无法从父会话读取本次评审的原生子对话");
  } finally {
    await native.close();
  }
}
