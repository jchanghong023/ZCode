// Web 应用运行在用户自己的浏览器里，版本不受我们控制。
// ZCT-2118215639243444224：Chrome 109 没有 Array.prototype.toSorted，Hook 详情组件渲染时抛
// TypeError，区域错误边界显示“这块界面出了点问题”。打包器不会补齐运行时 API，
// 这里只补产物实际用到、且高于构建语法基线的 API；core-js 会先检测原生实现，不覆盖新版浏览器。
// 必须放在最前面：ES module 按 import 顺序求值，其他模块执行前 API 需已就绪。
import "core-js/stable/array/to-sorted";
import "core-js/stable/array/to-reversed";
import "core-js/stable/object/group-by";
import {
  abnormalWebCloseCode,
  createWebPlatform,
  reportWebConnectionDiagnostic,
} from "#src/platform/index.js";
import { createRoot } from "react-dom/client";
import type { ReactNode } from "react";
import { getV4ClientId, logger } from "@zcode/ui";
import "./styles.css";
import { connectFreeDiscussion, connectViaWebSocket } from "@zcode/client/aireq";
import { FreeDiscussion } from "./chat/FreeDiscussion.js";
import { initializeChatConnection, observeAgentConnection } from "./chat/useAgentConnection.js";
import { createUuid } from "@zcode/shared";

import { EmployeeEntry, createEmployeeEntry, type EmployeeEntryConnection } from "./auth/index.js";
import { AIReqApplication as AIReqWebApplication } from "@zcode/ui/aireq";

// 连接与原生命令共用稳定 ID；每次页面加载才生成新的快照标识。
const webClientId = getV4ClientId();
const pageId = createUuid();
const webIdentity = { clientId: webClientId, pageId };

const { root, employeeEntry } = (() => {
  try {
    return {
      root: createRoot(document.getElementById("root")!),
      employeeEntry: createEmployeeEntry(),
    };
  } catch (error) {
    reportWebConnectionDiagnostic("aireq", webIdentity, { phase: "startup", status: "failed" });
    throw error;
  }
})();
const platform = createWebPlatform();
// 页面只注册一次；登录／重连和 footer 重挂载不能叠加快捷键或执行两次缩放。
window.addEventListener("keydown", (event) => {
  const apple = /Mac|iPhone|iPad|iPod/i.test(navigator.platform);
  const primary = apple ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
  if (!primary || event.altKey || event.defaultPrevented) return;
  const command =
    event.key === "+" || event.key === "="
      ? "in"
      : event.key === "-"
        ? "out"
        : event.key === "0"
          ? "reset"
          : null;
  if (!command) return;
  event.preventDefault();
  platform.changeInterfaceZoom(command);
});
let stopConnection: (() => void) | null = null;
let entryGeneration = 0;
let application: ReactNode = null;
let connectionNotice: ReactNode = null;
let entryConnection: EmployeeEntryConnection | null = null;

/** 工作台对象定位参数，与 UI 的 readObjectLink/requirementObjectLink 共用同一组键。 */
const WORKBENCH_LOCATION_KEYS = [
  "aireqProject",
  "aireqRelease",
  "aireqIr",
  "aireqSr",
  "aireqAgent",
] as const;

/** 读取工作台历史槽 aiReqBackendId 记录的原账号；非工作台槽或无法解析时返回 null。 */
function workbenchSlotAccount(state: unknown): string | null {
  if (
    typeof state !== "object" ||
    state === null ||
    !("aiReqBackendId" in state) ||
    typeof state.aiReqBackendId !== "string"
  )
    return null;
  try {
    const scope: unknown = JSON.parse(state.aiReqBackendId);
    return Array.isArray(scope) && typeof scope[2] === "string" ? scope[2] : null;
  } catch {
    return null;
  }
}

/**
 * 修复原因：工作台在需求详情或讨论页把对象定位写进地址栏，并记录 aiReqBackendId。
 * 同源其他标签换号、退出后浏览器后退到旧历史槽、或入口登录其他账号时，旧地址会被
 * 当成主动打开的分享链接。按历史槽内账号与当前账号核对，异账号的旧槽清除对象参数；
 * 同账号刷新及未登录主动打开的分享链接（无工作台历史槽）保持原样。
 */
function clearStaleWorkbenchLocation(employeeNumber: string | null): void {
  const state: unknown = window.history.state;
  const slotAccount = workbenchSlotAccount(state);
  if (slotAccount === null) return;
  if (employeeNumber !== null && slotAccount === employeeNumber) return;
  const url = new URL(window.location.href);
  let changed = false;
  for (const key of WORKBENCH_LOCATION_KEYS) {
    if (!url.searchParams.has(key)) continue;
    url.searchParams.delete(key);
    changed = true;
  }
  if (changed) window.history.replaceState(state, "", url);
}

function renderEntry(): void {
  root.render(
    <div className="flex h-dvh flex-col">
      <EmployeeEntry owner={employeeEntry} connection={entryConnection}>
        <div className="flex min-h-0 flex-1 flex-col">{application}</div>
        {connectionNotice}
      </EmployeeEntry>
    </div>,
  );
}

function renderWebEntryConnection(connection: EmployeeEntryConnection): void {
  entryConnection = connection;
  document.title = connection.status === "failed" ? "AIReq · 连接失败" : "AIReq · 正在连接";
  renderEntry();
}

/** 断线重建 accessor 的退避序列（毫秒）；用尽后停留在显式断线屏。 */
const WEB_RECONNECT_DELAYS_MS = [500, 1000, 2000, 4000, 8000, 15000, 30000];

function renderWebDisconnected(message: string, onRetry?: () => void): void {
  document.title = "AIReq · 连接中断";
  connectionNotice = (
    <div
      role="alert"
      className="fixed bottom-4 right-4 z-50 rounded-lg border border-border bg-popover p-4 text-ui-base text-foreground shadow-lg"
    >
      <p>连接中断：{message}</p>
      {onRetry ? (
        <button className="mt-2 underline" type="button" onClick={onRetry}>
          重新连接
        </button>
      ) : (
        <p>正在重新连接…</p>
      )}
    </div>
  );
  renderEntry();
}

function resolveDefaultWsOrigin(): string {
  return `${window.location.protocol === "https:" ? "wss:" : "ws:"}//${window.location.host}`;
}

async function resolveWebBootstrap(): Promise<URL> {
  return new URL("/ws", resolveDefaultWsOrigin());
}

async function probeAdmissionDenied(url: URL, lifetime: AbortSignal): Promise<boolean> {
  if (lifetime.aborted) return false;
  url.protocol = url.protocol === "wss:" ? "https:" : "http:";
  // 准入探测是尽力而为。旧浏览器缺少 AbortSignal.any/timeout 时也必须能回到重试。
  const probe = new AbortController();
  const cancel = () => probe.abort();
  const timer = setTimeout(cancel, 2000);
  lifetime.addEventListener("abort", cancel, { once: true });
  try {
    const response = await fetch(url, { cache: "no-store", signal: probe.signal });
    return response.status === 403 && (await response.json())?.error?.code === "NOT_ALLOWLISTED";
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
    lifetime.removeEventListener("abort", cancel);
  }
}

async function bootstrapWebApp(generation: number, employeeNumber: string) {
  const isCurrentEntry = () =>
    generation === entryGeneration && employeeEntry.employeeNumber === employeeNumber;
  if (!isCurrentEntry()) return;
  renderWebEntryConnection({ status: "connecting" });
  let wsEndpoint: URL;
  try {
    wsEndpoint = await resolveWebBootstrap();
  } catch {
    if (isCurrentEntry()) {
      reportWebConnectionDiagnostic("aireq", webIdentity, { phase: "startup", status: "failed" });
      renderWebEntryConnection({
        status: "failed",
        message: "暂时无法准备工作台连接，请重新连接。",
        retry: () => void bootstrapWebApp(generation, employeeNumber),
      });
    }
    return;
  }
  if (!isCurrentEntry()) return;

  // 修复原因：断线只替换 accessor 并重读，不卸载未发送草稿与业务工作区。
  let currentServices: Awaited<ReturnType<typeof connectViaWebSocket>> | undefined;

  const connectDiscussion = observeAgentConnection(pageId, async ({
    clientId, signal, onClose,
  }) => {
    const url = new URL(wsEndpoint);
    url.searchParams.set("employeeId", employeeNumber);
    url.searchParams.set("clientId", clientId);
    url.searchParams.set("pageId", pageId);
    return initializeChatConnection(
      clientId,
      await connectFreeDiscussion(url.toString(), { signal, onClose }),
    );
  });

  const renderApp = (connected: boolean) => {
    if (!currentServices) return;
    connectionNotice = null;
    application = (
      <AIReqWebApplication
        key={employeeNumber}
        services={currentServices}
        freeDiscussion={(active, newSessionKey, theme) => (
          <FreeDiscussion
            clientId={webClientId}
            theme={theme}
            active={active}
            newSessionKey={newSessionKey}
            connect={connectDiscussion}
            employeeId={employeeNumber}
          />
        )}
        platform={platform}
        clientId={webClientId}
        connected={connected}
        employeeAvatarUrlTemplate={__AIREQ_EMPLOYEE_AVATAR_URL_TEMPLATE__}
        operator={{
          employeeNumber,
          leave: () => employeeEntry.leave(),
        }}
      />
    );
  };

  // 修复原因（P0-1）：原实现 onClose 传空函数，断线后 UI 无感知、请求永久挂起。
  // 现在断线进入显式 disconnected 状态，按退避重建 accessor；ChannelClient 已保证
  // 旧连接上的 pending 请求全部 fail-closed，这里只负责生命周期与可见状态。
  let reconnectAttempt = 0;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let connecting = false;
  let closed = false;
  let activeSocket: WebSocket | null = null;
  let attemptGeneration = 0;
  let disposed = false;
  const connectionLifetime = new AbortController();
  const closeActiveSocket = () => {
    activeSocket?.close();
    activeSocket = null;
  };
  stopConnection = () => {
    disposed = true;
    attemptGeneration += 1;
    if (reconnectTimer !== null) clearTimeout(reconnectTimer);
    reconnectTimer = null;
    // 切换工号也可以发生在 open 之前，旧 socket 尚未成为 activeSocket。
    connectionLifetime.abort();
    activeSocket = null;
    window.removeEventListener("online", handleOnline);
  };

  const scheduleReconnect = () => {
    if (disposed || !isCurrentEntry() || reconnectTimer !== null || connecting) {
      return;
    }
    renderApp(false);
    if (reconnectAttempt >= WEB_RECONNECT_DELAYS_MS.length) {
      renderWebDisconnected("服务暂时不可用，请检查网络后重试。", () => {
        reconnectAttempt = 0;
        void connect();
      });
      return;
    }
    const delay = WEB_RECONNECT_DELAYS_MS[reconnectAttempt];
    reconnectAttempt += 1;
    renderWebDisconnected("网络或服务暂时不可用。");
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      void connect();
    }, delay);
  };

  const denyAdmission = () => {
    currentServices = undefined;
    application = null;
    connectionNotice = null;
    renderWebEntryConnection({
      status: "failed",
      admissionDenied: true,
      message: "当前账号未加入系统白名单，请联系管理员，或在此输入其他账号。",
      retry: () => void connect(),
    });
  };

  const connect = async (): Promise<void> => {
    if (disposed || !isCurrentEntry() || connecting || activeSocket !== null) {
      return;
    }
    connecting = true;
    if (!currentServices && entryConnection?.status === "failed") {
      renderWebEntryConnection({ status: "connecting" });
    }
    const attempt = ++attemptGeneration;
    const phase = currentServices ? "reconnect" : "initial";
    let retry = false;
    let attemptClosed = false;
    let admissionDenied = false;
    const nativeUrl = new URL(wsEndpoint);
    nativeUrl.searchParams.set("employeeId", employeeNumber);
    nativeUrl.searchParams.set("clientId", webClientId);
    nativeUrl.searchParams.set("pageId", pageId);
    try {
      const services = await connectViaWebSocket(nativeUrl.toString(), {
        signal: connectionLifetime.signal,
        onOpenSocket: (ws) => {
          if (disposed || attempt !== attemptGeneration || !isCurrentEntry()) {
            ws.close();
            return;
          }
          activeSocket = ws;
        },
        onClose: (event) => {
          // 只处理当前活跃 socket 的关闭；被替换的旧 socket 迟到事件不再触发重连。
          if (disposed || attempt !== attemptGeneration || !isCurrentEntry()) {
            return;
          }
          attemptClosed = true;
          activeSocket = null;
          closed = true;
          if (event.code === 4003) {
            admissionDenied = true;
            if (!connecting) denyAdmission();
            return;
          }
          // 原因：刷新时的正常关闭/端点离开不是传输异常；保留生命周期日志、断线提示与重连。
          const closeCode = abnormalWebCloseCode(event.code);
          if (closeCode === undefined) logger.info("[web] RPC transport closed");
          if (!connecting) {
            if (closeCode !== undefined) {
              reportWebConnectionDiagnostic("aireq", webIdentity, {
                phase: "close", status: "abnormal", closeCode,
              });
            }
            scheduleReconnect();
          }
        },
      });
      if (disposed || attempt !== attemptGeneration || !isCurrentEntry()) return;
      if (attemptClosed) {
        // 握手完成前关闭也属于连接失败，首次进入应回到入口恢复动作。
        throw new Error("The connection closed before the workbench was ready.");
      }
      closed = false;
      reconnectAttempt = 0;
      currentServices = services;
      entryConnection = null;
      document.title = "AIReq · 需求管理";
      renderApp(true);
      renderEntry();
    } catch {
      if (disposed || attempt !== attemptGeneration || !isCurrentEntry()) return;
      // 本轮失败即撤销关闭事件资格，异步 close 到达时不能再启动第二条恢复路径。
      attemptGeneration += 1;
      closeActiveSocket();
      closed = true;
      // 浏览器不公开升级失败的 HTTP 状态，从同一个入口读取白名单拒绝原因。
      if (!admissionDenied)
        admissionDenied = await probeAdmissionDenied(nativeUrl, connectionLifetime.signal);
      if (disposed || !isCurrentEntry()) return;
      reportWebConnectionDiagnostic("aireq", webIdentity, {
        phase,
        status: admissionDenied ? "denied" : "failed",
      });
      if (admissionDenied) {
        denyAdmission();
        return;
      }
      if (!currentServices) {
        renderWebEntryConnection({
          status: "failed",
          message: "暂时无法连接工作台。请检查网络后重新连接。",
          retry: () => void connect(),
        });
      } else {
        retry = true;
      }
    } finally {
      connecting = false;
      // Bug 原因：connecting 尚为 true 时安排重试会被准入守卫丢弃。
      // 必须先释放本轮连接资格，再安排唯一 timer；旧 attempt 的关闭回调不能污染下一轮。
      if (retry || (attemptClosed && currentServices)) scheduleReconnect();
    }
  };

  function handleOnline() {
    if (entryConnection?.status === "failed" && entryConnection.admissionDenied) return;
    if (!disposed && closed && reconnectTimer === null && !connecting) {
      reconnectAttempt = 0;
      void connect();
    }
  }
  window.addEventListener("online", handleOnline);

  await connect();
}

function handleEntryChange() {
  const employeeNumber = employeeEntry.employeeNumber;
  entryGeneration += 1;
  stopConnection?.();
  stopConnection = null;
  application = null;
  connectionNotice = null;
  entryConnection = null;
  // 旧身份结束、切换或从旧历史槽登录时，不把其他账号的对象定位当成分享链接。
  clearStaleWorkbenchLocation(employeeNumber);
  if (employeeNumber) {
    void bootstrapWebApp(entryGeneration, employeeNumber);
  } else {
    document.title = "AIReq · 工号入口";
    renderEntry();
  }
}
employeeEntry.subscribe(handleEntryChange);
handleEntryChange();
