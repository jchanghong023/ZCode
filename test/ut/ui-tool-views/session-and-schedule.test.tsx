// @vitest-environment jsdom
import { describe, expect, it, vi } from "bun:test";
import {
  CronCreateAutomationCard,
  readCronCreateAutomationSummary,
} from "../../../packages/ui/src/ToolCallBlocks/renderers/cron-create.js";
import {
  OffPeakCreateTaskCard,
  readOffPeakCreateTaskSummary,
} from "../../../packages/ui/src/ToolCallBlocks/renderers/offpeak-create.js";
import { render } from "../support/render.js";
import {
  buttonByLabel,
  click,
  expand,
  makeNode,
  makePlatform,
  makeToolCall,
  renderToolNode,
  textOf,
  wrap,
} from "./fixtures.js";

describe("session tool cards", () => {
  it("lists searchable sessions and distinguishes partial coverage and another page", async () => {
    const platform = makePlatform();
    const { container } = renderToolNode(
      makeNode({
        toolName: "ListSessions",
        input: { title: "部署" },
        output: {
          sessions: [
            { session: { sessionId: "release-1" }, title: "部署说明", status: "idle" },
            { session: { sessionId: "long-session-number-123456" }, status: "needs_attention" },
          ],
          searchScope: { unavailableSources: [{ source: "other-workspace" }] },
          nextCursor: "next-page",
        },
      }),
      { platform: platform.service },
    );
    expect(textOf(container)).toContain("找到 2 个会话");
    expect(textOf(container)).not.toContain("部署说明");
    await expand(container);
    expect(textOf(container)).toMatch(/部署说明.*空闲.*long-session…123456.*需要处理/);
    expect(textOf(container)).toContain("搜索范围不完整，部分来源未搜索");
    expect(textOf(container)).toContain("还有更多结果");
    await click(buttonByLabel(container, "复制 会话"));
    expect(platform.clipboard).toEqual(["部署说明 — 空闲\nlong-session…123456 — 需要处理"]);
  });

  it("replaces legacy messages with a current read failure rather than surfacing stale success", async () => {
    const node = makeNode({
      toolName: "ReadSession",
      input: { sessionId: "release" },
      raw: {
        rawOutput: JSON.stringify({
          view: "messages",
          summary: { title: "部署会话" },
          messages: [
            { role: "assistant", text: "上一轮结论" },
            { role: "tool", bytes: 42 },
          ],
        }),
      },
    });
    const platform = makePlatform();
    const { container, update } = renderToolNode(node, { platform: platform.service });
    expect(textOf(container)).toContain("部署会话");
    await expand(container);
    expect(textOf(container)).toContain("上一轮结论");
    expect(textOf(container)).not.toContain("bytes");
    await click(buttonByLabel(container, "复制 消息记录"));
    expect(platform.clipboard).toEqual(["助手\n上一轮结论"]);

    update({
      ...node,
      toolCall: {
        ...node.toolCall,
        status: "failed",
        output: "read aborted",
        error: "访问权限已失效",
      },
    });
    expect(textOf(container)).toContain("执行失败");
    expect(textOf(container)).toContain("访问权限已失效");
    expect(textOf(container)).not.toContain("上一轮结论");
  });

  it("shows a distinct acceptance receipt, and copies the actual delivered prompt after a clipboard failure", async () => {
    const platform = makePlatform();
    const node = makeNode({
      toolName: "SendToSession",
      input: { sessionId: "review-3", prompt: "请复核修订\n只看第二节" },
      output: { admission: "accepted", delivery: "queued", reason: "目标仍有活动任务" },
    });
    const { container, update } = renderToolNode(node, { platform: platform.service });
    expect(textOf(container)).toContain("已排队");
    expect(textOf(container)).not.toContain("已完成");
    await expand(container);
    expect(textOf(container)).toContain("目标仍有活动任务");
    platform.failClipboard();
    await click(buttonByLabel(container, "复制 消息"));
    expect(container.querySelector("[role='status']")?.textContent).toContain("复制失败，请重试。");

    platform.allowClipboard();
    await click(buttonByLabel(container, "复制 消息"));
    expect(platform.clipboard).toEqual(["请复核修订\n只看第二节"]);
    expect(container.querySelector("[role='status']")).toBeNull();
    expect(buttonByLabel(container, "已复制 消息").title).toBe("已复制");

    update({
      ...node,
      toolCall: { ...node.toolCall, output: { admission: "rejected", reason: "目标已归档" } },
    });
    expect(textOf(container)).toContain("已拒绝");
    expect(textOf(container)).toContain("目标已归档");
    expect(textOf(container)).not.toContain("目标仍有活动任务");
  });

  it("on wait timeout shows distinct session count, explicit progress and actionable attention text", async () => {
    const { container } = renderToolNode(
      makeNode({
        toolName: "WaitSessions",
        output: {
          status: "timed_out",
          operations: [
            {
              operation: { session: { sessionId: "validation" } },
              status: "needs_attention",
              attention: { message: "确认回滚计划" },
            },
            { operation: { session: { sessionId: "validation" } }, status: "completed" },
            {
              operation: { session: { sessionId: "publish" } },
              status: "running",
              reason: "等待审批",
            },
          ],
        },
      }),
    );
    expect(textOf(container)).toContain("2 个会话");
    expect(textOf(container)).toContain("等待超时");
    await expand(container);
    expect(textOf(container)).toMatch(
      /validation.*需要处理.*确认回滚计划.*publish.*进行中.*等待审批/,
    );
  });

  it("preserves a truncated text result rather than drawing an empty message history", async () => {
    const { container } = renderToolNode(
      makeNode({
        toolName: "ReadSession",
        input: { sessionId: "release" },
        output: "长输出已保存，只显示第一段…",
      }),
    );
    expect(textOf(container)).toContain("文本结果");
    await expand(container);
    expect(textOf(container)).toContain("长输出已保存，只显示第一段…");
    expect(textOf(container)).not.toContain("暂无消息");
  });
});

describe("automation result cards", () => {
  it("cron summary renders the actual repeat interval rather than the compatibility cron", async () => {
    const automation = readCronCreateAutomationSummary(
      makeToolCall({
        toolName: "CronCreate",
        output: JSON.stringify({
          automation: {
            automationId: "cron-release",
            title: "清理过期构建",
            cronExpr: "0 * * * *",
            recurring: true,
            scheduleRule: {
              unit: "hourly",
              interval: 50,
              hour: 0,
              minute: 0,
              anchorAt: 1_700_000_000_000,
            },
          },
        }),
      }),
    );
    if (!automation) throw new Error("CronCreate did not yield a navigable result");
    const open = vi.fn<(id?: string) => void>();
    const { container } = render(
      wrap(<CronCreateAutomationCard automation={automation} onOpenAutomationsMain={open} />),
    );
    expect(textOf(container)).toContain("清理过期构建");
    expect(textOf(container)).toMatch(/每\s*50\s*小时/);
    await click(buttonByLabel(container, "去到定时任务"));
    expect(open.mock.calls).toEqual([["cron-release"]]);
  });

  it("a one-off scheduled action never masquerades as a recurring task", () => {
    const automation = readCronCreateAutomationSummary(
      makeToolCall({
        toolName: "CronUpdate",
        output: "[invalid snapshot",
        raw: {
          rawOutput: {
            automation_id: "reminder-1",
            cron_expr: "*/4 * * * *",
            recurring: false,
            maxRuns: 1,
            scheduleRule: {
              unit: "minute",
              interval: 4,
              hour: 0,
              minute: 0,
              anchorAt: 1_700_000_000_000,
            },
          },
        },
      }),
    );
    if (!automation) throw new Error("Missing historical scheduled action");
    const { container } = render(wrap(<CronCreateAutomationCard automation={automation} />));
    expect(textOf(container)).toContain("定时任务");
    expect(textOf(container)).toContain("自定义");
    expect(textOf(container)).not.toMatch(/每\s*4\s*分钟/);
    expect(buttonByLabel(container, "去到定时任务").disabled).toBe(true);
  });

  it("idle task shows its original queue position and navigates to the idle tab when available", async () => {
    const task = readOffPeakCreateTaskSummary(
      makeToolCall({
        toolName: "OffPeakCreate",
        raw: {
          result: {
            content: { task: { offPeakTaskId: "nightly-2", title: "整理缓存", queuePosition: 3 } },
          },
        },
      }),
    );
    if (!task) throw new Error("OffPeakCreate did not yield a navigable result");
    const open = vi.fn<(id?: string, tab?: "scheduled" | "idle") => void>();
    const { container, rerender } = render(wrap(<OffPeakCreateTaskCard task={task} />));
    expect(textOf(container)).toContain("排队第 3 位 · 将在本会话中运行");
    expect(buttonByLabel(container, "去到闲时任务").disabled).toBe(true);
    rerender(wrap(<OffPeakCreateTaskCard task={task} onOpenAutomationsMain={open} />));
    await click(buttonByLabel(container, "去到闲时任务"));
    expect(open.mock.calls).toEqual([["nightly-2", "idle"]]);
  });
});
