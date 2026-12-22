// @vitest-environment jsdom
import { act } from "react";
import { afterEach, expect, it, vi } from "bun:test";
import { AIReqProposalTable } from "../../../packages/ui/src/aireq/proposals/AIReqProposalTable.js";
import type { ProposalTablePreferences } from "../../../packages/ui/src/aireq/proposals/proposalColumns.js";
import {
  buttonByLabel,
  buttonByText,
  click,
  flushAsync,
  keyDown,
  makeRequirement,
  makeSource,
  makeView,
  renderWith,
  setInputValue,
  waitFor,
} from "../ui-proposals/helpers.js";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("隐藏当前排序列保存失败时列表保留已提交配置，重试后按创建时间重排", async () => {
  const prefs: ProposalTablePreferences = {
    columns: ["title", "id", "date"],
    sort: { column: "id", direction: "ascending" },
    autoFit: false,
  };
  const source = makeSource(
    makeView({
      requirements: [
        makeRequirement({ id: "IR001", title: "Earlier title", createdAt: "2026-04-01T00:00:00Z" }),
        makeRequirement({ id: "IR002", title: "Later title", createdAt: "2026-05-01T00:00:00Z" }),
      ],
    }),
    {},
    prefs,
  );
  vi.mocked(source.saveProposalTablePreferences).mockRejectedValueOnce(new Error("存储暂不可用"));
  const { container } = renderWith(source, <AIReqProposalTable />);
  const header = () => container.querySelector("thead")!;
  const firstRow = () => container.querySelector("tbody tr")?.textContent;
  await waitFor(() => expect(firstRow()).toContain("Earlier title"));
  await waitFor(() =>
    expect(header().querySelector('[aria-sort="ascending"]')?.textContent).toContain("需求编号"),
  );

  const config = buttonByText(container, "列配置");
  click(config);
  click(buttonByLabel(document.body, "隐藏 需求编号"));
  await waitFor(() => expect(document.body.textContent).toContain("列配置尚未保存"));
  expect(header().textContent).toContain("需求编号");
  expect(firstRow()).toContain("Earlier title");
  expect(buttonByText(header(), "标题").disabled).toBe(true);
  const dialog = document.querySelector('[role="dialog"]')!;
  click(buttonByText(dialog, "重试"));
  await waitFor(() => expect(firstRow()).toContain("Later title"));
  expect(header().textContent).not.toContain("需求编号");
  expect(header().querySelector('[aria-sort="descending"]')?.textContent).toContain("创建时间");
  expect(buttonByText(header(), "标题").disabled).toBe(false);
  expect(source.saveProposalTablePreferences).toHaveBeenCalledTimes(2);
  expect(source.saveProposalTablePreferences).toHaveBeenLastCalledWith({
    columns: ["title", "date"],
    sort: { column: "date", direction: "descending" },
    autoFit: false,
  });
});

it("按停留时间排序，已完成的 IR 不争最长标记，筛选后标记随匹配结果移动", async () => {
  const enteredAt = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();
  const source = makeSource(
    makeView({
      requirements: [
        makeRequirement({
          id: "IR001",
          title: "Short issue",
          cloudFields: { completedAnalysisTime: enteredAt(3) },
        }),
        makeRequirement({
          id: "IR002",
          title: "Long issue",
          cloudFields: { completedAnalysisTime: enteredAt(8) },
        }),
        makeRequirement({
          id: "IR003",
          title: "Closed issue",
          process: "完成",
          cloudFields: { completedDate: enteredAt(48) },
        }),
      ],
    }),
    {},
    {
      columns: ["title", "dwellTime"],
      sort: { column: "dwellTime", direction: "descending" },
    },
  );
  const { container } = renderWith(source, <AIReqProposalTable />);
  await waitFor(() => {
    const rows = [...container.querySelectorAll("tbody tr")];
    expect(rows.map((row) => row.querySelector("th")?.textContent)).toEqual([
      expect.stringContaining("Closed issue"),
      expect.stringContaining("Long issue"),
      expect.stringContaining("Short issue"),
    ]);
    expect(rows[0]?.querySelector("[data-longest-stay]")).toBeNull();
    expect(rows[1]?.querySelector("[data-longest-stay]")?.textContent).toContain("8 小时");
  });
  const search = container.querySelector<HTMLInputElement>(
    'input[aria-label="搜索标题、编号或原文"]',
  )!;
  setInputValue(search, "Short issue");
  await waitFor(() => {
    expect(container.querySelectorAll("tbody tr")).toHaveLength(1);
    expect(container.querySelector("tbody [data-longest-stay]")?.textContent).toContain("3 小时");
  });
});

it("键盘取消拖动不写入列顺序，放下后提交实际移动并更新表格列", async () => {
  const prefs: ProposalTablePreferences = {
    columns: ["title", "id", "release"],
    sort: { column: "id", direction: "ascending" },
    autoFit: false,
  };
  const source = makeSource(makeView(), {}, prefs);
  const { container } = renderWith(source, <AIReqProposalTable />);
  const config = buttonByText(container, "列配置");
  await waitFor(() => expect(config.disabled).toBe(false));
  click(config);
  async function liftTitle() {
    const handle = buttonByLabel(document.body, "拖动 标题");
    const items = [...handle.closest("ol")!.querySelectorAll("li")];
    // jsdom 无布局；为真实键盘传感器提供三行不重叠的矩形。
    items.forEach((item, index) => {
      vi.spyOn(item, "getBoundingClientRect").mockReturnValue(
        new DOMRect(10, 30 + index * 40, 200, 36),
      );
    });
    act(() => handle.focus());
    keyDown(handle, { key: " ", code: "Space" });
    await waitFor(() => expect(handle.getAttribute("aria-pressed")).toBe("true"));
    await flushAsync(); // KeyboardSensor attaches its document listener asynchronously.
    return handle;
  }
  const cancelled = await liftTitle();
  keyDown(cancelled, { key: "Escape", code: "Escape" });
  await waitFor(() => expect(document.querySelector('[role="dialog"]')).toBeNull());
  expect(source.saveProposalTablePreferences).not.toHaveBeenCalled();

  click(config);
  const handle = await liftTitle();
  keyDown(handle, { key: "ArrowDown", code: "ArrowDown" });
  await waitFor(() => expect(document.body.textContent).toContain("标题已移到需求编号"));
  keyDown(handle, { key: " ", code: "Space" });
  await waitFor(() =>
    expect(source.saveProposalTablePreferences).toHaveBeenCalledWith({
      ...prefs,
      columns: ["id", "title", "release"],
    }),
  );
  await waitFor(() =>
    expect(container.querySelector("thead th")?.textContent?.trim()).toBe("需求编号"),
  );
});
