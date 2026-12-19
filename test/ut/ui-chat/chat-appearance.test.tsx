// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ChatSidebarFooter,
  useChatAppearance,
} from "../../../packages/web/src/chat/ChatAppearance.js";
import { render } from "../support/render.js";
import { flush, resetStubs } from "./support.js";

// ChatAppearance captures its two MediaQueryLists at module load; install a
// controllable stub while hoisted so tests can flip system mobile/dark live.
const mediaState = vi.hoisted(() => {
  const state = {
    mobile: false,
    dark: false,
    queries: new Map<string, { listeners: Set<() => void>; query: Record<string, unknown> }>(),
  };
  const record = globalThis as Record<string, unknown>;
  record.matchMedia = (media: string) => {
    const existing = state.queries.get(media);
    if (existing) {
      return existing.query;
    }
    const listeners = new Set<() => void>();
    const query: Record<string, unknown> = {
      media,
      onchange: null,
      addEventListener: (_type: string, listener: () => void) => listeners.add(listener),
      removeEventListener: (_type: string, listener: () => void) => {
        listeners.delete(listener);
      },
      dispatchEvent: () => true,
    };
    Object.defineProperty(query, "matches", {
      get: () => (media.includes("prefers-color-scheme") ? state.dark : state.mobile),
    });
    state.queries.set(media, { listeners, query });
    return query;
  };
  // Return the live state object (not a spread copy) so test-side flips reach the getters.
  return Object.assign(state, {
    fireChange: () => state.queries.forEach((entry) => entry.listeners.forEach((l) => l())),
    reset: () => {
      state.mobile = false;
      state.dark = false;
      state.queries.forEach((entry) => entry.listeners.clear());
    },
  });
});

function Probe(props: { onToggleRecent?: () => void; recentOnly?: boolean }) {
  const appearance = useChatAppearance();
  return (
    <div
      data-theme={appearance.theme}
      data-preference={appearance.preference}
      data-mobile={String(appearance.isMobile)}
    >
      <ChatSidebarFooter
        appearance={appearance}
        models={undefined}
        recentOnly={props.recentOnly ?? false}
        onToggleRecent={props.onToggleRecent ?? (() => undefined)}
      >
        <span data-foot-child="">连接状态槽</span>
      </ChatSidebarFooter>
    </div>
  );
}

function rootClasses(): DOMTokenList {
  return document.documentElement.classList;
}

function selectAppearance(): HTMLSelectElement {
  const el = document.querySelector<HTMLSelectElement>('select[aria-label="聊天外观"]');
  if (!el) throw new Error("appearance select missing");
  return el;
}

function chooseAppearance(value: string) {
  const select = selectAppearance();
  const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")?.set;
  act(() => {
    setter?.call(select, value);
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

beforeEach(() => {
  resetStubs();
  mediaState.reset();
  localStorage.clear();
  document.documentElement.className = "";
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.documentElement.className = "";
  document.documentElement.removeAttribute("data-chat-page");
});

describe("useChatAppearance + ChatSidebarFooter", () => {
  it("desktop is always dark, carries the chat page marker, and hides the appearance select", async () => {
    const view = render(<Probe />);
    await flush(2);
    expect(document.querySelector("[data-theme]")?.getAttribute("data-theme")).toBe("zai-dark");
    expect(document.querySelector("[data-theme]")?.getAttribute("data-mobile")).toBe("false");
    expect(document.documentElement.hasAttribute("data-chat-page")).toBe(true);
    expect(rootClasses().contains("dark")).toBe(true);
    expect(rootClasses().contains("theme-zai-dark")).toBe(true);
    expect(document.querySelector('select[aria-label="聊天外观"]')).toBeNull();
    // Children slot and the recent-only toggle still render on desktop.
    expect(document.querySelector("[data-foot-child]")?.textContent).toBe("连接状态槽");

    view.unmount();
    expect(document.documentElement.hasAttribute("data-chat-page")).toBe(false);
  });

  it("mobile follows the system scheme until an explicit preference is chosen and persisted", async () => {
    mediaState.mobile = true;
    mediaState.dark = true;
    render(<Probe />);
    await flush(2);
    expect(document.querySelector("[data-theme]")?.getAttribute("data-theme")).toBe("zai-dark");
    expect(document.querySelector("[data-theme]")?.getAttribute("data-preference")).toBe("system");

    // System flips to light: the system-following preference tracks it live.
    mediaState.dark = false;
    act(() => mediaState.fireChange());
    await flush(2);
    expect(document.querySelector("[data-theme]")?.getAttribute("data-theme")).toBe("zai-light");
    expect(rootClasses().contains("theme-zai-light")).toBe(true);
    expect(rootClasses().contains("dark")).toBe(false);

    // Explicit dark choice persists and overrides the system.
    chooseAppearance("dark");
    await flush(2);
    expect(document.querySelector("[data-theme]")?.getAttribute("data-theme")).toBe("zai-dark");
    expect(localStorage.getItem("zcode.chat.appearance")).toBe("dark");

    mediaState.dark = true;
    act(() => mediaState.fireChange());
    chooseAppearance("light");
    await flush(2);
    expect(document.querySelector("[data-theme]")?.getAttribute("data-theme")).toBe("zai-light");
    expect(localStorage.getItem("zcode.chat.appearance")).toBe("light");

    chooseAppearance("system");
    await flush(2);
    expect(document.querySelector("[data-theme]")?.getAttribute("data-preference")).toBe("system");
    expect(document.querySelector("[data-theme]")?.getAttribute("data-theme")).toBe("zai-dark");
  });

  it("a stored preference is restored on mount over the system scheme", async () => {
    mediaState.mobile = true;
    mediaState.dark = false;
    localStorage.setItem("zcode.chat.appearance", "dark");
    render(<Probe />);
    await flush(2);
    expect(document.querySelector("[data-theme]")?.getAttribute("data-theme")).toBe("zai-dark");
    expect(document.querySelector("[data-theme]")?.getAttribute("data-preference")).toBe("dark");
  });

  it("unrecognised stored values fall back to system", async () => {
    mediaState.mobile = true;
    localStorage.setItem("zcode.chat.appearance", "sepia");
    render(<Probe />);
    await flush(2);
    expect(document.querySelector("[data-theme]")?.getAttribute("data-preference")).toBe("system");
  });

  it("localStorage read failure falls back to system; write failure keeps the in-page choice", async () => {
    mediaState.mobile = true;
    mediaState.dark = false;
    const getSpy = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    const first = render(<Probe />);
    await flush(2);
    expect(document.querySelector("[data-theme]")?.getAttribute("data-preference")).toBe("system");
    first.unmount();
    getSpy.mockRestore();

    const setSpy = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("quota");
    });
    render(<Probe />);
    await flush(2);
    chooseAppearance("dark");
    await flush(2);
    expect(document.querySelector("[data-theme]")?.getAttribute("data-theme")).toBe("zai-dark");
    expect(document.querySelector("[data-theme]")?.getAttribute("data-preference")).toBe("dark");
    setSpy.mockRestore();
  });

  it("footer recent-only toggle reflects state and fires the callback", async () => {
    const onToggleRecent = vi.fn();
    const view = render(<Probe onToggleRecent={onToggleRecent} recentOnly={false} />);
    await flush(2);
    const button = [...document.querySelectorAll("button")].find((el) =>
      el.textContent?.includes("近 2 小时"),
    );
    expect(button?.getAttribute("aria-pressed")).toBe("false");
    act(() => button?.click());
    expect(onToggleRecent).toHaveBeenCalledTimes(1);

    view.rerender(<Probe onToggleRecent={onToggleRecent} recentOnly />);
    await flush(2);
    const pressed = [...document.querySelectorAll("button")].find((el) =>
      el.textContent?.includes("近 2 小时"),
    );
    expect(pressed?.getAttribute("aria-pressed")).toBe("true");
  });
});
