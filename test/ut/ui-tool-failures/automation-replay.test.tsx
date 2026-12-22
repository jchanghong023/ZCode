// @vitest-environment jsdom
import { expect, it, vi } from "bun:test";
import {
  CronCreateAutomationCard,
  readCronCreateAutomationSummary,
} from "../../../packages/ui/src/ToolCallBlocks/renderers/cron-create.js";
import {
  OffPeakCreateTaskCard,
  readOffPeakCreateTaskSummary,
} from "../../../packages/ui/src/ToolCallBlocks/renderers/offpeak-create.js";
import { render } from "../support/render.js";
import { buttonByLabel, click, makeToolCall, textOf, wrap } from "../ui-tool-views/fixtures.js";

it.each([{ unit: "fortnight" }, { interval: "72" }, { hour: "6" }, { anchorAt: "2026-01-01" }])(
  "recovers the saved Cron receipt and uses its compatible schedule when the new rule is malformed (%j)",
  async (invalid) => {
    const automation = readCronCreateAutomationSummary(
      makeToolCall({
        toolName: "CronCreate",
        output: "Automation saved.",
        raw: {
          result: {
            content: {
              automation: {
                automation_id: " weekly-report ",
                title: "Send weekly report",
                cron_expr: "15 6 * * 1",
                scheduleRule: {
                  unit: "hourly",
                  interval: 72,
                  hour: 6,
                  minute: 15,
                  anchorAt: 1_760_000_000_000,
                  ...invalid,
                },
              },
            },
          },
        },
      }),
    );
    if (!automation) throw new Error("Missing archived automation receipt");
    const open = vi.fn<(id?: string) => void>();
    const { container } = render(
      wrap(<CronCreateAutomationCard automation={automation} onOpenAutomationsMain={open} />),
    );
    expect(textOf(container)).toContain("Send weekly report");
    expect(textOf(container)).toMatch(/周一.*06:15/);
    expect(textOf(container)).not.toContain("72");
    await click(buttonByLabel(container, "去到定时任务"));
    expect(open).toHaveBeenCalledExactlyOnceWith("weekly-report");
  },
);

it("uses a navigable idle-task receipt instead of malformed or identifier-free previews", async () => {
  const task = readOffPeakCreateTaskSummary(
    makeToolCall({
      toolName: "OffPeakCreate",
      output: "Task accepted.",
      raw: {
        rawOutput: "{incomplete archive",
        output: '[{"offPeakTaskId":"outer-array-id"}]',
        result: {
          content: { task: { offPeakTaskId: "  ", title: "Wrong preview", queuePosition: 2 } },
        },
      },
      content:
        '{"task":{"offPeakTaskId":" nightly-reports ","title":"  ","status":"  ","queuePosition":-1}}',
    }),
  );
  if (!task) throw new Error("Missing archived idle-task receipt");
  const open = vi.fn<(id?: string, tab?: "scheduled" | "idle") => void>();
  const { container } = render(
    wrap(<OffPeakCreateTaskCard task={task} onOpenAutomationsMain={open} />),
  );
  expect(textOf(container)).toContain("闲时任务");
  expect(textOf(container)).toContain("已加入闲时队列 · 将在本会话中运行");
  expect(textOf(container)).not.toContain("排队第");
  expect(textOf(container)).not.toContain("Wrong preview");
  await click(buttonByLabel(container, "去到闲时任务"));
  expect(open).toHaveBeenCalledExactlyOnceWith("nightly-reports", "idle");
});
