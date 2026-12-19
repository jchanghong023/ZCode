// @vitest-environment jsdom
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { render } from "../support/render.js";
import {
  OpenSplitButton,
  type OpenSplitButtonTarget,
} from "../../../packages/ui/src/OpenSplitButton.js";
import type { CodeViewerSource } from "../../../packages/ui/src/lib/codeViewer.js";
import type { MessageFileLinkTarget } from "../../../packages/ui/src/components/ai-elements/message.js";
import type { IPlatformService } from "@zcode/shared";
import {
  byText,
  click,
  makePlatform,
  makeServices,
  openWithKeyboard,
  pickItem,
  polyfillRadix,
  providers,
  settle,
} from "./harness.js";

polyfillRadix();

afterEach(() => {
  vi.restoreAllMocks();
});

function mainOpenButton(container: HTMLElement): HTMLButtonElement {
  const buttons = [...container.querySelectorAll<HTMLButtonElement>("button")];
  const found = buttons.find((button) => button.textContent?.trim() === "打开");
  if (!found) throw new Error(`找不到主按钮，现有：${buttons.map((b) => b.textContent).join("|")}`);
  return found;
}

function chevronButton(container: HTMLElement): HTMLButtonElement {
  const found = container.querySelector<HTMLButtonElement>('[aria-label="选择打开方式"]');
  if (!found) throw new Error("找不到下拉触发按钮");
  return found;
}

function mountButton(
  target: OpenSplitButtonTarget,
  options: {
    onOpenBrowserUrl?: (url: string) => void;
    onOpenFileLink?: (target: MessageFileLinkTarget) => void;
    onOpenCodeViewer?: (source: CodeViewerSource) => void;
    hideOpenWithMenu?: boolean;
    stopPropagation?: boolean;
    renderCard?: Parameters<typeof OpenSplitButton>[0]["renderCard"];
    platformOverrides?: Parameters<typeof makePlatform>[0];
    servicesExtra?: Record<string, unknown>;
  } = {},
) {
  const platform = makePlatform(options.platformOverrides);
  const services = makeServices({
    fileService: {
      checkFilesExist: vi.fn(async () => []),
      readMediaPreview: vi.fn(async () => ({ mediaType: "image/png", dataBase64: "AA==" })),
    },
    ...options.servicesExtra,
  });
  const view = render(
    providers(
      platform,
      services,
      <OpenSplitButton
        target={target}
        onOpenBrowserUrl={options.onOpenBrowserUrl}
        onOpenFileLink={options.onOpenFileLink}
        onOpenCodeViewer={options.onOpenCodeViewer}
        hideOpenWithMenu={options.hideOpenWithMenu}
        stopPropagation={options.stopPropagation}
        renderCard={options.renderCard}
      />,
    ),
  );
  return { view, platform, container: view.container };
}

const websiteTarget: OpenSplitButtonTarget = {
  type: "website",
  url: "https://example.com/page",
  workspacePath: "/ws",
};

const fileTarget: OpenSplitButtonTarget = {
  type: "file",
  path: "/ws/docs/report.md",
  title: "report.md",
  label: "report.md",
  previewSource: {
    type: "file",
    title: "report.md",
    path: "/ws/docs/report.md",
    workspacePath: "/ws",
    workspaceIdentity: "ws-1",
    workspaceRemoteSessionId: "remote-1",
  },
};

describe("OpenSplitButton 主按钮（网站）", () => {
  it("点击主按钮调用 onOpenBrowserUrl 且只传 url 一次", () => {
    const onOpenBrowserUrl = vi.fn();
    const { container, view } = mountButton(websiteTarget, { onOpenBrowserUrl });
    click(mainOpenButton(container));
    expect(onOpenBrowserUrl).toHaveBeenCalledTimes(1);
    expect(onOpenBrowserUrl).toHaveBeenCalledWith("https://example.com/page");
    view.unmount();
  });

  it("没有 onOpenBrowserUrl 时主按钮禁用，点击不回调", () => {
    const { container, view } = mountButton(websiteTarget, {});
    const button = mainOpenButton(container);
    expect(button.disabled).toBe(true);
    click(button);
    view.unmount();
  });

  it("只有 onOpenFileLink 而无浏览器回调时网站主按钮仍禁用（不降级到文件打开）", () => {
    const onOpenFileLink = vi.fn();
    const { container, view } = mountButton(websiteTarget, { onOpenFileLink });
    expect(mainOpenButton(container).disabled).toBe(true);
    view.unmount();
    expect(onOpenFileLink).not.toHaveBeenCalled();
  });
});

describe("OpenSplitButton 主按钮（文件）", () => {
  it("优先 onOpenCodeViewer 并带 previewSource 原样", () => {
    const onOpenCodeViewer = vi.fn();
    const onOpenFileLink = vi.fn();
    const { container, view } = mountButton(fileTarget, {
      onOpenCodeViewer,
      onOpenFileLink,
    });
    click(mainOpenButton(container));
    expect(onOpenCodeViewer).toHaveBeenCalledTimes(1);
    expect(onOpenCodeViewer).toHaveBeenCalledWith(fileTarget.previewSource);
    expect(onOpenFileLink).not.toHaveBeenCalled();
    view.unmount();
  });

  it("无 previewSource 时用 title/path 构造最小 file source", () => {
    const onOpenCodeViewer = vi.fn();
    const target: OpenSplitButtonTarget = {
      type: "file",
      path: "/ws/a.txt",
      title: "a.txt",
      label: "A 文件",
    };
    const { container, view } = mountButton(target, { onOpenCodeViewer });
    click(mainOpenButton(container));
    expect(onOpenCodeViewer).toHaveBeenCalledWith({
      type: "file",
      title: "a.txt",
      path: "/ws/a.txt",
    });
    view.unmount();
  });

  it("无 onOpenCodeViewer 时回退 onOpenFileLink 并透传 workspace scope", () => {
    const onOpenFileLink = vi.fn();
    const { container, view } = mountButton(fileTarget, {
      onOpenFileLink,
    });
    click(mainOpenButton(container));
    expect(onOpenFileLink).toHaveBeenCalledTimes(1);
    expect(onOpenFileLink).toHaveBeenCalledWith({
      path: "/ws/docs/report.md",
      label: "report.md",
      pathKind: "file",
      workspacePath: "/ws",
      workspaceIdentity: "ws-1",
      workspaceRemoteSessionId: "remote-1",
    });
    view.unmount();
  });

  it("两个预览回调都没有时主按钮禁用", () => {
    const { container, view } = mountButton(fileTarget, {});
    expect(mainOpenButton(container).disabled).toBe(true);
    view.unmount();
  });
});

describe("OpenSplitButton 下拉菜单（网站）", () => {
  it("下拉含「在浏览器中打开」与「复制链接」，分别走 openExternal 与剪贴板", async () => {
    const onOpenBrowserUrl = vi.fn();
    const { container, view, platform } = mountButton(websiteTarget, { onOpenBrowserUrl });
    openWithKeyboard(chevronButton(container));
    await settle(40);
    expect(document.body.textContent).toContain("在浏览器中打开");
    expect(document.body.textContent).toContain("复制链接");
    // 文件专用项不应出现。
    expect(document.body.textContent).not.toContain("复制绝对路径");
    pickItem(byText(document.body, "在浏览器中打开"));
    expect(platform.openExternal).toHaveBeenCalledWith("https://example.com/page");
    await settle(40);

    openWithKeyboard(chevronButton(container));
    await settle(40);
    pickItem(byText(document.body, "复制链接"));
    expect(platform.writeClipboardText).toHaveBeenCalledWith("https://example.com/page");
    await settle(40);
    view.unmount();
  });

  it("复制链接失败时提示复制失败而不是已复制", async () => {
    const platformOverrides = {
      writeClipboardText: vi.fn(async () => {
        throw new Error("denied");
      }),
    };
    const { container, view } = mountButton(websiteTarget, {
      onOpenBrowserUrl: vi.fn(),
      platformOverrides,
    });
    openWithKeyboard(chevronButton(container));
    await settle(40);
    pickItem(byText(document.body, "复制链接"));
    await settle(60);
    expect(document.body.querySelector('[role="alert"]')?.textContent).toContain(
      "复制失败，请重试。",
    );
    view.unmount();
  });
});

describe("OpenSplitButton 下拉菜单（文件）", () => {
  it("含保存副本、复制相对/绝对路径；相对路径按工作区计算", async () => {
    const { container, view, platform } = mountButton(fileTarget, {
      onOpenCodeViewer: vi.fn(),
    });
    openWithKeyboard(chevronButton(container));
    await settle(40);
    expect(document.body.textContent).toContain("复制相对路径");
    expect(document.body.textContent).toContain("复制绝对路径");
    expect(document.body.textContent).not.toContain("在浏览器中打开");
    pickItem(byText(document.body, "复制相对路径"));
    expect(platform.writeClipboardText).toHaveBeenCalledWith("docs/report.md");
    await settle(40);

    openWithKeyboard(chevronButton(container));
    await settle(40);
    pickItem(byText(document.body, "复制绝对路径"));
    expect(platform.writeClipboardText).toHaveBeenLastCalledWith("/ws/docs/report.md");
    await settle(40);
    view.unmount();
  });

  it("无工作区路径时不显示相对路径项，只显示绝对路径", async () => {
    const target: OpenSplitButtonTarget = {
      type: "file",
      path: "/elsewhere/x.pdf",
      title: "x.pdf",
      label: "x.pdf",
    };
    const { container, view } = mountButton(target, { onOpenCodeViewer: vi.fn() });
    openWithKeyboard(chevronButton(container));
    await settle(40);
    expect(document.body.textContent).not.toContain("复制相对路径");
    expect(document.body.textContent).toContain("复制绝对路径");
    view.unmount();
  });

  it("文件在工作区根目录时相对路径为文件名", async () => {
    const rootFile: OpenSplitButtonTarget = {
      type: "file",
      path: "/ws/root.txt",
      title: "root.txt",
      label: "root.txt",
      previewSource: {
        type: "file",
        title: "root.txt",
        path: "/ws/root.txt",
        workspacePath: "/ws",
      },
    };
    const first = mountButton(rootFile, { onOpenCodeViewer: vi.fn() });
    openWithKeyboard(chevronButton(first.container));
    await settle(40);
    pickItem(byText(document.body, "复制相对路径"));
    expect(first.platform.writeClipboardText).toHaveBeenCalledWith("root.txt");
    await settle(30);
    first.view.unmount();
  });

  it("另存为读取原始字节后才交给浏览器保存", async () => {
    const stat = vi.fn(async (_input: { path: string }) => ({
      type: "file" as const,
      size: 3,
      mtimeMs: 100,
    }));
    const readFileRange = vi.fn(async (_input: { path: string; offset: number; length: number }) =>
      Uint8Array.of(10, 20, 30),
    );
    const saveFile = vi.fn<IPlatformService["saveFile"]>(async () => ({ success: true }));
    const target = {
      type: "file",
      path: "/ws/docs/data.txt",
      title: "数据",
      label: "下载数据",
    } satisfies OpenSplitButtonTarget;
    const { container, view } = mountButton(target, {
      servicesExtra: { fileService: { stat, readFileRange } },
      platformOverrides: { saveFile },
    });
    openWithKeyboard(chevronButton(container));
    pickItem(byText(document.body, "另存为"));
    await settle(30);
    expect(stat.mock.calls).toEqual([[{ path: target.path }], [{ path: target.path }]]);
    expect(readFileRange).toHaveBeenCalledWith({ path: target.path, offset: 0, length: 3 });
    const request = saveFile.mock.calls[0]?.[0];
    expect(request?.suggestedName).toBe("data.txt");
    expect(request?.data && [...new Uint8Array(request.data)]).toEqual([10, 20, 30]);
    view.unmount();
  });
});

describe("OpenSplitButton hideOpenWithMenu 与 stopPropagation", () => {
  it("可隐藏下拉操作，同时保留主按钮打开网站", () => {
    const onOpenBrowserUrl = vi.fn();
    const { container, view } = mountButton(websiteTarget, {
      onOpenBrowserUrl,
      hideOpenWithMenu: true,
    });
    expect(container.querySelector('[aria-label="选择打开方式"]')).toBeNull();
    click(mainOpenButton(container));
    expect(onOpenBrowserUrl).toHaveBeenCalledExactlyOnceWith(websiteTarget.url);
    view.unmount();
  });

  it("stopPropagation=true 时点击不冒泡到外层容器", () => {
    const outer = vi.fn();
    const onOpenBrowserUrl = vi.fn();
    const platform = makePlatform();
    const services = makeServices({});
    function Wrapper() {
      return (
        <div onClick={outer} onPointerDown={outer} data-testid="outer">
          <OpenSplitButton
            target={websiteTarget}
            onOpenBrowserUrl={onOpenBrowserUrl}
            stopPropagation
          />
        </div>
      );
    }
    const view = render(providers(platform, services, <Wrapper />));
    const main = mainOpenButton(view.container);
    act(() => {
      main.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, cancelable: true }));
    });
    click(main);
    expect(onOpenBrowserUrl).toHaveBeenCalledTimes(1);
    expect(outer).not.toHaveBeenCalled();
    view.unmount();
  });

  it("stopPropagation=false（默认）时点击冒泡到外层", () => {
    const outer = vi.fn();
    const platform = makePlatform();
    const services = makeServices({});
    function Wrapper() {
      return (
        <div onClick={outer} data-testid="outer2">
          <OpenSplitButton target={websiteTarget} onOpenBrowserUrl={vi.fn()} />
        </div>
      );
    }
    const view = render(providers(platform, services, <Wrapper />));
    click(mainOpenButton(view.container));
    expect(outer).toHaveBeenCalled();
    view.unmount();
  });
});

describe("OpenSplitButton renderCard 右键菜单", () => {
  function mountCard(
    target: OpenSplitButtonTarget,
    options: {
      onOpenBrowserUrl?: (url: string) => void;
      onOpenCodeViewer?: (source: CodeViewerSource) => void;
    } = {},
  ) {
    const platform = makePlatform();
    const services = makeServices({
      fileService: { checkFilesExist: vi.fn(async () => []) },
    });
    const seen: Array<{ canPreview: boolean }> = [];
    const view = render(
      providers(
        platform,
        services,
        <OpenSplitButton
          target={target}
          onOpenBrowserUrl={options.onOpenBrowserUrl}
          onOpenCodeViewer={options.onOpenCodeViewer}
          renderCard={(button, actions) => {
            seen.push({ canPreview: actions.canPreview });
            return (
              <div data-testid="card" role="button" tabIndex={0} onClick={actions.handlePreview}>
                卡片主体 {button}
              </div>
            );
          }}
        />,
      ),
    );
    return { view, platform, seen };
  }

  it("renderCard 收到 canPreview 与 handlePreview，主体点击复用主动作", () => {
    const onOpenBrowserUrl = vi.fn();
    const { view, seen } = mountCard(websiteTarget, { onOpenBrowserUrl });
    expect(seen.at(-1)?.canPreview).toBe(true);
    const card = view.container.querySelector('[data-testid="card"]')!;
    click(card);
    expect(onOpenBrowserUrl).toHaveBeenCalledWith("https://example.com/page");
    view.unmount();
  });

  it("无可用回调时 canPreview=false，主体点击不打开", () => {
    const { view, seen } = mountCard(fileTarget, {});
    expect(seen.at(-1)?.canPreview).toBe(false);
    view.unmount();
  });

  it("右键菜单含预览项（canPreview 时可用、否则禁用）与文件动作", async () => {
    const onOpenCodeViewer = vi.fn();
    const first = mountCard(fileTarget, { onOpenCodeViewer });
    const card = first.view.container.querySelector('[data-testid="card"]')!;
    act(() => {
      card.dispatchEvent(
        new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 }),
      );
    });
    await settle(60);
    expect(document.body.textContent).toContain("预览");
    expect(document.body.textContent).toContain("复制绝对路径");
    pickItem(byText(document.body, "预览"));
    expect(onOpenCodeViewer).toHaveBeenCalledTimes(1);
    await settle(40);
    first.view.unmount();

    const second = mountCard(fileTarget, {});
    const card2 = second.view.container.querySelector('[data-testid="card"]')!;
    act(() => {
      card2.dispatchEvent(
        new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 }),
      );
    });
    await settle(60);
    const previewItem = byText(document.body, "预览");
    expect(previewItem.getAttribute("data-disabled")).not.toBeNull();
    second.view.unmount();
  });
});
