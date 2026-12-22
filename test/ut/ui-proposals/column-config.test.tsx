// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "bun:test";
import { AIReqProposalColumnConfig } from "../../../packages/ui/src/aireq/proposals/AIReqProposalColumnConfig.js";
import {
  compactColumns,
  detailedColumns,
  type ProposalColumn,
} from "../../../packages/ui/src/aireq/proposals/proposalColumns.js";
import { ZCodeIntlProvider } from "../../../packages/ui/src/i18n/IntlProvider.js";
import { render } from "../support/render.js";
import {
  buttonByLabel,
  buttonByText,
  click,
  clickCheckbox,
  flushAsync,
  installDomStubs,
  keyDown,
  setInputValue,
} from "./helpers.js";

beforeEach(() => installDomStubs());
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function setup(overrides: Partial<Parameters<typeof AIReqProposalColumnConfig>[0]> = {}) {
  const props = {
    columns: ["title", "id", "release"] as ProposalColumn[],
    visibleColumns: ["title", "id", "release"] as ProposalColumn[],
    mergedColumns: {},
    autoFit: false,
    disabled: false,
    saving: false,
    zh: true,
    onChange: vi.fn(),
    onReset: vi.fn(),
    onRetry: vi.fn(),
    ...overrides,
  };
  const wrap = (node: React.ReactNode) => <ZCodeIntlProvider>{node}</ZCodeIntlProvider>;
  const rendered = render(wrap(<AIReqProposalColumnConfig {...props} />));
  return {
    props,
    ...rendered,
    rerender: (node: React.ReactNode) => rendered.rerender(wrap(node)),
  };
}

async function openDialog(container: HTMLElement) {
  click(buttonByText(container, "列配置"));
  await flushAsync();
}

function fieldLabel(text: string): HTMLLabelElement {
  const found = [...document.body.querySelectorAll<HTMLLabelElement>("label")].find(
    (el) => el.textContent?.trim() === text,
  );
  if (!found) throw new Error(`missing field label ${text}`);
  return found;
}

describe("AIReqProposalColumnConfig", () => {
  it("打开后可搜索字段：无匹配提示，命中按中文名过滤", async () => {
    const { container } = setup();
    expect(buttonByText(container, "列配置")).toBeTruthy();
    await openDialog(container);
    expect(document.body.textContent).toContain("可选字段");
    expect(document.body.textContent).toContain("基础信息");
    const search = document.body.querySelector<HTMLInputElement>('input[aria-label="搜索字段"]')!;
    setInputValue(search, "不存在字段xyz");
    await flushAsync();
    expect(document.body.textContent).toContain("没有匹配的字段。");
    setInputValue(search, "测试责任人");
    await flushAsync();
    expect(document.body.textContent).toContain("测试责任人");
    expect(document.body.textContent).not.toContain("设计责任人");
  });

  it("勾选未选字段追加到末尾，取消勾选移除，已选计数同步", async () => {
    const { container, props, rerender } = setup();
    await openDialog(container);
    clickCheckbox(fieldLabel("需求空间"));
    expect(props.onChange).toHaveBeenCalledWith(["title", "id", "release", "domain"]);
    vi.mocked(props.onChange).mockClear();
    click(buttonByLabel(document.body, "隐藏 需求编号"));
    expect(props.onChange).toHaveBeenCalledWith(["title", "release"]);
    rerender(
      <AIReqProposalColumnConfig {...props} columns={["title"]} visibleColumns={["title"]} />,
    );
    await flushAsync();
    const titleBox = fieldLabel("标题").querySelector('[role="checkbox"]') as HTMLButtonElement;
    expect(titleBox.disabled).toBe(true);
    expect(document.body.textContent).toContain("已选字段");
  });

  it("预设按钮应用对应列集与自适应标记，当前预设 aria-pressed", async () => {
    const { container, props, rerender } = setup({
      columns: [...compactColumns],
      visibleColumns: [...compactColumns],
      autoFit: true,
    });
    await openDialog(container);
    const compact = buttonByText(document.body, "精简");
    expect(compact.getAttribute("aria-pressed")).toBe("true");
    click(buttonByText(document.body, "责任分工"));
    expect(props.onChange).toHaveBeenCalledWith(
      expect.arrayContaining(["title", "id", "owner", "requester"]),
      false,
    );
    const firstArg = vi.mocked(props.onChange).mock.calls.at(-1)![0];
    expect(firstArg[0]).toBe("title");
    click(buttonByText(document.body, "全部字段"));
    expect(props.onChange).toHaveBeenCalledWith([...detailedColumns], false);
    rerender(<AIReqProposalColumnConfig {...props} columns={compactColumns} autoFit={false} />);
    await flushAsync();
    expect(buttonByText(document.body, "精简").getAttribute("aria-pressed")).toBe("false");
  });

  it("已选字段可上移、下移、隐藏；首尾移动按钮禁用", async () => {
    const { container, props } = setup();
    await openDialog(container);
    expect(buttonByLabel(document.body, "上移 标题").disabled).toBe(true);
    expect(buttonByLabel(document.body, "下移 PI").disabled).toBe(true);
    click(buttonByLabel(document.body, "上移 需求编号"));
    expect(props.onChange).toHaveBeenCalledWith(["id", "title", "release"]);
    vi.mocked(props.onChange).mockClear();
    click(buttonByLabel(document.body, "下移 标题"));
    expect(props.onChange).toHaveBeenCalledWith(["id", "title", "release"]);
    vi.mocked(props.onChange).mockClear();
    click(buttonByLabel(document.body, "隐藏 PI"));
    expect(props.onChange).toHaveBeenCalledWith(["title", "id"]);
  });

  it("自适应开启时展示独立列/并入/宽度足够三种布局状态，关闭时不展示", async () => {
    const { container, rerender } = setup({
      autoFit: true,
      visibleColumns: ["title"],
      mergedColumns: { id: "title" },
    });
    await openDialog(container);
    const text = document.body.textContent ?? "";
    expect(text).toContain("独立列");
    expect(text).toContain("并入标题");
    expect(text).toContain("宽度足够时显示");
    expect(text).toContain("窄屏将进展与停留时间合并展示");
    rerender(
      <AIReqProposalColumnConfig
        columns={["title", "id", "release"]}
        visibleColumns={["title"]}
        mergedColumns={{ id: "title" }}
        autoFit={false}
        disabled={false}
        saving={false}
        zh={true}
        onChange={vi.fn()}
        onReset={vi.fn()}
        onRetry={vi.fn()}
      />,
    );
    await flushAsync();
    expect(document.body.textContent).not.toContain("独立列");
    expect(document.body.textContent).not.toContain("并入标题");
  });

  it("保存中提示、失败错误与重试、恢复默认均可达", async () => {
    const { container, props, rerender } = setup({ saving: true });
    await openDialog(container);
    expect(document.body.textContent).toContain("正在保存列配置…");
    click(buttonByText(document.body, "恢复默认"));
    expect(props.onReset).toHaveBeenCalledTimes(1);
    rerender(<AIReqProposalColumnConfig {...props} saving={false} error="列配置尚未保存。" />);
    await flushAsync();
    const alert = [...document.body.querySelectorAll('[role="alert"]')].find((el) =>
      el.textContent?.includes("列配置尚未保存。"),
    );
    expect(alert).toBeTruthy();
    click(buttonByText(document.body, "重试"));
    expect(props.onRetry).toHaveBeenCalledTimes(1);
  });

  it("禁用状态下触发按钮不可点；英文界面文案完整", async () => {
    const { container } = setup({ disabled: true, zh: false, onChange: vi.fn() });
    const trigger = buttonByText(container, "Columns");
    expect(trigger.disabled).toBe(true);
    const enabled = setup({ zh: false });
    click(buttonByText(enabled.container, "Columns"));
    await flushAsync();
    expect(document.body.textContent).toContain("Available fields");
    expect(document.body.textContent).toContain("Selected fields");
    const search = document.body.querySelector<HTMLInputElement>(
      'input[aria-label="Search fields"]',
    )!;
    setInputValue(search, "zzzz");
    await flushAsync();
    expect(document.body.textContent).toContain("No matching fields.");
    expect(buttonByLabel(document.body, "Move Requirement ID up")).toBeTruthy();
  });

  it("只剩一列时拖动手柄与隐藏均禁用", async () => {
    const { container } = setup({ columns: ["title"], visibleColumns: ["title"] });
    await openDialog(container);
    expect(buttonByLabel(document.body, "拖动 标题").disabled).toBe(true);
    expect(buttonByLabel(document.body, "隐藏 标题").disabled).toBe(true);
  });

  it("关闭弹窗后搜索词被清空，再次打开显示全部字段组", async () => {
    const { container } = setup();
    await openDialog(container);
    const search = document.body.querySelector<HTMLInputElement>('input[aria-label="搜索字段"]')!;
    setInputValue(search, "测试责任人");
    await flushAsync();
    expect(document.body.textContent).not.toContain("设计责任人");
    const close = document.body.querySelector<HTMLButtonElement>('button[aria-label="Close"]');
    if (close) {
      click(close);
    } else {
      keyDown(document.activeElement ?? document.body, { key: "Escape" });
    }
    await flushAsync();
    click(buttonByText(container, "列配置"));
    await flushAsync();
    const reopened = document.body.querySelector<HTMLInputElement>('input[aria-label="搜索字段"]')!;
    expect(reopened.value).toBe("");
    expect(document.body.textContent).toContain("设计责任人");
  });
});
