import { Check, Clock } from "lucide-react";
import { Button } from "@zcode/ui/button";
import { useLayoutEffect, useState, useSyncExternalStore } from "react";
import { ChatProviderUsage } from "./ChatProviderUsage.js";
import type { AgentConnection } from "./useAgentConnection.js";

const storageKey = "zcode.chat.appearance";
const mobile = matchMedia("(max-width: 767px), (pointer: coarse)");
const dark = matchMedia("(prefers-color-scheme: dark)");

function subscribe(listener: () => void) {
  mobile.addEventListener("change", listener);
  dark.addEventListener("change", listener);
  return () => {
    mobile.removeEventListener("change", listener);
    dark.removeEventListener("change", listener);
  };
}

function systemAppearance() {
  if (!mobile.matches) return "desktop";
  return dark.matches ? "dark" : "light";
}

function readPreference() {
  try {
    const saved = localStorage.getItem(storageKey);
    if (saved === "dark" || saved === "light") return saved;
  } catch {
    // 浏览器禁用本地存储时仍可在本页切换。
  }
  return "system";
}

export function useChatAppearance() {
  const system = useSyncExternalStore(subscribe, systemAppearance);
  const [preference, setPreference] = useState<string>(readPreference);
  const isMobile = system !== "desktop";
  const isDark = !isMobile || (preference === "system" ? system : preference) === "dark";

  useLayoutEffect(() => {
    const root = document.documentElement;
    root.setAttribute("data-chat-page", "");
    root.classList.toggle("dark", isDark);
    root.classList.toggle("theme-zai-dark", isDark);
    root.classList.toggle("theme-zai-light", !isDark);
    document
      .querySelector('meta[name="theme-color"]')
      ?.setAttribute("content", getComputedStyle(root).getPropertyValue("--background").trim());
    return () => root.removeAttribute("data-chat-page");
  }, [isDark]);

  function choose(value: string) {
    setPreference(value);
    try {
      localStorage.setItem(storageKey, value);
    } catch {
      // 仅保留本页选择。
    }
  }

  return {
    isMobile,
    preference,
    choose,
    theme: isDark ? ("zai-dark" as const) : ("zai-light" as const),
  };
}

export function ChatSidebarFooter({
  appearance,
  models,
  recentOnly,
  onToggleRecent,
  children,
}: {
  appearance: ReturnType<typeof useChatAppearance>;
  models: AgentConnection["models"] | undefined;
  recentOnly: boolean;
  onToggleRecent: () => void;
  children: React.ReactNode;
}) {
  return (
    <div className="sidebar-footer">
      {children}
      {appearance.isMobile && (
        <select
          className="chat-appearance"
          aria-label="聊天外观"
          value={appearance.preference}
          onChange={(event) => appearance.choose(event.currentTarget.value)}
        >
          <option value="system">跟随系统</option>
          <option value="light">浅色模式</option>
          <option value="dark">深色模式</option>
        </select>
      )}
      <div className="sidebar-actions">
        <ChatProviderUsage models={models} compact={appearance.isMobile} />
        <Button type="button" variant="ghost" aria-pressed={recentOnly} onClick={onToggleRecent}>
          {recentOnly ? <Check aria-hidden="true" /> : <Clock aria-hidden="true" />}
          近 2 小时
        </Button>
      </div>
    </div>
  );
}
