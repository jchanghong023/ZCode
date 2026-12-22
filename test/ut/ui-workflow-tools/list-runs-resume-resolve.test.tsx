// @vitest-environment jsdom
import { act } from "react";
import { describe, expect, it, vi } from "bun:test";
import { Workflow } from "lucide-react";
import type { ToolCallListWorkflowRunsDisplay } from "../../../packages/shared/src/zcode-protocol-v4/index.js";
import { ListWorkflowRunsToolCallBlock } from "../../../packages/ui/src/ToolCallBlocks/renderers/list-workflow-runs.js";
import { ResumeWorkflowRunToolCallBlock } from "../../../packages/ui/src/ToolCallBlocks/renderers/resume-workflow-run.js";
import { ResolveWorkflowQuestionToolCallBlock } from "../../../packages/ui/src/ToolCallBlocks/renderers/resolve-workflow-question.js";
import { WorkflowRunCompactCard } from "../../../packages/ui/src/ToolCallBlocks/renderers/workflow-run-compact-card.js";
import {
  buttonByText,
  byTestId,
  click,
  keyDown,
  listRunRow,
  makeContext,
  makeRunState,
  makeSummary,
  makeToolCall,
  rawWithDisplay,
  renderRenderer,
  renderWrapped,
  text,
  wrap,
} from "./harness.js";

function listDisplay(
  patch: Partial<ToolCallListWorkflowRunsDisplay> = {},
): ToolCallListWorkflowRunsDisplay {
  return { kind: "list_workflow_runs", runs: [listRunRow()], ...patch };
}

describe("ListWorkflowRuns 卡", () => {
  it("运行中且无 display：种类词在跑，折叠行留空（不把「没读到」说成「没有」）", () => {
    const { container } = renderRenderer(
      ListWorkflowRunsToolCallBlock,
      { toolName: "ListWorkflowRuns", status: "in_progress" },
      { isRunning: true, forceOpen: true },
    );
    expect(text(container)).toContain("正在列出工作流实例");
    expect(text(container)).not.toContain("还没有工作流实例");
    expect(container.querySelector("[data-workflow-run-list]")).toBeNull();
  });

  it("真空列表折叠行说「还没有工作流实例」，且没有可展开的空面板", () => {
    const { container } = renderRenderer(ListWorkflowRunsToolCallBlock, {
      toolName: "ListWorkflowRuns",
      raw: rawWithDisplay(listDisplay({ runs: [] })),
    });
    expect(text(container)).toContain("工作流实例");
    expect(text(container)).toContain("还没有工作流实例");
    expect(container.querySelector('[aria-label="展开工具详情"]')).toBeNull();
  });

  it("逐行：状态点词、stopReason、本会话签、可能已中断、时间与 tokens；截断明说", () => {
    const { container } = renderRenderer(
      ListWorkflowRunsToolCallBlock,
      {
        toolName: "ListWorkflowRuns",
        raw: rawWithDisplay(
          listDisplay({
            truncated: true,
            runs: [
              listRunRow({
                runId: "run-own",
                label: "我的夜跑",
                status: "stopped",
                stopReason: "user",
                ownedByThisSession: true,
                possiblyInterrupted: true,
                spentTokens: 5300,
              }),
              listRunRow({
                runId: "run-other",
                label: "别人的",
                status: "completed",
                spentTokens: 800,
              }),
            ],
          }),
        ),
      },
      { forceOpen: true },
    );
    const body = text(container);
    expect(body).toContain("2 个实例");
    const own = container.querySelector('[data-workflow-run-row="run-own"]');
    expect(own?.getAttribute("data-workflow-run-row-status")).toBe("stopped");
    expect(own?.textContent).toContain("已停止");
    expect(own?.textContent).toContain("你停止的");
    expect(own?.textContent).toContain("我的夜跑");
    expect(own?.querySelector('[title="run-own"]')).not.toBeNull();
    expect(own?.textContent).toContain("本会话");
    expect(own?.textContent).toContain("可能已中断");
    expect(own?.textContent).toContain("5.3k");
    // 时间是 locale 短时间戳（月/日）：形状不断言具体时刻。
    expect(own?.textContent).toMatch(/\d{2}月\d{2}日|\d{2}\/\d{2}/);
    const other = container.querySelector('[data-workflow-run-row="run-other"]');
    expect(other?.textContent).toContain("已完成");
    expect(other?.textContent).toContain("800");
    expect(other?.textContent).not.toContain("本会话");
    expect(body).toContain("只显示最近的实例");
  });

  it("单实例用单数计数词（同一句文案但走 countOne 通道，结果一致）", () => {
    const { container } = renderRenderer(ListWorkflowRunsToolCallBlock, {
      toolName: "ListWorkflowRuns",
      raw: rawWithDisplay(listDisplay()),
    });
    expect(text(container)).toContain("1 个实例");
  });

  it("无 display 时纯文本兜底上屏；失败时状态词取宿主且正文保留", () => {
    const fallback = renderRenderer(
      ListWorkflowRunsToolCallBlock,
      { toolName: "ListWorkflowRuns", output: "实例列表文本兜底" },
      { forceOpen: true },
    );
    expect(text(fallback.container)).toContain("实例列表文本兜底");
    expect(text(fallback.container)).not.toContain("还没有工作流实例");

    const failed = renderRenderer(
      ListWorkflowRunsToolCallBlock,
      { toolName: "ListWorkflowRuns", status: "failed", output: "列表查询失败正文" },
      { forceOpen: true, statusLabel: "查询失败" },
    );
    expect(text(failed.container)).toContain("查询失败");
    expect(text(failed.container)).toContain("列表查询失败正文");
  });

  it("rerender：运行中 → 载荷到达，种类词与计数切换（同一 toolId）", () => {
    const runningCall = makeToolCall({
      toolId: "wf-list-runs-rerender",
      toolName: "ListWorkflowRuns",
      status: "in_progress",
    });
    const { container, rerender } = renderWrapped(
      <ListWorkflowRunsToolCallBlock {...makeContext(runningCall, { isRunning: true })} />,
    );
    expect(text(container)).toContain("正在列出工作流实例");

    const doneCall = makeToolCall({
      toolId: "wf-list-runs-rerender",
      toolName: "ListWorkflowRuns",
      raw: rawWithDisplay(listDisplay()),
    });
    rerender(wrap(<ListWorkflowRunsToolCallBlock {...makeContext(doneCall)} />));
    expect(text(container)).toContain("1 个实例");
    expect(text(container)).not.toContain("正在列出工作流实例");
  });
});

const resumeDisplay = { kind: "resume_workflow_run", runId: "run-77" };

describe("ResumeWorkflowRun 卡（未联接）", () => {
  it("有 display：runId 在折叠行、「后台运行中」状态词在旁，展开是本地化续跑说明", () => {
    const { container } = renderRenderer(
      ResumeWorkflowRunToolCallBlock,
      { toolName: "ResumeWorkflowRun", raw: rawWithDisplay(resumeDisplay) },
      { forceOpen: true },
    );
    const body = text(container);
    expect(body).toContain("工作流实例已恢复");
    expect(body).toContain("run-77");
    expect(body).toContain("后台运行中");
    expect(body).toContain("实例以同一 ID 继续");
    expect(container.querySelector('[title="run-77"]')).not.toBeNull();
  });

  it("运行中种类词是「正在恢复」；kindLabelOverride 压过内部词", () => {
    const running = renderRenderer(
      ResumeWorkflowRunToolCallBlock,
      { toolName: "ResumeWorkflowRun", status: "in_progress", raw: rawWithDisplay(resumeDisplay) },
      { isRunning: true },
    );
    expect(text(running.container)).toContain("正在恢复工作流实例");

    const overridden = renderRenderer(
      ResumeWorkflowRunToolCallBlock,
      { toolName: "ResumeWorkflowRun", raw: rawWithDisplay(resumeDisplay) },
      { kindLabelOverride: "宿主恢复词", forceOpen: true },
    );
    expect(text(overridden.container)).toContain("宿主恢复词");
    // 状态口径仍由本卡给出，不随种类词一起被覆盖。
    expect(text(overridden.container)).toContain("后台运行中");
  });

  it("无 display 有文本输出时展开看纯文本面板而不是续跑说明", () => {
    const { container } = renderRenderer(
      ResumeWorkflowRunToolCallBlock,
      { toolName: "ResumeWorkflowRun", output: "旧会话的续跑回执" },
      { forceOpen: true },
    );
    expect(text(container)).toContain("旧会话的续跑回执");
    expect(text(container)).not.toContain("实例以同一 ID 继续");
    expect(text(container)).not.toContain("后台运行中");
  });

  it("什么都没有时不可展开；失败时走失败样式且文本仍可读", () => {
    const bare = renderRenderer(ResumeWorkflowRunToolCallBlock, {
      toolName: "ResumeWorkflowRun",
    });
    expect(text(bare.container)).toContain("工作流实例已恢复");
    expect(bare.container.querySelector('[aria-label="展开工具详情"]')).toBeNull();

    const failed = renderRenderer(
      ResumeWorkflowRunToolCallBlock,
      { toolName: "ResumeWorkflowRun", status: "failed", output: "续跑被拒绝" },
      { forceOpen: true },
    );
    expect(text(failed.container)).toContain("续跑被拒绝");
    expect(text(failed.container)).toContain("执行失败");
  });
});

describe("ResumeWorkflowRun 卡（已联接投影 → 紧凑可点卡）", () => {
  it("联接后整卡是入口：状态与步数由投影驱动，点击把空请求交给宿主打开同一 run", () => {
    const onOpen = vi.fn();
    const run = makeRunState({ status: "running" });
    const { container } = renderRenderer(
      ResumeWorkflowRunToolCallBlock,
      { toolName: "ResumeWorkflowRun", raw: rawWithDisplay(resumeDisplay) },
      { workflowRun: makeSummary(run, { runId: "run-77" }), onOpenWorkflowRun: onOpen },
    );
    const card = byTestId(container, "workflow-run-card");
    expect(card).not.toBeNull();
    expect(card?.getAttribute("data-workflow-run-id")).toBe("run-77");
    expect(card?.getAttribute("data-workflow-run-status")).toBe("running");
    expect(card?.getAttribute("role")).toBe("button");
    expect(card?.getAttribute("tabindex")).toBe("0");
    const body = text(container);
    expect(body).toContain("工作流实例已恢复");
    expect(body).toContain("run-77");
    expect(body).toContain("运行中");
    expect(body).toContain("1/2 步");
    // 紧凑卡没有 ToolLayout 的续跑说明面板。
    expect(body).not.toContain("实例以同一 ID 继续");

    click(card!);
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(onOpen).toHaveBeenCalledWith({});
  });

  it("无 display 但投影在场时主文本退回投影 runId", () => {
    const run = makeRunState({ status: "completed" });
    const { container } = renderRenderer(
      ResumeWorkflowRunToolCallBlock,
      { toolName: "ResumeWorkflowRun" },
      { workflowRun: makeSummary(run, { runId: "run-proj" }) },
    );
    expect(text(container)).toContain("已完成");
    expect(text(container)).toContain("run-proj");
  });

  it("紧凑卡下的快照补载按钮只请求完整续跑记录，不打开实例详情", async () => {
    const onOpen = vi.fn();
    const onLoad = vi.fn(async (_toolId: string) => true);
    const { container, toolCall } = renderRenderer(
      ResumeWorkflowRunToolCallBlock,
      {
        toolName: "ResumeWorkflowRun",
        raw: rawWithDisplay(resumeDisplay),
        snapshotRefs: [
          {
            field: "output",
            refId: "resume-output",
            hash: "snapshot-hash",
            fullBytes: 4_096,
            previewBytes: 120,
          },
        ],
      },
      {
        workflowRun: makeSummary(makeRunState({ runId: "run-77" })),
        onOpenWorkflowRun: onOpen,
        onLoadFullToolCallFields: onLoad,
      },
    );
    const load = buttonByText(container, "加载完整工具数据");
    await act(async () => {
      load.click();
    });
    expect(onLoad).toHaveBeenCalledExactlyOnceWith(toolCall.toolId);
    expect(onOpen).not.toHaveBeenCalled();
  });

  it("rerender：未联接 → 联接，同一行从折叠卡换成紧凑卡", () => {
    const onOpen = vi.fn();
    const call = makeToolCall({
      toolId: "wf-resume-rerender",
      toolName: "ResumeWorkflowRun",
      raw: rawWithDisplay(resumeDisplay),
    });
    const { container, rerender } = renderWrapped(
      <ResumeWorkflowRunToolCallBlock {...makeContext(call, { forceOpen: true })} />,
    );
    expect(byTestId(container, "workflow-run-card")).toBeNull();
    expect(text(container)).toContain("后台运行中");

    rerender(
      wrap(
        <ResumeWorkflowRunToolCallBlock
          {...makeContext(call, {
            workflowRun: makeSummary(makeRunState({ status: "running" }), { runId: "run-77" }),
            onOpenWorkflowRun: onOpen,
          })}
        />,
      ),
    );
    expect(byTestId(container, "workflow-run-card")).not.toBeNull();
    expect(text(container)).not.toContain("后台运行中");
  });
});

describe("WorkflowRunCompactCard 交互守卫（直接渲染）", () => {
  const summary = makeSummary(makeRunState({ status: "running" }));

  function renderCard(
    onOpen: (() => void) | undefined,
    extra?: { showIcon?: boolean; primaryTitle?: string },
  ) {
    return renderWrapped(
      <WorkflowRunCompactCard
        ariaLabel="恢复的实例"
        icon={<Workflow aria-hidden />}
        labelText="工作流实例已恢复"
        primaryText="run-9"
        {...(extra?.primaryTitle === undefined ? {} : { primaryTitle: extra.primaryTitle })}
        workflowRun={summary}
        statusLabel="运行中"
        stepsLabel="3/5 步"
        onOpen={onOpen}
        showIcon={extra?.showIcon ?? true}
      />,
    );
  }

  it("紧凑卡通过 Enter、Space 或点击打开；普通导航键不误触", () => {
    const onOpen = vi.fn();
    const { container } = renderCard(onOpen);
    const card = byTestId(container, "workflow-run-card")!;
    keyDown(card, "Enter");
    expect(onOpen).toHaveBeenCalledTimes(1);
    keyDown(card, " ");
    expect(onOpen).toHaveBeenCalledTimes(2);
    keyDown(card, "a");
    keyDown(card, "Tab");
    expect(onOpen).toHaveBeenCalledTimes(2);

    click(card);
    expect(onOpen).toHaveBeenCalledTimes(3);
  });

  it("onOpen 缺席即纯展示：没有 role/tabIndex，点击与按键都不会触发任何打开", () => {
    const { container } = renderCard(undefined);
    const card = byTestId(container, "workflow-run-card")!;
    expect(card.getAttribute("role")).toBeNull();
    expect(card.getAttribute("tabindex")).toBeNull();
    click(card);
    keyDown(card, "Enter");
    expect(text(container)).toContain("3/5 步");
  });

  it("showIcon=false 时图标缺席；primaryTitle 缺席时 title 回退主文本", () => {
    const hidden = renderCard(undefined, { showIcon: false });
    expect(hidden.container.querySelector("svg")).toBeNull();

    const titled = renderCard(undefined, { primaryTitle: "完整标题在这里" });
    expect(titled.container.querySelector('[title="完整标题在这里"]')).not.toBeNull();

    const plain = renderCard(undefined);
    expect(plain.container.querySelector('[title="run-9"]')).not.toBeNull();
    expect(plain.container.querySelector("svg")).not.toBeNull();
  });
});

describe("ResolveWorkflowQuestion 卡", () => {
  it("已答成功：折叠行是答案单行概要，展开是 qid + 多行原文 + 结果", () => {
    const { container } = renderRenderer(
      ResolveWorkflowQuestionToolCallBlock,
      {
        toolName: "ResolveWorkflowQuestion",
        input: { question_id: "q-1", answer: "选 B 方案\n第二行补充" },
        output: "已转交子代理",
      },
      { forceOpen: true },
    );
    const body = text(container);
    expect(body).toContain("已回答问题");
    // 折叠行概要把换行折成空格。
    expect(body).toContain("选 B 方案 第二行补充");
    expect(body).toContain("问题 ID");
    expect(body).toContain("q-1");
    expect(body).toContain("选 B 方案\n第二行补充");
    expect(body).toContain("结果");
    expect(body).toContain("已转交子代理");
  });

  it("在途（in_progress 或宿主 running）读作「正在回答」，且不冒充已有结果", () => {
    const pending = renderRenderer(
      ResolveWorkflowQuestionToolCallBlock,
      {
        toolName: "ResolveWorkflowQuestion",
        status: "in_progress",
        input: { question_id: "q-2", answer: "还没发" },
        output: "不该出现的旧输出",
      },
      { forceOpen: true },
    );
    expect(text(pending.container)).toContain("正在回答问题");
    expect(text(pending.container)).not.toContain("不该出现的旧输出");
    expect(text(pending.container)).not.toContain("已回答问题");

    const running = renderRenderer(
      ResolveWorkflowQuestionToolCallBlock,
      {
        toolName: "ResolveWorkflowQuestion",
        status: "completed",
        input: { question_id: "q-3", answer: "已答但宿主说在跑" },
      },
      { isRunning: true, forceOpen: true },
    );
    expect(text(running.container)).toContain("正在回答问题");
  });

  it("失败：种类词退回中性「回答」且结果按 errorText→error→output 优先级取", () => {
    const all = renderRenderer(
      ResolveWorkflowQuestionToolCallBlock,
      {
        toolName: "ResolveWorkflowQuestion",
        status: "failed",
        input: { question_id: "q-4", answer: "答案" },
        error: "工具层错误",
        output: "输出层文本",
      },
      { forceOpen: true, errorText: "宿主错误文案" },
    );
    expect(text(all.container)).toContain("宿主错误文案");
    expect(text(all.container)).toContain("执行失败");
    expect(text(all.container)).not.toContain("已回答问题");
    const outcome = [...all.container.querySelectorAll("p")].find((p) =>
      (p.textContent ?? "").includes("宿主错误文案"),
    );
    expect(outcome?.className).toContain("border-destructive");

    const fromError = renderRenderer(
      ResolveWorkflowQuestionToolCallBlock,
      {
        toolName: "ResolveWorkflowQuestion",
        status: "failed",
        input: { question_id: "q-5", answer: "答案" },
        error: "工具层错误",
        output: "输出层文本",
      },
      { forceOpen: true },
    );
    expect(text(fromError.container)).toContain("工具层错误");
    expect(text(fromError.container)).not.toContain("输出层文本");

    const fromOutput = renderRenderer(
      ResolveWorkflowQuestionToolCallBlock,
      {
        toolName: "ResolveWorkflowQuestion",
        status: "failed",
        input: { question_id: "q-6", answer: "答案" },
        output: "只剩输出一层",
      },
      { forceOpen: true },
    );
    expect(text(fromOutput.container)).toContain("只剩输出一层");
  });

  it("拒绝与停止：种类词中性、状态词各自正确，输出仍作为结果展示", () => {
    const denied = renderRenderer(
      ResolveWorkflowQuestionToolCallBlock,
      {
        toolName: "ResolveWorkflowQuestion",
        status: "denied",
        input: { question_id: "q-7", answer: "答案" },
        output: "未知的问题 ID",
      },
      { forceOpen: true },
    );
    expect(text(denied.container)).toContain("已拒绝");
    expect(text(denied.container)).toContain("未知的问题 ID");
    expect(text(denied.container)).not.toContain("已回答问题");

    const stopped = renderRenderer(
      ResolveWorkflowQuestionToolCallBlock,
      {
        toolName: "ResolveWorkflowQuestion",
        status: "stopped",
        input: { question_id: "q-8", answer: "答案" },
      },
      { forceOpen: true },
    );
    expect(text(stopped.container)).toContain("已停止");
  });

  it("超长答案折叠行截断到 160 字加省略号，展开仍是全文", () => {
    const longAnswer = "答".repeat(200);
    const { container } = renderRenderer(
      ResolveWorkflowQuestionToolCallBlock,
      {
        toolName: "ResolveWorkflowQuestion",
        input: { question_id: "q-9", answer: longAnswer },
      },
      { forceOpen: true },
    );
    const body = text(container);
    expect(body).toContain(longAnswer);
    expect(body).toContain(`${longAnswer.slice(0, 160)}…`);
    expect(body).not.toContain(`${longAnswer.slice(0, 161)}…`);
  });

  it("答案空白时折叠行用标题，再没有用中性兜底名「回答」", () => {
    const titled = renderRenderer(
      ResolveWorkflowQuestionToolCallBlock,
      {
        toolName: "ResolveWorkflowQuestion",
        title: "回答的标题",
        input: { question_id: "q-10", answer: "   " },
      },
      { forceOpen: true },
    );
    expect(text(titled.container)).toContain("回答的标题");

    const bare = renderRenderer(
      ResolveWorkflowQuestionToolCallBlock,
      { toolName: "ResolveWorkflowQuestion", input: {} },
      { forceOpen: true },
    );
    expect(text(bare.container)).toContain("已回答问题");
    expect(text(bare.container)).toContain("回答");
    expect(bare.container.querySelector('[aria-label="展开工具详情"]')).toBeNull();
  });

  it("字符串入参先宽容 JSON.parse 一次；解析不了或数组入参只剩结果区", () => {
    const fromString = renderRenderer(
      ResolveWorkflowQuestionToolCallBlock,
      {
        toolName: "ResolveWorkflowQuestion",
        input: JSON.stringify({ question_id: "q-str", answer: "字符串里的答案" }),
        output: "完成",
      },
      { forceOpen: true },
    );
    expect(text(fromString.container)).toContain("q-str");
    expect(text(fromString.container)).toContain("字符串里的答案");

    const garbage = renderRenderer(
      ResolveWorkflowQuestionToolCallBlock,
      {
        toolName: "ResolveWorkflowQuestion",
        input: "这不是 JSON",
        output: "结果还在",
      },
      { forceOpen: true },
    );
    expect(text(garbage.container)).toContain("结果还在");
    expect(text(garbage.container)).not.toContain("问题 ID");

    const array = renderRenderer(
      ResolveWorkflowQuestionToolCallBlock,
      { toolName: "ResolveWorkflowQuestion", input: [{ question_id: "q-arr" }] },
      { forceOpen: true },
    );
    expect(text(array.container)).not.toContain("q-arr");
  });
});
