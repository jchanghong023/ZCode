// @vitest-environment jsdom
import { act, useState } from "react";
import { Cog, FolderKanban } from "lucide-react";
import type { BundledTheme } from "shiki";
import { afterEach, describe, expect, it, vi } from "vitest";
import { render } from "../support/render.js";
import {
  SettingsGroupCard,
  SettingsPageFrame,
  SettingsRow,
  SettingsSidebarButton,
  ThemePreviewCard,
  ThemeSelect,
} from "../../../packages/ui/src/settings/SettingsPageParts.js";
import { SettingsSearchTargetContext } from "../../../packages/ui/src/settings-search/SettingsSearchTarget.js";
import type { SettingsSearchId } from "../../../packages/ui/src/settings-search/settingsSearchIndex.js";
import {
  click,
  flush,
  openWithKeyboard,
  pickItem,
  polyfillDom,
  settle,
  wrapIntl,
} from "./harness.js";

/** 代码预览在 Shadow DOM 中渲染，普通 textContent 看不到；递归收集 light/shadow 文本。 */
function deepText(node: ParentNode): string {
  let text = node.textContent ?? "";
  for (const element of node.querySelectorAll<HTMLElement>("*")) {
    if (element.shadowRoot) text += deepText(element.shadowRoot);
  }
  return text;
}

polyfillDom();

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("ThemeSelect", () => {
  function Harness() {
    const [value, setValue] = useState<BundledTheme>("github-light");
    return (
      <>
        <ThemeSelect value={value} onValueChange={setValue} ariaLabel="代码主题" />
        <output data-testid="theme-value">{value}</output>
      </>
    );
  }

  it("shows the current theme label in the trigger", () => {
    const { container } = render(wrapIntl(<Harness />));
    const trigger = container.querySelector<HTMLButtonElement>("[data-slot='select-trigger']");
    expect(trigger?.getAttribute("aria-label")).toBe("代码主题");
    expect(trigger?.textContent).toContain("GitHub Light");
    expect(container.querySelector("[data-testid='theme-value']")?.textContent).toBe(
      "github-light",
    );
  });

  it("opens the option list and reports the picked theme", async () => {
    const { container } = render(wrapIntl(<Harness />));
    const trigger = container.querySelector<HTMLElement>("[data-slot='select-trigger']")!;
    openWithKeyboard(trigger);
    await flush();
    const items = Array.from(document.body.querySelectorAll<HTMLElement>("[role='option']"));
    expect(items.map((item) => item.textContent?.trim())).toContain("GitHub Dark");
    const dark = items.find((item) => item.textContent?.trim() === "GitHub Dark")!;
    expect(dark.getAttribute("aria-selected")).toBe("false");
    pickItem(dark);
    await flush();
    expect(container.querySelector("[data-testid='theme-value']")?.textContent).toBe("github-dark");
    expect(container.querySelector("[data-slot='select-trigger']")?.textContent).toContain(
      "GitHub Dark",
    );
  });
});

describe("ThemePreviewCard", () => {
  const base = {
    title: "浅色主题",
    themeName: "GitHub Light",
    theme: "github-light" as const,
    showLineNumbers: true,
    wrapLongLines: false,
    fontSizePx: 14,
  };

  it("renders title, theme name, inactive light badge and the preview code", async () => {
    const { container } = render(
      wrapIntl(<ThemePreviewCard {...base} mode="light" isActive={false} />),
    );
    await settle(300);
    expect(container.textContent).toContain("浅色主题");
    expect(container.textContent).toContain("GitHub Light");
    expect(container.textContent).toContain("浅色");
    expect(container.textContent).not.toContain("当前生效");
    expect(deepText(container)).toContain("需求澄清与跟踪");
    expect(deepText(container)).toContain("待评审");
    expect(container.querySelector("[data-language='json']")).not.toBeNull();
  });

  it("shows the active badge instead of the mode badge when active", () => {
    const { container } = render(wrapIntl(<ThemePreviewCard {...base} mode="dark" isActive />));
    expect(container.textContent).toContain("当前生效");
    expect(container.textContent).not.toContain("深色");
  });

  it("preview surface follows the picked code theme, not the card mode", () => {
    const { container } = render(
      wrapIntl(
        <ThemePreviewCard
          {...base}
          mode="light"
          theme="github-dark"
          themeName="GitHub Dark"
          isActive={false}
        />,
      ),
    );
    const styled = Array.from(container.querySelectorAll<HTMLElement>("[style]")).find(
      (element) => element.style.getPropertyValue("--color-background") !== "",
    );
    expect(styled?.style.getPropertyValue("--color-background")).toBe("var(--zai-dark-background)");
    expect(styled?.style.getPropertyValue("--color-card")).toBe("var(--zai-dark-background)");
  });

  it("uses the light surface variable for a light code theme in a dark-mode card", () => {
    const { container } = render(
      wrapIntl(<ThemePreviewCard {...base} mode="dark" theme="github-light" isActive={false} />),
    );
    const styled = Array.from(container.querySelectorAll<HTMLElement>("[style]")).find(
      (element) => element.style.getPropertyValue("--color-background") !== "",
    );
    expect(styled?.style.getPropertyValue("--color-background")).toBe(
      "var(--zai-light-background)",
    );
    expect(container.textContent).toContain("深色");
  });

  it("keeps rendering the code when line numbers and wrapping are toggled", async () => {
    const { container, rerender } = render(
      wrapIntl(<ThemePreviewCard {...base} mode="light" isActive={false} />),
    );
    await settle(300);
    expect(deepText(container)).toContain("验收可追溯");
    rerender(
      wrapIntl(
        <ThemePreviewCard
          {...base}
          mode="light"
          isActive={false}
          showLineNumbers={false}
          wrapLongLines
          fontSizePx={18}
        />,
      ),
    );
    await settle(300);
    expect(deepText(container)).toContain("验收可追溯");
    expect(deepText(container)).toContain("范围明确");
  });
});

describe("SettingsRow", () => {
  it("renders label, description and control; detail trails below in default layout", () => {
    const { container } = render(
      wrapIntl(
        <SettingsRow
          label="自动保存"
          description="变更后自动提交"
          control={<button type="button">开关</button>}
          detail={<span>详情说明</span>}
        />,
      ),
    );
    const row = container.firstElementChild!;
    expect(row.getAttribute("data-settings-search-id")).toBeNull();
    expect(row.getAttribute("tabindex")).toBeNull();
    expect(row.getAttribute("data-settings-search-highlighted")).toBeNull();
    // 默认布局：detail 在整行控件区之后（ DOM 顺序在 control 之后）
    const text = row.textContent ?? "";
    expect(text.indexOf("开关")).toBeLessThan(text.indexOf("详情说明"));
    expect(text).toContain("自动保存");
    expect(text).toContain("变更后自动提交");
  });

  it("places detail inline before the control in wide layout", () => {
    const { container } = render(
      wrapIntl(
        <SettingsRow
          label="字体大小"
          control={<button type="button">字号控件</button>}
          detail={<span>宽布局详情</span>}
          controlLayout="wide"
        />,
      ),
    );
    const text = container.textContent ?? "";
    expect(text.indexOf("宽布局详情")).toBeGreaterThan(-1);
    expect(text.indexOf("宽布局详情")).toBeLessThan(text.indexOf("字号控件"));
  });

  it("omits description and detail slots when not provided", () => {
    const { container } = render(
      wrapIntl(<SettingsRow label="只有标题" control={<span>控件本体</span>} />),
    );
    expect(container.textContent).toContain("只有标题");
    expect(container.textContent).toContain("控件本体");
    expect(
      container.firstElementChild?.getAttribute("data-settings-search-highlighted"),
    ).toBeNull();
  });

  it("is focusable via tabindex when a search id is given but not highlighted without a target", () => {
    const { container } = render(
      wrapIntl(
        <SettingsRow
          searchId={"settings.themeMode" as SettingsSearchId}
          label="界面主题"
          control={<span>主题控件</span>}
        />,
      ),
    );
    const row = container.querySelector<HTMLElement>("[data-settings-search-id]")!;
    expect(row.getAttribute("data-settings-search-id")).toBe("settings.themeMode");
    expect(row.tabIndex).toBe(-1);
    expect(row.getAttribute("data-settings-search-highlighted")).toBeNull();
  });

  it("highlights and scrolls to the row when the search target matches, then expires", async () => {
    vi.useFakeTimers();
    const scrollIntoView = vi.fn();
    HTMLElement.prototype.scrollIntoView = scrollIntoView;
    const target = { id: "settings.themeMode" as SettingsSearchId };
    const { container } = render(
      wrapIntl(
        <SettingsSearchTargetContext.Provider value={target}>
          <SettingsRow
            searchId={"settings.themeMode" as SettingsSearchId}
            label="界面主题"
            control={<span>主题控件</span>}
          />
        </SettingsSearchTargetContext.Provider>,
      ),
    );
    const row = container.querySelector<HTMLElement>("[data-settings-search-id]")!;
    expect(scrollIntoView).toHaveBeenCalledWith({ block: "center", behavior: "instant" });
    expect(row.getAttribute("data-settings-search-highlighted")).toBe("true");
    expect(document.activeElement).toBe(row);
    // 高亮只停留一轮提示，导航目标本身不清除
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2001);
    });
    expect(row.getAttribute("data-settings-search-highlighted")).toBeNull();
    expect(row.getAttribute("data-settings-search-id")).toBe("settings.themeMode");
  });

  it("does not highlight a different row under the same target", async () => {
    const scrollIntoView = vi.fn();
    HTMLElement.prototype.scrollIntoView = scrollIntoView;
    const target = { id: "settings.themeMode" as SettingsSearchId };
    const { container } = render(
      wrapIntl(
        <SettingsSearchTargetContext.Provider value={target}>
          <SettingsRow
            searchId={"settings.fontSize" as SettingsSearchId}
            label="代码字号"
            control={<span>字号控件</span>}
          />
        </SettingsSearchTargetContext.Provider>,
      ),
    );
    const row = container.querySelector<HTMLElement>("[data-settings-search-id]")!;
    await flush();
    expect(scrollIntoView).not.toHaveBeenCalled();
    expect(row.getAttribute("data-settings-search-highlighted")).toBeNull();
  });
});

describe("SettingsGroupCard", () => {
  it("wraps rows in a card without adding its own text", () => {
    const { container } = render(
      wrapIntl(
        <SettingsGroupCard>
          <SettingsRow
            searchId={"settings.themeMode" as SettingsSearchId}
            label="第一行"
            control={<span>一</span>}
          />
          <SettingsRow
            searchId={"settings.fontSize" as SettingsSearchId}
            label="第二行"
            control={<span>二</span>}
          />
        </SettingsGroupCard>,
      ),
    );
    expect(container.querySelectorAll("[data-settings-search-id]")).toHaveLength(2);
    expect(container.textContent).toContain("第一行");
    expect(container.textContent).toContain("第二行");
  });
});

describe("SettingsSidebarButton", () => {
  it("renders icon, label as aria-label and visible text, defaults to type=button", () => {
    const onClick = vi.fn();
    const { container } = render(
      wrapIntl(
        <SettingsSidebarButton icon={Cog} label="外观" onClick={onClick}>
          外观
        </SettingsSidebarButton>,
      ),
    );
    const button = container.querySelector<HTMLButtonElement>("button")!;
    expect(button.getAttribute("aria-label")).toBe("外观");
    expect(button.getAttribute("type")).toBe("button");
    expect(button.textContent).toContain("外观");
    click(button);
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("falls back to the label text when no children are given and marks active state", () => {
    const { container } = render(
      wrapIntl(<SettingsSidebarButton icon={FolderKanban} label="项目配置" active />),
    );
    const button = container.querySelector<HTMLButtonElement>("button")!;
    expect(button.textContent).toContain("项目配置");
    expect(button.className).toContain("bg-surface-hover");
    expect(button.className).toContain("text-foreground");
  });

  it("preserves submit type and disabled state from button props", () => {
    const { container } = render(
      wrapIntl(<SettingsSidebarButton icon={Cog} label="保存" type="submit" disabled />),
    );
    const button = container.querySelector<HTMLButtonElement>("button")!;
    expect(button.getAttribute("type")).toBe("submit");
    expect(button.disabled).toBe(true);
  });

  it("merges a custom className onto the button", () => {
    const { container } = render(
      wrapIntl(<SettingsSidebarButton icon={Cog} label="外观" className="custom-nav-item" />),
    );
    expect(container.querySelector("button")?.className).toContain("custom-nav-item");
  });
});

describe("SettingsPageFrame", () => {
  it("lays out back, search, navigation, footer, help, header and children slots", () => {
    const navRef = { current: null as HTMLElement | null };
    const { container } = render(
      wrapIntl(
        <SettingsPageFrame
          rootProps={{ "data-testid": "settings-frame", "data-active-section": "appearance" }}
          backButton={<button type="button">返回</button>}
          search={<span>搜索区</span>}
          navigation={<button type="button">外观导航</button>}
          navigationRef={navRef}
          navigationLabel="设置目录"
          footer={<span>页脚区</span>}
          help={<span>帮助区</span>}
          header={<span>页眉标题</span>}
        >
          <p>正文内容</p>
        </SettingsPageFrame>,
      ),
    );
    const root = container.querySelector("[data-testid='settings-frame']")!;
    expect(root.getAttribute("data-active-section")).toBe("appearance");
    const nav = container.querySelector("nav")!;
    expect(nav.getAttribute("aria-label")).toBe("设置目录");
    expect(nav.getAttribute("data-settings-navigation")).toBe("");
    expect(navRef.current).toBe(nav);
    for (const text of ["返回", "搜索区", "外观导航", "页脚区", "帮助区", "页眉标题", "正文内容"]) {
      expect(container.textContent).toContain(text);
    }
    expect(container.querySelector("[data-settings-content-frame='true']")).not.toBeNull();
  });

  it("omits the search slot wrapper when no search node is provided", () => {
    const { container } = render(
      wrapIntl(
        <SettingsPageFrame
          navigation={<span>仅导航</span>}
          navigationLabel="目录"
          help={<span>?</span>}
        >
          <p>正文</p>
        </SettingsPageFrame>,
      ),
    );
    expect(container.textContent).toContain("仅导航");
    expect(container.textContent).toContain("正文");
    expect(container.querySelector("[data-testid='settings-frame']")).toBeNull();
  });
});
