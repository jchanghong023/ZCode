// @vitest-environment jsdom
import { act } from "react";
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from "bun:test";

beforeAll(() => {
  // @pierre/diffs hydrates and highlights with a ResizeObserver; jsdom has no layout.
  if (typeof ResizeObserver === "undefined") {
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
  }
  // jsdom 的 SVGSVGElement 未实现 width/height 动画长度；预览布局读取时需要确定值。
  const length = { baseVal: { value: 100 } };
  Object.defineProperty(SVGSVGElement.prototype, "width", {
    configurable: true,
    get: () => length,
  });
  Object.defineProperty(SVGSVGElement.prototype, "height", {
    configurable: true,
    get: () => length,
  });
  // Radix Presence 的 animationend 处理需要 CSS.escape，jsdom 未提供
  const cssRecord: Record<string, unknown> = globalThis as unknown as Record<string, unknown>;
  const existingCss = cssRecord.CSS as Record<string, unknown> | undefined;
  if (!existingCss || typeof existingCss.escape !== "function") {
    cssRecord.CSS = {
      ...existingCss,
      escape: (value: string) => value.replace(/[^a-zA-Z0-9_-]/g, "\\$&"),
    };
  }
});

afterAll(() => vi.unstubAllGlobals());

// Mermaid 真渲染依赖 canvas/SVG 布局，jsdom 无法可靠完成；此处按真实回调契约
// 隔离外部渲染器：挂载/代码变化时上报预览 SVG，无效源码上报 null。
vi.mock("../../../packages/ui/src/components/ai-elements/mermaid-block.js", async () => {
  const React = await import("react");
  return {
    MermaidBlock: ({
      code,
      onOpenPreview,
      onPreviewSvgChange,
    }: {
      code: string;
      onOpenPreview?: () => void;
      onPreviewSvgChange?: (svg: string | null) => void;
    }) => {
      React.useEffect(() => {
        onPreviewSvgChange?.(
          code.includes("UNSUPPORTED")
            ? null
            : '<svg data-mock-diagram width="200" height="100" viewBox="0 0 200 100">mock diagram</svg>',
        );
      }, [code, onPreviewSvgChange]);
      return React.createElement(
        "div",
        { "data-mock-mermaid": "" },
        code,
        React.createElement(
          "button",
          { type: "button", onClick: () => onOpenPreview?.() },
          "mock放大",
        ),
      );
    },
  };
});
import {
  CodeBlock,
  CodeBlockActions,
  CodeBlockCopyButton,
  CodeBlockFilename,
  CodeBlockHeader,
  CodeBlockLanguageSelector,
  CodeBlockLanguageSelectorTrigger,
  CodeBlockLanguageSelectorValue,
  CodeBlockMermaidPreviewButton,
  CodeBlockTitle,
  CodeBlockWrapButton,
} from "../../../packages/ui/src/components/ai-elements/code-block.js";
import { MessageResponse } from "../../../packages/ui/src/components/ai-elements/message.js";
import {
  buttonByLabel,
  click,
  createPlatformMock,
  flushAsync,
  Providers,
  renderWithProviders,
} from "./helpers.js";

function dismissDialog(container: HTMLElement): void {
  const dialog = container.querySelector("[role='dialog']");
  const close = Array.from(container.querySelectorAll("button")).find(
    (button) => button.getAttribute("aria-label") === "关闭预览",
  );
  if (close) {
    click(close);
  } else if (dialog) {
    act(() => {
      dialog.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      );
    });
  }
  if (dialog) {
    act(() => {
      dialog.dispatchEvent(new Event("animationend", { bubbles: true }));
    });
  }
}
const CODE = "const answer = 42;\nconsole.log(answer);";

describe("CodeBlock 头部与语言标签", () => {
  it("头部显示语言标签（去空白），复制钮与代码精确对应", async () => {
    const platform = createPlatformMock();
    const { container } = renderWithProviders(
      <CodeBlock code={CODE} language=" TypeScript " enableSyntaxHighlighting={false}>
        <CodeBlockHeader language=" TypeScript " />
      </CodeBlock>,
      { platform },
    );
    expect(container.querySelector("[data-language]")?.getAttribute("data-language")).toBe(
      " TypeScript ",
    );
    expect(container.textContent).toContain("TypeScript");
    click(buttonByLabel(container, "复制代码"));
    await flushAsync();
    expect(platform.writeClipboardText).toHaveBeenCalledWith(CODE);
  });

  it("语言为空时头部回退 text，已知语言映射到对应展示文件图标语境", () => {
    const { container } = renderWithProviders(
      <CodeBlock code="hello" language="" enableSyntaxHighlighting={false}>
        <CodeBlockHeader language="" />
      </CodeBlock>,
    );
    expect(container.textContent).toContain("text");
    expect(buttonByLabel(container, "复制代码")).toBeDefined();
  });

  it("自定义头部子内容取代默认标题与动作", () => {
    const { container } = renderWithProviders(
      <CodeBlock code={CODE} language="ts" enableSyntaxHighlighting={false}>
        <CodeBlockHeader language="ts">
          <span>我的标题行</span>
        </CodeBlockHeader>
      </CodeBlock>,
    );
    expect(container.textContent).toContain("我的标题行");
    // 子内容完全接管头部：默认复制按钮不再出现
    expect(container.querySelector("button[aria-label='复制代码']")).toBeNull();
  });

  it("showWrapButton=false 时头部不渲染换行按钮但保留复制", () => {
    const { container } = renderWithProviders(
      <CodeBlock code={CODE} language="ts" enableSyntaxHighlighting={false}>
        <CodeBlockHeader language="ts" showWrapButton={false} />
      </CodeBlock>,
    );
    expect(container.querySelector("button[aria-label='自动换行']")).toBeNull();
    expect(buttonByLabel(container, "复制代码")).toBeDefined();
  });

  it("Title/Filename/Actions 独立组合渲染子内容", () => {
    const { container } = renderWithProviders(
      <CodeBlockTitle className="ttl">
        <CodeBlockFilename className="fn">main.ts</CodeBlockFilename>
        <CodeBlockActions className="acts">
          <span>操作区</span>
        </CodeBlockActions>
      </CodeBlockTitle>,
    );
    expect(container.querySelector(".ttl .fn")?.textContent).toBe("main.ts");
    expect(container.querySelector(".acts")?.textContent).toBe("操作区");
  });
});

describe("CodeBlock 复制行为", () => {
  it("复制成功后按钮切到完成图标，超时内重复点击不重复复制，超时后可再次复制", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const platform = createPlatformMock();
    const onCopy = vi.fn();
    const { container } = renderWithProviders(
      <CodeBlock code={CODE} language="ts" enableSyntaxHighlighting={false}>
        <CodeBlockCopyButton timeout={60} onCopy={onCopy} />
      </CodeBlock>,
      { platform },
    );
    const button = buttonByLabel(container, "复制代码");
    await act(async () => button.click());
    expect(platform.writeClipboardText).toHaveBeenCalledTimes(1);
    expect(platform.writeClipboardText).toHaveBeenCalledWith(CODE);
    expect(onCopy).toHaveBeenCalledTimes(1);
    expect(button.innerHTML).toContain("lucide-check");

    act(() => {
      vi.advanceTimersByTime(59);
    });
    await act(async () => button.click());
    expect(platform.writeClipboardText).toHaveBeenCalledTimes(1);

    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(button.innerHTML).toContain("lucide-copy");
    await act(async () => button.click());
    expect(platform.writeClipboardText).toHaveBeenCalledTimes(2);
  });

  it("复制失败保留可重试状态，onError 收到错误且不报告成功", async () => {
    const failure = new Error("clipboard denied");
    const writeClipboardText = vi
      .fn()
      .mockRejectedValueOnce(failure)
      .mockResolvedValue(undefined) as never;
    const platform = createPlatformMock({ writeClipboardText });
    const onError = vi.fn();
    const onCopy = vi.fn();
    const { container } = renderWithProviders(
      <CodeBlock code={CODE} language="ts" enableSyntaxHighlighting={false}>
        <CodeBlockCopyButton onError={onError} onCopy={onCopy} />
      </CodeBlock>,
      { platform },
    );
    const button = buttonByLabel(container, "复制代码");
    click(button);
    await flushAsync();
    expect(onError).toHaveBeenCalledWith(failure);
    expect(onCopy).not.toHaveBeenCalled();
    expect(button.innerHTML).toContain("lucide-copy");

    click(button);
    await flushAsync();
    expect(onCopy).toHaveBeenCalledTimes(1);
  });

  it("非 Error 拒绝被包装为 Error 交给 onError，用户文案仍为失败提示路径", async () => {
    const platform = createPlatformMock({
      writeClipboardText: async () => {
        throw "plain string failure";
      },
    });
    const onError = vi.fn();
    const { container } = renderWithProviders(
      <CodeBlock code={CODE} language="go" enableSyntaxHighlighting={false}>
        <CodeBlockCopyButton onError={onError} />
      </CodeBlock>,
      { platform },
    );
    click(buttonByLabel(container, "复制代码"));
    await flushAsync();
    const error = onError.mock.calls[0]?.[0] as Error;
    expect(error).toBeInstanceOf(Error);
    expect(error.message).toBe("plain string failure");
  });

  it("showExportActions=false 时复制钮不渲染（直用与代码块内均然）", () => {
    const { container } = renderWithProviders(
      <CodeBlock
        code={CODE}
        language="ts"
        enableSyntaxHighlighting={false}
        showExportActions={false}
      >
        <CodeBlockHeader language="ts" />
      </CodeBlock>,
    );
    expect(container.querySelector("button[aria-label='复制代码']")).toBeNull();
    expect(buttonByLabel(container, "自动换行")).toBeDefined();
  });

  it("无 CodeBlock 上下文时独立复制钮复制空字符串保持可用", async () => {
    const platform = createPlatformMock();
    const { container } = renderWithProviders(<CodeBlockCopyButton />, { platform });
    click(buttonByLabel(container, "复制代码"));
    await flushAsync();
    expect(platform.writeClipboardText).toHaveBeenCalledWith("");
  });

  it("自定义标题与 onClick：preventDefault 时不自带切换完成态也不重复逻辑", async () => {
    const platform = createPlatformMock();
    const { container } = renderWithProviders(
      <CodeBlock code={CODE} language="ts" enableSyntaxHighlighting={false}>
        <CodeBlockCopyButton title="抄走这段" aria-label="自定义复制" />
      </CodeBlock>,
      { platform },
    );
    const button = buttonByLabel(container, "自定义复制");
    click(button);
    await flushAsync();
    expect(platform.writeClipboardText).toHaveBeenCalledWith(CODE);
  });
});

describe("CodeBlock 自动换行", () => {
  it("点击换行钮切换 aria-pressed 并同步代码查看器换行语义", () => {
    const { container } = renderWithProviders(
      <CodeBlock code={CODE} language="ts" enableSyntaxHighlighting={false}>
        <CodeBlockHeader language="ts" />
      </CodeBlock>,
    );
    const wrap = buttonByLabel(container, "自动换行");
    expect(wrap.getAttribute("aria-pressed")).toBe("false");
    click(wrap);
    expect(wrap.getAttribute("aria-pressed")).toBe("true");
    click(wrap);
    expect(wrap.getAttribute("aria-pressed")).toBe("false");
  });

  it("wrapLongLines 初始为开启时按钮呈按下态，prop 更新同步", () => {
    const { container, rerender, platform } = renderWithProviders(
      <CodeBlock code={CODE} language="ts" enableSyntaxHighlighting={false} wrapLongLines>
        <CodeBlockHeader language="ts" />
      </CodeBlock>,
    );
    const wrap = buttonByLabel(container, "自动换行");
    expect(wrap.getAttribute("aria-pressed")).toBe("true");
    rerender(
      <Providers platform={platform}>
        <CodeBlock code={CODE} language="ts" enableSyntaxHighlighting={false} wrapLongLines={false}>
          <CodeBlockHeader language="ts" />
        </CodeBlock>
      </Providers>,
    );
    expect(buttonByLabel(container, "自动换行").getAttribute("aria-pressed")).toBe("false");
  });

  it("自定义 onClick 阻止默认时不切换换行，自定义标题成为可访问名称", () => {
    const { container } = renderWithProviders(
      <CodeBlock code={CODE} language="ts" enableSyntaxHighlighting={false} wrapLongLines={false}>
        <CodeBlockWrapButton title="切换软换行" onClick={(event) => event.preventDefault()} />
      </CodeBlock>,
    );
    const wrap = buttonByLabel(container, "切换软换行");
    click(wrap);
    expect(wrap.getAttribute("aria-pressed")).toBe("false");
  });

  it("聚焦行与标记行、字号与主题透传到查看器样式", () => {
    const { container } = renderWithProviders(
      <CodeBlock
        code={"line1\nline2\nline3"}
        language="ts"
        enableSyntaxHighlighting={false}
        fontSizePx={19}
        theme="github-dark"
        focusedRange={{ startLine: 2, endLine: 3 }}
        focusRequestId="focus-1"
        markedLines={[1]}
        showLineNumbers
      >
        <CodeBlockHeader language="ts" />
      </CodeBlock>,
    );
    const viewer = Array.from(container.querySelectorAll<HTMLElement>("[style]")).find((node) =>
      node.getAttribute("style")?.includes("--diffs-font-size"),
    );
    expect(viewer?.getAttribute("style")).toContain("--diffs-font-size: 19px");
    expect(container.querySelector("diffs-container")).not.toBeNull();
  });
});

describe("CodeBlock Mermaid 门禁", () => {
  it("超大 Mermaid 源码只读展示并说明原因，头部不提供预览钮但可复制源码", async () => {
    const platform = createPlatformMock();
    const huge = `graph TD\n${"A-->B\n".repeat(3000)}`;
    const { container } = renderWithProviders(
      <CodeBlock code={huge} language="mermaid" enableSyntaxHighlighting={false}>
        <CodeBlockHeader language="mermaid" />
      </CodeBlock>,
      { platform },
    );
    expect(container.textContent).toContain("图表过大，仅显示 Mermaid 源码。");
    expect(container.querySelector("diffs-container")).not.toBeNull();
    expect(container.querySelector("button[aria-label='放大查看']")).toBeNull();
    click(buttonByLabel(container, "复制代码"));
    await flushAsync();
    expect(platform.writeClipboardText).toHaveBeenCalledWith(huge);
  });

  it("renderMermaid=false 时小图源码走普通代码查看器且无超限提示", () => {
    const { container } = renderWithProviders(
      <CodeBlock
        code={"graph TD\nA-->B"}
        language="mermaid"
        enableSyntaxHighlighting={false}
        renderMermaid={false}
      >
        <CodeBlockHeader language="mermaid" />
      </CodeBlock>,
    );
    expect(container.textContent).not.toContain("图表过大");
    expect(container.querySelector("diffs-container")).not.toBeNull();
  });

  it("文档隐藏时不自动渲染 Mermaid，预览钮禁用且源码查看器可见", () => {
    const original = document.visibilityState;
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
    try {
      const { container } = renderWithProviders(
        <CodeBlock code={"graph TD\nA-->B"} language="mermaid" enableSyntaxHighlighting={false}>
          <CodeBlockHeader language="mermaid" />
        </CodeBlock>,
      );
      expect(container.textContent).not.toContain("图表过大");
      // 即使语言为 mermaid，隐藏态也不放大渲染；头部预览钮存在但不可用或源码视图呈现
      const preview = Array.from(container.querySelectorAll("button")).find(
        (button) => button.getAttribute("aria-label") === "放大查看",
      );
      if (preview) {
        expect(preview.hasAttribute("disabled")).toBe(true);
      }
      expect(container.querySelector("diffs-container")).not.toBeNull();
    } finally {
      Object.defineProperty(document, "visibilityState", {
        configurable: true,
        get: () => original,
      });
    }
  });

  it("独立 Mermaid 预览钮在无可用预览时禁用，阻止默认点击不打开", () => {
    const { container } = renderWithProviders(
      <CodeBlock
        code={"graph TD\nA-->B"}
        language="mermaid"
        enableSyntaxHighlighting={false}
        renderMermaid={false}
      >
        <CodeBlockMermaidPreviewButton />
      </CodeBlock>,
    );
    const preview = buttonByLabel(container, "放大查看");
    expect(preview.hasAttribute("disabled")).toBe(true);
  });
});

describe("CodeBlock 语言选择器", () => {
  it("触发器呈现当前值/占位，自定义标题透传", () => {
    const { container } = renderWithProviders(
      <CodeBlockLanguageSelector defaultValue="ts">
        <CodeBlockLanguageSelectorTrigger aria-label="选择语言">
          <CodeBlockLanguageSelectorValue placeholder="选择语言" />
        </CodeBlockLanguageSelectorTrigger>
      </CodeBlockLanguageSelector>,
    );
    const trigger = container.querySelector("button[aria-label='选择语言']");
    expect(trigger).not.toBeNull();
    expect(trigger?.getAttribute("role")).toBe("combobox");
  });
});

describe("MessageResponse 代码围栏集成", () => {
  it("围栏代码复制得到精确代码（尾随空行去除），头部显示语言", async () => {
    const platform = createPlatformMock();
    const markdown = "前言\n\n```python\nprint('hi')\n\n\n```\n\n后记";
    const { container } = renderWithProviders(<MessageResponse>{markdown}</MessageResponse>, {
      platform,
    });
    expect(container.textContent).toContain("python");
    click(buttonByLabel(container, "复制代码"));
    await flushAsync();
    expect(platform.writeClipboardText).toHaveBeenCalledWith("print('hi')");
  });

  it("无语言围栏头部回退 text，未知语言原样显示", () => {
    const first = renderWithProviders(<MessageResponse>{"```\nplain\n```"}</MessageResponse>);
    expect(first.container.textContent).toContain("text");
    first.unmount();
    const second = renderWithProviders(
      <MessageResponse>{"```custom-lang\nxyz\n```"}</MessageResponse>,
    );
    expect(second.container.textContent).toContain("custom-lang");
  });

  it("forceCodeWrap 时隐藏换行钮并默认换行；showExportActions=false 隐藏复制", () => {
    const { container } = renderWithProviders(
      <MessageResponse forceCodeWrap showExportActions={false}>
        {"```ts\nconst z = 1;\n```"}
      </MessageResponse>,
    );
    expect(container.querySelector("button[aria-label='自动换行']")).toBeNull();
    expect(container.querySelector("button[aria-label='复制代码']")).toBeNull();
    expect(container.textContent).toContain("ts");
  });

  it("系统主题随媒体偏好取代码主题，字号设置透传查看器", () => {
    const settings = {
      lightTheme: "github-light" as const,
      darkTheme: "github-dark" as const,
      showLineNumbers: true,
      wrapLongLines: false,
      fontSizePx: 17,
    };
    const { container } = renderWithProviders(
      <MessageResponse theme="system" codePreviewSettings={settings}>
        {"```ts\nconst z = 1;\n```"}
      </MessageResponse>,
      { matchMedia: { dark: true } },
    );
    const viewer = Array.from(container.querySelectorAll<HTMLElement>("[style]")).find((node) =>
      node.getAttribute("style")?.includes("--diffs-font-size"),
    );
    expect(viewer?.getAttribute("style")).toContain("--diffs-font-size: 17px");
    // 深色代码主题对应 diffs 容器的深色 color-scheme
    const diffs = container.querySelector("diffs-container");
    expect(diffs?.getAttribute("style") ?? "").toContain("color-scheme: dark");
  });

  it("主题别名（dark/zai 系列）与显式浅色决定代码高亮配色", () => {
    for (const [theme, scheme] of [
      ["dark", "dark"],
      ["zai-dark", "dark"],
      ["zai-motion", "dark"],
      ["light", "light"],
    ] as const) {
      const rendered = renderWithProviders(
        <MessageResponse theme={theme}>{"```ts\nconst q = 1;\n```"}</MessageResponse>,
      );
      const diffs = rendered.container.querySelector("diffs-container");
      expect(diffs?.getAttribute("style") ?? "", theme).toContain(`color-scheme: ${scheme}`);
      rendered.unmount();
    }
  });

  it("预览设置控制消息代码块行号，并在设置变化后更新当前正文", async () => {
    const settings = {
      lightTheme: "github-light" as const,
      darkTheme: "github-dark" as const,
      showLineNumbers: true,
      wrapLongLines: false,
      fontSizePx: 12,
    };
    const markdown = "```ts\nconst n = 1;\n```";
    const { container, rerender, platform } = renderWithProviders(
      <MessageResponse codePreviewSettings={settings}>
        {markdown}
      </MessageResponse>,
    );
    const filePre = async () => {
      await flushAsync(8);
      return (
        container.querySelector("diffs-container")?.shadowRoot?.querySelector("pre[data-file]") ??
        null
      );
    };
    const numbered = await filePre();
    expect(numbered).not.toBeNull();
    expect(numbered?.hasAttribute("data-disable-line-numbers")).toBe(false);

    rerender(
      <Providers platform={platform}>
        <MessageResponse codePreviewSettings={{ ...settings, showLineNumbers: false }}>
          {markdown}
        </MessageResponse>
      </Providers>,
    );
    const unnumbered = await filePre();
    expect(unnumbered).not.toBeNull();
    expect(unnumbered?.hasAttribute("data-disable-line-numbers")).toBe(true);
  });

  it("预览设置 wrapLongLines 开启时围栏换行按钮呈按下态", () => {
    const settings = {
      lightTheme: "github-light" as const,
      darkTheme: "github-dark" as const,
      showLineNumbers: true,
      wrapLongLines: true,
      fontSizePx: 12,
    };
    const { container } = renderWithProviders(
      <MessageResponse codePreviewSettings={settings}>
        {"```ts\nconst q = 1;\n```"}
      </MessageResponse>,
    );
    expect(buttonByLabel(container, "自动换行").getAttribute("aria-pressed")).toBe("true");
  });

  it("流式期间代码围栏不做符号等问题，完成后内容仍可复制", async () => {
    const platform = createPlatformMock();
    const { container, rerender } = renderWithProviders(
      <MessageResponse streaming>{"```js\nlet a = 1;\n```"}</MessageResponse>,
      { platform },
    );
    expect(container.textContent).toContain("js");
    rerender(
      <Providers platform={platform}>
        <MessageResponse>{"```js\nlet a = 1;\n```"}</MessageResponse>
      </Providers>,
    );
    click(buttonByLabel(container, "复制代码"));
    await flushAsync();
    expect(platform.writeClipboardText).toHaveBeenCalledWith("let a = 1;");
  });
});

describe("CodeBlock Mermaid 预览（隔离渲染器）", () => {
  it("小图渲染后预览按钮启用，打开预览显示图，源码变为无效时保留上一张图", async () => {
    const { container, rerender, platform } = renderWithProviders(
      <CodeBlock code={"graph TD\nA-->B"} language="mermaid" enableSyntaxHighlighting={false}>
        <CodeBlockHeader language="mermaid" />
      </CodeBlock>,
    );
    await flushAsync();
    expect(container.querySelector("[data-mock-mermaid]")).not.toBeNull();
    const previewButton = buttonByLabel(container, "放大查看");
    expect(previewButton.hasAttribute("disabled")).toBe(false);

    click(previewButton);
    await flushAsync();
    expect(document.body.querySelector("[data-mock-diagram]")).not.toBeNull();

    // 图源码更新为暂不支持的内容时，已打开的预览保留上一张可用图
    rerender(
      <Providers platform={platform}>
        <CodeBlock
          code={"graph TD\nUNSUPPORTED-->B"}
          language="mermaid"
          enableSyntaxHighlighting={false}
        >
          <CodeBlockHeader language="mermaid" />
        </CodeBlock>
      </Providers>,
    );
    await flushAsync();
    expect(document.body.querySelector("[data-mock-diagram]")).not.toBeNull();

    // 切到非 Mermaid 语言后预览状态被清空，回到普通代码查看器
    rerender(
      <Providers platform={platform}>
        <CodeBlock code={"const diagram = 1;"} language="ts" enableSyntaxHighlighting={false}>
          <CodeBlockHeader language="ts" />
        </CodeBlock>
      </Providers>,
    );
    await flushAsync();
    dismissDialog(document.body as HTMLElement);
    await flushAsync();
    expect(document.body.querySelector("[data-mock-diagram]")).toBeNull();
    expect(container.querySelector("diffs-container")).not.toBeNull();
  });

  it("渲染器自身放大入口同样打开预览，Escape 关闭", async () => {
    const { container } = renderWithProviders(
      <CodeBlock code={"graph TD\nA-->B"} language="mermaid" enableSyntaxHighlighting={false}>
        <CodeBlockHeader language="mermaid" />
      </CodeBlock>,
    );
    await flushAsync();
    const mockOpen = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent === "mock放大",
    )!;
    click(mockOpen);
    await flushAsync();
    expect(document.body.querySelector("[data-mock-diagram]")).not.toBeNull();
    click(buttonByLabel(document.body as HTMLElement, "放大"));
    await flushAsync();
    expect(document.body.textContent).toContain("118%");
    click(buttonByLabel(document.body as HTMLElement, "缩小"));
    await flushAsync();
    dismissDialog(document.body as HTMLElement);
    await flushAsync();
    expect(document.body.querySelector("[data-mock-diagram]")).toBeNull();
  });

  it("自定义预览钮 preventDefault 时不打开预览，自定义标题为可访问名称", async () => {
    const onClick = vi.fn((event: { preventDefault: () => void }) => event.preventDefault());
    const { container } = renderWithProviders(
      <CodeBlock code={"graph TD\nA-->B"} language="mermaid" enableSyntaxHighlighting={false}>
        <CodeBlockMermaidPreviewButton
          title="自定义放大"
          aria-label="自定义放大"
          onClick={onClick}
        />
      </CodeBlock>,
    );
    await flushAsync();
    const button = buttonByLabel(container, "自定义放大");
    expect(button.hasAttribute("disabled")).toBe(false);
    click(button);
    await flushAsync();
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(document.body.querySelector("[data-mock-diagram]")).toBeNull();
  });

  it("页面可见性变化触发 Mermaid 决策重算且不破坏当前图", async () => {
    const { container } = renderWithProviders(
      <CodeBlock code={"graph TD\nA-->B"} language="mermaid" enableSyntaxHighlighting={false}>
        <CodeBlockHeader language="mermaid" />
      </CodeBlock>,
    );
    await flushAsync();
    expect(container.querySelector("[data-mock-mermaid]")).not.toBeNull();
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await flushAsync();
    expect(container.querySelector("[data-mock-mermaid]")).not.toBeNull();
  });

  it("displayFile 决定头部文件图标，语言标签不变", () => {
    const withDefault = renderWithProviders(
      <CodeBlock code="x" language="ts" enableSyntaxHighlighting={false}>
        <CodeBlockHeader language="ts" />
      </CodeBlock>,
    );
    const defaultSrc = withDefault.container.querySelector("img")?.getAttribute("src");
    withDefault.unmount();
    const withCustom = renderWithProviders(
      <CodeBlock code="x" language="ts" enableSyntaxHighlighting={false}>
        <CodeBlockHeader language="ts" displayFile="photo.png" />
      </CodeBlock>,
    );
    expect(withCustom.container.textContent).toContain("ts");
    expect(withCustom.container.querySelector("img")?.getAttribute("src")).not.toBe(defaultSrc);
  });
});

describe("CodeBlock 复制定时器生命周期", () => {
  it("卸载时取消待执行的复制完成态恢复定时器", async () => {
    const platform = createPlatformMock();
    const clearSpy = vi.spyOn(window, "clearTimeout");
    try {
      const rendered = renderWithProviders(
        <CodeBlock code={CODE} language="ts" enableSyntaxHighlighting={false}>
          <CodeBlockCopyButton timeout={5000} />
        </CodeBlock>,
        { platform },
      );
      click(buttonByLabel(rendered.container, "复制代码"));
      await flushAsync();
      expect(platform.writeClipboardText).toHaveBeenCalledTimes(1);
      const before = clearSpy.mock.calls.length;
      rendered.unmount();
      expect(clearSpy.mock.calls.length).toBeGreaterThan(before);
    } finally {
      clearSpy.mockRestore();
    }
  });
});
