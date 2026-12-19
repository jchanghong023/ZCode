// @vitest-environment jsdom
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { render } from "../support/render.js";
import {
  PlatformProvider,
  useOptionalPlatform,
  usePlatform,
} from "../../../packages/ui/src/hooks/usePlatform.js";
import {
  ServiceProvider,
  useComposerClientNamespace,
  useOptionalServices,
  useServices,
} from "../../../packages/ui/src/hooks/useServices.js";
import { useFileContextActions } from "../../../packages/ui/src/hooks/useFileContextActions.js";
import { useToolPresentationHostCapabilities } from "../../../packages/ui/src/hooks/useToolPresentationHostCapabilities.js";
import { ZCodeIntlProvider } from "../../../packages/ui/src/i18n/IntlProvider.js";
import { makePlatform, makeServices, settle, type FakePlatform } from "./harness.js";
import type { ToolPresentationCapabilities } from "../../../packages/ui/src/ToolCallBlocks/presentationCapabilities.js";

interface FileContextActionsShape {
  copyPath: (target: {
    path: string;
    relativePath?: string;
    deleted?: boolean;
    kind?: "file" | "directory";
  }) => Promise<void>;
  copyAbsolutePath: (target: { path: string }) => Promise<void>;
  copyRelativePath: (target: {
    path: string;
    relativePath?: string;
    deleted?: boolean;
    kind?: "file" | "directory";
  }) => Promise<void>;
}

interface MarkedServices {
  marker: string;
}

afterEach(() => {
  vi.restoreAllMocks();
  // 不清 document.body：toast 用独立根挂在 body 上，清掉 DOM 会让其 React 树脱离文档。
});

describe("useServices / useOptionalServices", () => {
  it("Provider 内返回注入的 accessor 本体，Provider 外 useServices 抛错、optional 返回 null", () => {
    const services = makeServices({ marker: "svc-1" });
    let seen: unknown;
    let optionalSeen: unknown;
    function Probe() {
      seen = useServices();
      optionalSeen = useOptionalServices();
      return null;
    }
    render(
      <ServiceProvider services={services}>
        <Probe />
      </ServiceProvider>,
    );
    expect(seen).toBe(services);
    expect(optionalSeen).toBe(services);

    const originalError = console.error;
    console.error = () => {};
    function Bare() {
      useServices();
      return null;
    }
    let optionalBare: unknown = "unset";
    function BareOptional() {
      optionalBare = useOptionalServices();
      return null;
    }
    try {
      expect(() => render(<Bare />)).toThrow("useServices 必须在 ServiceProvider 内使用");
      render(<BareOptional />);
      expect(optionalBare).toBeNull();
    } finally {
      console.error = originalError;
    }
  });

  it("内层 Provider 替换 services，卸载内层后外层值恢复可见", () => {
    const outer = makeServices({ marker: "outer" });
    const inner = makeServices({ marker: "inner" });
    const seen: string[] = [];
    function Probe() {
      const marked = useServices() as unknown as MarkedServices;
      seen.push(marked.marker);
      return null;
    }
    const view = render(
      <ServiceProvider services={outer}>
        <Probe />
      </ServiceProvider>,
    );
    expect(seen).toEqual(["outer"]);
    view.rerender(
      <ServiceProvider services={outer}>
        <ServiceProvider services={inner}>
          <Probe />
        </ServiceProvider>
      </ServiceProvider>,
    );
    expect(seen.at(-1)).toBe("inner");
    view.rerender(
      <ServiceProvider services={outer}>
        <Probe />
      </ServiceProvider>,
    );
    expect(seen.at(-1)).toBe("outer");
  });
});

describe("useComposerClientNamespace", () => {
  it("默认 desktop；显式值注入；内层省略时继承外层，内层显式时覆盖", () => {
    const services = makeServices({});
    const values: string[] = [];
    function Probe() {
      values.push(useComposerClientNamespace());
      return null;
    }
    render(
      <ServiceProvider services={services}>
        <Probe />
      </ServiceProvider>,
    );
    expect(values).toEqual(["desktop"]);

    values.length = 0;
    render(
      <ServiceProvider services={services} composerClientNamespace="phone-a">
        <Probe />
        <ServiceProvider services={services}>
          <Probe />
        </ServiceProvider>
        <ServiceProvider services={services} composerClientNamespace="phone-b">
          <Probe />
        </ServiceProvider>
      </ServiceProvider>,
    );
    expect(values).toEqual(["phone-a", "phone-a", "phone-b"]);
  });

  it("没有 Provider 时回落到 desktop 默认命名空间", () => {
    let value = "";
    function Probe() {
      value = useComposerClientNamespace();
      return null;
    }
    render(<Probe />);
    expect(value).toBe("desktop");
  });
});

describe("usePlatform / useOptionalPlatform", () => {
  it("Provider 内返回注入平台；外层抛错而 optional 为 null", () => {
    const platform = makePlatform();
    let seen: unknown;
    let optionalSeen: unknown;
    function Probe() {
      seen = usePlatform();
      optionalSeen = useOptionalPlatform();
      return null;
    }
    render(
      <PlatformProvider platform={platform}>
        <Probe />
      </PlatformProvider>,
    );
    expect(seen).toBe(platform);
    expect(optionalSeen).toBe(platform);

    const originalError = console.error;
    console.error = () => {};
    let bareOptional: unknown = "unset";
    function Bare() {
      usePlatform();
      return null;
    }
    function BareOptional() {
      bareOptional = useOptionalPlatform();
      return null;
    }
    try {
      expect(() => render(<Bare />)).toThrow("usePlatform 必须在 PlatformProvider 内使用");
      render(<BareOptional />);
      expect(bareOptional).toBeNull();
    } finally {
      console.error = originalError;
    }
  });

  it("内层 PlatformProvider 替换平台值", () => {
    const outer = makePlatform();
    const inner = makePlatform();
    const seen: unknown[] = [];
    function Probe() {
      seen.push(usePlatform());
      return null;
    }
    const view = render(
      <PlatformProvider platform={outer}>
        <Probe />
      </PlatformProvider>,
    );
    expect(seen).toEqual([outer]);
    view.rerender(
      <PlatformProvider platform={outer}>
        <PlatformProvider platform={inner}>
          <Probe />
        </PlatformProvider>
      </PlatformProvider>,
    );
    expect(seen.at(-1)).toBe(inner);
  });
});

describe("useFileContextActions", () => {
  function mountActions(platform: FakePlatform) {
    const services = makeServices({});
    const binding: { actions?: FileContextActionsShape } = {};
    function Probe() {
      binding.actions = useFileContextActions();
      return null;
    }
    render(
      <ZCodeIntlProvider>
        <PlatformProvider platform={platform}>
          <ServiceProvider services={services}>
            <Probe />
          </ServiceProvider>
        </PlatformProvider>
      </ZCodeIntlProvider>,
    );
    if (!binding.actions) throw new Error("文件操作未初始化");
    return binding.actions;
  }

  it("copyPath / copyAbsolutePath 都写绝对路径并提示已复制，copyRelativePath 优先相对路径", async () => {
    const platform = makePlatform();
    const actions = mountActions(platform);
    await act(async () => {
      await actions.copyPath({ path: "/ws/src/a.ts" });
    });
    await act(async () => {
      await actions.copyAbsolutePath({ path: "/ws/src/b.ts" });
    });
    await act(async () => {
      await actions.copyRelativePath({ path: "/ws/src/c.ts", relativePath: "src/c.ts" });
    });
    expect(platform.writeClipboardText.mock.calls).toEqual([
      ["/ws/src/a.ts"],
      ["/ws/src/b.ts"],
      ["src/c.ts"],
    ]);
    await settle(20);
    expect(document.body.textContent).toContain("已复制");
  });

  it("相对路径缺失时回落到绝对路径；目录与已删标记不影响复制目标", async () => {
    const platform = makePlatform();
    const actions = mountActions(platform);
    await act(async () => {
      await actions.copyRelativePath({ path: "/ws/docs", kind: "directory", deleted: true });
    });
    expect(platform.writeClipboardText).toHaveBeenCalledWith("/ws/docs");
  });

  it("剪贴板拒绝时不报告成功，改为警告提示", async () => {
    const platform = makePlatform({
      writeClipboardText: vi.fn(async () => {
        throw new Error("denied");
      }),
    });
    const actions = mountActions(platform);
    await act(async () => {
      await actions.copyAbsolutePath({ path: "/ws/x.png" });
    });
    expect(platform.writeClipboardText).toHaveBeenCalledWith("/ws/x.png");
    await settle(80);
    const warning = document.body.querySelector('[role="alert"]');
    expect(warning?.textContent).toContain("复制失败，请重试。");
  });

  it("同一动作连续调用每次都真实写入（不缓存不去重）", async () => {
    const platform = makePlatform();
    const actions = mountActions(platform);
    await act(async () => {
      await actions.copyPath({ path: "/same" });
      await actions.copyPath({ path: "/same" });
    });
    expect(platform.writeClipboardText).toHaveBeenCalledTimes(2);
  });
});

describe("useToolPresentationHostCapabilities", () => {
  it("无 services 时能力为空对象（readMediaPreview 未定义）", () => {
    let caps: unknown;
    function Probe() {
      caps = useToolPresentationHostCapabilities();
      return null;
    }
    render(<Probe />);
    expect(caps).toEqual({});
  });

  it("有 services 时 readMediaPreview 转发到 fileService 且只传 path", async () => {
    const readMediaPreview = vi.fn(async ({ path }: { path: string }) => ({
      mediaType: "image/png",
      dataBase64: Buffer.from(path).toString("base64"),
    }));
    const services = makeServices({ fileService: { readMediaPreview } });
    const binding: { capabilities?: ToolPresentationCapabilities } = {};
    function Probe() {
      binding.capabilities = useToolPresentationHostCapabilities();
      return null;
    }
    render(
      <ServiceProvider services={services}>
        <Probe />
      </ServiceProvider>,
    );
    const readPreview = binding.capabilities?.readMediaPreview;
    if (!readPreview) throw new Error("宿主未提供媒体预览能力");
    const result = await readPreview("/ws/a.png");
    expect(readMediaPreview).toHaveBeenCalledWith({ path: "/ws/a.png" });
    expect(result.mediaType).toBe("image/png");
  });

  it("services 引用不变时 capabilities 引用稳定，换 services 后转发到新服务", async () => {
    const first = vi.fn(async () => ({ mediaType: "image/jpeg", dataBase64: "QQ==" }));
    const second = vi.fn(async () => ({ mediaType: "image/gif", dataBase64: "Qg==" }));
    const svc1 = makeServices({ fileService: { readMediaPreview: first } });
    const svc2 = makeServices({ fileService: { readMediaPreview: second } });
    const seen: ToolPresentationCapabilities[] = [];
    function Probe() {
      seen.push(useToolPresentationHostCapabilities());
      return null;
    }
    const view = render(
      <ServiceProvider services={svc1}>
        <Probe />
      </ServiceProvider>,
    );
    view.rerender(
      <ServiceProvider services={svc1}>
        <Probe />
      </ServiceProvider>,
    );
    expect(seen.at(-1)).toBe(seen.at(-2));
    const before = seen.at(-1)!;
    view.rerender(
      <ServiceProvider services={svc2}>
        <Probe />
      </ServiceProvider>,
    );
    expect(seen.at(-1)).not.toBe(before);
    await seen.at(-1)!.readMediaPreview!("/x.png");
    expect(second).toHaveBeenCalledWith({ path: "/x.png" });
    expect(first).not.toHaveBeenCalled();
  });
});
