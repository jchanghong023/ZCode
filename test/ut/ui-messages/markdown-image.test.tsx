// @vitest-environment jsdom
import { act } from "react";
import { beforeAll, describe, expect, it, vi } from "bun:test";
import type { IServiceAccessor } from "../../../packages/services/src/index.js";
import {
  MarkdownImage,
  MarkdownImageParagraph,
  normalizeConsecutiveMarkdownImageBlocks,
} from "../../../packages/ui/src/components/ai-elements/markdown-image.js";
import { MessageResponse } from "../../../packages/ui/src/components/ai-elements/message.js";
import { buttonByLabel, click, flushAsync, Providers, renderWithProviders } from "./helpers.js";

// 图片预览表面直接 new ResizeObserver，jsdom 未提供；局部安装无操作替身
// （初始布局由组件同步测量，观察者仅通知后续变化）。
beforeAll(() => {
  const globalRecord: Record<string, unknown> = globalThis as unknown as Record<string, unknown>;
  if (typeof globalRecord.ResizeObserver !== "function") {
    globalRecord.ResizeObserver = class {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    };
  }
});

function servicesWithPreview(impl: (path: string) => Promise<unknown>): IServiceAccessor {
  return {
    fileService: {
      readMediaPreview: (params: { path: string }) => impl(params.path),
    },
  } as unknown as IServiceAccessor;
}

function fireImageEvent(img: Element, type: "load" | "error"): void {
  act(() => {
    img.dispatchEvent(new Event(type, { bubbles: true, cancelable: true }));
  });
}

describe("normalizeConsecutiveMarkdownImageBlocks", () => {
  it("连续纯图片行之间的空行被移除，正文间隔保持", () => {
    const input = "![a](1.png)\n\n\n![b](2.png)\n\n正文段落\n\n![c](3.png)";
    expect(normalizeConsecutiveMarkdownImageBlocks(input)).toBe(
      "![a](1.png)\n![b](2.png)\n\n正文段落\n\n![c](3.png)",
    );
  });

  it("图片行后跟非图片行时不吞掉空行", () => {
    expect(normalizeConsecutiveMarkdownImageBlocks("![a](1.png)\n\n说明文字")).toBe(
      "![a](1.png)\n\n说明文字",
    );
    expect(normalizeConsecutiveMarkdownImageBlocks("前言\n\n![a](1.png)")).toBe(
      "前言\n\n![a](1.png)",
    );
  });

  it("带说明文字的图片行不视为纯图片行", () => {
    const input = "![a](1.png) 说明\n\n![b](2.png)";
    expect(normalizeConsecutiveMarkdownImageBlocks(input)).toBe(input);
  });

  it("前导空白的图片行仍可合并，行尾空白保留在原行", () => {
    expect(normalizeConsecutiveMarkdownImageBlocks("  ![a](1.png)  \n\n![b](2.png)")).toBe(
      "  ![a](1.png)  \n![b](2.png)",
    );
  });

  it("代码围栏内的图片行与空行保持原样", () => {
    const input = "```md\n![a](1.png)\n\n![b](2.png)\n```\n\n![c](3.png)\n\n![d](4.png)";
    expect(normalizeConsecutiveMarkdownImageBlocks(input)).toBe(
      "```md\n![a](1.png)\n\n![b](2.png)\n```\n\n![c](3.png)\n![d](4.png)",
    );
  });

  it("波浪围栏与不同长度的闭合围栏正确配对", () => {
    const input = "~~~\n![a](1.png)\n\n![b](2.png)\n~~~~\n\n![c](3.png)\n\n![d](4.png)";
    expect(normalizeConsecutiveMarkdownImageBlocks(input)).toBe(
      "~~~\n![a](1.png)\n\n![b](2.png)\n~~~~\n\n![c](3.png)\n![d](4.png)",
    );
  });

  it("闭合围栏行带尾随说明时不关闭围栏", () => {
    const input = "```\n![a](1.png)\n\n``` 说明\n\n![b](2.png)";
    // ``` 说明 不是合法闭合（带 info），仍处于围栏内，后续空行不合并
    expect(normalizeConsecutiveMarkdownImageBlocks(input)).toBe(input);
  });

  it("未闭合围栏到文件尾，内部图片行不合并", () => {
    const input = "```ts\n![a](1.png)\n\n![b](2.png)";
    expect(normalizeConsecutiveMarkdownImageBlocks(input)).toBe(input);
  });

  it("无图片内容原样返回，空串稳定", () => {
    expect(normalizeConsecutiveMarkdownImageBlocks("")).toBe("");
    expect(normalizeConsecutiveMarkdownImageBlocks("普通\n\n文本")).toBe("普通\n\n文本");
  });
});

describe("MarkdownImageParagraph 画廊识别", () => {
  it("带 hast node 标记的两图段落确认为画廊", () => {
    const imgProps = { node: { tagName: "img" } };
    const { container } = renderWithProviders(
      <MarkdownImageParagraph>
        {" "}
        <img {...imgProps} src="https://example.com/1.png" alt="one" />
        <img {...imgProps} src="https://example.com/2.png" alt="two" />
      </MarkdownImageParagraph>,
    );
    const gallery = container.querySelector("[data-markdown-image-gallery]");
    expect(gallery).not.toBeNull();
    expect(container.querySelector("p")).toBeNull();
    expect(gallery?.querySelectorAll("img")).toHaveLength(2);
  });

  it("单图与图文混排保持普通段落", () => {
    const imgProps = { node: { tagName: "img" } };
    const single = renderWithProviders(
      <MarkdownImageParagraph>
        <img {...imgProps} src="https://example.com/1.png" alt="one" />
      </MarkdownImageParagraph>,
    );
    expect(single.container.querySelector("[data-markdown-image-gallery]")).toBeNull();
    expect(single.container.querySelector("p")).not.toBeNull();
    single.unmount();

    const mixed = renderWithProviders(
      <MarkdownImageParagraph>
        <img {...imgProps} src="https://example.com/1.png" alt="one" />
        说明文字
        <img {...imgProps} src="https://example.com/2.png" alt="two" />
      </MarkdownImageParagraph>,
    );
    expect(mixed.container.querySelector("[data-markdown-image-gallery]")).toBeNull();
    expect(mixed.container.querySelector("p")?.textContent).toContain("说明文字");
  });

  it("普通 img（无 hast node 标记）不误判为画廊", () => {
    const { container } = renderWithProviders(
      <MarkdownImageParagraph>
        <img src="https://example.com/1.png" alt="one" />
        <img src="https://example.com/2.png" alt="two" />
      </MarkdownImageParagraph>,
    );
    expect(container.querySelector("[data-markdown-image-gallery]")).toBeNull();
    expect(container.querySelector("p")).not.toBeNull();
  });

  it("空段落渲染空 p 不报错", () => {
    const { container } = renderWithProviders(
      <MarkdownImageParagraph>{null}</MarkdownImageParagraph>,
    );
    expect(container.querySelector("p")?.textContent ?? "").toBe("");
  });
});

describe("MarkdownImage 远程图片状态", () => {
  it("远程图片初始加载态，load 后完成态且 alt 优先用传入值", () => {
    const onLoad = vi.fn();
    const { container } = renderWithProviders(
      <MarkdownImage src="https://example.com/cat.png" alt="猫咪" onLoad={onLoad} />,
    );
    expect(container.querySelector("[data-markdown-image-state='loading']")).not.toBeNull();
    const img = container.querySelector<HTMLImageElement>("img[data-markdown-image]")!;
    expect(img.getAttribute("alt")).toBe("猫咪");
    expect(img.getAttribute("src")).toBe("https://example.com/cat.png");
    fireImageEvent(img, "load");
    expect(container.querySelector("[data-markdown-image-state='loading']")).toBeNull();
    expect(onLoad).toHaveBeenCalledTimes(1);
  });

  it("无 alt 时回退到预览标题文案", () => {
    const { container } = renderWithProviders(<MarkdownImage src="https://example.com/x.png" />);
    expect(container.querySelector("img")?.getAttribute("alt")).toBe("图片预览");
  });

  it("加载失败显示不可用占位且回调错误处理者，加载中标题不误报失败", () => {
    const onError = vi.fn();
    const { container } = renderWithProviders(
      <MarkdownImage src="https://example.com/broken.png" alt="坏图" onError={onError} />,
    );
    fireImageEvent(container.querySelector("img")!, "error");
    expect(onError).toHaveBeenCalledTimes(1);
    const placeholder = container.querySelector("[data-markdown-image-state='error']");
    expect(placeholder?.getAttribute("role")).toBe("img");
    expect(placeholder?.getAttribute("aria-label")).toBe("暂时无法显示这张图片。");
    expect(container.querySelector("img[data-markdown-image]")).toBeNull();
  });

  it("空 src 不渲染任何内容", () => {
    const { container } = renderWithProviders(<MarkdownImage src="" alt="x" />);
    expect(container.textContent).toBe("");
    expect(container.querySelector("img")).toBeNull();
  });

  it("点击进入预览对话框，关闭后焦点回到触发按钮", async () => {
    const { container } = renderWithProviders(
      <MarkdownImage src="https://example.com/big.png" alt="大图" />,
    );
    const trigger = buttonByLabel(container, "打开图片预览");
    click(trigger);
    await flushAsync();
    const dialog = document.body.querySelector("[role='dialog']");
    expect(dialog).not.toBeNull();
    expect(dialog?.textContent).toContain("大图");
    act(() => {
      document.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      );
    });
    await flushAsync(5);
    expect(document.body.querySelector("[role='dialog']")).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });
});

describe("MarkdownImage 本地与制品图片", () => {
  it("本地图片无服务时显示加载占位并标注路径", () => {
    const { container } = renderWithProviders(
      <MarkdownImage src="assets/pic.png" alt="本地图" workspacePath="F:/work" />,
    );
    const placeholder = container.querySelector("[data-markdown-local-image='loading']");
    expect(placeholder).not.toBeNull();
    expect(placeholder?.getAttribute("title") ?? "").toContain("pic.png");
    expect(placeholder?.textContent).toContain("加载中");
  });

  it("本地图片读取成功后渲染 data URL", async () => {
    const readMediaPreview = vi.fn(async ({ path }: { path: string }) => {
      expect(path.replaceAll("\\", "/")).toContain("assets/pic.png");
      return { mediaType: "image/png", dataBase64: "QUJD" };
    });
    const services = { fileService: { readMediaPreview } } as unknown as IServiceAccessor;
    const { container } = renderWithProviders(
      <MarkdownImage src="assets/pic.png" alt="本地图" workspacePath="F:/work" />,
      { services },
    );
    await flushAsync();
    expect(readMediaPreview).toHaveBeenCalledTimes(1);
    expect(container.querySelector("img")?.getAttribute("src")).toBe("data:image/png;base64,QUJD");
  });

  it("本地图片读取失败显示错误占位而非空白", async () => {
    const services = servicesWithPreview(async () => {
      throw new Error("file gone");
    });
    const { container } = renderWithProviders(
      <MarkdownImage src="assets/missing.png" alt="本地图" workspacePath="F:/work" />,
      { services },
    );
    await flushAsync();
    const placeholder = container.querySelector("[data-markdown-local-image='error']");
    expect(placeholder?.getAttribute("role")).toBe("img");
    expect(placeholder?.getAttribute("aria-label")).toBe("暂时无法显示这张图片。");
  });

  it("消息中的制品图片通过 readAttachment 的 url 结果渲染并按会话读取", async () => {
    const readAttachment = vi.fn(async (params: { sessionId: string; ref: string }) => {
      expect(params.sessionId).toBe("sess-1");
      expect(params.ref).toBe("zcode-artifact://images/1");
      return { url: "https://cdn.example/1.png", mediaType: "image/png" };
    });
    const { container } = renderWithProviders(
      <MessageResponse sessionId="sess-1" readAttachment={readAttachment}>
        {"![图表](zcode-artifact://images/1)"}
      </MessageResponse>,
    );
    await flushAsync();
    expect(readAttachment).toHaveBeenCalledTimes(1);
    expect(container.querySelector("img")?.getAttribute("src")).toBe("https://cdn.example/1.png");
  });

  it("制品图片 bytes 结果转 blob URL，卸载时撤销", async () => {
    const readAttachment = vi.fn(async () => ({
      bytes: new Uint8Array([137, 80, 78, 71]),
      mediaType: "image/png",
    }));
    const blobs: Blob[] = [];
    const createObjectURL = vi.fn((blob: Blob) => {
      blobs.push(blob);
      return "blob:artifact-bytes";
    });
    const revokeObjectURL = vi.fn();
    Object.assign(URL, { createObjectURL, revokeObjectURL });
    const rendered = renderWithProviders(
      <MessageResponse sessionId="sess-2" readAttachment={readAttachment}>
        {"![图](zcode-artifact://images/2)"}
      </MessageResponse>,
    );
    try {
      await flushAsync();
      expect(rendered.container.querySelector("img")?.getAttribute("src")).toBe(
        "blob:artifact-bytes",
      );
      expect(blobs[0]?.type).toBe("image/png");
      rendered.unmount();
      expect(revokeObjectURL).toHaveBeenCalledWith("blob:artifact-bytes");
    } finally {
      const urlRecord: Record<string, unknown> = URL as unknown as Record<string, unknown>;
      delete urlRecord.createObjectURL;
      delete urlRecord.revokeObjectURL;
    }
  });

  it("制品读取失败与缺失会话时均显示错误占位", async () => {
    const failing = vi.fn(async () => {
      throw new Error("attachment gone");
    });
    const first = renderWithProviders(
      <MessageResponse sessionId="sess-3" readAttachment={failing}>
        {"![图](zcode-artifact://images/3)"}
      </MessageResponse>,
    );
    await flushAsync();
    expect(first.container.querySelector("[data-markdown-local-image='error']")).not.toBeNull();
    first.unmount();

    const second = renderWithProviders(
      <MessageResponse>{"![图](zcode-artifact://images/4)"}</MessageResponse>,
    );
    expect(second.container.querySelector("[data-markdown-local-image='error']")).not.toBeNull();
  });
});

describe("MarkdownImage 异步竞态", () => {
  it("本地预览迟到返回时不覆盖已切换的远程图片", async () => {
    const deferred = Promise.withResolvers<{ mediaType: string; dataBase64: string }>();
    const services = servicesWithPreview(() => deferred.promise);
    const { container, rerender, platform } = renderWithProviders(
      <MarkdownImage src="assets/slow.png" alt="本地图" workspacePath="F:/work" />,
      { services },
    );
    rerender(
      <Providers platform={platform} services={services}>
        <MarkdownImage src="https://example.com/fast.png" alt="远程图" workspacePath="F:/work" />
      </Providers>,
    );
    expect(container.querySelector("img")?.getAttribute("src")).toBe(
      "https://example.com/fast.png",
    );
    deferred.resolve({ mediaType: "image/png", dataBase64: "QUJD" });
    await flushAsync();
    expect(container.querySelector("img")?.getAttribute("src")).toBe(
      "https://example.com/fast.png",
    );
  });

  it.each(["成功", "失败"] as const)("更换本地文件后，旧请求迟到%s不影响当前图片", async (result) => {
    type Preview = { mediaType: string; dataBase64: string };
    const oldPreview = Promise.withResolvers<Preview>();
    const currentPreview = Promise.withResolvers<Preview>();
    const services = servicesWithPreview((path) => {
      switch (path.replaceAll("\\", "/")) {
        case "F:/work/assets/old.png":
          return oldPreview.promise;
        case "F:/work/assets/current.png":
          return currentPreview.promise;
        default:
          throw new Error(`Unexpected preview path: ${path}`);
      }
    });
    const { container, rerender, platform } = renderWithProviders(
      <MarkdownImage src="assets/old.png" alt="旧图" workspacePath="F:/work" />,
      { services },
    );
    rerender(
      <Providers platform={platform} services={services}>
        <MarkdownImage src="assets/current.png" alt="当前图片" workspacePath="F:/work" />
      </Providers>,
    );
    if (result === "失败") {
      await act(async () => oldPreview.reject(new Error("old file gone")));
      expect(container.querySelector('[role="img"]')?.getAttribute("aria-label")).toBeUndefined();
      expect(container.querySelector('[role="status"]')?.textContent).toContain("加载中");
    }
    await act(async () => currentPreview.resolve({ mediaType: "image/png", dataBase64: "REVG" }));
    expect(container.querySelector('img[alt="当前图片"]')?.getAttribute("src")).toBe(
      "data:image/png;base64,REVG",
    );
    if (result === "成功") {
      await act(async () => oldPreview.resolve({ mediaType: "image/png", dataBase64: "QUJD" }));
      expect(container.querySelector('img[alt="当前图片"]')?.getAttribute("src")).toBe(
        "data:image/png;base64,REVG",
      );
    }
  });

  it("制品图片卸载后才收到字节时不分配无法再回收的对象 URL", async () => {
    const deferred = Promise.withResolvers<{ bytes: Uint8Array; mediaType: string }>();
    const readAttachment = vi.fn(() => deferred.promise);
    const previousCreate = Object.getOwnPropertyDescriptor(URL, "createObjectURL");
    const createObjectURL = vi.fn(() => "blob:late");
    Object.defineProperty(URL, "createObjectURL", {
      configurable: true,
      value: createObjectURL,
    });
    try {
      const rendered = renderWithProviders(
        <MessageResponse sessionId="sess-late" readAttachment={readAttachment}>
          {"![图](zcode-artifact://images/late)"}
        </MessageResponse>,
      );
      expect(readAttachment).toHaveBeenCalledWith({
        sessionId: "sess-late",
        ref: "zcode-artifact://images/late",
      });
      rendered.unmount();
      await act(async () => {
        deferred.resolve({ bytes: Uint8Array.of(137, 80, 78, 71), mediaType: "image/png" });
      });
      expect(createObjectURL).not.toHaveBeenCalled();
    } finally {
      if (previousCreate) Object.defineProperty(URL, "createObjectURL", previousCreate);
      else Reflect.deleteProperty(URL, "createObjectURL");
    }
  });

  it("加载失败后切换到正常 src 恢复呈现而不是卡在错误占位", () => {
    const { container, rerender, platform } = renderWithProviders(
      <MarkdownImage src="https://example.com/bad.png" alt="图" />,
    );
    fireImageEvent(container.querySelector("img")!, "error");
    expect(container.querySelector("[data-markdown-image-state='error']")).not.toBeNull();
    rerender(
      <Providers platform={platform}>
        <MarkdownImage src="https://example.com/good.png" alt="图2" />
      </Providers>,
    );
    expect(container.querySelector("[data-markdown-image-state='error']")).toBeNull();
    const img = container.querySelector<HTMLImageElement>("img[data-markdown-image]")!;
    expect(img.getAttribute("src")).toBe("https://example.com/good.png");
    expect(img.getAttribute("alt")).toBe("图2");
    fireImageEvent(img, "load");
    expect(container.querySelector("[data-markdown-image-state='loading']")).toBeNull();
  });

  it("关闭预览后立即卸载取消待执行的焦点恢复", async () => {
    const rendered = renderWithProviders(<MarkdownImage src="https://example.com/a.png" alt="a" />);
    click(buttonByLabel(rendered.container, "打开图片预览"));
    await flushAsync();
    expect(document.body.querySelector("[role='dialog']")).not.toBeNull();
    act(() => {
      document.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      );
    });
    rendered.unmount();
    await flushAsync();
    expect(document.body.querySelector("[role='dialog']")).toBeNull();
    expect(document.activeElement).not.toBe(
      rendered.container.querySelector("button[aria-label='打开图片预览']"),
    );
  });
});

describe("MessageResponse 图片画廊集成", () => {
  it("空行分隔的连续纯图片行组成画廊，点击任一图预览整组", async () => {
    const markdown = "![一](https://example.com/1.png)\n\n![二](https://example.com/2.png)";
    const { container } = renderWithProviders(<MessageResponse>{markdown}</MessageResponse>);
    const gallery = container.querySelector("[data-markdown-image-gallery]");
    expect(gallery).not.toBeNull();
    expect(gallery?.querySelectorAll("[data-markdown-image-trigger]")).toHaveLength(2);

    click(buttonByLabel(container, "打开图片预览"));
    await flushAsync();
    const dialog = document.body.querySelector("[role='dialog']");
    expect(dialog).not.toBeNull();
    expect(dialog?.textContent).toContain("一");
  });

  it("图文混排时图片保持独立触发器不进入画廊", () => {
    const markdown = "前言说明\n\n![图](https://example.com/1.png)\n\n后续文字";
    const { container } = renderWithProviders(<MessageResponse>{markdown}</MessageResponse>);
    expect(container.querySelector("[data-markdown-image-gallery]")).toBeNull();
    expect(container.querySelectorAll("[data-markdown-image-trigger]")).toHaveLength(1);
    expect(container.textContent).toContain("后续文字");
  });

  it("打开链接包裹的图片只进入预览，不执行链接的默认导航", async () => {
    const markdown = "[![图](https://example.com/in.png)](https://example.com/out)";
    const { container } = renderWithProviders(<MessageResponse>{markdown}</MessageResponse>);
    const trigger = buttonByLabel(container, "打开图片预览");
    expect(trigger.closest("a")?.getAttribute("href")).toBe("https://example.com/out");
    const activation = new MouseEvent("click", { bubbles: true, cancelable: true });
    act(() => {
      trigger.dispatchEvent(activation);
    });
    expect(activation.defaultPrevented).toBe(true);
    await flushAsync();
    expect(document.body.querySelector("[role='dialog'] img")?.getAttribute("src")).toBe(
      "https://example.com/in.png",
    );
  });
});
