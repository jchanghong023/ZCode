// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AIReqProposalTable } from "../../../packages/ui/src/aireq/proposals/AIReqProposalTable.js";
import {
  detailedColumns,
  defaultProposalPreferences,
  type ProposalTablePreferences,
} from "../../../packages/ui/src/aireq/proposals/proposalColumns.js";
import { useAIReq } from "../../../packages/ui/src/aireq/AIReqContext.js";
import type { AIReqContextValue } from "../../../packages/ui/src/aireq/context-types.js";
import {
  buttonByLabel,
  buttonByText,
  click,
  clickCheckbox,
  flushAsync,
  installDomStubs,
  keyDown,
  makeRequirement,
  makeSource,
  makeView,
  renderWith,
  setInputValue,
  setViewportWidth,
  waitFor,
} from "./helpers.js";

beforeEach(() => {
  installDomStubs();
  setViewportWidth(1400);
  localStorage.clear();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  setViewportWidth(1400);
});

function richItem(id = "IR001") {
  return makeRequirement({
    id,
    title: "导出完整记录",
    originalText: "导出全部审计记录。",
    process: "开发",
    delivererOwner: "s66666666",
    owner: "s22222222",
    seId: "s33333333",
    de: "s44444444",
    te: "s55555555",
    srIds: ["SR1", "SR2"],
    documentVersion: {
      number: 2,
      confirmation: { employeeId: "s66666666", confirmedAt: "2026-11-20T00:00:00Z" },
    },
    documentHistory: [
      {
        number: 1,
        confirmation: { employeeId: "s66666666", confirmedAt: "2026-11-15T00:00:00Z" },
        materials: [],
        srs: [],
      },
    ],
    cloudFields: {
      domain: "领域一",
      priorityLevel: "高",
      estimatedWorkloadManday: 3,
      sumWorkloadManday: 5,
      completedAnalysisTime: new Date(Date.now() - 3 * 24 * 3600_000).toISOString(),
      turnTestTime: "2026-11-01",
      labels: ["甲", "乙"],
      needBreak: true,
      developEndTime: "2026-12-01",
    },
  });
}

async function renderTable(
  view = makeView({ requirements: [richItem()] }),
  prefs?: ProposalTablePreferences,
) {
  const source = makeSource(view, {}, prefs === undefined ? null : prefs);
  const rendered = renderWith(source, <AIReqProposalTable />);
  await waitFor(() => {
    const table = rendered.container.querySelector("table");
    expect(table?.hidden).toBe(false);
  });
  return { source, ...rendered };
}

function searchInput(container: HTMLElement): HTMLInputElement {
  const found = container.querySelector<HTMLInputElement>(
    'input[aria-label="搜索标题、编号或原文"]',
  );
  if (!found) throw new Error("missing search input");
  return found;
}

function rowTexts(container: HTMLElement): string[] {
  return [...container.querySelectorAll("tbody tr")].map(
    (row) => row.querySelector("th")?.textContent?.trim().replace(/\s+/g, " ").slice(0, 40) ?? "",
  );
}

describe("AIReqProposalTable 渲染", () => {
  it("紧凑默认列展示标题、编号、责任人、进展、停留、版本与工作量", async () => {
    const { container } = await renderTable();
    const text = container.textContent ?? "";
    expect(text).toContain("IR001");
    expect(text).toContain("66666666"); // 当前责任人 delivererOwner
    expect(text).toContain("44444444"); // 开发责任人
    expect(text).toContain("55555555"); // 测试责任人
    expect(text).toContain("V2 · 已定版");
    // 已定版时不显示上次定版链接（仅草稿版本回指上一确认版）
    expect(text).not.toContain("上次定版");
    expect(text).toContain("3 | 5 人天");
    expect(text).toContain("共 1 条需求");
    // 最长停留标记：唯一未完成需求即最长
    const longest = container.querySelector("[data-longest-stay]");
    expect(longest?.textContent).toContain("3 天");
    expect(longest?.textContent).toContain("（最长）");
    const versionButton = buttonByLabel(document.body, "V2 · 已定版 · 导出完整记录");
    expect(versionButton).toBeTruthy();
  });

  it("详细列展示发布、提出人、提交人、日期、SR 数、优先级、标签与布尔字段", async () => {
    const prefs: ProposalTablePreferences = {
      autoFit: false,
      columns: [...detailedColumns],
      sort: defaultProposalPreferences.sort,
    };
    const { container } = await renderTable(makeView({ requirements: [richItem()] }), prefs);
    const text = container.textContent ?? "";
    expect(text).toContain("发布一");
    expect(text).toContain("22222222"); // 需求提出人
    expect(text).toContain("11111111"); // 提交人
    const headers = [...container.querySelectorAll("thead th")];
    const srIndex = headers.findIndex((header) => header.textContent?.trim() === "SR 数量");
    expect(container.querySelector("tbody tr")?.children[srIndex]?.textContent).toBe("2");
    expect(text).toContain("高"); // 优先级
    expect(text).toContain("领域一");
    expect(text).toContain("甲、乙"); // 标签数组以、连接（默认分支 join）
    expect(text).toContain("人天");
    const time = container.querySelector("time");
    expect(time?.getAttribute("datetime")).toBeTruthy();
    expect(time?.getAttribute("title")).toBe("北京时间");
  });

  it("无文档版本时展示暂无文档，草稿版本回指上次定版", async () => {
    const draft = makeRequirement({
      id: "IR002",
      title: "草稿需求",
      documentVersion: { number: 1 },
      documentHistory: [
        {
          number: 0,
          confirmation: { employeeId: "s1", confirmedAt: "2026-01-01T00:00:00Z" },
          materials: [],
          srs: [],
        },
      ],
    });
    const none = makeRequirement({ id: "IR003", title: "无文档需求" });
    const { container } = await renderTable(makeView({ requirements: [draft, none] }));
    const text = container.textContent ?? "";
    expect(text).toContain("V1 · 草稿");
    expect(text).toContain("暂无文档");
    expect(text).toContain("上次定版 V0");
  });

  it("只显示当前项目的行；空进展显示破折号", async () => {
    const other = makeRequirement({ id: "IRX", projectId: "project-b", title: "他项目需求" });
    const noProcess = makeRequirement({ id: "IR004", title: "无进展需求", process: undefined });
    const { container } = await renderTable(makeView({ requirements: [other, noProcess] }));
    expect(container.textContent).not.toContain("他项目需求");
    expect(container.textContent).toContain("无进展需求");
    expect(container.textContent).toContain("共 1 条需求");
    const headers = [...container.querySelectorAll("thead th")];
    const processIndex = headers.findIndex((header) => header.textContent?.trim() === "进展");
    expect(container.querySelector("tbody tr")?.children[processIndex]?.textContent).toBe("—");
  });

  it("当前 PI 无需求与当前项目无需求的空状态文案不同", async () => {
    let captured: AIReqContextValue | null;
    function Probe() {
      captured = useAIReq();
      return null;
    }
    const source = makeSource(makeView({ requirements: [] }));
    const { container } = renderWith(
      source,
      <>
        <Probe />
        <AIReqProposalTable />
      </>,
    );
    await waitFor(() => {
      expect(container.textContent).toContain("当前项目暂无需求。");
    });
    act(() => captured!.openProject("project-a", "release-2"));
    await waitFor(() => {
      expect(captured!.selection.releaseId).toBe("release-2");
      expect(container.textContent).toContain("当前 PI 暂无需求。");
    });
    expect(source.readWorkflow).toHaveBeenCalled();
  });
});

describe("AIReqProposalTable 搜索与筛选", () => {
  function twoItems() {
    return makeView({
      requirements: [
        richItem("IR001"),
        makeRequirement({
          id: "IR002",
          title: "导入数据",
          originalText: "批量导入外部数据。",
          process: "分析",
          createdAt: "2026-11-02T00:00:00Z",
          releaseId: "release-2",
          cloudFields: { priorityLevel: "低" },
        }),
      ],
    });
  }

  it("关键词按标题、原文、编号过滤并显示匹配计数与芯片，移除芯片清空", async () => {
    const { container } = await renderTable(twoItems());
    const input = searchInput(container);
    setInputValue(input, "导入");
    await flushAsync();
    expect(container.textContent).not.toContain("导出完整记录");
    expect(container.textContent).toContain("匹配 1 条 · 当前范围共 2 条");
    // 回车结束编辑后出现关键词芯片
    keyDown(input, { key: "Enter" });
    await flushAsync();
    const remove = buttonByLabel(document.body, "移除 关键词：导入");
    click(remove);
    await flushAsync();
    expect(container.textContent).toContain("导出完整记录");
    expect(container.textContent).toContain("共 2 条需求");
    // 编号搜索
    setInputValue(searchInput(container), "ir002");
    await flushAsync();
    expect(container.textContent).toContain("导入数据");
    expect(container.textContent).not.toContain("导出完整记录");
    // 原文搜索
    setInputValue(searchInput(container), "审计记录");
    await flushAsync();
    expect(container.textContent).toContain("导出完整记录");
    expect(searchInput(container).value).toBe("审计记录");
  });

  it("无匹配时显示空状态并可清除筛选回焦搜索框", async () => {
    const { container } = await renderTable(twoItems());
    setInputValue(searchInput(container), "不存在的词");
    await waitFor(() => {
      expect(container.textContent).toContain("没有符合筛选条件的需求。");
    });
    click(buttonByText(container, "清除筛选"));
    await flushAsync();
    expect(container.textContent).toContain("导出完整记录");
    expect(searchInput(container).value).toBe("");
    expect(document.activeElement).toBe(searchInput(container));
  });

  it("表头列筛选弹出选项，勾选后即时过滤并生成移除芯片", async () => {
    const { container } = await renderTable(twoItems());
    click(buttonByLabel(document.body, "筛选 进展"));
    await flushAsync();
    // 选项搜索先收窄为分析
    const optionSearch = document.body.querySelector<HTMLInputElement>(
      'input[aria-label="搜索筛选选项"]',
    );
    expect(optionSearch).toBeTruthy();
    setInputValue(optionSearch!, "分析");
    await flushAsync();
    const label = [...document.body.querySelectorAll("label")].find((el) =>
      el.textContent?.includes("分析"),
    );
    expect(label).toBeTruthy();
    clickCheckbox(label!);
    await flushAsync();
    expect(container.textContent).toContain("导入数据");
    expect(container.textContent).not.toContain("导出完整记录");
    // 工具栏芯片带字段名与值，点移除恢复
    const remove = buttonByLabel(document.body, "移除 进展：分析");
    click(remove);
    await flushAsync();
    expect(container.textContent).toContain("导出完整记录");
    expect(document.activeElement).toBe(searchInput(container));
  });

  it("列筛选可全选/清空、无匹配选项提示，清空选择回焦搜索", async () => {
    const { container } = await renderTable(twoItems());
    click(buttonByLabel(document.body, "筛选 进展"));
    await flushAsync();
    const optionSearch = document.body.querySelector<HTMLInputElement>(
      'input[aria-label="搜索筛选选项"]',
    )!;
    // 搜索无结果
    setInputValue(optionSearch, "zzz");
    await flushAsync();
    expect(document.body.textContent).toContain("没有匹配的选项。");
    setInputValue(optionSearch, "");
    await flushAsync();
    // 全选两项等价于不过滤（两项都被选中）
    const allLabel = [...document.body.querySelectorAll("label")].find((el) =>
      el.textContent?.trim().startsWith("全选"),
    );
    clickCheckbox(allLabel!);
    await flushAsync();
    expect(container.textContent).toContain("导出完整记录");
    expect(container.textContent).toContain("导入数据");
    // 清空选择
    click(buttonByText(document.body, "清空选择"));
    await flushAsync();
    const devLabel = [...document.body.querySelectorAll("label")].find(
      (el) => el.textContent?.trim() === "开发",
    );
    expect(
      devLabel!.querySelector<HTMLElement>('[role="checkbox"]')!.getAttribute("aria-checked"),
    ).toBe("false");
    expect(document.activeElement).toBe(optionSearch);
  });

  it("通过搜索框下拉添加筛选：选字段、勾选、确定后生效；字段搜索无结果有提示", async () => {
    const { container } = await renderTable(twoItems());
    const input = searchInput(container);
    keyDown(input, { key: "ArrowDown" });
    await flushAsync();
    expect(document.body.textContent).toContain("常用字段");
    const fieldSearch = document.body.querySelector<HTMLInputElement>(
      'input[aria-label="搜索筛选字段"]',
    );
    expect(fieldSearch).toBeTruthy();
    setInputValue(fieldSearch!, "不存在字段");
    await flushAsync();
    expect(document.body.textContent).toContain("没有匹配的字段。");
    setInputValue(fieldSearch!, "优先级");
    await flushAsync();
    click(buttonByText(document.body, "优先级"));
    await flushAsync();
    expect(document.body.textContent).toContain("确定");
    const lowLabel = [...document.body.querySelectorAll("label")].find(
      (el) => el.textContent?.trim() === "低",
    );
    clickCheckbox(lowLabel!);
    await flushAsync();
    click(buttonByText(document.body, "确定"));
    await flushAsync();
    expect(container.textContent).toContain("导入数据");
    expect(container.textContent).not.toContain("导出完整记录");
    expect(buttonByLabel(document.body, "移除 优先级：低")).toBeTruthy();
  });

  it("清除筛选按钮一次清掉关键词与列筛选", async () => {
    const { container } = await renderTable(twoItems());
    setInputValue(searchInput(container), "导入");
    keyDown(searchInput(container), { key: "Enter" });
    await flushAsync();
    click(buttonByText(container, "清除筛选"));
    await flushAsync();
    expect(container.textContent).toContain("共 2 条需求");
    expect(searchInput(container).value).toBe("");
  });
});

describe("AIReqProposalTable 排序与分页", () => {
  it("点击编号表头切换升降序并播报排序，aria-sort 同步", async () => {
    const view = makeView({
      requirements: [
        makeRequirement({ id: "IR010", title: "乙需求", createdAt: "2026-11-03T00:00:00Z" }),
        makeRequirement({ id: "IR002", title: "甲需求", createdAt: "2026-11-01T00:00:00Z" }),
      ],
    });
    const { container } = await renderTable(view);
    // 默认日期降序：IR010 在前
    expect(rowTexts(container)[0]).toContain("乙需求");
    click(buttonByText(container, "需求编号"));
    await flushAsync();
    expect(container.textContent).toContain("排序：需求编号 · 升序");
    expect(rowTexts(container)[0]).toContain("甲需求");
    const headerCell = [...container.querySelectorAll("th")].find((th) =>
      th.textContent?.includes("需求编号"),
    );
    expect(headerCell?.getAttribute("aria-sort")).toBe("ascending");
    click(buttonByText(container, "需求编号"));
    await flushAsync();
    expect(container.textContent).toContain("排序：需求编号 · 降序");
    expect(rowTexts(container)[0]).toContain("乙需求");
  });

  it("超过 20 条分页：下一页/上一页、页码播报与筛选后回第一页", async () => {
    const requirements = Array.from({ length: 25 }, (_, index) =>
      makeRequirement({
        id: `IR${String(index + 1).padStart(3, "0")}`,
        title: `需求 ${index + 1}`,
        createdAt: `2026-11-${String(index + 1).padStart(2, "0")}T00:00:00Z`,
      }),
    );
    const { container } = await renderTable(makeView({ requirements }));
    expect(container.querySelectorAll("tbody tr")).toHaveLength(20);
    expect(container.textContent).toContain("第 1–20 条");
    expect(container.textContent).toContain("第 1 页，共 2 页");
    const prev = buttonByLabel(container, "上一页");
    expect(prev.getAttribute("aria-disabled")).toBe("true");
    click(buttonByLabel(container, "下一页"));
    await flushAsync();
    expect(container.querySelectorAll("tbody tr").length).toBeLessThanOrEqual(5);
    expect(container.textContent).toContain("第 21–25 条");
    expect(container.textContent).not.toContain("需求 1 ");
    click(buttonByLabel(container, "上一页"));
    await flushAsync();
    expect(container.textContent).toContain("第 1–20 条");
    // 筛选重置页码：从第 2 页搜索后只剩 1 页结果，清除后回到第 1 页而非旧页码
    click(buttonByLabel(container, "下一页"));
    await flushAsync();
    setInputValue(searchInput(container), "需求 2");
    await flushAsync();
    expect(container.textContent).toContain("匹配 7 条 · 当前范围共 25 条");
    expect(container.textContent).not.toContain("第 1 页，共 2 页");
    setInputValue(searchInput(container), "");
    await flushAsync();
    expect(container.textContent).toContain("第 1–20 条");
    expect(container.textContent).toContain("需求 25");
  });
});

describe("AIReqProposalTable 列配置加载与窄屏折叠", () => {
  it("偏好读取中显示准备状态，失败显示错误且重试可恢复", async () => {
    const gate = Promise.withResolvers<null>();
    const source = makeSource(makeView({ requirements: [richItem()] }));
    vi.mocked(source.readProposalTablePreferences)
      .mockRejectedValueOnce(new Error("boom"))
      .mockImplementation(() => gate.promise);
    const { container } = renderWith(source, <AIReqProposalTable />);
    await waitFor(() => {
      expect(container.textContent).toContain("列配置读取失败。");
    });
    click(buttonByText(container, "重试"));
    await flushAsync();
    expect(container.textContent).toContain("正在准备需求表格…");
    gate.resolve(null);
    await waitFor(() => {
      expect(container.textContent).toContain("导出完整记录");
    });
  });

  it("窄屏把编号与责任人折叠进标题单元格，停留时间并入进展", async () => {
    setViewportWidth(700);
    const { container } = await renderTable();
    const headerTexts = [...container.querySelectorAll("thead th")].map((th) =>
      th.textContent?.trim(),
    );
    // 编号/责任人不再是独立列（仅标题头内的排序按钮保留编号名）
    expect(headerTexts).not.toContain("需求编号");
    expect(headerTexts).not.toContain("当前责任人");
    const titleCell = container.querySelector("tbody th");
    expect(titleCell?.textContent).toContain("IR001");
    expect(titleCell?.textContent).toContain("当前责任人");
    expect(titleCell?.textContent).toContain("66666666");
    // 停留时间出现在进展单元格内
    const bodyText = container.querySelector("tbody tr")?.textContent ?? "";
    expect(bodyText).toContain("3 天");
  });

  it("极窄屏把进展也折叠进标题", async () => {
    setViewportWidth(500);
    const { container } = await renderTable();
    const titleCell = container.querySelector("tbody th");
    expect(titleCell?.textContent).toContain("开发");
    const headerTexts = [...container.querySelectorAll("thead th")].map((th) =>
      th.textContent?.trim(),
    );
    expect(headerTexts).not.toContain("进展");
  });

  it("手动列配置不参与折叠：窄屏仍按配置显示独立编号列", async () => {
    setViewportWidth(500);
    const prefs: ProposalTablePreferences = {
      autoFit: false,
      columns: ["title", "id", "owner", "process"],
      sort: { column: "date", direction: "descending" },
    };
    const { container } = await renderTable(makeView({ requirements: [richItem()] }), prefs);
    const headerTexts = [...container.querySelectorAll("thead th")].map((th) => th.textContent);
    expect(headerTexts.join(" ")).toContain("需求编号");
    expect(headerTexts.join(" ")).toContain("进展");
  });
});
