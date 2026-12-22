// @vitest-environment jsdom
import { act } from "react";
import { describe, expect, it, vi } from "bun:test";
import { EvalWorkflowSnippetToolCallBlock } from "../../../packages/ui/src/ToolCallBlocks/renderers/eval-workflow-snippet.js";
import {
  byTestId,
  evalDisplay,
  makeContext,
  makePlatform,
  makeToolCall,
  rawWithDisplay,
  renderRenderer,
  renderWrapped,
  text,
  wrap,
} from "./harness.js";

async function copyFirst(container: HTMLElement): Promise<void> {
  const copy = container.querySelector<HTMLButtonElement>('button[aria-label="复制代码"]');
  if (!copy) throw new Error("片段结果没有可用的复制按钮");
  await act(async () => {
    copy.click();
  });
}

describe("EvalWorkflowSnippet：运行中", () => {
  it("验证中种类词 + 整秒时长；展开是运行中的代码面板，复制给出代码原文", async () => {
    const platform = makePlatform();
    const code = "const answer = 42;";
    const { container } = renderRenderer(
      EvalWorkflowSnippetToolCallBlock,
      {
        toolName: "EvalWorkflowSnippet",
        status: "in_progress",
        input: { code },
        startedAt: Date.now() + 1_000,
      },
      { isRunning: true, forceOpen: true },
      platform.service,
    );
    const body = text(container);
    expect(body).toContain("正在运行工作流片段");
    expect(body).toContain("0s");
    expect(byTestId(container, "snippet-running-code")).not.toBeNull();
    await copyFirst(container);
    expect(platform.clipboard).toEqual([code]);
  });

  it("即使服务端不推新帧，片段计时也按整秒刷新；结算后锁定为结果耗时", () => {
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
    try {
      const call = makeToolCall({
        toolName: "EvalWorkflowSnippet",
        status: "in_progress",
        startedAt: Date.now(),
      });
      const { container, rerender, unmount } = renderWrapped(
        <EvalWorkflowSnippetToolCallBlock {...makeContext(call, { isRunning: true })} />,
      );
      expect(text(container)).toContain("0s");
      act(() => {
        vi.advanceTimersByTime(2_900);
      });
      expect(text(container)).toContain("2s");
      rerender(
        wrap(
          <EvalWorkflowSnippetToolCallBlock
            {...makeContext({
              ...call,
              status: "completed",
              raw: rawWithDisplay(
                evalDisplay({
                  durationMs: 2_917,
                  response: "The snippet completed in 2917ms.\nIt returned no value.",
                }),
              ),
            })}
          />,
        ),
      );
      act(() => {
        vi.advanceTimersByTime(4_000);
      });
      expect(text(container)).toContain("2917ms");
      expect(text(container)).not.toMatch(/\d+s/);
      unmount();
    } finally {
      vi.useRealTimers();
    }
  });

  it("还没有代码与开始时刻时只有种类词，没有时长也没有展开入口", () => {
    const { container } = renderRenderer(
      EvalWorkflowSnippetToolCallBlock,
      { toolName: "EvalWorkflowSnippet", status: "in_progress", input: {} },
      { isRunning: true, forceOpen: true },
    );
    expect(text(container)).toContain("正在运行工作流片段");
    expect(byTestId(container, "snippet-running-code")).toBeNull();
    expect(text(container)).not.toContain("0s");
  });

  it("代码是空白串时不渲染运行面板（trim 后为空的代码不冒充内容）", () => {
    const { container } = renderRenderer(
      EvalWorkflowSnippetToolCallBlock,
      {
        toolName: "EvalWorkflowSnippet",
        status: "in_progress",
        input: { code: "   " },
        startedAt: Date.now() + 1_000,
      },
      { isRunning: true, forceOpen: true },
    );
    expect(byTestId(container, "snippet-running-code")).toBeNull();
  });
});

describe("EvalWorkflowSnippet：成功完成", () => {
  it("对象返回值格式化成 JSON 面板，时长是精确毫秒；日志尾巴不进结果面板", async () => {
    const platform = makePlatform();
    const response =
      'The snippet completed in 42ms.\nReturn value:\n{"answer":42}\n\nLogs:\n- 第一行日志\n- 第二行日志';
    const { container } = renderRenderer(
      EvalWorkflowSnippetToolCallBlock,
      {
        toolName: "EvalWorkflowSnippet",
        raw: rawWithDisplay(
          evalDisplay({ response, logs: ["第一行日志", "第二行日志"], durationMs: 42 }),
        ),
      },
      { forceOpen: true },
      platform.service,
    );
    const body = text(container);
    expect(body).toContain("工作流片段");
    expect(body).toContain("42ms");
    expect(byTestId(container, "snippet-result")).not.toBeNull();
    expect(body).not.toContain("第一行日志");
    await copyFirst(container);
    expect(platform.clipboard).toEqual(['{\n  "answer": 42\n}']);
  });

  it("纯文本返回值原样进面板；没有返回值时无面板也无展开入口", async () => {
    const platform = makePlatform();
    const plain = renderRenderer(
      EvalWorkflowSnippetToolCallBlock,
      {
        toolName: "EvalWorkflowSnippet",
        raw: rawWithDisplay(
          evalDisplay({
            response: "The snippet completed in 9ms.\nReturn value:\n纯文本结论",
            durationMs: 9,
          }),
        ),
      },
      { forceOpen: true },
      platform.service,
    );
    await copyFirst(plain.container);
    expect(platform.clipboard).toEqual(["纯文本结论"]);

    const noValue = renderRenderer(
      EvalWorkflowSnippetToolCallBlock,
      {
        toolName: "EvalWorkflowSnippet",
        raw: rawWithDisplay(
          evalDisplay({
            response: "The snippet completed in 7ms.\nIt returned no value.",
            durationMs: 7,
          }),
        ),
      },
      { forceOpen: true },
    );
    expect(text(noValue.container)).toContain("7ms");
    expect(byTestId(noValue.container, "snippet-result")).toBeNull();
    expect(text(noValue.container)).not.toContain("It returned no value");
  });

  it("截断的成功结果在面板下明说部分已省略", () => {
    const { container } = renderRenderer(
      EvalWorkflowSnippetToolCallBlock,
      {
        toolName: "EvalWorkflowSnippet",
        raw: rawWithDisplay(
          evalDisplay({
            response: "The snippet completed in 3ms.\nReturn value:\n[1,2,3]",
            durationMs: 3,
            truncated: true,
          }),
        ),
      },
      { forceOpen: true },
    );
    expect(text(container)).toContain("部分诊断已省略。");
  });

  it("没有 display 时输出文本就是结果（老载荷）", async () => {
    const platform = makePlatform();
    const { container } = renderRenderer(
      EvalWorkflowSnippetToolCallBlock,
      { toolName: "EvalWorkflowSnippet", output: "老载荷的文本结果" },
      { forceOpen: true },
      platform.service,
    );
    expect(byTestId(container, "snippet-result")).not.toBeNull();
    await copyFirst(container);
    expect(platform.clipboard).toEqual(["老载荷的文本结果"]);
  });
});

describe("EvalWorkflowSnippet：失败完成", () => {
  const compileErrorResponse =
    "The snippet has errors:\nF:/abs/path/wf.ts:2:3 - 类型错误\n\nNOTE: The snippet was NOT executed — fix the errors above and call the tool again.";

  it("编译失败：诊断卡 + 日志 + 代码折叠；给模型的全文（含绝对路径）不进聊天区", () => {
    const { container } = renderRenderer(
      EvalWorkflowSnippetToolCallBlock,
      {
        toolName: "EvalWorkflowSnippet",
        input: { code: "const broken = ;" },
        raw: rawWithDisplay(
          evalDisplay({
            ok: false,
            response: compileErrorResponse,
            durationMs: 5,
            diagnostics: [{ line: 2, column: 3, code: 2339, message: "类型错误" }],
            logs: ["执行前的日志"],
            truncated: true,
          }),
        ),
      },
      { forceOpen: true },
    );
    const body = text(container);
    expect(body).toContain("执行失败");
    expect(byTestId(container, "workflow-snippet-body")).not.toBeNull();
    expect(byTestId(container, "workflow-compiler-feedback")?.textContent).toContain("L2:C3");
    expect(byTestId(container, "snippet-logs")?.textContent).toContain("执行前的日志");
    const codeDetails = byTestId(container, "snippet-code");
    expect(codeDetails?.textContent).toContain("代码");
    expect(body).toContain("部分诊断已省略。");
    expect(body).not.toContain("NOT executed");
    expect(body).not.toContain("F:/abs/path");
    // 失败时不显示时长（精确毫秒只属于成功口径）。
    expect(body).not.toContain("5ms");
  });

  it("运行期失败：响应原文进失败值面板，日志为空时没有日志区、没有代码也没有诊断卡", async () => {
    const platform = makePlatform();
    const { container } = renderRenderer(
      EvalWorkflowSnippetToolCallBlock,
      {
        toolName: "EvalWorkflowSnippet",
        raw: rawWithDisplay(
          evalDisplay({
            ok: false,
            response: "The snippet failed (Error: boom)\n堆栈第一行",
            durationMs: 11,
          }),
        ),
      },
      { forceOpen: true },
      platform.service,
    );
    expect(text(container)).toContain("执行失败");
    expect(byTestId(container, "snippet-result")).not.toBeNull();
    expect(byTestId(container, "snippet-logs")).toBeNull();
    expect(byTestId(container, "snippet-code")).toBeNull();
    expect(byTestId(container, "workflow-compiler-feedback")).toBeNull();
    await copyFirst(container);
    expect(platform.clipboard).toEqual(["The snippet failed (Error: boom)\n堆栈第一行"]);
  });

  it("工具状态失败但无 display：输出作失败值，代码折叠在场，错误文案进状态提示", async () => {
    const platform = makePlatform();
    const { container } = renderRenderer(
      EvalWorkflowSnippetToolCallBlock,
      {
        toolName: "EvalWorkflowSnippet",
        status: "failed",
        input: { code: "throw new Error('x')" },
        output: "片段在运行时炸了",
      },
      { forceOpen: true },
      platform.service,
    );
    expect(text(container)).toContain("执行失败");
    expect(byTestId(container, "snippet-code")).not.toBeNull();
    await copyFirst(container);
    expect(platform.clipboard).toEqual(["片段在运行时炸了"]);
  });

  it("失败且只有诊断时展开入口靠诊断成立，错误全文不重复上屏", () => {
    const { container } = renderRenderer(
      EvalWorkflowSnippetToolCallBlock,
      {
        toolName: "EvalWorkflowSnippet",
        raw: rawWithDisplay(
          evalDisplay({
            ok: false,
            response: compileErrorResponse,
            diagnostics: [{ line: 1, column: 1, code: 9001, message: "唯一诊断" }],
          }),
        ),
      },
      { forceOpen: true },
    );
    expect(byTestId(container, "workflow-compiler-feedback")?.textContent).toContain("唯一诊断");
    expect(text(container)).not.toContain("NOT executed");
  });
});

describe("EvalWorkflowSnippet：rerender 从运行中到完成", () => {
  it("同一行时长从整秒变成精确毫秒，种类词从验证中变成片段", () => {
    const toolId = "wf-eval-rerender";
    const startedAt = Date.now() + 1_000;
    const runningCall = makeToolCall({
      toolId,
      toolName: "EvalWorkflowSnippet",
      status: "in_progress",
      input: { code: "1+1" },
      startedAt,
    });
    const { container, rerender } = renderWrapped(
      <EvalWorkflowSnippetToolCallBlock {...makeContext(runningCall, { isRunning: true })} />,
    );
    expect(text(container)).toContain("正在运行工作流片段");
    expect(text(container)).toContain("0s");

    const doneCall = makeToolCall({
      toolId,
      toolName: "EvalWorkflowSnippet",
      input: { code: "1+1" },
      startedAt,
      raw: rawWithDisplay(
        evalDisplay({
          response: "The snippet completed in 42ms.\nReturn value:\n2",
          durationMs: 42,
        }),
      ),
    });
    rerender(wrap(<EvalWorkflowSnippetToolCallBlock {...makeContext(doneCall)} />));
    expect(text(container)).toContain("工作流片段");
    expect(text(container)).not.toContain("正在运行工作流片段");
    expect(text(container)).toContain("42ms");
  });
});
