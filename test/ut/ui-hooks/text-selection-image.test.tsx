// @vitest-environment jsdom
import { act, useRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "bun:test";
import { render } from "../support/render.js";
import { useTextSelection } from "../../../packages/ui/src/hooks/useTextSelection.js";
import { useImageFilePreview } from "../../../packages/ui/src/hooks/useImageFilePreview.js";
import { ServiceProvider } from "../../../packages/ui/src/hooks/useServices.js";
import { makeServices, settle } from "./harness.js";

interface SelectionShape {
  state: string | null;
  close: () => void;
}

describe("useTextSelection", () => {
  let rafCallbacks: Map<number, FrameRequestCallback>;
  let rafId = 0;

  beforeEach(() => {
    rafCallbacks = new Map();
    vi.stubGlobal(
      "requestAnimationFrame",
      vi.fn((callback: FrameRequestCallback) => {
        rafId += 1;
        rafCallbacks.set(rafId, callback);
        return rafId;
      }),
    );
    vi.stubGlobal(
      "cancelAnimationFrame",
      vi.fn((id: number) => {
        rafCallbacks.delete(id);
      }),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  function runFrame(): void {
    const callbacks = [...rafCallbacks.values()];
    rafCallbacks.clear();
    act(() => {
      for (const callback of callbacks) callback(0);
    });
  }

  interface ProbeOptions {
    enabled?: boolean;
    inspect: () => string | null;
    scopeKey?: unknown;
    observeSelectionChange?: boolean;
  }

  function mountSelection(options: ProbeOptions) {
    const holder: { current: SelectionShape | null } = { current: null };
    function Probe() {
      const rootRef = useRef<HTMLDivElement | null>(null);
      holder.current = useTextSelection<string>({
        rootRef,
        enabled: options.enabled ?? true,
        inspect: options.inspect,
        scopeKey: options.scopeKey ?? "scope-1",
        observeSelectionChange: options.observeSelectionChange ?? false,
      });
      return <div ref={rootRef} data-testid="sel-root" />;
    }
    const view = render(<Probe />);
    const root = view.container.querySelector<HTMLElement>('[data-testid="sel-root"]');
    if (!root) throw new Error("root 不存在");
    return { view, holder, root };
  }

  function mouseUpThrough(root: HTMLElement): void {
    act(() => {
      root.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    });
  }

  it("mouseup 后下一帧读 inspect 结果，回调为空时状态为 null", () => {
    let value: string | null = "选中文本A";
    const { holder, root } = mountSelection({ inspect: () => value });
    expect(holder.current?.state).toBeNull();
    mouseUpThrough(root);
    expect(holder.current?.state).toBeNull();
    runFrame();
    expect(holder.current?.state).toBe("选中文本A");
    value = null;
    mouseUpThrough(root);
    runFrame();
    expect(holder.current?.state).toBeNull();
  });

  it("close() 立即清空且取消已排队的帧", () => {
    const { holder, root } = mountSelection({ inspect: () => "X" });
    mouseUpThrough(root);
    runFrame();
    expect(holder.current?.state).toBe("X");
    act(() => holder.current?.close());
    expect(holder.current?.state).toBeNull();
    // close 后再排队 mouseup、close 取消，帧执行也应无结果。
    mouseUpThrough(root);
    act(() => holder.current?.close());
    runFrame();
    expect(holder.current?.state).toBeNull();
  });

  it("Escape 键关闭选区，普通键只重新 inspect", () => {
    const { holder, root } = mountSelection({ inspect: () => "SEL" });
    mouseUpThrough(root);
    runFrame();
    expect(holder.current?.state).toBe("SEL");
    act(() => {
      document.dispatchEvent(new KeyboardEvent("keyup", { key: "a", bubbles: true }));
    });
    runFrame();
    expect(holder.current?.state).toBe("SEL");
    act(() => {
      document.dispatchEvent(new KeyboardEvent("keyup", { key: "Escape", bubbles: true }));
    });
    expect(holder.current?.state).toBeNull();
  });

  it("折叠选区变化时关闭，非折叠且 observeSelectionChange 时重新 inspect", () => {
    // jsdom getSelection 返回的选区 isCollapsed 为 true（默认）。
    const first = mountSelection({ inspect: () => "SEL", observeSelectionChange: true });
    mouseUpThrough(first.root);
    runFrame();
    expect(first.holder.current?.state).toBe("SEL");
    act(() => {
      document.dispatchEvent(new Event("selectionchange"));
    });
    expect(first.holder.current?.state).toBeNull();
    first.view.unmount();

    // 非折叠选区 + observe 时走 schedule。
    const getSelection = vi.fn(() => ({ isCollapsed: false }) as unknown as Selection);
    vi.stubGlobal("getSelection", getSelection);
    const second = mountSelection({ inspect: () => "OBS", observeSelectionChange: true });
    act(() => {
      document.dispatchEvent(new Event("selectionchange"));
    });
    runFrame();
    expect(second.holder.current?.state).toBe("OBS");
    second.view.unmount();

    // observeSelectionChange=false 时 selectionchange 不触发 inspect。
    const inspect = vi.fn(() => "NOOBS");
    const third = mountSelection({ inspect, observeSelectionChange: false });
    act(() => {
      document.dispatchEvent(new Event("selectionchange"));
    });
    runFrame();
    expect(inspect).not.toHaveBeenCalled();
    expect(third.holder.current?.state).toBeNull();
    third.view.unmount();
  });

  it("滚动与窗口 resize 都关闭选区", () => {
    const { holder, root, view } = mountSelection({ inspect: () => "S" });
    mouseUpThrough(root);
    runFrame();
    expect(holder.current?.state).toBe("S");
    act(() => {
      root.dispatchEvent(new Event("scroll", { bubbles: true }));
    });
    expect(holder.current?.state).toBeNull();
    mouseUpThrough(root);
    runFrame();
    expect(holder.current?.state).toBe("S");
    act(() => {
      window.dispatchEvent(new Event("resize"));
    });
    expect(holder.current?.state).toBeNull();
    view.unmount();
  });

  it("touch end 也调度 inspect", () => {
    const inspect = vi.fn(() => "TOUCH");
    const { holder, root } = mountSelection({ inspect });
    act(() => {
      root.dispatchEvent(new TouchEvent("touchend", { bubbles: true }));
    });
    runFrame();
    expect(inspect).toHaveBeenCalled();
    expect(holder.current?.state).toBe("TOUCH");
  });

  it("enabled=false 时即使触发事件也不 inspect，且旧状态被清", () => {
    const inspect = vi.fn(() => "E");
    const { holder, root } = mountSelection({ inspect, enabled: false });
    mouseUpThrough(root);
    runFrame();
    expect(inspect).not.toHaveBeenCalled();
    expect(holder.current?.state).toBeNull();
  });

  it("scopeKey 变化后旧选区不泄漏到新 scope（渲染期即返回 null）", () => {
    let scope: unknown = "task-1";
    const holder: { current: SelectionShape | null } = { current: null };
    const stableInspect = () => "OLD";
    function Probe() {
      const rootRef = useRef<HTMLDivElement | null>(null);
      holder.current = useTextSelection<string>({
        rootRef,
        enabled: true,
        inspect: stableInspect,
        scopeKey: scope,
      });
      return <div ref={rootRef} data-testid="sel-root-2" />;
    }
    const view = render(<Probe />);
    const root = view.container.querySelector<HTMLElement>('[data-testid="sel-root-2"]')!;
    mouseUpThrough(root);
    runFrame();
    expect(holder.current?.state).toBe("OLD");
    scope = "task-2";
    view.rerender(<Probe />);
    expect(holder.current?.state).toBeNull();
    // 新 scope 下重新触发可再次得到结果（effect 已重订阅且 inspect 仍被新闭包调用）。
    mouseUpThrough(root);
    runFrame();
    expect(holder.current?.state).toBe("OLD");
    view.unmount();
  });

  it("卸载后事件不再触发 inspect", () => {
    const inspect = vi.fn(() => "U");
    const { root, view } = mountSelection({ inspect });
    view.unmount();
    act(() => {
      root.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    });
    runFrame();
    expect(inspect).not.toHaveBeenCalled();
  });
});

interface ImagePreviewShape {
  available: boolean;
  state: { key: string; loading: boolean; error: boolean; src?: string } | null;
  open: () => Promise<void>;
  close: () => void;
}

describe("useImageFilePreview", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  function mountPreview(
    href: string,
    context:
      | { workspacePath: string; workspaceIdentity?: string; workspaceRemoteSessionId?: string }
      | undefined,
    readMediaPreview: (arg: { path: string }) => Promise<{ mediaType: string; dataBase64: string }>,
    withServices = true,
  ) {
    const services = makeServices({ fileService: { readMediaPreview } });
    const holder: { current: ImagePreviewShape | null } = { current: null };
    function Probe() {
      holder.current = useImageFilePreview(href, context);
      return null;
    }
    const node = withServices ? <Probe /> : <Probe />;
    const wrapped = withServices ? (
      <ServiceProvider services={services}>{node}</ServiceProvider>
    ) : (
      node
    );
    const view = render(wrapped);
    return { view, holder };
  }

  it("相对图片路径在工作区下解析正确，open 成功发布 data URI", async () => {
    const readMediaPreview = vi.fn(async ({ path }: { path: string }) => {
      expect(path).toBe("/ws/assets/cat.png");
      return { mediaType: "image/png", dataBase64: "QUJD" };
    });
    const { holder, view } = mountPreview(
      "./assets/cat.png",
      { workspacePath: "/ws" },
      readMediaPreview,
    );
    expect(holder.current?.available).toBe(true);
    expect(holder.current?.state).toBeNull();
    await act(async () => {
      await holder.current?.open();
    });
    expect(readMediaPreview).toHaveBeenCalledTimes(1);
    expect(holder.current?.state?.loading).toBe(false);
    expect(holder.current?.state?.error).toBe(false);
    expect(holder.current?.state?.src).toBe("data:image/png;base64,QUJD");
    view.unmount();
  });

  it("无目录段的裸文件名按工作区相对目标解析", async () => {
    const calls: string[] = [];
    const readMediaPreview = vi.fn(async ({ path }: { path: string }) => {
      calls.push(path);
      return { mediaType: "image/jpeg", dataBase64: "AA==" };
    });
    const { holder, view } = mountPreview("dog.jpg", { workspacePath: "/ws" }, readMediaPreview);
    expect(holder.current?.available).toBe(true);
    await act(async () => {
      await holder.current?.open();
    });
    expect(calls).toEqual(["/ws/dog.jpg"]);
    view.unmount();
  });

  it("绝对路径不被工作区根相对启发式改写", async () => {
    const calls: string[] = [];
    const readMediaPreview = vi.fn(async ({ path }: { path: string }) => {
      calls.push(path);
      return { mediaType: "image/png", dataBase64: "AA==" };
    });
    const { holder, view } = mountPreview(
      "/data/a.png",
      { workspacePath: "/ws" },
      readMediaPreview,
    );
    await act(async () => {
      await holder.current?.open();
    });
    expect(calls).toEqual(["/data/a.png"]);
    view.unmount();
  });

  it("非图片路径不可用，open 不调用文件服务", async () => {
    const readMediaPreview = vi.fn(async () => ({ mediaType: "image/png", dataBase64: "AA==" }));
    const { holder, view } = mountPreview(
      "./notes/readme.md",
      { workspacePath: "/ws" },
      readMediaPreview,
    );
    expect(holder.current?.available).toBe(false);
    await act(async () => {
      await holder.current?.open();
    });
    expect(readMediaPreview).not.toHaveBeenCalled();
    expect(holder.current?.state).toBeNull();
    view.unmount();
  });

  it("没有 workspacePath 上下文时不可用", async () => {
    const readMediaPreview = vi.fn(async () => ({ mediaType: "image/png", dataBase64: "AA==" }));
    const { holder, view } = mountPreview("./a.png", undefined, readMediaPreview);
    expect(holder.current?.available).toBe(false);
    await act(async () => {
      await holder.current?.open();
    });
    expect(readMediaPreview).not.toHaveBeenCalled();
    view.unmount();
  });

  it("没有 services 时不可用（useOptionalServices 为 null）", async () => {
    const readMediaPreview = vi.fn(async () => ({ mediaType: "image/png", dataBase64: "AA==" }));
    const { holder, view } = mountPreview(
      "./a.png",
      { workspacePath: "/ws" },
      readMediaPreview,
      false,
    );
    expect(holder.current?.available).toBe(false);
    await act(async () => {
      await holder.current?.open();
    });
    expect(readMediaPreview).not.toHaveBeenCalled();
    view.unmount();
  });

  it("读取失败发布 error 状态、loading 关闭且不带 src", async () => {
    const readMediaPreview = vi.fn(async () => {
      throw new Error("host gone");
    });
    const { holder, view } = mountPreview("./a.png", { workspacePath: "/ws" }, readMediaPreview);
    await act(async () => {
      await holder.current?.open();
    });
    expect(holder.current?.state?.error).toBe(true);
    expect(holder.current?.state?.loading).toBe(false);
    expect(holder.current?.state?.src).toBeUndefined();
    view.unmount();
  });

  it("返回非 image mediaType 视为错误", async () => {
    const readMediaPreview = vi.fn(async () => ({
      mediaType: "application/pdf",
      dataBase64: "AA==",
    }));
    const { holder, view } = mountPreview("./a.png", { workspacePath: "/ws" }, readMediaPreview);
    await act(async () => {
      await holder.current?.open();
    });
    expect(holder.current?.state?.error).toBe(true);
    expect(holder.current?.state?.src).toBeUndefined();
    view.unmount();
  });

  it("pending 期间重复 open 只发一次请求", async () => {
    const deferred = Promise.withResolvers<{ mediaType: string; dataBase64: string }>();
    const readMediaPreview = vi.fn(() => deferred.promise);
    const { holder, view } = mountPreview("./a.png", { workspacePath: "/ws" }, readMediaPreview);
    let first!: Promise<void>;
    act(() => {
      first = holder.current!.open();
    });
    expect(holder.current?.state?.loading).toBe(true);
    await act(async () => {
      await holder.current?.open();
    });
    expect(readMediaPreview).toHaveBeenCalledTimes(1);
    await act(async () => {
      deferred.resolve({ mediaType: "image/png", dataBase64: "Wg==" });
      await first;
    });
    expect(holder.current?.state?.src).toBe("data:image/png;base64,Wg==");
    view.unmount();
  });

  it("close() 后状态清空，进行中的请求结果不回填", async () => {
    const deferred = Promise.withResolvers<{ mediaType: string; dataBase64: string }>();
    const readMediaPreview = vi.fn(() => deferred.promise);
    const { holder, view } = mountPreview("./a.png", { workspacePath: "/ws" }, readMediaPreview);
    let pending!: Promise<void>;
    act(() => {
      pending = holder.current!.open();
    });
    act(() => holder.current?.close());
    expect(holder.current?.state).toBeNull();
    await act(async () => {
      deferred.resolve({ mediaType: "image/png", dataBase64: "Wg==" });
      await pending;
    });
    expect(holder.current?.state).toBeNull();
    view.unmount();
  });

  it("href 切换后旧结果不显示到新目标（key 隔离）", async () => {
    const readMediaPreview = vi.fn(async ({ path }: { path: string }) => ({
      mediaType: path.endsWith(".gif") ? "image/gif" : "image/png",
      dataBase64: "AA==",
    }));
    const services = makeServices({ fileService: { readMediaPreview } });
    const holder: { current: ImagePreviewShape | null } = { current: null };
    function Probe({ href }: { href: string }) {
      holder.current = useImageFilePreview(href, { workspacePath: "/ws" });
      return null;
    }
    const view = render(
      <ServiceProvider services={services}>
        <Probe href="./one.png" />
      </ServiceProvider>,
    );
    await act(async () => {
      await holder.current?.open();
    });
    expect(holder.current?.state?.src).toBe("data:image/png;base64,AA==");
    view.rerender(
      <ServiceProvider services={services}>
        <Probe href="./two.gif" />
      </ServiceProvider>,
    );
    expect(holder.current?.state).toBeNull();
    await act(async () => {
      await holder.current?.open();
    });
    expect(holder.current?.state?.src).toBe("data:image/gif;base64,AA==");
    view.unmount();
  });

  it("workspaceIdentity 变化使旧预览失效（同 path 不同工作区不复用）", async () => {
    const readMediaPreview = vi.fn(async () => ({ mediaType: "image/png", dataBase64: "AA==" }));
    const services = makeServices({ fileService: { readMediaPreview } });
    const holder: { current: ImagePreviewShape | null } = { current: null };
    function Probe({ identity }: { identity: string }) {
      holder.current = useImageFilePreview("./a.png", {
        workspacePath: "/ws",
        workspaceIdentity: identity,
      });
      return null;
    }
    const view = render(
      <ServiceProvider services={services}>
        <Probe identity="remote-A" />
      </ServiceProvider>,
    );
    await act(async () => {
      await holder.current?.open();
    });
    expect(holder.current?.state?.src).toBeDefined();
    view.rerender(
      <ServiceProvider services={services}>
        <Probe identity="remote-B" />
      </ServiceProvider>,
    );
    expect(holder.current?.state).toBeNull();
    view.unmount();
  });

  it("行号后缀的图片链接仍解析到图片本体", async () => {
    const calls: string[] = [];
    const readMediaPreview = vi.fn(async ({ path }: { path: string }) => {
      calls.push(path);
      return { mediaType: "image/png", dataBase64: "AA==" };
    });
    const { holder, view } = mountPreview("./a.png:12", { workspacePath: "/ws" }, readMediaPreview);
    // parseMarkdownFileLinkTarget 剥离 :12 行号后缀后再按图片路径解析。
    expect(holder.current?.available).toBe(true);
    await act(async () => {
      await holder.current?.open();
    });
    expect(calls).toEqual(["/ws/a.png"]);
    view.unmount();
  });

  it("非法/空 href 不可用且不误读工作区文件", async () => {
    const readMediaPreview = vi.fn(async () => ({ mediaType: "image/png", dataBase64: "AA==" }));
    for (const href of ["", "https://example.com/a.png", "./a.txt"]) {
      const { holder, view } = mountPreview(href, { workspacePath: "/ws" }, readMediaPreview);
      expect(holder.current?.available).toBe(false);
      await act(async () => {
        await holder.current?.open();
      });
      view.unmount();
    }
    expect(readMediaPreview).not.toHaveBeenCalled();
  });

  it("卸载时进行中的请求不回填也不报错", async () => {
    const deferred = Promise.withResolvers<{ mediaType: string; dataBase64: string }>();
    const readMediaPreview = vi.fn(() => deferred.promise);
    const { holder, view } = mountPreview("./a.png", { workspacePath: "/ws" }, readMediaPreview);
    let pending!: Promise<void>;
    act(() => {
      pending = holder.current!.open();
    });
    view.unmount();
    await act(async () => {
      deferred.resolve({ mediaType: "image/png", dataBase64: "AA==" });
      await pending;
    });
    await settle();
    expect(readMediaPreview).toHaveBeenCalledTimes(1);
  });
});
