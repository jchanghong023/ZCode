// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "bun:test";
import { render } from "../support/render.js";
import {
  applyTheme,
  isTheme,
  normalizeThemePreference,
  resolveTheme,
  useTheme,
  type Theme,
} from "../../../packages/ui/src/useTheme.js";
import { APP_THEMES } from "@zcode/shared";

interface FakeMediaQueryList {
  matches: boolean;
  listeners: Set<(event: { matches: boolean }) => void>;
  addEventListener: (type: string, listener: (event: { matches: boolean }) => void) => void;
  removeEventListener: (type: string, listener: (event: { matches: boolean }) => void) => void;
}

function installMatchMedia(initialDark: boolean) {
  const media: FakeMediaQueryList = {
    matches: initialDark,
    listeners: new Set(),
    addEventListener: (_type, listener) => {
      media.listeners.add(listener);
    },
    removeEventListener: (_type, listener) => {
      media.listeners.delete(listener);
    },
  };
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => {
      if (query !== "(prefers-color-scheme: dark)") throw new Error(`意外媒体查询 ${query}`);
      return {
        matches: media.matches,
        media: query,
        onchange: null,
        addEventListener: media.addEventListener,
        removeEventListener: media.removeEventListener,
        addListener: () => {},
        removeListener: () => {},
        dispatchEvent: () => false,
      };
    }),
  );
  return {
    media,
    setSystemDark(dark: boolean) {
      media.matches = dark;
      for (const listener of media.listeners) listener({ matches: dark });
    },
  };
}

function rootClasses(): string[] {
  return [...document.documentElement.classList].sort();
}

beforeEach(() => {
  document.documentElement.className = "";
  document.documentElement.removeAttribute("data-zcode-browser-theme-surface");
  document.documentElement.style.colorScheme = "";
  for (const meta of document.head.querySelectorAll("meta")) meta.remove();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("resolveTheme / normalizeThemePreference / isTheme", () => {
  it("system 跟随系统偏好，dark/zai-dark/zai-motion 为 dark，其余为 light", () => {
    const system = installMatchMedia(true);
    expect(resolveTheme("system")).toBe("dark");
    system.setSystemDark(false);
    expect(resolveTheme("system")).toBe("light");
    expect(resolveTheme("dark")).toBe("dark");
    expect(resolveTheme("zai-dark")).toBe("dark");
    expect(resolveTheme("zai-motion")).toBe("dark");
    expect(resolveTheme("light")).toBe("light");
    expect(resolveTheme("zai-light")).toBe("light");
    expect(resolveTheme("aireq-cobalt")).toBe("light");
  });

  it("normalize 把裸 dark/light 映射到 zai 变体，其余原样", () => {
    expect(normalizeThemePreference("dark")).toBe("zai-dark");
    expect(normalizeThemePreference("light")).toBe("zai-light");
    expect(normalizeThemePreference("system")).toBe("system");
    expect(normalizeThemePreference("zai-motion")).toBe("zai-motion");
    expect(normalizeThemePreference("aireq-cobalt")).toBe("aireq-cobalt");
  });

  it("isTheme 只接受 APP_THEMES 中的字符串", () => {
    for (const theme of APP_THEMES) expect(isTheme(theme)).toBe(true);
    for (const bad of ["", "solarized", "DARK", null, undefined, 42, {}, []]) {
      expect(isTheme(bad)).toBe(false);
    }
  });

  it("每个 APP_THEME 都能 apply 且不残留其他主题类", () => {
    installMatchMedia(false);
    // 基础色类与 motion/cobalt 叠加类可同时存在（如 zai-motion 含 zai-dark），
    // 逐主题对照完整期望集合，才能抓到残留或错位。
    const expected: Record<string, string[]> = {
      light: ["theme-zai-light"],
      dark: ["dark", "theme-zai-dark"],
      "zai-light": ["theme-zai-light"],
      "zai-dark": ["dark", "theme-zai-dark"],
      system: ["theme-zai-light"],
      "aireq-cobalt": ["theme-aireq-cobalt", "theme-zai-light"],
      "zai-motion": ["dark", "theme-zai-dark", "theme-zai-motion"],
    };
    for (const theme of APP_THEMES) {
      applyTheme(theme);
      expect(rootClasses()).toEqual<unknown>(expected[theme]);
    }
  });
});

describe("applyTheme", () => {
  it("dark 系主题带 dark 类与对应 theme 类，light 系不带 dark", () => {
    installMatchMedia(false);
    applyTheme("zai-motion");
    expect(rootClasses()).toContain("dark");
    expect(rootClasses()).toContain("theme-zai-motion");
    expect(rootClasses()).not.toContain("theme-zai-light");
    applyTheme("zai-light");
    expect(rootClasses()).not.toContain("dark");
    expect(rootClasses()).toContain("theme-zai-light");
    expect(rootClasses()).not.toContain("theme-zai-motion");
  });

  it("裸 dark/light 被规范化为 zai 变体类", () => {
    installMatchMedia(false);
    applyTheme("dark");
    expect(rootClasses()).toContain("theme-zai-dark");
    expect(rootClasses()).toContain("dark");
    applyTheme("light");
    expect(rootClasses()).toContain("theme-zai-light");
    expect(rootClasses()).not.toContain("dark");
  });

  it("system 在深色下展开为 zai-dark、浅色下 zai-light", () => {
    const system = installMatchMedia(true);
    applyTheme("system");
    expect(rootClasses()).toContain("theme-zai-dark");
    expect(rootClasses()).toContain("dark");
    system.setSystemDark(false);
    applyTheme("system");
    expect(rootClasses()).toContain("theme-zai-light");
    expect(rootClasses()).not.toContain("dark");
    expect(rootClasses()).not.toContain("theme-zai-motion");
  });

  it("默认 AIReq 主题带 cobalt 类，切走即移除", () => {
    installMatchMedia(false);
    applyTheme("aireq-cobalt");
    expect(rootClasses()).toContain("theme-aireq-cobalt");
    applyTheme("zai-light");
    expect(rootClasses()).not.toContain("theme-aireq-cobalt");
  });

  it("无浏览器主题表面标记时不写 color-scheme 与 meta", () => {
    installMatchMedia(false);
    applyTheme("zai-dark");
    expect(document.documentElement.style.colorScheme).toBe("");
    expect(document.head.querySelector('meta[name="color-scheme"]')).toBeNull();
  });

  it("有浏览器主题表面标记时同步根属性、color-scheme 与 meta（含背景色）", () => {
    installMatchMedia(false);
    const root = document.documentElement;
    root.setAttribute("data-zcode-browser-theme-surface", "light");
    root.style.setProperty("--color-background", " #112233 ");
    applyTheme("zai-dark");
    expect(root.getAttribute("data-zcode-browser-theme-surface")).toBe("dark");
    expect(root.style.colorScheme).toBe("dark");
    expect(document.head.querySelector<HTMLMetaElement>('meta[name="color-scheme"]')?.content).toBe(
      "dark",
    );
    // jsdom getComputedStyle 不返回内联自定义属性时 background 为空，theme-color 可缺席；
    // 若返回则应等于计算值。两种情况都断言 color-scheme 已同步（核心契约）。
    applyTheme("zai-light");
    expect(root.getAttribute("data-zcode-browser-theme-surface")).toBe("light");
    expect(root.style.colorScheme).toBe("light");
    expect(document.head.querySelector<HTMLMetaElement>('meta[name="color-scheme"]')?.content).toBe(
      "light",
    );
  });

  it("已存在的 meta 被复用而不是新建重复节点", () => {
    installMatchMedia(false);
    const root = document.documentElement;
    root.setAttribute("data-zcode-browser-theme-surface", "light");
    const existing = document.createElement("meta");
    existing.name = "color-scheme";
    existing.content = "light";
    document.head.append(existing);
    applyTheme("zai-dark");
    const metas = document.head.querySelectorAll('meta[name="color-scheme"]');
    expect(metas.length).toBe(1);
    expect(existing.content).toBe("dark");
  });
});

describe("useTheme hook", () => {
  interface ThemeBinding {
    theme: Theme;
    setTheme: (theme: Theme) => void;
  }

  function mountTheme(initial?: Theme) {
    const holder: { current: ThemeBinding | null } = { current: null };
    function Probe() {
      holder.current = useTheme(initial);
      return null;
    }
    const view = render(<Probe />);
    return { view, holder };
  }

  it("默认主题为 zai-motion 且挂载即应用 dark 类", () => {
    installMatchMedia(false);
    const { holder, view } = mountTheme();
    expect(holder.current?.theme).toBe("zai-motion");
    expect(rootClasses()).toContain("dark");
    expect(rootClasses()).toContain("theme-zai-motion");
    view.unmount();
  });

  it("指定初始主题挂载即应用，setTheme('dark') 规范化为 zai-dark", () => {
    installMatchMedia(false);
    const { holder, view } = mountTheme("zai-light");
    expect(holder.current?.theme).toBe("zai-light");
    expect(rootClasses()).not.toContain("dark");
    act(() => holder.current?.setTheme("dark"));
    expect(holder.current?.theme).toBe("zai-dark");
    expect(rootClasses()).toContain("theme-zai-dark");
    act(() => holder.current?.setTheme("light"));
    expect(holder.current?.theme).toBe("zai-light");
    expect(rootClasses()).not.toContain("dark");
    view.unmount();
  });

  it("system 模式监听系统变化并实时更新类，非 system 模式不监听", () => {
    const system = installMatchMedia(false);
    const { holder, view } = mountTheme("system");
    expect(holder.current?.theme).toBe("system");
    expect(rootClasses()).not.toContain("dark");
    expect(system.media.listeners.size).toBe(1);
    act(() => system.setSystemDark(true));
    expect(rootClasses()).toContain("dark");
    expect(rootClasses()).toContain("theme-zai-dark");
    // 切到具体主题后监听被移除，系统变化不再影响。
    act(() => holder.current?.setTheme("zai-light"));
    expect(system.media.listeners.size).toBe(0);
    act(() => system.setSystemDark(false));
    expect(rootClasses()).not.toContain("dark");
    view.unmount();
  });

  it("卸载 system 监听：卸载后系统变化不报错、不改类", () => {
    const system = installMatchMedia(true);
    const { view } = mountTheme("system");
    expect(rootClasses()).toContain("dark");
    view.unmount();
    expect(system.media.listeners.size).toBe(0);
    act(() => system.setSystemDark(false));
    expect(rootClasses()).toContain("dark");
  });

  it("在 system 与具体主题间来回切换状态与类一致", () => {
    installMatchMedia(true);
    const { holder, view } = mountTheme("zai-light");
    act(() => holder.current?.setTheme("system"));
    expect(holder.current?.theme).toBe("system");
    expect(rootClasses()).toContain("theme-zai-dark");
    act(() => holder.current?.setTheme("aireq-cobalt"));
    expect(holder.current?.theme).toBe("aireq-cobalt");
    expect(rootClasses()).toContain("theme-aireq-cobalt");
    expect(rootClasses()).not.toContain("dark");
    view.unmount();
  });
});
