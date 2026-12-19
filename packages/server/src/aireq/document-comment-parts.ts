import {
  documentCommentParts,
  type AIReqDocumentCommentPart,
  type AIReqObjectRef,
  type AIReqRequirementComment,
} from "@zcode/services/aireq";
import { businessRule } from "./errors.js";
import { withCloudDragonDiagnostic } from "./clouddragon.js";
import { readConfirmedRequirementSnapshot } from "./document-versions.js";
import { getEmployeeId } from "./identity.js";
import { productionStore } from "./production-store.js";
import type { RequirementGroup } from "./workflow-state.js";

type CommentScope = AIReqObjectRef & { domain: string };
type AddComment = (scope: CommentScope, body: string) => Promise<AIReqRequirementComment>;

/** 批次只记绑定与条数，不存正文；补发时按版本从定版快照重建同一条评论。 */
interface BatchRecord {
  projectId: string;
  irId: string;
  employeeId: string;
  version: number;
  partCount: number;
}

const batchKey = (batchId: string) => `document-comment-batch:${batchId}`;
const unreadable = "该定版版本的需求正文不可读，请刷新后核对。";

function confirmedMarkdown(requirement: RequirementGroup, version: number): string {
  const snapshot = requirement.documentHistory.find(
    (item) => item.number === version && item.confirmation,
  );
  const document = snapshot?.materials.find(
    (file) => file.path === requirement.documentPath && file.kind === "ir" && !file.srId,
  );
  if (!document || document.error || document.content === undefined)
    throw businessRule(document?.error ?? unreadable);
  if (!document.content.trim() || document.content.includes("\0")) throw businessRule(unreadable);
  return document.content;
}

/**
 * 服务端按定版快照生成一条文档评论；不接受浏览器传来的正文。
 * 新批次必须绑定当前最新定版版本；旧批次按自身版本补发，后续定版不改变其正文。
 */
export async function addDocumentCommentPart(
  requirement: RequirementGroup,
  scope: CommentScope,
  part: AIReqDocumentCommentPart,
  addComment: AddComment,
): Promise<AIReqRequirementComment> {
  if (!Number.isSafeInteger(part.part) || part.part < 1)
    throw businessRule("分条序号无效，请重新发送。");
  const employeeId = getEmployeeId();
  const store = productionStore();
  const key = batchKey(part.batchId);
  const existing = store.get<BatchRecord>(key);
  let parts: string[];
  if (existing) {
    if (
      existing.projectId !== scope.projectId ||
      existing.irId !== scope.irId ||
      existing.employeeId !== employeeId ||
      existing.version !== part.version
    )
      throw businessRule("批次与当前需求、版本或操作者不符，请重新确认发送。");
    if (part.part > existing.partCount) throw businessRule("分条序号超出本次发送范围。");
    const content = confirmedMarkdown(requirement, existing.version);
    parts = documentCommentParts(scope.irId, existing.version, content, part.batchId);
  } else {
    try {
      const confirmed = readConfirmedRequirementSnapshot(requirement);
      if (confirmed?.irDocument.lastConfirmedVersion !== part.version)
        throw businessRule("定版版本已变化，请重新核对后再发送。");
      if (part.part !== 1) throw businessRule("请从第一条开始发送。");
      const content = confirmedMarkdown(requirement, part.version);
      parts = documentCommentParts(scope.irId, part.version, content, part.batchId);
    } catch (error) {
      // 新批次尚未绑定，也未调用云龙。前置条件失败可重新确认，不能补发原批次。
      if (error instanceof Error && "code" in error && error.code === "BUSINESS_RULE_VIOLATION")
        Object.assign(error, { status: 412 });
      throw error;
    }
    store.set(key, {
      projectId: scope.projectId,
      irId: scope.irId,
      employeeId,
      version: part.version,
      partCount: parts.length,
    } satisfies BatchRecord);
  }
  return withCloudDragonDiagnostic({ batchId: part.batchId, part: part.part, source: "manual" },
    () => addComment(scope, parts[part.part - 1]!),
  );
}
