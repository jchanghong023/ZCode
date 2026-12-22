// @vitest-environment jsdom
import { describe, expect, it } from "bun:test";
import { BUILTIN_MODEL_PROVIDER_IDS } from "@zcode/shared";
import type { ToolCallListModelsDisplay } from "../../../packages/shared/src/zcode-protocol-v4/index.js";
import { EscalateToolCallBlock } from "../../../packages/ui/src/ToolCallBlocks/renderers/escalate.js";
import {
  ListModelsToolCallBlock,
  readListModelsResult,
} from "../../../packages/ui/src/ToolCallBlocks/renderers/list-models.js";
import {
  click,
  clickRowToggle,
  makeContext,
  makeToolCall,
  rawWithDisplay,
  renderRenderer,
  renderWrapped,
  text,
  wrap,
} from "./harness.js";

describe("ListModels 工作流模型目录", () => {
  it("列表按供应商首现顺序分组，展示模型短名而非规范 ID；当前模型与不可用模型各自有说明", () => {
    const partner = "7847b236-partner";
    const privateProvider = "bb78ac21-private";
    const builtin = BUILTIN_MODEL_PROVIDER_IDS.zaiStartPlan;
    const display: ToolCallListModelsDisplay = {
      kind: "list_models",
      current: `${partner}/worker`,
      truncated: true,
      models: [
        {
          id: `${partner}/worker`,
          providerId: partner,
          providerLabel: "团队实验室",
          modelId: "worker",
          reasoningLevels: ["high", "balanced-custom"],
          defaultReasoningLevel: "balanced-custom",
          contextWindow: 195_000,
        },
        {
          id: `${builtin}/glm-5`,
          providerId: builtin,
          providerLabel: "不应替代内置家族名",
          modelId: "glm-5",
          reasoningLevels: ["low"],
          contextWindow: 1_500_000,
        },
        {
          id: `${partner}/reviewer`,
          providerId: partner,
          modelId: "reviewer",
          reasoningLevels: [],
          contextWindow: 1_000_000,
          disabledReason: "该模型未获授权",
        },
        {
          id: `${privateProvider}/draft`,
          providerId: privateProvider,
          providerLabel: privateProvider,
          modelId: "draft",
          reasoningLevels: [],
          contextWindow: 512,
        },
      ],
    };
    const { container } = renderRenderer(ListModelsToolCallBlock, {
      toolName: "ListModels",
      raw: rawWithDisplay(display),
      output: JSON.stringify({ models: [{ id: "old/a", providerId: "old", modelId: "旧模型" }] }),
    });
    expect(text(container)).toContain("4 个模型");
    expect(text(container)).not.toContain("团队实验室");
    clickRowToggle(container);
    const rows = [...container.querySelectorAll<HTMLElement>("[data-model-id]")];
    expect(rows.map((row) => row.dataset.modelId)).toEqual([
      `${partner}/worker`,
      `${partner}/reviewer`,
      `${builtin}/glm-5`,
      `${privateProvider}/draft`,
    ]);
    const current = container.querySelector('[data-model-current="true"]');
    expect(current?.closest("[data-model-id]")?.getAttribute("data-model-id")).toBe(
      `${partner}/worker`,
    );
    expect(current?.textContent).toBe("当前");
    expect(rows[0]?.textContent).toContain("195K");
    expect(rows[0]?.title).toContain("（默认 balanced-custom）");
    expect(rows[0]?.title.split("\n")[1]).toBe(`${partner}/worker`);
    expect(rows[1]?.textContent).toContain("该模型未获授权");
    expect(rows[1]?.textContent).toContain("1M");
    expect(rows[1]?.title).toContain("没有思考强度档位");
    expect(rows[2]?.textContent).toContain("1.5M");
    expect(rows[2]?.title).toContain("思考强度：");
    expect(rows[2]?.title).not.toContain("默认");
    expect(rows[3]?.textContent).toContain("512");
    expect(text(container)).toContain("Z.ai");
    expect(text(container)).toContain("模型供应商");
    expect(text(container)).toContain("未显示全部模型");
    expect(text(container)).not.toContain("旧模型");
    expect(text(container)).not.toContain("不应替代内置家族名");
    expect(text(container)).not.toContain(privateProvider);
  });

  it("旧记录从输出、rawOutput 再到 result 找目录，过滤无身份成员、保留可用记录与原始自定义档位", () => {
    const legacy = {
      current: " team/model-a ",
      models: [
        null,
        { id: "bad/missing-provider", modelId: "missing-provider" },
        {
          id: " team/model-a ",
          providerId: " team ",
          modelId: " model-a ",
          providerLabel: " Team ",
          reasoningLevels: [" custom ", 8, "low"],
          contextWindow: "不是读数",
        },
        {
          id: "team/model-b",
          providerId: "team",
          modelId: "model-b",
          disabledReason: " 暂无配额 ",
        },
      ],
    };
    const toolCall = makeToolCall({
      toolName: "ListModels",
      output: "{不是有效 JSON",
      raw: { rawOutput: '["非目录数组"]', output: "<models>投影</models>", result: legacy },
    });
    expect(readListModelsResult(toolCall)).toEqual({
      current: "team/model-a",
      models: [
        {
          id: "team/model-a",
          providerId: "team",
          modelId: "model-a",
          providerLabel: "Team",
          reasoningLevels: [" custom ", "low"],
          defaultReasoningLevel: undefined,
          contextWindow: undefined,
          disabledReason: undefined,
        },
        {
          id: "team/model-b",
          providerId: "team",
          modelId: "model-b",
          providerLabel: undefined,
          reasoningLevels: [],
          defaultReasoningLevel: undefined,
          contextWindow: undefined,
          disabledReason: "暂无配额",
        },
      ],
      truncated: false,
    });
    const { container } = renderWrapped(
      <ListModelsToolCallBlock {...makeContext(toolCall, { forceOpen: true })} />,
    );
    expect(text(container)).toContain("Team");
    expect(text(container)).toContain("model-a");
    expect(text(container)).toContain("暂无配额");
    expect(text(container)).not.toContain("missing-provider");
  });

  it("确知目录为空才说没有配置；目录失败时单独提供失败原因，不误报为空或展开错误 JSON", () => {
    const empty = renderRenderer(ListModelsToolCallBlock, {
      toolName: "ListModels",
      raw: rawWithDisplay({ kind: "list_models", models: [] } satisfies ToolCallListModelsDisplay),
    });
    expect(text(empty.container)).toContain("这台机器上没有配置模型");
    expect(empty.container.querySelector('[aria-label="展开工具详情"]')).toBeNull();

    const failure = renderRenderer(
      ListModelsToolCallBlock,
      {
        toolName: "ListModels",
        status: "failed",
        output: '{"error":"内部目录对象"}',
      },
      { statusLabel: "目录不可用", errorText: "当前会话无法读取模型目录" },
    );
    expect(text(failure.container)).toContain("目录不可用");
    expect(text(failure.container)).not.toContain("这台机器上没有配置模型");
    expect(text(failure.container)).not.toContain("内部目录对象");
    const reason = [...failure.container.querySelectorAll("button")].find((button) =>
      button.textContent?.includes("查看失败原因"),
    );
    expect(reason).toBeDefined();
    click(reason!);
    expect(text(failure.container)).toContain("当前会话无法读取模型目录");
  });

  it("未知成功载荷按通用卡展示历史文本，而不伪装成空目录", () => {
    const { container } = renderRenderer(
      ListModelsToolCallBlock,
      {
        toolName: "ListModels",
        output: "目录不可结构化，旧宿主回执",
      },
      { forceOpen: true },
    );
    expect(text(container)).toContain("目录不可结构化，旧宿主回执");
    expect(text(container)).not.toContain("这台机器上没有配置模型");
  });
});

describe("escalate 子代理升问卡", () => {
  it("停驻中只展示问题与背景；同一行收到答复后展开区就地出现答复", () => {
    const question = "是否合并\n已经关闭的项目？";
    const call = makeToolCall({
      toolName: "escalate",
      input: JSON.stringify({ question, context: "统计历史项目会扩大季度范围" }),
      status: "pending",
      output: "这条旧答复不可见",
    });
    const { container, rerender } = renderWrapped(<EscalateToolCallBlock {...makeContext(call)} />);
    expect(text(container)).toContain("正在询问主代理");
    expect(text(container)).toContain("是否合并 已经关闭的项目？");
    expect(text(container)).not.toContain("统计历史项目会扩大季度范围");
    clickRowToggle(container);
    expect(text(container)).toContain(question);
    expect(text(container)).toContain("背景");
    expect(text(container)).toContain("统计历史项目会扩大季度范围");
    expect(text(container)).not.toContain("这条旧答复不可见");
    expect(text(container)).not.toContain("答复");

    rerender(
      wrap(
        <EscalateToolCallBlock
          {...makeContext({ ...call, status: "completed", output: "不合并，只统计进行中的项目。" })}
        />,
      ),
    );
    expect(text(container)).toContain("已询问主代理");
    expect(text(container)).toContain("答复");
    expect(text(container)).toContain("不合并，只统计进行中的项目。");
  });

  it("长问题只缩短折叠预览；预算拒绝是正常回执，不能误标为执行失败", () => {
    const question = `${"审批依据".repeat(50)}请确认最后一项`;
    const { container } = renderRenderer(EscalateToolCallBlock, {
      toolName: "escalate",
      input: { question },
      output: "询问预算已用完，不再转发。",
    });
    expect(text(container)).toContain(`${question.slice(0, 160)}…`);
    expect(text(container)).not.toContain("请确认最后一项");
    clickRowToggle(container);
    expect(text(container)).toContain(question);
    expect(text(container)).toContain("询问预算已用完，不再转发。");
    expect(text(container)).not.toContain("执行失败");
  });

  it("失败状态盖过仍在运行的标志；损坏入参不会让失败原因丢失", () => {
    const { container } = renderRenderer(
      EscalateToolCallBlock,
      {
        toolName: "escalate",
        title: "审批问题",
        status: "failed",
        input: "{不完整",
      },
      { isRunning: true, errorText: "无法向主代理转交问题" },
    );
    expect(text(container)).toContain("审批问题");
    expect(text(container)).toContain("执行失败");
    expect(text(container)).not.toContain("正在询问主代理");
    expect(container.querySelector('[aria-label="展开工具详情"]')).toBeNull();
    const reason = [...container.querySelectorAll("button")].find((button) =>
      button.textContent?.includes("查看失败原因"),
    );
    expect(reason).toBeDefined();
    click(reason!);
    expect(text(container)).toContain("无法向主代理转交问题");
  });

  it.each([
    { input: [] },
    { input: '["不是问题记录"]' },
    { input: "\t" },
    { input: { question: " \n", context: 4 } },
  ])("无可读字段的输入不制造问题或展开入口 %#", ({ input }) => {
    const { container } = renderRenderer(EscalateToolCallBlock, {
      toolName: "escalate",
      status: "in_progress",
      input,
    });
    expect(text(container)).toBe("正在询问主代理问题");
    expect(container.querySelector('[aria-label="展开工具详情"]')).toBeNull();
  });
});
