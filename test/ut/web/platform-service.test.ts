// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "bun:test";
import {
  abnormalWebCloseCode,
  createWebPlatform,
  reportWebConnectionDiagnostic,
} from "../../../packages/web/src/platform/index.js";

const validPageId = "123e4567-e89b-42d3-a456-426614174000";
const validClientId = "123e4567-e89b-42d3-a456-426614174001";

let openSpy: ReturnType<typeof vi.fn>;
let fakeTab: { opener: unknown } | null;
const originalFetch = globalThis.fetch;
const originalOpen = window.open;

function stubOpen(result: { opener: unknown } | null): void {
  fakeTab = result;
  openSpy = vi.fn(() => fakeTab);
  Object.defineProperty(window, "open", { value: openSpy, configurable: true, writable: true });
}

function stubFetch(status: number): ReturnType<typeof vi.fn> {
  const fetchSpy = vi.fn(async (_url: string, _init?: RequestInit) => {
    return { status } as Response;
  });
  globalThis.fetch = fetchSpy as unknown as typeof fetch;
  return fetchSpy;
}

beforeEach(() => {
  document.documentElement.removeAttribute("style");
  stubOpen({ opener: { name: "original" } });
});

afterEach(() => {
  vi.useRealTimers();
  globalThis.fetch = originalFetch;
  Object.defineProperty(window, "open", {
    value: originalOpen,
    configurable: true,
    writable: true,
  });
  document.documentElement.removeAttribute("style");
  vi.restoreAllMocks();
});

describe("createWebPlatform 外链", () => {
  it("只以新标签打开 http/https，并隔离 opener", () => {
    const platform = createWebPlatform();
    platform.openExternal("https://example.test/a?b=1#frag");
    expect(openSpy).toHaveBeenCalledWith(
      "https://example.test/a?b=1#frag",
      "_blank",
      "noopener,noreferrer",
    );

    openSpy.mockClear();
    platform.openExternal("/relative/path");
    expect(openSpy).toHaveBeenCalledWith(
      new URL("/relative/path", window.location.href).href,
      "_blank",
      "noopener,noreferrer",
    );
  });

  it.each([
    "javascript:alert(1)",
    "data:text/html,<script>1</script>",
    "file:///etc/passwd",
    "blob:https://example.test/id",
    "ws://example.test/socket",
    "ftp://example.test/file",
  ])("拒绝协议 %s", (url) => {
    createWebPlatform().openExternal(url);
    expect(openSpy).not.toHaveBeenCalled();
  });

  it("无法解析的 URL 被吞掉而不抛错", () => {
    expect(() => createWebPlatform().openExternal("http://[invalid")).not.toThrow();
    expect(openSpy).not.toHaveBeenCalled();
  });
});

describe("createWebPlatform 下载已发布文件", () => {
  it("以编码后的标识在新标签打开并清空 opener", async () => {
    const platform = createWebPlatform();
    await platform.downloadPublishedFile("a/b?c=d&e");

    expect(openSpy).toHaveBeenCalledWith("/api/v1/chat/files/a%2Fb%3Fc%3Dd%26e", "_blank");
    expect(fakeTab?.opener).toBeNull();
  });

  it("浏览器拒绝开标签时 reject 为 download_open_failed", async () => {
    stubOpen(null);
    await expect(createWebPlatform().downloadPublishedFile("id-1")).rejects.toThrow(
      "download_open_failed",
    );
  });

  it("为图片预览提供编码后的同源地址", () => {
    expect(createWebPlatform().publishedFilePreviewUrl?.("a/b?c=d&e")).toBe(
      "/api/v1/chat/files/a%2Fb%3Fc%3Dd%26e/preview",
    );
  });
});

describe("createWebPlatform 界面缩放", () => {
  it("每步调整 10%，复位恢复 100%，并同步 --interface-zoom", () => {
    const platform = createWebPlatform();
    const root = document.documentElement;

    platform.changeInterfaceZoom("in");
    expect(root.style.zoom).toBe("1.1");
    expect(root.style.getPropertyValue("--interface-zoom")).toBe("1.1");

    platform.changeInterfaceZoom("in");
    expect(root.style.zoom).toBe("1.2");

    platform.changeInterfaceZoom("out");
    expect(root.style.zoom).toBe("1.1");

    platform.changeInterfaceZoom("reset");
    expect(root.style.zoom).toBe("1");
    expect(root.style.getPropertyValue("--interface-zoom")).toBe("1");
  });

  it("在 50% 到 200% 之间钳制，且按当前百分比取整后增减", () => {
    const platform = createWebPlatform();
    const root = document.documentElement;

    root.style.zoom = "2";
    platform.changeInterfaceZoom("in");
    expect(root.style.zoom).toBe("2");

    root.style.zoom = "0.55";
    platform.changeInterfaceZoom("out");
    expect(root.style.zoom).toBe("0.5");
    platform.changeInterfaceZoom("out");
    expect(root.style.zoom).toBe("0.5");

    root.style.zoom = "1.15";
    platform.changeInterfaceZoom("in");
    expect(root.style.zoom).toBe("1.25");
    expect(root.style.fontSize).toBe("");
  });
});

describe("createWebPlatform 遥测上报", () => {
  const uiPayload = {
    elementName: "button",
    eventRegion: "chat",
    eventType: "click",
    eventExtraDetail: { token: "should-not-leak", mode: "chat" },
    context: {
      clientTimezone: "Asia/Shanghai",
      clientLanguage: "zh-CN",
      screenResolution: "1920x1080",
    },
  };

  it("202 才算接纳成功，凭据策略与内容类型符合同源接收契约", async () => {
    const fetchSpy = stubFetch(202);
    const platform = createWebPlatform();

    await platform.reportTelemetryEvent(uiPayload);

    const [url, init] = fetchSpy.mock.calls[0]!;
    expect(url).toBe("/api/v1/telemetry/events");
    expect(init?.method).toBe("POST");
    expect(init?.credentials).toBe("same-origin");
    expect(init?.redirect).toBe("error");
    expect(init?.headers).toEqual({ "Content-Type": "application/json" });
    const body = JSON.parse(String(init?.body)) as {
      kind: string;
      payload: { eventExtraDetail: Record<string, string> };
    };
    expect(body.kind).toBe("ui");
    expect(body.payload.eventExtraDetail.token).toBe("[redacted]");
    expect(body.payload.eventExtraDetail.mode).toBe("chat");
  });

  it.each([200, 204, 500])("非 202 状态 %s 明确 reject，不伪报成功", async (status) => {
    stubFetch(status);
    await expect(createWebPlatform().reportTelemetryEvent(uiPayload)).rejects.toThrow(
      "遥测事件未被接收，请稍后重试。",
    );
  });

  it("ARMS 事件以 arms 信封发送", async () => {
    const fetchSpy = stubFetch(202);
    await createWebPlatform().reportArmsCustomEvent({ name: "evt", group: "web" });
    const body = JSON.parse(String(fetchSpy.mock.calls[0]?.[1]?.body)) as { kind: string };
    expect(body.kind).toBe("arms");
  });

  it("结构不合契约的载荷在发请求前被拒绝", async () => {
    const fetchSpy = stubFetch(202);
    const bad = { elementName: 42 } as unknown as Parameters<
      ReturnType<typeof createWebPlatform>["reportTelemetryEvent"]
    >[0];
    await expect(createWebPlatform().reportTelemetryEvent(bad)).rejects.toThrow();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("网络失败原样传播", async () => {
    globalThis.fetch = (async () => {
      throw new Error("offline");
    }) as unknown as typeof fetch;
    await expect(createWebPlatform().reportTelemetryEvent(uiPayload)).rejects.toThrow("offline");
  });
});

describe("abnormalWebCloseCode", () => {
  it.each([1000, 1001, 4003])("正常关闭码 %s 不上报", (code) => {
    expect(abnormalWebCloseCode(code)).toBeUndefined();
  });

  it.each([1002, 1006, 1011, 1015])("异常区间关闭码 %s 原样上报", (code) => {
    expect(abnormalWebCloseCode(code)).toBe(code);
  });

  it.each([0, 999, 1016, 4000, -1, 1002.5, Number.NaN])("区间外关闭码 %s 归一为 other", (code) => {
    expect(abnormalWebCloseCode(code)).toBe("other");
  });
});

describe("reportWebConnectionDiagnostic", () => {
  it("有效身份生成 omit 凭据的诊断事件，网络失败不影响调用方", async () => {
    vi.useFakeTimers();
    const fetchSpy = vi.fn(async (_url: string, _init?: RequestInit) => {
      throw new Error("unreachable");
    });
    globalThis.fetch = fetchSpy as unknown as typeof fetch;

    expect(() =>
      reportWebConnectionDiagnostic(
        "aireq",
        { clientId: validClientId, pageId: validPageId },
        { phase: "initial", status: "failed" },
      ),
    ).not.toThrow();
    await vi.waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(1));

    const init = fetchSpy.mock.calls[0]?.[1];
    expect(init?.credentials).toBe("omit");
    const body = JSON.parse(String(init?.body)) as {
      kind: string;
      payload: { name: string; group: string; properties: Record<string, unknown> };
    };
    expect(body).toMatchObject({
      kind: "arms",
      payload: { name: "web_connection_diagnostic", group: "web" },
    });
    expect(body.payload.properties).toMatchObject({
      phase: "initial",
      status: "failed",
      surface: "aireq",
      pageId: validPageId,
      clientId: validClientId,
    });
  });

  it("同一 surface+phase 在 10 秒窗口内只报一次，窗口后可再报；不同 phase 不互相节流", async () => {
    vi.useFakeTimers();
    const fetchSpy = stubFetch(202);
    const identity = { clientId: validClientId, pageId: validPageId };

    reportWebConnectionDiagnostic("discussion", identity, { phase: "initial", status: "failed" });
    reportWebConnectionDiagnostic("discussion", identity, { phase: "initial", status: "denied" });
    reportWebConnectionDiagnostic("discussion", identity, { phase: "reconnect", status: "failed" });
    expect(fetchSpy).toHaveBeenCalledTimes(2);

    await vi.advanceTimersByTimeAsync(9_999);
    reportWebConnectionDiagnostic("discussion", identity, { phase: "initial", status: "failed" });
    expect(fetchSpy).toHaveBeenCalledTimes(2);

    await vi.advanceTimersByTimeAsync(1);
    reportWebConnectionDiagnostic("discussion", identity, { phase: "initial", status: "failed" });
    expect(fetchSpy).toHaveBeenCalledTimes(3);
  });

  it("页与客户端标识都不合法时完全不发请求；仅客户端合法（可带 client- 前缀）时丢弃页标识", async () => {
    vi.useFakeTimers();
    const fetchSpy = stubFetch(202);

    reportWebConnectionDiagnostic(
      "aireq",
      { clientId: "not-a-uuid", pageId: "also-not-a-uuid" },
      { phase: "startup", status: "failed" },
    );
    expect(fetchSpy).not.toHaveBeenCalled();

    reportWebConnectionDiagnostic(
      "aireq",
      { clientId: `client-${validClientId}`, pageId: "bad-page" },
      { phase: "startup", status: "failed" },
    );
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const body = JSON.parse(String(fetchSpy.mock.calls[0]?.[1]?.body)) as {
      payload: { properties: Record<string, unknown> };
    };
    expect(body.payload.properties.clientId).toBe(`client-${validClientId}`);
    expect(body.payload.properties.pageId).toBeUndefined();
  });

  it("仅页标识合法时保留页标识并丢弃客户端标识", async () => {
    vi.useFakeTimers();
    const fetchSpy = stubFetch(202);

    reportWebConnectionDiagnostic(
      "aireq",
      { clientId: "bogus", pageId: validPageId },
      { phase: "close", status: "abnormal", closeCode: 1006 },
    );

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const body = JSON.parse(String(fetchSpy.mock.calls[0]?.[1]?.body)) as {
      payload: { properties: Record<string, unknown> };
    };
    expect(body.payload.properties).toMatchObject({ pageId: validPageId, closeCode: 1006 });
    expect(body.payload.properties.clientId).toBeUndefined();
  });
});
