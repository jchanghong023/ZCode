import { afterEach, describe, expect, it, vi } from "bun:test";
import {
  reportAppTelemetryEvent,
  toTelemetryUiMode,
} from "../../../packages/ui/src/lib/appTelemetry.js";
import { createSessionCreateReporter } from "../../../packages/ui/src/lib/sessionCreateTelemetry.js";
import {
  buildSessionOpenResultArmsPayload,
  buildSessionOpenStartArmsPayload,
  reportSessionOpenResult,
  reportSessionOpenStart,
  SESSION_OPEN_ARMS_GROUP,
  SESSION_OPEN_EVENT_RESULT,
  SESSION_OPEN_EVENT_START,
} from "../../../packages/ui/src/lib/sessionOpenArmsTelemetry.js";
import {
  getSafeLocalStorage,
  getSafeReadableLocalStorage,
} from "../../../packages/ui/src/lib/browserEnvironment.js";
import { subscribeMobileTextInputViewport } from "../../../packages/ui/src/lib/mobileTextInput.js";
import {
  downloadImagePreview,
  readBoundedImageBlob,
  sanitizeImageSourceForLog,
} from "../../../packages/ui/src/lib/imagePreviewDownload.js";
import { copyPreviewImage } from "../../../packages/ui/src/lib/copyPreviewImage.js";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("app telemetry reporting", () => {
  it("maps interface modes without assuming a default", () => {
    expect(toTelemetryUiMode("office")).toBe("work");
    expect(toTelemetryUiMode("coding")).toBe("code");
    expect(toTelemetryUiMode(undefined)).toBe("unknown");
  });
  it("sends a sanitised payload with renderer context to the platform", async () => {
    const reportTelemetryEvent = vi.fn().mockResolvedValue(undefined);
    await reportAppTelemetryEvent(
      { reportTelemetryEvent },
      {
        elementName: "session_create",
        eventRegion: "app",
        eventType: "result",
        talkId: "s1",
        eventExtraDetail: { create_source: "sidebar", secret_note: "remove-me" },
      },
      "test-scope",
    );
    expect(reportTelemetryEvent).toHaveBeenCalledTimes(1);
    const payload = reportTelemetryEvent.mock.calls[0]![0] as {
      elementName: string;
      talkId?: string;
      eventExtraDetail: Record<string, string>;
      context: unknown;
    };
    expect(payload.elementName).toBe("session_create");
    expect(payload.talkId).toBe("s1");
    expect(payload.context).toBeDefined();
    expect(payload.eventExtraDetail.create_source).toBe("sidebar");
  });
  it("still reports message-completion and agent-step events (debug-logged branch)", async () => {
    const reportTelemetryEvent = vi.fn().mockResolvedValue(undefined);
    for (const elementName of ["message_completion", "agent_step"]) {
      await reportAppTelemetryEvent(
        { reportTelemetryEvent },
        { elementName, eventRegion: "chat", eventType: "result", eventExtraDetail: { k: "v" } },
        "scope",
      );
    }
    expect(reportTelemetryEvent).toHaveBeenCalledTimes(2);
  });
  it("swallows platform rejections and synchronous throws", async () => {
    await expect(
      reportAppTelemetryEvent(
        { reportTelemetryEvent: vi.fn().mockRejectedValue(new Error("ipc down")) },
        { elementName: "x", eventRegion: "app", eventType: "result", eventExtraDetail: {} },
        "scope",
      ),
    ).resolves.toBeUndefined();
    await expect(
      reportAppTelemetryEvent(
        {
          reportTelemetryEvent: vi.fn(() => {
            throw new Error("sync");
          }),
        },
        { elementName: "x", eventRegion: "app", eventType: "result", eventExtraDetail: {} },
        "scope",
      ),
    ).resolves.toBeUndefined();
  });
});

describe("session create reporter dedupe", () => {
  const input = {
    sessionId: "sess-1",
    messageId: "msg-1",
    workspacePath: "/ws",
    source: "sidebar" as never,
    clientKind: "desktop" as never,
  };
  it("reports once per workspace+session and respects identity over path", async () => {
    const reporter = createSessionCreateReporter();
    const platform = { reportTelemetryEvent: vi.fn().mockResolvedValue(undefined) };
    await reporter(platform, input);
    await reporter(platform, input);
    expect(platform.reportTelemetryEvent).toHaveBeenCalledTimes(1);
    const payload = platform.reportTelemetryEvent.mock.calls[0]![0] as {
      elementName: string;
      talkId?: string;
      eventExtraDetail: Record<string, string>;
    };
    expect(payload.elementName).toBe("session_create");
    expect(payload.talkId).toBe("sess-1");
    expect(payload.eventExtraDetail.create_source).toBe("sidebar");
    // same session under a different identity is a different report
    await reporter(platform, { ...input, workspaceIdentity: "other-ws" });
    expect(platform.reportTelemetryEvent).toHaveBeenCalledTimes(2);
    // null platform is a no-op and does not mark the session reported
    const fresh = createSessionCreateReporter();
    await fresh(null, input);
    await fresh(platform, input);
    expect(platform.reportTelemetryEvent).toHaveBeenCalledTimes(3);
  });
});

describe("session open ARMS payloads", () => {
  const identity = {
    sessionOpenId: "o1",
    sessionId: "s1",
    openTrigger: "sidebar" as const,
    openKind: "cold" as const,
    clientMode: "desktop-continuous" as const,
  };
  it("builds start and result payloads with rounded non-negative metrics only", () => {
    expect(buildSessionOpenStartArmsPayload(identity)).toEqual({
      name: SESSION_OPEN_EVENT_START,
      group: SESSION_OPEN_ARMS_GROUP,
      value: 1,
      properties: {
        session_open_id: "o1",
        session_id: "s1",
        open_trigger: "sidebar",
        open_kind: "cold",
        client_mode: "desktop-continuous",
      },
    });
    const result = buildSessionOpenResultArmsPayload({
      ...identity,
      status: "success",
      totalMs: 123.6,
      cliRequestMs: 45.2,
      reactRenderMs: -3,
      persistedMessageCount: Number.NaN,
      snapshotBytes: Number.POSITIVE_INFINITY,
      mcpPendingAtInteractive: true,
    });
    expect(result.name).toBe(SESSION_OPEN_EVENT_RESULT);
    expect(result.value).toBe(124);
    expect(result.properties).toMatchObject({
      status: "success",
      total_ms: 124,
      cli_request_ms: 45,
      mcp_pending_at_interactive: true,
    });
    expect(result.properties?.react_render_ms).toBeUndefined();
    expect(result.properties?.persisted_message_count).toBeUndefined();
    expect(result.properties?.snapshot_bytes).toBeUndefined();
    const failed = buildSessionOpenResultArmsPayload({
      ...identity,
      status: "failed",
      totalMs: -1,
      errorCode: "E_X",
    });
    expect(failed.value).toBe(0);
    expect(failed.properties?.total_ms).toBeUndefined();
    expect(failed.properties?.error_code).toBe("E_X");
  });
  it("emits through the reporter and swallows sync/async reporter failures", async () => {
    const seen: unknown[] = [];
    reportSessionOpenStart(identity, {
      reportArmsCustomEvent: async (p) => {
        seen.push(p);
      },
    });
    reportSessionOpenResult(
      { ...identity, status: "timeout", totalMs: 10 },
      {
        reportArmsCustomEvent: async (p) => {
          seen.push(p);
        },
      },
    );
    await Promise.resolve();
    expect(seen).toHaveLength(2);
    expect(() => reportSessionOpenStart(identity, null)).not.toThrow();
    expect(() => reportSessionOpenStart(identity, undefined)).not.toThrow();
    expect(() =>
      reportSessionOpenStart(identity, {
        reportArmsCustomEvent: () => {
          throw new Error("boom");
        },
      }),
    ).not.toThrow();
    expect(() =>
      reportSessionOpenStart(identity, {
        reportArmsCustomEvent: async () => {
          throw new Error("async boom");
        },
      }),
    ).not.toThrow();
    await vi.waitFor(() => {
      expect(seen).toHaveLength(2);
    });
  });
});

describe("safe storage shape checks", () => {
  it("requires setItem for the writable variant but only getItem for readable", () => {
    vi.stubGlobal("window", { localStorage: { getItem: () => "v" } });
    vi.stubGlobal("localStorage", { getItem: () => "v" });
    expect(getSafeReadableLocalStorage()?.getItem("k")).toBe("v");
    expect(getSafeLocalStorage()).toBeNull();
    const full = { getItem: () => "v", setItem: () => {} };
    vi.stubGlobal("window", { localStorage: full });
    expect(getSafeLocalStorage()).toBe(full);
  });
});

describe("mobile text input viewport subscription", () => {
  function fakeMql(initial: boolean, modern = true) {
    const listeners = new Set<(e: { matches: boolean }) => void>();
    const mql = {
      matches: initial,
      media: "",
      onchange: null,
      addEventListener: modern
        ? (_t: string, fn: (e: { matches: boolean }) => void) => listeners.add(fn)
        : undefined,
      removeEventListener: modern
        ? (_t: string, fn: (e: { matches: boolean }) => void) => listeners.delete(fn)
        : undefined,
      addListener: modern
        ? undefined
        : (fn: (e: { matches: boolean }) => void) => listeners.add(fn),
      removeListener: modern
        ? undefined
        : (fn: (e: { matches: boolean }) => void) => listeners.delete(fn),
      dispatchEvent: () => true,
    };
    return {
      mql,
      listeners,
      fire: (v: boolean) => {
        mql.matches = v;
        for (const fn of listeners) fn({ matches: v });
      },
    };
  }
  it("reports immediately, follows changes and unsubscribes (modern path)", () => {
    const { mql, fire } = fakeMql(true);
    const queried: string[] = [];
    vi.stubGlobal("window", {
      matchMedia: (q: string) => {
        queried.push(q);
        return mql;
      },
    });
    const seen: boolean[] = [];
    const unsub = subscribeMobileTextInputViewport((v) => seen.push(v));
    expect(seen).toEqual([true]);
    expect(queried[0]).toContain("max-width: 767px");
    fire(false);
    expect(seen).toEqual([true, false]);
    unsub();
    fire(true);
    expect(seen).toEqual([true, false]);
  });
  it("falls back to legacy addListener and to false without matchMedia", () => {
    const { mql, fire } = fakeMql(false, false);
    vi.stubGlobal("window", { matchMedia: () => mql });
    const seen: boolean[] = [];
    const unsub = subscribeMobileTextInputViewport((v) => seen.push(v));
    expect(seen).toEqual([false]);
    fire(true);
    expect(seen).toEqual([false, true]);
    unsub();
    vi.stubGlobal("window", {});
    const seen2: boolean[] = [];
    const unsub2 = subscribeMobileTextInputViewport((v) => seen2.push(v));
    expect(seen2).toEqual([false]);
    expect(() => unsub2()).not.toThrow();
  });
});

describe("sanitizeImageSourceForLog", () => {
  it("redacts data urls, credentials, query and hash; marks invalid urls", () => {
    expect(sanitizeImageSourceForLog("data:image/png;base64,AAAA")).toBe("data-url");
    expect(sanitizeImageSourceForLog("https://user:pass@cdn.example/a.png?token=secret#frag")).toBe(
      "https://cdn.example/a.png",
    );
    expect(sanitizeImageSourceForLog("not a url")).toBe("invalid-url");
    expect(sanitizeImageSourceForLog("relative/path.png")).toBe("invalid-url");
  });
});

function fakeFetchResponse(
  opts: {
    status?: number;
    chunks?: Uint8Array[];
    contentType?: string;
    contentLength?: string | null;
  } = {},
) {
  const chunks = opts.chunks ?? [new TextEncoder().encode("img-bytes")];
  let i = 0;
  const reader = {
    read: vi.fn(async () =>
      i < chunks.length ? { done: false, value: chunks[i++]! } : { done: true, value: undefined },
    ),
    cancel: vi.fn(async () => {}),
  };
  return {
    ok: (opts.status ?? 200) < 400,
    headers: {
      get: (name: string) =>
        name === "content-length"
          ? (opts.contentLength ?? null)
          : name === "content-type"
            ? (opts.contentType ?? "image/png")
            : null,
    },
    body: { getReader: () => reader },
    reader,
  };
}

describe("readBoundedImageBlob", () => {
  it("assembles chunked bytes with the response content type", async () => {
    const res = fakeFetchResponse({
      chunks: [new TextEncoder().encode("ab"), new TextEncoder().encode("cd")],
      contentType: "image/webp",
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => res),
    );
    const blob = await readBoundedImageBlob("https://x/a.webp");
    expect(blob.type).toBe("image/webp");
    expect(await blob.text()).toBe("abcd");
  });
  it("fails on http errors, empty bodies and oversized content-length", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => fakeFetchResponse({ status: 404 })),
    );
    await expect(readBoundedImageBlob("https://x/a.png")).rejects.toThrow("download_failed");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => fakeFetchResponse({ chunks: [] })),
    );
    await expect(readBoundedImageBlob("https://x/a.png")).rejects.toThrow("download_failed");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => fakeFetchResponse({ contentLength: String(51 * 1024 * 1024) })),
    );
    await expect(readBoundedImageBlob("https://x/a.png")).rejects.toThrow("file_too_large");
  });
});

describe("downloadImagePreview", () => {
  it("throws download_failed without a source", async () => {
    await expect(downloadImagePreview({ alt: "x" })).rejects.toThrow("download_failed");
  });
  it("delegates http downloads to saveFile, honouring cancel and failure", async () => {
    const ok = vi.fn(async () => ({ canceled: false, success: true }));
    await expect(
      downloadImagePreview(
        { alt: "pic", src: "https://cdn.example/img/photo.jpeg?x=1" },
        ok as never,
      ),
    ).resolves.toEqual({ kind: "started" });
    expect(ok).toHaveBeenCalledWith({
      sourceUrl: "https://cdn.example/img/photo.jpeg?x=1",
      suggestedName: "pic.jpeg",
    });
    const canceled = vi.fn(async () => ({ canceled: true, success: false }));
    await expect(
      downloadImagePreview({ alt: "p", src: "https://x/a.png" }, canceled as never),
    ).resolves.toEqual({ kind: "canceled" });
    const failed = vi.fn(async () => ({ canceled: false, success: false, error: "disk full" }));
    await expect(
      downloadImagePreview({ alt: "p", src: "https://x/a.png" }, failed as never),
    ).rejects.toThrow("disk full");
    const failedNoMsg = vi.fn(async () => ({ canceled: false, success: false }));
    await expect(
      downloadImagePreview({ alt: "p", src: "https://x/a.png" }, failedNoMsg as never),
    ).rejects.toThrow("save_failed");
  });
  it("saves fetched bytes with a mime-compatible extension when saveFile handles non-http sources", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => fakeFetchResponse({ contentType: "image/jpeg" })),
    );
    const calls: Array<{ suggestedName?: string; data?: ArrayBuffer }> = [];
    const saveFile = vi.fn(async (arg: { suggestedName?: string; data?: ArrayBuffer }) => {
      calls.push(arg);
      return { canceled: false, success: true };
    });
    await expect(
      downloadImagePreview(
        { alt: "shot", filename: "shot.png", src: "data:image/png;base64,x" },
        saveFile as never,
      ),
    ).resolves.toEqual({ kind: "started" });
    expect(calls[0]?.suggestedName).toBe("shot.jpg");
    expect(calls[0]?.data).toBeInstanceOf(ArrayBuffer);
  });
  it("falls back to a native browser download for http sources when fetch fails and no saveFile", async () => {
    const link = { href: "", download: "", click: vi.fn(), remove: vi.fn() };
    vi.stubGlobal("document", { createElement: () => link, body: { appendChild: vi.fn() } });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("network down");
      }),
    );
    await expect(downloadImagePreview({ alt: "p", src: "https://x/a.png" })).resolves.toEqual({
      kind: "started",
    });
    expect(link.href).toBe("https://x/a.png");
    expect(link.click).toHaveBeenCalled();
    // oversized responses must NOT fall back to the native download
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => fakeFetchResponse({ contentLength: String(60 * 1024 * 1024) })),
    );
    await expect(downloadImagePreview({ alt: "p", src: "https://x/a.png" })).rejects.toThrow(
      "file_too_large",
    );
  });
  it("downloads via object url + anchor when blob reading succeeds without saveFile", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => fakeFetchResponse({ contentType: "image/png" })),
    );
    const createObjectURL = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:dl");
    const revokeObjectURL = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    const link = { href: "", download: "", click: vi.fn(), remove: vi.fn() };
    vi.stubGlobal("document", { createElement: () => link, body: { appendChild: vi.fn() } });
    await expect(
      downloadImagePreview({ alt: "my pic", filename: "a/b:c?.png", src: "https://x/a.png" }),
    ).resolves.toEqual({ kind: "started" });
    expect(createObjectURL).toHaveBeenCalled();
    expect(link.href).toBe("blob:dl");
    expect(link.download).toBe("a-b-c-.png");
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:dl");
  });
});

describe("copyPreviewImage guards", () => {
  it("rejects when the clipboard API is unavailable", async () => {
    vi.stubGlobal("navigator", {});
    await expect(
      copyPreviewImage({ complete: true, naturalWidth: 1, naturalHeight: 1 } as HTMLImageElement),
    ).rejects.toThrow("Image clipboard is unavailable");
  });
  it("rejects images that are not loaded yet", async () => {
    vi.stubGlobal("navigator", { clipboard: { write: vi.fn(async () => {}) } });
    vi.stubGlobal("ClipboardItem", class {});
    await expect(
      copyPreviewImage({ complete: false, naturalWidth: 0, naturalHeight: 0 } as HTMLImageElement),
    ).rejects.toThrow("Preview image is not loaded");
  });
  it("copies a same-origin loaded image through canvas PNG encoding", async () => {
    const written: Array<{ items: Record<string, Promise<Blob>> }> = [];
    class StubClipboardItem {
      constructor(readonly items: Record<string, Promise<Blob>>) {}
    }
    const drawImage = vi.fn();
    const canvas = {
      width: 0,
      height: 0,
      getContext: () => ({ drawImage }),
      toBlob: (cb: (b: Blob | null) => void, type?: string) => {
        expect(type).toBe("image/png");
        cb(new Blob(["png"], { type: "image/png" }));
      },
    };
    vi.stubGlobal("navigator", {
      clipboard: {
        write: vi.fn(async (items: Array<{ items: Record<string, Promise<Blob>> }>) => {
          written.push(items[0]!);
        }),
      },
    });
    vi.stubGlobal("ClipboardItem", StubClipboardItem);
    vi.stubGlobal("window", {
      location: { href: "https://app.local/page", origin: "https://app.local" },
    });
    vi.stubGlobal("document", { createElement: (tag: string) => (tag === "canvas" ? canvas : {}) });
    const image = {
      complete: true,
      naturalWidth: 8,
      naturalHeight: 6,
      currentSrc: "https://app.local/a.png",
      src: "https://app.local/a.png",
    } as HTMLImageElement;
    await copyPreviewImage(image);
    expect(written).toHaveLength(1);
    const blob = await written[0]!.items["image/png"]!;
    expect(blob.type).toBe("image/png");
    expect(canvas.width).toBe(8);
    expect(canvas.height).toBe(6);
    expect(drawImage).toHaveBeenCalled();
  });
  it("copies a cross-origin image via bounded fetch and a decoded stand-in image", async () => {
    const written: Array<{ items: Record<string, Promise<Blob>> }> = [];
    class StubClipboardItem {
      constructor(readonly items: Record<string, Promise<Blob>>) {}
    }
    class StubImage {
      naturalWidth = 4;
      naturalHeight = 3;
      src = "";
      async decode() {}
    }
    vi.stubGlobal("Image", StubImage);
    const createObjectURL = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:copy");
    const revokeObjectURL = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    const drawImage = vi.fn();
    const canvas = {
      width: 0,
      height: 0,
      getContext: () => ({ drawImage }),
      toBlob: (cb: (b: Blob | null) => void) => cb(new Blob(["png"], { type: "image/png" })),
    };
    vi.stubGlobal("navigator", {
      clipboard: {
        write: vi.fn(async (items: Array<{ items: Record<string, Promise<Blob>> }>) => {
          written.push(items[0]!);
        }),
      },
    });
    vi.stubGlobal("ClipboardItem", StubClipboardItem);
    vi.stubGlobal("window", {
      location: { href: "https://app.local/page", origin: "https://app.local" },
    });
    vi.stubGlobal("document", { createElement: (tag: string) => (tag === "canvas" ? canvas : {}) });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => fakeFetchResponse({ contentType: "image/png" })),
    );
    const image = {
      complete: true,
      naturalWidth: 900,
      naturalHeight: 900,
      currentSrc: "https://cdn.example/a.png",
      src: "https://cdn.example/a.png",
    } as HTMLImageElement;
    await copyPreviewImage(image);
    const blob = await written[0]!.items["image/png"]!;
    expect(blob.type).toBe("image/png");
    // canvas uses the fetched stand-in image dimensions, not the tainted original
    expect(canvas.width).toBe(4);
    expect(canvas.height).toBe(3);
    expect(createObjectURL).toHaveBeenCalled();
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:copy");
  });
  it("rejects oversized canvases before encoding", async () => {
    vi.stubGlobal("navigator", {
      clipboard: {
        write: (items: Array<{ items: Record<string, Promise<Blob>> }>) =>
          items[0]!.items["image/png"]!,
      },
    });
    class StubClipboardItem {
      constructor(readonly items: Record<string, Promise<Blob>>) {}
    }
    vi.stubGlobal("ClipboardItem", StubClipboardItem);
    vi.stubGlobal("window", {
      location: { href: "https://app.local/page", origin: "https://app.local" },
    });
    vi.stubGlobal("document", {
      createElement: () => ({
        width: 0,
        height: 0,
        getContext: () => ({ drawImage: () => {} }),
        toBlob: (cb: (b: Blob | null) => void) => cb(null),
      }),
    });
    const huge = {
      complete: true,
      naturalWidth: 6000,
      naturalHeight: 6000,
      currentSrc: "https://app.local/big.png",
      src: "https://app.local/big.png",
    } as HTMLImageElement;
    await expect(copyPreviewImage(huge)).rejects.toThrow("Image exceeds clipboard canvas limit");
  });
});
