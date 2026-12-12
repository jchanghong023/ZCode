import { createRoot } from "react-dom/client";
import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { Settings, X } from "lucide-react";
import { createWebChatAgent } from "@zcode/client/agent";
import {
  WebChat,
  getWebChatClientId,
  initializeChatConnection,
  type ChatConnectionFactory,
} from "@zcode/web/chat";
import { connectNativeChannel, NativeConnectionError } from "./native-channel.js";
import { chatSocketUrl, normalizeChatAddress } from "./server-address.js";
import "./settings.css";

const preferencesKey = "zcode-android-chat-addresses";
const profiles = [
  { id: "lan", label: "局域网", example: "192.168.1.20:9335" },
  { id: "relay", label: "Relay", example: "https://relay.example.com/chat" },
] as const;
type Profile = (typeof profiles)[number]["id"];
type Preferences = { active: Profile; addresses: Partial<Record<Profile, string>> };

function readPreferences(): Preferences {
  const initial = { active: "lan", addresses: {} } as const;
  try {
    const saved: Partial<Preferences> | null = JSON.parse(
      localStorage.getItem(preferencesKey) ?? "null",
    );
    if (!saved || (saved.active !== "lan" && saved.active !== "relay")) return initial;
    return {
      active: saved.active,
      addresses: {
        lan: typeof saved.addresses?.lan === "string" ? saved.addresses.lan : undefined,
        relay: typeof saved.addresses?.relay === "string" ? saved.addresses.relay : undefined,
      },
    };
  } catch {
    return initial;
  }
}

async function connectChat(
  address: string,
  { clientId, signal, onClose }: Parameters<ChatConnectionFactory>[0],
) {
  const channel = await connectNativeChannel(chatSocketUrl(address, clientId), signal, onClose);
  return initializeChatConnection(clientId, createWebChatAgent(channel));
}

function AndroidChat() {
  const [saved, setSaved] = useState(readPreferences);
  const [profile, setProfile] = useState(saved.active);
  const [address, setAddress] = useState(saved.addresses[saved.active] ?? "");
  const [error, setError] = useState("");
  const [checking, setChecking] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const check = useRef<AbortController | null>(null);
  const activeAddress = saved.addresses[saved.active];
  const connect = useMemo<ChatConnectionFactory | null>(
    () => (activeAddress ? (options) => connectChat(activeAddress, options) : null),
    [activeAddress],
  );

  useEffect(() => {
    if (!activeAddress) dialog.current?.showModal();
  }, [activeAddress]);

  useEffect(() => () => check.current?.abort(), []);

  function selectProfile(next: Profile) {
    setProfile(next);
    setAddress(saved.addresses[next] ?? "");
    setError("");
  }

  function openSettings() {
    selectProfile(saved.active);
    dialog.current?.showModal();
  }

  function stopChecking() {
    check.current?.abort();
    check.current = null;
    setChecking(false);
  }

  function closeSettings() {
    stopChecking();
    dialog.current?.close();
  }

  async function saveAddress(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (check.current) return;

    let normalized: string;
    try {
      normalized = normalizeChatAddress(address);
    } catch {
      setError("请输入 Chat 网页地址、IP 或 IP:端口。");
      return;
    }

    const attempt = new AbortController();
    const deadline = AbortSignal.timeout(10_000);
    check.current = attempt;
    setError("");
    setChecking(true);
    try {
      await connectChat(normalized, {
        clientId: getWebChatClientId(),
        signal: AbortSignal.any([attempt.signal, deadline]),
        onClose() {},
      });
      if (attempt.signal.aborted || deadline.aborted) return;
      const next = { active: profile, addresses: { ...saved.addresses, [profile]: normalized } };
      try {
        localStorage.setItem(preferencesKey, JSON.stringify(next));
      } catch {
        setError("无法将服务器地址保存到此设备。");
        return;
      }
      setSaved(next);
      dialog.current?.close();
    } catch (failure) {
      if (attempt.signal.aborted) return;
      if (deadline.aborted) {
        setError("连接超时，请检查网络和服务器地址。");
      } else {
        setError(
          failure instanceof NativeConnectionError
            ? failure.message
            : "无法完成 Chat 握手，请检查地址和服务器状态。",
        );
      }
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
        key={activeAddress ?? ""}
        connect={connect}
        draftScope={activeAddress}
        headerActions={
          <button
            type="button"
            className="android-chat-icon"
            aria-label="服务器设置"
            aria-haspopup="dialog"
            onClick={openSettings}
          >
            <Settings size={18} aria-hidden="true" />
          </button>
        }
      />
      <dialog
        ref={dialog}
        className="android-chat-settings"
        aria-labelledby="server-settings-title"
        onCancel={stopChecking}
      >
        <form className="android-chat-settings-form" onSubmit={saveAddress} noValidate>
          <div className="android-chat-settings-header">
            <h2 id="server-settings-title">服务器设置</h2>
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
              disabled={checking}
              aria-invalid={Boolean(error)}
              aria-describedby={error ? "server-address-error" : undefined}
              onChange={(event) => {
                setAddress(event.target.value);
                setError("");
              }}
            />
            {error && (
              <p id="server-address-error" role="alert">
                {error}
              </p>
            )}
          </div>
          <button type="submit" className="android-chat-save" disabled={checking}>
            {checking ? "正在连接…" : "连接并保存"}
          </button>
        </form>
      </dialog>
    </>
  );
}

createRoot(document.getElementById("root")!).render(<AndroidChat />);
