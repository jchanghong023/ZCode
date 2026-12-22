// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "bun:test";
import { render } from "../support/render.js";
import { SettingsSearch } from "../../../packages/ui/src/settings-search/SettingsSearch.js";
import {
  SettingsSearchTargetContext,
  useSettingsSearchTarget,
} from "../../../packages/ui/src/settings-search/SettingsSearchTarget.js";
import type { SettingsSearchSection } from "../../../packages/ui/src/settings-search/contract.js";
import type { SettingsSearchId } from "../../../packages/ui/src/settings-search/settingsSearchIndex.js";
import {
  click,
  flush,
  keydown,
  pickItem,
  polyfillDom,
  settle,
  setInputValue,
  wrapIntl,
} from "./harness.js";

polyfillDom();

const sections: readonly SettingsSearchSection[] = [
  { id: "appearance", label: "外观" },
  {
    id: "projects",
    label: "项目配置",
    items: [{ id: "aireq.extra-row", label: "专属设置行", keywords: ["zhuanshu"] }],
  },
];

function openDialog(container: HTMLElement): HTMLElement {
  const trigger = container.querySelector<HTMLElement>("[data-testid='settings-search-open']")!;
  click(trigger);
  return document.body.querySelector<HTMLElement>("[data-testid='settings-search-dialog']")!;
}

function searchInput(): HTMLInputElement {
  return document.body.querySelector<HTMLInputElement>("[data-testid='settings-search-input']")!;
}

function resultValues(): string[] {
  return Array.from(document.body.querySelectorAll("[data-settings-search-result]")).map(
    (element) => element.getAttribute("data-settings-search-result") ?? "",
  );
}

beforeEach(() => {
  HTMLElement.prototype.scrollIntoView = vi.fn();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("SettingsSearch trigger", () => {
  it("renders a search trigger labeled with the search title", () => {
    const { container } = render(
      wrapIntl(<SettingsSearch sections={sections} onSelect={vi.fn()} />),
    );
    const trigger = container.querySelector<HTMLButtonElement>(
      "[data-testid='settings-search-open']",
    )!;
    expect(trigger.getAttribute("aria-label")).toBe("搜索设置");
    expect(trigger.textContent).toContain("搜索设置");
    expect(document.body.querySelector("[data-testid='settings-search-dialog']")).toBeNull();
  });

  it("compact mode keeps the label available to assistive tech without visible text", () => {
    const { container } = render(
      wrapIntl(<SettingsSearch sections={sections} onSelect={vi.fn()} compact />),
    );
    const trigger = container.querySelector<HTMLButtonElement>(
      "[data-testid='settings-search-open']",
    )!;
    expect(trigger.getAttribute("aria-label")).toBe("搜索设置");
    const label = Array.from(trigger.querySelectorAll("span")).find(
      (span) => span.textContent === "搜索设置",
    );
    expect(label?.className).toContain("sr-only");
  });
});

describe("SettingsSearch dialog browsing", () => {
  it("opens with every section, appearance item and extra item listed", async () => {
    const { container } = render(
      wrapIntl(<SettingsSearch sections={sections} onSelect={vi.fn()} />),
    );
    const dialog = openDialog(container);
    await flush();
    expect(dialog).not.toBeNull();
    expect(searchInput().getAttribute("placeholder")).toBe("搜索设置");
    expect(resultValues()).toEqual([
      "appearance",
      "settings.themeMode",
      "settings.uiFontSize",
      "settings.lightTheme",
      "settings.darkTheme",
      "settings.showLineNumbers",
      "settings.wrapLongLines",
      "settings.fontSize",
      "projects",
      "aireq.extra-row",
    ]);
    // 分区行副标题是「设置分类」，设置行副标题是所属分区名
    const bodyText = document.body.textContent ?? "";
    expect(bodyText).toContain("设置分类");
    expect(bodyText).toContain("界面主题");
    expect(bodyText).toContain("项目配置");
  });

  it("does not inject appearance items into non-appearance sections", async () => {
    const onlyProjects: readonly SettingsSearchSection[] = [{ id: "projects", label: "项目配置" }];
    const { container } = render(
      wrapIntl(<SettingsSearch sections={onlyProjects} onSelect={vi.fn()} />),
    );
    openDialog(container);
    await flush();
    expect(resultValues()).toEqual(["projects"]);
  });

  it("shows section rows with the section subheading even when an item shares the section text", async () => {
    const { container } = render(
      wrapIntl(<SettingsSearch sections={sections} onSelect={vi.fn()} />),
    );
    openDialog(container);
    await flush();
    setInputValue(searchInput(), "项目");
    await flush();
    expect(resultValues()).toEqual(["projects"]);
    const sectionRow = document.body.querySelector("[data-settings-search-result='projects']")!;
    expect(sectionRow.textContent).toContain("设置分类");

    setInputValue(searchInput(), "专属");
    await flush();
    expect(resultValues()).toEqual(["aireq.extra-row"]);
    const itemRow = document.body.querySelector("[data-settings-search-result='aireq.extra-row']")!;
    expect(itemRow.textContent).toContain("项目配置");
  });
});

describe("SettingsSearch filtering", () => {
  it("filters by setting label", async () => {
    const { container } = render(
      wrapIntl(<SettingsSearch sections={sections} onSelect={vi.fn()} />),
    );
    openDialog(container);
    await flush();
    setInputValue(searchInput(), "界面主题");
    await flush();
    expect(resultValues()).toEqual(["settings.themeMode"]);
  });

  it("filters by keyword alias such as pinyin initials", async () => {
    const { container } = render(
      wrapIntl(<SettingsSearch sections={sections} onSelect={vi.fn()} />),
    );
    openDialog(container);
    await flush();
    setInputValue(searchInput(), "zhuanshu");
    await flush();
    expect(resultValues()).toEqual(["aireq.extra-row"]);
  });

  it("matches appearance descriptions as substrings", async () => {
    const { container } = render(
      wrapIntl(<SettingsSearch sections={sections} onSelect={vi.fn()} />),
    );
    openDialog(container);
    await flush();
    // 仅出现在 界面主题 的说明文案中（刷新后恢复钴蓝日间）
    setInputValue(searchInput(), "钴蓝日间");
    await flush();
    expect(resultValues()).toEqual(["settings.themeMode"]);
  });

  it("shows the empty state when nothing matches", async () => {
    const { container } = render(
      wrapIntl(<SettingsSearch sections={sections} onSelect={vi.fn()} />),
    );
    openDialog(container);
    await flush();
    setInputValue(searchInput(), "zzzzqq不存在的词");
    await flush();
    expect(resultValues()).toEqual([]);
    const empty = document.body.querySelector("[data-testid='settings-search-empty']");
    expect(empty?.textContent).toBe("未找到相关设置");
    expect(empty?.getAttribute("role")).toBe("status");
  });

  it("clear button appears with the query, clears it and refocuses the input", async () => {
    const { container } = render(
      wrapIntl(<SettingsSearch sections={sections} onSelect={vi.fn()} />),
    );
    openDialog(container);
    await flush();
    expect(document.body.querySelector("[data-testid='settings-search-clear']")).toBeNull();
    setInputValue(searchInput(), "界面主题");
    await flush();
    const clear = document.body.querySelector<HTMLElement>(
      "[data-testid='settings-search-clear']",
    )!;
    expect(clear.getAttribute("aria-label")).toBe("清空搜索");
    click(clear);
    await flush();
    expect(searchInput().value).toBe("");
    expect(resultValues()).toHaveLength(10);
    expect(document.activeElement).toBe(searchInput());
    expect(document.body.querySelector("[data-testid='settings-search-clear']")).toBeNull();
  });

  it("Escape first clears the query and only closes the dialog when the query is empty", async () => {
    const { container } = render(
      wrapIntl(<SettingsSearch sections={sections} onSelect={vi.fn()} />),
    );
    openDialog(container);
    await flush();
    setInputValue(searchInput(), "界面");
    await flush();
    keydown(document.activeElement ?? document.body, "Escape");
    await flush();
    // 第一次 Escape 只清词，弹窗仍在
    expect(document.body.querySelector("[data-testid='settings-search-dialog']")).not.toBeNull();
    expect(searchInput().value).toBe("");
    keydown(document.activeElement ?? document.body, "Escape");
    await settle(60);
    expect(document.body.querySelector("[data-testid='settings-search-dialog']")).toBeNull();
  });

  it("reopening the dialog resets the previous query", async () => {
    const { container } = render(
      wrapIntl(<SettingsSearch sections={sections} onSelect={vi.fn()} />),
    );
    openDialog(container);
    await flush();
    setInputValue(searchInput(), "界面主题");
    await flush();
    expect(resultValues()).toEqual(["settings.themeMode"]);
    keydown(document.activeElement ?? document.body, "Escape");
    await flush();
    keydown(document.activeElement ?? document.body, "Escape");
    await settle(60);
    expect(document.body.querySelector("[data-testid='settings-search-dialog']")).toBeNull();

    openDialog(container);
    await flush();
    expect(searchInput().value).toBe("");
    expect(resultValues()).toHaveLength(10);
  });
});

describe("SettingsSearch selection", () => {
  it("selecting a setting row closes the dialog and reports section and setting", async () => {
    const onSelect = vi.fn();
    const { container } = render(
      wrapIntl(<SettingsSearch sections={sections} onSelect={onSelect} />),
    );
    openDialog(container);
    await flush();
    setInputValue(searchInput(), "界面主题");
    await flush();
    const item = document.body.querySelector<HTMLElement>(
      "[data-settings-search-result='settings.themeMode']",
    )!;
    pickItem(item);
    await settle(80);
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledWith(
      expect.objectContaining({ section: "appearance", setting: "settings.themeMode" }),
    );
    expect(document.body.querySelector("[data-testid='settings-search-dialog']")).toBeNull();
  });

  it("selecting a section row reports the section without a setting", async () => {
    const onSelect = vi.fn();
    const { container } = render(
      wrapIntl(<SettingsSearch sections={sections} onSelect={onSelect} />),
    );
    openDialog(container);
    await flush();
    const item = document.body.querySelector<HTMLElement>(
      "[data-settings-search-result='projects']",
    )!;
    pickItem(item);
    await settle(80);
    expect(onSelect).toHaveBeenCalledTimes(1);
    const result = onSelect.mock.calls[0]?.[0] as { section: string; setting?: string };
    expect(result.section).toBe("projects");
    expect(result.setting).toBeUndefined();
  });

  it("selecting an extra item reports its section and setting id", async () => {
    const onSelect = vi.fn();
    const { container } = render(
      wrapIntl(<SettingsSearch sections={sections} onSelect={onSelect} />),
    );
    openDialog(container);
    await flush();
    setInputValue(searchInput(), "专属设置行");
    await flush();
    const item = document.body.querySelector<HTMLElement>(
      "[data-settings-search-result='aireq.extra-row']",
    )!;
    pickItem(item);
    await settle(80);
    expect(onSelect).toHaveBeenCalledWith(
      expect.objectContaining({ section: "projects", setting: "aireq.extra-row" }),
    );
  });

  it("does not report a selection when the dialog is closed by Escape", async () => {
    const onSelect = vi.fn();
    const { container } = render(
      wrapIntl(<SettingsSearch sections={sections} onSelect={onSelect} />),
    );
    openDialog(container);
    await flush();
    keydown(document.activeElement ?? document.body, "Escape");
    await settle(60);
    expect(onSelect).not.toHaveBeenCalled();
  });
});

describe("useSettingsSearchTarget hook", () => {
  function Probe({ id }: { id?: SettingsSearchId }) {
    const { ref, highlighted } = useSettingsSearchTarget(id);
    return (
      <div ref={ref} tabIndex={-1} data-highlighted={highlighted ? "yes" : "no"}>
        探针行
      </div>
    );
  }

  it("scrolls, focuses and highlights only while the target matches, expiring after one round", async () => {
    vi.useFakeTimers();
    const target = { id: "settings.themeMode" as SettingsSearchId };
    const { container } = render(
      wrapIntl(
        <SettingsSearchTargetContext.Provider value={target}>
          <Probe id="settings.themeMode" />
        </SettingsSearchTargetContext.Provider>,
      ),
    );
    const probe = container.querySelector<HTMLElement>("[data-highlighted]")!;
    expect(probe.getAttribute("data-highlighted")).toBe("yes");
    expect(HTMLElement.prototype.scrollIntoView).toHaveBeenCalledWith({
      block: "center",
      behavior: "instant",
    });
    expect(document.activeElement).toBe(probe);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2001);
    });
    expect(probe.getAttribute("data-highlighted")).toBe("no");
    // 焦点仍在导航目标上，不被到期清理夺走
    expect(document.activeElement).toBe(probe);
  });

  it("a fresh target object with the same id starts a new highlight round", async () => {
    vi.useFakeTimers();
    const scrollIntoView = HTMLElement.prototype.scrollIntoView as unknown as ReturnType<typeof vi.fn>;
    const first = { id: "settings.themeMode" as SettingsSearchId };
    const { container, rerender } = render(
      wrapIntl(
        <SettingsSearchTargetContext.Provider value={first}>
          <Probe id="settings.themeMode" />
        </SettingsSearchTargetContext.Provider>,
      ),
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2001);
    });
    const probe = container.querySelector<HTMLElement>("[data-highlighted]")!;
    expect(probe.getAttribute("data-highlighted")).toBe("no");
    const callsAfterFirst = scrollIntoView.mock.calls.length;

    rerender(
      wrapIntl(
        <SettingsSearchTargetContext.Provider
          value={{ id: "settings.themeMode" as SettingsSearchId }}
        >
          <Probe id="settings.themeMode" />
        </SettingsSearchTargetContext.Provider>,
      ),
    );
    expect(probe.getAttribute("data-highlighted")).toBe("yes");
    expect(scrollIntoView.mock.calls.length).toBe(callsAfterFirst + 1);
  });

  it("never highlights when asked for a different id or no id", async () => {
    const scrollIntoView = HTMLElement.prototype.scrollIntoView as unknown as ReturnType<typeof vi.fn>;
    const target = { id: "settings.themeMode" as SettingsSearchId };
    const { container } = render(
      wrapIntl(
        <SettingsSearchTargetContext.Provider value={target}>
          <Probe id="settings.fontSize" />
          <Probe />
        </SettingsSearchTargetContext.Provider>,
      ),
    );
    await flush();
    const probes = container.querySelectorAll<HTMLElement>("[data-highlighted]");
    expect(Array.from(probes).map((probe) => probe.getAttribute("data-highlighted"))).toEqual([
      "no",
      "no",
    ]);
    expect(scrollIntoView).not.toHaveBeenCalled();
  });

  it("does not highlight when there is no target at all", async () => {
    const { container } = render(wrapIntl(<Probe id="settings.themeMode" />));
    await flush();
    expect(container.querySelector("[data-highlighted='yes']")).toBeNull();
  });
});
