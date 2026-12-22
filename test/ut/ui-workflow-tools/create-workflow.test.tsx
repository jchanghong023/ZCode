// @vitest-environment jsdom
import { act } from "react";
import { describe, expect, it, vi } from "bun:test";
import { CreateWorkflowToolCallBlock } from "../../../packages/ui/src/ToolCallBlocks/renderers/create-workflow.js";
import {
  buttonByText,
  byTestId,
  click,
  createDisplay,
  makeContext,
  makeGraph,
  makePlatform,
  makeRunState,
  makeSummary,
  makeToolCall,
  rawWithDisplay,
  renderRenderer,
  renderWrapped,
  text,
  wrap,
} from "./harness.js";

const SCRIPT = "export default async function main() { return 'UNIQUE_SCRIPT_TOKEN'; }";

describe("CreateWorkflow 静态卡：脚本折叠与无脚本", () => {
  it("校验通过后仍可用脚本开关显示原始 TypeScript，而不是只留下通过状态", () => {
    const { container } = renderRenderer(CreateWorkflowToolCallBlock, {
      toolName: "CreateWorkflow",
      input: { name: "周报助手", script: SCRIPT },
      raw: rawWithDisplay(createDisplay()),
    });
    const card = byTestId(container, "workflow-card");
    expect(card).not.toBeNull();
    expect(card?.getAttribute("data-workflow-card-state")).toBe("static");
    const body = text(container);
    expect(body).toContain("工作流");
    expect(body).toContain("周报助手");
    expect(body).toContain("已通过校验");
    expect(body).not.toContain("未提供工作流脚本");

    const toggle = byTestId(container, "workflow-card-script-toggle");
    expect(toggle?.textContent).toContain("显示完整脚本");
    // 收起时脚本块不在 DOM（Radix Collapsible 未挂载内容）。
    expect(container.querySelector('[data-language="typescript"]')).toBeNull();
    click(toggle!);
    expect(byTestId(container, "workflow-card-script-toggle")?.textContent).toContain(
      "收起完整脚本",
    );
    // 展开后类型化代码块挂载（高亮是异步的，原文逐字证据由反馈行/待确认行复制钮一例覆盖）。
    expect(container.querySelector('[data-language="typescript"]')).not.toBeNull();
  });

  it("没有任何脚本与输出时说「未提供工作流脚本」，名字退回兜底名", () => {
    const { container } = renderRenderer(CreateWorkflowToolCallBlock, {
      toolName: "CreateWorkflow",
      input: {},
    });
    expect(text(container)).toContain("未提供工作流脚本。");
    expect(text(container)).toContain("工作流脚本");
  });

  it("结构化诊断优先于文本回执，条数用截断前的总数", () => {
    const { container } = renderRenderer(CreateWorkflowToolCallBlock, {
      toolName: "CreateWorkflow",
      input: { name: "带诊断的脚本", script: SCRIPT },
      output: "供模型读的旧回执",
      raw: rawWithDisplay(
        createDisplay({
          errorCount: 3,
          diagnostics: [{ line: 1, column: 2, code: 9003, message: "这一处规则不允许" }],
        }),
      ),
    });
    const feedback = byTestId(container, "workflow-compiler-feedback");
    expect(feedback?.textContent).toContain("编译反馈");
    expect(byTestId(container, "workflow-compiler-feedback-count")?.textContent).toContain("3 条");
    expect(feedback?.textContent).toContain("L1:C2");
    expect(feedback?.textContent).toContain("这一处规则不允许");
    expect(feedback?.textContent).toContain("规则 9003");
    expect(text(container)).not.toContain("供模型读的旧回执");
  });

  it("无 display 时纯文本兜底按 response→output→text→content 顺序取首个非空，绝不 JSON dump", () => {
    const precedence = renderRenderer(CreateWorkflowToolCallBlock, {
      toolName: "CreateWorkflow",
      input: { name: "兜底甲" },
      output: { text: "TEXT_KEY", response: "RESPONSE_KEY" },
    });
    expect(text(precedence.container)).toContain("RESPONSE_KEY");
    expect(text(precedence.container)).not.toContain('"response"');

    const trimmed = renderRenderer(CreateWorkflowToolCallBlock, {
      toolName: "CreateWorkflow",
      input: { name: "兜底乙" },
      output: { response: "   ", text: "  正文在这里  " },
    });
    expect(text(trimmed.container)).toContain("正文在这里");

    const blank = renderRenderer(CreateWorkflowToolCallBlock, {
      toolName: "CreateWorkflow",
      input: { name: "兜底丙" },
      output: "   ",
    });
    expect(text(blank.container)).toContain("未提供工作流脚本。");
  });

  it("畸形 display 被 schema 拒收后退回纯文本兜底而不是崩溃", () => {
    const { container } = renderRenderer(CreateWorkflowToolCallBlock, {
      toolName: "CreateWorkflow",
      input: { name: "坏载荷" },
      raw: { display: { kind: "create_workflow", ok: "yes", extra: 1 } },
      output: "载荷坏了但正文在",
    });
    expect(text(container)).toContain("坏载荷");
    expect(text(container)).toContain("载荷坏了但正文在");
    expect(text(container)).not.toContain("已通过校验");
  });
});

describe("CreateWorkflow 编译反馈行（编不过不是失败）", () => {
  const errorDisplay = createDisplay({
    ok: false,
    errorCount: 2,
    truncated: true,
    diagnostics: [
      { line: 3, column: 5, code: 2339, message: "属性不存在于类型" },
      { line: 7, column: 1, code: 9003, message: "禁止的规则" },
    ],
  });

  it("稿号、待修正计数、空环灯与展开后的脚本+诊断卡全在场", async () => {
    const platform = makePlatform();
    const { container } = renderRenderer(
      CreateWorkflowToolCallBlock,
      {
        toolName: "CreateWorkflow",
        input: { name: "周报助手", script: SCRIPT },
        raw: rawWithDisplay(errorDisplay),
      },
      { forceOpen: true, workflowDraft: { ordinal: 2, superseded: false } },
      platform.service,
    );
    const body = text(container);
    expect(body).toContain("工作流草稿");
    expect(body).toContain("第 2 稿");
    const status = byTestId(container, "workflow-draft-status");
    expect(status?.textContent).toContain("2 处待修正");
    expect(status?.textContent).toContain("未运行");
    expect(byTestId(container, "workflow-draft-lamp")?.getAttribute("data-draft-lamp")).toBe(
      "open",
    );
    expect(byTestId(container, "workflow-script-codeblock")).not.toBeNull();
    const copy = container.querySelector('button[aria-label="复制代码"]');
    expect(copy).not.toBeNull();
    await act(async () => {
      (copy as HTMLElement).click();
    });
    expect(platform.clipboard).toEqual([SCRIPT]);
    const feedback = byTestId(container, "workflow-compiler-feedback");
    expect(feedback?.textContent).toContain("类型检查未通过，脚本未运行");
    expect(feedback?.textContent).toContain("TS2339");
    expect(feedback?.textContent).toContain("规则 9003");
    expect(feedback?.textContent).toContain("部分诊断已省略。");
  });

  it("已被更新一稿取代时灯褪成 settled；saved 来源的反馈句点名文件", () => {
    const { container } = renderRenderer(
      CreateWorkflowToolCallBlock,
      {
        toolName: "CreateWorkflow",
        input: {
          name: "模板",
          script: SCRIPT,
          saved: { name: "周报模板", scope: "project", args: {} },
        },
        raw: rawWithDisplay(errorDisplay),
      },
      { forceOpen: true, workflowDraft: { ordinal: 3, superseded: true } },
    );
    expect(byTestId(container, "workflow-draft-lamp")?.getAttribute("data-draft-lamp")).toBe(
      "settled",
    );
    expect(text(container)).toContain("保存的工作流文件未通过类型检查");
    expect(text(container)).toContain("第 3 稿");
  });

  it("无 display 的工具失败是失败行不是草稿行，展开见纯文本错误", () => {
    const { container } = renderRenderer(
      CreateWorkflowToolCallBlock,
      {
        toolName: "CreateWorkflow",
        status: "failed",
        input: { name: "被拒的调用" },
        output: "执行器拒绝了这次调用",
      },
      { forceOpen: true },
    );
    const body = text(container);
    expect(body).toContain("被拒的调用");
    expect(body).toContain("执行器拒绝了这次调用");
    expect(body).not.toContain("工作流草稿");
    expect(body).not.toContain("未运行");
  });

  it("即使宿主联接到了 run，编不过仍留在反馈行（诊断优先）", () => {
    const run = makeRunState({ status: "errored" });
    const { container } = renderRenderer(
      CreateWorkflowToolCallBlock,
      {
        toolName: "CreateWorkflow",
        input: { name: "怪联接", script: SCRIPT },
        raw: rawWithDisplay(errorDisplay),
      },
      { forceOpen: true, workflowRun: makeSummary(run) },
    );
    expect(text(container)).toContain("工作流草稿");
    expect(byTestId(container, "workflow-card")).toBeNull();
  });
});

describe("CreateWorkflow 启动前相位", () => {
  it("编写中：行不可展开、种类词是「正在编写」、草稿阶段线常驻且不摊出半截脚本", () => {
    const { container } = renderRenderer(
      CreateWorkflowToolCallBlock,
      {
        toolName: "CreateWorkflow",
        status: "in_progress",
        input: {
          name: "流式脚本",
          script: "phase('调研'); await agent('研究员'); // HALF_WRITTEN_TOKEN",
        },
        raw: { v4Status: "inputStreaming" },
      },
      { isRunning: true },
    );
    const body = text(container);
    expect(body).toContain("正在编写工作流");
    expect(byTestId(container, "workflow-draft-timeline")).not.toBeNull();
    expect(body).not.toContain("HALF_WRITTEN_TOKEN");
    expect(body).not.toContain("显示完整脚本");
  });

  it("待确认：种类词换成待确认，展开见完整脚本（复制钮给出原文）", async () => {
    const platform = makePlatform();
    const { container } = renderRenderer(
      CreateWorkflowToolCallBlock,
      {
        toolName: "CreateWorkflow",
        status: "in_progress",
        input: { name: "待确认的", script: SCRIPT },
        raw: { v4Status: "pendingApproval" },
      },
      { isRunning: true, forceOpen: true },
      platform.service,
    );
    expect(text(container)).toContain("工作流待确认");
    expect(byTestId(container, "workflow-script-codeblock")).not.toBeNull();
    const copy = container.querySelector('button[aria-label="复制代码"]');
    expect(copy).not.toBeNull();
    await act(async () => {
      (copy as HTMLElement).click();
    });
    expect(platform.clipboard).toEqual([SCRIPT]);
  });

  it("校验中（在途无图）从第 2 稿起表头写稿号；第 1 稿不写", () => {
    const second = renderRenderer(
      CreateWorkflowToolCallBlock,
      {
        toolName: "CreateWorkflow",
        status: "in_progress",
        input: { name: "二稿校验中" },
        raw: { v4Status: "running" },
      },
      { isRunning: true, workflowDraft: { ordinal: 2, superseded: false } },
    );
    expect(text(second.container)).toContain("正在校验工作流");
    expect(text(second.container)).toContain("第 2 稿");

    const first = renderRenderer(
      CreateWorkflowToolCallBlock,
      {
        toolName: "CreateWorkflow",
        status: "in_progress",
        input: { name: "一稿校验中" },
        raw: { v4Status: "running" },
      },
      { isRunning: true, workflowDraft: { ordinal: 1, superseded: false } },
    );
    expect(text(first.container)).not.toContain("第 1 稿");
  });

  it("只调并发上限的修订在途用「正在调整」而不是「正在校验」（不写脚本不编译）", () => {
    const { container } = renderRenderer(
      CreateWorkflowToolCallBlock,
      {
        toolName: "AmendWorkflow",
        status: "in_progress",
        input: { run_id: "run-5", max_concurrency: 8 },
        raw: { v4Status: "running" },
      },
      { isRunning: true },
    );
    expect(text(container)).toContain("正在调整工作流");
    expect(text(container)).not.toContain("正在校验工作流");
  });
});

describe("CreateWorkflow 已联接 run 的运行卡", () => {
  it("联接 run 后种类词/状态/run id 属性由 run 驱动，时间线按图呈现步骤", () => {
    const run = makeRunState({ status: "running" });
    const { container } = renderRenderer(
      CreateWorkflowToolCallBlock,
      {
        toolName: "CreateWorkflow",
        input: { name: "运行中的卡", script: SCRIPT },
        raw: rawWithDisplay(createDisplay({ causalityGraph: makeGraph() })),
      },
      { workflowRun: makeSummary(run) },
    );
    const card = byTestId(container, "workflow-card");
    expect(card?.getAttribute("data-workflow-card-state")).toBe("running");
    expect(card?.getAttribute("data-workflow-run-id")).toBe("run-1");
    const body = text(container);
    expect(body).toContain("工作流运行中");
    // 图+运行投影合成的细节串：1 个阶段、1 个子代理在工作（药丸按参与者画，不挂步骤标签）。
    expect(byTestId(container, "workflow-card-detail")?.textContent).toContain("1 个阶段");
    expect(byTestId(container, "workflow-card-detail")?.textContent).toContain("1 个子代理工作中");
    expect(body).toContain("1/2");
  });

  it("截断的图在卡体里明说省略；图/运行联接缺席时静态卡无时间线也不炸", () => {
    const run = makeRunState({ status: "completed" });
    const truncated = renderRenderer(
      CreateWorkflowToolCallBlock,
      {
        toolName: "CreateWorkflow",
        input: { name: "大图卡", script: SCRIPT },
        raw: rawWithDisplay(createDisplay({ causalityGraph: makeGraph({ truncated: true }) })),
      },
      { workflowRun: makeSummary(run) },
    );
    expect(text(truncated.container)).toContain("图过大，部分参与者已省略。");
    expect(text(truncated.container)).toContain("工作流已完成");

    const noGraph = renderRenderer(CreateWorkflowToolCallBlock, {
      toolName: "CreateWorkflow",
      input: { name: "无图卡", script: SCRIPT },
      raw: rawWithDisplay(createDisplay()),
    });
    expect(byTestId(noGraph.container, "workflow-card")).not.toBeNull();
    expect(text(noGraph.container)).toContain("无图卡");
  });

  it("表头详情按钮把 workflowName 交回宿主打开 run 详情；无名时交空请求", () => {
    const onOpen = vi.fn();
    const run = makeRunState({ status: "running" });
    const named = renderRenderer(
      CreateWorkflowToolCallBlock,
      {
        toolName: "CreateWorkflow",
        input: { name: "可打开的卡", script: SCRIPT },
        raw: rawWithDisplay(createDisplay()),
      },
      { workflowRun: makeSummary(run), onOpenWorkflowRun: onOpen },
    );
    const details = named.container.querySelector('[aria-label="查看实例详情"]');
    expect(details).not.toBeNull();
    click(details!);
    expect(onOpen).toHaveBeenCalledWith({ workflowName: "可打开的卡" });

    const unnamed = renderRenderer(
      CreateWorkflowToolCallBlock,
      {
        toolName: "CreateWorkflow",
        input: { script: SCRIPT },
        raw: rawWithDisplay(createDisplay()),
      },
      { workflowRun: makeSummary(run), onOpenWorkflowRun: onOpen },
    );
    click(unnamed.container.querySelector('[aria-label="查看实例详情"]')!);
    expect(onOpen).toHaveBeenLastCalledWith({});
  });

  it("Resume 只在 resumable 时出现；终态折叠仍够得着、运行中折叠时页脚收起", () => {
    const onResume = vi.fn();
    const errored = makeRunState({ status: "errored", resumable: true });
    const terminal = renderRenderer(
      CreateWorkflowToolCallBlock,
      {
        toolName: "CreateWorkflow",
        input: { name: "可恢复卡", script: SCRIPT },
        raw: rawWithDisplay(createDisplay()),
      },
      {
        workflowRun: makeSummary(errored),
        onResumeWorkflowRun: onResume,
      },
    );
    const resume = byTestId(terminal.container, "workflow-card-resume");
    expect(resume?.textContent).toContain("恢复运行");
    click(resume!);
    expect(onResume).toHaveBeenCalledWith({ workflowName: "可恢复卡" });
    // 终态折叠后 Resume 仍在页脚（够得着是硬要求）。
    click(byTestId(terminal.container, "workflow-card-toggle")!);
    expect(byTestId(terminal.container, "workflow-card-body")).toBeNull();
    expect(byTestId(terminal.container, "workflow-card-resume")).not.toBeNull();

    const running = makeRunState({ status: "running", resumable: true });
    const live = renderRenderer(
      CreateWorkflowToolCallBlock,
      {
        toolName: "CreateWorkflow",
        input: { name: "在飞卡", script: SCRIPT },
        raw: rawWithDisplay(createDisplay()),
      },
      {
        workflowRun: makeSummary(running),
        onResumeWorkflowRun: onResume,
      },
    );
    expect(byTestId(live.container, "workflow-card-resume")).not.toBeNull();
    click(byTestId(live.container, "workflow-card-toggle")!);
    expect(byTestId(live.container, "workflow-card-body")).toBeNull();
    // 在飞 run 折叠时页脚整体收起（没有终态兜底理由）。
    expect(byTestId(live.container, "workflow-card-resume")).toBeNull();

    const notResumable = renderRenderer(
      CreateWorkflowToolCallBlock,
      {
        toolName: "CreateWorkflow",
        input: { name: "不可恢复卡", script: SCRIPT },
        raw: rawWithDisplay(createDisplay()),
      },
      {
        workflowRun: makeSummary(errored, { resumable: undefined }),
        onResumeWorkflowRun: onResume,
      },
    );
    expect(byTestId(notResumable.container, "workflow-card-resume")).toBeNull();
  });

  it("折叠开关把卡体收起再展开（工作流卡自有展开记忆按 toolId）", () => {
    const { container } = renderRenderer(CreateWorkflowToolCallBlock, {
      toolName: "CreateWorkflow",
      input: { name: "可折叠卡", script: SCRIPT },
      raw: rawWithDisplay(createDisplay()),
    });
    expect(byTestId(container, "workflow-card-body")).not.toBeNull();
    const toggle = byTestId(container, "workflow-card-toggle");
    expect(toggle?.getAttribute("aria-expanded")).toBe("true");
    click(toggle!);
    expect(byTestId(container, "workflow-card-body")).toBeNull();
    expect(byTestId(container, "workflow-card-toggle")?.getAttribute("aria-expanded")).toBe(
      "false",
    );
    click(byTestId(container, "workflow-card-toggle")!);
    expect(byTestId(container, "workflow-card-body")).not.toBeNull();
  });
});

describe("CreateWorkflow 时间线和产物的真实入口", () => {
  it("点站头、子代理、脚本药丸分别交回阶段、会话与脚本落点，不互相串线", () => {
    const onOpenRun = vi.fn();
    const onOpenActor = vi.fn();
    const onOpenWorkspace = vi.fn();
    const graph = makeGraph({
      phases: [
        { id: "plan", name: "Plan" },
        { id: "build", name: "Build" },
      ],
      phaseEdges: [{ from: "plan", to: "build" }],
      steps: [
        { id: "s-plan", kind: "ask", label: "调研资料", lane: "lane-plan", phase: "plan" },
        { id: "s-build", kind: "ask", label: "撰写报告", lane: "lane-build", phase: "build" },
        { id: "s-read", kind: "world-read", label: "读取底稿", lane: "workspace", phase: "build" },
      ],
      lanes: [
        { id: "lane-plan", name: "脚本里的研究员" },
        { id: "lane-build", name: "工程师" },
        { id: "workspace" },
      ],
      participants: [
        { id: "p-plan", phase: "plan", lane: "lane-plan", steps: ["s-plan"] },
        { id: "p-build", phase: "build", lane: "lane-build", steps: ["s-build"] },
        { id: "p-read", phase: "build", lane: "workspace", steps: ["s-read"] },
      ],
    });
    const run = makeRunState();
    const { container } = renderRenderer(
      CreateWorkflowToolCallBlock,
      {
        toolName: "CreateWorkflow",
        input: { name: "发布周报", script: SCRIPT },
        raw: rawWithDisplay(createDisplay({ causalityGraph: graph })),
      },
      {
        workflowRun: makeSummary(run),
        onOpenWorkflowRun: onOpenRun,
        onOpenWorkflowActor: onOpenActor,
        onOpenWorkflowWorkspace: onOpenWorkspace,
      },
    );
    click(buttonByText(container, "Plan"));
    expect(onOpenRun).toHaveBeenCalledExactlyOnceWith({
      workflowName: "发布周报",
      phaseId: "plan",
    });
    click(container.querySelector('[aria-label="打开 研究员 的会话记录"]')!);
    expect(onOpenActor).toHaveBeenCalledExactlyOnceWith({
      runId: "run-1",
      siteId: "lane-plan",
      ordinal: 1,
      actorSessionId: "sess-plan",
      actorName: "研究员",
    });
    click(container.querySelector('[aria-label="打开 Build 处的脚本步骤"]')!);
    expect(onOpenWorkspace).toHaveBeenCalledExactlyOnceWith({
      phaseId: "build",
      workflowName: "发布周报",
    });
    expect(onOpenRun).toHaveBeenCalledTimes(1);
    expect(onOpenActor).toHaveBeenCalledTimes(1);
  });

  it("至多显示三件产物，余数准确；打开交回产物 ID，分享只读时不提供打开能力", () => {
    const onOpenArtifact = vi.fn();
    const run = makeRunState({
      status: "completed",
      artifacts: [
        { id: "report", title: "周报", kind: "markdown", version: 2 },
        { id: "draft", title: "草稿", kind: "file", version: 1 },
        { id: "chart", title: "趋势", kind: "chart", version: 1 },
        { id: "notes", title: "会后笔记", kind: "markdown", version: 1 },
      ],
    });
    const { container, toolCall, rerender } = renderRenderer(
      CreateWorkflowToolCallBlock,
      { toolName: "CreateWorkflow", input: { name: "发布周报" } },
      { workflowRun: makeSummary(run), onOpenWorkflowArtifact: onOpenArtifact },
    );
    expect(byTestId(container, "workflow-card-artifacts-more")?.textContent).toBe("+1");
    const strip = byTestId(container, "workflow-card-artifacts")!;
    expect(text(strip)).toContain("周报");
    expect(text(strip)).not.toContain("会后笔记");
    click(buttonByText(strip, "周报"));
    expect(onOpenArtifact).toHaveBeenCalledExactlyOnceWith("report");

    rerender(
      wrap(
        <CreateWorkflowToolCallBlock
          {...makeContext(toolCall, { workflowRun: makeSummary(run) })}
        />,
      ),
    );
    expect(buttonByText(container, "周报v2").disabled).toBe(true);
  });

  it("补全时间线保留目标段与两侧邻站，但不重复父工作流的远端阶段", () => {
    const holeId = "hole#cafe0001";
    const phases = [
      { id: "bootstrap", name: "采集" },
      { id: "pre", name: "预处理" },
      { id: "added", name: "抽样校验", fill: holeId },
      { id: "post", name: "合并" },
      { id: "publish", name: "上架" },
    ];
    const graph = makeGraph({
      phases,
      phaseEdges: [
        { from: "bootstrap", to: "pre" },
        { from: "pre", to: "added" },
        { from: "added", to: "post" },
        { from: "post", to: "publish" },
      ],
      steps: [
        {
          id: "check",
          kind: "ask",
          label: "校验样本",
          lane: "checker",
          phase: "added",
          fill: holeId,
        },
      ],
      lanes: [{ id: "checker", name: "审阅员" }],
      participants: [{ id: "p-check", phase: "added", lane: "checker", steps: ["check"] }],
      handoffs: [],
    });
    const { container } = renderRenderer(CreateWorkflowToolCallBlock, {
      toolName: "FillWorkflowHole",
      input: { run_id: "run-1" },
      raw: rawWithDisplay(
        createDisplay({
          fill: { siteId: holeId, name: "质量门禁" },
          causalityGraph: graph,
        }),
      ),
    });
    const timeline = [
      ...container.querySelectorAll('[data-testid="workflow-timeline-station-head"]'),
    ].map((head) => head.textContent);
    expect(timeline).toEqual(["预处理", "抽样校验", "合并"]);
    expect(byTestId(container, "workflow-card-name")?.textContent).toBe("质量门禁");
  });
});

describe("CreateWorkflow 修订 / 留白补全 / 保存来源行", () => {
  it("Amend 无脚本无 path：lineage 行说调整哪个 run 且「脚本不变」带标记", () => {
    const { container } = renderRenderer(CreateWorkflowToolCallBlock, {
      toolName: "AmendWorkflow",
      input: { run_id: " run-42 " },
      raw: rawWithDisplay(createDisplay()),
    });
    const line = container.querySelector('[data-workflow-card-amends="true"]');
    expect(line?.textContent).toContain("run-42");
    expect(line?.textContent).toContain("脚本不变");
    expect(
      container.querySelector('[data-workflow-card-amends-script-inherited="true"]'),
    ).not.toBeNull();
    expect(text(container)).toContain("工作流调整");
    expect(text(container)).not.toContain("未提供工作流脚本");
  });

  it("Amend 带新脚本时 lineage 行不说脚本不变；快照裁剪过的入参也不断言沿用", () => {
    const withScript = renderRenderer(CreateWorkflowToolCallBlock, {
      toolName: "AmendWorkflow",
      input: { run_id: "run-43", script: SCRIPT },
      raw: rawWithDisplay(createDisplay()),
    });
    expect(text(withScript.container)).toContain("run-43");
    expect(text(withScript.container)).not.toContain("脚本不变");
    expect(
      withScript.container.querySelector('[data-workflow-card-amends-script-inherited="true"]'),
    ).toBeNull();

    const trimmed = renderRenderer(CreateWorkflowToolCallBlock, {
      toolName: "AmendWorkflow",
      input: { run_id: "run-44" },
      snapshotRefs: [{ field: "input", refId: "r1", hash: "h", fullBytes: 900, previewBytes: 10 }],
      raw: rawWithDisplay(createDisplay()),
    });
    expect(text(trimmed.container)).toContain("run-44");
    expect(text(trimmed.container)).not.toContain("脚本不变");
  });

  it("saved 来源行：项目档点名项目档徽标，全局档只说已保存；值是来源名 title 是路径", () => {
    const project = renderRenderer(CreateWorkflowToolCallBlock, {
      toolName: "CreateWorkflow",
      input: {
        name: "从模板跑",
        script: SCRIPT,
        saved: { name: "周报模板", scope: "project", path: "wf/weekly.ts", args: {} },
      },
      raw: rawWithDisplay(createDisplay()),
    });
    const line = project.container.querySelector('[data-workflow-card-saved-source="true"]');
    expect(line?.textContent).toContain("已保存的工作流 · 项目");
    expect(line?.textContent).toContain("周报模板");
    expect(line?.querySelector('[title="wf/weekly.ts"]')).not.toBeNull();

    const global = renderRenderer(CreateWorkflowToolCallBlock, {
      toolName: "CreateWorkflow",
      input: {
        name: "全局模板跑",
        script: SCRIPT,
        saved: { name: "全局模板", scope: "global", args: {} },
      },
      raw: rawWithDisplay(createDisplay()),
    });
    const globalLine = global.container.querySelector('[data-workflow-card-saved-source="true"]');
    expect(globalLine?.textContent).toContain("已保存的工作流");
    expect(globalLine?.textContent).not.toContain("· 项目");
  });

  it("FillWorkflowHole：名字与词汇来自 display.fill，入参 hole 名只作 display 缺席时的备选", () => {
    const fromDisplay = renderRenderer(CreateWorkflowToolCallBlock, {
      toolName: "FillWorkflowHole",
      input: { run_id: "run-7", hole_id: "hole-abc12345", hole: { name: "入参里的名字" } },
      raw: rawWithDisplay(
        createDisplay({
          fill: { siteId: "hole-abc12345", name: "目标受众", draftPath: "wf/draft.ts", line: 12 },
        }),
      ),
    });
    expect(text(fromDisplay.container)).toContain("目标受众");
    expect(text(fromDisplay.container)).toContain("留白补全");
    expect(text(fromDisplay.container)).not.toContain("入参里的名字");

    const fromInput = renderRenderer(
      CreateWorkflowToolCallBlock,
      {
        toolName: "FillWorkflowHole",
        status: "failed",
        input: {
          run_id: "run-7",
          hole_id: "hole-xyz",
          hole: { name: "语气风格", draft_path: "wf/d.ts", line: 4 },
        },
      },
      { forceOpen: true },
    );
    const holeName = byTestId(fromInput.container, "workflow-fill-hole-name");
    expect(holeName?.textContent).toBe("语气风格");
    expect(text(fromInput.container)).toContain("留白补全");
  });
});

describe("CreateWorkflow 宿主覆盖与快照提示", () => {
  it("kindLabelOverride 压过内部种类词；无图无 run 时 rerender 从校验中走到已完成", () => {
    const toolCall = makeToolCall({
      toolId: "wf-rerender-kind",
      toolName: "CreateWorkflow",
      status: "in_progress",
      input: { name: "会变的卡", script: SCRIPT },
      raw: { v4Status: "running" },
    });
    const { container, rerender } = renderWrapped(
      <CreateWorkflowToolCallBlock
        {...makeContext(toolCall, { isRunning: true, kindLabelOverride: "宿主词" })}
      />,
    );
    expect(text(container)).toContain("宿主词");

    const doneCall = makeToolCall({
      toolId: "wf-rerender-kind",
      toolName: "CreateWorkflow",
      status: "completed",
      input: { name: "会变的卡", script: SCRIPT },
      raw: rawWithDisplay(createDisplay()),
    });
    rerender(wrap(<CreateWorkflowToolCallBlock {...makeContext(doneCall)} />));
    expect(text(container)).not.toContain("宿主词");
    expect(text(container)).toContain("已通过校验");
  });

  it("加载完整数据以当前工具 ID 请求宿主；首次失败后仍可重试", async () => {
    const onLoad = vi
      .fn<(toolId: string) => Promise<boolean>>()
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true);
    const { container, toolCall } = renderRenderer(
      CreateWorkflowToolCallBlock,
      {
        toolName: "CreateWorkflow",
        input: { name: "裁剪过的卡", script: SCRIPT },
        snapshotRefs: [
          { field: "input", refId: "r1", hash: "h", fullBytes: 2048, previewBytes: 512 },
        ],
        raw: rawWithDisplay(createDisplay()),
      },
      { onLoadFullToolCallFields: onLoad },
    );
    expect(text(container)).toContain("加载完整工具数据");
    const button = [...container.querySelectorAll("button")].find((b) =>
      (b.textContent ?? "").includes("加载完整工具数据"),
    );
    expect(button).toBeDefined();
    await act(async () => {
      button!.click();
    });
    expect(onLoad).toHaveBeenNthCalledWith(1, toolCall.toolId);
    const retry = [...container.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("加载失败，重试"),
    );
    expect(retry).toBeDefined();
    await act(async () => {
      retry!.click();
    });
    expect(onLoad).toHaveBeenNthCalledWith(2, toolCall.toolId);
    expect(text(container)).not.toContain("加载失败，重试");
  });

  it("没有快照载荷回填回调时不渲染提示行", () => {
    const { container } = renderRenderer(CreateWorkflowToolCallBlock, {
      toolName: "CreateWorkflow",
      input: { name: "无提示卡", script: SCRIPT },
      snapshotRefs: [
        { field: "input", refId: "r1", hash: "h", fullBytes: 2048, previewBytes: 512 },
      ],
      raw: rawWithDisplay(createDisplay()),
    });
    expect(text(container)).not.toContain("加载完整工具数据");
  });
});
