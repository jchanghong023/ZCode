// @vitest-environment jsdom
import { expect, it, vi } from "bun:test";
import { CreateWorkflowToolCallBlock } from "../../../packages/ui/src/ToolCallBlocks/renderers/create-workflow.js";
import {
  buttonByLabel,
  click,
  expand,
  makeNode,
  renderToolNode,
  textOf,
  toggleButton,
} from "../ui-tool-views/fixtures.js";
import {
  createDisplay,
  makeGraph,
  makeRunState,
  makeSummary,
  rawWithDisplay,
  renderRenderer,
} from "../ui-workflow-tools/harness.js";

it("distinguishes a pending background launch, a launched worker without output, and a received result", async () => {
  const node = makeNode({
    toolName: "Agent",
    status: "pending",
    input: {
      subagent_type: "reviewer",
      prompt: "Check the release checklist",
      run_in_background: true,
    },
  });
  const { container, update } = renderToolNode(node);
  await expand(container);
  expect(textOf(container)).toContain("启动中");
  expect(textOf(container)).not.toContain("输出文件");

  update({ ...node, toolCall: { ...node.toolCall, status: "in_progress" } });
  expect(textOf(container)).toContain("已启动");
  expect(textOf(container)).toContain("后台运行中，等待输出");
  expect(textOf(container)).not.toContain("正在同步输出");

  update({
    ...node,
    toolCall: {
      ...node.toolCall,
      status: "completed",
      output: "obsolete launch receipt",
      raw: { _meta: { zcode: { taskNotification: { result: "Checklist approved" } } } },
    },
  });
  expect(toggleButton(container).getAttribute("aria-expanded")).toBe("false");
  await expand(container);
  expect(textOf(container)).toContain("Checklist approved");
  expect(textOf(container)).toContain("已收到子代理结果");
  expect(textOf(container)).not.toContain("obsolete launch receipt");
});

it("does not count a background launch failure or its stale output as successful delivery", async () => {
  const { container } = renderToolNode(
    makeNode({
      toolName: "Agent",
      status: "failed",
      error: "Worker could not start",
      input: { prompt: "Check report headers", run_in_background: true },
      output: "Superseded agent response",
    }),
  );
  await expand(container);
  expect(textOf(container)).toContain("启动失败");
  expect(textOf(container)).not.toContain("Superseded agent response");
  expect(textOf(container)).not.toContain("已启动");
  expect(textOf(container)).not.toContain("等待子代理结果");
  await click(buttonByLabel(container, "查看失败原因"));
  expect(textOf(container)).toContain("Worker could not start");
});

it("keeps resume reachable for an unnamed archived workflow without passing a fabricated name", async () => {
  const onResume = vi.fn();
  const onOpen = vi.fn();
  const { container } = renderRenderer(
    CreateWorkflowToolCallBlock,
    {
      toolName: "CreateWorkflow",
      raw: rawWithDisplay(createDisplay()),
    },
    {
      workflowRun: makeSummary(makeRunState({ status: "errored", resumable: true })),
      onResumeWorkflowRun: onResume,
      onOpenWorkflowRun: onOpen,
    },
  );
  const toggle = container.querySelector('[data-testid="workflow-card-toggle"]');
  if (!toggle) throw new Error("Missing workflow card toggle");
  await click(toggle);
  expect(container.querySelector('[data-testid="workflow-card-body"]')).toBeNull();
  await click(buttonByLabel(container, "恢复运行"));
  expect(onResume).toHaveBeenCalledExactlyOnceWith({});
  expect(onOpen).not.toHaveBeenCalled();
});

it("opens a planned workflow actor by slot when no agent session has started yet", async () => {
  const onOpenWorkflowActor = vi.fn();
  const onOpenWorkflowWorkspace = vi.fn();
  const graph = makeGraph({
    phases: [{ id: "review", name: "Review" }],
    steps: [
      { id: "review-ask", kind: "ask", label: "Proofread", lane: "proof-reader", phase: "review" },
      {
        id: "review-read",
        kind: "world-read",
        label: "Read draft",
        lane: "workspace",
        phase: "review",
      },
    ],
    lanes: [{ id: "proof-reader", name: "Proof Reader" }, { id: "workspace" }],
    participants: [
      { id: "reviewer", phase: "review", lane: "proof-reader", steps: ["review-ask"] },
      { id: "draft-file", phase: "review", lane: "workspace", steps: ["review-read"] },
    ],
    handoffs: [],
  });
  const { container } = renderRenderer(
    CreateWorkflowToolCallBlock,
    {
      toolName: "CreateWorkflow",
      raw: rawWithDisplay(createDisplay({ causalityGraph: graph })),
    },
    {
      workflowRun: makeSummary(
        makeRunState({ actors: [], nodes: [], phases: [], currentPhase: undefined }),
      ),
      onOpenWorkflowActor,
      onOpenWorkflowWorkspace,
      canToggle: false,
    },
  );

  expect(container.querySelector('[data-testid="workflow-card-toggle"]')).toBeNull();
  await click(buttonByLabel(container, "打开 Proof Reader 的会话记录"));
  expect(onOpenWorkflowActor).toHaveBeenCalledExactlyOnceWith({
    runId: "run-1",
    siteId: "proof-reader",
    ordinal: 1,
    actorName: "Proof Reader",
  });
  expect(onOpenWorkflowWorkspace).not.toHaveBeenCalled();
  await click(buttonByLabel(container, "打开 Review 处的脚本步骤"));
  expect(onOpenWorkflowWorkspace).toHaveBeenCalledExactlyOnceWith({ phaseId: "review" });
  expect(onOpenWorkflowActor).toHaveBeenCalledTimes(1);
});
