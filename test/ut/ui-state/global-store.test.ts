import { afterEach, describe, expect, it, vi, type Mock } from "bun:test";
import type { WebBroadcastMessage, WebBroadcastService } from "@zcode/services";
import type { UserInfo } from "@zcode/shared";
import { createZCodeStore } from "../../../packages/ui/src/store/index.js";

interface BrowserEnv {
  storage: Map<string, string>;
  cssVars: Map<string, string>;
  classes: Set<string>;
  setSystemDark: (dark: boolean) => void;
}

function openBrowser(
  initial: Record<string, string> = {},
  options: { legacyMediaQuery?: boolean; systemDark?: boolean } = {},
): BrowserEnv {
  const storage = new Map(Object.entries(initial));
  const cssVars = new Map<string, string>();
  const classes = new Set<string>();
  let systemDark = options.systemDark ?? false;
  const mediaListeners = new Set<() => void>();
  const mediaQuery = {
    get matches() {
      return systemDark;
    },
    ...(options.legacyMediaQuery
      ? {}
      : {
          addEventListener: (_type: string, listener: () => void) =>
            void mediaListeners.add(listener),
          removeEventListener: (_type: string, listener: () => void) =>
            void mediaListeners.delete(listener),
        }),
    addListener: (listener: () => void) => void mediaListeners.add(listener),
    removeListener: (listener: () => void) => void mediaListeners.delete(listener),
  };
  const root = {
    classList: {
      toggle: (name: string, enabled: boolean) => {
        if (enabled) classes.add(name);
        else classes.delete(name);
      },
    },
    style: {
      colorScheme: "",
      setProperty: (name: string, value: string) => void cssVars.set(name, value),
    },
    hasAttribute: () => false,
    setAttribute: () => {},
  };
  const document = {
    documentElement: root,
    querySelector: () => ({ content: "" }),
    createElement: () => ({ content: "" }),
    head: { append: () => {} },
  };
  const window = {
    localStorage: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => void storage.set(key, value),
      removeItem: (key: string) => void storage.delete(key),
    },
    matchMedia: () => mediaQuery,
  };
  vi.stubGlobal("window", window);
  vi.stubGlobal("document", document);
  vi.stubGlobal("getComputedStyle", () => ({ getPropertyValue: () => "" }));
  return {
    storage,
    cssVars,
    classes,
    setSystemDark: (dark: boolean) => {
      systemDark = dark;
      mediaListeners.forEach((listener) => listener());
    },
  };
}

interface Connection {
  service: WebBroadcastService;
  send: Mock<(message: WebBroadcastMessage) => Promise<void>>;
  receive: (message: WebBroadcastMessage) => void;
}

function connection(sendImpl?: (message: WebBroadcastMessage) => Promise<void>): Connection {
  const listeners = new Set<(message: WebBroadcastMessage) => void>();
  const send = vi.fn(
    sendImpl ?? (async (_message: WebBroadcastMessage) => {}),
  ) as Connection["send"];
  const service = {
    onMessage: (listener: (message: WebBroadcastMessage) => void) => {
      listeners.add(listener);
      return { dispose: () => void listeners.delete(listener) };
    },
    send,
  } satisfies WebBroadcastService;
  return {
    service,
    send,
    receive: (message) => listeners.forEach((listener) => listener(message)),
  };
}

afterEach(() => vi.unstubAllGlobals());

describe("appearance preference persistence and recovery", () => {
  it("loads persisted code preview settings clamped, resolves removed themes by slot, and recovers from corrupt JSON", () => {
    openBrowser({
      "zcode-code-preview-settings": JSON.stringify({
        lightTheme: "removed-light",
        darkTheme: "github-dark",
        showLineNumbers: false,
        wrapLongLines: true,
        fontSizePx: 25.6,
      }),
    });
    const loaded = createZCodeStore(connection().service).getState();
    expect(loaded.codePreviewSettings).toEqual({
      lightTheme: "github-light",
      darkTheme: "github-dark",
      showLineNumbers: false,
      wrapLongLines: true,
      fontSizePx: 20,
    });

    openBrowser({ "zcode-code-preview-settings": "{not json" });
    expect(createZCodeStore(connection().service).getState().codePreviewSettings).toEqual({
      lightTheme: "github-light",
      darkTheme: "github-dark",
      showLineNumbers: true,
      wrapLongLines: false,
      fontSizePx: 12,
    });

    openBrowser({
      "zcode-code-preview-settings": JSON.stringify({ fontSizePx: "13" }),
    });
    expect(createZCodeStore(connection().service).getState().codePreviewSettings.fontSizePx).toBe(
      12,
    );
  });

  it("merges code preview patches, clamps font size, resolves invalid themes, and persists for reload", () => {
    const env = openBrowser();
    const store = createZCodeStore(connection().service);
    store.getState().setCodePreviewSettings({
      darkTheme: "github-light",
      fontSizePx: 4.4,
      wrapLongLines: true,
    });
    expect(store.getState().codePreviewSettings).toMatchObject({
      darkTheme: "github-light",
      fontSizePx: 12,
      wrapLongLines: true,
      showLineNumbers: true,
    });
    store.getState().setCodePreviewSettings({ lightTheme: "gone" as never, fontSizePx: 99 });
    expect(store.getState().codePreviewSettings.lightTheme).toBe("github-light");
    expect(store.getState().codePreviewSettings.fontSizePx).toBe(20);
    expect(JSON.parse(env.storage.get("zcode-code-preview-settings")!)).toEqual(
      store.getState().codePreviewSettings,
    );
    expect(createZCodeStore(connection().service).getState().codePreviewSettings).toEqual(
      store.getState().codePreviewSettings,
    );
  });

  it("normalizes ui font size on write and load, including non-finite recovery, and publishes the CSS token", () => {
    const env = openBrowser({ "zcode-ui-font-size-px": "17.6" });
    const store = createZCodeStore(connection().service);
    expect(store.getState().uiFontSizePx).toBe(18);
    expect(env.cssVars.get("--ui-font-size")).toBe("18px");

    store.getState().setUiFontSizePx(100);
    expect(store.getState().uiFontSizePx).toBe(20);
    expect(env.storage.get("zcode-ui-font-size-px")).toBe("20");
    expect(env.cssVars.get("--ui-font-size")).toBe("20px");

    store.getState().setUiFontSizePx(Number.NaN);
    expect(store.getState().uiFontSizePx).toBe(14);
    expect(env.storage.get("zcode-ui-font-size-px")).toBe("14");

    openBrowser({ "zcode-ui-font-size-px": "huge" });
    expect(createZCodeStore(connection().service).getState().uiFontSizePx).toBe(14);
  });

  it("persists performance mode and maps legacy interface mode values on load and write", () => {
    const env = openBrowser({
      "zcode-performance-mode": "true",
      "zcode-interface-mode": "general",
    });
    const store = createZCodeStore(connection().service);
    expect(store.getState().performanceMode).toBe(true);
    expect(store.getState().interfaceMode).toBe("office");

    store.getState().setPerformanceMode(false);
    expect(env.storage.get("zcode-performance-mode")).toBe("false");
    store.getState().setInterfaceMode("concise" as never);
    expect(store.getState().interfaceMode).toBe("office");
    expect(env.storage.get("zcode-interface-mode")).toBe("office");
    store.getState().setInterfaceMode("coding");
    expect(env.storage.get("zcode-interface-mode")).toBe("coding");
    expect(createZCodeStore(connection().service).getState().interfaceMode).toBe("coding");

    openBrowser({ "zcode-interface-mode": "something-unknown" });
    expect(createZCodeStore(connection().service).getState().interfaceMode).toBe("coding");
  });

  it("counts api-key logins with a trimmed model and keeps the injected user read-only", () => {
    openBrowser();
    const user: UserInfo = { id: "u1", username: "operator", displayName: "操作者" };
    const store = createZCodeStore(connection().service, { initialUser: user });
    expect(store.getState().user).toBe(user);
    expect(store.getState().authSessionSeq).toBe(1);

    store.getState().markApiKeyLoginSuccess("  glm-5  ");
    expect(store.getState().apiKeyLoginSuccessSeq).toBe(1);
    expect(store.getState().lastApiKeyLoginModel).toBe("glm-5");
    store.getState().markApiKeyLoginSuccess("   ");
    expect(store.getState().apiKeyLoginSuccessSeq).toBe(2);
    expect(store.getState().lastApiKeyLoginModel).toBeNull();
    store.getState().markApiKeyLoginSuccess();
    expect(store.getState().apiKeyLoginSuccessSeq).toBe(3);
    expect(store.getState().lastApiKeyLoginModel).toBeNull();

    expect(createZCodeStore(connection().service).getState().user).toBeNull();
  });
});

describe("cross-window broadcast", () => {
  it("broadcasts only theme, font size and interface mode, and never echoes incoming updates", () => {
    openBrowser();
    const conn = connection();
    const store = createZCodeStore(conn.service);
    const disconnect = store.connectBroadcastService(conn.service);

    store.getState().setUiFontSizePx(16);
    store.getState().setInterfaceMode("office");
    store.getState().setCodePreviewSettings({ wrapLongLines: true });
    store.getState().setPerformanceMode(true);
    store.getState().markApiKeyLoginSuccess("glm-5");
    expect(conn.send.mock.calls).toEqual([
      [{ channel: "state:uiFontSizePx", payload: 16 }],
      [{ channel: "state:interfaceMode", payload: "office" }],
    ]);

    conn.receive({ channel: "state:uiFontSizePx", payload: 13 });
    conn.receive({ channel: "state:interfaceMode", payload: "coding" });
    expect(store.getState().uiFontSizePx).toBe(13);
    expect(store.getState().interfaceMode).toBe("coding");
    // 应用远端更新不会反向再广播一遍。
    expect(conn.send).toHaveBeenCalledTimes(2);
    disconnect();
  });

  it("ignores malformed or unknown broadcasts but recovers a NaN font size to the default", () => {
    openBrowser({ "zcode-ui-font-size-px": "16" });
    const conn = connection();
    const store = createZCodeStore(conn.service);
    const disconnect = store.connectBroadcastService(conn.service);
    const themeBefore = store.getState().theme;

    conn.receive({ channel: "state:theme", payload: "not-a-theme" });
    conn.receive({ channel: "state:interfaceMode", payload: "general" });
    conn.receive({ channel: "state:uiFontSizePx", payload: "18" });
    conn.receive({ channel: "state:performanceMode", payload: true } as WebBroadcastMessage);
    conn.receive({ channel: "other:theme", payload: "zai-dark" });
    expect(store.getState().theme).toBe(themeBefore);
    expect(store.getState().interfaceMode).toBe("coding");
    expect(store.getState().uiFontSizePx).toBe(16);
    expect(store.getState().performanceMode).toBe(false);

    conn.receive({ channel: "state:uiFontSizePx", payload: Number.NaN });
    expect(store.getState().uiFontSizePx).toBe(14);
    disconnect();
  });

  it("keeps the local preference when the broadcast send rejects", async () => {
    openBrowser();
    const conn = connection(async () => {
      throw new Error("socket closed");
    });
    const store = createZCodeStore(conn.service);
    const disconnect = store.connectBroadcastService(conn.service);

    store.getState().setUiFontSizePx(18);
    expect(store.getState().uiFontSizePx).toBe(18);
    await Promise.resolve();
    await Promise.resolve();
    expect(store.getState().uiFontSizePx).toBe(18);
    expect(conn.send).toHaveBeenCalledTimes(1);
    disconnect();
  });

  it("reconnect replaces the send target and stops listening on the old connection", () => {
    openBrowser();
    const first = connection();
    const store = createZCodeStore(first.service);
    const disconnectFirst = store.connectBroadcastService(first.service);
    store.getState().setUiFontSizePx(15);
    expect(first.send).toHaveBeenCalledTimes(1);
    disconnectFirst();

    // 断开后旧连接既收不到本地变更，也不能再把远端值灌进来。
    store.getState().setUiFontSizePx(16);
    first.receive({ channel: "state:uiFontSizePx", payload: 12 });
    expect(first.send).toHaveBeenCalledTimes(1);
    expect(store.getState().uiFontSizePx).toBe(16);

    const second = connection();
    const disconnectSecond = store.connectBroadcastService(second.service);
    store.getState().setUiFontSizePx(17);
    expect(second.send.mock.calls).toEqual([[{ channel: "state:uiFontSizePx", payload: 17 }]]);
    expect(first.send).toHaveBeenCalledTimes(1);
    second.receive({ channel: "state:uiFontSizePx", payload: 19 });
    expect(store.getState().uiFontSizePx).toBe(19);
    disconnectSecond();
  });
});

describe("system theme following", () => {
  it("keeps re-applying the theme when the OS flips while in system mode, and stops after disconnect", () => {
    const env = openBrowser({}, { systemDark: false });
    const conn = connection();
    const store = createZCodeStore(conn.service);
    const disconnect = store.connectBroadcastService(conn.service);

    store.getState().setTheme("system");
    expect(env.classes.has("dark")).toBe(false);
    expect(env.classes.has("theme-zai-light")).toBe(true);

    env.setSystemDark(true);
    expect(env.classes.has("dark")).toBe(true);
    expect(env.classes.has("theme-zai-dark")).toBe(true);
    expect(store.getState().theme).toBe("system");

    env.setSystemDark(false);
    expect(env.classes.has("dark")).toBe(false);

    // 离开 system 模式后 OS 变化不再改动当前主题。
    store.getState().setTheme("zai-light");
    env.setSystemDark(true);
    expect(env.classes.has("dark")).toBe(false);

    // disconnect 释放系统订阅：重新回到 system 后 OS 翻转也只在再次 setTheme 时生效一次。
    store.getState().setTheme("system");
    expect(env.classes.has("dark")).toBe(true);
    disconnect();
    env.setSystemDark(false);
    expect(env.classes.has("dark")).toBe(true);
  });

  it("falls back to the legacy MediaQueryList listener API when addEventListener is unavailable", () => {
    const env = openBrowser({}, { legacyMediaQuery: true, systemDark: true });
    const conn = connection();
    const store = createZCodeStore(conn.service);
    const disconnect = store.connectBroadcastService(conn.service);

    store.getState().setTheme("system");
    expect(env.classes.has("dark")).toBe(true);
    env.setSystemDark(false);
    expect(env.classes.has("dark")).toBe(false);
    expect(env.classes.has("theme-zai-light")).toBe(true);
    disconnect();
  });
});
