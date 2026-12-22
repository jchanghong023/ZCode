// @vitest-environment jsdom
import { describe, expect, it } from "bun:test";
import type { ToolCallSavedWorkflowListDisplay } from "../../../packages/shared/src/zcode-protocol-v4/index.js";
import {
  SaveWorkflowToolCallBlock,
  readSaveWorkflowInput,
} from "../../../packages/ui/src/ToolCallBlocks/renderers/save-workflow.js";
import { ListSavedWorkflowsToolCallBlock } from "../../../packages/ui/src/ToolCallBlocks/renderers/list-saved-workflows.js";
import {
  ListSavedWorkflowsPresentation,
  readListSavedWorkflowsResult,
} from "../../../packages/ui/src/ToolCallBlocks/renderers/list-saved-workflows-presentation.js";
import {
  clickRowToggle,
  makeContext,
  makeToolCall,
  rawWithDisplay,
  renderRenderer,
  renderWrapped,
  text,
} from "./harness.js";

describe("SaveWorkflow 卡：折叠行徽标与展开明细", () => {
  it("全局覆盖：名字在折叠行，覆盖+全局徽标在旁，展开见说明/作用域/落点/何时用", () => {
    const { container } = renderRenderer(
      SaveWorkflowToolCallBlock,
      {
        toolName: "SaveWorkflow",
        input: {
          name: "周报助手",
          description: "每周生成周报",
          whenToUse: "到了周五复盘时",
          path: "F:/work/workflows/weekly.md",
          scope: "global",
          overwrite: true,
        },
      },
      { forceOpen: true },
    );
    const body = text(container);
    expect(body).toContain("已保存工作流");
    expect(body).toContain("周报助手");
    expect(container.querySelector('[data-workflow-overwrite-badge="true"]')?.textContent).toBe(
      "覆盖",
    );
    expect(container.querySelector('[data-workflow-scope-badge="global"]')?.textContent).toBe(
      "全局",
    );
    expect(body).toContain("每周生成周报");
    expect(body).toContain("作用域");
    expect(body).toContain("全局 · 对所有项目可见");
    expect(body).toContain("F:/work/workflows/weekly.md");
    expect(body).toContain("到了周五复盘时");
  });

  it("项目档不加全局徽标；遮蔽事实两种措辞照实显示", () => {
    const hides = renderRenderer(
      SaveWorkflowToolCallBlock,
      {
        toolName: "SaveWorkflow",
        input: { name: "甲", scope: "project", shadowing: "hides_global", path: "p/a.md" },
      },
      { forceOpen: true },
    );
    expect(hides.container.querySelector("[data-workflow-scope-badge]")).toBeNull();
    expect(text(hides.container)).toContain("项目");
    expect(text(hides.container)).toContain("同名的全局工作流将被这一份遮蔽");

    const hidden = renderRenderer(
      SaveWorkflowToolCallBlock,
      {
        toolName: "SaveWorkflow",
        input: { name: "乙", scope: "global", shadowing: "hidden_by_project" },
      },
      { forceOpen: true },
    );
    expect(text(hidden.container)).toContain("本项目里已有同名工作流，在这里会遮蔽它");
    // 未知作用域不编造作用域行。
    const unknown = renderRenderer(
      SaveWorkflowToolCallBlock,
      { toolName: "SaveWorkflow", input: { name: "丙", scope: "workspace" } },
      { forceOpen: true },
    );
    expect(text(unknown.container)).not.toContain("全局 · 对所有项目可见");
    expect(text(unknown.container)).not.toContain("作用域");
  });

  it("运行中种类词是「正在保存」；无名字退回兜底名；无明细时没有展开内容", () => {
    const running = renderRenderer(
      SaveWorkflowToolCallBlock,
      { toolName: "SaveWorkflow", input: { name: "丁" }, status: "in_progress" },
      { isRunning: true, forceOpen: true },
    );
    expect(text(running.container)).toContain("正在保存工作流");
    expect(text(running.container)).toContain("丁");

    const bare = renderRenderer(
      SaveWorkflowToolCallBlock,
      { toolName: "SaveWorkflow", input: undefined },
      { forceOpen: true },
    );
    expect(text(bare.container)).toContain("工作流脚本");
    expect(bare.container.querySelector("pre")).toBeNull();

    // kindLabelOverride 覆盖种类词（宿主摘要行）。
    const overridden = renderRenderer(
      SaveWorkflowToolCallBlock,
      { toolName: "SaveWorkflow", input: { name: "戊" } },
      { kindLabelOverride: "宿主种类词" },
    );
    expect(text(overridden.container)).toContain("宿主种类词");
    expect(text(overridden.container)).not.toContain("已保存工作流");
  });

  it("折叠时明细不在场，点行展开后出现、再点收起（真实开关）", () => {
    const { container } = renderRenderer(SaveWorkflowToolCallBlock, {
      toolName: "SaveWorkflow",
      input: { name: "己", description: "展开才看得到这句", path: "p/b.md" },
    });
    expect(text(container)).not.toContain("展开才看得到这句");
    expect(container.querySelector('[aria-label="展开工具详情"]')).not.toBeNull();
    clickRowToggle(container);
    expect(text(container)).toContain("展开才看得到这句");
    expect(container.querySelector('[aria-label="收起工具详情"]')).not.toBeNull();
    clickRowToggle(container);
    expect(container.querySelector('[aria-label="展开工具详情"]')).not.toBeNull();
  });
});

describe("readSaveWorkflowInput 数据转换", () => {
  it("非记录入参读出全空形状，空白串不冒充名字", () => {
    const empty = {
      name: undefined,
      description: undefined,
      whenToUse: undefined,
      path: undefined,
      scope: undefined,
      shadowing: undefined,
      overwrite: false,
      script: undefined,
      args: [],
    };
    expect(readSaveWorkflowInput(undefined)).toEqual(empty);
    expect(readSaveWorkflowInput("name")).toEqual(empty);
    expect(readSaveWorkflowInput([1, 2])).toEqual(empty);
    expect(readSaveWorkflowInput({ name: "  ", overwrite: "true", shadowing: "other" })).toEqual(
      empty,
    );
  });

  it("args 声明只收记录成员；required 只认 true；default 在场与否可分辨", () => {
    const parsed = readSaveWorkflowInput({
      name: " 丁 ",
      script: "code();",
      args: {
        topic: { type: " string ", description: " 主题 ", required: true, default: false },
        count: { type: "number", required: "yes" },
        junk: "not-a-record",
        blanks: { type: "  ", description: "" },
      },
    });
    expect(parsed.name).toBe("丁");
    expect(parsed.script).toBe("code();");
    expect(parsed.args).toEqual([
      {
        name: "topic",
        type: "string",
        description: "主题",
        required: true,
        hasDefault: true,
        defaultValue: false,
      },
      {
        name: "count",
        type: "number",
        description: undefined,
        required: false,
        hasDefault: false,
        defaultValue: undefined,
      },
      {
        name: "blanks",
        type: undefined,
        description: undefined,
        required: false,
        hasDefault: false,
        defaultValue: undefined,
      },
    ]);
    expect(readSaveWorkflowInput({ args: [] }).args).toEqual([]);
    expect(readSaveWorkflowInput({ script: "" }).script).toBeUndefined();
  });
});

function savedListDisplay(
  patch: Partial<ToolCallSavedWorkflowListDisplay> = {},
): ToolCallSavedWorkflowListDisplay {
  return {
    kind: "saved_workflow_list",
    workflows: [
      {
        name: "周报助手",
        description: "每周生成周报",
        scope: "global",
        path: "wf/weekly.md",
        argNames: ["topic", "count"],
      },
      { name: "夜跑", scope: "project", path: "wf/night.md", argNames: [] },
      { name: "实验", scope: "lab", path: "wf/lab.md", argNames: [] },
    ],
    ...patch,
  };
}

describe("ListSavedWorkflows 卡：display 通道", () => {
  it("计数在折叠行；逐条名字/作用域/说明/参数签、坏文件块与截断提示全在展开区", () => {
    const { container } = renderRenderer(
      ListSavedWorkflowsToolCallBlock,
      {
        toolName: "ListSavedWorkflows",
        raw: rawWithDisplay(
          savedListDisplay({
            invalid: [{ path: "wf/bad-1.md", reason: "语法损坏" }, { path: "wf/bad-2.md" }],
            truncated: true,
          }),
        ),
      },
      { forceOpen: true },
    );
    const body = text(container);
    expect(body).toContain("已保存的工作流");
    expect(body).toContain("3 个工作流");
    expect(body).toContain("周报助手");
    expect(body).toContain("每周生成周报");
    expect(container.querySelector('[data-workflow-scope-tag="global"]')?.textContent).toBe("全局");
    expect(body).toContain("项目");
    // 未知作用域原样显示，不被本地化词表吞掉。
    expect(body).toContain("lab");
    expect(body).toContain("topic");
    expect(body).toContain("count");
    expect(body).toContain("2 个文件无法解析");
    expect(body).toContain("wf/bad-1.md");
    expect(body).toContain("wf/bad-2.md");
    expect(container.querySelector('[title="语法损坏"]')).not.toBeNull();
    expect(body).toContain("只显示前 50 个工作流");
  });

  it("真空列表说「还没有」，全坏时折叠行改报坏文件数且不说空", () => {
    const empty = renderRenderer(
      ListSavedWorkflowsToolCallBlock,
      { toolName: "ListSavedWorkflows", raw: rawWithDisplay(savedListDisplay({ workflows: [] })) },
      { forceOpen: true },
    );
    expect(text(empty.container)).toContain("这个项目里还没有保存过工作流");

    const allBad = renderRenderer(
      ListSavedWorkflowsToolCallBlock,
      {
        toolName: "ListSavedWorkflows",
        raw: rawWithDisplay(savedListDisplay({ workflows: [], invalid: [{ path: "wf/x.md" }] })),
      },
      { forceOpen: true },
    );
    expect(text(allBad.container)).toContain("1 个文件无法解析");
    expect(text(allBad.container)).not.toContain("这个项目里还没有保存过工作流");
  });
});

describe("ListSavedWorkflows 结果读取顺序", () => {
  it("display 通道优先于 legacy JSON 输出", () => {
    const toolCall = makeToolCall({
      toolName: "ListSavedWorkflows",
      raw: rawWithDisplay(savedListDisplay()),
      output: JSON.stringify({ workflows: [{ name: "旧会话的", args: {} }] }),
    });
    const result = readListSavedWorkflowsResult(toolCall);
    expect(result?.workflows.map((w) => w.name)).toEqual(["周报助手", "夜跑", "实验"]);
    expect(result?.truncated).toBe(false);
  });

  it("无 display 时按 output → raw.rawOutput → raw.output → raw.result 顺序探针 JSON", () => {
    const fromOutput = readListSavedWorkflowsResult(
      makeToolCall({
        output: JSON.stringify({
          workflows: [
            { name: " 甲 ", args: { a: {}, b: {} }, scope: " global " },
            { name: "  ", args: {} },
            "junk",
            { name: "乙" },
          ],
          invalid: [{ path: " wf/bad.md ", reason: " 坏了 " }, { reason: "无路" }, 42],
          truncated: true,
        }),
      }),
    );
    expect(fromOutput).toEqual({
      workflows: [
        {
          name: "甲",
          description: undefined,
          scope: "global",
          path: undefined,
          argNames: ["a", "b"],
        },
        { name: "乙", description: undefined, scope: undefined, path: undefined, argNames: [] },
      ],
      invalid: [{ path: "wf/bad.md", reason: "坏了" }],
      truncated: true,
    });

    const fromRawOutput = readListSavedWorkflowsResult(
      makeToolCall({
        output: "formatModelContent 的散文投影不是 JSON",
        raw: { rawOutput: { workflows: [{ name: "丙", args: {} }] } },
      }),
    );
    expect(fromRawOutput?.workflows.map((w) => w.name)).toEqual(["丙"]);

    const fromResult = readListSavedWorkflowsResult(
      makeToolCall({
        output: "[1,2,3]",
        raw: { result: { workflows: [{ name: "丁", args: {} }] } },
      }),
    );
    expect(fromResult?.workflows.map((w) => w.name)).toEqual(["丁"]);
  });

  it("什么都读不出来返回 null：纯文本输出走卡片兜底而不是空列表", () => {
    const toolCall = makeToolCall({ output: "没有保存的工作流。", raw: undefined });
    expect(readListSavedWorkflowsResult(toolCall)).toBeNull();

    const context = makeContext(toolCall, { forceOpen: true });
    const { container } = renderWrapped(<ListSavedWorkflowsToolCallBlock {...context} />);
    expect(text(container)).toContain("没有保存的工作流。");
    expect(text(container)).not.toContain("这个项目里还没有保存过工作流");

    // 分享页不注入通用卡：同样不把解码失败说成空列表。
    const bare = renderWrapped(<ListSavedWorkflowsPresentation {...context} />);
    expect(text(bare.container)).toBe("");
  });

  it("legacy JSON 一路渲染到卡面（老会话形状）", () => {
    const { container } = renderRenderer(
      ListSavedWorkflowsToolCallBlock,
      {
        toolName: "ListSavedWorkflows",
        output: JSON.stringify({
          workflows: [{ name: "老会话工作流", description: "历史条目", args: { x: {} } }],
        }),
      },
      { forceOpen: true },
    );
    expect(text(container)).toContain("老会话工作流");
    expect(text(container)).toContain("历史条目");
    expect(text(container)).toContain("1 个工作流");
  });
});

describe("ListSavedWorkflowsPresentation 失败态", () => {
  it("工具失败但结果可读时保留列表且走失败样式（状态词取宿主）", () => {
    const { container } = renderRenderer(
      ListSavedWorkflowsToolCallBlock,
      {
        toolName: "ListSavedWorkflows",
        status: "failed",
        raw: rawWithDisplay(savedListDisplay()),
      },
      { statusLabel: "失败", errorText: "服务不可用", forceOpen: true },
    );
    expect(text(container)).toContain("周报助手");
    expect(text(container)).toContain("失败");
  });
});
