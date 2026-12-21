// @vitest-environment jsdom
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { ConversationRow } from "../../../packages/shared/src/zcode-protocol-v4/index.js";
import { ServiceProvider } from "../../../packages/ui/src/hooks/useServices.js";
import type { IServiceAccessor } from "@zcode/services";
import { render } from "../support/render.js";
import { wrap } from "./helpers.js";
import {
  ConversationAssistantTextActions,
  ConversationRowView,
  ConversationTimelineMarkerDivider,
} from "../../../packages/ui/src/v4/ConversationRowView.js";
import {
  artifact,
  click,
  dispatch,
  flush,
  makeContext,
  makePlatform,
  marker,
  reasoning,
  renderWith,
  stubMatchMedia,
  stubResizeObserver,
  subagent,
  text,
  tool,
  unreadableSentinel,
  until,
  user,
} from "./helpers.js";
import { header } from "./helpers.js";

beforeAll(() => {
  stubMatchMedia(false);
  stubResizeObserver();
});

function shell(container: HTMLElement, rowId: number): Element | null {
  return container.querySelector(`[data-row-id="${rowId}"]`);
}

describe("ConversationRowView 行分发", () => {
  it("turnHeader 行渲染为空", () => {
    const { container } = renderWith(
      <ConversationRowView row={header({ rowId: 41 })} context={makeContext()} />,
    );
    expect(container.textContent.trim()).toBe("");
    expect(shell(container, 41)).toBeNull();
  });

  it("artifact 行显示文件名、类型与字节数", () => {
    const { container } = renderWith(
      <ConversationRowView row={artifact({ rowId: 42 })} context={makeContext()} />,
    );
    expect(shell(container, 42)).not.toBeNull();
    expect(container.textContent).toContain("report.pdf");
    expect(container.textContent).toContain("PDF · 10 bytes");
  });

  it("unreadable 行保留位置并说明需要更新应用查看", () => {
    const row = unreadableSentinel(43);
    const { container } = renderWith(<ConversationRowView row={row} context={makeContext()} />);
    expect(shell(container, 43)).not.toBeNull();
    expect(
      container.querySelector('[data-conversation-unreadable-row="futureRowKind"]'),
    ).not.toBeNull();
    expect(container.textContent).toContain("这条内容需要更新 ZCode 查看");
  });

  it("未知行类型渲染为空而不是报错", () => {
    const row = {
      kind: "fromTheFuture",
      rowId: 44,
      turnId: "t",
      createdAt: 1,
      createdAtSeq: 1,
    } as unknown as ConversationRow;
    const { container } = renderWith(<ConversationRowView row={row} context={makeContext()} />);
    expect(container.textContent.trim()).toBe("");
  });

  it("subagent 行显示类型、状态与摘要正文", () => {
    const { container } = renderWith(
      <ConversationRowView
        row={subagent({
          rowId: 45,
          subagentType: "explore-agent",
          summaryText: "子代理已完成摸底",
          agentId: "agent-1",
        })}
        context={makeContext()}
      />,
    );
    expect(shell(container, 45)).not.toBeNull();
    expect(container.textContent).toContain("explore-agent");
    expect(container.textContent).toContain("子代理已完成摸底");
  });
});

describe("assistantText 行", () => {
  it("Markdown 正文真实渲染标题与加粗，操作栏含复制与消息时间", async () => {
    const platform = makePlatform();
    const row = text({
      rowId: 50,
      text: "# 结论\n\n这是 **加粗** 与 `code` 的回答",
      entityId: "ent-50",
      createdAt: Date.now(),
    });
    const { container } = renderWith(
      <ConversationRowView row={row} context={makeContext()} />,
      platform.service,
    );
    expect(container.querySelector("h1")?.textContent).toContain("结论");
    expect(container.querySelector("strong")?.textContent).toBe("加粗");
    const actions = container.querySelector('[data-v4-message-actions="assistant"]');
    expect(actions).not.toBeNull();
    expect(actions!.textContent).toMatch(/\d{1,2}:\d{2}/);
    const copy = container.querySelector('[data-testid="v4-copy-50"]') as HTMLElement;
    expect(copy).not.toBeNull();
    await click(copy);
    await flush(20);
    expect(platform.clipboard).toEqual(["# 结论\n\n这是 **加粗** 与 `code` 的回答"]);
    expect(container.querySelector('[role="status"]')?.textContent).toBe("已复制");
  });

  it("GenUI 指令从可见正文与复制文本中剥离", async () => {
    const platform = makePlatform();
    const row = text({
      rowId: 51,
      text: '查看图表：::visualize{"path":"/work/demo.html","title":"Demo"}',
    });
    const { container } = renderWith(
      <ConversationRowView row={row} context={makeContext()} />,
      platform.service,
    );
    expect(container.textContent).toContain("查看图表");
    expect(container.textContent).not.toContain("::visualize");
    expect(container.textContent).not.toContain("demo.html");
    await click(container.querySelector('[data-testid="v4-copy-51"]')!);
    await flush(20);
    expect(platform.clipboard).toEqual(["查看图表："]);
  });

  it("流式正文直接显示且没有操作栏；未闭合 Markdown 不丢字", () => {
    const { container } = renderWith(
      <ConversationRowView
        row={text({
          rowId: 52,
          text: "正在输出 **未闭合加粗",
          state: "streaming",
          entityId: "e52",
        })}
        context={makeContext()}
        onRetry={vi.fn()}
      />,
    );
    expect(container.textContent).toContain("正在输出");
    expect(container.textContent).toContain("未闭合加粗");
    expect(container.querySelector('[data-v4-message-actions="assistant"]')).toBeNull();
    expect(container.querySelector('[data-testid="v4-retry-52"]')).toBeNull();
  });

  it("失败态正文仍给复制入口", () => {
    const { container } = renderWith(
      <ConversationRowView
        row={text({ rowId: 53, text: "失败前的半句回答", state: "failed" })}
        context={makeContext()}
      />,
    );
    expect(container.querySelector('[data-testid="v4-copy-53"]')).not.toBeNull();
  });

  it("重试只在有实体身份时出现，点击把行目标交给宿主", async () => {
    const onRetry = vi.fn();
    const withEntity = renderWith(
      <ConversationRowView
        row={text({ rowId: 54, text: "答", entityId: "ent-54" })}
        context={makeContext()}
        onRetry={onRetry}
      />,
    );
    const retry = withEntity.container.querySelector('[data-testid="v4-retry-54"]') as HTMLElement;
    expect(retry).not.toBeNull();
    await click(retry);
    expect(onRetry).toHaveBeenCalledWith({ rowId: 54, entityId: "ent-54" });

    const onRetry2 = vi.fn();
    const withoutEntity = renderWith(
      <ConversationRowView
        row={text({ rowId: 55, text: "答" })}
        context={makeContext()}
        onRetry={onRetry2}
      />,
    );
    expect(withoutEntity.container.querySelector('[data-testid^="v4-retry-"]')).toBeNull();

    const noHost = renderWith(
      <ConversationRowView
        row={text({ rowId: 56, text: "答", entityId: "ent-56" })}
        context={makeContext()}
      />,
    );
    expect(noHost.container.querySelector('[data-testid^="v4-retry-"]')).toBeNull();
  });

  it("hideAssistantActions 与 deferAssistantActions 都抑制行内操作栏", () => {
    const row = text({ rowId: 57, text: "答", entityId: "ent-57" });
    const hidden = renderWith(
      <ConversationRowView
        row={row}
        context={makeContext()}
        hideAssistantActions
        onRetry={vi.fn()}
      />,
    );
    expect(hidden.container.querySelector('[data-v4-message-actions="assistant"]')).toBeNull();
    expect(hidden.container.textContent).toContain("答");

    const deferred = renderWith(
      <ConversationRowView
        row={row}
        context={makeContext()}
        deferAssistantActions
        onRetry={vi.fn()}
      />,
    );
    expect(deferred.container.querySelector('[data-v4-message-actions="assistant"]')).toBeNull();
  });

  it("assistantCopyText 覆盖单段复制内容（整轮合并由调用方传入）", async () => {
    const platform = makePlatform();
    const { container } = renderWith(
      <ConversationRowView
        row={text({ rowId: 58, text: "最后一段" })}
        context={makeContext()}
        assistantCopyText={"第一段\n\n最后一段"}
      />,
      platform.service,
    );
    await click(container.querySelector('[data-testid="v4-copy-58"]')!);
    await flush(20);
    expect(platform.clipboard).toEqual(["第一段\n\n最后一段"]);
  });

  it("远控紧凑模式操作栏常显，桌面端默认靠悬停显隐", () => {
    const row = text({ rowId: 59, text: "答" });
    const desktop = renderWith(<ConversationRowView row={row} context={makeContext()} />);
    expect(
      desktop.container.querySelector('[data-v4-message-actions="assistant"]')?.className,
    ).toContain("opacity-0");
    const remote = renderWith(
      <ConversationRowView row={row} context={makeContext({ compactForRemoteControl: true })} />,
    );
    const cls =
      remote.container.querySelector('[data-v4-message-actions="assistant"]')?.className ?? "";
    expect(cls).toContain("opacity-100");
    expect(cls).not.toContain("opacity-0");
  });

  it("Website 预览卡显示标题，点击交给宿主打开浏览器；空卡数组不渲染卡片区", async () => {
    const onOpenBrowserUrl = vi.fn();
    const withCard = render(
      wrap(
        <ServiceProvider services={{} as unknown as IServiceAccessor}>
          <ConversationRowView
            row={text({ rowId: 60, text: "预览已生成" })}
            context={makeContext({ onOpenBrowserUrl })}
            assistantPreviewCards={[
              {
                id: "c1",
                type: "website",
                title: "本地预览页",
                subtitleId: "chat.previewCards.website",
                url: "http://localhost:5173/demo",
              },
            ]}
          />
        </ServiceProvider>,
      ),
    );
    expect(withCard.container.textContent).toContain("本地预览页");
    const cardButton = [...withCard.container.querySelectorAll("button")].find((b) =>
      b.getAttribute("aria-label")?.includes("本地预览页"),
    );
    expect(cardButton).toBeDefined();
    await click(cardButton!);
    await flush(20);
    expect(onOpenBrowserUrl).toHaveBeenCalledWith("http://localhost:5173/demo");

    const empty = renderWith(
      <ConversationRowView
        row={text({ rowId: 61, text: "无卡" })}
        context={makeContext()}
        assistantPreviewCards={[]}
      />,
    );
    expect(empty.container.textContent).toContain("无卡");
    expect(empty.container.textContent).not.toContain("本地预览页");
  });

  it("操作栏组件直接渲染时 Hook 详情可展开并展示事件、耗时与拦截原因", async () => {
    const { container } = renderWith(
      <ConversationAssistantTextActions
        rowId={62}
        text="答"
        createdAt={Date.now()}
        turnId="turn-hook"
        hookInvocations={[
          {
            kind: "hookInvocation",
            rowId: 620,
            turnId: "turn-hook",
            createdAt: 1000,
            createdAtSeq: 620,
            hookInvocationId: "hi-1",
            hookEventName: "PostToolUse",
            hookCount: 2,
            state: "completed",
            startedAt: 1000,
            lane: "assistantWork",
            executions: [
              {
                hookRunId: "hr-1",
                hookIndex: 1,
                didExecute: true,
                state: "completed",
                outcome: "blocked",
                blockReason: "被策略拦截",
                startedAt: 1000,
                durationMs: 1500,
                displayName: "lint",
                sourceKind: "user",
                pluginName: undefined,
                toolName: "Bash",
              },
              {
                hookRunId: "hr-2",
                hookIndex: 0,
                didExecute: false,
                state: "completed",
                startedAt: 1000,
                displayName: "skipped",
                sourceKind: "user",
                toolName: "Bash",
              },
            ],
          } as never,
        ]}
      />,
    );
    const trigger = container.querySelector(
      '[data-testid="v4-hook-details-trigger-turn-hook"]',
    ) as HTMLElement;
    expect(trigger).not.toBeNull();
    await click(trigger);
    await flush(60);
    expect(document.body.textContent).toContain("PostToolUse");
    expect(document.body.textContent).toContain("1.50s");
    expect(document.body.textContent).toContain("被策略拦截");
    expect(document.body.textContent).not.toContain("skipped");
  });
});

describe("reasoning 行", () => {
  it("关闭显示思考时只有首条 reasoning 可见", () => {
    const ctxOff = makeContext({
      messageStreamShowReasoning: false,
      messageStreamFirstReasoningRowId: 70,
    });
    const first = renderWith(
      <ConversationRowView row={reasoning({ rowId: 70, text: "第一段思考" })} context={ctxOff} />,
    );
    expect(shell(first.container, 70)).not.toBeNull();
    const second = renderWith(
      <ConversationRowView row={reasoning({ rowId: 71, text: "第二段思考" })} context={ctxOff} />,
    );
    expect(shell(second.container, 71)).toBeNull();
    expect(second.container.textContent).toBe("");
  });

  it("开启显示思考时后续 reasoning 也可见", () => {
    const { container } = renderWith(
      <ConversationRowView
        row={reasoning({ rowId: 72, text: "后续思考" })}
        context={makeContext({ messageStreamShowReasoning: true })}
      />,
    );
    expect(shell(container, 72)).not.toBeNull();
  });

  it("流式空思考不渲染占位；有文本时可手动展开看到内容", async () => {
    const emptyStream = renderWith(
      <ConversationRowView
        row={reasoning({ rowId: 73, text: "", state: "streaming" })}
        context={makeContext({ messageStreamShowReasoning: true })}
      />,
    );
    expect(emptyStream.container.textContent).toBe("");

    const { container } = renderWith(
      <ConversationRowView
        row={reasoning({ rowId: 74, text: "正在推演的细节", state: "streaming" })}
        context={makeContext({ messageStreamShowReasoning: true })}
      />,
    );
    expect(shell(container, 74)).not.toBeNull();
    const trigger = [...container.querySelectorAll("button")].find(
      (b) => b.getAttribute("aria-expanded") !== null,
    );
    expect(trigger).toBeDefined();
    await click(trigger!);
    await flush(20);
    expect(container.textContent).toContain("正在推演的细节");
  });
});

describe("timelineMarker 分隔线", () => {
  it("上下文压缩各状态显示对应文案，运行态无图标并带流光样式", () => {
    const cases: Array<{
      status: "success" | "running" | "noop" | "cancelled" | "failed" | "auto-success";
      label: string;
    }> = [
      { status: "success", label: "上下文已压缩" },
      { status: "running", label: "正在压缩上下文" },
      { status: "noop", label: "上下文已是最新，无需压缩" },
      { status: "cancelled", label: "上下文压缩已中断" },
      { status: "failed", label: "上下文压缩失败" },
      { status: "auto-success", label: "上下文已自动压缩" },
    ];
    for (const [index, c] of cases.entries()) {
      const row = marker({
        rowId: 80 + index,
        marker:
          c.status === "auto-success"
            ? { type: "compact", origin: "auto", status: "success" }
            : { type: "compact", origin: "manual", status: c.status },
      });
      const { container } = renderWith(<ConversationRowView row={row} context={makeContext()} />);
      expect(container.textContent).toContain(c.label);
      const divider = container.querySelector('[data-marker-type="compact"]')!;
      expect(divider.getAttribute("data-status")).toBe(
        c.status === "auto-success" ? "success" : c.status,
      );
      expect(divider.tagName).toBe("DIV");
      if (c.status === "running") {
        expect(container.innerHTML).toContain("animated-gradient-text");
        expect(divider.querySelector("svg")).toBeNull();
      }
    }
  });

  it("Office 模式下自动压缩用优化文案而不是压缩文案", () => {
    const { container } = renderWith(
      <ConversationTimelineMarkerDivider
        row={marker({ rowId: 90, marker: { type: "compact", origin: "auto", status: "success" } })}
        isOfficeMode
      />,
    );
    expect(container.textContent).toContain("已优化对话");
    expect(container.textContent).not.toContain("自动压缩");
  });

  it("forkNotice 无宿主跳转时是静态分隔线，有跳转时整行可点", async () => {
    const row = marker({
      rowId: 91,
      marker: { type: "forkNotice", parentSessionId: "parent-session", parentRowId: 777 },
    });
    const staticView = renderWith(<ConversationRowView row={row} context={makeContext()} />);
    const staticDivider = staticView.container.querySelector('[data-marker-type="forkNotice"]')!;
    expect(staticDivider.tagName).toBe("DIV");
    expect(staticDivider.textContent).toContain("从对话中派生");

    const onNavigateToRow = vi.fn();
    const clickable = renderWith(
      <ConversationRowView row={row} context={makeContext({ onNavigateToRow })} />,
    );
    const buttonDivider = clickable.container.querySelector('[data-marker-type="forkNotice"]')!;
    expect(buttonDivider.tagName).toBe("BUTTON");
    await click(buttonDivider);
    expect(onNavigateToRow).toHaveBeenCalledWith("parent-session", 777);
  });

  it("模型切换分隔线展示提供商与模型，目录在场时用真实名称", () => {
    const row = marker({
      rowId: 92,
      marker: {
        type: "modelChange",
        fromProvider: "p1",
        fromModel: "model-a",
        toProvider: "p2",
        toModel: "model-b",
        toThought: "high",
      },
    });
    const plain = renderWith(<ConversationRowView row={row} context={makeContext()} />);
    expect(plain.container.textContent).toContain("模型已切换 p1/model-a → p2/model-b");

    const view = {
      providers: [
        { providerId: "p1", providerName: "提供商一" },
        { providerId: "p2", providerName: "提供商二" },
      ],
    } as never;
    const named = renderWith(
      <ConversationTimelineMarkerDivider row={row} modelSelectionView={view} />,
    );
    expect(named.container.textContent).toContain("模型已切换 提供商一/model-a → 提供商二/model-b");
  });

  it("仅思考强度变化时显示档位切换，未知档位原样保留", () => {
    const row = marker({
      rowId: 93,
      marker: {
        type: "modelChange",
        fromProvider: "p1",
        fromModel: "model-a",
        fromThought: "low",
        toProvider: "p1",
        toModel: "model-a",
        toThought: "high",
      },
    });
    const { container } = renderWith(<ConversationRowView row={row} context={makeContext()} />);
    expect(container.textContent).toContain("思考强度已切换：低 → 高");

    const custom = marker({
      rowId: 94,
      marker: {
        type: "modelChange",
        fromProvider: "p1",
        fromModel: "model-a",
        fromThought: "档位甲",
        toProvider: "p1",
        toModel: "model-a",
        toThought: "档位乙",
      },
    });
    const customView = renderWith(<ConversationTimelineMarkerDivider row={custom} />);
    expect(customView.container.textContent).toContain("思考强度已切换：档位甲 → 档位乙");
  });

  it("首次使用模型显示正在使用且没有切换箭头图标", () => {
    const row = marker({
      rowId: 95,
      marker: { type: "modelChange", toProvider: "p2", toModel: "model-b", toThought: "high" },
    });
    const { container } = renderWith(<ConversationRowView row={row} context={makeContext()} />);
    expect(container.textContent).toContain("正在使用 p2/model-b");
    expect(container.querySelector('[data-marker-type="modelChange"] svg')).toBeNull();
  });

  it("goalVerify 各结果显示迭代次数与对应结论", () => {
    const cases: Array<{ outcome: "running" | "pass" | "notSatisfied" | "failed"; label: string }> =
      [
        { outcome: "running", label: "目标校验中" },
        { outcome: "pass", label: "目标已完成，任务结束" },
        { outcome: "notSatisfied", label: "目标未完成，任务继续" },
        { outcome: "failed", label: "目标未完成，任务继续" },
      ];
    for (const [index, c] of cases.entries()) {
      const { container } = renderWith(
        <ConversationRowView
          row={marker({
            rowId: 96 + index,
            marker: { type: "goalVerify", iteration: 3, outcome: c.outcome },
          })}
          context={makeContext()}
        />,
      );
      expect(container.textContent).toContain("第 3 次迭代");
      expect(container.textContent).toContain(c.label);
      expect(
        container.querySelector('[data-marker-type="goalVerify"]')?.getAttribute("data-status"),
      ).toBe(c.outcome);
    }
  });

  it("无 UI 的标记类型不渲染任何分隔线", () => {
    const payloads = [
      { type: "goalSet", objective: "新目标" },
      { type: "forkCreated", childSessionId: "child", atRowId: 1 },
      { type: "retryNotice", attempt: 2, reasonCode: "timeout" },
      { type: "checkpointRestored", checkpointId: "cp-1" },
    ] as const;
    for (const [index, payload] of payloads.entries()) {
      const { container } = renderWith(
        <ConversationRowView
          row={marker({ rowId: 100 + index, marker: payload })}
          context={makeContext()}
        />,
      );
      expect(container.textContent.trim()).toBe("");
    }
  });

  it("worktreeCreated 渲染可展开的创建结果块而不是分隔线", async () => {
    const { container } = renderWith(
      <ConversationRowView
        row={marker({
          rowId: 110,
          marker: {
            type: "worktreeCreated",
            path: "/workspace-wt",
            sha: "abc123",
            ref: "feature/x",
            output: "Preparing worktree at /workspace-wt",
          },
        })}
        context={makeContext()}
      />,
    );
    expect(container.querySelector('[data-marker-type="worktreeCreated"]')).toBeNull();
    expect(container.querySelector('[data-row-id="110"]')).not.toBeNull();
    expect(container.textContent).toContain("已创建");
    const trigger = [...container.querySelectorAll("button")].find(
      (b) => b.textContent?.includes("worktree") || b.textContent?.includes("已创建"),
    );
    expect(trigger).toBeDefined();
    await click(trigger!);
    await flush(20);
    expect(container.textContent).toContain("Preparing worktree at /workspace-wt");
  });
});

describe("toolCall 行", () => {
  it("普通读取工具显示文件路径与输出", () => {
    const { container } = renderWith(
      <ConversationRowView
        row={tool({
          rowId: 120,
          toolName: "Read",
          status: "success",
          input: { file_path: "/workspace/src/a.ts" },
          output: { text: "第一行内容" },
        })}
        context={makeContext()}
      />,
    );
    expect(shell(container, 120)).not.toBeNull();
    expect(container.textContent).toContain("a.ts");
  });

  it("运行中的命令显示命令文本", () => {
    const { container } = renderWith(
      <ConversationRowView
        row={tool({
          rowId: 121,
          toolName: "Bash",
          status: "running",
          input: { command: "echo hello-probe" },
        })}
        context={makeContext()}
      />,
    );
    expect(shell(container, 121)).not.toBeNull();
    expect(container.textContent).toContain("echo hello-probe");
  });

  it("Todo 工具默认隐藏，设置打开后显示", () => {
    const row = tool({
      rowId: 122,
      toolName: "TodoWrite",
      status: "success",
      input: { todos: [] },
    });
    const hidden = renderWith(<ConversationRowView row={row} context={makeContext()} />);
    expect(hidden.container.textContent).toBe("");
    const shown = renderWith(
      <ConversationRowView row={row} context={makeContext({ messageStreamShowTodos: true })} />,
    );
    expect(shell(shown.container, 122)).not.toBeNull();
  });

  it("publish_file 成功后在开关打开时显示下载入口并交给平台下载", async () => {
    const platform = makePlatform();
    const row = tool({
      rowId: 123,
      toolName: "publish_file",
      status: "success",
      output: {
        text: "published",
        display: {
          kind: "published_file",
          id: "3f6d1f52-7a1d-4c2e-9b8a-1234567890ab",
          name: "季度报告.pdf",
          size: 2048,
        },
      } as never,
    });
    const on = renderWith(
      <ConversationRowView row={row} context={makeContext({ showPublishedFiles: true })} />,
      platform.service,
    );
    expect(on.container.textContent).toContain("季度报告.pdf");
    expect(on.container.textContent).toContain("2,048 B");
    const download = [...on.container.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("下载"),
    );
    expect(download).toBeDefined();
    await click(download!);
    await flush(20);
    expect(platform.downloads).toEqual(["3f6d1f52-7a1d-4c2e-9b8a-1234567890ab"]);

    const off = renderWith(
      <ConversationRowView row={row} context={makeContext()} />,
      platform.service,
    );
    expect(
      [...off.container.querySelectorAll("button")].some((b) => b.textContent?.includes("下载")),
    ).toBe(false);
  });

  it("已发布图片在网页平台显示内联预览，点击可打开预览层并保留下载", async () => {
    const platform = makePlatform();
    const id = "3f6d1f52-7a1d-4c2e-9b8a-1234567890ab";
    const row = tool({
      rowId: 125,
      toolName: "publish_file",
      status: "success",
      output: {
        text: "published",
        display: {
          kind: "published_file",
          id,
          name: "图表 预览.png",
          size: 68,
          mediaType: "image/png",
        },
      } as never,
    });
    const { container } = renderWith(
      <ConversationRowView row={row} context={makeContext({ showPublishedFiles: true })} />,
      platform.service,
    );
    const image = container.querySelector("img");
    expect(image?.getAttribute("src")).toBe(`/api/v1/chat/files/${id}/preview`);
    expect(image?.getAttribute("alt")).toBe("图表 预览.png");
    expect(container.textContent).toContain("图表 预览.png");
    expect(container.textContent).toContain("68 B");
    const previewButton = [...container.querySelectorAll("button")].find(
      (button) => button.getAttribute("aria-label") === "打开图片预览: 图表 预览.png",
    );
    expect(previewButton?.getAttribute("aria-haspopup")).toBe("dialog");
    const download = [...container.querySelectorAll("button")].find((button) =>
      button.textContent?.includes("下载"),
    );
    expect(download).toBeDefined();
    await click(download!);
    await flush(20);
    expect(platform.downloads).toEqual([id]);

    await click(previewButton!);
    await flush(20);
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
  });

  it("已发布图片加载失败时显示可读说明并仍可下载", async () => {
    const platform = makePlatform();
    const id = "3f6d1f52-7a1d-4c2e-9b8a-1234567890ac";
    const row = tool({
      rowId: 126,
      toolName: "publish_file",
      status: "success",
      output: {
        text: "published",
        display: {
          kind: "published_file",
          id,
          name: "损坏 图片.webp",
          size: 12,
          mediaType: "image/webp",
        },
      } as never,
    });
    const { container } = renderWith(
      <ConversationRowView row={row} context={makeContext({ showPublishedFiles: true })} />,
      platform.service,
    );
    const image = container.querySelector("img");
    expect(image).not.toBeNull();
    await dispatch(image!, new Event("error"));
    expect(container.querySelector("img")).toBeNull();
    expect(container.textContent).toContain("暂时无法显示这张图片。");
    expect(container.textContent).toContain("损坏 图片.webp");
    expect(container.textContent).toContain("12 B");
    const download = [...container.querySelectorAll("button")].find((button) =>
      button.textContent?.includes("下载"),
    );
    expect(download).toBeDefined();
    await click(download!);
    await flush(20);
    expect(platform.downloads).toEqual([id]);
  });

  it("宿主未提供图片预览地址时不渲染图片或占位，仅保留原下载行", () => {
    const platform = makePlatform();
    const service = {
      ...platform.service,
      publishedFilePreviewUrl: undefined,
    } as unknown as typeof platform.service;
    const row = tool({
      rowId: 127,
      toolName: "publish_file",
      status: "success",
      output: {
        text: "published",
        display: {
          kind: "published_file",
          id: "3f6d1f52-7a1d-4c2e-9b8a-1234567890ad",
          name: "仅下载.png",
          size: 68,
          mediaType: "image/png",
        },
      } as never,
    });
    const { container } = renderWith(
      <ConversationRowView row={row} context={makeContext({ showPublishedFiles: true })} />,
      service,
    );
    expect(container.querySelector("img")).toBeNull();
    expect(container.textContent).toContain("仅下载.png");
    expect(container.textContent).not.toContain("暂时无法显示这张图片。");
    expect(
      [...container.querySelectorAll("button")].some((button) => button.textContent?.includes("下载")),
    ).toBe(true);
  });

  it("已关联工作流运行的发起行画成紧凑摘要卡，点击打开运行详情", async () => {
    const onOpenWorkflowRun = vi.fn();
    const summary = {
      runId: "run-1",
      toolCallId: "call-130",
      status: "running",
      nodesSettled: 1,
      nodesTotal: 3,
    } as never;
    const { container } = renderWith(
      <ConversationRowView
        row={tool({
          rowId: 130,
          toolCallId: "call-130",
          toolName: "CreateWorkflow",
          status: "success",
          input: { name: "示例工作流" },
        })}
        context={makeContext({
          sessionId: "session-1",
          workflowRunByToolCallId: new Map([["call-130", summary]]),
          onOpenWorkflowRun,
        })}
      />,
    );
    expect(shell(container, 130)).not.toBeNull();
    expect(container.querySelector('[data-testid="workflow-tool-summary"]')).not.toBeNull();
    expect(container.textContent).toContain("工作流");
    const opener = container.querySelector('[role="button"][aria-label="查看实例详情"]');
    expect(opener).toBeDefined();
    await click(opener!);
    await flush(20);
    expect(onOpenWorkflowRun).toHaveBeenCalledWith(
      expect.objectContaining({
        parentSessionId: "session-1",
        toolCallId: "call-130",
        runId: "run-1",
      }),
    );
  });
});

describe("userInput 行", () => {
  it("普通提问显示气泡与复制入口，点击复制原文", async () => {
    const platform = makePlatform();
    const { container } = renderWith(
      <ConversationRowView
        row={user({ rowId: 140, text: "帮我总结这份文档" })}
        context={makeContext()}
      />,
      platform.service,
    );
    expect(container.querySelector('[data-v4-user-input-bubble="true"]')?.textContent).toContain(
      "帮我总结这份文档",
    );
    await click(container.querySelector('[data-testid="v4-copy-140"]')!);
    await flush(20);
    expect(platform.clipboard).toEqual(["帮我总结这份文档"]);
    expect(container.querySelector('[role="status"]')?.textContent).toBe("已复制");
  });

  it("复制被拒绝时明确提示失败而不是假装成功", async () => {
    const platform = makePlatform();
    platform.failClipboard();
    const { container } = renderWith(
      <ConversationRowView row={user({ rowId: 141, text: "复制我" })} context={makeContext()} />,
      platform.service,
    );
    await click(container.querySelector('[data-testid="v4-copy-141"]')!);
    await flush(20);
    expect(platform.clipboard).toEqual([]);
    expect(container.querySelector('[role="status"]')?.textContent).toContain("复制失败");
  });

  it("引擎尾注只进入折叠披露，正文气泡不展示尾注原文", async () => {
    const body = "脚本让子代理做的事";
    const tail = "\n\n---\n引擎追加的结果标准";
    const { container } = renderWith(
      <ConversationRowView
        row={user({ rowId: 142, text: body + tail, epilogueStart: body.length })}
        context={makeContext()}
      />,
    );
    const bubble = container.querySelector('[data-v4-user-input-bubble="true"]')!;
    expect(bubble.textContent).toContain("脚本让子代理做的事");
    expect(bubble.textContent).not.toContain("引擎追加的结果标准");
    const toggle = [...container.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("工作流引擎附加说明"),
    )!;
    await click(toggle);
    expect(container.querySelector('[data-v4-user-input-epilogue-body="true"]')?.textContent).toBe(
      "引擎追加的结果标准",
    );
  });

  it("纯空白提问不渲染气泡但仍保留复制入口", () => {
    const { container } = renderWith(
      <ConversationRowView row={user({ rowId: 143, text: "   " })} context={makeContext()} />,
    );
    expect(container.querySelector('[data-v4-user-input-bubble="true"]')).toBeNull();
    expect(container.querySelector('[data-testid="v4-copy-143"]')).not.toBeNull();
  });

  it("提交状态文案显示在气泡下方", () => {
    const { container } = renderWith(
      <ConversationRowView
        row={user({ rowId: 144, text: "排队中的问题" })}
        context={makeContext()}
        userInputStatus="等待引导当前任务…"
      />,
    );
    expect(container.querySelector('[data-v4-user-input-status="true"]')?.textContent).toBe(
      "等待引导当前任务…",
    );
  });

  it("会话来源与 GenUI 来源分别显示对应归属说明", () => {
    const fromSession = renderWith(
      <ConversationRowView
        row={user({
          rowId: 145,
          text: "转交过来的任务",
          source: { kind: "session", sessionId: "sess-9", title: "原会话标题" },
        })}
        context={makeContext()}
      />,
    );
    expect(
      fromSession.container.querySelector('[data-v4-user-input-source="session"]')?.textContent,
    ).toContain("来自会话 原会话标题");
    expect(fromSession.container.querySelector('[data-source-session-id="sess-9"]')).not.toBeNull();

    const fromSessionNoTitle = renderWith(
      <ConversationRowView
        row={user({ rowId: 146, text: "转交", source: { kind: "session", sessionId: "sess-10" } })}
        context={makeContext()}
      />,
    );
    expect(fromSessionNoTitle.container.textContent).toContain("来自会话 sess-10");

    const fromGenUi = renderWith(
      <ConversationRowView
        row={user({
          rowId: 147,
          text: "图表问题",
          source: { kind: "genUi", path: "/views/chart", title: "销售图" },
        })}
        context={makeContext()}
      />,
    );
    expect(
      fromGenUi.container.querySelector('[data-v4-user-input-source="genUi"]')?.textContent,
    ).toContain("来自交互视图 销售图");

    const fromGenUiNoTitle = renderWith(
      <ConversationRowView
        row={user({ rowId: 148, text: "图表", source: { kind: "genUi", path: "/views/chart" } })}
        context={makeContext()}
      />,
    );
    expect(fromGenUiNoTitle.container.textContent).toContain("来自交互视图 Gen UI");
  });

  it("自动化来源按 runId 区分手动运行与定时任务，普通命令不显示来源", () => {
    const manual = renderWith(
      <ConversationRowView
        row={user({ rowId: 149, text: "手动跑一次", sourceCommandId: "auto-1:manual:run-9" })}
        context={makeContext()}
      />,
    );
    expect(
      manual.container.querySelector('[data-v4-user-input-automation-origin="manual"]')
        ?.textContent,
    ).toContain("由自动化手动运行");

    const scheduled = renderWith(
      <ConversationRowView
        row={user({ rowId: 150, text: "定时跑", sourceCommandId: "auto-2:1735689600000" })}
        context={makeContext()}
      />,
    );
    expect(
      scheduled.container.querySelector('[data-v4-user-input-automation-origin="schedule"]')
        ?.textContent,
    ).toContain("由定时任务发送");

    const ordinary = renderWith(
      <ConversationRowView
        row={user({ rowId: 151, text: "普通问题", sourceCommandId: "cmd-plain-1" })}
        context={makeContext()}
      />,
    );
    expect(ordinary.container.querySelector("[data-v4-user-input-automation-origin]")).toBeNull();
  });

  it("群聊合批消息按发送者逐条展开", () => {
    const { container } = renderWith(
      <ConversationRowView
        row={user({
          rowId: 152,
          text: "第一条话题消息\n\n第二条话题消息",
          botGroupSource: {
            botId: "bot-1",
            provider: "feishu",
            chatId: "chat-1",
            threadId: "thread-1",
            messageId: "m2",
            senderId: "u2",
            senderName: "乙",
            messages: [
              {
                messageId: "m1",
                senderId: "u1",
                senderName: "甲",
                text: "第一条话题消息",
                attachmentIndexes: [],
              },
              {
                messageId: "m2",
                senderId: "u2",
                senderName: "乙",
                text: "第二条话题消息",
                attachmentIndexes: [],
              },
            ],
          },
        })}
        context={makeContext()}
      />,
    );
    expect(container.querySelector('[data-topic-message-id="m1"]')?.textContent).toContain(
      "第一条话题消息",
    );
    expect(container.querySelector('[data-topic-message-id="m2"]')?.textContent).toContain(
      "第二条话题消息",
    );
    expect(container.textContent).toContain("甲");
    expect(container.textContent).toContain("乙");
  });

  it("正文里的代码评论块从气泡剥离并画成附件引用", async () => {
    const textBody =
      "请看看这处\n\n# Code comments:\n\n## Comment 1\nFile: /workspace/src/a.ts\nLines: L10-L12\nSelected text:\n```ts\nconst x = 1;\n```\nComment:\n这里需要改个名字";
    const { container } = renderWith(
      <ConversationRowView row={user({ rowId: 153, text: textBody })} context={makeContext()} />,
    );
    const bubble = container.querySelector('[data-v4-user-input-bubble="true"]')!;
    expect(bubble.textContent).toContain("请看看这处");
    expect(bubble.textContent).not.toContain("# Code comments");
    const attachments = container.querySelector('[data-v4-user-input-attachments="true"]')!;
    expect(attachments.textContent).toContain("1 条评论");
    const chip = [...attachments.querySelectorAll("button,[role='button']")].find((b) =>
      b.textContent?.includes("1 条评论"),
    )!;
    expect(chip).toBeDefined();
    await dispatch(chip, new MouseEvent("pointerover", { bubbles: true, cancelable: true }));
    await until(() => expect(document.body.textContent).toContain("这里需要改个名字"));
    expect(document.body.textContent).toContain("a.ts");
  });

  it("对话引用显示在附件区且引用文本不进入气泡正文", async () => {
    const { container } = renderWith(
      <ConversationRowView
        row={user({
          rowId: 154,
          text: "针对这段回答继续追问",
          conversationQuotes: [{ text: "被引用的助手原文片段" }],
        })}
        context={makeContext()}
      />,
    );
    const attachments = container.querySelector('[data-v4-user-input-attachments="true"]')!;
    expect(attachments.textContent).toContain("1 条引用");
    const bubble = container.querySelector('[data-v4-user-input-bubble="true"]')!;
    expect(bubble.textContent).not.toContain("被引用的助手原文片段");
    const chip = [...attachments.querySelectorAll("button,[role='button']")].find((b) =>
      b.textContent?.includes("1 条引用"),
    )!;
    expect(chip).toBeDefined();
    await dispatch(chip, new MouseEvent("pointerover", { bubbles: true, cancelable: true }));
    await until(() => expect(document.body.textContent).toContain("被引用的助手原文片段"));
    expect(bubble.textContent).not.toContain("被引用的助手原文片段");
  });

  it("普通文件附件以药丸显示文件名且不打开空气泡", () => {
    const { container } = renderWith(
      <ConversationRowView
        row={user({
          rowId: 155,
          text: "",
          attachments: [
            { ref: "att-1", fileName: "季度报告.pdf", mime: "application/pdf", bytes: 2048 },
          ],
        })}
        context={makeContext()}
      />,
    );
    expect(container.querySelector('[data-v4-user-input-bubble="true"]')).toBeNull();
    expect(
      container.querySelector('[data-v4-user-input-attachment-pills="true"]')?.textContent,
    ).toContain("季度报告.pdf");
  });

  it("话题历史附件显示条数而不是文件名", () => {
    const { container } = renderWith(
      <ConversationRowView
        row={user({
          rowId: 156,
          text: "带历史上下文",
          attachments: [
            {
              ref: "att-2",
              fileName: "history.bin",
              mime: "application/octet-stream",
              bytes: 10,
              sourceKind: "topic-history",
              messageCount: 5,
            },
          ],
        })}
        context={makeContext()}
      />,
    );
    expect(container.textContent).toContain("话题历史 · 5 条消息");
    expect(container.textContent).not.toContain("history.bin");
  });

  it("Markdown 附件点击后经宿主读取并在预览中显示解码文本", async () => {
    const readMarkdownAttachment = vi.fn(async () => ({
      bytes: new TextEncoder().encode("# 会议纪要\n正文第一段"),
      mediaType: "text/markdown",
    }));
    const { container } = renderWith(
      <ConversationRowView
        row={user({
          rowId: 157,
          entityId: "ent-157",
          text: "看看纪要",
          attachments: [{ ref: "att-md", fileName: "notes.md", mime: "text/markdown", bytes: 32 }],
        })}
        context={makeContext({ readMarkdownAttachment })}
      />,
    );
    const openButton = container.querySelector('[role="button"][aria-label="打开文本附件"]');
    expect(openButton).not.toBeNull();
    await click(openButton!);
    await until(() => expect(document.body.textContent).toContain("正文第一段"));
    expect(readMarkdownAttachment).toHaveBeenCalledTimes(1);
    expect(readMarkdownAttachment).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: "session-1",
        ref: "att-md",
        mediaType: "text/markdown",
        target: expect.objectContaining({ rowId: 157, entityId: "ent-157" }),
        attachmentIndex: 0,
      }),
    );
  });

  it("图片附件加载成功后显示缩略图，读取参数带稳定行目标", async () => {
    const readAttachment = vi.fn(async () => ({
      url: "https://example.test/cat.png",
      mediaType: "image/png",
    }));
    const { container } = renderWith(
      <ConversationRowView
        row={user({
          rowId: 158,
          entityId: "ent-158",
          text: "看截图",
          attachments: [{ ref: "att-img", fileName: "cat.png", mime: "image/png", bytes: 99 }],
        })}
        context={makeContext({ readAttachment: readAttachment as never })}
      />,
    );
    await until(() =>
      expect(container.querySelector("img")?.getAttribute("src")).toBe(
        "https://example.test/cat.png",
      ),
    );
    expect(readAttachment).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: "session-1", ref: "att-img" }),
    );
  });

  it("图片读取失败后点击入口显式重试，成功才恢复预览", async () => {
    let attempt = 0;
    const readAttachment = vi.fn(async () => {
      attempt += 1;
      if (attempt === 1) throw new Error("offline");
      return { url: "https://example.test/retry.png", mediaType: "image/png" };
    });
    const { container } = renderWith(
      <ConversationRowView
        row={user({
          rowId: 159,
          entityId: "ent-159",
          text: "看截图",
          attachments: [{ ref: "att-img2", fileName: "retry.png", mime: "image/png", bytes: 99 }],
        })}
        context={makeContext({ readAttachment: readAttachment as never })}
      />,
    );
    await until(() =>
      expect(
        container
          .querySelector('[data-v4-user-input-media-attachments="true"]')
          ?.getAttribute("title") ?? container.innerHTML,
      ).toContain("已无法预览"),
    );
    const retryButton = container.querySelector('[role="button"][aria-label="打开图片预览"]');
    expect(retryButton).toBeDefined();
    await click(retryButton!);
    await until(() =>
      expect(container.querySelector("img")?.getAttribute("src")).toBe(
        "https://example.test/retry.png",
      ),
    );
    expect(attempt).toBe(2);
  });

  it("没有读取能力时图片不 loading、不给空预览入口", async () => {
    const { container } = renderWith(
      <ConversationRowView
        row={user({
          rowId: 160,
          text: "看截图",
          attachments: [{ ref: "att-img3", fileName: "cat.png", mime: "image/png", bytes: 99 }],
        })}
        context={makeContext({ sessionId: null })}
      />,
    );
    await flush(30);
    expect(container.querySelector("img")?.getAttribute("src") ?? "").toBe("");
    expect(container.querySelector('[role="button"][aria-label="打开图片预览"]')).toBeNull();
  });

  it("远控模式下用户复制入口常显", () => {
    const remote = renderWith(
      <ConversationRowView
        row={user({ rowId: 161, text: "远控的问题" })}
        context={makeContext({ compactForRemoteControl: true })}
      />,
    );
    const cls = remote.container.querySelector('[data-v4-message-actions="user"]')?.className ?? "";
    expect(cls).toContain("opacity-100");
  });
});
