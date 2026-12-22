// @vitest-environment jsdom
import { act } from "react";
import { describe, expect, it, vi } from "bun:test";
import {
  WorkflowDiagnosticsSection,
  isWorkflowAnalyzerRuleCode,
} from "../../../packages/ui/src/ToolCallBlocks/renderers/workflow-diagnostics.js";
import {
  WorkflowDraftLamp,
  WorkflowDraftOrdinal,
  WorkflowFeedbackContent,
  workflowDraftOrdinalShown,
} from "../../../packages/ui/src/ToolCallBlocks/renderers/workflow-draft-row.js";
import {
  WorkflowAmendsLine,
  WorkflowCardMetaLine,
} from "../../../packages/ui/src/ToolCallBlocks/renderers/WorkflowCardMetaLine.js";
import { WorkflowRetuneRow } from "../../../packages/ui/src/ToolCallBlocks/renderers/WorkflowRetuneRow.js";
import { byTestId, click, createDisplay, makePlatform, renderWrapped, text } from "./harness.js";

describe("WorkflowDiagnosticsSection", () => {
  const diag = (code: number, message = "有问题") => ({ line: 4, column: 6, code, message });

  it("空诊断整段不渲染", () => {
    const { container } = renderWrapped(<WorkflowDiagnosticsSection diagnostics={[]} />);
    expect(text(container)).toBe("");
  });

  it("计数：默认按条数；count 覆盖时显示总数（截断前的）。单条与多条走各自词条但文案同形", () => {
    const one = renderWrapped(<WorkflowDiagnosticsSection diagnostics={[diag(2339)]} />);
    expect(byTestId(one.container, "workflow-compiler-feedback-count")?.textContent).toBe("1 条");

    const truncatedTotal = renderWrapped(
      <WorkflowDiagnosticsSection diagnostics={[diag(2339)]} count={7} truncated />,
    );
    expect(
      byTestId(truncatedTotal.container, "workflow-compiler-feedback-count")?.textContent,
    ).toBe("7 条");
    expect(text(truncatedTotal.container)).toContain("部分诊断已省略。");
    expect(byTestId(truncatedTotal.container, "workflow-compiler-feedback-lede")).not.toBeNull();
  });

  it("行首是 L{line}:C{column}，码按段落显示：9001–9099 是分析器规则，其余是 TS 码", () => {
    expect(isWorkflowAnalyzerRuleCode(9000)).toBe(false);
    expect(isWorkflowAnalyzerRuleCode(9001)).toBe(true);
    expect(isWorkflowAnalyzerRuleCode(9099)).toBe(true);
    expect(isWorkflowAnalyzerRuleCode(9100)).toBe(false);
    expect(isWorkflowAnalyzerRuleCode(18048)).toBe(false);

    const { container } = renderWrapped(
      <WorkflowDiagnosticsSection
        diagnostics={[
          diag(9000, "边界外"),
          diag(9001, "规则一"),
          diag(9099, "规则二"),
          diag(18048, "TS 大码"),
        ]}
      />,
    );
    const body = text(container);
    expect(body).toContain("L4:C6");
    expect(body).toContain("TS9000");
    expect(body).toContain("规则 9001");
    expect(body).toContain("规则 9099");
    expect(body).toContain("TS18048");
    expect(body).toContain("边界外");
    expect(
      container.querySelectorAll('[data-testid="workflow-compiler-feedback-line"]'),
    ).toHaveLength(4);
  });

  it("lede：saved 来源点名文件，普通来源说交回模型", () => {
    const plain = renderWrapped(<WorkflowDiagnosticsSection diagnostics={[diag(1)]} />);
    expect(byTestId(plain.container, "workflow-compiler-feedback-lede")?.textContent).toContain(
      "反馈已交回模型，由它修改后重新提交",
    );
    const saved = renderWrapped(<WorkflowDiagnosticsSection diagnostics={[diag(1)]} saved />);
    expect(byTestId(saved.container, "workflow-compiler-feedback-lede")?.textContent).toContain(
      "保存的工作流文件未通过类型检查",
    );
    expect(byTestId(saved.container, "workflow-compiler-feedback-title")?.textContent).toBe(
      "编译反馈",
    );
  });
});

describe("WorkflowFeedbackContent", () => {
  const SCRIPT = "export const answer = 42;";

  it("有脚本有诊断：脚本块（复制给出原文）+ 诊断卡，无纯文本面板", async () => {
    const platform = makePlatform();
    const { container } = renderWrapped(
      <WorkflowFeedbackContent
        display={createDisplay({
          ok: false,
          errorCount: 1,
          diagnostics: [{ line: 1, column: 14, code: 2339, message: "类型不对" }],
        })}
        fallbackOutputText={null}
        saved={false}
        scriptText={SCRIPT}
      />,
      platform.service,
    );
    expect(byTestId(container, "workflow-script-codeblock")).not.toBeNull();
    expect(byTestId(container, "workflow-compiler-feedback")).not.toBeNull();
    expect(container.querySelector("pre")).toBeNull();
    const copy = container.querySelector('button[aria-label="复制代码"]');
    await act(async () => {
      (copy as HTMLElement).click();
    });
    expect(platform.clipboard).toEqual([SCRIPT]);
  });

  it("没有 display 时脚本照常显示，第二块是纯文本兜底；display 在场时纯文本被压掉", () => {
    const withBoth = renderWrapped(
      <WorkflowFeedbackContent
        display={null}
        fallbackOutputText="纯文本兜底正文"
        saved={false}
        scriptText={SCRIPT}
      />,
    );
    expect(byTestId(withBoth.container, "workflow-script-codeblock")).not.toBeNull();
    expect(text(withBoth.container)).toContain("纯文本兜底正文");
    expect(byTestId(withBoth.container, "workflow-compiler-feedback")).toBeNull();

    const withDisplay = renderWrapped(
      <WorkflowFeedbackContent
        display={createDisplay({ ok: true })}
        fallbackOutputText="不该出现的兜底"
        saved={false}
        scriptText={SCRIPT}
      />,
    );
    expect(text(withDisplay.container)).not.toContain("不该出现的兜底");
    expect(byTestId(withDisplay.container, "workflow-compiler-feedback")).toBeNull();
  });

  it("没有脚本也没有兜底也没有诊断时整块是空壳（外层 mb-2 还在）", () => {
    const { container } = renderWrapped(
      <WorkflowFeedbackContent
        display={null}
        fallbackOutputText={null}
        saved={false}
        scriptText={undefined}
      />,
    );
    expect(text(container)).toBe("");
  });
});

describe("稿号与空环灯", () => {
  it("workflowDraftOrdinalShown：编不过总是编号、在途第 2 稿起编号、其余不编号", () => {
    expect(
      workflowDraftOrdinalShown(undefined, { compileErrors: true, inFlight: true }),
    ).toBeUndefined();
    expect(
      workflowDraftOrdinalShown(
        { ordinal: 1, superseded: false },
        { compileErrors: true, inFlight: false },
      ),
    ).toBe(1);
    expect(
      workflowDraftOrdinalShown(
        { ordinal: 1, superseded: false },
        { compileErrors: false, inFlight: true },
      ),
    ).toBeUndefined();
    expect(
      workflowDraftOrdinalShown(
        { ordinal: 2, superseded: true },
        { compileErrors: false, inFlight: true },
      ),
    ).toBe(2);
    expect(
      workflowDraftOrdinalShown(
        { ordinal: 4, superseded: false },
        { compileErrors: false, inFlight: false },
      ),
    ).toBeUndefined();
  });

  it("Ordinal 画「第 n 稿」；Lamp 的 data 标记随 superseded 切换", () => {
    const ordinal = renderWrapped(<WorkflowDraftOrdinal ordinal={5} />);
    expect(byTestId(ordinal.container, "workflow-draft-ordinal")?.textContent).toBe("第 5 稿");

    const open = renderWrapped(<WorkflowDraftLamp superseded={false} />);
    expect(byTestId(open.container, "workflow-draft-lamp")?.getAttribute("data-draft-lamp")).toBe(
      "open",
    );
    const settled = renderWrapped(<WorkflowDraftLamp superseded />);
    expect(
      byTestId(settled.container, "workflow-draft-lamp")?.getAttribute("data-draft-lamp"),
    ).toBe("settled");
    // 两盏灯视觉颜色不同（testid 同、class 不同）——状态不只靠颜色，data 标记是第二通道。
    expect(byTestId(open.container, "workflow-draft-lamp")?.className).not.toBe(
      byTestId(settled.container, "workflow-draft-lamp")?.className,
    );
  });
});

describe("WorkflowCardMetaLine / WorkflowAmendsLine", () => {
  it("标记、值 title 与注记：flag 缺席时没有 flag 属性，有注记时以 · 隔开", () => {
    const bare = renderWrapped(
      <WorkflowCardMetaLine marker="amends" label="调整 run" value="run-1" />,
    );
    expect(bare.container.querySelector('[data-workflow-card-amends="true"]')).not.toBeNull();
    expect(bare.container.querySelector("[data-workflow-card-amends-script-inherited]")).toBeNull();
    expect(text(bare.container)).toContain("调整 run");
    expect(text(bare.container)).toContain("run-1");
    expect(bare.container.querySelector('[title="run-1"]')).not.toBeNull();
    expect(text(bare.container)).not.toContain("脚本不变");

    const noted = renderWrapped(
      <WorkflowCardMetaLine
        marker="saved-source"
        label="已保存的工作流"
        value="模板名"
        title="wf/path.ts"
        note="项目"
        flag="extra"
      />,
    );
    expect(
      noted.container.querySelector('[data-workflow-card-saved-source="true"]'),
    ).not.toBeNull();
    expect(
      noted.container.querySelector('[data-workflow-card-saved-source-extra="true"]'),
    ).not.toBeNull();
    expect(noted.container.querySelector('[title="wf/path.ts"]')).not.toBeNull();
    expect(text(noted.container)).toContain("· 项目");
  });

  it("AmendsLine：脚本沿用时多一句「脚本不变」并打标记，不沿用时只有 lineage", () => {
    const plain = renderWrapped(<WorkflowAmendsLine runId="run-9" />);
    expect(text(plain.container)).toContain("调整 run");
    expect(text(plain.container)).toContain("run-9");
    expect(text(plain.container)).not.toContain("脚本不变");
    expect(
      plain.container.querySelector("[data-workflow-card-amends-script-inherited]"),
    ).toBeNull();

    const kept = renderWrapped(<WorkflowAmendsLine runId="run-9" scriptInherited />);
    expect(text(kept.container)).toContain("脚本不变");
    expect(
      kept.container.querySelector('[data-workflow-card-amends-script-inherited="true"]'),
    ).not.toBeNull();
  });
});

describe("WorkflowRetuneRow（就地调并发上限的设置行）", () => {
  it("requested 为 null 或等于默认时读作「上限恢复为默认」", () => {
    const resettled = renderWrapped(
      <WorkflowRetuneRow runId="run-1" requested={null} defaultConcurrency={4} />,
    );
    expect(text(resettled.container)).toContain("已调整设置");
    expect(text(resettled.container)).toContain("上限恢复为默认");

    const equalDefault = renderWrapped(
      <WorkflowRetuneRow runId="run-1" requested={4} defaultConcurrency={4} />,
    );
    expect(text(equalDefault.container)).toContain("上限恢复为默认");
  });

  it("请求具体的数时念那个数（高于默认也一样）；默认未知时也照念请求值", () => {
    const raised = renderWrapped(
      <WorkflowRetuneRow runId="run-2" requested={8} defaultConcurrency={4} />,
    );
    const row = raised.container.querySelector('[data-testid="workflow-retune-row"]');
    expect(row?.getAttribute("data-workflow-retune-run-id")).toBe("run-2");
    expect(text(raised.container)).toContain("最多 8 个同时运行");

    const unknownDefault = renderWrapped(<WorkflowRetuneRow runId="run-3" requested={2} />);
    expect(text(unknownDefault.container)).toContain("最多 2 个同时运行");
  });

  it("已应用的调整可以经由按钮打开原实例；没有宿主打开能力时只读", () => {
    const onOpen = vi.fn();
    const clickable = renderWrapped(
      <WorkflowRetuneRow runId="run-4" requested={3} onOpen={onOpen} />,
    );
    const row = clickable.container.querySelector('[data-testid="workflow-retune-row"]');
    expect(row?.tagName).toBe("BUTTON");
    click(row!);
    expect(onOpen).toHaveBeenCalledTimes(1);

    const record = renderWrapped(<WorkflowRetuneRow runId="run-5" requested={3} />);
    const recordRow = record.container.querySelector('[data-testid="workflow-retune-row"]');
    expect(recordRow?.tagName).toBe("DIV");
    expect(recordRow?.querySelector("button")).toBeNull();
    expect(text(record.container)).toContain("最多 3 个同时运行");
  });
});
