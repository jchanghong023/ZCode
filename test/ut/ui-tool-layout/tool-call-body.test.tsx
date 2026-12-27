// @vitest-environment jsdom
import { describe, expect, it, vi } from "bun:test";
import { ToolCallBody } from "../../../packages/ui/src/ToolCallBlocks/ToolCallBody.js";
import {
  ToolPresentationCapabilitiesProvider,
  type ToolPresentationCapabilities,
} from "../../../packages/ui/src/ToolCallBlocks/presentationCapabilities.js";
import type { ToolDisplayModel } from "../../../packages/ui/src/lib/toolDisplay.js";
import type { TaskChatToolCall } from "../../../packages/ui/src/lib/taskChatMessageTypes.js";
import { deferred, flush, mount, textOf, wrap } from "./harness.js";

const WS = "/workspace";

function displayModel(patch: Partial<ToolDisplayModel> = {}): ToolDisplayModel {
  return {
    inlinePreview: { type: "none" },
    planResult: null,
    viewerSource: null,
    viewerLabelId: "codeViewer.viewCode",
    showSummaryFileLink: false,
    showInput: false,
    showOutput: false,
    showKind: false,
    ...patch,
  };
}

function toolCall(patch: Partial<TaskChatToolCall> = {}): TaskChatToolCall {
  return { toolId: "body-tool", kind: "bash", status: "completed", input: undefined, ...patch };
}

function bodyNode(
  model: ToolDisplayModel,
  patch: Partial<TaskChatToolCall> = {},
  extra: Partial<Parameters<typeof ToolCallBody>[0]> = {},
) {
  return (
    <ToolCallBody
      childToolList={null}
      displayModel={model}
      toolCall={toolCall(patch)}
      workspacePath={WS}
      theme="light"
      {...extra}
    />
  );
}

describe("ToolCallBody 内容分流", () => {
  it("childToolList 非空时独占显示：预览/输入/输出/计划全部让位", () => {
    const view = mount(
      bodyNode(
        displayModel({
          inlinePreview: {
            type: "text",
            source: {
              type: "text",
              title: "a.ts",
              content: "const hidden = 1;",
              language: "typescript",
            },
          },
          planResult: { plan: "隐藏计划 PLAN-HIDDEN" },
          showInput: true,
          showOutput: true,
          showKind: true,
        }),
        { input: { cmd: "hidden-input" }, output: "hidden-output", kind: "bash" },
        { childToolList: <p>子工具列表 CHILDREN</p> },
      ),
    );
    expect(textOf(view.container)).toContain("CHILDREN");
    expect(textOf(view.container)).not.toContain("hidden");
    expect(textOf(view.container)).not.toContain("PLAN-HIDDEN");
    expect(textOf(view.container)).not.toContain("bash");
  });

  it("inlinePreviewOverride 覆盖 displayModel 的 inlinePreview", () => {
    const view = mount(
      bodyNode(
        displayModel({
          inlinePreview: {
            type: "text",
            source: {
              type: "text",
              title: "a.md",
              content: "# MODEL-CONTENT",
              language: "markdown",
            },
          },
        }),
        {},
        {
          inlinePreviewOverride: {
            type: "text",
            source: {
              type: "text",
              title: "b.md",
              content: "# OVERRIDE-CONTENT",
              language: "markdown",
            },
          },
        },
      ),
    );
    expect(textOf(view.container)).toContain("OVERRIDE-CONTENT");
    expect(textOf(view.container)).not.toContain("MODEL-CONTENT");
  });

  it("文本代码预览走非 markdown 代码容器（CodeBlock 高亮在 jsdom 不落定，只断言分流容器与无 markdown 外框）", () => {
    const view = mount(
      bodyNode(
        displayModel({
          inlinePreview: {
            type: "text",
            source: {
              type: "text",
              title: "a.ts",
              content: "const answer = 42;",
              language: "typescript",
            },
          },
        }),
      ),
    );
    // 非 markdown 分支：无边框卡片容器（markdown 分支带 border）；高亮正文的呈现由 ui-messages CodeBlock 套件覆盖
    expect(view.container.querySelector(".max-h-60")).toBeTruthy();
    expect(view.container.querySelector(".border-border")).toBeNull();
    expect(view.container.querySelector("h1")).toBeNull();
  });

  it("markdown 预览走 MessageResponse 渲染标题正文", () => {
    const view = mount(
      bodyNode(
        displayModel({
          inlinePreview: {
            type: "text",
            source: {
              type: "text",
              title: "plan.md",
              path: "plan.md",
              content: "# 计划标题\n\n正文段落在这里",
              language: "markdown",
            },
          },
        }),
      ),
    );
    expect(textOf(view.container)).toContain("计划标题");
    expect(textOf(view.container)).toContain("正文段落在这里");
    expect(view.container.querySelector("h1")?.textContent).toBe("计划标题");
  });

  it("showInput/showOutput/showKind 分别受控；input 为 undefined 时即使开关开也不渲染", () => {
    const on = mount(
      bodyNode(displayModel({ showInput: true, showOutput: true, showKind: true }), {
        input: { cmd: "INPUTVAL-XYZ" },
        output: "OUTPUTVAL-XYZ",
        kind: "read",
      }),
    );
    // ToolInput/ToolOutput 分区存在（分区内代码高亮正文由 CodeBlock 套件覆盖）
    expect(textOf(on.container)).toContain("调用参数");
    expect(textOf(on.container)).toContain("结果");
    expect(textOf(on.container)).toContain("read");
    expect(on.container.querySelector("[data-tool-input-scroll]")).toBeTruthy();

    const off = mount(
      bodyNode(displayModel({ showInput: true, showOutput: false, showKind: false }), {
        input: undefined,
        output: "OUTPUTVAL-OFF",
        kind: "read",
      }),
    );
    expect(textOf(off.container)).not.toContain("OUTPUTVAL-OFF");
    expect(textOf(off.container)).not.toContain("read");
  });

  it("error 文本经 ToolOutput 的 errorText 呈现失败输出", () => {
    const view = mount(
      bodyNode(displayModel({ showOutput: true }), {
        output: "部分输出",
        error: "执行炸了 ERRVAL",
      }),
    );
    expect(textOf(view.container)).toContain("ERRVAL");
  });

  it("计划结果带文件路径时展示计划文件标签与路径；无路径时只显示计划正文", () => {
    const withPath = mount(
      bodyNode(
        displayModel({
          planResult: { plan: "# 步骤计划\n\n先做甲", planFilePath: "docs/plan.md" },
        }),
      ),
    );
    expect(textOf(withPath.container)).toContain("计划文件");
    expect(textOf(withPath.container)).toContain("docs/plan.md");
    expect(textOf(withPath.container)).toContain("先做甲");

    const withoutPath = mount(
      bodyNode(displayModel({ planResult: { plan: "纯计划正文 PUREPLAN" } })),
    );
    expect(textOf(withoutPath.container)).toContain("PUREPLAN");
    expect(textOf(withoutPath.container)).not.toContain("计划文件");
  });
});

describe("ToolCallBody 代码阅读偏好", () => {
  it("内联代码预览应用主题、字号、行号和换行，并在设置变化后更新", async () => {
    const previewModel = displayModel({
      inlinePreview: {
        type: "text",
        source: {
          type: "text",
          title: "a.ts",
          content: "const a = 1;\nconst b = 2;",
          language: "typescript",
        },
      },
    });
    const settings = {
      lightTheme: "github-light" as const,
      darkTheme: "github-dark" as const,
      showLineNumbers: true,
      wrapLongLines: true,
      fontSizePx: 17,
    };
    const view = mount(
      bodyNode(previewModel, {}, { theme: "dark", codePreviewSettings: settings }),
    );
    const viewer = () =>
      [...view.container.querySelectorAll<HTMLElement>("[style]")].find((node) =>
        node.getAttribute("style")?.includes("--diffs-font-size"),
      );
    const filePre = () =>
      view.container
        .querySelector("diffs-container")
        ?.shadowRoot?.querySelector("pre[data-file]") ?? null;
    await vi.waitFor(async () => {
      await flush();
      expect(viewer()?.getAttribute("style")).toContain("--diffs-font-size: 17px");
      expect(viewer()?.getAttribute("style")).toContain("color-scheme: dark");
      expect(filePre()?.hasAttribute("data-disable-line-numbers")).toBe(false);
      expect(filePre()?.getAttribute("data-overflow")).toBe("wrap");
    });

    view.rerender(
      wrap(
        bodyNode(
          previewModel,
          {},
          {
            theme: "dark",
            codePreviewSettings: {
              ...settings,
              darkTheme: "github-light",
              showLineNumbers: false,
              wrapLongLines: false,
              fontSizePx: 13,
            },
          },
        ),
      ),
    );
    await vi.waitFor(async () => {
      await flush();
      expect(viewer()?.getAttribute("style")).toContain("--diffs-font-size: 13px");
      expect(viewer()?.getAttribute("style")).toContain("color-scheme: light");
      expect(filePre()?.hasAttribute("data-disable-line-numbers")).toBe(true);
      expect(filePre()?.getAttribute("data-overflow")).toBe("scroll");
    });
  });
});

describe("ToolCallBody 内嵌图片预览", () => {
  const imagePreview = {
    type: "image" as const,
    source: {
      type: "image" as const,
      title: "shot.png",
      path: "/ws/shot.png",
      mediaType: "image/png",
    },
  };

  function renderImage(caps: ToolPresentationCapabilities) {
    return mount(
      <ToolPresentationCapabilitiesProvider value={caps}>
        {bodyNode(displayModel({ inlinePreview: imagePreview }))}
      </ToolPresentationCapabilitiesProvider>,
    );
  }

  it("resourceUrl 直出时直接渲染 img 且不调用 readMediaPreview", async () => {
    const readMediaPreview = vi.fn(async () => ({
      mediaType: "image/png",
      dataBase64: "SHOULD-NOT-USE",
    }));
    const view = renderImage({
      resourceUrl: (ref) => (ref === "/ws/shot.png" ? "data:image/png;base64,DIRECT" : undefined),
      readMediaPreview,
    });
    await flush();
    const img = view.container.querySelector("img");
    expect(img?.getAttribute("src")).toBe("data:image/png;base64,DIRECT");
    expect(img?.getAttribute("alt")).toBe("shot.png");
    expect(readMediaPreview).not.toHaveBeenCalled();
  });

  it("无直出时异步读取：先加载中，成功后显示图片", async () => {
    const pending = deferred<{ mediaType: string; dataBase64: string }>();
    const readMediaPreview = vi.fn(() => pending.promise);
    const view = renderImage({ readMediaPreview });
    expect(textOf(view.container)).toContain("正在加载");
    pending.resolve({ mediaType: "image/png", dataBase64: "ASYNCIMG" });
    await flush();
    await flush();
    expect(view.container.querySelector("img")?.getAttribute("src")).toBe("ASYNCIMG");
    expect(readMediaPreview).toHaveBeenCalledWith("/ws/shot.png");
  });

  it("读取失败时收口为预览加载失败而非永久加载", async () => {
    const readMediaPreview = vi.fn(async () => {
      throw new Error("io fail");
    });
    const view = renderImage({ readMediaPreview });
    await flush();
    await flush();
    expect(textOf(view.container)).toContain("预览加载失败");
    expect(view.container.querySelector("img")).toBeNull();
  });

  it("无 reader 且无直出时显示预览不可用；reader 返回空数据同样不可用", async () => {
    const none = renderImage({});
    expect(textOf(none.container)).toContain("预览不可用");

    const empty = renderImage({
      readMediaPreview: async () => ({ mediaType: "image/png", dataBase64: "" }),
    });
    await flush();
    await flush();
    expect(textOf(empty.container)).toContain("预览不可用");
  });

  it("旧路径的迟到结果不串到新路径（切换后仍在加载新图）", async () => {
    const first = deferred<{ mediaType: string; dataBase64: string }>();
    const second = deferred<{ mediaType: string; dataBase64: string }>();
    const readMediaPreview = vi.fn((path: string) =>
      path === "/ws/a.png" ? first.promise : second.promise,
    );
    const caps: ToolPresentationCapabilities = { readMediaPreview };
    const nodeFor = (path: string) =>
      bodyNode(
        displayModel({
          inlinePreview: {
            type: "image",
            source: { type: "image", title: "x.png", path, mediaType: "image/png" },
          },
        }),
      );
    const view = mount(
      <ToolPresentationCapabilitiesProvider value={caps}>
        {nodeFor("/ws/a.png")}
      </ToolPresentationCapabilitiesProvider>,
    );
    view.rerender(
      wrap(
        <ToolPresentationCapabilitiesProvider value={caps}>
          {nodeFor("/ws/b.png")}
        </ToolPresentationCapabilitiesProvider>,
      ),
    );
    first.resolve({ mediaType: "image/png", dataBase64: "OLD-A" });
    await flush();
    // 新路径尚未返回：不可显示旧图，应仍为加载态
    expect(view.container.querySelector("img")).toBeNull();
    second.resolve({ mediaType: "image/png", dataBase64: "NEW-B" });
    await flush();
    await flush();
    expect(view.container.querySelector("img")?.getAttribute("src")).toBe("NEW-B");
  });

  it("reader 能力变化后旧结果不复用（切换 reader 后重新读取）", async () => {
    const reader1 = vi.fn(async () => ({ mediaType: "image/png", dataBase64: "R1" }));
    const reader2 = vi.fn(async () => ({ mediaType: "image/png", dataBase64: "R2" }));
    const nodeFor = (caps: ToolPresentationCapabilities) => (
      <ToolPresentationCapabilitiesProvider value={caps}>
        {bodyNode(displayModel({ inlinePreview: imagePreview }))}
      </ToolPresentationCapabilitiesProvider>
    );
    const view = mount(nodeFor({ readMediaPreview: reader1 }));
    await flush();
    await flush();
    expect(view.container.querySelector("img")?.getAttribute("src")).toBe("R1");
    view.rerender(wrap(nodeFor({ readMediaPreview: reader2 })));
    await flush();
    await flush();
    expect(reader2).toHaveBeenCalledWith("/ws/shot.png");
    expect(view.container.querySelector("img")?.getAttribute("src")).toBe("R2");
  });
});
