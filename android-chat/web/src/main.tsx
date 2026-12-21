import "./webview-abort-compat.js";
import "./back-navigation.js";
import { createRoot } from "react-dom/client";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { Bell, ChevronRight, Monitor, X } from "lucide-react";
import { createWebChatAgent } from "@zcode/client/agent";
import {
  WebChat,
  ChatProtocolMismatchError,
  getWebChatClientId,
  initializeChatConnection,
  type ChatConnectionFactory,
} from "@zcode/web/chat";
import {
  connectNativeChannel,
  discoverLanServers,
  NativeConnectionError,
  onCompletionReminderState,
  openNativeExternalLink,
  sendCompletionReminder,
  type CompletionReminderState,
  type LanServer,
  writeNativeClipboard,
} from "./native-channel.js";
import { chatSocketUrl, LocalAddressError, normalizeChatAddress } from "./server-address.js";
import { CompletionReminderBanner, CompletionReminderSettings } from "./completion-reminder.js";
import "./settings.css";
import "./reading.css";
import "./composer.css";

const preferencesKey = "zcode-android-chat-addresses";
const defaultRelayAddress = "http://8.137.101.112:443";
const profiles = [
  { id: "lan", label: "局域网", example: "192.168.1.20:9335" },
  { id: "relay", label: "远程连接", example: defaultRelayAddress },
] as const;
type Profile = (typeof profiles)[number]["id"];
type Preferences = {
  active: Profile;
  addresses: Partial<Record<Profile, string>>;
  lanId?: string;
};

function addressDrafts({ addresses }: Preferences) {
  // 切换方式只切换可见字段，不能从已保存配置覆盖另一栏尚未提交的地址。
  return { lan: addresses.lan ?? "", relay: addresses.relay ?? defaultRelayAddress };
}

function readPreferences(): Preferences {
  const initial = { active: "lan", addresses: {} } as const;
  try {
    const saved: Partial<Preferences> | null = JSON.parse(
      localStorage.getItem(preferencesKey) ?? "null",
    );
    if (!saved || (saved.active !== "lan" && saved.active !== "relay")) return initial;
    const lan = savedAddress(saved.addresses?.lan);
    return {
      active: saved.active,
      lanId: lan && typeof saved.lanId === "string" ? saved.lanId : undefined,
      addresses: { lan, relay: savedAddress(saved.addresses?.relay) },
    };
  } catch {
    return initial;
  }
}

function savedAddress(address: unknown): string | undefined {
  if (typeof address !== "string") return undefined;
  try {
    // 旧版地址不可通过重新拼接 WebSocket 路径继续使用。
    return normalizeChatAddress(address);
  } catch {
    return undefined;
  }
}

async function connectChat(
  address: string,
  directLan: boolean,
  { clientId, signal, onClose }: Parameters<ChatConnectionFactory>[0],
  serverKey?: string,
) {
  const channel = await connectNativeChannel(
    chatSocketUrl(address, clientId),
    directLan,
    signal,
    onClose,
    serverKey,
  );
  return initializeChatConnection(clientId, createWebChatAgent(channel));
}

async function findLanAddress(id: string, signal: AbortSignal) {
  const servers = await discoverLanServers(signal);
  const server = servers.find((entry) => entry.id === id);
  if (!server)
    throw new NativeConnectionError("未发现已保存的电脑，请确认服务正在同一局域网运行。");
  return server.address;
}

function AndroidChat() {
  const [saved, setSaved] = useState(readPreferences);
  const [profile, setProfile] = useState(saved.active);
  const [drafts, setDrafts] = useState(() => addressDrafts(saved));
  const address = drafts[profile];
  const [lanId, setLanId] = useState(saved.lanId);
  const [lanServers, setLanServers] = useState<LanServer[]>([]);
  const [discoveryStatus, setDiscoveryStatus] = useState("");
  const [discovering, setDiscovering] = useState(false);
  const [manual, setManual] = useState(false);
  const showAddress = profile === "relay" || manual || (!discovering && !lanServers.length);
  const [error, setError] = useState<{ kind: "address" | "connection"; message: string } | null>(
    null,
  );
  const [checking, setChecking] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const check = useRef<AbortController | null>(null);
  const discovery = useRef<AbortController | null>(null);
  const activeAddress = saved.addresses[saved.active];
  const directLan = saved.active === "lan";
  const activeLanId = directLan ? saved.lanId : undefined;
  const chatScope = activeLanId ? "lan:" + activeLanId : activeAddress;
  const chatKey = JSON.stringify([saved.active, chatScope]);
  const serverKey = activeAddress ? chatKey : null;
  const reminderDialog = useRef<HTMLDialogElement>(null);
  const [reminderState, setReminderState] = useState<CompletionReminderState | null>(null);
  const reminder = reminderState?.serverKey === serverKey ? reminderState : null;
  const consumedReminders = useRef(new Map<string, string>());

  useLayoutEffect(() => {
    const unsubscribe = onCompletionReminderState((state) => {
      if (state.serverKey === serverKey) setReminderState(state);
    });
    sendCompletionReminder({ type: "completion-reminder.scope", serverKey });
    sendCompletionReminder({ type: "completion-reminder.get" });
    return unsubscribe;
  }, [serverKey]);

  const consumeReminder = useCallback((scope: string, eventId: string) => {
    const key = `zcode-android-completion:${scope}`;
    if (consumedReminders.current.get(scope) === eventId) return false;
    consumedReminders.current.set(scope, eventId);
    try {
      if (sessionStorage.getItem(key) === eventId) return false;
      sessionStorage.setItem(key, eventId);
    } catch {
      // WebView 禁用网页存储时，仍在当前页面内避免重播。
    }
    return true;
  }, []);

  const { connect, downloadPublishedFile } = useMemo(() => {
    let connected: { address: string; signal: AbortSignal } | undefined;
    const connect: ChatConnectionFactory | null = activeAddress
      ? async (options) => {
          const endpoint = activeLanId
            ? await findLanAddress(activeLanId, options.signal)
            : activeAddress;
          const connection = await connectChat(endpoint, directLan, options, serverKey ?? undefined);
          options.signal.throwIfAborted();
          connected = { address: endpoint, signal: options.signal };
          return connection;
        }
      : null;
    return {
      connect,
      async downloadPublishedFile(id: string) {
        // 只使用完成握手的连接地址；保存前的探测不应改变下载目标。
        if (!connected || connected.signal.aborted) throw new Error("未连接到聊天服务器。");
        await openNativeExternalLink(
          new URL(`/api/v1/chat/files/${encodeURIComponent(id)}`, connected.address).href,
        );
      },
    };
  }, [activeAddress, activeLanId, directLan, serverKey]);

  const searchLan = useCallback(() => {
    discovery.current?.abort();
    const attempt = new AbortController();
    discovery.current = attempt;
    setError(null);
    setDiscovering(true);
    setLanServers([]);
    setDiscoveryStatus("正在查找电脑…");
    void discoverLanServers(attempt.signal).then(
      (servers) => {
        if (attempt.signal.aborted) return;
        setLanServers(servers);
        setDiscoveryStatus(servers.length ? "" : "没找到电脑，可以手动填写地址。");
        setDiscovering(false);
      },
      (failure) => {
        if (attempt.signal.aborted) return;
        setDiscoveryStatus(
          failure instanceof NativeConnectionError
            ? failure.message
            : "局域网发现不可用，可以手动填写地址。",
        );
        setDiscovering(false);
      },
    );
  }, []);

  useEffect(() => {
    if (!activeAddress) {
      dialog.current?.showModal();
      if (directLan) searchLan();
    }
  }, [activeAddress, directLan, searchLan]);

  useEffect(
    () => () => {
      check.current?.abort();
      discovery.current?.abort();
    },
    [],
  );

  function selectProfile(next: Profile) {
    setProfile(next);
    setError(null);
    if (next === "lan") searchLan();
    else discovery.current?.abort();
  }

  function openConnection() {
    setDrafts(addressDrafts(saved));
    setLanId(saved.lanId);
    setManual(Boolean(saved.addresses.lan && !saved.lanId));
    selectProfile(saved.active);
    dialog.current?.showModal();
  }

  function stopSettingsOperations() {
    discovery.current?.abort();
    check.current?.abort();
    check.current = null;
    setChecking(false);
  }

  function closeSettings() {
    stopSettingsOperations();
    dialog.current?.close();
  }

  async function saveAddress(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (check.current) return;

    let normalized: string;
    try {
      normalized = normalizeChatAddress(address);
    } catch (failure) {
      if (failure instanceof LocalAddressError) {
        setError({
          kind: "address",
          message:
            profile === "lan"
              ? "这是本机地址，手机无法用它连接电脑。请填写电脑的局域网 IP 和端口。"
              : "这是本机地址。请填写手机能访问的远程服务器地址。",
        });
        return;
      }
      setError({ kind: "address", message: "请输入 OMP Chat 的根地址、IP 或 IP:端口。" });
      return;
    }

    const attempt = new AbortController();
    const deadline = AbortSignal.timeout(10_000);
    check.current = attempt;
    setError(null);
    setChecking(true);
    try {
      const lanSignal = AbortSignal.any([attempt.signal, deadline]);
      const selectedLan = profile === "lan" ? lanId : undefined;
      const endpoint = selectedLan
        ? (lanServers.find((server) => server.id === selectedLan)?.address ??
          (await findLanAddress(selectedLan, lanSignal)))
        : normalized;
      const { models } = await connectChat(endpoint, profile === "lan", {
        clientId: getWebChatClientId(),
        signal: lanSignal,
        onClose() {},
      });
      // 握手成功不等于个人模型服务可用；只读校验通过后才替换原地址。
      await models.getModelLevels();
      lanSignal.throwIfAborted();
      const next: Preferences = {
        active: profile,
        addresses: { ...saved.addresses, [profile]: endpoint },
        lanId: profile === "lan" ? selectedLan : saved.lanId,
      };
      try {
        localStorage.setItem(preferencesKey, JSON.stringify(next));
      } catch {
        setError({ kind: "connection", message: "无法保存地址，请检查手机可用存储空间后重试。" });
        return;
      }
      setSaved(next);
      discovery.current?.abort();
      dialog.current?.close();
    } catch (failure) {
      if (attempt.signal.aborted) return;
      const message = deadline.aborted
        ? "连接超时，请确认手机能访问该地址，并检查服务端口是否开放。"
        : failure instanceof ChatProtocolMismatchError
          ? "聊天协议版本不匹配，请安装与电脑端 OMP Chat 配套的版本。"
          : failure instanceof NativeConnectionError
            ? failure.message
            : "未能完成连接，请确认地址指向 OMP Chat 服务，再重新连接。";
      setError({ kind: "connection", message });
    } finally {
      attempt.abort();
      if (check.current === attempt) {
        check.current = null;
        setChecking(false);
      }
    }
  }

  return (
    <>
      <WebChat
        key={chatKey}
        connect={connect}
        draftScope={chatScope}
        observeTurn
        phoneApp
        swipeToOpenSessions
        writeClipboardText={writeNativeClipboard}
        downloadPublishedFile={downloadPublishedFile}
        // 本地打包页源没有聊天服务器的 /api 路由；保留下载入口，不发起不可用的图片预览。
        publishedFilePreviewUrl={() => undefined}
        onConfigureConnection={openConnection}
        renderComposerOverlay={({ sessionId, openSession }) => (
          <CompletionReminderBanner
            state={reminder}
            sessionId={sessionId}
            openSession={openSession}
            consume={consumeReminder}
          />
        )}
        deviceSettings={
          <button
            type="button"
            className="level-server"
            aria-haspopup="dialog"
            onClick={() => {
              sendCompletionReminder({ type: "completion-reminder.get" });
              reminderDialog.current?.showModal();
            }}
          >
            <Bell size={20} aria-hidden="true" />
            <span>完成提醒</span>
            <ChevronRight size={18} aria-hidden="true" />
          </button>
        }
        connectionSettings={
          <button type="button" className="level-server" aria-label="服务器设置" onClick={openConnection}>
            <Monitor size={20} aria-hidden="true" />
            <span>服务器设置</span>
            <small>{directLan ? "局域网" : "远程连接"}</small>
            <ChevronRight size={18} aria-hidden="true" />
          </button>
        }
      />
      <dialog
        ref={dialog}
        className="android-chat-settings"
        aria-labelledby="server-settings-title"
        onCancel={stopSettingsOperations}
      >
        <form className="android-chat-settings-form" onSubmit={saveAddress} noValidate>
          <div className="android-chat-settings-header">
            <h2 id="server-settings-title">{activeAddress ? "服务器设置" : "连接电脑"}</h2>
            <button
              type="button"
              className="android-chat-icon"
              aria-label="关闭设置"
              onClick={closeSettings}
            >
              <X size={18} aria-hidden="true" />
            </button>
          </div>
          <div className="android-chat-profiles" role="group" aria-label="连接方式">
            {profiles.map(({ id, label }) => (
              <button
                key={id}
                type="button"
                aria-pressed={profile === id}
                disabled={checking}
                onClick={() => selectProfile(id)}
              >
                {label}
              </button>
            ))}
          </div>
          {profile === "lan" && (
            <div className="android-chat-discovery">
              <div className="android-chat-discovery-header">
                <span>局域网电脑</span>
                <button type="button" onClick={searchLan} disabled={checking || discovering}>
                  重新查找
                </button>
              </div>
              {discoveryStatus && <p role="status">{discoveryStatus}</p>}
              {lanServers.map((server) => (
                <button
                  key={server.id}
                  type="button"
                  className="android-chat-found-server"
                  aria-pressed={lanId === server.id}
                  disabled={checking}
                  onClick={() => {
                    setManual(false);
                    setLanId(server.id);
                    setDrafts({ ...drafts, lan: server.address });
                    setError(null);
                  }}
                >
                  <strong>{server.name}</strong>
                  <span>{new URL(server.address).host}</span>
                </button>
              ))}
              {!showAddress && (
                <button
                  type="button"
                  disabled={checking}
                  className="android-chat-manual"
                  onClick={() => setManual(true)}
                >
                  手动填写地址
                </button>
              )}
            </div>
          )}
          {showAddress && (
            <div className="android-chat-address-field">
              <label htmlFor="server-address">服务器地址</label>
              <input
                id="server-address"
                type="text"
                inputMode="url"
                autoCapitalize="none"
                autoComplete="off"
                spellCheck={false}
                placeholder={profiles.find(({ id }) => id === profile)?.example}
                value={address}
                readOnly={checking}
                aria-invalid={error?.kind === "address" || undefined}
                aria-describedby={
                  [
                    profile === "lan" ? "server-address-hint" : null,
                    error?.kind === "address" ? "server-address-error" : null,
                  ]
                    .filter(Boolean)
                    .join(" ") || undefined
                }
                onChange={(event) => {
                  setDrafts({ ...drafts, [profile]: event.target.value });
                  if (profile === "lan") {
                    setLanId(undefined);
                    setManual(true);
                  }
                  setError(null);
                }}
              />
              {profile === "lan" && (
                <p id="server-address-hint" className="android-chat-address-hint">
                  手机和电脑连接同一 Wi-Fi，在电脑上打开 OMP Chat，填写电脑的局域网地址（含端口）。
                </p>
              )}
              {error?.kind === "address" && (
                <p id="server-address-error" role="alert">
                  {error.message}
                </p>
              )}
            </div>
          )}
          {error?.kind === "connection" && (
            <p className="android-chat-connection-error" role="alert">
              {error.message}
              {activeAddress ? " 原连接设置已保留。" : ""}
            </p>
          )}
          <button
            type="submit"
            className="android-chat-save"
            disabled={
              checking || (!showAddress && !lanServers.some((server) => server.id === lanId))
            }
          >
            {checking ? "正在连接…" : "连接并保存"}
          </button>
        </form>
      </dialog>
      <CompletionReminderSettings dialog={reminderDialog} preferences={reminder} />
    </>
  );
}

createRoot(document.getElementById("root")!).render(<AndroidChat />);
