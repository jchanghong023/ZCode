// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "bun:test";
import type { WorkflowRunState } from "../../../packages/shared/src/zcode-protocol-v4/index.js";
import type { ConversationRowRenderContext } from "../../../packages/ui/src/v4/conversationRowContext.js";
import { ServiceProvider } from "../../../packages/ui/src/hooks/useServices.js";
import { getDisconnectedRemoteServices } from "../../../packages/ui/src/hooks/useWorkspaceServices.js";
import { ConversationWorkflowCompletion } from "../../../packages/ui/src/v4/ConversationWorkflowCompletion.js";
import { ConversationWorkflowDigests } from "../../../packages/ui/src/v4/ConversationWorkflowDigests.js";
import { V4ConversationContext } from "../../../packages/ui/src/v4/V4ConversationContext.js";
import type { WorkflowTurnCompletion } from "../../../packages/ui/src/v4/workflowTurnCompletion.js";
import type { WorkflowTurnDigest } from "../../../packages/ui/src/v4/workflowTurnDigests.js";
import { WorkflowToolSummary } from "../../../packages/ui/src/v4/WorkflowToolSummary.js";
import { render } from "../support/render.js";
import { makeGraph, makeRun, makeSummary } from "../ui-workflow-views/fixtures.js";
import { click, conversationHost, makeContext, wrap } from "./helpers.js";

function digestOf(
  over: Partial<WorkflowTurnDigest> = {},
  runOver: Partial<WorkflowRunState> = {},
): WorkflowTurnDigest {
  const run = makeRun(runOver);
  return {
    key: "launch:tool-1",
    toolCallId: "tool-1",
    runId: run.runId,
    name: "调研与开发",
    graph: makeGraph(),
    summary: makeSummary(run),
    ...over,
  };
}

function drawDigests(
  digests: WorkflowTurnDigest[],
  contextOver: Partial<ConversationRowRenderContext> = {},
) {
  return render(
    wrap(
      <ConversationWorkflowDigests
        context={makeContext(contextOver)}
        digests={digests}
        turnKey="turn-9"
      />,
    ),
  );
}

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("ConversationWorkflowDigests 门控", () => {
  it("没有摘要时整块缺席", () => {
    const { container } = drawDigests([], {});
    expect(container.textContent).toBe("");
    expect(container.querySelector("[data-testid^='workflow-run-digests-']")).toBeNull();
  });

  it("没有名字时用本地化兜底名建卡", () => {
    const { container } = drawDigests([digestOf({ name: undefined, summary: undefined })], {});
    expect(container.textContent).toContain("工作流脚本");
    expect(container.textContent).toContain("工作流已结束");
  });

  it("就地生效的设置轮只出设置行、不出卡、不建任何卡上控件", () => {
    const onOpenWorkflowRun = vi.fn();
    const { container } = drawDigests(
      [
        digestOf({
          rowOnly: true,
          settings: {
            amend: { maxConcurrency: { from: 13, to: 4 }, ceiling: 13 },
            at: 1_800_000_000_000,
          },
        }),
      ],
      { onOpenWorkflowRun, onResumeWorkflowRun: vi.fn(), onCancelBackgroundWork: vi.fn() },
    );
    const row = container.querySelector("[data-testid='workflow-settings-change-row']")!;
    expect(row.textContent).toContain("已调整设置");
    expect(row.textContent).toContain("最多 4 个同时运行");
    expect(container.querySelector("[data-workflow-run-digest]")).toBeNull();
    expect(container.querySelector("[data-testid='workflow-card-open-details']")).toBeNull();
    expect(onOpenWorkflowRun).not.toHaveBeenCalled();
  });

  it("设置轮（带新卡）时设置行在卡上方，两者同在", () => {
    const { container } = drawDigests(
      [
        digestOf({
          settings: { amend: { subagentModel: { to: "liked-model" } } },
        }),
      ],
      {},
    );
    expect(container.querySelector("[data-testid='workflow-settings-change-row']")).not.toBeNull();
    expect(container.querySelector("[data-workflow-run-digest]")).not.toBeNull();
    expect(container.textContent).toContain("已调整设置");
  });
});

describe("ConversationWorkflowDigests 打开/恢复/停止接线", () => {
  it("⤢ 与问题芯片都开同一条 run：toolCallId 用投影联接值、名字与会话齐全", () => {
    const onOpenWorkflowRun = vi.fn();
    const { container } = drawDigests([digestOf({ toolCallId: "row-tool" })], {
      onOpenWorkflowRun,
      workflowRunPendingQuestionsByRunId: new Map([["run-1", new Set(["q1", "q2"])]]),
    });
    expect(container.querySelector("[data-testid='workflow-run-digests-turn-9']")).not.toBeNull();
    const chip = container.querySelector("[data-testid='workflow-digest-questions']")!;
    expect(chip.textContent).toContain("2 个待答问题");
    click(chip);
    expect(onOpenWorkflowRun).toHaveBeenCalledWith({
      parentSessionId: "session-1",
      toolCallId: "tool-1",
      runId: "run-1",
      workflowName: "调研与开发",
    });

    click(container.querySelector("[data-testid='workflow-card-open-details']"));
    expect(onOpenWorkflowRun).toHaveBeenLastCalledWith({
      parentSessionId: "session-1",
      toolCallId: "tool-1",
      runId: "run-1",
      workflowName: "调研与开发",
    });
    expect(onOpenWorkflowRun).toHaveBeenCalledTimes(2);
  });

  it("联接不到投影时 toolCallId 回落点中行的 id；没有会话时整套打开能力缺席", () => {
    const onOpenWorkflowRun = vi.fn();
    const cold = drawDigests([digestOf({ toolCallId: "row-tool", summary: undefined })], {
      onOpenWorkflowRun,
    });
    click(cold.container.querySelector("[data-testid='workflow-card-open-details']"));
    expect(onOpenWorkflowRun).toHaveBeenCalledWith(
      expect.objectContaining({ toolCallId: "row-tool" }),
    );

    const noSession = drawDigests([digestOf()], {
      sessionId: undefined,
      onOpenWorkflowRun: vi.fn(),
      workflowRunPendingQuestionsByRunId: new Map([["run-1", new Set(["q1"])]]),
    });
    expect(
      noSession.container.querySelector("[data-testid='workflow-card-open-details']"),
    ).toBeNull();
    expect(
      noSession.container.querySelector("[data-testid='workflow-digest-questions']")?.tagName,
    ).toBe("SPAN");
  });

  it("Resume 只在可恢复的已停止 run 且宿主给了回调时出现，点它带 runId 与名字", () => {
    const onResumeWorkflowRun = vi.fn();
    const stopped = digestOf({}, { status: "stopped", stopReason: "user", resumable: true });
    const { container } = drawDigests([stopped], { onResumeWorkflowRun });
    click(container.querySelector("[data-testid='workflow-digest-resume']"));
    expect(onResumeWorkflowRun).toHaveBeenCalledWith("run-1", "调研与开发");

    const notResumable = drawDigests([digestOf({}, { status: "stopped", stopReason: "user" })], {
      onResumeWorkflowRun,
    });
    expect(
      notResumable.container.querySelector("[data-testid='workflow-digest-resume']"),
    ).toBeNull();
  });

  it("Stop 只在 running 且宿主给了取消回调时出现，走 cancelBackgroundWork(runId)", () => {
    const onCancelBackgroundWork = vi.fn();
    const { container } = drawDigests([digestOf()], { onCancelBackgroundWork });
    click(container.querySelector("[data-testid='workflow-digest-cancel']"));
    expect(onCancelBackgroundWork).toHaveBeenCalledWith("run-1");

    const noCallback = drawDigests([digestOf()], {});
    expect(noCallback.container.querySelector("[data-testid='workflow-digest-cancel']")).toBeNull();
  });

  it("待答问题计数读上下文的活投影表；表缺席按 0", () => {
    const { container } = drawDigests([digestOf()], {});
    expect(container.querySelector("[data-testid='workflow-digest-questions']")).toBeNull();
  });
});

describe("ConversationWorkflowDigests 药丸与产物接线", () => {
  it("展开被折叠的代理列表时落到实际阶段；尚未派发的代理打开空槽而非冒用会话 id", () => {
    const onOpenWorkflowRun = vi.fn();
    const onOpenWorkflowActor = vi.fn();
    const lanes = Array.from({ length: 8 }, (_, index) => ({
      id: `reviewer-${index}`,
      name: `评审员 ${index + 1}`,
    }));
    const graph = makeGraph({
      lanes,
      phases: [{ id: "review", name: "Review" }],
      phaseEdges: [],
      steps: lanes.map((lane) => ({
        id: `${lane.id}-ask`,
        kind: "ask",
        label: "检查",
        lane: lane.id,
        phase: "review",
      })),
      participants: lanes.map((lane) => ({
        id: `${lane.id}-participant`,
        phase: "review",
        lane: lane.id,
        steps: [`${lane.id}-ask`],
      })),
      exits: ["review"],
      handoffs: [],
    });
    const run = makeRun({
      nodes: [],
      actors: [],
      currentPhase: "Review",
      phases: [{ name: "Review", rounds: 1 }],
      usage: { nodesUsed: 0, spentTokens: 0 },
    });
    const { container } = drawDigests([digestOf({ graph, summary: makeSummary(run) })], {
      onOpenWorkflowRun,
      onOpenWorkflowActor,
    });
    const pills = container.querySelectorAll("[data-testid='workflow-timeline-pill-open']");
    expect(pills).toHaveLength(5);
    click(pills[0]);
    expect(onOpenWorkflowActor).toHaveBeenCalledExactlyOnceWith({
      parentSessionId: "session-1",
      ordinal: 1,
      runId: "run-1",
      siteId: "reviewer-0",
      actorName: "评审员 1",
    });
    const more = container.querySelector("[data-testid='workflow-roster-more-row']");
    expect(more?.textContent).toContain("还有 3 个");
    click(more);
    expect(onOpenWorkflowRun).toHaveBeenCalledExactlyOnceWith({
      parentSessionId: "session-1",
      toolCallId: "tool-1",
      runId: "run-1",
      workflowName: "调研与开发",
      phaseId: "review",
    });
  });

  it("点子代理药丸开它的 transcript 意图（槽位身份与会话 id 齐全）", () => {
    const onOpenWorkflowActor = vi.fn();
    const { container } = drawDigests([digestOf()], { onOpenWorkflowActor });
    const pill = container.querySelector("[data-testid='workflow-agent-pill']")!;
    expect(pill).not.toBeNull();
    click(pill);
    expect(onOpenWorkflowActor).toHaveBeenCalled();
    const request = onOpenWorkflowActor.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(request.parentSessionId).toBe("session-1");
    expect(request.runId).toBe("run-1");
    expect(request.ordinal).toBe(1);
    expect(request.actorSessionId).toBe("sess-plan");
  });

  it("点脚本药丸开同一 run 的脚本 tab 并落到该站", () => {
    const onOpenWorkflowWorkspace = vi.fn();
    const graph = makeGraph({
      steps: [
        { id: "s-plan", kind: "ask", label: "调研", lane: "lane-plan", phase: "plan" },
        { id: "s-build", kind: "world-read", label: "构建", lane: "workspace", phase: "build" },
      ],
      lanes: [
        { id: "lane-plan", name: "研究员" },
        { id: "workspace", name: "脚本" },
      ],
      participants: [
        { id: "p-plan", phase: "plan", lane: "lane-plan", steps: ["s-plan"] },
        { id: "p-build", phase: "build", lane: "workspace", steps: ["s-build"] },
      ],
    });
    const run = makeRun({
      actors: [
        { siteId: "lane-plan", ordinal: 1, name: "研究员", status: "completed", phaseName: "Plan" },
      ],
      nodes: [
        {
          siteId: "s-plan",
          ordinal: 1,
          kind: "ask",
          phase: "settled",
          outcome: "ok",
          actorSiteId: "lane-plan",
          actorOrdinal: 1,
          phaseName: "Plan",
        },
        {
          siteId: "s-build",
          ordinal: 1,
          kind: "world-read",
          phase: "executing",
          phaseName: "Build",
        },
      ],
    });
    const { container } = drawDigests([digestOf({ graph, summary: makeSummary(run) })], {
      onOpenWorkflowWorkspace,
    });
    const scriptPill = container.querySelector("[data-testid='workflow-timeline-workspace-open']")!;
    click(scriptPill);
    expect(onOpenWorkflowWorkspace).toHaveBeenCalledWith({
      parentSessionId: "session-1",
      toolCallId: "tool-1",
      runId: "run-1",
      workflowName: "调研与开发",
      phaseId: "build",
    });
  });

  it("点产物把活投影里最新版的标题与类型带给宿主", () => {
    const onOpenWorkflowArtifact = vi.fn();
    const run = makeRun({
      artifacts: [
        {
          id: "art-1",
          kind: "file",
          title: "活投影报告",
          version: 3,
          contentType: "text/html",
        },
        { id: "art-2", kind: "table", version: 1, itemCount: 9 },
      ],
    });
    const { container } = drawDigests([digestOf({ summary: makeSummary(run) })], {
      onOpenWorkflowArtifact,
    });
    const chips = container.querySelectorAll("[data-testid='workflow-digest-artifact']");
    click(chips[0]);
    expect(onOpenWorkflowArtifact).toHaveBeenCalledWith({
      parentSessionId: "session-1",
      runId: "run-1",
      artifactId: "art-1",
      title: "活投影报告",
      contentType: "text/html",
    });
    click(chips[1]);
    expect(onOpenWorkflowArtifact).toHaveBeenLastCalledWith({
      parentSessionId: "session-1",
      runId: "run-1",
      artifactId: "art-2",
    });
  });
});

describe("ConversationWorkflowDigests 配置接线", () => {
  it("可配置的 run 在宿主给了 amend 回调时有 Configure，改并发后 Apply 带 runId 与改动", async () => {
    const onAmendWorkflowRunSettings = vi.fn(async () => ({
      commandId: "c1",
      status: "accepted" as const,
      revisionAtDecision: 1,
    }));
    const run = makeRun({
      concurrencyCeiling: 13,
      concurrency: { cap: 13, ceiling: 13 },
    });
    const node = (
      <ConversationWorkflowDigests
        context={makeContext({
          workspacePath: "F:/ws",
          workspaceIdentity: "ws-identity-1",
          workspaceRemoteSessionId: "remote-1",
          workflowSessionModel: { providerId: "glm", modelId: "glm-5" },
          onAmendWorkflowRunSettings,
          onCancelBackgroundWork: vi.fn(),
        })}
        digests={[digestOf({ summary: makeSummary(run) })]}
        turnKey="turn-cfg"
      />
    );
    const { container } = render(
      wrap(<ServiceProvider services={getDisconnectedRemoteServices()}>{node}</ServiceProvider>),
    );
    const configure = container.querySelector("[data-testid='workflow-digest-configure']")!;
    const stop = container.querySelector("[data-testid='workflow-digest-cancel']")!;
    expect(configure.compareDocumentPosition(stop) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    click(configure);
    await act(async () => {});
    expect(document.querySelector("[data-testid='workflow-run-settings-popover']")).not.toBeNull();
    click(document.querySelector("[data-testid='workflow-run-settings-bound-increase']"));
    click(document.querySelector("[data-testid='workflow-run-settings-apply']"));
    await act(async () => {});
    expect(onAmendWorkflowRunSettings).toHaveBeenCalledWith("run-1", { maxConcurrency: 14 });
    expect(
      container.querySelector("[data-workflow-run-digest]")?.getAttribute("data-expanded"),
    ).toBe("true");
  });

  it("已完成的 run 不可配置；没有 amend 回调时也没有 Configure", () => {
    const onAmendWorkflowRunSettings = vi.fn(async () => ({
      commandId: "c1",
      status: "accepted" as const,
      revisionAtDecision: 1,
    }));
    const completed = drawDigests([digestOf({}, { status: "completed" })], {
      onAmendWorkflowRunSettings,
    });
    expect(
      completed.container.querySelector("[data-testid='workflow-digest-configure']"),
    ).toBeNull();

    const noCallback = drawDigests([digestOf()], {});
    expect(
      noCallback.container.querySelector("[data-testid='workflow-digest-configure']"),
    ).toBeNull();
  });
});

describe("ConversationWorkflowCompletion 冷态（无会话上下文）", () => {
  function completionOf(
    over: Partial<WorkflowTurnCompletion> = {},
    runOver: Partial<WorkflowRunState> = {},
  ): WorkflowTurnCompletion {
    const run = makeRun(runOver);
    return {
      runId: "run-1",
      name: "调研与开发",
      durationMs: 708_000,
      artifacts: [],
      artifactsTruncated: false,
      summary: makeSummary(run),
      ...over,
    };
  }

  function drawCompletion(
    completion: WorkflowTurnCompletion,
    contextOver: Partial<ConversationRowRenderContext> = {},
  ) {
    return render(
      wrap(
        <ConversationWorkflowCompletion
          completion={completion}
          context={makeContext(contextOver)}
          turnKey="done-1"
        />,
      ),
    );
  }

  it("四格数字取联接 run 的真实事实：时长、tokens、子代理数、阶段数", () => {
    const { container } = drawCompletion(completionOf());
    expect(
      container
        .querySelector("[data-testid='workflow-completion-figure-tokens']")
        ?.getAttribute("data-value"),
    ).toBe("1.2k");
    expect(
      container
        .querySelector("[data-testid='workflow-completion-figure-subagents']")
        ?.getAttribute("data-value"),
    ).toBe("2");
    expect(
      container
        .querySelector("[data-testid='workflow-completion-figure-phases']")
        ?.getAttribute("data-value"),
    ).toBe("2");
    const time = container.querySelector("[data-testid='workflow-completion-figure-time']")!;
    expect(time.getAttribute("data-value")).toContain("48");
  });

  it("没有联接 run 时三格画 —（时长格仍是通知的事实）", () => {
    const { container } = drawCompletion(completionOf({ summary: undefined }));
    for (const key of ["tokens", "subagents", "phases"]) {
      expect(
        container.querySelector(`[data-testid='workflow-completion-figure-${key}']`)?.textContent,
      ).toContain("—");
    }
    expect(
      container.querySelector("[data-testid='workflow-completion-figure-time']")?.textContent,
    ).not.toContain("—");
  });

  it("⤢ 只在联接到带 toolCallId 的 run 且有会话与回调时出现，点它开同一个详情页", () => {
    const onOpenWorkflowRun = vi.fn();
    const { container } = drawCompletion(completionOf(), { onOpenWorkflowRun });
    click(container.querySelector("[data-testid='workflow-card-open-details']"));
    expect(onOpenWorkflowRun).toHaveBeenCalledWith({
      parentSessionId: "session-1",
      toolCallId: "tool-1",
      runId: "run-1",
      workflowName: "调研与开发",
    });

    const noToolCall = drawCompletion(
      completionOf({
        summary: makeSummary(makeRun({ toolCallId: undefined })),
      }),
      { onOpenWorkflowRun: vi.fn() },
    );
    expect(
      noToolCall.container.querySelector("[data-testid='workflow-card-open-details']"),
    ).toBeNull();
  });

  it("产物行点开带通知里那份标题与类型；没有会话时产物行禁用", () => {
    const onOpenWorkflowArtifact = vi.fn();
    const completion = completionOf({
      artifacts: [
        {
          id: "art-1",
          kind: "file",
          title: "主报告",
          version: 1,
          contentType: "text/plain",
          primary: true,
          description: "最终交付",
        },
      ],
    });
    const { container } = drawCompletion(completion, { onOpenWorkflowArtifact });
    click(container.querySelector("[data-testid='workflow-completion-row']"));
    expect(onOpenWorkflowArtifact).toHaveBeenCalledWith({
      parentSessionId: "session-1",
      runId: "run-1",
      artifactId: "art-1",
      title: "主报告",
      contentType: "text/plain",
    });

    const noSession = drawCompletion(completionOf({ artifacts: completion.artifacts }), {
      sessionId: undefined,
      onOpenWorkflowArtifact: vi.fn(),
    });
    const row = noSession.container.querySelector<HTMLButtonElement>(
      "[data-testid='workflow-completion-row']",
    )!;
    expect(row.disabled).toBe(true);
  });
});

describe("ConversationWorkflowCompletion 活投影补充", () => {
  function drawWithConversation(
    completion: WorkflowTurnCompletion,
    contextOver: Partial<ConversationRowRenderContext>,
  ) {
    const { context } = conversationHost();
    return render(
      wrap(
        <V4ConversationContext.Provider value={context}>
          <ConversationWorkflowCompletion
            completion={completion}
            context={makeContext(contextOver)}
            turnKey="done-live"
          />
        </V4ConversationContext.Provider>,
      ),
    );
  }

  it("活投影补齐通知里没有的产物（追加在末尾），且点开带最新版类型", () => {
    const onOpenWorkflowArtifact = vi.fn();
    const run = makeRun({
      artifacts: [
        {
          id: "art-1",
          kind: "file",
          title: "报告新版标题",
          version: 5,
          contentType: "text/html",
          itemCount: 2,
        },
        {
          id: "art-2",
          kind: "markdown",
          title: "投影才有的纪要",
          version: 1,
          contentType: "text/markdown",
          itemCount: 0,
        },
      ],
    });
    const completion: WorkflowTurnCompletion = {
      runId: "run-1",
      name: "调研与开发",
      artifacts: [
        {
          id: "art-1",
          kind: "file",
          title: "主报告",
          version: 1,
          contentType: "text/plain",
          primary: true,
        },
      ],
      artifactsTruncated: true,
      summary: makeSummary(run),
    };
    const { container } = drawWithConversation(completion, { onOpenWorkflowArtifact });
    // 载荷被砍过、但活投影补齐了：索引里出现新产物，不再报「还有 … 个」。
    expect(container.textContent).toContain("投影才有的纪要");
    expect(container.querySelector("[data-testid='workflow-completion-more']")).toBeNull();
    click(container.querySelector("[data-testid='workflow-completion-row']"));
    expect(onOpenWorkflowArtifact).toHaveBeenCalledWith(
      expect.objectContaining({ artifactId: "art-1", contentType: "text/html" }),
    );
  });

  it("补齐交付标记但不倒退版本或覆盖通知标题；没收到的产物元数据不臆造", () => {
    const onOpenWorkflowArtifact = vi.fn();
    const run = makeRun({
      status: "completed",
      phases: [],
      artifacts: [
        { id: "report", kind: "file", version: 2, bytes: 4096, primary: true },
        { id: "statistics", kind: "metrics", version: 3, itemCount: 12 },
      ],
    });
    const completion: WorkflowTurnCompletion = {
      runId: "run-1",
      name: "调研与开发",
      artifacts: [
        { id: "report", kind: "file", title: "周报定稿", version: 4, contentType: "text/plain" },
        { id: "appendix", kind: "file", title: "附录", version: 1 },
      ],
      artifactsTruncated: false,
      summary: makeSummary(run),
    };
    const { container } = drawWithConversation(completion, { onOpenWorkflowArtifact });
    const report = container.querySelector("[data-testid='workflow-completion-row']")!;
    expect(report.getAttribute("data-artifact-id")).toBe("report");
    expect(report.getAttribute("data-artifact-version")).toBe("4");
    expect(report.textContent).toContain("周报定稿");
    const indexes = [...container.querySelectorAll("[data-testid='workflow-completion-line']")];
    expect(indexes.map((row) => row.getAttribute("data-artifact-id"))).toEqual([
      "appendix",
      "statistics",
    ]);
    click(report);
    click(indexes[1]);
    expect(onOpenWorkflowArtifact.mock.calls).toEqual([
      [
        {
          parentSessionId: "session-1",
          runId: "run-1",
          artifactId: "report",
          title: "周报定稿",
          contentType: "text/plain",
        },
      ],
      [{ parentSessionId: "session-1", runId: "run-1", artifactId: "statistics" }],
    ]);
    for (const key of ["time", "phases"]) {
      expect(
        container.querySelector(`[data-testid='workflow-completion-figure-${key}']`)?.textContent,
      ).toContain("—");
    }
  });

  it("活投影缺席时保留通知的截断诚实（还有 … 个）", () => {
    const completion: WorkflowTurnCompletion = {
      runId: "run-1",
      name: "调研与开发",
      artifacts: [
        { id: "art-1", kind: "file", title: "主报告", version: 1, primary: true },
        { id: "art-2", kind: "file", title: "附件", version: 1 },
      ],
      artifactsTruncated: true,
      summary: undefined,
    };
    const { container } = drawWithConversation(completion, {});
    expect(
      container.querySelector("[data-testid='workflow-completion-more']")?.textContent,
    ).toContain("…");
  });
});

describe("WorkflowToolSummary", () => {
  function drawSummary(
    props: Partial<Parameters<typeof WorkflowToolSummary>[0]> = {},
    runOver: Partial<WorkflowRunState> = {},
  ) {
    const run = makeRun(runOver);
    return render(
      wrap(<WorkflowToolSummary toolCallId="tool-1" summary={makeSummary(run)} {...props} />),
    );
  }

  it("普通发起行：种类词是「工作流」，计数只报子代理数，并透出 run/tool 身份", () => {
    const { container } = drawSummary();
    const root = container.querySelector("[data-testid='workflow-tool-summary']")!;
    expect(root.getAttribute("data-tool-call-id")).toBe("tool-1");
    expect(root.getAttribute("data-workflow-run-id")).toBe("run-1");
    expect(container.textContent).toContain("2 个子代理");
    expect(
      container.querySelector("[data-testid='workflow-summary-agents']")?.textContent,
    ).toContain("2");
  });

  it("给了 onOpen 时 ↗ 可点开详情（点按与键盘 Enter 都行）；没给时没有这个动作", () => {
    const onOpen = vi.fn();
    const { container } = drawSummary({ onOpen });
    const action = container.querySelector<HTMLElement>(
      "[role='button'][aria-label='查看实例详情']",
    )!;
    click(action);
    expect(onOpen).toHaveBeenCalledTimes(1);
    act(() => {
      action.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
      );
    });
    expect(onOpen).toHaveBeenCalledTimes(2);

    const noAction = drawSummary();
    expect(
      noAction.container.querySelector("[role='button'][aria-label='查看实例详情']"),
    ).toBeNull();
  });

  it("amend 行种类词换成「工作流已调整」；宿主没给子代理数时计数段留空只剩箭头", () => {
    const onOpen = vi.fn();
    const run = makeRun();
    const { container } = render(
      wrap(
        <WorkflowToolSummary
          toolCallId="tool-9"
          summary={{ ...makeSummary(run), agents: undefined }}
          amend
          onOpen={onOpen}
        />,
      ),
    );
    expect(container.textContent).toContain("工作流已调整");
    const agents = container.querySelector("[data-testid='workflow-summary-agents']")!;
    expect(agents.textContent?.trim()).toBe("");
    expect(container.querySelector("[data-summary-chevron]")).not.toBeNull();
  });

  it("fill 行：留白名与补全的阶段/子代理计数上墙，fill 压过 amend", () => {
    const { container } = drawSummary({
      amend: true,
      fill: { name: "受众", phases: 2, agents: 1 },
    });
    expect(container.textContent).toContain("留白已补全");
    expect(container.querySelector("[data-testid='workflow-summary-hole-name']")?.textContent).toBe(
      "受众",
    );
    expect(
      container.querySelector("[data-testid='workflow-summary-hole-phases']")?.textContent,
    ).toContain("2 个阶段");
    expect(
      container.querySelector("[data-testid='workflow-summary-agents']")?.textContent,
    ).toContain("1 个子代理");
    expect(container.textContent).not.toContain("工作流已调整");
  });
});
