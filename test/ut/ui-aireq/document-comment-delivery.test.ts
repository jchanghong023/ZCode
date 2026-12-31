import { describe, expect, it, vi } from "bun:test";
import type {
  AIReqDocumentVersion,
  AIReqRequirementComment,
  AIReqWorkflowView,
} from "../../../packages/services/src/aireq/index.js";
import {
  confirmedDocumentContent,
  documentCommentParts,
} from "../../../packages/services/src/aireq/index.js";
import { DocumentCommentDelivery } from "../../../packages/ui/src/aireq/proposals/document-comment-delivery.js";

const target = { projectId: "project-a", irId: "IR001" };
const path = `docs/areq/${target.irId}/requirements.md`;
const paragraph = "验收场景".repeat(1_500) + "\r\n\r\n";
const body = paragraph + "🧪".repeat(15_000) + "  \n";
const confirmation = { employeeId: "e12345678", confirmedAt: "2026-01-01" };

function confirmationOf(version: number): AIReqDocumentVersion {
  return { number: version, confirmation };
}

function viewFor(
  live: string,
  version: AIReqDocumentVersion,
  confirmed?: { version: number; content: string },
): AIReqWorkflowView {
  const file = {
    ...target,
    path,
    kind: "ir" as const,
    valid: true,
    content: live,
    sha256: "live",
    size: live.length,
  };
  return {
    projectRoleMembers: [],
    projects: [],
    releases: [],
    srs: [],
    revision: 1,
    requirements: [
      {
        ...target,
        id: target.irId,
        releaseId: "",
        title: "",
        originalText: "",
        submittedBy: "",
        documentPath: path,
        createdAt: "",
        revision: 1,
        srIds: [],
        sessions: [],
        documentVersion: version,
        documentHistory: confirmed
          ? [
              {
                number: confirmed.version,
                confirmation,
                materials: [
                  {
                    ...file,
                    content: confirmed.content,
                    sha256: "confirmed",
                    size: confirmed.content.length,
                  },
                ],
                srs: [],
              },
            ]
          : [],
        documentReviews: [],
      },
    ],
    materials: [file],
  };
}

describe("定版正文分条投影", () => {
  it("分条标记计入上限，保留段落、代理对和所有正文字符", () => {
    const parts = documentCommentParts(target.irId, 2, body, "batch");
    const fragments = parts.map((part, i) => {
      const prefix = `【IR001 · V2 · 已确认 · 第${i + 1}条／共${parts.length}条 · batch】\n\n`;
      expect(part.startsWith(prefix)).toBe(true);
      expect(part.length).toBeLessThanOrEqual(10_000);
      return part.slice(prefix.length);
    });
    expect(fragments[0]).toBe(paragraph);
    for (const fragment of fragments)
      expect(fragment).not.toMatch(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/);
    expect(fragments.join("")).toBe(body);
  });

  it("草稿不能作为可发送正文，V1 定版加 V2 草稿只取 V1", () => {
    expect(confirmedDocumentContent(viewFor(body, { number: 2 }), target)).toBeUndefined();
    const draft = viewFor("未定版草稿", { number: 2 }, { version: 1, content: body });
    expect(confirmedDocumentContent(draft, target)).toEqual({ version: 1, content: body });
    expect(confirmedDocumentContent(viewFor(body, confirmationOf(3)), target)).toEqual({
      version: 3,
      content: body,
    });
  });
});

describe("IR 文档评论同步", () => {
  it("只提交版本、批次和分条序号，正文始终取定版快照", async () => {
    const comments: AIReqRequirementComment[] = [];
    const readWorkflow = vi
      .fn()
      .mockResolvedValue(viewFor("正在编辑的草稿", { number: 2 }, { version: 1, content: body }));
    const addRequirementDocumentComment = vi.fn(async (scope, part) => {
      expect(scope).toEqual(target);
      expect(Object.keys(part).sort()).toEqual(["batchId", "part", "version"]);
      expect(part.version).toBe(1);
      expect(part.part).toBe(comments.length + 1);
      const text = documentCommentParts(target.irId, 1, body, part.batchId)[part.part - 1]!;
      const item = { id: String(comments.length + 1), body: text };
      comments.push(item);
      return item;
    });
    const source = { readWorkflow, addRequirementDocumentComment };
    const delivery = new DocumentCommentDelivery(target);
    await delivery.prepare(source);
    await delivery.send(source);
    const done = delivery.snapshot();
    expect(readWorkflow.mock.calls).toEqual([
      [{ projectId: target.projectId }],
      [{ projectId: target.projectId }],
    ]);
    const expected = documentCommentParts(target.irId, 1, body, done.batchId!);
    expect(done).toMatchObject({
      phase: "done",
      version: 1,
      sent: expected.length,
      total: expected.length,
    });
    expect(addRequirementDocumentComment).toHaveBeenCalledTimes(expected.length);
    expect(comments.map((item) => item.body.slice(item.body.indexOf("\n\n") + 2)).join("")).toBe(
      body,
    );
  });

  it.each([false, true])(
    "只补发明确未写入的分条和后续分条，回执丢失后原分条迟到=%s",
    async (accepted) => {
      const comments: AIReqRequirementComment[] = [];
      const readWorkflow = vi.fn().mockResolvedValue(viewFor(body, confirmationOf(1)));
      let fail = true;
      let lateComment: AIReqRequirementComment | undefined;
      const addRequirementDocumentComment = vi.fn(async (_scope, part) => {
        const expected = documentCommentParts(target.irId, 1, body, part.batchId)[part.part - 1]!;
        const item = { id: String(comments.length + 1), body: expected };
        if (part.part === 2 && fail) {
          fail = false;
          if (accepted) {
            lateComment = item;
            // 不把错误消息、名称或未经业务错误码确认的状态当作未写入凭证。
            throw Object.assign(Error("定版版本已变化，请重新核对后再发送。"), {
              name: "CommentNotWritten",
              status: 412,
            });
          }
          throw Object.assign(Error("comment not written"), {
            code: "BUSINESS_RULE_VIOLATION",
            retryable: true,
          });
        }
        comments.push(item);
        return item;
      });
      const source = { readWorkflow, addRequirementDocumentComment };
      const delivery = new DocumentCommentDelivery(target);
      await delivery.prepare(source);
      await delivery.send(source);
      const failed = delivery.snapshot();
      expect(failed).toMatchObject({ phase: "unknown", sent: 1 });
      await delivery.send(source);
      expect(addRequirementDocumentComment).toHaveBeenCalledTimes(2);
      delivery.observeComments(comments, failed.commentsRevision - 1);
      expect(delivery.snapshot().phase).toBe("unknown");
      delivery.observeComments(comments, failed.commentsRevision);
      if (lateComment) {
        expect(delivery.snapshot()).toMatchObject({ phase: "unknown", sent: 1 });
        await delivery.send(source);
        expect(addRequirementDocumentComment).toHaveBeenCalledTimes(2);
        comments.push(lateComment);
        delivery.observeComments(comments, failed.commentsRevision);
      }
      expect(delivery.snapshot()).toMatchObject({ phase: "remaining", sent: accepted ? 2 : 1 });
      expect(addRequirementDocumentComment).toHaveBeenCalledTimes(2);
      // 后续定版不改变旧批次的补发正文。
      readWorkflow.mockResolvedValue(viewFor("V2 已定版", confirmationOf(2)));
      await delivery.send(source);
      expect(delivery.snapshot().phase).toBe("done");
      expect(readWorkflow).toHaveBeenCalledTimes(2);
      expect(comments.map((item) => item.body.slice(item.body.indexOf("\n\n") + 2)).join("")).toBe(
        body,
      );
      const originalParts = documentCommentParts(target.irId, 1, body, failed.batchId!);
      await delivery.send(source);
      expect(readWorkflow).toHaveBeenCalledTimes(2);
      expect(comments.at(-1)?.body).toBe(originalParts.at(-1));
      expect(comments.at(-1)?.body).not.toContain("V2 已定版");
    },
  );

  it("首条前置拒绝后可手动补发，但补发回执未知时不能沿用上次未写入凭证", async () => {
    const readWorkflow = vi.fn().mockResolvedValue(viewFor("原文", confirmationOf(1)));
    const addRequirementDocumentComment = vi
      .fn()
      .mockRejectedValueOnce(
        Object.assign(Error("该需求正在处理"), {
          code: "BUSINESS_RULE_VIOLATION",
          retryable: true,
        }),
      )
      .mockRejectedValueOnce(Object.assign(Error("连接中断"), { retryable: true }));
    const source = { readWorkflow, addRequirementDocumentComment };
    const delivery = new DocumentCommentDelivery(target);
    await delivery.prepare(source);
    await delivery.send(source);
    const first = delivery.snapshot();
    delivery.observeComments([], first.commentsRevision);
    expect(delivery.snapshot()).toMatchObject({ phase: "remaining", sent: 0 });
    expect(addRequirementDocumentComment).toHaveBeenCalledTimes(1);

    await delivery.send(source);
    const retry = delivery.snapshot();
    delivery.observeComments([], retry.commentsRevision);
    expect(delivery.snapshot()).toMatchObject({ phase: "unknown", sent: 0 });
    await delivery.send(source);
    const part = { version: 1, batchId: first.batchId, part: 1 };
    expect(addRequirementDocumentComment.mock.calls).toEqual([
      [target, part],
      [target, part],
    ]);
  });

  it("服务端拒绝尚未写入的新批次首条后，只能重新准备并确认新批次", async () => {
    const readWorkflow = vi.fn().mockResolvedValue(viewFor(body, confirmationOf(1)));
    const addRequirementDocumentComment = vi
      .fn(async (_scope, part) => ({
        id: "new",
        body: documentCommentParts(target.irId, part.version, "V2 正文", part.batchId)[0]!,
      }))
      .mockRejectedValueOnce(
        Object.assign(Error("定版版本已变化"), {
          code: "BUSINESS_RULE_VIOLATION",
          status: 412,
        }),
      );
    const source = { readWorkflow, addRequirementDocumentComment };
    const delivery = new DocumentCommentDelivery(target);
    await delivery.prepare(source);
    const oldBatch = delivery.snapshot().batchId;
    await delivery.send(source);
    expect(delivery.snapshot().phase).toBe("batch-rejected");

    readWorkflow.mockResolvedValue(viewFor("V2 正文", confirmationOf(2)));
    await delivery.send(source);
    expect(addRequirementDocumentComment).toHaveBeenCalledTimes(1);
    await delivery.prepare(source);
    expect(delivery.snapshot()).toMatchObject({ phase: "ready", version: 2 });
    const newBatch = delivery.snapshot().batchId;
    expect(newBatch).not.toBe(oldBatch);
    expect(addRequirementDocumentComment).toHaveBeenCalledTimes(1);

    await delivery.send(source);
    expect(addRequirementDocumentComment.mock.calls.map(([, part]) => part)).toEqual([
      { version: 1, batchId: oldBatch, part: 1 },
      { version: 2, batchId: newBatch, part: 1 },
    ]);
  });

  it("确认后定版版本变化时不改发新版本，重新核对才创建新批次", async () => {
    const comments: AIReqRequirementComment[] = [];
    const readWorkflow = vi.fn().mockResolvedValue(viewFor(body, confirmationOf(1)));
    let confirmedContent = body;
    const addRequirementDocumentComment = vi.fn(async (_scope, part) => {
      const text = documentCommentParts(target.irId, part.version, confirmedContent, part.batchId)[
        part.part - 1
      ]!;
      const item = { id: String(comments.length + 1), body: text };
      comments.push(item);
      return item;
    });
    const source = { readWorkflow, addRequirementDocumentComment };
    const delivery = new DocumentCommentDelivery(target);
    await delivery.prepare(source);
    expect(delivery.snapshot()).toMatchObject({ phase: "ready", version: 1 });
    const preparedBatch = delivery.snapshot().batchId;
    const changed = viewFor("V2 正文", confirmationOf(2));
    confirmedContent = "V2 正文";
    readWorkflow.mockResolvedValue(changed);
    await delivery.send(source);
    expect(delivery.snapshot().phase).toBe("version-changed");
    expect(addRequirementDocumentComment).not.toHaveBeenCalled();
    await delivery.prepare(source);
    expect(delivery.snapshot().batchId).not.toBe(preparedBatch);
    await delivery.send(source);
    expect(comments.map((item) => item.body)).toEqual(
      documentCommentParts(target.irId, 2, "V2 正文", delivery.snapshot().batchId!),
    );
  });
});
