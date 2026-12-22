import { describe, expect, it } from "bun:test";
import {
  hasChatLoadingBlockingActiveWork,
  hasChatLoadingBlockingInteraction,
  shouldShowTurnChatLoading,
} from "../../../packages/ui/src/v4/chatLoadingVisibility.js";
import {
  getConversationContentWidthClassName,
  getConversationStatusPanelOffsetClassName,
  resolveConversationStatusPanelVariant,
  shouldUseConversationStatusPanelInlineLayout,
} from "../../../packages/ui/src/v4/conversationLayout.js";
import { formatConversationWorkDuration } from "../../../packages/ui/src/v4/conversationWorkDuration.js";
import {
  buildConversationGoalIterationSummaries,
  getConversationGoalElapsedSeconds,
} from "../../../packages/ui/src/v4/conversationGoalSummaryModel.js";
import {
  buildConversationStatusPanelModel,
  resolveSoleRunningWorkflowRunTarget,
  workflowRunOpenTarget,
  workflowRunWords,
} from "../../../packages/ui/src/v4/conversationStatusPanelModel.js";
import {
  formatMessageTimeLabel,
  resolveHourDigits,
} from "../../../packages/ui/src/v4/messageTimeLabel.js";
import { projectPendingGuideQueue } from "../../../packages/ui/src/v4/pendingGuideProjection.js";
import { shouldFocusTimelineAfterComposerSend } from "../../../packages/ui/src/v4/promptScrollFocusPolicy.js";
import { expandTopicInputMessages } from "../../../packages/ui/src/v4/topicInputMessages.js";
import {
  advanceAssistantPreviewPptxAutoOpenGate,
  createAssistantPreviewPptxAutoOpenGateState,
  resolveLatestCompletedAssistantPreviewTurn,
} from "../../../packages/ui/src/v4/assistantPreviewPptxAutoOpen.js";
import { marker, tool, user, makeIntl } from "./fixtures.js";

describe("formatMessageTimeLabel / resolveHourDigits", () => {
  const at = (y: number, mo: number, d: number, h: number, mi = 5) =>
    new Date(y, mo, d, h, mi).getTime();
  const intl = makeIntl({ "chat.message.time.yesterday": "Yesterday {time}" });

  it("非法时间戳恒 null（含 now 非法）", () => {
    const now = at(2026, 5, 15, 12);
    expect(formatMessageTimeLabel(0, "en-US", intl, now)).toBeNull();
    expect(formatMessageTimeLabel(-1, "en-US", intl, now)).toBeNull();
    expect(formatMessageTimeLabel(Number.NaN, "en-US", intl, now)).toBeNull();
    expect(formatMessageTimeLabel(Infinity, "en-US", intl, now)).toBeNull();
    expect(formatMessageTimeLabel(now, "en-US", intl, Number.NaN)).toBeNull();
  });

  it("今天只时刻、昨天带昨日、今年月日、跨年带年", () => {
    const now = at(2026, 5, 15, 12);
    expect(formatMessageTimeLabel(at(2026, 5, 15, 9), "en-US", intl, now)).toContain("9:05");
    const yesterday = formatMessageTimeLabel(at(2026, 5, 14, 9), "en-US", intl, now)!;
    expect(yesterday).toContain("Yesterday");
    expect(yesterday).toContain("9:05");
    const sameYear = formatMessageTimeLabel(at(2026, 2, 4, 9), "en-US", intl, now)!;
    expect(sameYear).toContain("3/4");
    expect(sameYear).not.toContain("2026");
    const old = formatMessageTimeLabel(at(2024, 2, 4, 9), "en-US", intl, now)!;
    expect(old).toContain("2024");
    expect(old).toContain("3/4");
  });

  it("12 小时制语言不补零、24 小时制补零、非法 locale 回落补零", () => {
    expect(resolveHourDigits("en-US")).toBe("numeric");
    expect(resolveHourDigits("ko-KR")).toBe("numeric");
    expect(resolveHourDigits("zh-CN")).toBe("2-digit");
    expect(resolveHourDigits("de-DE")).toBe("2-digit");
    expect(resolveHourDigits("not a locale!!")).toBe("2-digit");
  });
});

describe("formatConversationWorkDuration", () => {
  const intl = makeIntl({
    "chat.history.duration.day": "d",
    "chat.history.duration.hour": "h",
    "chat.history.duration.minute": "m",
    "chat.history.duration.second": "s",
  });

  it("undefined → null；取整至少 1 秒；最多两段；中俄单位前留空格", () => {
    expect(formatConversationWorkDuration(undefined, intl, "en-US")).toBeNull();
    expect(formatConversationWorkDuration(0, intl, "en-US")).toBe("1s");
    expect(formatConversationWorkDuration(90_000, intl, "en-US")).toBe("1m 30s");
    expect(formatConversationWorkDuration(3660_000, intl, "en-US")).toBe("1h 1m");
    expect(formatConversationWorkDuration(25 * 3600_000, intl, "en-US")).toBe("1d 1h");
    const zh = makeIntl({
      "chat.history.duration.minute": "分",
      "chat.history.duration.second": "秒",
    });
    expect(formatConversationWorkDuration(90_000, zh, "zh-CN")).toBe("1 分 30 秒");
  });
});

describe("chatLoadingVisibility", () => {
  it("权限/AskUserQuestion 交互与 compact/goalVerifier 活动工作阻挡 loading", () => {
    const interaction = (payload: unknown) => ({ payload }) as never;
    expect(hasChatLoadingBlockingInteraction([interaction({ kind: "permission" })])).toBe(true);
    expect(
      hasChatLoadingBlockingInteraction([
        interaction({ kind: "userInput", toolName: "AskUserQuestion" }),
      ]),
    ).toBe(true);
    expect(
      hasChatLoadingBlockingInteraction([
        interaction({ kind: "userInput", toolName: "ExitPlanMode" }),
      ]),
    ).toBe(false);
    expect(hasChatLoadingBlockingInteraction([])).toBe(false);
    expect(hasChatLoadingBlockingActiveWork([{ kind: "compact" } as never])).toBe(true);
    expect(hasChatLoadingBlockingActiveWork([{ kind: "goalVerifier" } as never])).toBe(true);
    expect(hasChatLoadingBlockingActiveWork([{ kind: "subagent" } as never])).toBe(false);
    expect(hasChatLoadingBlockingActiveWork([])).toBe(false);
  });

  it("shouldShowTurnChatLoading：仅最后一轮运行中且无阻挡；行级 fallback 同样生效", () => {
    const base = {
      blockedByActiveWork: false,
      blockedByInteraction: false,
      isLastTurn: true,
      isRunning: true,
      rows: [] as never[],
    };
    expect(shouldShowTurnChatLoading(base)).toBe(true);
    expect(shouldShowTurnChatLoading({ ...base, isLastTurn: false })).toBe(false);
    expect(shouldShowTurnChatLoading({ ...base, isRunning: false })).toBe(false);
    expect(shouldShowTurnChatLoading({ ...base, blockedByActiveWork: true })).toBe(false);
    expect(shouldShowTurnChatLoading({ ...base, blockedByInteraction: true })).toBe(false);
    expect(
      shouldShowTurnChatLoading({ ...base, rows: [tool({ status: "pendingApproval" })] }),
    ).toBe(false);
    expect(shouldShowTurnChatLoading({ ...base, rows: [tool({ status: "running" })] })).toBe(true);
    expect(
      shouldShowTurnChatLoading({
        ...base,
        rows: [
          marker({
            lane: "assistantWork",
            marker: { type: "compact", origin: "manual", status: "running" },
          }),
        ],
      }),
    ).toBe(false);
    expect(
      shouldShowTurnChatLoading({
        ...base,
        rows: [
          marker({
            lane: "turnTailBoundary",
            marker: { type: "goalVerify", iteration: 1, outcome: "running" },
          }),
        ],
      }),
    ).toBe(false);
    expect(
      shouldShowTurnChatLoading({
        ...base,
        rows: [
          marker({
            lane: "assistantWork",
            marker: { type: "compact", origin: "manual", status: "success" },
          }),
        ],
      }),
    ).toBe(true);
  });
});

describe("conversationLayout", () => {
  it("内容宽度：空草稿窄列、会话宽列；面板变体保持 auto 到 DOM 裁决", () => {
    expect(getConversationContentWidthClassName(true)).toContain("max-w-2xl");
    expect(getConversationContentWidthClassName(false)).toContain("max-w-4xl");
    expect(resolveConversationStatusPanelVariant({ variantOverride: null })).toBe("auto");
    expect(resolveConversationStatusPanelVariant({ variantOverride: "panel" })).toBe("panel");
    expect(resolveConversationStatusPanelVariant({ variantOverride: "mini" })).toBe("mini");
  });

  it("inline 布局仅有内容且非 mini；偏移仅 none 无、auto/inline 同为宽屏偏移", () => {
    expect(
      shouldUseConversationStatusPanelInlineLayout({ hasContent: true, variant: "auto" }),
    ).toBe(true);
    expect(
      shouldUseConversationStatusPanelInlineLayout({ hasContent: true, variant: "panel" }),
    ).toBe(true);
    expect(
      shouldUseConversationStatusPanelInlineLayout({ hasContent: true, variant: "mini" }),
    ).toBe(false);
    expect(
      shouldUseConversationStatusPanelInlineLayout({ hasContent: false, variant: "panel" }),
    ).toBe(false);
    expect(getConversationStatusPanelOffsetClassName("none")).toBeUndefined();
    expect(getConversationStatusPanelOffsetClassName("auto")).toContain("1280px");
    expect(getConversationStatusPanelOffsetClassName("inline")).toBe(
      getConversationStatusPanelOffsetClassName("auto"),
    );
  });
});

describe("shouldFocusTimelineAfterComposerSend", () => {
  it("草稿直发与 held choice 立即发送才聚焦；入队不抢阅读位置", () => {
    expect(shouldFocusTimelineAfterComposerSend({ draftMode: true, inputRoutingMode: null })).toBe(
      true,
    );
    expect(
      shouldFocusTimelineAfterComposerSend({
        draftMode: false,
        inputRoutingMode: null,
        heldQueueDisposition: "keepQueueAndSend",
      }),
    ).toBe(true);
    expect(
      shouldFocusTimelineAfterComposerSend({ draftMode: false, inputRoutingMode: "startNow" }),
    ).toBe(true);
    expect(
      shouldFocusTimelineAfterComposerSend({ draftMode: false, inputRoutingMode: "enqueue" }),
    ).toBe(false);
    expect(shouldFocusTimelineAfterComposerSend({ draftMode: false, inputRoutingMode: null })).toBe(
      false,
    );
  });
});

describe("projectPendingGuideQueue", () => {
  const item = (id: string, admitted: string) =>
    ({ queueItemId: id, delivery: { admitted } }) as never;

  it("guide 进 pendingGuides、其余进可见队列；全可见时原 queue 引用不变", () => {
    const g1 = item("g1", "guide");
    const n1 = item("n1", "startNow");
    const queue = { items: [g1, n1], returnedInputs: [], nextAdmissionSeq: 3 } as never;
    const projected = projectPendingGuideQueue(queue);
    expect(projected.pendingGuides).toEqual([g1]);
    expect(projected.visibleQueue).toMatchObject({ items: [n1], nextAdmissionSeq: 3 });
    expect(projected.visibleQueue).not.toBe(queue);

    const allVisible = { items: [n1] } as never;
    expect(projectPendingGuideQueue(allVisible).visibleQueue).toBe(allVisible);
    expect(projectPendingGuideQueue({ items: [] } as never).pendingGuides).toEqual([]);
  });
});

describe("expandTopicInputMessages", () => {
  it("无 botGroup 多人消息时原行直返（同引用）", () => {
    const row = user({ rowId: 2 });
    expect(expandTopicInputMessages(row)).toEqual([row]);
    expect(expandTopicInputMessages(row)[0]).toBe(row);
    const empty = user({ rowId: 3, botGroupSource: { messages: [] } as never });
    expect(expandTopicInputMessages(empty)).toEqual([empty]);
  });

  it("多人展开：各自附件子集、无主附件仅首条、entityId 剥除、来源逐条覆写", () => {
    const row = user({
      rowId: 2,
      entityId: "orig",
      text: "combined",
      attachments: [{ ref: "a" }, { ref: "b" }, { ref: "c" }] as never,
      botGroupSource: {
        topicId: "topic-1",
        messages: [
          {
            messageId: "m1",
            text: "one",
            senderId: "u1",
            senderName: "Ann",
            attachmentIndexes: [0],
          },
          {
            messageId: "m2",
            text: "two",
            senderId: "u2",
            senderName: "Bob",
            attachmentIndexes: [2],
            conversationQuotes: [{ id: "q1" }],
          },
        ],
      } as never,
    });
    const expanded = expandTopicInputMessages(row);
    expect(expanded).toHaveLength(2);
    expect(expanded.map((r) => r.text)).toEqual(["one", "two"]);
    expect(expanded.map((r) => r.entityId)).toEqual([undefined, undefined]);
    expect(expanded[0]!.attachments).toEqual<unknown>([{ ref: "a" }, { ref: "b" }]);
    expect(expanded[1]!.attachments).toEqual<unknown>([{ ref: "c" }]);
    expect(expanded[1]!.conversationQuotes).toEqual<unknown>([{ id: "q1" }]);
    expect(expanded[0]!.conversationQuotes).toEqual([]);
    expect(expanded[1]!.botGroupSource).toMatchObject({
      topicId: "topic-1",
      messageId: "m2",
      senderId: "u2",
      senderName: "Bob",
    });
    expect(expanded[1]!.botGroupSource?.messages).toBeUndefined();
  });
});

describe("conversationGoalSummaryModel", () => {
  const goal = (over: Record<string, unknown> = {}) =>
    ({
      targetId: "g",
      objective: "Ship it",
      summaryTitle: null,
      timeUsedSeconds: 0,
      activeRunStartedAtMs: null,
      status: "verified",
      iteration: 1,
      verifications: [],
      iterations: [],
      ...over,
    }) as never;

  it("逐轮摘要：标题来源、完成计数、验证结局、内部兜底 nextAction 隐藏", () => {
    const summaries = buildConversationGoalIterationSummaries(
      goal({
        iteration: 2,
        summaryTitle: "  ",
        iterations: [
          {
            iteration: 1,
            items: [
              { id: "a", status: "completed" },
              { id: "b", status: "inProgress" },
            ],
          },
          { iteration: 2, items: [{ id: "c", status: "completed" }] },
        ],
        verifications: [
          { iteration: 1, outcome: "notSatisfied", nextAction: " Fix tests " },
          { iteration: 2, outcome: "pass" },
        ],
      }),
    );
    expect(summaries.map((s) => s.iteration)).toEqual([2, 1]); // 已完成轮排前
    const [done, open] = summaries as unknown as Array<Record<string, unknown>>;
    expect(done).toMatchObject({
      title: "Fix tests",
      completedCount: 1,
      totalCount: 1,
      completed: true,
      verificationOutcome: "pass",
    });
    expect(open).toMatchObject({
      title: "Ship it",
      completedCount: 1,
      totalCount: 2,
      completed: false,
      verificationOutcome: "notSatisfied",
    });

    const internal = buildConversationGoalIterationSummaries(
      goal({
        iteration: 2,
        verifications: [
          {
            iteration: 1,
            outcome: "notSatisfied",
            nextAction: "Continue verifying and completing the goal.",
          },
        ],
      }),
    );
    expect(internal.find((s) => s.iteration === 2)?.title).toBeNull();
  });

  it("所需轮数：active 开放下一轮、paused+未满足验证开放下一轮、verified 不开放", () => {
    const count = (over: Record<string, unknown>) =>
      buildConversationGoalIterationSummaries(goal(over)).length;
    expect(count({ status: "active", iteration: 2 })).toBe(3);
    expect(count({ status: "verified", iteration: 2 })).toBe(2);
    expect(
      count({
        status: "paused",
        iteration: 1,
        verifications: [{ iteration: 1, outcome: "notSatisfied" }],
      }),
    ).toBe(2);
    expect(
      count({
        status: "paused",
        iteration: 1,
        verifications: [{ iteration: 1, outcome: "pass" }],
      }),
    ).toBe(1);
    expect(count({})).toBe(1);
  });

  it("elapsed：仅 active/verifying/notSatisfied 计入进行中时长，时钟回拨钳 0", () => {
    const elapsed = (over: Record<string, unknown>, now = 100_000) =>
      getConversationGoalElapsedSeconds(goal(over), now);
    expect(elapsed({ timeUsedSeconds: 42.9, status: "verified", activeRunStartedAtMs: 0 })).toBe(
      42,
    );
    expect(elapsed({ timeUsedSeconds: 10, status: "active", activeRunStartedAtMs: 95_500 })).toBe(
      14,
    );
    expect(
      elapsed({ timeUsedSeconds: 10, status: "verifying", activeRunStartedAtMs: 90_000 }),
    ).toBe(20);
    expect(elapsed({ timeUsedSeconds: 10, status: "active", activeRunStartedAtMs: 200_000 })).toBe(
      10,
    );
    expect(elapsed({ timeUsedSeconds: 10, status: "paused", activeRunStartedAtMs: 0 })).toBe(10);
    expect(elapsed({ timeUsedSeconds: -5, status: "active", activeRunStartedAtMs: null })).toBe(0);
  });
});

describe("assistantPreviewPptxAutoOpenGate", () => {
  const completedTurn = { turnId: "t1", rowId: 12, entityId: "e12" };

  it("resolveLatestCompleted：仅最新 header completedSuccess 且同轮正文 complete", () => {
    const rows = [
      { rowId: 1, turnId: "t0", kind: "turnHeader", state: "completedSuccess" },
      { rowId: 2, turnId: "t0", kind: "assistantText", state: "complete" },
      { rowId: 3, turnId: "t1", kind: "turnHeader", state: "completedSuccess" },
      { rowId: 4, turnId: "t1", kind: "assistantText", state: "complete", entityId: "a4" },
    ] as never[];
    expect(resolveLatestCompletedAssistantPreviewTurn(rows)).toEqual({
      turnId: "t1",
      rowId: 4,
      entityId: "a4",
    });
    const streaming = [
      ...rows.slice(0, 3),
      { rowId: 4, turnId: "t1", kind: "assistantText", state: "streaming" },
    ] as never[];
    expect(resolveLatestCompletedAssistantPreviewTurn(streaming)).toBeNull();
    const running = [
      ...rows.slice(0, 2),
      { rowId: 3, turnId: "t1", kind: "turnHeader", state: "running" },
    ] as never[];
    expect(resolveLatestCompletedAssistantPreviewTurn(running)).toBeNull();
    expect(resolveLatestCompletedAssistantPreviewTurn([])).toBeNull();
  });

  it("状态机：running 武装、完成发布 target（含 epoch 键）、再完成不再重复、禁用清目标", () => {
    const armed = advanceAssistantPreviewPptxAutoOpenGate(
      createAssistantPreviewPptxAutoOpenGateState(),
      {
        enabled: true,
        scopeKey: "s1",
        phase: "running",
        completedTurn: null,
      },
    );
    expect(armed).toEqual({ state: { scopeKey: "s1", armed: true }, target: null });

    const published = advanceAssistantPreviewPptxAutoOpenGate(armed.state, {
      enabled: true,
      scopeKey: "s1",
      logEpoch: "ep1",
      phase: "completedSuccess",
      completedTurn,
    });
    expect(published.state.armed).toBe(false);
    expect(JSON.parse(published.target!.key)).toEqual(["s1", "ep1", "t1", 12, "e12"]);

    // 未再武装的重复完成帧不发布。
    const again = advanceAssistantPreviewPptxAutoOpenGate(published.state, {
      enabled: true,
      scopeKey: "s1",
      logEpoch: "ep1",
      phase: "completedSuccess",
      completedTurn,
    });
    expect(again.target).toBeUndefined();

    const disabled = advanceAssistantPreviewPptxAutoOpenGate(armed.state, {
      enabled: false,
      scopeKey: "s1",
      phase: "completedSuccess",
      completedTurn,
    });
    expect(disabled).toEqual({ state: { scopeKey: "s1", armed: false }, target: null });
  });

  it("冷恢复直落完成态不发布；scope 切换丢弃旧武装；非完成非运行帧解除武装", () => {
    const cold = advanceAssistantPreviewPptxAutoOpenGate(
      createAssistantPreviewPptxAutoOpenGateState(),
      {
        enabled: true,
        scopeKey: "s1",
        phase: "completedSuccess",
        completedTurn,
      },
    );
    expect(cold.target).toBeUndefined();
    expect(cold.state).toEqual({ scopeKey: "s1", armed: false });

    const armed = { scopeKey: "old", armed: true };
    const switched = advanceAssistantPreviewPptxAutoOpenGate(armed, {
      enabled: true,
      scopeKey: "new",
      phase: "completedSuccess",
      completedTurn,
    });
    expect(switched.target).toBeUndefined();
    expect(switched.state.scopeKey).toBe("new");

    const errored = advanceAssistantPreviewPptxAutoOpenGate(armed, {
      enabled: true,
      scopeKey: "old",
      phase: "error",
      completedTurn,
    });
    expect(errored).toEqual({ state: { scopeKey: "old", armed: false }, target: null });
  });
});

describe("conversationStatusPanelModel", () => {
  const gitSummary = (over: Record<string, unknown> = {}) =>
    ({ isGitAvailable: true, isRepository: true, ...over }) as never;

  it("git：仅仓库且有行级变化时出现，office 模式恒无", () => {
    const dirty = buildConversationStatusPanelModel({
      gitSummary: gitSummary(),
      gitWorktreeChangeSummary: { added: 2, removed: 1 },
    });
    expect(dirty.git).toEqual({ added: 2, removed: 1 });
    expect(dirty.hasContent).toBe(true);
    expect(
      buildConversationStatusPanelModel({
        gitSummary: gitSummary(),
        gitWorktreeChangeSummary: { added: 0, removed: 0 },
      }).git,
    ).toBeNull();
    expect(
      buildConversationStatusPanelModel({
        isOfficeMode: true,
        gitSummary: gitSummary(),
        gitWorktreeChangeSummary: { added: 5, removed: 0 },
      }).git,
    ).toBeNull();
    expect(
      buildConversationStatusPanelModel({
        gitSummary: gitSummary({ isRepository: false }),
        gitWorktreeChangeSummary: { added: 5, removed: 0 },
      }).git,
    ).toBeNull();
  });

  it("plan 保留快照序并计数完成；空 plan 为 null；goal 直通", () => {
    const items = [
      { id: "1", status: "completed" },
      { id: "2", status: "inProgress" },
      { id: "3", status: "completed" },
    ] as never;
    const model = buildConversationStatusPanelModel({
      plan: { items, updatedAt: 1 } as never,
      goal: { objective: "g" } as never,
    });
    expect(model.plan).toMatchObject({ completedCount: 2, totalCount: 3 });
    expect(model.plan!.items.map((i) => (i as { id: string }).id)).toEqual(["1", "2", "3"]);
    expect(
      buildConversationStatusPanelModel({ plan: { items: [], updatedAt: 1 } as never }).plan,
    ).toBeNull();
    expect(buildConversationStatusPanelModel({}).hasContent).toBe(false);
  });

  const wfRun = (over: Record<string, unknown> = {}) =>
    ({
      runId: "run-1",
      toolCallId: "call-1",
      status: "running",
      usage: {},
      actors: [{}, {}],
      nodes: [{ phase: "settled" }, { phase: "running" }, { phase: "queued" }],
      ...over,
    }) as never;
  const wfWork = (over: Record<string, unknown> = {}) =>
    ({
      kind: "workflow",
      workId: "run-1",
      status: "running",
      title: "My WF",
      startedAt: 1000,
      ...over,
    }) as never;

  it("workflow 分区联接：静态字段随 work 任意状态、workId/cancellable 仅 work running 时给", () => {
    const joined = buildConversationStatusPanelModel({
      workflowRuns: [wfRun()],
      backgroundWorks: [wfWork({ cancellable: false })],
    });
    expect(joined.runningWorkflowRuns).toHaveLength(1);
    expect(joined.runningWorkflowRuns[0]).toMatchObject({
      runId: "run-1",
      title: "My WF",
      startedAt: 1000,
      workId: "run-1",
      cancellable: false,
      nodesSettled: 1,
      nodesTotal: 3,
    });
    expect(joined.runningWorkflowRuns[0]).not.toHaveProperty("agents");
    // workflow work 不混入 bash 分区。
    expect(joined.runningBashWorks).toEqual([]);

    const endedWork = buildConversationStatusPanelModel({
      workflowRuns: [wfRun()],
      backgroundWorks: [wfWork({ status: "completed" })],
    });
    expect(endedWork.runningWorkflowRuns[0]).toMatchObject({ title: "My WF", startedAt: 1000 });
    expect(endedWork.runningWorkflowRuns[0]!.workId).toBeUndefined();
    expect(endedWork.runningWorkflowRuns[0]!.cancellable).toBeUndefined();
  });

  it("run/work 单侧缺席：run 无 work 成无题名行；running work 无 run 追加降级行；终态 run 不入面板", () => {
    const model = buildConversationStatusPanelModel({
      workflowRuns: [wfRun({ runId: "r-done", status: "completed" }), wfRun({ runId: "r-live" })],
      backgroundWorks: [
        wfWork({ workId: "orphan", title: "Orphan", startedAt: 5 }),
        wfWork({ workId: "dead", status: "completed" }),
      ],
    });
    expect(model.runningWorkflowRuns.map((r) => r.runId)).toEqual(["r-live", "orphan"]);
    expect(model.runningWorkflowRuns[0]!.title).toBeUndefined();
    expect(model.runningWorkflowRuns[1]).toMatchObject({
      workId: "orphan",
      title: "Orphan",
      cancellable: true,
    });
    expect(model.runningWorkflowRuns[1]!.status).toBeUndefined();
  });

  it("bash 仅收 running；subagent 投影直通", () => {
    const model = buildConversationStatusPanelModel({
      backgroundWorks: [
        { kind: "bash", workId: "b1", status: "running" },
        { kind: "bash", workId: "b2", status: "completed" },
        { kind: "subagent", workId: "s1", status: "running" },
      ] as never,
      runningSubagents: [{ childSessionId: "c1" }] as never,
    });
    expect(model.runningBashWorks.map((w) => w.workId)).toEqual(["b1"]);
    expect(model.runningSubagentWorks).toHaveLength(1);
  });

  it("workflowRunWords 三态与并行阶段、openTarget 与 sole 直达", () => {
    const row = (over: Record<string, unknown> = {}) =>
      ({
        runId: "r1",
        toolCallId: "tc1",
        title: "WF",
        nodesSettled: 2,
        nodesTotal: 5,
        phases: [],
        ...over,
      }) as never;
    expect(workflowRunWords(row({ status: undefined }))).toBeNull();
    expect(workflowRunWords(row({ status: "pending" }))).toEqual({
      kind: "status",
      status: "pending",
    });
    expect(workflowRunWords(row({ status: "running" }))).toEqual({
      kind: "steps",
      done: 2,
      total: 5,
    });
    expect(
      workflowRunWords(
        row({
          status: "running",
          phases: [
            { name: "A", status: "running" },
            { name: "B", status: "running" },
            { name: "C", status: "completed" },
          ],
        }),
      ),
    ).toEqual({ kind: "phases", text: "A ∥ B" });
    expect(
      workflowRunWords(
        row({ status: "running", phases: [{ name: "A", status: "running" }], currentPhase: "A" }),
      ),
    ).toEqual({ kind: "phases", text: "A" });
    expect(
      workflowRunWords(row({ status: "running", phases: [{ name: "A", status: "running" }] })),
    ).toEqual({
      kind: "status",
      status: "running",
    });

    expect(workflowRunOpenTarget(row() as never)).toEqual({
      runId: "r1",
      toolCallId: "tc1",
      workflowName: "WF",
    });
    expect(workflowRunOpenTarget(row({ title: "r1" }) as never)).toEqual({
      runId: "r1",
      toolCallId: "tc1",
    });
    expect(workflowRunOpenTarget(row({ toolCallId: undefined }) as never)).toBeNull();

    const sole = (over: Record<string, unknown> = {}) =>
      resolveSoleRunningWorkflowRunTarget({
        runningBashWorks: [],
        runningSubagentWorks: [],
        runningWorkflowRuns: [row()],
        ...over,
      } as never);
    expect(sole()).toEqual({ runId: "r1", toolCallId: "tc1", workflowName: "WF" });
    expect(sole({ runningBashWorks: [{}] })).toBeNull();
    expect(sole({ runningSubagentWorks: [{}] })).toBeNull();
    expect(sole({ runningWorkflowRuns: [row(), row()] })).toBeNull();
    expect(sole({ runningWorkflowRuns: [row({ toolCallId: undefined })] })).toBeNull();
  });
});
