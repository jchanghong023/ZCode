// @vitest-environment jsdom
import { act } from "react";
import { afterEach, expect, it, vi } from "bun:test";
import { WorkflowTimeline } from "../../../packages/ui/src/components/workflow-timeline/WorkflowTimeline.js";
import { WorkflowTimelineScrollbar } from "../../../packages/ui/src/components/workflow-timeline/WorkflowTimelineLedge.js";
import { STATION_PITCH } from "../../../packages/ui/src/components/workflow-timeline/timeline-geometry.js";
import { PEN_GAP_MS } from "../../../packages/ui/src/components/workflow-timeline/use-typewriter.js";
import { click, intl, makeModel, makeStation } from "../ui-workflow-views/fixtures.js";
import { render } from "../support/render.js";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const sel = (id: string) => `[data-testid="workflow-timeline-${id}"]`;
const lampIndexes = (root: ParentNode | null) =>
  [...(root?.querySelectorAll(sel("ledge-lamp")) ?? [])].map((el) =>
    el.getAttribute("data-station-index"),
  );

function press(target: Element, key: string) {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
  act(() => {
    target.dispatchEvent(event);
  });
  return event.defaultPrevented;
}

it("镜头飞向运行站时不在右檐重复显示；用户滚动接手后两侧灯可重新取景", () => {
  vi.useFakeTimers();
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => setTimeout(() => cb(0), 16));
  vi.stubGlobal("cancelAnimationFrame", clearTimeout);
  const width = vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(520);
  const content = vi.spyOn(Element.prototype, "scrollWidth", "get").mockReturnValue(1896);
  const scrollTo = vi.fn<(options: ScrollToOptions) => void>();
  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => ({ matches: false })),
  );
  // jsdom 没有原生滚动：只记录镜头请求，实际滚动位置由后面的用户滚动事件提供。
  const originalScrollTo = Object.getOwnPropertyDescriptor(Element.prototype, "scrollTo");
  Object.defineProperty(Element.prototype, "scrollTo", { configurable: true, value: scrollTo });
  try {
    const stations = Array.from({ length: 10 }, (_, i) =>
      makeStation({
        naming: { id: `station-${i}`, name: `任务 ${i}` },
        status: i === 7 ? "running" : i === 1 ? undefined : "pending",
        ...(i === 2 ? { hole: { siteId: "open", state: "open" as const } } : {}),
      }),
    );
    const model = makeModel(stations);
    const view = render(intl(<WorkflowTimeline model={model} />));
    const { container } = view;
    const scroller = container.querySelector<HTMLDivElement>(sel("scroller"))!;
    const ledge = (side: string) => container.querySelector(sel(`ledge-${side}`));
    const bar = () => container.querySelector(sel("scrollbar"));
    const go = (left: number) =>
      act(() => {
        scroller.scrollLeft = left;
        scroller.dispatchEvent(new Event("scroll"));
        vi.advanceTimersByTime(16);
      });

    expect(scrollTo).toHaveBeenLastCalledWith({ left: 1168, behavior: "smooth" });
    expect(scroller.getAttribute("data-timeline-fade")).toBe("right");
    expect(lampIndexes(ledge("right"))).toEqual(["2", "3", "4"]);
    expect(ledge("right")?.querySelector(sel("ledge-more"))?.textContent).toBe("+4");
    expect(container.querySelectorAll(sel("station"))[7]?.hasAttribute("data-station-folded")).toBe(
      false,
    );
    expect(ledge("left")).toBeNull();

    go(650);
    expect(lampIndexes(ledge("right"))).not.toContain("7");
    go(610); // 与飞行方向相反：用户接手，目标站也应折回檐上。
    expect(lampIndexes(ledge("right"))).toContain("7");
    go(650);
    expect(scroller.getAttribute("data-timeline-fade")).toBe("both");
    expect(scroller.style.maskImage).toContain("linear-gradient");
    expect(lampIndexes(ledge("left"))).toEqual(["1", "2", "3"]);
    expect(ledge("left")?.firstElementChild?.textContent).toBe("+1");
    const earlier = ledge("left")!.querySelector("button")!;
    expect(earlier.getAttribute("aria-label")).toMatch(/^任务 1 · .+/);
    expect(earlier.querySelector("[data-lamp]")?.getAttribute("data-lamp")).toBe("pending");
    expect(ledge("left")?.querySelector('[data-station-index="2"] .wf-lamp-hole')).not.toBeNull();
    expect(bar()?.getAttribute("aria-valuenow")).toBe("47");
    expect(bar()?.getAttribute("data-scrolling")).toBe("true");
    act(() => vi.advanceTimersByTime(800));
    expect(bar()?.hasAttribute("data-scrolling")).toBe(false);
    expect(scrollTo).toHaveBeenCalledTimes(1);

    expect(press(scroller, "ArrowLeft")).toBe(false);
    expect(press(earlier, "Enter")).toBe(false);
    expect(press(earlier, "ArrowLeft")).toBe(true);
    expect(scrollTo).toHaveBeenLastCalledWith({ left: 650 - STATION_PITCH, behavior: "smooth" });
    expect(press(container.querySelectorAll(sel("station"))[5]!, "ArrowRight")).toBe(true);
    expect(scrollTo).toHaveBeenLastCalledWith({ left: 650 + STATION_PITCH, behavior: "smooth" });
    click(earlier);
    expect(scrollTo).toHaveBeenLastCalledWith({ left: 16, behavior: "smooth" });

    go(1376);
    expect(scroller.getAttribute("data-timeline-fade")).toBe("left");
    expect(bar()?.getAttribute("aria-valuenow")).toBe("100");
    expect(ledge("right")).toBeNull();

    vi.stubGlobal(
      "matchMedia",
      vi.fn(() => ({ matches: true })),
    );
    view.rerender(intl(<WorkflowTimeline model={{ ...model, runningIndex: 9 }} />));
    expect(scrollTo).toHaveBeenLastCalledWith({ left: 1552, behavior: "auto" });
    width.mockReturnValue(1896);
    content.mockReturnValue(1896);
    go(0);
    expect(bar()).toBeNull();
    expect(press(container.querySelectorAll(sel("station"))[5]!, "ArrowRight")).toBe(false);
  } finally {
    if (originalScrollTo === undefined) Reflect.deleteProperty(Element.prototype, "scrollTo");
    else Object.defineProperty(Element.prototype, "scrollTo", originalScrollTo);
  }
});

it("草稿晚挂滚动层，笔揭示新站时镜头贴其右缘而非居中，落地后显示早期站", () => {
  vi.useFakeTimers();
  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => ({ matches: true })),
  );
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => setTimeout(() => cb(0), 16));
  vi.stubGlobal("cancelAnimationFrame", clearTimeout);
  vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(240);
  vi.spyOn(Element.prototype, "scrollWidth", "get").mockImplementation(function (this: Element) {
    return Math.max(
      240,
      Number.parseFloat((this.firstElementChild as HTMLElement | null)?.style.width ?? "") || 0,
    );
  });
  const model = makeModel([], { draft: { agents: 0 }, runningIndex: undefined });
  const view = render(intl(<WorkflowTimeline model={model} />));
  expect(view.container.querySelector(sel("scroller"))).toBeNull();
  const stations = ["甲", "乙", "丙"].map((name) => makeStation({ naming: { id: name, name } }));
  view.rerender(intl(<WorkflowTimeline model={makeModel(stations, { draft: model.draft! })} />));
  const scroller = view.container.querySelector<HTMLDivElement>(sel("scroller"))!;
  const scrollTo = vi.fn();
  scroller.scrollTo = scrollTo;
  expect(scroller.querySelectorAll(sel("station"))).toHaveLength(1);
  expect(view.container.querySelector(sel("scrollbar"))).toBeNull();
  act(() => vi.advanceTimersByTime(PEN_GAP_MS));
  expect(scrollTo).toHaveBeenLastCalledWith({ left: 120, behavior: "auto" });
  expect(scroller.querySelectorAll(sel("station"))).toHaveLength(2);
  act(() => vi.advanceTimersByTime(PEN_GAP_MS));
  expect(scrollTo).toHaveBeenLastCalledWith({ left: 312, behavior: "auto" });
  expect(scroller.querySelectorAll(sel("station"))[2]?.hasAttribute("data-station-folded")).toBe(
    false,
  );
  act(() => {
    scroller.scrollLeft = 312;
    scroller.dispatchEvent(new Event("scroll"));
    vi.advanceTimersByTime(16);
  });
  expect(lampIndexes(view.container.querySelector(sel("ledge-left")))).toEqual(["0", "1"]);
  expect(view.container.querySelector('[role="scrollbar"]')?.getAttribute("aria-valuenow")).toBe(
    "100",
  );
});

function pointer(target: Element, type: string, pointerId: number, clientX: number) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX });
  Object.defineProperty(event, "pointerId", { value: pointerId });
  act(() => {
    target.dispatchEvent(event);
  });
  return event;
}

it("点轨道翻一屏且不折叠宿主；拖拇指按比例滚动，取消时停止并释放捕获", () => {
  const scrollBy = vi.fn();
  const scroller = Object.assign(document.createElement("div"), { scrollBy, scrollLeft: 250 });
  const scrollRef: { current: HTMLDivElement | null } = { current: scroller };
  const hostClick = vi.fn();
  const outer = (scrollWidth: number) =>
    intl(
      <div onClick={hostClick}>
        <WorkflowTimelineScrollbar
          scrollRef={scrollRef}
          viewport={{
            clientWidth: 200,
            scrollWidth,
            scrollLeft: scroller.scrollLeft,
            scrolling: false,
          }}
        />
      </div>,
    );
  const view = render(outer(200));
  expect(view.container.querySelector('[role="scrollbar"]')).toBeNull();
  view.rerender(outer(1000));
  const track = view.container.querySelector<HTMLDivElement>('[role="scrollbar"]')!;
  const thumb = track.querySelector<HTMLSpanElement>(sel("scrollbar-thumb"))!;
  const releasePointerCapture = vi.fn();
  const setPointerCapture = vi.fn();
  const hasPointerCapture = vi.fn(() => true);
  Object.assign(thumb, { releasePointerCapture, setPointerCapture, hasPointerCapture });
  vi.spyOn(track, "getBoundingClientRect").mockReturnValue(new DOMRect(20, 0, 200, 2));

  pointer(track, "pointerdown", 1, 30);
  expect(scrollBy).toHaveBeenLastCalledWith({ left: -200, behavior: "smooth" });
  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => ({ matches: true })),
  );
  pointer(track, "pointerdown", 1, 210);
  expect(scrollBy).toHaveBeenLastCalledWith({ left: 200, behavior: "auto" });
  click(track);
  expect(hostClick).not.toHaveBeenCalled();

  pointer(thumb, "pointermove", 1, 120);
  expect(scroller.scrollLeft).toBe(250);
  expect(pointer(thumb, "pointerdown", 1, 90).defaultPrevented).toBe(true);
  expect(setPointerCapture).toHaveBeenCalledWith(1);
  expect(track.getAttribute("data-dragging")).toBe("true");
  expect(scrollBy).toHaveBeenCalledTimes(2);
  pointer(thumb, "pointermove", 2, 140);
  expect(scroller.scrollLeft).toBe(250);
  pointer(thumb, "pointerup", 2, 140);
  expect(track.getAttribute("data-dragging")).toBe("true");
  pointer(thumb, "pointermove", 1, 120);
  expect(scroller.scrollLeft).toBe(400);
  pointer(thumb, "pointercancel", 1, 120);
  expect(releasePointerCapture).toHaveBeenCalledWith(1);
  expect(track.hasAttribute("data-dragging")).toBe(false);
  pointer(thumb, "pointermove", 1, 150);
  expect(scroller.scrollLeft).toBe(400);
  click(thumb);
  expect(hostClick).not.toHaveBeenCalled();

  pointer(thumb, "pointerdown", 3, 90);
  scrollRef.current = null;
  pointer(thumb, "pointermove", 3, 120);
  hasPointerCapture.mockReturnValue(false);
  pointer(thumb, "pointerup", 3, 120);
  expect(track.hasAttribute("data-dragging")).toBe(false);
  expect(releasePointerCapture).toHaveBeenCalledTimes(1);
  pointer(track, "pointerdown", 3, 30);
  expect(scrollBy).toHaveBeenCalledTimes(2);
});
