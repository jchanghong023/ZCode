// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "bun:test";
import { render } from "../support/render.js";
import { AIReqProposalWorkspace } from "../../../packages/ui/src/aireq/shell/AIReqProposalWorkspace.js";
import { AIReqSidePaneTabs } from "../../../packages/ui/src/aireq/side-pane/AIReqSidePaneTabs.js";
import { useAIReq, type AIReqContextValue } from "../../../packages/ui/src/aireq/AIReqContext.js";
import { useAIReqSidePane } from "../../../packages/ui/src/aireq/side-pane/AIReqSidePaneContext.js";
import type { AIReqSidePaneController } from "../../../packages/ui/src/aireq/side-pane/contract.js";
import type { ConversationSnapshot } from "../../../packages/shared/src/zcode-protocol-v4/index.js";
import type {
  AIReqNativeSessionRef,
  AIReqRequirementGroup,
  AIReqWorkflowView,
} from "../../../packages/ui/src/aireq/contract.js";
import {
  buttonByLabel,
  click,
  deferred,
  flush,
  initEmployee,
  makeMaterial,
  makeRequirement,
  makeSource,
  makeView,
  polyfillDom,
  withAIReq,
} from "../ui-workbench/helpers.js";

// Exercise page-owned controls without opening a conversation transport or executing an agent.
vi.mock("../../../packages/ui/src/v4/V4ConversationContext.js", () => ({
  V4PaneConversationProvider: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("../../../packages/ui/src/aireq/conversation/AIReqSessionPane.js", () => ({
  AIReqSessionPane: ({
    composerTools,
    conversationEmptyState,
    onConversationSnapshot,
  }: {
    composerTools?: (port: { disabled: boolean }) => ReactNode;
    conversationEmptyState: ReactNode;
    onConversationSnapshot?: (snapshot: ConversationSnapshot | null) => void;
  }) => {
    (
      globalThis as { __aireqTestReviewSnapshot?: typeof onConversationSnapshot }
    ).__aireqTestReviewSnapshot = onConversationSnapshot;
    return (
      <>
        {conversationEmptyState}
        {composerTools?.({ disabled: false })}
      </>
    );
  },
}));

polyfillDom();
beforeEach(() => {
  initEmployee();
  window.history.replaceState(null, "", "/");
});

const sessions = [
  { projectId: "project-a", irId: "IR001", sessionId: "req-1", phase: "requirements" },
  { projectId: "project-a", irId: "IR001", sessionId: "sol-1", phase: "solution" },
] satisfies AIReqNativeSessionRef[];

const reviewReceipt = {
  projectId: "project-a",
  irId: "IR001",
  receipt: {
    operationId: "review-operation",
    type: "reviewDocuments",
    status: "completed",
    startedAt: "2026-12-01T05:00:00Z",
    revision: 8,
  },
} as const;

async function setup(
  options: {
    group?: Partial<AIReqRequirementGroup>;
    view?: Partial<AIReqWorkflowView>;
    noSession?: boolean;
    phase?: AIReqNativeSessionRef["phase"];
    initialRead?: Promise<AIReqWorkflowView>;
  } = {},
) {
  const requirement = makeRequirement({ title: "发布一 · 导出记录", sessions, ...options.group });
  let projection = makeView({ requirements: [requirement], materials: [], ...options.view });
  const source = makeSource(projection);
  vi.mocked(source.command).mockResolvedValue(reviewReceipt);
  vi.mocked(source.readWorkflow).mockImplementation(async (target) =>
    target.irId && options.initialRead ? options.initialRead : projection,
  );
  if (!options.noSession) {
    vi.mocked(source.resolveSession).mockImplementation((view, target) =>
      view.requirements
        .find(({ id }) => id === target.irId)
        ?.sessions.find(({ phase }) => phase === target.discussionPhase),
    );
  }
  const state: { ai?: AIReqContextValue; pane?: AIReqSidePaneController } = {};
  function Workspace() {
    const pane = useAIReqSidePane();
    state.ai = useAIReq() ?? undefined;
    state.pane = pane;
    return (
      <>
        <AIReqProposalWorkspace active />
        {pane.isOpen && (
          <div id="aireq-document-workspace">
            <AIReqSidePaneTabs pane={pane} onCollapse={pane.collapse} />
          </div>
        )}
      </>
    );
  }
  const view = render(withAIReq(source, <Workspace />));
  await flush();
  act(() =>
    state.ai!.select({
      projectId: "project-a",
      releaseId: "release-1",
      irId: "IR001",
      discussionPhase: options.phase ?? "requirements",
    }),
  );
  await flush();
  return {
    ...view,
    source,
    state,
    requirement,
    async publish(next: Partial<AIReqWorkflowView>) {
      projection = { ...projection, ...next };
      await act(async () => {
        source.subscribeListeners.forEach((listener) => listener());
      });
      await flush();
    },
  };
}

describe("AIReqProposalWorkspace", () => {
  it("keeps the IR and document tab when switching agents, then returns to the originating overview", async () => {
    const { container, state } = await setup({
      view: { materials: [makeMaterial()] },
      group: { basis: { id: "basis-v1", version: 1, landed: true, requiresAcknowledgement: false } },
    });
    expect(container.querySelector("h1")?.textContent).toBe("导出记录");
    expect(container.textContent).toContain("项目A / 发布一");
    expect(container.textContent).toContain("导出完整记录。");
    const documents = state.pane?.activeTab;
    expect(documents?.selection).toMatchObject({ irId: "IR001" });
    await click(buttonByLabel(container, "切换到方案 Agent"));
    await flush();
    expect(state.ai?.selection).toMatchObject({
      irId: "IR001",
      releaseId: "release-1",
      discussionPhase: "solution",
    });
    expect(state.pane?.activeTab?.id).toBe(documents?.id);
    expect(container.textContent).toContain("起草或修改技术方案");
    await click(buttonByLabel(container, "返回项目总览"));
    await flush();
    expect(state.ai?.mainView).toBe("projectProgress");
    expect(state.ai?.selection.irId).toBeUndefined();
  });

  it("opens the first arriving document when untouched", async () => {
    const { container, state, publish } = await setup();
    expect(container.textContent).toContain("暂无文档");
    expect(state.pane?.isOpen).toBe(false);
    await publish({ materials: [makeMaterial()] });
    expect(state.pane?.isOpen).toBe(true);
    expect(state.pane?.activeTab?.selection.irId).toBe("IR001");
    expect(
      [...container.querySelectorAll("button")].some((b) => b.textContent?.trim() === "查看文档"),
    ).toBe(false);
  });

  it("preserves a manually chosen original when documents arrive and reopening existing tabs focuses rather than duplicates", async () => {
    const { container, state, publish } = await setup();
    const openOriginal = buttonByLabel(container, "查看云龙原文");
    await click(openOriginal);
    const original = state.pane?.activeTab;
    expect(original).toMatchObject({ kind: "original", selection: { irId: "IR001" } });
    await publish({ materials: [makeMaterial()] });
    expect(state.pane?.activeTab?.id).toBe(original?.id);
    expect(state.pane?.tabs).toHaveLength(1);
    await click(buttonByLabel(container, "查看文档"));
    expect(state.pane?.activeTab).toMatchObject({ selection: { irId: "IR001" } });
    expect(state.pane?.activeTab?.kind).toBeUndefined();
    expect(state.pane?.tabs).toHaveLength(2);
    await click(openOriginal);
    const originalTab = document.getElementById(`aireq-tab-${original?.id}`);
    expect(originalTab).not.toBeNull();
    expect(document.activeElement).toBe(originalTab);
    await click(openOriginal);
    expect(document.activeElement).toBe(originalTab);
    expect(state.pane?.tabs).toHaveLength(2);
  });

  it("shows pending and unresolved-session states separately and re-reads on demand", async () => {
    const initialRead = deferred<AIReqWorkflowView>();
    const { container, source, requirement } = await setup({
      noSession: true,
      initialRead: initialRead.promise,
    });
    expect(container.querySelector("[role='status']")?.textContent).toBe("正在读取需求…");
    expect(buttonByLabel(container, "重新读取").disabled).toBe(true);
    await act(async () => initialRead.resolve(makeView({ requirements: [requirement] })));
    expect(container.querySelector("[role='status']")?.textContent).toBe("当前会话暂不可用。");
    vi.mocked(source.readWorkflow).mockClear();
    await click(buttonByLabel(container, "重新读取"));
    expect(source.readWorkflow).toHaveBeenCalledWith(
      expect.objectContaining({ irId: "IR001", discussionPhase: "requirements" }),
    );
  });

  it("does not expose alternate-agent or document actions for a phase with no accessible discussion", async () => {
    const { container } = await setup({
      phase: "solution",
      group: { sessions: sessions.slice(0, 1) },
    });
    expect(container.querySelector("[role='status']")?.textContent).toBe(
      "当前需求没有可访问的此类会话。",
    );
    expect(container.textContent).not.toMatch(/查看文档|查看云龙原文|切换到|重新读取/);
  });

  it("does not expose solution review to a project visitor", async () => {
    const { container } = await setup({
      phase: "solution",
      group: {
        documentVersion: { number: 2 },
        basis: { id: "basis-v1", version: 1, landed: true, requiresAcknowledgement: false },
      },
      view: { projectRoleMembers: [] },
    });
    expect(container.textContent).toContain("起草或修改技术方案");
    expect(container.textContent).not.toContain("审查方案");
  });

  it("allows a tester to request solution review even when a requirements review is running", async () => {
    const { container, source } = await setup({
      phase: "solution",
      view: {
        projectRoleMembers: [{ projectId: "project-a", employeeId: "s12345678", role: "testing" }],
      },
      group: {
        documentVersion: { number: 3 },
        basis: { id: "basis-v1", version: 1, landed: true, requiresAcknowledgement: false },
        documentReviews: [
          {
            id: "req-review",
            agent: "requirements",
            version: 3,
            requestedBy: "s12345678",
            requestedAt: reviewReceipt.receipt.startedAt,
            status: "running",
            stale: false,
          },
        ],
      },
    });
    expect(container.textContent).not.toContain("正在评审 V3…");
    await click(buttonByLabel(container, "审查方案 · 最新 V3"));
    expect(source.command).toHaveBeenCalledWith(
      { type: "reviewDocuments", projectId: "project-a", irId: "IR001", agent: "solution" },
      expect.objectContaining({ discussionPhase: "solution" }),
      7,
    );
  });

  it("blocks review until a document exists and keeps a successful request locked through projection lag and the running review", async () => {
    const { container, source, requirement, publish } = await setup();
    const missing = buttonByLabel(container, "评审需求");
    expect(missing.getAttribute("aria-disabled")).toBe("true");
    await click(missing);
    expect(source.command).not.toHaveBeenCalled();
    const versioned = { ...requirement, documentVersion: { number: 4 } };
    await publish({ requirements: [versioned] });
    await click(buttonByLabel(container, "评审需求 · 最新 V4"));
    await flush();
    expect(source.command).toHaveBeenCalledWith(
      { type: "reviewDocuments", projectId: "project-a", irId: "IR001", agent: "requirements" },
      expect.objectContaining({ irId: "IR001" }),
      7,
    );
    await click(buttonByLabel(container, "评审中…"));
    expect(source.command).toHaveBeenCalledTimes(1);
    const review = {
      id: "review-4",
      agent: "requirements",
      version: 4,
      requestedBy: "s12345678",
      requestedAt: "2026-12-01T05:00:00Z",
      status: "running",
      stale: false,
    } as const;
    await publish({ requirements: [{ ...versioned, documentReviews: [review] }] });
    expect(container.textContent).toContain("正在评审 V4…");
    expect(buttonByLabel(container, "评审中…").getAttribute("aria-disabled")).toBe("true");
    await publish({
      requirements: [
        {
          ...versioned,
          documentVersion: { number: 5 },
          documentReviews: [{ ...review, status: "failed" }],
        },
      ],
    });
    expect(container.textContent).toContain("V4 的评审失败，可重新发起。");
    await click(buttonByLabel(container, "评审需求 · 最新 V5"));
    expect(source.command).toHaveBeenCalledTimes(2);
    await publish({
      requirements: [
        {
          ...versioned,
          documentVersion: { number: 5 },
          documentReviews: [
            { ...review, id: "review-5", version: 5, status: "completed", stale: true },
          ],
        },
      ],
    });
    expect(container.textContent).toContain("最近一次评审对应 V5 修改前的内容。");
    expect(buttonByLabel(container, "评审需求 · 最新 V5").getAttribute("aria-disabled")).toBe(
      "false",
    );
  });

  it("keeps a queued review waiting when the native snapshot arrives before the workflow record", async () => {
    const { container, publish, requirement } = await setup({
      group: { documentVersion: { number: 4 } },
    });
    const report = (
      globalThis as { __aireqTestReviewSnapshot?: (snapshot: ConversationSnapshot | null) => void }
    ).__aireqTestReviewSnapshot;
    expect(typeof report).toBe("function");
    const snapshot = (queued: string[], active: string[]) =>
      ({
        sessionId: "req-1",
        control: {
          activeWorks: active.map((sourceCommandId) => ({
            kind: "foregroundSubagent",
            sourceCommandId,
            foregroundExecutionId: `turn-${sourceCommandId}`,
            startedAt: 1,
          })),
        },
        queue: {
          items: queued.map((sourceCommandId) => ({ sourceCommandId })),
        },
      }) as unknown as ConversationSnapshot;
    act(() => report?.(snapshot(["review-4"], [])));
    const review = {
      id: "review-4",
      agent: "requirements",
      version: 4,
      requestedBy: "s12345678",
      requestedAt: "2026-12-01T05:00:00Z",
      status: "running",
      stale: false,
    } as const;
    await publish({
      requirements: [
        { ...requirement, documentVersion: { number: 4 }, documentReviews: [review] },
      ],
    });
    expect(container.textContent).toContain("已排队，等待评审 V4…");
    expect(buttonByLabel(container, "排队中…").getAttribute("aria-disabled")).toBe("true");
    act(() => report?.(snapshot([], ["review-4"])));
    expect(container.textContent).toContain("正在评审 V4…");
    expect(buttonByLabel(container, "评审中…").getAttribute("aria-disabled")).toBe("true");
    act(() => report?.(null));
  });

  it("unlocks a failed request for retry without claiming a review is running", async () => {
    const { container, source, state } = await setup({ group: { documentVersion: { number: 3 } } });
    vi.mocked(source.command).mockResolvedValueOnce({
      ...reviewReceipt,
      receipt: { ...reviewReceipt.receipt, status: "failed", error: "当前项目暂不接受评审" },
    });
    await click(buttonByLabel(container, "评审需求 · 最新 V3"));
    expect(state.ai?.error).toContain("当前项目暂不接受评审");
    const retry = buttonByLabel(container, "评审需求 · 最新 V3");
    expect(retry.getAttribute("aria-disabled")).toBe("false");
    await click(retry);
    expect(source.command).toHaveBeenCalledTimes(2);
    expect(buttonByLabel(container, "评审中…").getAttribute("aria-disabled")).toBe("true");
  });
});
