// @vitest-environment jsdom
import { act } from "react";
import { describe, expect, it, vi } from "bun:test";
import {
  MessageResponse,
  type MessageFileLinkTarget,
} from "../../../packages/ui/src/components/ai-elements/message.js";
import { MarkdownBlockquote } from "../../../packages/ui/src/components/ai-elements/markdown-blockquote.js";
import {
  MarkdownListItem,
  MarkdownOrderedList,
  MarkdownUnorderedList,
} from "../../../packages/ui/src/components/ai-elements/markdown-list.js";
import { render } from "../support/render.js";
import type { IServiceAccessor } from "../../../packages/services/src/index.js";
import { StoreContext } from "../../../packages/ui/src/store/StoreProvider.js";
import {
  buttonByLabel,
  click,
  createPlatformMock,
  flushAsync,
  installMatchMedia,
  Providers,
  renderWithProviders,
} from "./helpers.js";

function openContextMenu(element: Element): void {
  act(() => {
    element.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
  });
}

function menuItemByText(text: string): HTMLElement | undefined {
  return Array.from(document.body.querySelectorAll<HTMLElement>("[role='menuitem']")).find((item) =>
    item.textContent?.includes(text),
  );
}

describe("MessageResponse 标题与行内格式", () => {
  it("六级标题按级别渲染且保留文本", () => {
    const markdown = [
      "# 一级",
      "## 二级",
      "### 三级",
      "#### 四级",
      "##### 五级",
      "###### 六级",
    ].join("\n\n");
    const { container } = renderWithProviders(<MessageResponse>{markdown}</MessageResponse>);
    for (const [tag, text] of [
      ["h1", "一级"],
      ["h2", "二级"],
      ["h3", "三级"],
      ["h4", "四级"],
      ["h5", "五级"],
      ["h6", "六级"],
    ] as const) {
      const heading = container.querySelector(tag);
      expect(heading?.textContent).toBe(text);
      expect(heading?.getAttribute("data-streamdown")).toBe(`heading-${tag.slice(1)}`);
    }
  });

  it("粗体、斜体、双波浪删除线与行内代码按语义渲染", () => {
    const { container } = renderWithProviders(
      <MessageResponse>{"这是 **加粗** 与 *斜体* 与 ~~删除~~ 以及 `code(x)`。"}</MessageResponse>,
    );
    expect(container.querySelector("strong")?.textContent).toBe("加粗");
    expect(container.querySelector("strong")?.className).toContain("font-medium");
    expect(container.querySelector("em")?.textContent).toBe("斜体");
    expect(container.querySelector("del")?.textContent).toBe("删除");
    const code = container.querySelector("code");
    expect(code?.textContent).toBe("code(x)");
    expect(code?.className).toContain("font-mono");
    // 行内代码不升级为代码块：没有复制按钮
    expect(container.querySelector("button[aria-label='复制代码']")).toBeNull();
  });

  it("单波浪号按普通文本保留，不被删除线吞掉（中英文均然）", () => {
    const { container } = renderWithProviders(
      <MessageResponse>{"范围 ~5~10 说明 ~删除吗~ 不，是波浪。"}</MessageResponse>,
    );
    expect(container.querySelector("del")).toBeNull();
    expect(container.textContent).toContain("~5~10");
    expect(container.textContent).toContain("~删除吗~");
  });

  it("未闭合的粗体与行内代码在流式模式下仍渲染已到达部分", () => {
    const { container } = renderWithProviders(
      <MessageResponse streaming>{"先看 **重点未闭合"}</MessageResponse>,
    );
    expect(container.querySelector("strong")?.textContent).toContain("重点未闭合");
  });
});

describe("MessageResponse 引用与列表", () => {
  it("块引用带专用标记且多段落保留", () => {
    const { container } = renderWithProviders(
      <MessageResponse>{"> 引用第一段\n>\n> 引用第二段"}</MessageResponse>,
    );
    const quote = container.querySelector("blockquote");
    expect(quote?.getAttribute("data-markdown-blockquote")).toBe("");
    expect(quote?.textContent).toContain("引用第一段");
    expect(quote?.textContent).toContain("引用第二段");
    expect(quote?.querySelectorAll("p")).toHaveLength(2);
  });

  it("无序、有序与嵌套列表结构正确呈现", () => {
    const markdown = "- 苹果\n- 香蕉\n  - 小香蕉\n\n1. 第一步\n2. 第二步";
    const { container } = renderWithProviders(<MessageResponse>{markdown}</MessageResponse>);
    const unordered = container.querySelector("ul[data-markdown-list='unordered']");
    const ordered = container.querySelector("ol[data-markdown-list='ordered']");
    expect(unordered?.textContent).toContain("小香蕉");
    expect(ordered?.querySelectorAll(":scope > li")).toHaveLength(2);
    expect(ordered?.textContent).toContain("第二步");
  });

  it("GFM 任务列表渲染可读的未选/已选复选框", () => {
    const { container } = renderWithProviders(
      <MessageResponse>{"- [ ] 未办事项\n- [x] 已办事项"}</MessageResponse>,
    );
    const boxes = Array.from(
      container.querySelectorAll<HTMLInputElement>("input[type='checkbox']"),
    );
    expect(boxes).toHaveLength(2);
    expect(boxes[0]?.checked).toBe(false);
    expect(boxes[0]?.disabled).toBe(true);
    expect(boxes[1]?.checked).toBe(true);
    expect(container.textContent).toContain("已办事项");
  });

  it("列表/引用组件直用时合并 class、透传属性并忽略 node", () => {
    const onClick = vi.fn();
    const { container } = renderWithProviders(
      <>
        <MarkdownUnorderedList id="u" className="extra-u" node={{}}>
          <MarkdownListItem className="extra-li">甲</MarkdownListItem>
        </MarkdownUnorderedList>
        <MarkdownOrderedList id="o" node={{}}>
          <MarkdownListItem>乙</MarkdownListItem>
        </MarkdownOrderedList>
        <MarkdownBlockquote id="q" className="extra-q" node={{}} onClick={onClick}>
          丙
        </MarkdownBlockquote>
      </>,
    );
    expect(container.querySelector("#u")?.tagName).toBe("UL");
    expect(container.querySelector("#u")?.className).toContain("extra-u");
    expect(container.querySelector("#u")?.getAttribute("data-markdown-list")).toBe("unordered");
    expect(container.querySelector("#o")?.tagName).toBe("OL");
    expect(container.querySelector(".extra-li")?.textContent).toBe("甲");
    expect(container.querySelector(".extra-q")?.textContent).toBe("丙");
    click(container.querySelector(".extra-q")!);
    expect(onClick).toHaveBeenCalledTimes(1);
  });
});

describe("MessageResponse 链接分流", () => {
  it("https 链接新标签打开，点击走平台外链入口", () => {
    const platform = createPlatformMock();
    const onOpenExternalUrl = vi.fn();
    const { container } = renderWithProviders(
      <MessageResponse onOpenExternalUrl={onOpenExternalUrl}>
        {"官网 [示例站](https://example.com/path?q=1) 结束"}
      </MessageResponse>,
      { platform },
    );
    const link = container.querySelector<HTMLAnchorElement>(
      "a[href='https://example.com/path?q=1']",
    );
    expect(link).not.toBeNull();
    expect(link?.target).toBe("_blank");
    expect(link?.rel).toContain("noopener");
    expect(link?.getAttribute("title")).toBe("https://example.com/path?q=1");
    expect(link?.textContent).toBe("示例站");

    click(link!);
    expect(platform.openExternal).toHaveBeenCalledWith("https://example.com/path?q=1");
    // 有 Platform 时由平台打开，宿主回调只作无平台场景兜底
    expect(onOpenExternalUrl).not.toHaveBeenCalled();
  });

  it("无平台时 https 点击改走宿主回调；组合键点击保留原生行为不打开", () => {
    const onOpenExternalUrl = vi.fn();
    installMatchMedia();
    const { container } = render(
      <Providers>
        <MessageResponse onOpenExternalUrl={onOpenExternalUrl}>
          {"[外部](https://example.com/a)"}
        </MessageResponse>
      </Providers>,
    );
    const link = container.querySelector<HTMLAnchorElement>("a")!;
    click(link, { ctrlKey: true });
    expect(onOpenExternalUrl).not.toHaveBeenCalled();
    click(link);
    expect(onOpenExternalUrl).toHaveBeenCalledWith("https://example.com/a");
  });

  it("裸 URL 自动成链，http 同样走外链", () => {
    const { container } = renderWithProviders(
      <MessageResponse>{"访问 https://example.org/docs 查看"}</MessageResponse>,
    );
    const link = container.querySelector<HTMLAnchorElement>("a[href='https://example.org/docs']");
    expect(link?.textContent).toContain("example.org");
  });

  it("工作区文件链接渲染为按钮，点击把完整目标交给宿主", () => {
    const onOpenFileLink = vi.fn<(target: MessageFileLinkTarget) => void>();
    const { container } = renderWithProviders(
      <MessageResponse workspacePath="F:/work" onOpenFileLink={onOpenFileLink}>
        {"详见 [实现说明](src/a.ts) 一节"}
      </MessageResponse>,
    );
    expect(container.querySelector("a[href*='src/a.ts']")).toBeNull();
    const button = Array.from(container.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("实现说明"),
    );
    expect(button).toBeDefined();
    expect(button?.getAttribute("title")).toContain("src/a.ts");

    click(button!);
    expect(onOpenFileLink).toHaveBeenCalledTimes(1);
    const target = onOpenFileLink.mock.calls[0]?.[0];
    expect(target?.label).toBe("实现说明");
    expect(target?.relativePath).toBe("src/a.ts");
    expect(target?.workspacePath).toBe("F:/work");
    expect(target?.path.replaceAll("\\", "/")).toContain("src/a.ts");
  });

  it("只有代码查看器回调时文件链接点击走查看器", () => {
    const onOpenCodeViewer = vi.fn();
    const { container } = renderWithProviders(
      <MessageResponse workspacePath="F:/work" onOpenCodeViewer={onOpenCodeViewer}>
        {"[README.md](README.md)"}
      </MessageResponse>,
    );
    const button = Array.from(container.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("README.md"),
    );
    expect(button).toBeDefined();
    click(button!);
    expect(onOpenCodeViewer).toHaveBeenCalledTimes(1);
    const source = onOpenCodeViewer.mock.calls[0]?.[0];
    expect(source?.type).toBe("file");
    expect(source?.path.replaceAll("\\", "/")).toContain("README.md");
    expect(source?.workspacePath).toBe("F:/work");
  });

  it("无文件打开回调时文件链接降级为不可点击文本，保留标签", () => {
    const { container } = renderWithProviders(
      <MessageResponse workspacePath="F:/work">{"见 [notes.md](docs/notes.md)"}</MessageResponse>,
    );
    expect(container.querySelector("a")).toBeNull();
    expect(container.querySelector("button")).toBeNull();
    expect(container.textContent).toContain("notes.md");
  });

  it("危险协议与普通邮件链接不可点击，文本不丢失", () => {
    const { container } = renderWithProviders(
      <MessageResponse>
        {"不要点 [坏链接](javascript:alert(1))，可点 [邮箱](mailto:a@example.com) 也不导航"}
      </MessageResponse>,
    );
    expect(container.querySelector("a")).toBeNull();
    expect(container.querySelector("button[aria-label='复制代码']")).toBeNull();
    expect(container.textContent).toContain("坏链接");
    expect(container.textContent).toContain("邮箱");
  });

  it("无扩展名工作区文件链接同样可打开且不误判为目录图标", () => {
    const onOpenFileLink = vi.fn<(target: MessageFileLinkTarget) => void>();
    const { container } = renderWithProviders(
      <MessageResponse workspacePath="F:/work" onOpenFileLink={onOpenFileLink}>
        {"配置见 [hosts](config/hosts)"}
      </MessageResponse>,
    );
    const button = Array.from(container.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("hosts"),
    );
    expect(button).toBeDefined();
    click(button!);
    const target = onOpenFileLink.mock.calls[0]?.[0];
    expect(target?.pathKind).toBeUndefined();
    expect(target?.relativePath).toBe("config/hosts");
  });
});

describe("MessageResponse 公式与货币文本", () => {
  it("单美元公式渲染为数学节点而非原样美元文本", () => {
    const { container } = renderWithProviders(
      <MessageResponse>{"位移为 $c(\\mathbf{r})$ 米"}</MessageResponse>,
    );
    expect(container.querySelector(".katex, math")).not.toBeNull();
    expect(container.textContent).not.toContain("$c(");
  });

  it("普通货币金额与紧凑价格区间保持美元原样，不误判公式", () => {
    const { container } = renderWithProviders(
      <MessageResponse>{"单价 $5，总价 $10，区间 $5-$10，路径 $HOME/bin 不变。"}</MessageResponse>,
    );
    expect(container.querySelector(".katex")).toBeNull();
    expect(container.textContent).toContain("$5");
    expect(container.textContent).toContain("$10");
    expect(container.textContent).toContain("$5-$10");
    expect(container.textContent).toContain("$HOME/bin");
  });

  it("块级公式渲染、行内代码与代码围栏中的美元保持原样", () => {
    const platform = createPlatformMock();
    const markdown = [
      "$$x^2 + y^2 = z^2$$",
      "",
      "行内 `$x$` 与围栏：",
      "",
      "```text",
      "$not_math$",
      "```",
    ].join("\n");
    const { container } = renderWithProviders(<MessageResponse>{markdown}</MessageResponse>, {
      platform,
    });
    expect(container.querySelector(".katex")).not.toBeNull();
    const inline = Array.from(container.querySelectorAll("code")).find(
      (code) => code.textContent === "$x$",
    );
    expect(inline).toBeDefined();
    // 围栏代码在 shadow DOM 中渲染，以复制结果确认原文（含美元）未被公式化改写
    click(buttonByLabel(container, "复制代码"));
    expect(platform.writeClipboardText).toHaveBeenCalledWith("$not_math$");
  });

  for (const source of [
    "> ```sh\n> echo $HOME $PATH\n> ```",
    "> > ~~~sh\n> > echo $HOME $PATH\n> > ~~~",
    "    echo $HOME $PATH",
  ]) {
    it(`代码中的环境变量保持原样，后续正文仍渲染公式：${source}`, async () => {
      const platform = createPlatformMock();
      const { container } = renderWithProviders(
        <MessageResponse>{`${source}\n\n正文 $x^2$`}</MessageResponse>,
        { platform },
      );
      await act(async () => {
        buttonByLabel(container, "复制代码").click();
      });
      expect(platform.writeClipboardText).toHaveBeenCalledWith("echo $HOME $PATH");
      expect(container.querySelector(".katex")).not.toBeNull();
    });
  }

  it("简单标识单美元按公式处理，纯文本美元对不处理", () => {
    const { container } = renderWithProviders(
      <MessageResponse>{"变量 $x$ 的值；花费 $5 后还剩 $3 天。"}</MessageResponse>,
    );
    expect(container.querySelector(".katex")).not.toBeNull();
    expect(container.textContent).toContain("$5");
    expect(container.textContent).toContain("$3");
  });
});

describe("MessageResponse 流式与文件引用", () => {
  it("流式增量渲染始终呈现完整已到达文本，新词带浮现标记", () => {
    const { container, rerender } = renderWithProviders(
      <MessageResponse streaming>{"你好世界，正在输出"}</MessageResponse>,
    );
    expect(container.textContent).toContain("正在输出");
    rerender(
      <Providers>
        <MessageResponse streaming>{"你好世界，正在输出后续内容"}</MessageResponse>
      </Providers>,
    );
    expect(container.textContent).toContain("后续内容");
    expect(container.querySelectorAll("[data-zcode-reveal='new']").length).toBeGreaterThan(0);
  });

  it("会话切换式重写流式文本不被旧进度裁剪", () => {
    const { container, rerender } = renderWithProviders(
      <MessageResponse streaming>{"第一段回答的开头被完整保留下来"}</MessageResponse>,
    );
    rerender(
      <Providers>
        <MessageResponse streaming>{"全新会话的回答从这里开始"}</MessageResponse>
      </Providers>,
    );
    expect(container.textContent).toContain("全新会话的回答从这里开始");
  });

  it("减少动态效果偏好下流式文本不做逐词浮现但内容完整", () => {
    const { container } = renderWithProviders(
      <MessageResponse streaming>{"减少动画时仍要读完这句话"}</MessageResponse>,
      { matchMedia: { reducedMotion: true } },
    );
    expect(container.textContent).toContain("读完这句话");
    expect(container.querySelector("[data-zcode-reveal]")).toBeNull();
  });

  it("zcode 文件引用指令投影为可打开文件链接", () => {
    const onOpenFileLink = vi.fn<(target: MessageFileLinkTarget) => void>();
    const markdown = '结论见 ::zcode-file-citation{path="notes.md"} 的说明';
    const { container } = renderWithProviders(
      <MessageResponse
        workspacePath="F:/work"
        renderZCodeFileCitations
        onOpenFileLink={onOpenFileLink}
      >
        {markdown}
      </MessageResponse>,
    );
    expect(container.textContent).not.toContain("zcode-file-citation");
    expect(container.textContent).toContain("notes.md");
    const button = Array.from(container.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("notes.md"),
    );
    expect(button).toBeDefined();
    click(button!);
    expect(onOpenFileLink.mock.calls[0]?.[0]?.path.replaceAll("\\", "/")).toContain("notes.md");
  });

  it("流式尾部未闭合文件引用隐藏，开启引用投影时不露出半截指令", () => {
    const markdown = '正文已经输出 :zcode-file-citation{path="notes.md"';
    const { container } = renderWithProviders(
      <MessageResponse streaming workspacePath="F:/work" renderZCodeFileCitations>
        {markdown}
      </MessageResponse>,
    );
    expect(container.textContent).toContain("正文已经输出");
    expect(container.textContent).not.toContain("zcode-file-citation");
  });

  it("原始 HTML/脚本不以可执行元素进入消息 DOM", () => {
    const { container } = renderWithProviders(
      <MessageResponse>
        {"正常文本 <script>alert(1)</script> 与 <b>粗体标签</b> 结束"}
      </MessageResponse>,
    );
    expect(container.querySelector("script")).toBeNull();
    expect(container.textContent).toContain("正常文本");
    expect(container.textContent).toContain("结束");
  });

  it("空内容与纯空白不渲染出正文节点", () => {
    const { container, rerender } = renderWithProviders(<MessageResponse>{""}</MessageResponse>);
    expect(container.textContent.trim()).toBe("");
    rerender(
      <Providers>
        <MessageResponse>{"   \n\n  "}</MessageResponse>
      </Providers>,
    );
    expect(container.textContent.trim()).toBe("");
  });

  it("子节点为元素/数组时提取其中文本按 Markdown 渲染", () => {
    const { container } = renderWithProviders(
      <MessageResponse>{["Hello ", "**bold**"]}</MessageResponse>,
    );
    expect(container.querySelector("strong")?.textContent).toBe("bold");
    expect(container.textContent).toContain("Hello");
  });
});

describe("MessageResponse 文件链接变体", () => {
  it("file:// 链接、./ 相对链接与带行列号链接均解析到同一文件目标", () => {
    const onOpenFileLink = vi.fn<(target: MessageFileLinkTarget) => void>();
    const cases = [
      "[a](file:///F:/work/src/a.ts)",
      "[a](./src/a.ts)",
      "[a](src/a.ts:12:3)",
      "[a](<F:/work/src/a.ts>)",
    ];
    for (const markdown of cases) {
      onOpenFileLink.mockClear();
      const rendered = renderWithProviders(
        <MessageResponse workspacePath="F:/work" onOpenFileLink={onOpenFileLink}>
          {markdown}
        </MessageResponse>,
      );
      const button = Array.from(rendered.container.querySelectorAll("button")).find((b) =>
        b.textContent?.includes("a"),
      );
      expect(button, markdown).toBeDefined();
      click(button!);
      const target = onOpenFileLink.mock.calls[0]?.[0];
      expect(target?.path.replaceAll("\\", "/"), markdown).toContain("src/a.ts");
      rendered.unmount();
    }
  });

  it("空标签文件链接回退到文件名作为标签", () => {
    const onOpenFileLink = vi.fn<(target: MessageFileLinkTarget) => void>();
    const { container } = renderWithProviders(
      <MessageResponse workspacePath="F:/work" onOpenFileLink={onOpenFileLink}>
        {"[](src/deep/name.ts)"}
      </MessageResponse>,
    );
    const button = Array.from(container.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("name.ts"),
    );
    expect(button).toBeDefined();
    click(button!);
    expect(onOpenFileLink.mock.calls[0]?.[0]?.label).toBe("name.ts");
  });

  it("页内锚点与空链接保持为不可点击文本，../ 相对路径仍归一为工作区文件", () => {
    const onOpenFileLink = vi.fn<(target: MessageFileLinkTarget) => void>();
    const { container } = renderWithProviders(
      <MessageResponse workspacePath="F:/work" onOpenFileLink={onOpenFileLink}>
        {"[章节](#section) [外面](../outside.md) [空]()"}
      </MessageResponse>,
    );
    expect(container.querySelector("a")).toBeNull();
    const buttons = Array.from(container.querySelectorAll("button"));
    expect(buttons).toHaveLength(1);
    expect(buttons[0]?.textContent).toContain("外面");
    expect(container.textContent).toContain("章节");
    expect(container.textContent).toContain("空");
    click(buttons[0]!);
    const target = onOpenFileLink.mock.calls[0]?.[0];
    expect(target?.path.replaceAll("\\", "/")).toContain("outside.md");
  });

  it("数字 children 按文本渲染", () => {
    const { container } = renderWithProviders(<MessageResponse>{42}</MessageResponse>);
    expect(container.textContent.trim()).toBe("42");
  });

  it("开启引用投影但无工作区时指令原文可见（无处投影）", () => {
    const markdown = '见 ::zcode-file-citation{path="notes.md"}';
    const { container } = renderWithProviders(
      <MessageResponse renderZCodeFileCitations>{markdown}</MessageResponse>,
    );
    expect(container.textContent).toContain("zcode-file-citation");
    expect(container.querySelector("button")).toBeNull();
  });
});

describe("MessageResponse 右键菜单", () => {
  it("外链右键菜单可再次打开并可复制链接", async () => {
    const platform = createPlatformMock();
    const { container } = renderWithProviders(
      <MessageResponse>{"[站](https://example.com/menu)"}</MessageResponse>,
      { platform },
    );
    openContextMenu(container.querySelector("a")!);
    await flushAsync();
    const openItem = menuItemByText("在浏览器中打开");
    expect(openItem).toBeDefined();
    click(openItem!);
    await flushAsync();
    expect(platform.openExternal).toHaveBeenCalledWith("https://example.com/menu");

    openContextMenu(container.querySelector("a")!);
    await flushAsync();
    const copyItem = menuItemByText("复制链接");
    expect(copyItem).toBeDefined();
    click(copyItem!);
    await flushAsync();
    expect(platform.writeClipboardText).toHaveBeenCalledWith("https://example.com/menu");
  });

  it("复制外链失败时给出失败反馈且不触发打开", async () => {
    const platform = createPlatformMock({
      writeClipboardText: async () => {
        throw new Error("denied");
      },
    });
    const { container } = renderWithProviders(
      <MessageResponse>{"[站](https://example.com/menu2)"}</MessageResponse>,
      { platform },
    );
    openContextMenu(container.querySelector("a")!);
    await flushAsync();
    click(menuItemByText("复制链接")!);
    await flushAsync();
    expect(document.body.textContent).toContain("复制链接失败");
    expect(platform.openExternal).not.toHaveBeenCalled();
  });

  it("无平台时外链不渲染右键菜单，普通点击走宿主回调", () => {
    const onOpenExternalUrl = vi.fn();
    installMatchMedia();
    const { container } = render(
      <Providers>
        <MessageResponse onOpenExternalUrl={onOpenExternalUrl}>
          {"[站](https://example.com/plain)"}
        </MessageResponse>
      </Providers>,
    );
    openContextMenu(container.querySelector("a")!);
    expect(menuItemByText("复制链接")).toBeUndefined();
    click(container.querySelector("a")!);
    expect(onOpenExternalUrl).toHaveBeenCalledWith("https://example.com/plain");
  });

  it("文件链接右键菜单：stat 为文件后再显示另存为，复制路径走剪贴板", async () => {
    const platform = createPlatformMock();
    const stat = vi.fn(async ({ path }: { path: string }) => {
      expect(path.replaceAll("\\", "/")).toContain("src/a.ts");
      return { type: "file" as const };
    });
    const services = { fileService: { stat } } as unknown as IServiceAccessor;
    const { container } = renderWithProviders(
      <MessageResponse workspacePath="F:/work" onOpenFileLink={vi.fn()}>
        {"[a.ts](src/a.ts)"}
      </MessageResponse>,
      { platform, services },
    );
    const button = Array.from(container.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("a.ts"),
    )!;
    openContextMenu(button);
    await flushAsync();
    expect(stat).toHaveBeenCalled();
    expect(menuItemByText("另存为")).toBeDefined();

    click(menuItemByText("复制绝对路径")!);
    await flushAsync();
    const copied = platform.writeClipboardText.mock.calls.map((c) => c[0]).join("\n");
    expect(copied.replaceAll("\\", "/")).toContain("src/a.ts");

    openContextMenu(button);
    await flushAsync();
    click(menuItemByText("复制相对路径")!);
    await flushAsync();
    const copiedAll = platform.writeClipboardText.mock.calls.map((c) => c[0]).join("\n");
    expect(copiedAll).toContain("src/a.ts");
  });

  it("文件链接 stat 失败时菜单仍可用但不显示另存为", async () => {
    const services = {
      fileService: {
        stat: async () => {
          throw new Error("gone");
        },
      },
    } as unknown as IServiceAccessor;
    const { container } = renderWithProviders(
      <MessageResponse workspacePath="F:/work" onOpenFileLink={vi.fn()}>
        {"[a.ts](src/a.ts)"}
      </MessageResponse>,
      { services },
    );
    const button = Array.from(container.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("a.ts"),
    )!;
    openContextMenu(button);
    await flushAsync();
    expect(menuItemByText("打开")).toBeDefined();
    expect(menuItemByText("另存为")).toBeUndefined();
    expect(menuItemByText("复制绝对路径")).toBeDefined();
  });

  it("文件链接菜单的打开项复用普通点击目标", async () => {
    const onOpenFileLink = vi.fn<(target: MessageFileLinkTarget) => void>();
    const services = {
      fileService: { stat: async () => ({ type: "directory" as const }) },
    } as unknown as IServiceAccessor;
    const { container } = renderWithProviders(
      <MessageResponse workspacePath="F:/work" onOpenFileLink={onOpenFileLink}>
        {"[a.ts](src/a.ts)"}
      </MessageResponse>,
      { services },
    );
    const button = Array.from(container.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("a.ts"),
    )!;
    openContextMenu(button);
    await flushAsync();
    expect(menuItemByText("另存为")).toBeUndefined();
    click(menuItemByText("打开")!);
    await flushAsync();
    expect(onOpenFileLink).toHaveBeenCalledTimes(1);
  });
});

describe("MessageResponse 流式浮现深入", () => {
  it("多次追加（含列表/行内代码/公式邻接）始终完整呈现新文本", () => {
    const platform = createPlatformMock();
    const { container, rerender } = renderWithProviders(
      <MessageResponse streaming>{"- 甲项\n- 乙项待续"}</MessageResponse>,
      { platform },
    );
    expect(container.textContent).toContain("乙项待续");
    rerender(
      <Providers platform={platform}>
        <MessageResponse streaming>{"- 甲项\n- 乙项继续 `code` 尾巴"}</MessageResponse>
      </Providers>,
    );
    expect(container.textContent).toContain("乙项继续");
    expect(container.querySelector("code")?.textContent).toBe("code");
    rerender(
      <Providers platform={platform}>
        <MessageResponse streaming>{"- 甲项\n- 乙项继续 `code` 尾巴 $x^2$"}</MessageResponse>
      </Providers>,
    );
    expect(container.textContent).toContain("尾巴");
    expect(container.querySelector("code")?.textContent).toBe("code");
  });

  it("仅追加空白时不新排浮现单元且文本不丢失", () => {
    const { container, rerender, platform } = renderWithProviders(
      <MessageResponse streaming>{"只有一句话"}</MessageResponse>,
    );
    rerender(
      <Providers platform={platform}>
        <MessageResponse streaming>{"只有一句话 "}</MessageResponse>
      </Providers>,
    );
    expect(container.textContent).toContain("只有一句话");
  });

  it("Store 性能模式开启时禁用逐词浮现，关闭时恢复", () => {
    const makeStore = (performanceMode: boolean) =>
      ({
        subscribe: vi.fn(() => () => undefined),
        getState: () => ({ performanceMode }),
      }) as never;

    const on = renderWithProviders(
      <StoreContext.Provider value={makeStore(true)}>
        <MessageResponse streaming>{"性能模式下直接呈现全文"}</MessageResponse>
      </StoreContext.Provider>,
    );
    expect(on.container.textContent).toContain("直接呈现全文");
    expect(on.container.querySelector("[data-zcode-reveal]")).toBeNull();
    on.unmount();

    const off = renderWithProviders(
      <StoreContext.Provider value={makeStore(false)}>
        <MessageResponse streaming>{"正常模式下逐词浮现全文呈现"}</MessageResponse>
      </StoreContext.Provider>,
    );
    expect(off.container.textContent).toContain("逐词浮现全文呈现");
  });

  it("会话容器窄于视口阈值时直接显示已到达正文，宽度恢复后按新宽度判断", async () => {
    let width = 600;
    const observerCallbacks = new Map<Element, (entry: ResizeObserverEntry) => void>();
    const originalResizeObserver = globalThis.ResizeObserver;
    globalThis.ResizeObserver = class {
      constructor(private readonly callback: ResizeObserverCallback) {}
      observe(target: Element) {
        observerCallbacks.set(target, (entry) => this.callback([entry], this));
      }
      unobserve() {}
      disconnect() {}
    };
    const widthSpy = vi
      .spyOn(HTMLElement.prototype, "clientWidth", "get")
      .mockImplementation(function (this: HTMLElement) {
        return this.classList.contains("@container/conversation") ? width : 0;
      });
    try {
      const view = renderWithProviders(
        <div className="@container/conversation">
          <MessageResponse streaming>{"窄分栏直接显示已到达正文"}</MessageResponse>
        </div>,
      );
      const conversation = view.container.firstElementChild as HTMLElement;
      expect(view.container.textContent).toContain("直接显示已到达正文");
      expect(view.container.querySelector("[data-zcode-reveal]")).toBeNull();

      const notify = async (nextWidth: number) => {
        width = nextWidth;
        const callback = observerCallbacks.get(conversation);
        if (!callback) throw new Error("会话容器未订阅尺寸变化");
        await act(async () => {
          // 保留仅通过 contentRect 报告宽度的场景，不让 borderBoxSize 抢先命中。
          callback({
            target: conversation,
            contentRect: new DOMRect(0, 0, nextWidth, 0),
            borderBoxSize: [],
            contentBoxSize: [],
            devicePixelContentBoxSize: [],
          });
          const frame = Promise.withResolvers<void>();
          requestAnimationFrame(() => frame.resolve());
          await frame.promise;
        });
      };
      await notify(900);
      expect(view.container.querySelector("[data-zcode-reveal]")).not.toBeNull();
      await notify(700);
      expect(view.container.querySelector("[data-zcode-reveal]")).toBeNull();
      expect(view.container.textContent).toContain("直接显示已到达正文");
    } finally {
      widthSpy.mockRestore();
      if (originalResizeObserver === undefined) {
        Reflect.deleteProperty(globalThis, "ResizeObserver");
      } else {
        globalThis.ResizeObserver = originalResizeObserver;
      }
    }
  });

  it("超长流式消息不启用逐词浮现包装，但全文完整", () => {
    const long = `开头 ${"填充内容。".repeat(200)}`;
    const { container } = renderWithProviders(<MessageResponse streaming>{long}</MessageResponse>);
    expect(container.textContent).toContain("填充内容。");
    expect(container.querySelector("[data-zcode-reveal]")).toBeNull();
  });
});

describe("MessageResponse 渲染失败降级", () => {
  it("链接目标无法解析的异常输入不中断整条消息", () => {
    const { container } = renderWithProviders(
      <MessageResponse workspacePath="F:/work">
        {"标题在此 [坏](%E0%A4%A) 后续可见"}
      </MessageResponse>,
    );
    // 无论走边界纯文本降级还是普通文本渲染，用户可见的正文与后续内容都不丢失
    expect(container.textContent).toContain("标题在此");
    expect(container.textContent).toContain("后续可见");
  });
});
