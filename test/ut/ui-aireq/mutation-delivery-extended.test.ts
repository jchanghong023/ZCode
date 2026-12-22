import { describe, expect, it, vi } from "bun:test";
import type {
  AIReqDocumentVersion,
  AIReqRequirementComment,
  AIReqWorkflowView,
} from "../../../packages/services/src/aireq/index.js";
import { DocumentCommentDelivery } from "../../../packages/ui/src/aireq/proposals/document-comment-delivery.js";
import { RequirementMutations } from "../../../packages/ui/src/aireq/proposals/requirement-mutation.js";

describe("RequirementMutations concurrency and discard guards", () => {
  it("concurrent run for the same key is a no-op while one is in flight", async () => {
    const mutations = new RequirementMutations();
    const gate = Promise.withResolvers<{ status: "pending"; irId: string }>();
    const submit = vi.fn(() => gate.promise);
    const refresh = vi.fn(async () => {});
    const first = mutations.run("k1", submit, refresh);
    await expect(mutations.run("k1", submit, refresh)).resolves.toBeUndefined();
    expect(submit).toHaveBeenCalledTimes(1);
    expect(mutations.discard("k1")).toBe(false); // in flight: cannot discard
    gate.resolve({ status: "pending", irId: "IR1" });
    await expect(first).resolves.toBe("pending");
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("different keys proceed independently with distinct operation ids", async () => {
    const mutations = new RequirementMutations();
    const ids: string[] = [];
    const submit = async (operationId: string) => {
      ids.push(operationId);
      return { status: "pending" as const, irId: "IR1" };
    };
    const refresh = async () => {};
    await mutations.run("a", submit, refresh);
    await mutations.run("b", submit, refresh);
    expect(ids).toHaveLength(2);
    expect(ids[0]).not.toBe(ids[1]);
    expect(mutations.get("a")?.operationId).toBe(ids[0]);
    expect(mutations.get("b")?.operationId).toBe(ids[1]);
  });

  it("discard returns false for unknown keys and true after submit failure", async () => {
    const mutations = new RequirementMutations();
    expect(mutations.discard("missing")).toBe(false);
    const submit = vi.fn(async () => {
      throw new Error("offline");
    });
    await expect(mutations.run("k", submit, async () => {})).resolves.toBe("submitFailed");
    expect(mutations.get("k")?.submitFailure?.cause).toBeInstanceOf(Error);
    expect(mutations.discard("k")).toBe(true);
    expect(mutations.get("k")).toBeUndefined();
    expect(mutations.discard("k")).toBe(false);
  });

  it("confirmed receipt clears the operation; pending receipt is retained", async () => {
    const mutations = new RequirementMutations();
    const pending = new RequirementMutations();
    await mutations.run(
      "c",
      async () => ({ status: "confirmed" as const, irId: "IR1" }),
      async () => {},
    );
    expect(mutations.get("c")).toBeUndefined();
    await pending.run(
      "p",
      async () => ({ status: "pending" as const, irId: "IR1" }),
      async () => {},
    );
    expect(pending.get("p")?.receipt).toMatchObject({ status: "pending" });
    expect(pending.get("p")?.refreshFailed).toBe(false);
  });
});

// --- DocumentCommentDelivery guard branches not covered by the flat suite ---

const target = { projectId: "project-a", irId: "IR001" };
const path = `docs/areq/${target.irId}/requirements.md`;
const confirmation = { employeeId: "e12345678", confirmedAt: "2026-01-01" };

function viewWith(content: string, version?: AIReqDocumentVersion): AIReqWorkflowView {
  const file = {
    ...target,
    path,
    kind: "ir" as const,
    valid: true,
    content,
    sha256: "live",
    size: content.length,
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
        documentHistory: [],
        documentReviews: [],
      },
    ],
    materials: [file],
  };
}

const confirmed = (n: number): AIReqDocumentVersion => ({ number: n, confirmation });

describe("DocumentCommentDelivery guards", () => {
  it("send from idle is a no-op and does not touch the source", async () => {
    const delivery = new DocumentCommentDelivery(target);
    const source = {
      readWorkflow: vi.fn(async () => viewWith("正文", confirmed(1))),
      addRequirementDocumentComment: vi.fn(async () => ({ id: "1", body: "" })),
    };
    await delivery.send(source);
    expect(delivery.snapshot().phase).toBe("idle");
    expect(source.readWorkflow).not.toHaveBeenCalled();
    expect(source.addRequirementDocumentComment).not.toHaveBeenCalled();
  });

  it("prepare reports unavailable when nothing is confirmed, read-error on failure", async () => {
    const delivery = new DocumentCommentDelivery(target);
    const noConfirm = {
      readWorkflow: vi.fn(async () => viewWith("草稿", { number: 1 })),
      addRequirementDocumentComment: vi.fn(async () => ({ id: "1", body: "" })),
    };
    await delivery.prepare(noConfirm);
    expect(delivery.snapshot().phase).toBe("unavailable");

    const failing = new DocumentCommentDelivery(target);
    const bad = {
      readWorkflow: vi.fn<() => Promise<AIReqWorkflowView>>(async () => {
        throw new Error("network down");
      }),
      addRequirementDocumentComment: vi.fn(async () => ({ id: "1", body: "" })),
    };
    await failing.prepare(bad);
    expect(failing.snapshot().phase).toBe("read-error");
    expect(failing.snapshot().failure).toBeInstanceOf(Error);
    // retrying prepare after read-error reloads
    bad.readWorkflow.mockResolvedValueOnce(viewWith("正文", confirmed(1)));
    await failing.prepare(bad);
    expect(failing.snapshot().phase).toBe("ready");
  });

  it("prepare during loading/sending/unknown is ignored", async () => {
    const delivery = new DocumentCommentDelivery(target);
    const gate = Promise.withResolvers<AIReqWorkflowView>();
    const source = {
      readWorkflow: vi.fn(() => gate.promise),
      addRequirementDocumentComment: vi.fn(async () => ({ id: "1", body: "" })),
    };
    const preparing = delivery.prepare(source);
    expect(delivery.snapshot().phase).toBe("loading");
    await delivery.prepare(source); // no-op while loading
    expect(source.readWorkflow).toHaveBeenCalledTimes(1);
    gate.resolve(viewWith("正文", confirmed(1)));
    await preparing;
    expect(delivery.snapshot().phase).toBe("ready");
  });

  it("send re-checks version: unavailable and read-error during confirm-time check", async () => {
    const delivery = new DocumentCommentDelivery(target);
    const source = {
      readWorkflow: vi.fn(async () => viewWith("正文", confirmed(1))),
      addRequirementDocumentComment: vi.fn(async () => ({ id: "1", body: "" })),
    };
    await delivery.prepare(source);
    source.readWorkflow.mockResolvedValueOnce(viewWith("草稿", { number: 2 }));
    await delivery.send(source);
    expect(delivery.snapshot().phase).toBe("unavailable");
    expect(source.addRequirementDocumentComment).not.toHaveBeenCalled();

    const delivery2 = new DocumentCommentDelivery(target);
    await delivery2.prepare(source);
    source.readWorkflow.mockRejectedValueOnce(new Error("boom"));
    await delivery2.send(source);
    expect(delivery2.snapshot().phase).toBe("read-error");
    expect(source.addRequirementDocumentComment).not.toHaveBeenCalled();
  });

  it("observeComments only acts in unknown phase with matching revision; subscribe notifies", async () => {
    const delivery = new DocumentCommentDelivery(target);
    const seen: string[] = [];
    const unsubscribe = delivery.subscribe(() => seen.push(delivery.snapshot().phase));
    const source = {
      readWorkflow: vi.fn(async () => viewWith("正文", confirmed(1))),
      addRequirementDocumentComment: vi.fn(async (_t: unknown, part: { part: number }) => {
        if (part.part === 1) throw new Error("lost receipt");
        return { id: "x", body: "" };
      }),
    };
    await delivery.prepare(source);
    // observe while ready: no-op
    delivery.observeComments([{ id: "9", body: "正文" }], 0);
    expect(delivery.snapshot().phase).toBe("ready");

    await delivery.send(source);
    const failed = delivery.snapshot();
    expect(failed.phase).toBe("unknown");
    const sentBefore = seen.length;
    // wrong revision: no-op
    delivery.observeComments([{ id: "9", body: failed.parts[0]! }], failed.commentsRevision + 99);
    expect(delivery.snapshot().phase).toBe("unknown");
    // correct revision but comment not yet visible and failure is not a
    // BUSINESS_RULE_VIOLATION: still unknown (receipt may be in flight)
    delivery.observeComments([], failed.commentsRevision);
    expect(delivery.snapshot().phase).toBe("unknown");
    // visible comment advances to remaining (single-part body -> done here)
    const comment: AIReqRequirementComment = { id: "9", body: failed.parts[0]! };
    delivery.observeComments([comment], failed.commentsRevision);
    expect(delivery.snapshot().phase).toBe("done");
    expect(seen.length).toBeGreaterThan(sentBefore);
    unsubscribe();
    const afterUnsub = seen.length;
    await delivery.prepare(source).catch(() => undefined);
    expect(seen.length).toBe(afterUnsub);
  });
});
