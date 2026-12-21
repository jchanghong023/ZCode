import {
  ZCODE_VERSION,
  sanitizeTelemetryEventRequest,
  telemetryEventRequestSchema,
  type TelemetryEventRequest,
  type IPlatformService,
} from "@zcode/shared";
import { writeClipboardText } from "#src/platform/writeClipboardText.js";
import { saveBrowserFile } from "#src/platform/saveBrowserFile.js";

function openExternalUrl(url: string): void {
  let parsed: URL;
  try {
    parsed = new URL(url, window.location.href);
  } catch {
    return;
  }
  // 只允许可安全交给系统浏览器的新页面；javascript:/data: 等伪协议必须拒绝。
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return;
  }
  window.open(parsed.href, "_blank", "noopener,noreferrer");
}

async function downloadPublishedFile(id: string): Promise<void> {
  // 附件和 HTTP 错误都交给独立标签处理：不缓冲文件，也不替换当前聊天页。
  const tab = window.open(`/api/v1/chat/files/${encodeURIComponent(id)}`, "_blank");
  if (!tab) throw new Error("download_open_failed");
  tab.opener = null;
}

function publishedFilePreviewUrl(id: string): string {
  return `/api/v1/chat/files/${encodeURIComponent(id)}/preview`;
}

async function reportBrowserTelemetryEvent(
  event: TelemetryEventRequest,
  credentials: RequestCredentials = "same-origin",
): Promise<void> {
  const payload = sanitizeTelemetryEventRequest(telemetryEventRequestSchema.parse(event));
  const response = await fetch("/api/v1/telemetry/events", {
    method: "POST",
    credentials,
    headers: { "Content-Type": "application/json" },
    redirect: "error",
    body: JSON.stringify(payload),
  });
  // 202 仅表示接收边界已接纳，不代表第三方上传；错误不能被本地派发伪装成成功。
  if (response.status !== 202) throw new Error("遥测事件未被接收，请稍后重试。");
}

type WebConnectionSurface = "aireq" | "discussion" | "chat";
type WebConnectionDiagnostic =
  | { phase: "startup"; status: "failed" }
  | { phase: "initial" | "reconnect"; status: "failed" | "denied" }
  | { phase: "close"; status: "abnormal"; closeCode: number | "other" };

const lastConnectionDiagnostic = new Map<string, number>();
const safeVersion = /^\d{1,6}\.\d{1,6}\.\d{1,6}(?:-(?:dev|alpha|beta|rc)(?:\.\d{1,6})?)?$/;
const opaqueUuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
const opaqueClientId = /^(?:client-)?[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;

export function reportWebConnectionDiagnostic(
  surface: WebConnectionSurface,
  identity: { clientId: string; pageId?: string },
  diagnostic: WebConnectionDiagnostic,
): void {
  const pageId = identity.pageId && opaqueUuid.test(identity.pageId) ? identity.pageId : undefined;
  const clientId = opaqueClientId.test(identity.clientId) ? identity.clientId : undefined;
  if (!pageId && !clientId) return;
  const key = `${surface}:${diagnostic.phase}`;
  const now = Date.now();
  if (now - (lastConnectionDiagnostic.get(key) ?? -Infinity) < 10_000) return;
  lastConnectionDiagnostic.set(key, now);
  void reportBrowserTelemetryEvent({
    kind: "arms",
    payload: {
      name: "web_connection_diagnostic",
      group: "web",
      properties: {
        ...diagnostic,
        surface,
        pageId,
        clientId,
        version: safeVersion.test(ZCODE_VERSION) ? ZCODE_VERSION : undefined,
      },
    },
  }, "omit").catch(() => {
    // 同源不可达时不能影响启动或重连，也不为遥测额外重试。
  });
}

export function abnormalWebCloseCode(code: number): number | "other" | undefined {
  if (code === 1000 || code === 1001 || code === 4003) return;
  return Number.isInteger(code) && code >= 1002 && code <= 1015 ? code : "other";
}

export function createWebPlatform(): IPlatformService {
  return {
    saveFile: saveBrowserFile,
    downloadPublishedFile,
    publishedFilePreviewUrl,
    writeClipboardText,
    changeInterfaceZoom: (command) => {
      const root = document.documentElement;
      // 浏览器版没有桌面缩放命令；CSS zoom 同时缩放布局和控件，不能用改字号代替。
      const percent = Math.round((Number(root.style.zoom) || 1) * 100);
      const next = command === "reset" ? 100 : percent + (command === "in" ? 10 : -10);
      const factor = Math.max(50, Math.min(200, next)) / 100;
      root.style.zoom = String(factor);
      // dvh/vw 不随 CSS zoom 缩小；派生尺寸补偿避免放大后 footer 被挤出视口。
      root.style.setProperty("--interface-zoom", String(factor));
    },
    openExternal: openExternalUrl,
    reportTelemetryEvent: (payload) => reportBrowserTelemetryEvent({ kind: "ui", payload }),
    reportArmsCustomEvent: (payload) => reportBrowserTelemetryEvent({ kind: "arms", payload }),
  };
}
