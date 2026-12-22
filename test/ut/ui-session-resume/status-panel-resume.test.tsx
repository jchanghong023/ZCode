// @vitest-environment jsdom
import { act, useState } from "react";
import { expect, it, vi } from "bun:test";
import type { PlanState } from "../../../packages/shared/src/zcode-protocol-v4/index.js";
import { ConversationStatusPanel } from "../../../packages/ui/src/v4/ConversationStatusPanel.js";
import { render } from "../support/render.js";
import { buttonByLabel, click, wrap } from "../ui-session-status/helpers.js";
import { until } from "../ui-session/harness.js";

function ControlledPanel() {
  const [variant, setVariant] = useState<"panel" | "mini" | null>("panel");
  return (
    <ConversationStatusPanel
      workspacePath="/workspace"
      summaryPanelVariantOverride={variant}
      onVariantChange={setVariant}
      plan={{ updatedAt: 1, items: [{ id: "p1", content: "继续检查报表", status: "inProgress" }] }}
    />
  );
}

it("键盘收起实际面板后把焦点交给摘要，键盘用户可立即重新展开", async () => {
  const { container } = render(wrap(<ControlledPanel />));
  const collapse = container.querySelector<HTMLButtonElement>("[data-status-panel-collapse]");
  if (!collapse) throw new Error("缺少状态面板收起按钮");
  act(() => collapse.focus());
  const escape = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
  act(() => {
    collapse.dispatchEvent(escape);
  });
  expect(escape.defaultPrevented).toBe(true);
  const expand = buttonByLabel(container, "展开状态");
  expect(expand.textContent).toContain("继续检查报表");
  await until(() => document.activeElement === expand, "焦点返回摘要按钮");
  click(expand);
  expect(container.querySelector("[data-status-panel-collapse]")).not.toBeNull();
  expect(container.querySelector('[data-plan-status="inProgress"]')?.textContent).toContain(
    "继续检查报表",
  );
});

it("混合状态的折叠区不误报全部完成或待处理，触屏切换预览能读取各项真实状态", () => {
  const items: PlanState["items"] = [
    { id: "1", content: "已导入附件", status: "completed" },
    { id: "2", content: "尚未整理的附件", status: "pending" },
    { id: "3", content: "当前核对报表", status: "inProgress" },
    { id: "4", content: "检查小计", status: "pending" },
    { id: "5", content: "重算差额", status: "pending" },
    { id: "6", content: "已提前取得签名", status: "completed" },
    { id: "7", content: "尚未发送报表", status: "pending" },
  ];
  vi.stubGlobal("matchMedia", (media: string) => ({
    matches: media === "(hover: none)",
    media,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
  }));
  try {
    const { container } = render(
      wrap(
        <ConversationStatusPanel
          workspacePath="/workspace"
          summaryPanelVariantOverride="panel"
          plan={{ updatedAt: 1, items }}
        />,
      ),
    );
    const preceding = buttonByLabel(container, "前面 2 项");
    const following = buttonByLabel(container, "后面 2 项");
    click(preceding);
    const preview = (group: string) =>
      [
        ...document.querySelectorAll(
          `[data-status-todo-preview-content="${group}"] [data-plan-status]`,
        ),
      ].map((row) => [row.textContent, row.getAttribute("data-plan-status")]);
    expect(preview("preceding")).toEqual([
      ["已导入附件", "completed"],
      ["尚未整理的附件", "pending"],
    ]);
    click(following);
    expect(preceding.getAttribute("aria-expanded")).toBe("false");
    expect(following.getAttribute("aria-expanded")).toBe("true");
    expect(preview("following")).toEqual([
      ["已提前取得签名", "completed"],
      ["尚未发送报表", "pending"],
    ]);
  } finally {
    vi.unstubAllGlobals();
  }
});
