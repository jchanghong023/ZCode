// @vitest-environment jsdom
import { beforeAll, expect, it, vi } from "bun:test";
import type {
  ConversationRow,
  TurnHeaderRow,
  WorkflowNotificationMeta,
} from "../../../packages/shared/src/zcode-protocol-v4/index.js";
import type { WorkflowRunCardSummary } from "../../../packages/ui/src/ToolCallBlocks/shared.js";
import { ConversationTurnGroup } from "../../../packages/ui/src/v4/ConversationTurnGroup.js";
import { createConversationTurnRenderUnitsSelector } from "../../../packages/ui/src/v4/conversationTurnRenderUnits.js";
import {
  buttonByLabel,
  click,
  header,
  makeContext,
  renderWith,
  stubMatchMedia,
  stubResizeObserver,
  subagent,
  text,
  tool,
  user,
  wrap,
} from "../ui-rows/helpers.js";

beforeAll(() => {
  stubMatchMedia();
  stubResizeObserver();
});

function turn(rows: ConversationRow[]) {
  const select = createConversationTurnRenderUnitsSelector();
  const { tail } = select({ history: [], tail: rows }, { nowMs: 5000 });
  expect(tail).toHaveLength(1);
  return tail[0]!;
}

it("promotes only surviving automation results after the reply finishes, in the correct tabs", async () => {
  const onOpenAutomationsMain = vi.fn();
  const context = makeContext({ onOpenAutomationsMain });
  const rows = [
    user(),
    tool({
      rowId: 3,
      toolName: "CronCreate",
      output: { text: '{"automationId":"daily","title":"旧日报"}' },
    }),
    tool({
      rowId: 4,
      toolName: "CronUpdate",
      output: { text: '{"automationId":"daily","title":"新日报"}' },
    }),
    tool({
      rowId: 5,
      toolName: "CronCreate",
      output: { text: '{"automationId":"obsolete","title":"已撤销提醒"}' },
    }),
    tool({
      rowId: 6,
      toolName: "Cron_Delete",
      output: { text: "not JSON" },
      input: [],
      inputText: '{"id":" obsolete "}',
    }),
    tool({ rowId: 7, toolName: "CronDelete", output: { text: '{"id":" "}' } }),
    tool({ rowId: 8, toolName: "CronDelete", status: "error", input: { id: "daily" } }),
    tool({ rowId: 9, toolName: "CronCreate", output: { text: '{"automationId":"empty"}' } }),
    tool({
      rowId: 10,
      toolName: "OffPeakCreate",
      output: { text: '{"offPeakTaskId":"index","title":"旧索引任务","queuePosition":9}' },
    }),
    tool({
      rowId: 11,
      toolName: "OffPeakCreate",
      output: { text: '{"task":{"offPeakTaskId":"index","title":"重建索引","queuePosition":2}}' },
    }),
    tool({
      rowId: 12,
      toolName: "OffPeakCreate",
      output: { text: '{"title":"没有生成任务编号"}' },
    }),
    tool({
      rowId: 13,
      toolName: "OffPeakCreate",
      status: "error",
      output: { text: '{"offPeakTaskId":"failed","title":"没有入队"}' },
    }),
  ];
  const answer = text({ rowId: 14, text: "已经更新日程与闲时队列。" });
  const { container, rerender } = renderWith(
    <ConversationTurnGroup
      context={context}
      unit={turn([header({ state: "running" }), ...rows, { ...answer, state: "streaming" }])}
    />,
  );
  const cronSelector = '[data-testid="cron-create-card"]';
  const idleSelector = '[data-testid="offpeak-create-card"]';
  expect(container.querySelector(`${cronSelector}, ${idleSelector}`)).toBeNull();

  rerender(
    wrap(<ConversationTurnGroup context={context} unit={turn([header(), ...rows, answer])} />),
  );
  const cronCards = container.querySelectorAll(cronSelector);
  const idleCards = container.querySelectorAll(idleSelector);
  expect([...cronCards].map((card) => card.textContent)).toEqual([
    expect.stringContaining("新日报"),
  ]);
  expect([...idleCards].map((card) => card.textContent)).toEqual([
    expect.stringContaining("重建索引"),
  ]);
  expect(idleCards[0]?.textContent).toContain("排队第 2 位");
  const answerRow = container.querySelector('[data-row-id="14"]')!;
  expect(answerRow.textContent).toContain(answer.text);
  expect(answerRow.compareDocumentPosition(cronCards[0]!)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  expect(answerRow.compareDocumentPosition(idleCards[0]!)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  await click(cronCards[0]!.querySelector("button")!);
  await click(idleCards[0]!.querySelector("button")!);
  expect(onOpenAutomationsMain.mock.calls).toEqual([["daily"], ["index", "idle"]]);
});

it("groups waits across intervening tools and closes the active count once the last wait settles", async () => {
  const context = makeContext();
  const wait1 = tool({ rowId: 3, toolName: "Wait" });
  const wait2 = tool({ rowId: 5, toolName: "Wait", status: "running" });
  const read = tool({ rowId: 4, input: { file_path: "/workspace/audit.txt" } });
  const { container, rerender } = renderWith(
    <ConversationTurnGroup
      context={context}
      unit={turn([header({ state: "running" }), user(), wait1, read, wait2])}
    />,
  );
  const waiting = container.querySelector('[role="button"][aria-label="等待中 · 第 2 次"]');
  expect(waiting?.getAttribute("aria-expanded")).toBe("false");
  await click(waiting!);
  const group = waiting?.parentElement;
  expect(group?.querySelector('[data-row-id="3"]')).not.toBeNull();
  expect(group?.querySelector('[data-row-id="5"]')).not.toBeNull();
  expect(group?.querySelector('[data-row-id="4"]')).toBeNull();

  rerender(
    wrap(
      <ConversationTurnGroup
        context={context}
        unit={turn([
          header({ state: "running" }),
          user(),
          wait1,
          read,
          { ...wait2, status: "success" },
        ])}
      />,
    ),
  );
  const settled = container.querySelector('[role="button"][aria-label="已等待 2 次"]');
  expect(settled?.getAttribute("aria-expanded")).toBe("true");
});

it("counts actual child outcomes separately from delegations without a returned child and opens the correct session", async () => {
  const onOpenSubagentSession = vi.fn();
  const parent = tool({ rowId: 3, toolName: "Task", toolCallId: "paired", status: "running" });
  const { container } = renderWith(
    <ConversationTurnGroup
      context={makeContext({
        rootSessionId: "root-session",
        onOpenSubagentSession,
      })}
      unit={turn([
        header({ state: "running" }),
        user(),
        parent,
        subagent({
          rowId: 4,
          parentToolCallId: "paired",
          status: "failed",
          agentId: "审计员",
          childSessionId: "audit-session",
          summaryText: "审计输入缺少字段",
        }),
        subagent({
          rowId: 5,
          parentToolCallId: "paired",
          status: "running",
          agentId: "索引员",
          summaryText: "正在重建索引",
        }),
        subagent({ rowId: 6, parentToolCallId: "paired", status: "cancelled", agentId: "采集员" }),
        subagent({ rowId: 7, parentToolCallId: "paired", status: "success", agentId: "分类员" }),
        subagent({ rowId: 8, parentToolCallId: "paired", status: "unknown", agentId: "归档员" }),
        tool({ rowId: 9, toolName: "Task", toolCallId: "unpaired", status: "running" }),
      ])}
    />,
  );
  const trigger = container.querySelector('[role="button"][aria-label^="5 个子代理"]');
  expect(trigger?.getAttribute("aria-label")).toBe(
    "5 个子代理 · 1 个失败 · 1 个已停止 · 1 个执行中 · 1 个已完成 · 1 个状态未知 · 1 次委派未返回子代理信息",
  );
  expect(container.textContent).not.toContain("审计输入缺少字段");
  await click(trigger!);
  const paired = container.querySelector('[data-row-id="3"]');
  expect(paired?.textContent).toContain("审计输入缺少字段");
  expect(paired?.textContent).toContain("正在重建索引");
  expect(container.querySelector('[data-row-id="9"]')).not.toBeNull();
  await click(paired!.querySelector('[data-testid="v4-subagent-open-side-pane-audit-session"]')!);
  expect(onOpenSubagentSession).toHaveBeenCalledExactlyOnceWith({
    rootSessionId: "root-session",
    parentSessionId: "session-1",
    childSessionId: "audit-session",
    title: "审计员",
    subagentType: "general",
  });
});

it("offers one file entry for repeated edits and opens its patch without expanding the work group", async () => {
  const onOpenCodeViewer = vi.fn();
  const { container } = renderWith(
    <ConversationTurnGroup
      context={makeContext({ onOpenCodeViewer })}
      unit={turn([
        header(),
        user(),
        tool({
          rowId: 3,
          toolName: "Edit",
          input: {
            file_path: "/workspace/config.ts",
            old_string: "oldValue",
            new_string: "firstValue",
          },
        }),
        tool({
          rowId: 4,
          toolName: "Edit",
          input: {
            file_path: "/workspace/config.ts",
            old_string: "firstValue",
            new_string: "finalValue",
          },
        }),
        text({ rowId: 5, text: "已修改配置。" }),
      ])}
    />,
  );
  await click(container.querySelector('[data-testid^="chat-assistant-history-trigger"]')!);
  const summary = container.querySelector("[data-summary-group-trigger]")!;
  expect(summary.textContent).toContain("已修改");
  const files = summary.querySelectorAll("button, [role='button']");
  expect([...files].map((file) => file.textContent)).toEqual([
    expect.stringContaining("config.ts"),
  ]);
  await click(files[0]!);
  expect(onOpenCodeViewer).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      type: "patch",
      path: "/workspace/config.ts",
      title: "config.ts",
      patch: expect.stringContaining("+firstValue"),
    }),
  );
  expect(summary.getAttribute("aria-expanded")).toBe("false");
});

const workflowSummary: WorkflowRunCardSummary = {
  runId: "run-audit",
  toolCallId: "origin-create",
  status: "completed",
  nodesSettled: 2,
  nodesTotal: 2,
};
function workflowTurn(
  notification: WorkflowNotificationMeta,
  state: TurnHeaderRow["state"] = "completedSuccess",
) {
  const turnId = notification.kind === "terminal" ? notification.status : notification.kind;
  return turn([
    header({
      turnId,
      origin: "backgroundResult",
      state,
      originMeta: {
        backgroundSource: "workflow",
        workId: workflowSummary.runId,
        title: "  发布审计  ",
        workflowNotification: notification,
      },
    }),
    text({ turnId, rowId: 3, text: "已检查发布清单。" }),
  ]);
}

it("appends the completion after the assistant reply and forwards joined run and artifact identities", async () => {
  const notification: WorkflowNotificationMeta = {
    kind: "terminal",
    status: "completed",
    summary: "审计完毕",
    result: "所有检查均通过",
    artifacts: [
      { id: "report", title: "审计报告", kind: "file", version: 1, contentType: "text/html" },
    ],
  };
  const onOpenWorkflowRun = vi.fn();
  const onOpenWorkflowArtifact = vi.fn();
  const context = makeContext({
    workflowRunByRunId: new Map([[workflowSummary.runId, workflowSummary]]),
    onOpenWorkflowRun,
    onOpenWorkflowArtifact,
  });
  const { container, rerender } = renderWith(
    <ConversationTurnGroup context={context} unit={workflowTurn(notification, "running")} />,
  );
  expect(container.querySelector("[data-workflow-completion-card]")).toBeNull();

  rerender(wrap(<ConversationTurnGroup context={context} unit={workflowTurn(notification)} />));
  const completion = container.querySelector<HTMLElement>("[data-workflow-completion-card]")!;
  expect(completion.textContent).toContain("发布审计");
  expect(completion.textContent).toContain("审计报告");
  expect(container.querySelector('[data-row-id="3"]')?.compareDocumentPosition(completion)).toBe(
    Node.DOCUMENT_POSITION_FOLLOWING,
  );
  const notice = container.querySelector<HTMLElement>(
    '[data-testid^="chat-workflow-notification-row-"]',
  )!;
  await click(buttonByLabel(notice, "审计报告"));
  expect(onOpenWorkflowArtifact).toHaveBeenCalledExactlyOnceWith({
    parentSessionId: "session-1",
    runId: "run-audit",
    artifactId: "report",
    contentType: "text/html",
  });
  await click(notice.querySelector('[aria-expanded="false"]')!);
  expect(notice.textContent).toContain("所有检查均通过");
  await click(buttonByLabel(notice, "查看实例详情"));
  expect(onOpenWorkflowRun).toHaveBeenCalledExactlyOnceWith({
    parentSessionId: "session-1",
    runId: "run-audit",
    toolCallId: "origin-create",
    workflowName: "发布审计",
  });
});

it("preserves partial deliverables on failure without offering completion or an unjoined run link", async () => {
  const onOpenWorkflowArtifact = vi.fn();
  const onOpenWorkflowRun = vi.fn();
  const { container } = renderWith(
    <ConversationTurnGroup
      context={makeContext({ onOpenWorkflowArtifact, onOpenWorkflowRun })}
      unit={workflowTurn({
        kind: "terminal",
        status: "errored",
        summary: "审计终止",
        error: "缺少发布清单，无法完整审计",
        artifacts: [{ id: "partial", title: "部分结果", kind: "markdown", version: 1 }],
      })}
    />,
  );
  expect(container.querySelector("[data-workflow-completion-card]")).toBeNull();
  const notice = container.querySelector<HTMLElement>(
    '[data-testid^="chat-workflow-notification-row-"]',
  )!;
  expect(notice.textContent).toContain("工作流出错");
  await click(buttonByLabel(notice, "部分结果"));
  expect(onOpenWorkflowArtifact).toHaveBeenCalledExactlyOnceWith({
    parentSessionId: "session-1",
    runId: "run-audit",
    artifactId: "partial",
  });
  await click(notice.querySelector('[aria-expanded="false"]')!);
  expect(notice.textContent).toContain("缺少发布清单，无法完整审计");
  expect(notice.textContent).not.toContain("查看实例详情");
  expect(onOpenWorkflowRun).not.toHaveBeenCalled();
});

it("distinguishes a historical question, a pending question, and an answered question from the live projection", () => {
  const unit = workflowTurn({
    kind: "escalation",
    qid: "publish",
    actor: "审核员",
    question: "能否发布到生产？",
  });
  const { container, rerender } = renderWith(
    <ConversationTurnGroup unit={unit} context={makeContext()} />,
  );
  expect(container.textContent).toContain("子代理提出了问题");
  rerender(
    wrap(
      <ConversationTurnGroup
        unit={unit}
        context={makeContext({
          workflowRunPendingQuestionsByRunId: new Map([
            [workflowSummary.runId, new Set(["publish", "unrelated"])],
          ]),
        })}
      />,
    ),
  );
  expect(container.textContent).toContain("子代理正在等待回答");
  rerender(
    wrap(
      <ConversationTurnGroup
        unit={unit}
        context={makeContext({
          workflowRunPendingQuestionsByRunId: new Map([
            [workflowSummary.runId, new Set(["unrelated"])],
          ]),
        })}
      />,
    ),
  );
  expect(container.textContent).toContain("子代理的问题已回答");
  expect(container.textContent).toContain("能否发布到生产？");
  expect(container.textContent).not.toContain("子代理正在等待回答");
});
