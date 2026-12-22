// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "bun:test";
import { initProjectFlow, mountShell } from "../ui-project-flows/fixtures.js";
import {
  buttonByLabel,
  buttonByText,
  click,
  deferred,
  flush,
  makeRequirement,
  makeSource,
  makeView,
  wait,
} from "../ui-projects/helpers.js";
import { setControlValue } from "../ui-workbench/helpers.js";

const observers = new Map<Element, Set<() => void>>();

beforeEach(() => {
  initProjectFlow();
  vi.spyOn(Element.prototype, "clientWidth", "get").mockImplementation(function (this: Element) {
    return this.getAttribute("aria-label") === "需求表格" ? 960 : 0;
  });
  vi.stubGlobal(
    "ResizeObserver",
    class {
      private targets = new Set<Element>();
      constructor(private readonly measure: () => void) {}
      observe(target: Element) {
        const callbacks = observers.get(target) ?? new Set<() => void>();
        callbacks.add(this.measure);
        observers.set(target, callbacks);
        this.targets.add(target);
      }
      unobserve(target: Element) {
        observers.get(target)?.delete(this.measure);
        this.targets.delete(target);
      }
      disconnect() {
        for (const target of this.targets) this.unobserve(target);
      }
    },
  );
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  observers.clear();
});

async function openList(container: HTMLElement) {
  await flush();
  click(buttonByText(container.querySelector("nav")!, "需求共创"));
  await flush();
  const viewport = container.querySelector<HTMLElement>('[aria-label="需求表格"]')!;
  expect(viewport.closest("[hidden], [inert]")).toBeNull();
  return viewport;
}

const selectedTab = (container: ParentNode) =>
  container.querySelector<HTMLElement>("[role='tab'][aria-selected='true']");

it("clicks at the pagination boundaries without jumping and keeps the clamped page after the list grows back", async () => {
  const requirements = Array.from({ length: 21 }, (_, index) =>
    makeRequirement({
      id: `IR${index + 1}`,
      title: `导出任务 #${index + 1}`,
      createdAt: new Date(Date.UTC(2026, 10, index + 1)).toISOString(),
    }),
  );
  const initial = makeView({ requirements });
  const source = makeSource(initial);
  const { container } = mountShell(source);
  const viewport = await openList(container);
  const pageLabel = () =>
    container.querySelector('[aria-label="需求分页"] [role="status"]')?.textContent;
  const firstRow = () => viewport.querySelector("tbody tr")?.textContent;
  const previous = buttonByLabel(container, "上一页");
  const next = buttonByLabel(container, "下一页");
  viewport.scrollTop = 75;
  click(previous);
  expect(pageLabel()).toContain("第 1 页，共 2 页");
  expect(firstRow()).toContain("导出任务 #21");
  expect(viewport.scrollTop).toBe(75);

  click(next);
  expect(viewport.scrollTop).toBe(0);
  expect(pageLabel()).toContain("第 2 页，共 2 页");
  expect(firstRow()).toContain("导出任务 #1");
  viewport.scrollTop = 37;
  click(next);
  expect(pageLabel()).toContain("第 2 页，共 2 页");
  expect(viewport.scrollTop).toBe(37);

  vi.mocked(source.refreshProjects)
    .mockResolvedValueOnce({
      ...initial,
      revision: initial.revision + 1,
      requirements: requirements.slice(1),
    })
    .mockResolvedValueOnce({ ...initial, revision: initial.revision + 2 });
  click(buttonByText(container, "刷新项目"));
  await flush();
  expect(pageLabel()).toBeUndefined();
  expect(firstRow()).toContain("导出任务 #21");
  click(buttonByText(container, "刷新项目"));
  await flush();
  expect(pageLabel()).toContain("第 1 页，共 2 页");
  expect(firstRow()).toContain("导出任务 #21");
});

it("does not discard the sticky column edges when a temporarily hidden list reports zero width", async () => {
  const { container } = mountShell(makeSource());
  const viewport = await openList(container);
  let width = 960;
  vi.spyOn(viewport, "clientWidth", "get").mockImplementation(() => width);
  vi.spyOn(viewport, "scrollWidth", "get").mockReturnValue(1160);
  viewport.style.setProperty("--actions-width", "152px");
  const edges = () => [
    viewport.hasAttribute("data-scrolled-start"),
    viewport.hasAttribute("data-scrolled-end"),
  ];
  const scrollTo = (left: number) =>
    act(() => {
      viewport.scrollLeft = left;
      viewport.dispatchEvent(new Event("scroll"));
    });
  scrollTo(0);
  expect(edges()).toEqual([false, true]);
  scrollTo(200);
  expect(edges()).toEqual([true, false]);
  click(buttonByText(container.querySelector("nav")!, "项目总览"));
  await flush();
  expect(viewport.closest("[hidden]")).not.toBeNull();
  width = 0;
  act(() => observers.get(viewport)?.forEach((measure) => measure()));
  expect(edges()).toEqual([true, false]);
  width = 960;
  await openList(container);
  scrollTo(100);
  expect(edges()).toEqual([true, true]);
});

it("hands focus from a row menu to its document tab, reveals an obscured row, and respects manual scrolling", async () => {
  const first = makeRequirement();
  const second = makeRequirement({ id: "IR002", title: "审计下载" });
  const { container } = mountShell(makeSource(makeView({ requirements: [first, second] })));
  const viewport = await openList(container);
  const table = viewport.querySelector("table")!;
  viewport.style.overflowY = "auto";
  table.tHead!.style.position = "sticky";
  const scrollBy = vi.fn();
  Object.defineProperty(viewport, "scrollBy", { value: scrollBy });
  vi.spyOn(viewport, "clientHeight", "get").mockReturnValue(300);
  vi.spyOn(viewport, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 100, 960, 300));
  vi.spyOn(table.tHead!, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 100, 960, 50));
  let transition = deferred<void>();
  class SplitTransition {
    readonly transitionProperty = "flex-grow";
    readonly finished = transition.promise;
  }
  vi.stubGlobal("CSSTransition", SplitTransition);
  const animations = Object.getOwnPropertyDescriptor(Element.prototype, "getAnimations");
  Object.defineProperty(Element.prototype, "getAnimations", {
    configurable: true,
    value: () => [new SplitTransition()],
  });
  onTestFinished(() => {
    if (animations) Object.defineProperty(Element.prototype, "getAnimations", animations);
    else Reflect.deleteProperty(Element.prototype, "getAnimations");
  });

  async function openFromMenu(title: string, rect: DOMRect) {
    const menu = buttonByLabel(container, `更多操作 · ${title}`);
    vi.spyOn(menu.closest("tr")!, "getBoundingClientRect").mockReturnValue(rect);
    click(menu);
    await flush();
    const options = document.querySelector('[role="dialog"][aria-label="更多操作"]')!;
    click(buttonByText(options, "查看文档"));
    for (
      let attempt = 0;
      !selectedTab(container)?.textContent?.includes(title) && attempt < 5;
      attempt++
    ) {
      await wait(0);
    }
    const active = selectedTab(container);
    expect(active?.textContent).toContain(title);
    expect(document.activeElement).toBe(active);
    const frames = deferred<void>();
    requestAnimationFrame(() => requestAnimationFrame(() => frames.resolve()));
    await act(async () => {
      await frames.promise;
    });
    expect(scrollBy).not.toHaveBeenCalled();
    return active!;
  }

  await openFromMenu(first.title, new DOMRect(0, 382, 960, 48));
  transition.reject(new DOMException("Transition interrupted by panel layout", "AbortError"));
  await flush();
  expect(scrollBy).toHaveBeenCalledExactlyOnceWith({ top: 30, behavior: "instant" });
  scrollBy.mockClear();
  transition = deferred<void>();
  const current = await openFromMenu(second.title, new DOMRect(0, 125, 960, 48));
  act(() => viewport.dispatchEvent(new WheelEvent("wheel", { bubbles: true })));
  transition.resolve();
  await flush();
  expect(scrollBy).not.toHaveBeenCalled();
  expect(selectedTab(container)).toBe(current);

  const strip = container.querySelector("[data-side-pane-tabs-viewport]")!;
  const reveal = vi.spyOn(HTMLElement.prototype, "scrollIntoView");
  act(() => observers.get(strip)?.forEach((measure) => measure()));
  expect(reveal.mock.contexts).toEqual([current.closest("[data-side-pane-tab-id]")]);
  expect(reveal).toHaveBeenCalledWith({ block: "nearest", inline: "nearest" });
});

it("restores the solution entrance rather than the default requirements entrance after a conversation is unavailable", async () => {
  const group = makeRequirement({
    sessions: [
      { projectId: "project-a", irId: "IR001", phase: "requirements", sessionId: "requirements-1" },
      { projectId: "project-a", irId: "IR001", phase: "solution", sessionId: "solution-1" },
    ],
    basis: { id: "basis-v1", version: 1, landed: true, requiresAcknowledgement: false },
  });
  const view = makeView({ requirements: [group], materials: [] });
  const source = makeSource(view); // The projection advertises sessions; the local transport cannot resolve them.
  const { container } = mountShell(source);
  await openList(container);
  const requirements = buttonByLabel(container, "讨论需求 · 导出记录");
  const menu = buttonByLabel(container, "更多操作 · 导出记录");
  const rectangle = new DOMRect(0, 0, 100, 32);
  for (const entry of [requirements, menu]) {
    vi.spyOn(entry, "getClientRects").mockReturnValue(
      Object.assign([rectangle], { item: (i: number) => (i === 0 ? rectangle : null) }),
    );
  }
  click(menu);
  await flush();
  click(buttonByLabel(document.body, "讨论方案 · 导出记录"));
  await flush();
  const workspace = container.querySelector<HTMLElement>('[data-testid="aireq-agent-workspace"]')!;
  expect(workspace.querySelector('[role="status"]')?.textContent).toBe("当前会话暂不可用。");
  expect(buttonByText(workspace, "切换到需求 Agent")).not.toBeDisabled();
  expect(workspace.textContent).toContain("暂无文档");
  click(buttonByText(workspace, "查看文档"));
  await flush();
  const tab = selectedTab(container);
  expect(tab?.textContent).toContain(group.title);
  expect(document.activeElement).toBe(tab);
  click(buttonByLabel(container, "返回需求共创"));
  await flush();
  expect(document.activeElement).toBe(menu);
  expect(container.querySelector('[data-testid="aireq-agent-workspace"]')).toBeNull();
});

it("starts each document overview search fresh after dismissal or activating a result", async () => {
  const first = makeRequirement();
  const second = makeRequirement({ id: "IR002", title: "审计下载" });
  const { container } = mountShell(makeSource(makeView({ requirements: [first, second] })));
  await openList(container);
  click(buttonByLabel(container, `查看文档 · ${first.title}`));
  await flush();
  click(buttonByLabel(container, `查看文档 · ${second.title}`));
  await flush();
  const current = selectedTab(container);
  expect(current?.textContent).toContain(second.title);
  const overview = buttonByLabel(container, "标签总览");
  click(overview);
  await flush();
  const search = () => document.querySelector<HTMLInputElement>('input[placeholder="搜索标签…"]')!;
  setControlValue(search(), first.id.toLowerCase());
  await flush();
  const options = () =>
    [...document.querySelectorAll('[role="option"]')].map((option) => option.textContent);
  expect(options()).toEqual([expect.stringContaining(first.title)]);
  act(() =>
    search().dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    ),
  );
  await wait(0);
  expect(search()).toBeNull();
  expect(selectedTab(container)).toBe(current);
  expect(document.activeElement).toBe(overview);
  click(overview);
  await flush();
  expect(search().value).toBe("");
  expect(options()).toEqual([
    expect.stringContaining(first.title),
    expect.stringContaining(second.title),
  ]);
  setControlValue(search(), first.id);
  await flush();
  click(document.querySelector('[role="option"]'));
  await wait(0);
  expect(selectedTab(container)?.textContent).toContain(first.title);
  expect(search()).toBeNull();
  click(overview);
  await flush();
  expect(search().value).toBe("");
  expect(options()).toEqual([
    expect.stringContaining(first.title),
    expect.stringContaining(second.title),
  ]);
});
