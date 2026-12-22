// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "bun:test";
import {
  buildCsvTableText,
  buildMarkdownTableText,
  MarkdownTable,
  MarkdownTableBody,
  MarkdownTableCell,
  MarkdownTableHead,
  MarkdownTableHeader,
  MarkdownTableRow,
  resolveMarkdownTableFrameDistances,
  resolveMarkdownTableStickyScrollbarMode,
  resolveMarkdownTableStickyScrollbarOffset,
  resolveMarkdownTableVirtualScrollMax,
  resolveMarkdownTableVirtualScrollbarMetrics,
} from "../../../packages/ui/src/components/ai-elements/markdown-table.js";
import { MessageResponse } from "../../../packages/ui/src/components/ai-elements/message.js";
import { act } from "react";
import {
  buttonByLabel,
  click,
  createPlatformMock,
  delay,
  flushAsync,
  keyDown,
  pointer,
  renderWithProviders,
} from "./helpers.js";
import { TID_V4_TIMELINE_BOTTOM } from "../../../packages/shared/src/test-ids.js";

describe("buildMarkdownTableText", () => {
  it("空行集输出空串，仅表头输出表头加分隔行", () => {
    expect(buildMarkdownTableText([])).toBe("");
    expect(buildMarkdownTableText([["A", "B"]])).toBe("| A | B |\n| --- | --- |");
  });

  it("列数取最宽行，短行补空单元格", () => {
    expect(buildMarkdownTableText([["A"], ["1", "2", "3"], ["x"]])).toBe(
      "| A |  |  |\n| --- | --- | --- |\n| 1 | 2 | 3 |\n| x |  |  |",
    );
  });

  it("转义反斜杠与管道符，换行转为 <br>", () => {
    expect(
      buildMarkdownTableText([
        ["a|b", "c\\d"],
        ["line1\nline2", "e"],
      ]),
    ).toBe("| a\\|b | c\\\\d |\n| --- | --- |\n| line1<br>line2 | e |");
  });

  it("空行数组行all-empty 仍保留结构（单列空表头）", () => {
    expect(buildMarkdownTableText([[]])).toBe("|  |\n| --- |");
  });
});

describe("buildCsvTableText", () => {
  it("带 UTF-8 BOM，行间 CRLF，逗号/引号/换行单元格加引号转义", () => {
    const csv = buildCsvTableText([
      ["name", "note"],
      ["a,b", 'say "hi"'],
      ["multi\nline", "plain"],
    ]);
    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(csv.slice(1)).toBe('name,note\r\n"a,b","say ""hi"""\r\n"multi\nline",plain');
  });

  it("公式型单元格前缀单引号防注入（含前导空白与制表）", () => {
    const csv = buildCsvTableText([
      ["f"],
      ["=SUM(A1:A2)"],
      ["+cmd"],
      ["-2+3"],
      ["@mention"],
      ["  =cmd"],
      ["\t=cmd"],
      ["safe"],
    ]);
    const lines = csv.slice(1).split("\r\n");
    expect(lines).toEqual([
      "f",
      "'=SUM(A1:A2)",
      "'+cmd",
      "'-2+3",
      "'@mention",
      "'  =cmd",
      "'\t=cmd",
      "safe",
    ]);
  });

  it("空输入只剩 BOM，空行产生空行段", () => {
    expect(buildCsvTableText([])).toBe("\uFEFF");
    expect(buildCsvTableText([[], ["x"]])).toBe("\uFEFF\r\nx");
  });
});

describe("表格几何纯函数", () => {
  it("frame 距离：左右间距、借位上限与滚动槽宽，inset 超过间距时钳制为零", () => {
    expect(
      resolveMarkdownTableFrameDistances({
        frameWidth: 400,
        frameLeft: 120,
        frameRight: 520,
        rootLeft: 80,
        rootRight: 600,
      }),
    ).toEqual({
      leftDistance: 40,
      maxLeftOffset: 40,
      scrollbarWidth: 480,
      rightDistance: 80,
      maxViewportWidth: 480,
    });
    expect(
      resolveMarkdownTableFrameDistances({
        frameWidth: 400,
        frameLeft: 120,
        frameRight: 520,
        rootLeft: 80,
        rootRight: 600,
        leftInset: 100,
        rightInset: 600,
      }),
    ).toMatchObject({ maxLeftOffset: 0, scrollbarWidth: 0, maxViewportWidth: 0 });
    // frame 超出 root 时距离钳制为 0 而不是负数
    expect(
      resolveMarkdownTableFrameDistances({
        frameWidth: 100,
        frameLeft: 10,
        frameRight: 110,
        rootLeft: 50,
        rootRight: 90,
      }),
    ).toMatchObject({ leftDistance: 0, rightDistance: 0 });
  });

  it("虚拟滚动条度量：溢出时拇指按比例，滚到末尾贴边，无溢出时拇指占满", () => {
    const mid = resolveMarkdownTableVirtualScrollbarMetrics({
      scrollLeft: 400,
      scrollMax: 800,
      tableWidth: 1000,
      trackWidth: 200,
    });
    expect(mid.contentWidth).toBe(1000);
    expect(mid.thumbWidth).toBe(40);
    expect(mid.thumbLeft).toBe(80);

    const end = resolveMarkdownTableVirtualScrollbarMetrics({
      scrollLeft: 800,
      scrollMax: 800,
      tableWidth: 1000,
      trackWidth: 200,
    });
    expect(end.thumbLeft).toBe(160);

    const fits = resolveMarkdownTableVirtualScrollbarMetrics({
      scrollLeft: 0,
      scrollMax: 0,
      tableWidth: 150,
      trackWidth: 200,
    });
    expect(fits).toEqual({ contentWidth: 200, thumbLeft: 0, thumbWidth: 200 });

    const zeroTrack = resolveMarkdownTableVirtualScrollbarMetrics({
      scrollLeft: -5,
      scrollMax: -1,
      tableWidth: -10,
      trackWidth: 0,
    });
    expect(zeroTrack.thumbWidth).toBe(0);
    expect(zeroTrack.thumbLeft).toBe(0);
  });

  it("虚拟滚动最大值仅由表格宽减槽宽决定并钳制非负", () => {
    expect(resolveMarkdownTableVirtualScrollMax({ tableWidth: 1000, trackWidth: 200 })).toBe(800);
    expect(resolveMarkdownTableVirtualScrollMax({ tableWidth: 100, trackWidth: 200 })).toBe(0);
  });

  it("sticky 模式：高度超过可见区 80% 才启用，禁用开关与 dock 影响可见高度", () => {
    expect(
      resolveMarkdownTableStickyScrollbarMode({
        stickyScrollbarDisabled: true,
        viewportHeight: 1000,
        dockHeight: 0,
        tableHeight: 900,
      }),
    ).toBe(false);
    expect(
      resolveMarkdownTableStickyScrollbarMode({
        stickyScrollbarDisabled: false,
        viewportHeight: 1000,
        dockHeight: 0,
        tableHeight: 900,
      }),
    ).toBe(true);
    expect(
      resolveMarkdownTableStickyScrollbarMode({
        stickyScrollbarDisabled: false,
        viewportHeight: 1000,
        dockHeight: 0,
        tableHeight: 800,
      }),
    ).toBe(false);
    // dock 占去 600 后可见高度仅 400，500 高表格超过 80% 阈值
    expect(
      resolveMarkdownTableStickyScrollbarMode({
        stickyScrollbarDisabled: false,
        viewportHeight: 1000,
        dockHeight: 600,
        tableHeight: 500,
      }),
    ).toBe(true);
    expect(
      resolveMarkdownTableStickyScrollbarMode({
        stickyScrollbarDisabled: false,
        viewportHeight: 100,
        dockHeight: 200,
        tableHeight: 500,
      }),
    ).toBe(false);
  });

  it("sticky 偏移：在视口内时为零，超出下边界时上移且不越过表格顶部", () => {
    expect(
      resolveMarkdownTableStickyScrollbarOffset({
        frameTop: 100,
        frameBottom: 900,
        scrollbarHeight: 24,
        viewportBottom: 800,
      }),
    ).toBe(-100);
    expect(
      resolveMarkdownTableStickyScrollbarOffset({
        frameTop: 100,
        frameBottom: 900,
        scrollbarHeight: 24,
        viewportBottom: 950,
      }),
    ).toBe(0);
    expect(
      resolveMarkdownTableStickyScrollbarOffset({
        frameTop: 100,
        frameBottom: 900,
        scrollbarHeight: 24,
        viewportBottom: 50,
      }),
    ).toBe(-776);
  });
});

function directTable() {
  return (
    <MarkdownTable>
      <MarkdownTableHeader>
        <MarkdownTableRow>
          <MarkdownTableHead>名称</MarkdownTableHead>
          <MarkdownTableHead>公式</MarkdownTableHead>
        </MarkdownTableRow>
      </MarkdownTableHeader>
      <MarkdownTableBody>
        <MarkdownTableRow>
          <MarkdownTableCell> 总计 </MarkdownTableCell>
          <MarkdownTableCell>=SUM(A1:A2)</MarkdownTableCell>
        </MarkdownTableRow>
        <MarkdownTableRow>
          <MarkdownTableCell>多行 空白文本</MarkdownTableCell>
          <MarkdownTableCell>普通值</MarkdownTableCell>
        </MarkdownTableRow>
      </MarkdownTableBody>
    </MarkdownTable>
  );
}

describe("MarkdownTable 工具栏（直用）", () => {
  it("复制按钮把 DOM 行规整为 Markdown 并写入剪贴板", async () => {
    const platform = createPlatformMock();
    const { container } = renderWithProviders(directTable(), { platform });
    click(buttonByLabel(container, "复制 Markdown"));
    await flushAsync();
    expect(platform.writeClipboardText).toHaveBeenCalledWith(
      "| 名称 | 公式 |\n| --- | --- |\n| 总计 | =SUM(A1:A2) |\n| 多行 空白文本 | 普通值 |",
    );
  });

  it("下载 CSV 生成 table.csv blob，内容来自 DOM 且公式单元格已降级", async () => {
    const createObjectURL = vi.fn<(_: Blob) => string>(() => "blob:table-test");
    const revokeObjectURL = vi.fn();
    Object.assign(URL, { createObjectURL, revokeObjectURL });
    try {
      const { container } = renderWithProviders(directTable());
      click(buttonByLabel(container, "下载 CSV"));
      await flushAsync();
      expect(createObjectURL).toHaveBeenCalledTimes(1);
      expect(revokeObjectURL).toHaveBeenCalledWith("blob:table-test");
      const [capturedBlob] = createObjectURL.mock.calls[0]!;
      expect(capturedBlob.type).toBe("text/csv;charset=utf-8");
      const text = await capturedBlob.text();
      // TextDecoder 会剥离 BOM，改验字节层 EF BB BF 前缀
      const bytes = new Uint8Array(await capturedBlob.arrayBuffer());
      expect(Array.from(bytes.slice(0, 3))).toEqual([0xef, 0xbb, 0xbf]);
      expect(text).toContain("'=SUM(A1:A2)");
      expect(text).toContain("名称,公式");
    } finally {
      // 还原 jsdom URL（createObjectURL 原本不存在）；具名记录变量避免内联断言访问
      const urlRecord: Record<string, unknown> = URL as unknown as Record<string, unknown>;
      delete urlRecord.createObjectURL;
      delete urlRecord.revokeObjectURL;
    }
  });

  it("复制失败时不把失败当成功（剪贴板拒绝向上传播到提示路径）", async () => {
    const platform = createPlatformMock({
      writeClipboardText: async () => {
        throw new Error("denied");
      },
    });
    const { container } = renderWithProviders(directTable(), { platform });
    click(buttonByLabel(container, "复制 Markdown"));
    await flushAsync();
    expect(platform.writeClipboardText).toHaveBeenCalledTimes(1);
    expect(document.body.textContent).toContain("复制表格失败");
  });

  it("showExportActions=false 隐藏复制/下载但保留预览入口", () => {
    const { container } = renderWithProviders(
      <MarkdownTable showExportActions={false}>
        <MarkdownTableBody>
          <MarkdownTableRow>
            <MarkdownTableCell>数据</MarkdownTableCell>
          </MarkdownTableRow>
        </MarkdownTableBody>
      </MarkdownTable>,
    );
    expect(container.querySelector("button[aria-label='复制 Markdown']")).toBeNull();
    expect(container.querySelector("button[aria-label='下载 CSV']")).toBeNull();
    expect(buttonByLabel(container, "预览表格")).toBeDefined();
    expect(container.textContent).toContain("数据");
  });

  it("预览按钮打开表格预览对话框，含标题与完整表格副本", async () => {
    const { container } = renderWithProviders(directTable());
    click(buttonByLabel(container, "预览表格"));
    await flushAsync();
    const dialog = document.body.querySelector("[role='dialog']");
    expect(dialog).not.toBeNull();
    expect(dialog?.textContent).toContain("表格预览");
    expect(dialog?.textContent).toContain("在更大的可滚动视图中查看表格。");
    // 原表格 + 预览副本两处都呈现表头
    expect(document.body.querySelectorAll("th").length).toBeGreaterThanOrEqual(4);
    expect(container.querySelectorAll("table")).toHaveLength(1);
  });

  it("URL.createObjectURL 不可用时下载给出失败反馈而不抛错", async () => {
    const urlRecord: Record<string, unknown> = URL as unknown as Record<string, unknown>;
    const original = urlRecord.createObjectURL;
    urlRecord.createObjectURL = undefined;
    try {
      const { container } = renderWithProviders(directTable());
      click(buttonByLabel(container, "下载 CSV"));
      await flushAsync();
      expect(document.body.textContent).toContain("下载表格失败");
    } finally {
      urlRecord.createObjectURL = original;
    }
  });

  it("node 为空表 AST 时复制回退到 DOM 行文本", async () => {
    const platform = createPlatformMock();
    const { container } = renderWithProviders(
      <MarkdownTable node={{ tagName: "table", children: [] }}>
        <MarkdownTableBody>
          <MarkdownTableRow>
            <MarkdownTableCell>甲</MarkdownTableCell>
            <MarkdownTableCell>乙</MarkdownTableCell>
          </MarkdownTableRow>
        </MarkdownTableBody>
      </MarkdownTable>,
      { platform },
    );
    click(buttonByLabel(container, "复制 Markdown"));
    await flushAsync();
    expect(platform.writeClipboardText).toHaveBeenCalledWith("| 甲 | 乙 |\n| --- | --- |");
  });

  it("无横向溢出（jsdom 零布局）时虚拟滚动条隐藏且视口不可聚焦", () => {
    const { container } = renderWithProviders(directTable());
    const wrapper = container.querySelector("[data-markdown-table-virtual-scroll-visible]");
    expect(wrapper?.getAttribute("data-markdown-table-virtual-scroll-visible")).toBe("false");
    const viewport = container.querySelector("[data-markdown-table-viewport]");
    expect(viewport?.getAttribute("role")).toBeNull();
    expect(viewport?.hasAttribute("tabindex")).toBe(false);
  });

  it("表头/行/单元格组件合并 class、透传属性并忽略 node", () => {
    const { container } = renderWithProviders(
      <MarkdownTable>
        <MarkdownTableHeader node={{}} id="thead">
          <MarkdownTableRow node={{}}>
            <MarkdownTableHead node={{}} className="h-x" scope="col">
              列名
            </MarkdownTableHead>
          </MarkdownTableRow>
        </MarkdownTableHeader>
        <MarkdownTableBody node={{}}>
          <MarkdownTableRow node={{}}>
            <MarkdownTableCell node={{}} className="c-x">
              值
            </MarkdownTableCell>
          </MarkdownTableRow>
        </MarkdownTableBody>
      </MarkdownTable>,
    );
    expect(container.querySelector("#thead")?.tagName).toBe("THEAD");
    const head = container.querySelector("th");
    expect(head?.className).toContain("h-x");
    expect(head?.getAttribute("scope")).toBe("col");
    expect(container.querySelector("td")?.className).toContain("c-x");
    expect(container.textContent).toContain("值");
  });
});

describe("MarkdownTable 虚拟滚动（布局替身）", () => {
  const originalRect = HTMLElement.prototype.getBoundingClientRect;
  afterEach(() => {
    HTMLElement.prototype.getBoundingClientRect = originalRect;
  });

  function stubLayout() {
    HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
      const base = {
        x: 0,
        y: 0,
        top: 0,
        left: 0,
        bottom: 100,
        right: 200,
        width: 200,
        height: 100,
        toJSON: () => ({}),
      };
      if (this.getAttribute?.("data-streamdown") === "table") {
        return { ...base, width: 1000, right: 1000, height: 120, bottom: 120 } as DOMRect;
      }
      if (this.hasAttribute?.("data-markdown-table-virtual-scroll-track")) {
        return { ...base, width: 200, right: 200, height: 14, bottom: 14 } as DOMRect;
      }
      if (this.hasAttribute?.("data-markdown-table-frame")) {
        return base as DOMRect;
      }
      return originalRect.call(this);
    };
  }

  it("横向溢出时滚动条可见，键盘左右键与轨道点击驱动同一虚拟位置", async () => {
    stubLayout();
    const { container } = renderWithProviders(directTable());
    await flushAsync();
    const viewport = container.querySelector<HTMLElement>("[data-markdown-table-viewport]")!;
    const wrapper = container.querySelector("[data-markdown-table-virtual-scroll-visible]");
    expect(wrapper?.getAttribute("data-markdown-table-virtual-scroll-visible")).toBe("true");
    expect(viewport.getAttribute("role")).toBe("region");
    expect(viewport.getAttribute("tabindex")).toBe("0");

    keyDown(viewport, "ArrowRight");
    expect(viewport.scrollLeft).toBe(40);
    keyDown(viewport, "ArrowLeft");
    expect(viewport.scrollLeft).toBe(0);
    keyDown(viewport, "ArrowDown");
    expect(viewport.scrollLeft).toBe(0);

    const track = container.querySelector<HTMLElement>(
      "[data-markdown-table-virtual-scroll-track]",
    )!;
    pointer(track, "pointerdown", 100);
    await flushAsync();
    expect(viewport.scrollLeft).toBeGreaterThan(0);
    pointer(track, "pointerup", 100);
  });

  it("键盘事件来自单元格子元素时不驱动滚动", async () => {
    stubLayout();
    const { container } = renderWithProviders(directTable());
    await flushAsync();
    const viewport = container.querySelector<HTMLElement>("[data-markdown-table-viewport]")!;
    const cell = container.querySelector("td")!;
    keyDown(cell, "ArrowRight");
    expect(viewport.scrollLeft).toBe(0);
  });

  it("窗口 resize 触发重新测量后溢出判定保持", async () => {
    stubLayout();
    const { container } = renderWithProviders(directTable());
    await flushAsync();
    act(() => {
      window.dispatchEvent(new Event("resize"));
    });
    await act(async () => {
      await delay(60);
    });
    const wrapper = container.querySelector("[data-markdown-table-virtual-scroll-visible]");
    expect(wrapper?.getAttribute("data-markdown-table-virtual-scroll-visible")).toBe("true");
  });

  function wheelOn(
    element: Element,
    init: { deltaX?: number; deltaY?: number; shiftKey?: boolean },
  ): void {
    act(() => {
      const event = new MouseEvent("wheel", {
        bubbles: true,
        cancelable: true,
        shiftKey: init.shiftKey ?? false,
      });
      Object.defineProperty(event, "deltaX", { value: init.deltaX ?? 0 });
      Object.defineProperty(event, "deltaY", { value: init.deltaY ?? 0 });
      element.dispatchEvent(event);
    });
  }

  const originalClientHeight = Object.getOwnPropertyDescriptor(
    HTMLElement.prototype,
    "clientHeight",
  );
  const originalScrollHeight = Object.getOwnPropertyDescriptor(
    HTMLElement.prototype,
    "scrollHeight",
  );

  function restoreHeights(): void {
    const record = HTMLElement.prototype as unknown as Record<string, unknown>;
    if (originalClientHeight)
      Object.defineProperty(HTMLElement.prototype, "clientHeight", originalClientHeight);
    else delete record.clientHeight;
    if (originalScrollHeight)
      Object.defineProperty(HTMLElement.prototype, "scrollHeight", originalScrollHeight);
    else delete record.scrollHeight;
  }

  function stubScrollableLayout(): void {
    Object.defineProperty(HTMLElement.prototype, "clientHeight", {
      configurable: true,
      get(this: HTMLElement) {
        return this.hasAttribute?.("data-vscroll") ? 400 : 0;
      },
    });
    Object.defineProperty(HTMLElement.prototype, "scrollHeight", {
      configurable: true,
      get(this: HTMLElement) {
        return this.hasAttribute?.("data-vscroll") ? 2000 : 0;
      },
    });
    HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
      const rect = (width: number, height: number, left = 0, top = 0) =>
        ({
          x: left,
          y: top,
          top,
          left,
          bottom: top + height,
          right: left + width,
          width,
          height,
          toJSON: () => ({}),
        }) as DOMRect;
      if (this.getAttribute?.("data-streamdown") === "table") return rect(1000, 500, 100, 0);
      if (this.hasAttribute?.("data-markdown-table-virtual-scroll-track")) return rect(200, 14);
      if (this.hasAttribute?.("data-markdown-table-virtual-scroll-visible")) return rect(200, 20);
      if (this.hasAttribute?.("data-markdown-table-frame")) return rect(200, 140, 100, 0);
      if (this.hasAttribute?.("data-markdown-table-layout-root")) return rect(800, 600);
      if (this.hasAttribute?.("data-vscroll")) return rect(800, 50);
      if (this.hasAttribute?.("data-v4-composer-dock")) return rect(800, 24);
      if (this.getAttribute?.("data-testid") === TID_V4_TIMELINE_BOTTOM) return rect(40, 30);
      return originalRect.call(this);
    };
  }

  function scrollableTree(stickyDisabled = false) {
    return (
      <div
        data-markdown-table-layout-root="true"
        {...(stickyDisabled ? { "data-markdown-table-sticky-scrollbar": "disabled" } : {})}
      >
        <div data-vscroll="true" style={{ overflowY: "auto" }}>
          {directTable()}
        </div>
        <div data-v4-composer-dock="true">
          <button type="button" data-testid={TID_V4_TIMELINE_BOTTOM}>
            回到顶部
          </button>
        </div>
      </div>
    );
  }

  it("布局根下 sticky 滚动条避让 dock 与回到底部按钮，滚轮/拇指/展开模式共用虚拟位置", async () => {
    stubScrollableLayout();
    try {
      const { container } = renderWithProviders(scrollableTree());
      await flushAsync();
      const viewport = container.querySelector<HTMLElement>("[data-markdown-table-viewport]")!;
      const wrapper = container.querySelector<HTMLElement>(
        "[data-markdown-table-virtual-scroll-visible]",
      )!;
      const frame = container.querySelector("[data-markdown-table-frame]")!;

      expect(wrapper.getAttribute("data-markdown-table-virtual-scroll-visible")).toBe("true");
      expect(wrapper.getAttribute("data-markdown-table-virtual-scroll-sticky")).toBe("true");
      expect(frame.getAttribute("data-markdown-table-virtual-scroll-sticky")).toBe("true");
      // viewportBottom(50) - dock(24) - 回到底部间隙(30+8) = -12 → 偏移钳制到 frameTop+滚动条高
      expect(wrapper.style.transform).toContain("translateY(-120px)");

      // 展开按钮仅在布局根能提供额外横向空间时出现
      const expand = buttonByLabel(container, "展开表格滚动区域");

      // 未拖拽时轨道 move 不改变位置
      const track = container.querySelector<HTMLElement>(
        "[data-markdown-table-virtual-scroll-track]",
      )!;
      pointer(track, "pointermove", 150);
      expect(viewport.scrollLeft).toBe(0);

      // 滚轮横滚与 shift+滚轮纵转横都驱动同一虚拟位置
      wheelOn(viewport, { deltaX: 120 });
      expect(viewport.scrollLeft).toBe(120);
      wheelOn(track, { deltaY: 40, shiftKey: true });
      expect(viewport.scrollLeft).toBe(160);
      expect(container.querySelector("[data-markdown-table-edge-shadow='right']")).not.toBeNull();
      expect(container.querySelector("[data-markdown-table-edge-shadow='left']")).not.toBeNull();

      // 轨道点击定位：thumb 宽 40，点击中心 100 → thumbLeft 80 → scroll 400
      pointer(track, "pointerdown", 100);
      await flushAsync();
      expect(viewport.scrollLeft).toBe(400);
      pointer(track, "pointerup", 100);

      // 拇指拖拽保持抓握偏移：thumbLeft 80，抓握点多出 10px，移到 110 → scroll 500
      const thumb = track.firstElementChild as HTMLElement;
      pointer(thumb, "pointermove", 170);
      expect(viewport.scrollLeft).toBe(400);
      pointer(thumb, "pointerdown", 90);
      pointer(thumb, "pointermove", 110);
      await flushAsync();
      expect(viewport.scrollLeft).toBe(500);
      pointer(thumb, "pointerup", 110);
      pointer(track, "pointercancel", 110);

      // 滚到尽头：右侧阴影消失、左侧阴影出现
      for (let i = 0; i < 10; i += 1) keyDown(viewport, "ArrowRight");
      expect(viewport.scrollLeft).toBe(800);
      expect(container.querySelector("[data-markdown-table-edge-shadow='right']")).toBeNull();
      expect(container.querySelector("[data-markdown-table-edge-shadow='left']")).not.toBeNull();

      // 展开模式：槽宽扩到布局根可用宽度（700px），再收回并保留虚拟位置
      click(expand);
      await act(async () => {
        await delay(120);
      });
      expect(buttonByLabel(container, "收回表格滚动区域")).toBeDefined();
      const contentLayer = frame.firstElementChild as HTMLElement;
      // 展开槽宽 700px + 已借位 100px，jsdom 将 calc(700px + 100px) 折叠为 800px
      expect(contentLayer.style.maxWidth).toContain("800px");
      click(buttonByLabel(container, "收回表格滚动区域"));
      await act(async () => {
        await delay(120);
      });
      expect(buttonByLabel(container, "展开表格滚动区域")).toBeDefined();
      // 展开期间槽宽变大、虚拟上限钳制为 1000-700=300，收回后保留该位置而非跳回开头
      expect(viewport.scrollLeft).toBe(300);
    } finally {
      restoreHeights();
    }
  });

  it("减少动态效果时展开模式切换不做尺寸过渡但布局仍落定", async () => {
    stubScrollableLayout();
    try {
      const { container } = renderWithProviders(scrollableTree(), {
        matchMedia: { reducedMotion: true },
      });
      await flushAsync();
      click(buttonByLabel(container, "展开表格滚动区域"));
      await act(async () => {
        await delay(120);
      });
      expect(buttonByLabel(container, "收回表格滚动区域")).toBeDefined();
      const frame = container.querySelector("[data-markdown-table-frame]")!;
      expect((frame.firstElementChild as HTMLElement).style.maxWidth).toContain("px");
    } finally {
      restoreHeights();
    }
  });

  it("sticky 被显式禁用时不进入吸底模式，但横向滚动仍可用", async () => {
    stubScrollableLayout();
    try {
      const { container } = renderWithProviders(scrollableTree(true));
      await flushAsync();
      const wrapper = container.querySelector("[data-markdown-table-virtual-scroll-visible]")!;
      expect(wrapper.getAttribute("data-markdown-table-virtual-scroll-sticky")).toBe("false");
      expect(wrapper.getAttribute("data-markdown-table-virtual-scroll-visible")).toBe("true");
      const viewport = container.querySelector<HTMLElement>("[data-markdown-table-viewport]")!;
      keyDown(viewport, "ArrowRight");
      expect(viewport.scrollLeft).toBe(40);
    } finally {
      restoreHeights();
    }
  });
});

describe("MessageResponse 表格集成", () => {
  const markdown = [
    "| 名称 | 数量 | 备注 |",
    "| :--- | ---: | :---: |",
    "| **苹果** | 3 | `a\\|b` 代码 |",
    "| 香蕉 *新鲜* | 5 | [链接](https://example.com/x) |",
  ].join("\n");

  it("渲染表格语义结构且每表带工具栏", () => {
    const { container } = renderWithProviders(<MessageResponse>{markdown}</MessageResponse>);
    expect(container.querySelector("table")?.getAttribute("data-streamdown")).toBe("table");
    expect(container.querySelectorAll("th")).toHaveLength(3);
    expect(container.querySelector("strong")?.textContent).toBe("苹果");
    expect(buttonByLabel(container, "复制 Markdown")).toBeDefined();
    expect(buttonByLabel(container, "下载 CSV")).toBeDefined();
  });

  it("复制得到保留强调、代码管道转义、对齐与链接的 Markdown", async () => {
    const platform = createPlatformMock();
    const { container } = renderWithProviders(<MessageResponse>{markdown}</MessageResponse>, {
      platform,
    });
    click(buttonByLabel(container, "复制 Markdown"));
    await flushAsync();
    expect(platform.writeClipboardText).toHaveBeenCalledTimes(1);
    const copied = platform.writeClipboardText.mock.calls[0]?.[0] ?? "";
    expect(copied).toContain("| 名称 | 数量 | 备注 |");
    expect(copied).toContain("| :--- | ---: | :---: |");
    expect(copied).toContain("**苹果**");
    expect(copied).toContain("`a\\|b` 代码");
    expect(copied).toContain("*新鲜*");
    expect(copied).toContain("[链接](<https://example.com/x>)");
  });

  it("showExportActions=false 时表格仅剩预览入口", () => {
    const { container } = renderWithProviders(
      <MessageResponse showExportActions={false}>{markdown}</MessageResponse>,
    );
    expect(container.querySelector("button[aria-label='复制 Markdown']")).toBeNull();
    expect(container.querySelector("button[aria-label='下载 CSV']")).toBeNull();
    expect(buttonByLabel(container, "预览表格")).toBeDefined();
  });

  it("仅表头的表格复制不虚构数据行", async () => {
    const platform = createPlatformMock();
    const { container } = renderWithProviders(
      <MessageResponse>{"| 甲 | 乙 |\n| --- | --- |"}</MessageResponse>,
      { platform },
    );
    click(buttonByLabel(container, "复制 Markdown"));
    await flushAsync();
    expect(platform.writeClipboardText).toHaveBeenCalledWith("| 甲 | 乙 |\n| --- | --- |");
  });

  it("删除线/换行/图片在单元格内序列化为 Markdown 语义", async () => {
    const platform = createPlatformMock();
    const md = [
      "| A | B |",
      "| --- | --- |",
      "| ~~删~~ 一行<br>二行 | ![图](https://example.com/i.png) |",
    ].join("\n");
    const { container } = renderWithProviders(<MessageResponse>{md}</MessageResponse>, {
      platform,
    });
    click(buttonByLabel(container, "复制 Markdown"));
    await flushAsync();
    const copied = platform.writeClipboardText.mock.calls[0]?.[0] ?? "";
    expect(copied).toContain("~~删~~");
    expect(copied).toContain("<br>");
    expect(copied).toContain("![图](<https://example.com/i.png>)");
  });

  it("本地文件链接在单元格复制时保留可复用相对地址", async () => {
    const platform = createPlatformMock();
    const md = ["| 文件 |", "| --- |", "| [说明](docs/a.md) |"].join("\n");
    const { container } = renderWithProviders(
      <MessageResponse workspacePath="F:/work">{md}</MessageResponse>,
      { platform },
    );
    click(buttonByLabel(container, "复制 Markdown"));
    await flushAsync();
    const copied = platform.writeClipboardText.mock.calls[0]?.[0] ?? "";
    expect(copied).toContain("docs/a.md");
    expect(copied).not.toContain("[blocked]");
  });

  it("含反引号的代码单元格以双反引号围栏序列化，制品图片保留原始引用", async () => {
    const platform = createPlatformMock();
    const md = [
      "| A | B |",
      "| --- | --- |",
      "| ``a`b`` | ![图](zcode-artifact://images/9) |",
    ].join("\n");
    const { container } = renderWithProviders(
      <MessageResponse
        sessionId="sess-9"
        readAttachment={async () => ({ url: "https://cdn.example/9.png", mediaType: "image/png" })}
      >
        {md}
      </MessageResponse>,
      { platform },
    );
    click(buttonByLabel(container, "复制 Markdown"));
    await flushAsync();
    const copied = platform.writeClipboardText.mock.calls[0]?.[0] ?? "";
    expect(copied).toContain("``a`b``");
    expect(copied).toContain("zcode-artifact://images/9");
    expect(copied).not.toContain("/__zcode_artifact_image__/");
  });

  it("预览对话框可由关闭按钮收起", async () => {
    const { container } = renderWithProviders(directTable());
    click(buttonByLabel(container, "预览表格"));
    await flushAsync();
    const dialog = document.body.querySelector<HTMLElement>("[role='dialog']")!;
    expect(dialog).not.toBeNull();
    const close =
      dialog.querySelector<HTMLElement>("[data-slot='dialog-close']") ??
      Array.from(dialog.querySelectorAll("button")).find((button) =>
        button.textContent?.includes("关闭"),
      );
    expect(close).toBeDefined();
    click(close!);
    await flushAsync();
    expect(dialog.getAttribute("data-state")).toBe("closed");
  });

  it("原始 HTML 片段在单元格复制时保留其文本内容", async () => {
    const platform = createPlatformMock();
    const md = ["| A | B |", "| --- | --- |", '| <span>内文</span> | <img alt="替代文字"> |'].join(
      "\n",
    );
    const { container } = renderWithProviders(<MessageResponse>{md}</MessageResponse>, {
      platform,
    });
    click(buttonByLabel(container, "复制 Markdown"));
    await flushAsync();
    const copied = platform.writeClipboardText.mock.calls[0]?.[0] ?? "";
    expect(copied).toContain("内文");
    expect(copied).toContain("替代文字");
  });

  it("链接标题在复制序列化中保留", async () => {
    const platform = createPlatformMock();
    const md = ["| A |", "| --- |", '| [x](https://example.com "标题") |'].join("\n");
    const { container } = renderWithProviders(<MessageResponse>{md}</MessageResponse>, {
      platform,
    });
    click(buttonByLabel(container, "复制 Markdown"));
    await flushAsync();
    const copied = platform.writeClipboardText.mock.calls[0]?.[0] ?? "";
    expect(copied).toContain('"标题"');
  });
});
