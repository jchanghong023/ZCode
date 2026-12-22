// @vitest-environment jsdom
import { act } from "react";
import { describe, expect, it } from "bun:test";
import { GetWorkflowRunToolCallBlock } from "../../../packages/ui/src/ToolCallBlocks/renderers/get-workflow-run.js";
import {
  WorkflowRunHealthLine,
  WorkflowRunPhaseTrack,
} from "../../../packages/ui/src/ToolCallBlocks/renderers/get-workflow-run-situation.js";
import { WorkflowRunSubagentRoster } from "../../../packages/ui/src/ToolCallBlocks/renderers/get-workflow-run-roster.js";
import {
  byTestId,
  getRunDisplay,
  makePlatform,
  rawWithDisplay,
  renderRenderer,
  renderWrapped,
  text,
} from "./harness.js";

const GEN = 1_700_000_100_000;

describe("GetWorkflowRun 卡：折叠行摘要与状态", () => {
  it("运行中只有种类词没有正文；完成后有摘要时折叠行用摘要而不是步数", () => {
    const running = renderRenderer(
      GetWorkflowRunToolCallBlock,
      {
        toolName: "GetWorkflowRun",
        status: "in_progress",
        raw: rawWithDisplay(getRunDisplay({ summary: "不该出现" })),
      },
      { isRunning: true, forceOpen: true },
    );
    expect(text(running.container)).toContain("正在获取工作流状态");
    expect(text(running.container)).not.toContain("不该出现");
    expect(byTestId(running.container, "workflow-status-body")).toBeNull();

    const withSummary = renderRenderer(
      GetWorkflowRunToolCallBlock,
      {
        toolName: "GetWorkflowRun",
        raw: rawWithDisplay(
          getRunDisplay({ status: "running", summary: "在第 2 / 4 个阶段、5 步已结算、2 个在跑" }),
        ),
      },
      { forceOpen: true },
    );
    expect(text(withSummary.container)).toContain("工作流状态");
    expect(byTestId(withSummary.container, "workflow-run-summary-line")?.textContent).toContain(
      "在第 2 / 4 个阶段",
    );
    expect(byTestId(withSummary.container, "workflow-run-summary")?.textContent).toContain(
      "5 步已结算",
    );
    const body = text(withSummary.container);
    expect(body).toContain("5/7 步");
    expect(body).toContain("2 个节点运行中");
    expect(body).toContain("1.2k tokens");
  });

  it("无摘要时折叠行显示步数；空 label 退回兜底名而不是空白", () => {
    const { container } = renderRenderer(
      GetWorkflowRunToolCallBlock,
      {
        toolName: "GetWorkflowRun",
        raw: rawWithDisplay(getRunDisplay({ label: "", summary: "" })),
      },
      { forceOpen: true },
    );
    expect(text(container)).toContain("工作流脚本");
    expect(text(container)).toContain("5/7 步");
    expect(byTestId(container, "workflow-run-summary-line")).toBeNull();
    expect(byTestId(container, "workflow-run-summary")).toBeNull();
  });

  it("kindLabelOverride 与 showIcon=false 照宿主；无 display 无输出时只有种类词", () => {
    const bare = renderRenderer(GetWorkflowRunToolCallBlock, {
      toolName: "GetWorkflowRun",
    });
    expect(text(bare.container)).toContain("工作流状态");
    expect(bare.container.querySelector("button")).toBeNull();

    const overridden = renderRenderer(
      GetWorkflowRunToolCallBlock,
      { toolName: "GetWorkflowRun", raw: rawWithDisplay(getRunDisplay()) },
      { kindLabelOverride: "宿主状态词", showIcon: false, forceOpen: true },
    );
    expect(text(overridden.container)).toContain("宿主状态词");
    expect(text(overridden.container)).not.toContain("工作流状态");
  });
});

describe("GetWorkflowRun 卡：结果与错误正文", () => {
  it("已完成 + 对象 JSON 结果：代码块呈现，复制给出格式化 JSON；终态不报运行中节点", async () => {
    const platform = makePlatform();
    const display = getRunDisplay({
      status: "completed",
      result: '{"answer":42,"tags":["a","b"]}',
      generatedAt: GEN,
    });
    const { container } = renderRenderer(
      GetWorkflowRunToolCallBlock,
      { toolName: "GetWorkflowRun", raw: rawWithDisplay(display) },
      { forceOpen: true },
      platform.service,
    );
    expect(container.querySelector('[data-language="json"]')).not.toBeNull();
    const body = text(container);
    expect(body).toContain("已完成");
    expect(body).toContain("1.2k tokens");
    expect(body).not.toContain("个节点运行中");
    const copy = container.querySelector('button[aria-label="复制代码"]');
    expect(copy).not.toBeNull();
    await act(async () => {
      (copy as HTMLElement).click();
    });
    expect(platform.clipboard).toEqual([
      '{\n  "answer": 42,\n  "tags": [\n    "a",\n    "b"\n  ]\n}',
    ]);
  });

  it("已完成 + 纯文本结果原样呈现；原始 JSON 不是对象时也按正文呈现", () => {
    const plain = renderRenderer(
      GetWorkflowRunToolCallBlock,
      {
        toolName: "GetWorkflowRun",
        raw: rawWithDisplay(getRunDisplay({ status: "completed", result: "最终报告正文" })),
      },
      { forceOpen: true },
    );
    expect(text(plain.container)).toContain("最终报告正文");
    expect(plain.container.querySelector('[data-language="json"]')).toBeNull();

    const primitive = renderRenderer(
      GetWorkflowRunToolCallBlock,
      {
        toolName: "GetWorkflowRun",
        raw: rawWithDisplay(getRunDisplay({ status: "completed", result: "42" })),
      },
      { forceOpen: true },
    );
    expect(text(primitive.container)).toContain("42");
    expect(primitive.container.querySelector('[data-language="json"]')).toBeNull();
  });

  it("出错的 run 显示错误码与消息；可能中断与截断的提示照实出现", () => {
    const { container } = renderRenderer(
      GetWorkflowRunToolCallBlock,
      {
        toolName: "GetWorkflowRun",
        raw: rawWithDisplay(
          getRunDisplay({
            status: "errored",
            error: { code: "E_RUN", message: "引擎崩溃" },
            possiblyInterrupted: true,
            truncated: true,
          }),
        ),
      },
      { forceOpen: true },
    );
    const body = text(container);
    expect(body).toContain("E_RUN: 引擎崩溃");
    expect(body).toContain("本会话无法证实这个实例仍在运行");
    expect(body).toContain("卡上省略了部分行。");
    expect(body).toContain("出错");
  });

  it("stopped 的原因词在脚注里；待答问题不可见时明确警告而不是沉默", () => {
    const { container } = renderRenderer(
      GetWorkflowRunToolCallBlock,
      {
        toolName: "GetWorkflowRun",
        raw: rawWithDisplay(
          getRunDisplay({
            status: "stopped",
            stopReason: "user",
            health: { consecutiveFailures: 0, cachedSteps: 0, pendingQuestionsKnown: false },
          }),
        ),
      },
      { forceOpen: true },
    );
    expect(byTestId(container, "workflow-run-stop-reason")?.textContent).toContain("你停止的");
    expect(byTestId(container, "workflow-run-questions-unknown")?.textContent).toContain(
      "本会话看不到这个实例的待答问题",
    );
  });

  it("日志按快照时刻算年龄前缀；没有时刻的行只剩正文；空行被滤掉；已完成不展示日志面板", () => {
    const live = renderRenderer(
      GetWorkflowRunToolCallBlock,
      {
        toolName: "GetWorkflowRun",
        raw: rawWithDisplay(
          getRunDisplay({
            status: "running",
            generatedAt: GEN,
            logTail: [
              { sequence: 1, message: "阶段切换到开发", at: GEN - 40_000 },
              { sequence: 2, message: "无时刻的一行" },
              { sequence: 3, message: "   ", at: GEN - 1_000 },
            ],
          }),
        ),
      },
      { forceOpen: true },
    );
    const body = text(live.container);
    expect(body).toContain("40s 前");
    expect(body).toContain("阶段切换到开发");
    expect(body).toContain("无时刻的一行");

    const done = renderRenderer(
      GetWorkflowRunToolCallBlock,
      {
        toolName: "GetWorkflowRun",
        raw: rawWithDisplay(
          getRunDisplay({
            status: "completed",
            generatedAt: GEN,
            logTail: [{ sequence: 1, message: "不该展示的日志", at: GEN - 1_000 }],
          }),
        ),
      },
      { forceOpen: true },
    );
    expect(text(done.container)).not.toContain("不该展示的日志");
  });
});

describe("GetWorkflowRun 卡：查询失败与无 display 兜底", () => {
  it("查询失败时旧 display 被丢弃，正文是宿主错误文案", () => {
    const { container } = renderRenderer(
      GetWorkflowRunToolCallBlock,
      {
        toolName: "GetWorkflowRun",
        status: "failed",
        raw: rawWithDisplay(getRunDisplay({ summary: "旧摘要不该出现" })),
      },
      { forceOpen: true, errorText: "查询超时请重试" },
    );
    const body = text(container);
    expect(body).toContain("查询超时请重试");
    expect(body).not.toContain("旧摘要不该出现");
    expect(body).toContain("失败");
  });

  it("没有错误文案时退回输出文本；再没有就退回失败词", () => {
    const fromOutput = renderRenderer(
      GetWorkflowRunToolCallBlock,
      { toolName: "GetWorkflowRun", status: "failed", output: "  服务端说找不到  " },
      { forceOpen: true },
    );
    expect(text(fromOutput.container)).toContain("服务端说找不到");

    const bare = renderRenderer(
      GetWorkflowRunToolCallBlock,
      { toolName: "GetWorkflowRun", status: "failed" },
      { forceOpen: true },
    );
    expect(byTestId(bare.container, "workflow-status-body")?.textContent).toContain("失败");
  });

  it("无 display 的老载荷正文是输出文本而不是 JSON 倾倒", () => {
    const { container } = renderRenderer(
      GetWorkflowRunToolCallBlock,
      { toolName: "GetWorkflowRun", output: "老会话的状态文本" },
      { forceOpen: true },
    );
    expect(text(container)).toContain("老会话的状态文本");
    expect(text(container)).not.toContain('"kind"');
  });
});

describe("GetWorkflowRun 情势截面（阶段轨）", () => {
  it("直接渲染：空阶段表不渲染；done/current/ahead 三行格子与时长各按规矩", () => {
    const empty = renderWrapped(
      <WorkflowRunPhaseTrack phases={[]} generatedAt={GEN} terminal={false} />,
    );
    expect(text(empty.container)).toBe("");

    const { container } = renderWrapped(
      <WorkflowRunPhaseTrack
        generatedAt={GEN}
        terminal={false}
        phases={[
          {
            name: "调研",
            state: "done",
            rounds: 2,
            nodesSettled: 3,
            nodesRunning: 0,
            enteredAt: GEN - 120_000,
            exitedAt: GEN - 55_000,
          },
          {
            name: "开发",
            state: "current",
            rounds: 1,
            nodesSettled: 1,
            nodesRunning: 2,
            enteredAt: GEN - 90_000,
          },
          { name: "收尾", state: "ahead", rounds: 0, nodesSettled: 0, nodesRunning: 0 },
        ]}
      />,
    );
    const body = text(container);
    expect(byTestId(container, "workflow-run-phases")).not.toBeNull();
    expect(body).toContain("调研");
    expect(body).toContain("已完成");
    expect(body).toContain("2 轮");
    expect(body).toContain("3 步已结算");
    expect(body).toContain("1m 05s");
    expect(body).toContain("开发");
    expect(body).toContain("进行中");
    expect(body).toContain("2 步运行中");
    expect(body).toContain("已进行 1m 30s");
    expect(body).toContain("收尾");
    expect(body).toContain("待开始");
  });

  it("终态 run 里在跑的格子读「未完结」且没有离开时刻就不报已进行时长", () => {
    const { container } = renderWrapped(
      <WorkflowRunPhaseTrack
        generatedAt={GEN}
        terminal={true}
        phases={[
          {
            name: "烂尾阶段",
            state: "unfinished",
            rounds: 1,
            nodesSettled: 0,
            nodesRunning: 2,
            enteredAt: GEN - 90_000,
          },
        ]}
      />,
    );
    const body = text(container);
    expect(body).toContain("未完结");
    expect(body).toContain("2 步未完结");
    expect(body).not.toContain("已进行");
  });

  it("没有快照时刻时活着的阶段不报时长（不拿阅读时刻冒充）", () => {
    const { container } = renderWrapped(
      <WorkflowRunPhaseTrack
        terminal={false}
        generatedAt={undefined}
        phases={[
          {
            name: "无钟阶段",
            state: "current",
            rounds: 1,
            nodesSettled: 0,
            nodesRunning: 1,
            enteredAt: GEN - 90_000,
          },
        ]}
      />,
    );
    expect(text(container)).toContain("无钟阶段");
    expect(text(container)).not.toContain("已进行");
  });

  it("经 display 联接时阶段轨出现在正文里", () => {
    const { container } = renderRenderer(
      GetWorkflowRunToolCallBlock,
      {
        toolName: "GetWorkflowRun",
        raw: rawWithDisplay(
          getRunDisplay({
            status: "running",
            generatedAt: GEN,
            phases: [
              {
                name: "联接阶段",
                state: "current",
                rounds: 1,
                nodesSettled: 2,
                nodesRunning: 1,
                enteredAt: GEN - 10_000,
              },
            ],
          }),
        ),
      },
      { forceOpen: true },
    );
    expect(byTestId(container, "workflow-run-phases")?.textContent).toContain("联接阶段");
  });
});

describe("GetWorkflowRun 情势截面（健康行）", () => {
  it("直接渲染：进展/并发/限流原因/停滞三态/连续失败/缓存逐格出现", () => {
    const healthy = renderWrapped(
      <WorkflowRunHealthLine
        generatedAt={GEN}
        terminal={false}
        health={{
          lastProgressAt: GEN - 30_000,
          concurrency: { effective: 2, cap: 4, reason: "rate_limited", since: GEN - 120_000 },
          consecutiveFailures: 2,
          cachedSteps: 3,
          pendingQuestionsKnown: true,
        }}
      />,
    );
    const body = text(healthy.container);
    expect(body).toContain("最近进展 30s 前");
    expect(body).toContain("并发 2/4");
    expect(body).toContain("限流");
    expect(body).toContain("2m 00s 前起");
    expect(body).toContain("未停滞");
    expect(body).toContain("连续失败 2 次");
    expect(body).toContain("3 步命中缓存");
  });

  it("停滞有钟报时长、无钟只报停滞；未知限流原因原样显示", () => {
    const withClock = renderWrapped(
      <WorkflowRunHealthLine
        generatedAt={GEN}
        terminal={false}
        health={{
          stalledSince: GEN - 180_000,
          concurrency: { effective: 1, cap: 2, reason: "mystery_reason" },
          consecutiveFailures: 1,
          cachedSteps: 0,
          pendingQuestionsKnown: true,
        }}
      />,
    );
    expect(text(withClock.container)).toContain("已停滞，3m 00s 前起");
    expect(text(withClock.container)).toContain("mystery_reason");
    expect(text(withClock.container)).toContain("连续失败 1 次");
    // since 缺席（无时刻）不画「前起」格；cachedSteps=0 不上屏。
    expect(text(withClock.container)).not.toContain("步命中缓存");

    const noClock = renderWrapped(
      <WorkflowRunHealthLine
        generatedAt={undefined}
        terminal={false}
        health={{
          stalledSince: GEN - 180_000,
          consecutiveFailures: 0,
          cachedSteps: 0,
          pendingQuestionsKnown: true,
        }}
      />,
    );
    expect(text(noClock.container)).toContain("已停滞");
    expect(text(noClock.container)).not.toContain("前起");
  });

  it("终态换成残留说明（单/多步骤措辞不同），且整行无读数时整块缺席", () => {
    const one = renderWrapped(
      <WorkflowRunHealthLine
        generatedAt={GEN}
        terminal={true}
        health={{
          consecutiveFailures: 0,
          cachedSteps: 0,
          leftoverRunning: 1,
          pendingQuestionsKnown: true,
        }}
      />,
    );
    expect(byTestId(one.container, "workflow-run-leftover")?.textContent).toContain(
      "标着运行中的那一步是已退出进程的残留",
    );
    expect(text(one.container)).not.toContain("未停滞");

    const many = renderWrapped(
      <WorkflowRunHealthLine
        generatedAt={GEN}
        terminal={true}
        health={{
          consecutiveFailures: 0,
          cachedSteps: 0,
          leftoverRunning: 3,
          pendingQuestionsKnown: true,
        }}
      />,
    );
    expect(text(many.container)).toContain("标着运行中的 3 步是已退出进程的残留");

    const nothing = renderWrapped(
      <WorkflowRunHealthLine
        generatedAt={GEN}
        terminal={true}
        health={{ consecutiveFailures: 0, cachedSteps: 0, pendingQuestionsKnown: true }}
      />,
    );
    expect(text(nothing.container)).toBe("");
  });
});

describe("GetWorkflowRun 情势截面（子代理花名册）", () => {
  it("空名册不渲染；匿名子代理留空名字只留地址，tokens=0 不上屏", () => {
    const empty = renderWrapped(<WorkflowRunSubagentRoster subagents={[]} generatedAt={GEN} />);
    expect(text(empty.container)).toBe("");

    const { container } = renderWrapped(
      <WorkflowRunSubagentRoster
        generatedAt={GEN}
        subagents={[
          {
            siteId: "site-anon",
            ordinal: 1,
            state: "idle",
            stepsSettled: 0,
            stepsFailed: 0,
            tokens: 0,
          },
        ]}
      />,
    );
    const body = text(container);
    expect(body).toContain("site-anon@1");
    expect(body).toContain("空闲");
    expect(body).not.toContain("tokens");
  });

  it("执行中：阶段、已进行时长、轮次、工具调用、最后工具、任务行与 tokens 全在场", () => {
    const { container } = renderWrapped(
      <WorkflowRunSubagentRoster
        generatedAt={GEN}
        subagents={[
          {
            siteId: "site-exec",
            ordinal: 2,
            name: "研究员",
            state: "executing",
            phaseName: "Plan",
            instructionsHead: "搜集竞品资料",
            startedAt: GEN - 45_000,
            turn: 3,
            toolCalls: 1,
            lastTool: { name: "Read", target: "a.ts", at: GEN - 5_000 },
            stepsSettled: 0,
            stepsFailed: 0,
            tokens: 5300,
          },
        ]}
      />,
    );
    const body = text(container);
    expect(body).toContain("研究员");
    expect(body).toContain("site-exec@2");
    expect(body).toContain("执行中");
    expect(body).toContain("阶段 Plan");
    expect(body).toContain("这一步已进行 45s");
    expect(body).toContain("第 3 轮");
    expect(body).toContain("1 次工具调用");
    expect(body).toContain("最后 Read a.ts 5s 前");
    expect(body).toContain("任务：搜集竞品资料");
    expect(body).toContain("5.3k tokens");
  });

  it("在飞的 ask 一个读数也没有时退回已结算步数，不留只有相位词的空行", () => {
    const { container } = renderWrapped(
      <WorkflowRunSubagentRoster
        generatedAt={GEN}
        subagents={[
          {
            siteId: "site-old",
            ordinal: 1,
            state: "executing",
            instructionsHead: "老 journal 的任务",
            stepsSettled: 2,
            stepsFailed: 0,
            tokens: 0,
          },
        ]}
      />,
    );
    expect(text(container)).toContain("2 步");
    expect(text(container)).not.toContain("这一步已进行");
  });

  it("等待：槽位/退避原因、已等时长、重试倒计时各自独立出现，缺原因也报已有读数", () => {
    const { container } = renderWrapped(
      <WorkflowRunSubagentRoster
        generatedAt={GEN}
        subagents={[
          {
            siteId: "site-wait",
            ordinal: 1,
            state: "waiting",
            waitCause: "slot",
            waitSince: GEN - 20_000,
            retryAfterMs: 90_000,
            stepsSettled: 0,
            stepsFailed: 0,
            tokens: 0,
          },
          {
            siteId: "site-wait2",
            ordinal: 1,
            state: "waiting",
            retryAfterMs: 5_000,
            stepsSettled: 0,
            stepsFailed: 0,
            tokens: 0,
          },
        ]}
      />,
    );
    const body = text(container);
    expect(body).toContain("等待中");
    expect(body).toContain("等待槽位");
    expect(body).toContain("已等 20s");
    expect(body).toContain("1m 30s 后重试");
    expect(body).toContain("5s 后重试");
    expect(body).not.toContain("退避中");
  });

  it("停驻：有 qid 报等哪个问题（不报停驻前旧进度），无 qid 只报已结算步数", () => {
    const { container } = renderWrapped(
      <WorkflowRunSubagentRoster
        generatedAt={GEN}
        subagents={[
          {
            siteId: "site-park",
            ordinal: 1,
            state: "parked",
            parkedOn: "q-9",
            startedAt: GEN - 600_000,
            turn: 7,
            stepsSettled: 3,
            stepsFailed: 0,
            tokens: 0,
          },
          {
            siteId: "site-park2",
            ordinal: 1,
            state: "parked",
            startedAt: GEN - 600_000,
            stepsSettled: 4,
            stepsFailed: 1,
            tokens: 0,
          },
        ]}
      />,
    );
    const body = text(container);
    expect(body).toContain("停驻");
    expect(body).toContain("等待问题 q-9 的答复");
    expect(body).not.toContain("这一步已进行");
    expect(body).toContain("4 步");
    expect(body).toContain("1 步失败");
  });

  it("未完结：在飞的 ask 报「停止时仍在执行」，没有在飞读数时报已结算步数", () => {
    const { container } = renderWrapped(
      <WorkflowRunSubagentRoster
        generatedAt={GEN}
        subagents={[
          {
            siteId: "site-unfin",
            ordinal: 1,
            state: "unfinished",
            startedAt: GEN - 10_000,
            stepsSettled: 5,
            stepsFailed: 0,
            tokens: 0,
          },
          {
            siteId: "site-unfin2",
            ordinal: 1,
            state: "unfinished",
            stepsSettled: 1,
            stepsFailed: 0,
            tokens: 0,
          },
          {
            siteId: "site-done",
            ordinal: 1,
            state: "done",
            stepsSettled: 0,
            stepsFailed: 0,
            tokens: 0,
          },
        ]}
      />,
    );
    const body = text(container);
    expect(body).toContain("停止时仍在执行");
    expect(body).toContain("未完结");
    expect(body).toContain("1 步");
    expect(body).toContain("site-done@1");
  });

  it("经 display 联接时花名册与健康行同时出现在正文里", () => {
    const { container } = renderRenderer(
      GetWorkflowRunToolCallBlock,
      {
        toolName: "GetWorkflowRun",
        raw: rawWithDisplay(
          getRunDisplay({
            status: "running",
            generatedAt: GEN,
            subagents: [
              {
                siteId: "site-x",
                ordinal: 1,
                name: "工程师",
                state: "executing",
                stepsSettled: 0,
                stepsFailed: 0,
                tokens: 100,
              },
            ],
            health: {
              lastProgressAt: GEN - 5_000,
              consecutiveFailures: 0,
              cachedSteps: 0,
              pendingQuestionsKnown: true,
            },
          }),
        ),
      },
      { forceOpen: true },
    );
    expect(byTestId(container, "workflow-run-subagents")?.textContent).toContain("工程师");
    expect(byTestId(container, "workflow-run-health")?.textContent).toContain("最近进展 5s 前");
  });
});
