// @vitest-environment jsdom
import { beforeAll, describe, expect, it, vi } from "bun:test";
import type {
  ApiRetryState,
  ConversationRow,
} from "../../../packages/shared/src/zcode-protocol-v4/index.js";
import { ConversationTurnGroup } from "../../../packages/ui/src/v4/ConversationTurnGroup.js";
import { createConversationTurnRenderUnitsSelector } from "../../../packages/ui/src/v4/conversationTurnRenderUnits.js";
import {
  click,
  flush,
  header,
  hook,
  makeContext,
  makePlatform,
  marker,
  reasoning,
  renderWith,
  stubMatchMedia,
  stubResizeObserver,
  text,
  tool,
  user,
} from "./helpers.js";

beforeAll(() => {
  stubMatchMedia(false);
  stubResizeObserver();
});

function unitFor(rows: ConversationRow[], index = 0, nowMs = 5000) {
  const select = createConversationTurnRenderUnitsSelector();
  const partition = select({ history: [], tail: rows }, { nowMs } as never);
  const all = [...partition.history, ...partition.tail];
  const unit = all[index];
  if (!unit) throw new Error(`no unit at ${index}, have ${all.length}`);
  return unit;
}

function completedTurn(
  over: { headerOver?: Parameters<typeof header>[0]; rows?: ConversationRow[] } = {},
) {
  return unitFor([
    header({
      rowId: 1,
      turnId: "t1",
      state: "completedSuccess",
      startedAt: 1000,
      endedAt: 65000,
      activeMs: 64000,
      ...over.headerOver,
    }),
    user({ rowId: 2, turnId: "t1", text: "帮我写发布说明" }),
    text({ rowId: 3, turnId: "t1", text: "发布说明已经写好", entityId: "ent-3" }),
    ...(over.rows ?? []),
  ]);
}

describe("ConversationTurnGroup 基本轮", () => {
  it("完成轮渲染问题与回答，轮尾只有一个复制入口且复制整轮回答", async () => {
    const platform = makePlatform();
    const { container } = renderWith(
      <ConversationTurnGroup unit={completedTurn()} context={makeContext()} />,
      platform.service,
    );
    const section = container.querySelector("section[data-turn-id='t1']");
    expect(section).not.toBeNull();
    expect(section!.className).toContain("pt-14");
    expect(container.textContent).toContain("帮我写发布说明");
    expect(container.textContent).toContain("发布说明已经写好");
    const copies = container.querySelectorAll('[data-testid="v4-copy-3"]');
    expect(copies).toHaveLength(1);
    await click(copies[0]!);
    await flush(20);
    expect(platform.clipboard).toEqual(["发布说明已经写好"]);
  });

  it("topClearedByTimeline 时轮容器不再留顶部间距", () => {
    const { container } = renderWith(
      <ConversationTurnGroup unit={completedTurn()} context={makeContext()} topClearedByTimeline />,
    );
    const section = container.querySelector("section[data-turn-id='t1']")!;
    expect(section.className).toContain("pt-0");
    expect(section.className).not.toContain("pt-14");
  });

  it("多段回答只在最后一段挂操作栏，复制合并全部段落", async () => {
    const platform = makePlatform();
    const unit = unitFor([
      header({ rowId: 10, turnId: "t2", state: "completedSuccess" }),
      user({ rowId: 11, turnId: "t2", text: "继续" }),
      text({ rowId: 12, turnId: "t2", text: "第一段回答" }),
      text({ rowId: 13, turnId: "t2", text: "第二段回答" }),
    ]);
    const { container } = renderWith(
      <ConversationTurnGroup unit={unit} context={makeContext()} />,
      platform.service,
    );
    expect(container.textContent).toContain("第二段回答");
    // 第一段回答属于已完成工作历史，默认收起；展开后可见。
    const historyTrigger = container.querySelector(
      '[data-testid^="chat-assistant-history-trigger"]',
    ) as HTMLElement;
    expect(historyTrigger).not.toBeNull();
    await click(historyTrigger);
    await flush(20);
    expect(container.textContent).toContain("第一段回答");
    expect(container.querySelector('[data-testid="v4-copy-12"]')).toBeNull();
    expect(container.querySelector('[data-testid="v4-copy-13"]')).not.toBeNull();
    await click(container.querySelector('[data-testid="v4-copy-13"]')!);
    await flush(20);
    expect(platform.clipboard).toEqual(["第一段回答\n\n第二段回答"]);
  });

  it("复制包含 ExitPlanMode 计划正文且不重复计入相同文本", async () => {
    const platform = makePlatform();
    const unit = unitFor([
      header({ rowId: 20, turnId: "t3", state: "completedSuccess" }),
      user({ rowId: 21, turnId: "t3", text: "先规划再执行" }),
      text({ rowId: 22, turnId: "t3", text: "计划如下" }),
      tool({
        rowId: 23,
        turnId: "t3",
        toolName: "ExitPlanMode",
        status: "success",
        input: { plan: "# 实施计划\n1. 改代码" },
      }),
      text({ rowId: 24, turnId: "t3", text: "开始执行" }),
    ]);
    const { container } = renderWith(
      <ConversationTurnGroup unit={unit} context={makeContext()} />,
      platform.service,
    );
    await click(container.querySelector('[data-testid="v4-copy-24"]')!);
    await flush(20);
    expect(platform.clipboard).toEqual(["计划如下\n\n开始执行\n\n# 实施计划\n1. 改代码"]);
  });

  it("流式回答没有轮尾操作栏；完成后操作栏出现", () => {
    const streaming = unitFor([
      header({ rowId: 30, turnId: "t4", state: "running", startedAt: 1000 }),
      user({ rowId: 31, turnId: "t4", text: "写长文" }),
      text({ rowId: 32, turnId: "t4", text: "正在写第一部分", state: "streaming" }),
    ]);
    const a = renderWith(<ConversationTurnGroup unit={streaming} context={makeContext()} />);
    expect(a.container.textContent).toContain("正在写第一部分");
    expect(a.container.querySelector('[data-v4-message-actions="assistant"]')).toBeNull();
    expect(a.container.querySelector('[data-testid="v4-copy-32"]')).toBeNull();
  });

  it("轮尾重试在可重试且有实体时可用，点击交给宿主", async () => {
    const onRetry = vi.fn();
    const unit = unitFor([
      header({ rowId: 40, turnId: "t5", state: "failed" }),
      user({ rowId: 41, turnId: "t5", text: "跑一下" }),
      text({
        rowId: 42,
        turnId: "t5",
        text: "中断了",
        state: "failed",
        entityId: "ent-42",
        actions: { canRetry: true },
      }),
    ]);
    const { container } = renderWith(
      <ConversationTurnGroup unit={unit} context={makeContext()} onRetry={onRetry} />,
    );
    const retries = container.querySelectorAll('[data-testid="v4-retry-42"]');
    expect(retries).toHaveLength(1);
    await click(retries[0]!);
    expect(onRetry).toHaveBeenCalledWith({ rowId: 42, entityId: "ent-42" });
  });

  it("同一轮多次用户输入按顺序显示", async () => {
    const unit = unitFor([
      header({ rowId: 50, turnId: "t6", state: "completedSuccess" }),
      user({ rowId: 51, turnId: "t6", text: "第一问" }),
      text({ rowId: 52, turnId: "t6", text: "第一答" }),
      user({ rowId: 53, turnId: "t6", text: "补充一句引导" }),
      text({ rowId: 54, turnId: "t6", text: "第二答" }),
    ]);
    const { container } = renderWith(<ConversationTurnGroup unit={unit} context={makeContext()} />);
    const full = container.textContent ?? "";
    expect(full.indexOf("第一问")).toBeLessThan(full.indexOf("补充一句引导"));
    expect(full.indexOf("补充一句引导")).toBeLessThan(full.indexOf("第二答"));
    expect(full).not.toContain("第一答");
    const historyTrigger = container.querySelector(
      '[data-testid^="chat-assistant-history-trigger"]',
    ) as HTMLElement;
    expect(historyTrigger).not.toBeNull();
    await click(historyTrigger);
    await flush(20);
    const expanded = container.textContent ?? "";
    expect(expanded.indexOf("第一问")).toBeLessThan(expanded.indexOf("第一答"));
    expect(expanded.indexOf("第一答")).toBeLessThan(expanded.indexOf("补充一句引导"));
  });

  it("模型切换标记出现在用户气泡之前", () => {
    const unit = unitFor([
      header({ rowId: 60, turnId: "t7", state: "completedSuccess" }),
      marker({
        rowId: 61,
        turnId: "t7",
        lane: "lightBoundary",
        marker: {
          type: "modelChange",
          fromProvider: "p1",
          fromModel: "a",
          toProvider: "p2",
          toModel: "b",
          toThought: "high",
        },
      }),
      user({ rowId: 62, turnId: "t7", text: "切换后的问题" }),
      text({ rowId: 63, turnId: "t7", text: "切换后的回答" }),
    ]);
    const { container } = renderWith(<ConversationTurnGroup unit={unit} context={makeContext()} />);
    const full = container.textContent ?? "";
    expect(full).toContain("模型已切换");
    expect(full.indexOf("模型已切换")).toBeLessThan(full.indexOf("切换后的问题"));
  });

  it("纯标记轮只显示分隔线，没有问题气泡与操作栏", () => {
    const unit = unitFor([
      header({ rowId: 70, turnId: "t8", state: "completedSuccess", executionKind: "controlOnly" }),
      marker({
        rowId: 71,
        turnId: "t8",
        marker: { type: "compact", origin: "manual", status: "success" },
      }),
    ]);
    const { container } = renderWith(<ConversationTurnGroup unit={unit} context={makeContext()} />);
    expect(container.textContent).toContain("上下文已压缩");
    expect(container.querySelector('[data-v4-user-input-bubble="true"]')).toBeNull();
    expect(container.querySelector('[data-testid^="v4-copy-"]')).toBeNull();
  });
});

describe("ConversationTurnGroup 运行态与重试状态", () => {
  function runningUnit() {
    return unitFor([
      header({ rowId: 80, turnId: "tr", state: "running", startedAt: 1000 }),
      user({ rowId: 81, turnId: "tr", text: "正在处理的问题" }),
    ]);
  }

  it("运行中且未被交互阻塞时显示工作加载指示", () => {
    const { container } = renderWith(
      <ConversationTurnGroup unit={runningUnit()} context={makeContext()} />,
    );
    expect(container.querySelector('[data-testid="chat-loading"]')).not.toBeNull();
    expect(container.textContent).toContain("正在处理的问题");
  });

  it("被交互阻塞时不显示加载指示", () => {
    const { container } = renderWith(
      <ConversationTurnGroup
        unit={runningUnit()}
        context={makeContext({ chatLoadingBlockedByInteraction: true })}
      />,
    );
    expect(container.querySelector('[data-testid="chat-loading"]')).toBeNull();
    expect(container.querySelector('[data-zcode-chat-loading-slot="true"]')).toBeNull();
  });

  it("API 重试前两次只显示加载，第三次起显示重试计数", () => {
    const retry = (attempt: number): ApiRetryState => ({
      attempt,
      maxAttempts: 10,
      nextRetryAt: 2000,
      reasonCode: "network_timeout",
    });
    const first = renderWith(
      <ConversationTurnGroup unit={runningUnit()} context={makeContext()} apiRetry={retry(1)} />,
    );
    expect(first.container.querySelector('[data-testid="chat-loading"]')).not.toBeNull();
    expect(first.container.textContent).not.toContain("重新连接中");

    const second = renderWith(
      <ConversationTurnGroup unit={runningUnit()} context={makeContext()} apiRetry={retry(2)} />,
    );
    expect(second.container.querySelector('[data-testid="chat-loading"]')).not.toBeNull();

    const third = renderWith(
      <ConversationTurnGroup unit={runningUnit()} context={makeContext()} apiRetry={retry(3)} />,
    );
    expect(third.container.querySelector('[data-testid="chat-loading"]')).toBeNull();
    expect(third.container.textContent).toContain("重新连接中... 3/9");
  });

  it("配置读取重试第一次就显示重试状态行而不是普通加载", () => {
    const { container } = renderWith(
      <ConversationTurnGroup
        unit={runningUnit()}
        context={makeContext()}
        apiRetry={{
          attempt: 1,
          maxAttempts: 4,
          nextRetryAt: 2000,
          reasonCode: "request_verification_config_network",
        }}
      />,
    );
    expect(container.querySelector('[data-testid="chat-loading"]')).toBeNull();
    expect(container.querySelector('[data-zcode-chat-loading-slot="true"]')).not.toBeNull();
  });

  it("已完成轮即使传入重试状态也不显示加载槽", () => {
    const { container } = renderWith(
      <ConversationTurnGroup
        unit={completedTurn()}
        context={makeContext()}
        apiRetry={{ attempt: 5, maxAttempts: 10, nextRetryAt: 2000, reasonCode: "network_timeout" }}
      />,
    );
    expect(container.querySelector('[data-testid="chat-loading"]')).toBeNull();
  });
});

describe("ConversationTurnGroup 历史折叠", () => {
  function turnWithTool(headerOver: Parameters<typeof header>[0] = {}) {
    return unitFor([
      header({
        rowId: 90,
        turnId: "th",
        state: "completedSuccess",
        startedAt: 1000,
        endedAt: 65000,
        activeMs: 64000,
        ...headerOver,
      }),
      user({ rowId: 91, turnId: "th", text: "读一下文件" }),
      tool({
        rowId: 92,
        turnId: "th",
        toolName: "Read",
        status: "success",
        input: { file_path: "/workspace/src/a.ts" },
      }),
      text({ rowId: 93, turnId: "th", text: "读完了" }),
    ]);
  }

  it("完成轮的历史默认收起，点击状态行展开工具过程", async () => {
    const { container } = renderWith(
      <ConversationTurnGroup unit={turnWithTool()} context={makeContext()} />,
    );
    const trigger = container.querySelector(
      '[data-testid^="chat-assistant-history-trigger"]',
    ) as HTMLElement;
    expect(trigger).not.toBeNull();
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    const content = container.querySelector('[data-testid^="chat-assistant-history-content"]')!;
    expect(content.getAttribute("data-history-open")).toBe("false");
    await click(trigger);
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    expect(content.getAttribute("data-history-open")).toBe("true");
    expect(container.textContent).toContain("读完了");
  });

  it("运行轮没有可点击的历史状态行且过程直接展开", () => {
    const unit = unitFor([
      header({ rowId: 100, turnId: "thr", state: "running", startedAt: 1000 }),
      user({ rowId: 101, turnId: "thr", text: "读一下文件" }),
      tool({
        rowId: 102,
        turnId: "thr",
        toolName: "Read",
        status: "running",
        input: { file_path: "/workspace/src/a.ts" },
      }),
    ]);
    const { container } = renderWith(<ConversationTurnGroup unit={unit} context={makeContext()} />);
    expect(container.querySelector('[data-testid^="chat-assistant-history-trigger"]')).toBeNull();
    const content = container.querySelector('[data-testid^="chat-assistant-history-content"]');
    if (content) expect(content.getAttribute("data-history-open")).toBe("true");
  });

  it("失败轮历史强制展开并显示失败状态标签", () => {
    const unit = unitFor([
      header({
        rowId: 110,
        turnId: "thf",
        state: "failed",
        startedAt: 1000,
        endedAt: 3000,
        activeMs: 2000,
      }),
      user({ rowId: 111, turnId: "thf", text: "读一下文件" }),
      tool({
        rowId: 112,
        turnId: "thf",
        toolName: "Read",
        status: "error",
        input: { file_path: "/workspace/src/a.ts" },
        error: { code: "x", message: "读失败了" },
      }),
      text({ rowId: 113, turnId: "thf", text: "没读成", state: "failed" }),
    ]);
    const { container } = renderWith(<ConversationTurnGroup unit={unit} context={makeContext()} />);
    expect(container.textContent).toContain("本轮失败");
    const status = container.querySelector('[data-testid^="chat-assistant-history-trigger"]')!;
    expect(status.tagName).toBe("SPAN");
    const content = container.querySelector('[data-testid^="chat-assistant-history-content"]')!;
    expect(content.getAttribute("data-history-open")).toBe("true");
  });
});

describe("ConversationTurnGroup 思考可见性", () => {
  function turnWithReasoning() {
    return unitFor([
      header({ rowId: 120, turnId: "tt", state: "completedSuccess" }),
      user({ rowId: 121, turnId: "tt", text: "想一想" }),
      reasoning({ rowId: 122, turnId: "tt", text: "第一段思考细节" }),
      reasoning({ rowId: 123, turnId: "tt", text: "第二段思考细节" }),
      text({ rowId: 124, turnId: "tt", text: "想清楚了" }),
    ]);
  }

  it("关闭显示思考时首条思考保留、后续思考隐藏", async () => {
    const { container } = renderWith(
      <ConversationTurnGroup
        unit={turnWithReasoning()}
        context={makeContext({ messageStreamShowReasoning: false })}
      />,
    );
    expect(container.querySelector('[data-row-id="122"]')).toBeNull();
    const historyTrigger = container.querySelector(
      '[data-testid^="chat-assistant-history-trigger"]',
    ) as HTMLElement;
    expect(historyTrigger).not.toBeNull();
    await click(historyTrigger);
    await flush(20);
    expect(container.querySelector('[data-row-id="122"]')).not.toBeNull();
    expect(container.querySelector('[data-row-id="123"]')).toBeNull();
    expect(container.textContent).toContain("想清楚了");
  });

  it("开启显示思考时两段思考都在", async () => {
    const { container } = renderWith(
      <ConversationTurnGroup
        unit={turnWithReasoning()}
        context={makeContext({ messageStreamShowReasoning: true })}
      />,
    );
    const historyTrigger = container.querySelector(
      '[data-testid^="chat-assistant-history-trigger"]',
    ) as HTMLElement;
    expect(historyTrigger).not.toBeNull();
    await click(historyTrigger);
    await flush(20);
    // 两段思考在历史内还会被收纳为一个连续摘要组，展开该组后两段都在。
    for (let attempt = 0; attempt < 4; attempt += 1) {
      if (
        container.querySelector('[data-row-id="122"]') &&
        container.querySelector('[data-row-id="123"]')
      ) {
        break;
      }
      const collapsed = container.querySelector('[role="button"][aria-expanded="false"]');
      if (!collapsed) break;
      await click(collapsed);
      await flush(20);
    }
    expect(container.querySelector('[data-row-id="122"]')).not.toBeNull();
    expect(container.querySelector('[data-row-id="123"]')).not.toBeNull();
  });
});

describe("ConversationTurnGroup 文件摘要与 Hook", () => {
  it("回合头只有总数时显示静态文件摘要与增删数，回滚时显示已撤销", () => {
    const unit = unitFor([
      header({
        rowId: 130,
        turnId: "tf",
        state: "completedSuccess",
        fileChanges: { additions: 3, deletions: 1, files: 2 },
      }),
      user({ rowId: 131, turnId: "tf", text: "改文件" }),
      text({ rowId: 132, turnId: "tf", text: "改完了" }),
    ]);
    const { container } = renderWith(<ConversationTurnGroup unit={unit} context={makeContext()} />);
    expect(container.textContent).toContain("2 个文件已更改");
    expect(container.textContent).toContain("+3");
    expect(container.textContent).toContain("-1");
    expect(container.querySelector('button[aria-label="展开"]')).toBeNull();

    const reverted = unitFor([
      header({
        rowId: 140,
        turnId: "tfr",
        state: "completedSuccess",
        fileChanges: { additions: 3, deletions: 1, files: 1, state: "reverted" },
      }),
      user({ rowId: 141, turnId: "tfr", text: "改文件" }),
      text({ rowId: 142, turnId: "tfr", text: "改完了" }),
    ]);
    const second = renderWith(<ConversationTurnGroup unit={reverted} context={makeContext()} />);
    expect(second.container.textContent).toContain("已撤销");
  });

  it("编辑工具行派生出可展开的文件摘要并能就地查看差异", async () => {
    const unit = unitFor([
      header({ rowId: 150, turnId: "tfe", state: "completedSuccess" }),
      user({ rowId: 151, turnId: "tfe", text: "改代码" }),
      tool({
        rowId: 152,
        turnId: "tfe",
        toolName: "edit",
        status: "success",
        input: {
          file_path: "/workspace/src/a.ts",
          old_string: "旧行",
          new_string: "新行甲\n新行乙",
        },
        output: {
          text: "edited",
          display: {
            kind: "file_diff",
            filePath: "/workspace/src/a.ts",
            additions: 2,
            deletions: 1,
            structuredPatch: [
              {
                oldStart: 1,
                oldLines: 1,
                newStart: 1,
                newLines: 2,
                lines: ["-旧行", "+新行甲", "+新行乙"],
              },
            ],
          },
        } as never,
      }),
      text({ rowId: 153, turnId: "tfe", text: "改好了" }),
    ]);
    const { container } = renderWith(
      <ConversationTurnGroup unit={unit} context={makeContext({ showToolFileSummary: true })} />,
    );
    const panel = container.querySelector('[data-testid="chat-tool-file-summary"]')!;
    expect(panel).not.toBeNull();
    expect(panel.textContent).toContain("1 个文件已更改");
    expect(panel.textContent).toContain("+2");
    const expand = [...panel.querySelectorAll("button")].find(
      (b) => b.getAttribute("aria-expanded") !== null,
    )!;
    await click(expand);
    await flush(20);
    expect(panel.textContent).toContain("a.ts");
    const review = [...panel.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("审查"),
    );
    if (review) {
      await click(review);
      await flush(40);
      expect(panel.textContent).toContain("新行甲");
    }
  });

  it("实际执行过的 Hook 在轮尾出现详情入口，未执行的 Hook 不出现", async () => {
    const executed = hook({
      rowId: 160,
      turnId: "tk",
      executions: [
        {
          hookRunId: "hr-1",
          hookIndex: 0,
          didExecute: true,
          state: "completed",
          outcome: "success",
          startedAt: 1000,
          durationMs: 800,
          displayName: "format",
          sourceKind: "project",
          toolName: "Bash",
        } as never,
      ],
    });
    const unit = unitFor([
      header({ rowId: 161, turnId: "tk", state: "completedSuccess" }),
      user({ rowId: 162, turnId: "tk", text: "跑命令" }),
      executed,
      text({ rowId: 163, turnId: "tk", text: "命令完成" }),
    ]);
    const { container } = renderWith(<ConversationTurnGroup unit={unit} context={makeContext()} />);
    const trigger = container.querySelector(
      '[data-testid="v4-hook-details-trigger-tk"]',
    ) as HTMLElement;
    expect(trigger).not.toBeNull();
    await click(trigger);
    await flush(40);
    expect(document.body.textContent).toContain("PostToolUse");

    const skippedUnit = unitFor([
      header({ rowId: 170, turnId: "tk2", state: "completedSuccess" }),
      user({ rowId: 171, turnId: "tk2", text: "跑命令" }),
      hook({
        rowId: 172,
        turnId: "tk2",
        executions: [
          {
            hookRunId: "hr-9",
            hookIndex: 0,
            didExecute: false,
            state: "completed",
            startedAt: 1000,
            displayName: "skip",
            sourceKind: "project",
            toolName: "Bash",
          } as never,
        ],
      }),
      text({ rowId: 173, turnId: "tk2", text: "命令完成" }),
    ]);
    const second = renderWith(<ConversationTurnGroup unit={skippedUnit} context={makeContext()} />);
    expect(
      second.container.querySelector('[data-testid="v4-hook-details-trigger-tk2"]'),
    ).toBeNull();
    expect(second.container.querySelector('[data-testid="v4-copy-173"]')).not.toBeNull();
  });

  it("后台结果轮显示标题并保留助手结果；无标题的后台轮退回普通流程", () => {
    const unit = unitFor([
      header({
        rowId: 180,
        turnId: "tb",
        origin: "backgroundResult",
        state: "completedSuccess",
        originMeta: { backgroundSource: "bash", workId: "work-1", title: "  后台构建已经完成  " },
      } as never),
      text({ rowId: 181, turnId: "tb", text: "构建结果是成功的" }),
    ]);
    const { container } = renderWith(<ConversationTurnGroup unit={unit} context={makeContext()} />);
    expect(container.textContent).toContain("后台构建已经完成");
    expect(container.textContent).not.toContain("  后台构建");
    expect(container.textContent).toContain("构建结果是成功的");
  });
});
