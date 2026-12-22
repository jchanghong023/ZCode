// @vitest-environment jsdom
import { beforeAll, expect, it, vi } from "bun:test";
import type {
  ToolCallCreateWorkflowDisplay,
  WorkflowRunState,
} from "../../../packages/shared/src/zcode-protocol-v4/index.js";
import type { WorkflowRunCardSummary } from "../../../packages/ui/src/ToolCallBlocks/shared.js";
import { ConversationRowView } from "../../../packages/ui/src/v4/ConversationRowView.js";
import type { ConversationRowRenderContext } from "../../../packages/ui/src/v4/conversationRowContext.js";
import {
  click,
  makeContext,
  renderWith,
  stubMatchMedia,
  stubResizeObserver,
  tool,
  wrap,
} from "../ui-rows/helpers.js";

beforeAll(() => {
  stubMatchMedia();
  stubResizeObserver();
});

const summary: WorkflowRunCardSummary = {
  runId: "research-run",
  toolCallId: "launch-call",
  status: "running",
  nodesSettled: 3,
  nodesTotal: 9,
  agents: 7,
};
const run: WorkflowRunState = {
  runId: summary.runId,
  toolCallId: "launch-call",
  status: "running",
  actors: [],
  nodes: [],
  usage: { spentTokens: 0, nodesUsed: 0 },
  concurrencyCeiling: 6,
  lastEventSequence: 1,
};
const fillDisplay: ToolCallCreateWorkflowDisplay = {
  kind: "create_workflow",
  ok: true,
  errorCount: 0,
  diagnostics: [],
  fill: { siteId: "hole-review", name: "补充审阅" },
  causalityGraph: {
    steps: [
      { id: "ask-1", kind: "ask", label: "检查", lane: "reviewer", fill: "hole-review" },
      { id: "ask-2", kind: "ask", label: "复核", lane: "reviewer", fill: "hole-review" },
      { id: "nested", kind: "hole", label: "下一处留白", lane: "main", fill: "hole-review" },
      { id: "ask-3", kind: "ask", label: "调研", lane: "researcher", fill: "hole-prior" },
    ],
    lanes: [{ id: "reviewer" }, { id: "main" }, { id: "researcher" }],
    participants: [],
    handoffs: [],
    phases: [
      { id: "review", fill: "hole-review" },
      { id: "prior", fill: "hole-prior" },
    ],
    phaseEdges: [],
    exits: [],
  },
};

it("shows only the phases and distinct agents added by the successful fill and opens the original run", async () => {
  const onOpenWorkflowRun = vi.fn();
  const workflowRunByRunId = new Map([[summary.runId, summary]]);
  const row = tool({
    toolName: "FillWorkflowHole",
    toolCallId: "fill-call",
    input: { run_id: summary.runId, hole_id: "hole-review" },
    display: fillDisplay,
  });
  const view = (sessionId: string | null) => (
    <ConversationRowView
      row={row}
      context={makeContext({
        sessionId,
        workflowRunByRunId,
        onOpenWorkflowRun,
      })}
    />
  );
  const { container, rerender } = renderWith(view("session-1"));
  expect(container.textContent).toContain("留白已补全");
  expect(container.querySelector('[data-testid="workflow-summary-hole-name"]')?.textContent).toBe(
    "补充审阅",
  );
  expect(container.querySelector('[data-testid="workflow-summary-hole-phases"]')?.textContent).toBe(
    "1 个阶段",
  );
  expect(container.querySelector('[data-testid="workflow-summary-agents"]')?.textContent).toBe(
    "1 个子代理",
  );
  await click(container.querySelector('[aria-label="查看实例详情"]')!);
  expect(onOpenWorkflowRun).toHaveBeenCalledExactlyOnceWith({
    parentSessionId: "session-1",
    toolCallId: "launch-call",
    runId: "research-run",
  });

  rerender(wrap(view(null)));
  expect(container.textContent).toContain("补充审阅");
  expect(container.querySelector('[aria-label="查看实例详情"]')).toBeNull();
});

it("keeps a failed fill in compiler feedback even when its target run exists", async () => {
  const row = tool({
    toolName: "FillWorkflowHole",
    toolCallId: "failed-fill",
    status: "error",
    input: { run_id: summary.runId, hole_id: "hole-review" },
    error: { code: "compile_failed", message: "脚本未通过校验" },
    display: {
      kind: "create_workflow",
      ok: false,
      errorCount: 1,
      fill: fillDisplay.fill!,
      diagnostics: [{ line: 4, column: 9, code: 2322, message: "审阅结果必须是字符串" }],
    },
  });
  const { container } = renderWith(
    <ConversationRowView
      row={row}
      context={makeContext({
        workflowRunByRunId: new Map([[summary.runId, summary]]),
        onOpenWorkflowRun: vi.fn(),
      })}
    />,
  );
  expect(container.textContent).toContain("1 处待修正");
  expect(container.textContent).toContain("未运行");
  await click(container.querySelector('[aria-expanded="false"]')!);
  expect(container.textContent).toContain("审阅结果必须是字符串");
  expect(container.textContent).not.toContain("留白已补全");
  expect(container.querySelector('[aria-label="查看实例详情"]')).toBeNull();
});

it("describes an in-place amendment against the projected default, not as a new run", async () => {
  const onOpenWorkflowRun = vi.fn();
  const row = tool({
    toolName: "AmendWorkflow",
    toolCallId: "tune-call",
    input: { run_id: summary.runId, max_concurrency: 6 },
    output: { text: "已更新工作流并发" },
  });
  const view = (ctx: ConversationRowRenderContext) => (
    <ConversationRowView row={row} context={ctx} />
  );
  const { container, rerender } = renderWith(
    view(
      makeContext({
        workflowRunByRunId: new Map([[summary.runId, { ...summary, run }]]),
        onOpenWorkflowRun,
      }),
    ),
  );
  expect(container.textContent).toContain("上限恢复为默认");
  expect(container.querySelector('[data-testid="workflow-tool-summary"]')).toBeNull();
  await click(container.querySelector('button[data-testid="workflow-retune-row"]')!);
  expect(onOpenWorkflowRun).toHaveBeenCalledExactlyOnceWith({
    parentSessionId: "session-1",
    toolCallId: "launch-call",
    runId: "research-run",
  });

  rerender(wrap(view(makeContext())));
  expect(container.textContent).toContain("最多 6 个同时运行");
  expect(container.querySelector('button[data-testid="workflow-retune-row"]')).toBeNull();
});

it("opens the replacement instance for a compiled amendment, not the predecessor named in the input", async () => {
  const onOpenWorkflowRun = vi.fn();
  const row = tool({
    toolName: "AmendWorkflow",
    toolCallId: "amend-call",
    input: { run_id: summary.runId, max_concurrency: 6, name: "修订后的审阅" },
    display: { kind: "create_workflow", ok: true, errorCount: 0, diagnostics: [] },
  });
  const { container } = renderWith(
    <ConversationRowView
      row={row}
      context={makeContext({
        workflowRunByToolCallId: new Map([
          [row.toolCallId, { ...summary, runId: "replacement-run", toolCallId: row.toolCallId }],
        ]),
        onOpenWorkflowRun,
      })}
    />,
  );
  expect(container.textContent).toContain("工作流已调整");
  expect(container.textContent).not.toContain("上限恢复为默认");
  await click(container.querySelector('[aria-label="查看实例详情"]')!);
  expect(onOpenWorkflowRun).toHaveBeenCalledExactlyOnceWith({
    parentSessionId: "session-1",
    toolCallId: "amend-call",
    runId: "replacement-run",
    workflowName: "修订后的审阅",
  });
});

it("links a resumed tool card when its run arrives and navigates using the original launch identity", async () => {
  const onOpenWorkflowRun = vi.fn();
  const row = tool({
    toolName: "ResumeWorkflowRun",
    toolCallId: "resume-call",
    display: {
      kind: "resume_workflow_run",
      runId: summary.runId,
    },
  });
  const view = (workflowRunByRunId?: ReadonlyMap<string, WorkflowRunCardSummary>) => (
    <ConversationRowView
      row={row}
      context={makeContext({ onOpenWorkflowRun, workflowRunByRunId })}
    />
  );
  const { container, rerender } = renderWith(view());
  expect(container.textContent).toContain("后台运行中");
  expect(container.querySelector('[aria-label="查看实例详情"]')).toBeNull();
  rerender(wrap(view(new Map([[summary.runId, summary]]))));
  const opener = container.querySelector('[role="button"][aria-label="工作流实例已恢复"]');
  expect(opener).not.toBeNull();
  await click(opener!);
  expect(onOpenWorkflowRun).toHaveBeenCalledExactlyOnceWith({
    parentSessionId: "session-1",
    toolCallId: "launch-call",
    runId: "research-run",
  });
});
