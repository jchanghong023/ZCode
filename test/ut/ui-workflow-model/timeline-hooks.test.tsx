// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "bun:test";
import { render } from "../support/render.js";
import {
  SLIDE_MS,
  fillGrowth,
  slideClass,
  slideStyle,
  useFillGrowth,
  type FillSlide,
} from "../../../packages/ui/src/components/workflow-timeline/use-fill-growth.js";
import {
  PEN_GAP_MS,
  PEN_MS,
  useTypewriter,
  type TypewriterState,
} from "../../../packages/ui/src/components/workflow-timeline/use-typewriter.js";
import { useTimelineViewport } from "../../../packages/ui/src/components/workflow-timeline/use-timeline-viewport.js";
import {
  faceState,
  startFaceMotion,
} from "../../../packages/ui/src/components/workflow-timeline/workflow-face-motion.js";
import { STATION_PITCH } from "../../../packages/ui/src/components/workflow-timeline/timeline-geometry.js";
import { HOLE_1, HOLE_2, makeModel, makeStation } from "./fixtures.js";

const modelOf = (ids: string[], fills: { holeId: string; from: number; to: number }[] = []) =>
  makeModel({
    stations: ids.map((id) => makeStation({ id })),
    fills: fills.map((f) => ({ name: f.holeId, ...f })),
  });

describe("fillGrowth（纯）", () => {
  const previous = { stations: 3, ids: ["a", "b", "c"], fills: [] as string[] };

  it("没有新补全头时不是生长", () => {
    expect(fillGrowth(previous, modelOf(["a", "b", "c", "d"]))).toBeUndefined();
    expect(
      fillGrowth(
        { ...previous, fills: [HOLE_1] },
        modelOf(["a", "b", "x", "c"], [{ holeId: HOLE_1, from: 2, to: 2 }]),
      ),
    ).toBeUndefined();
    expect(fillGrowth(previous, modelOf(["a", "b", "c"]))).toBeUndefined();
  });

  it("插入宽度 = 净增站数减去 after 之后新增的站，再乘站距", () => {
    expect(
      fillGrowth(previous, modelOf(["a", "b", "x", "c"], [{ holeId: HOLE_1, from: 2, to: 2 }])),
    ).toEqual({
      after: 2,
      shift: STATION_PITCH,
    });
    // 末尾同 delta 新开的站不算进滑动宽度。
    expect(
      fillGrowth(
        previous,
        modelOf(["a", "x", "b", "c", "n1", "n2"], [{ holeId: HOLE_1, from: 1, to: 1 }]),
      ),
    ).toEqual({ after: 1, shift: STATION_PITCH });
  });

  it("多个新补全头时 after 取最右者，shift 计全部插入", () => {
    expect(
      fillGrowth(
        previous,
        modelOf(
          ["a", "x", "b", "y", "c"],
          [
            { holeId: HOLE_1, from: 1, to: 1 },
            { holeId: HOLE_2, from: 3, to: 3 },
          ],
        ),
      ),
    ).toEqual({ after: 3, shift: 2 * STATION_PITCH });
  });

  it("shift ≤ 0 时不算生长（站数没增加或全是末尾追加）", () => {
    expect(
      fillGrowth(previous, modelOf(["a", "b", "c"], [{ holeId: HOLE_1, from: 1, to: 1 }])),
    ).toBeUndefined();
    expect(
      fillGrowth(previous, modelOf(["a", "b"], [{ holeId: HOLE_1, from: 1, to: 1 }])),
    ).toBeUndefined();
    expect(
      fillGrowth(previous, modelOf(["a", "b", "c", "tail"], [{ holeId: HOLE_1, from: 0, to: 0 }])),
    ).toBeUndefined();
  });
});

describe("slideClass / slideStyle", () => {
  const slide: FillSlide = { after: 2, shift: 192, key: 1 };

  it("只有 after 之后的站滑动", () => {
    expect(slideClass(2, slide)).toBeUndefined();
    expect(slideClass(3, slide)).toBe("wf-slide");
    expect(slideClass(3, undefined)).toBeUndefined();
    expect(slideStyle(3, slide)).toEqual<unknown>({ "--wf-slide": "-192px" });
    expect(slideStyle(2, slide)).toEqual({});
    expect(slideStyle(3, undefined)).toEqual({});
  });
});

describe("useFillGrowth", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("首帧不滑；检测到生长后起一班滑动，320ms 后摘掉；再次生长 key 递增再播一遍", () => {
    let slide: FillSlide | undefined;
    function Probe({ model }: { model: ReturnType<typeof modelOf> }) {
      slide = useFillGrowth(model);
      return null;
    }
    const first = modelOf(["a", "b", "c"]);
    const { rerender } = render(<Probe model={first} />);
    expect(slide).toBeUndefined();

    const grown = modelOf(["a", "b", "x", "c"], [{ holeId: HOLE_1, from: 2, to: 2 }]);
    rerender(<Probe model={grown} />);
    expect(slide).toEqual({ after: 2, shift: STATION_PITCH, key: 1 });

    // 第一班还没播完又生长：key 递增，动画重播一遍。
    const grown2 = modelOf(
      ["a", "b", "x", "c", "y", "d"],
      [
        { holeId: HOLE_1, from: 2, to: 2 },
        { holeId: HOLE_2, from: 4, to: 4 },
      ],
    );
    rerender(<Probe model={grown2} />);
    expect(slide).toEqual({ after: 4, shift: STATION_PITCH, key: 2 });

    act(() => {
      vi.advanceTimersByTime(SLIDE_MS - 1);
    });
    expect(slide).toEqual({ after: 4, shift: STATION_PITCH, key: 2 });
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(slide).toBeUndefined();

    // 同形状再渲染不重播。
    rerender(<Probe model={grown2} />);
    expect(slide).toBeUndefined();
  });

  it("卸载时清掉计时器（之后推进时间不报错也不改状态）", () => {
    let slide: FillSlide | undefined;
    function Probe({ model }: { model: ReturnType<typeof modelOf> }) {
      slide = useFillGrowth(model);
      return null;
    }
    const { rerender, unmount } = render(<Probe model={modelOf(["a"])} />);
    rerender(<Probe model={modelOf(["x", "a"], [{ holeId: HOLE_1, from: 0, to: 0 }])} />);
    expect(slide).toBeDefined();
    unmount();
    act(() => {
      vi.advanceTimersByTime(10_000);
    });
    expect(slide).toBeDefined(); // 卸载后状态冻结，不再被计时器改写。
  });
});

describe("useTypewriter", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  function probe() {
    let state: TypewriterState | undefined;
    function Probe({ names }: { names: readonly string[] | undefined }) {
      state = useTypewriter(names);
      return null;
    }
    return {
      el: <Probe names={undefined} />,
      Probe,
      get: () => state,
    };
  }

  it("undefined 时静默；空名列不揭示任何站（空转回归）", () => {
    const p = probe();
    const { rerender } = render(<p.Probe names={undefined} />);
    expect(p.get()).toEqual({ idle: false, shown: [], visible: 0 });
    rerender(<p.Probe names={[]} />);
    act(() => {
      vi.advanceTimersByTime(10_000);
    });
    expect(p.get()).toEqual({ idle: false, shown: [], visible: 0 });
  });

  it("逐字写一站：每 PEN_MS 一个字，写完 idle", () => {
    const p = probe();
    render(<p.Probe names={["ab"]} />);
    // 首帧 effect 立刻揭示第一站（0 字）。
    expect(p.get()).toEqual({ idle: false, shown: [0], visible: 1 });
    act(() => {
      vi.advanceTimersByTime(PEN_MS);
    });
    expect(p.get()?.shown).toEqual([1]);
    expect(p.get()?.idle).toBe(false);
    act(() => {
      vi.advanceTimersByTime(PEN_MS);
    });
    expect(p.get()).toEqual({ idle: true, shown: [2], visible: 1 });
  });

  it("两站之间停 PEN_GAP_MS；第二站揭示后才逐字", () => {
    const p = probe();
    render(<p.Probe names={["a", "b"]} />);
    act(() => {
      vi.advanceTimersByTime(PEN_MS);
    });
    expect(p.get()).toEqual({ idle: false, shown: [1], visible: 1 });
    act(() => {
      vi.advanceTimersByTime(PEN_GAP_MS - 1);
    });
    expect(p.get()?.visible).toBe(1);
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(p.get()).toEqual({ idle: false, shown: [1, 0], visible: 2 });
    act(() => {
      vi.advanceTimersByTime(PEN_MS);
    });
    expect(p.get()).toEqual({ idle: true, shown: [1, 1], visible: 2 });
  });

  it("名字变长接着写；变短退到公共前缀；前缀变了退到分叉点", () => {
    const p = probe();
    const { rerender } = render(<p.Probe names={["hello"]} />);
    for (let i = 0; i < 3; i += 1) {
      act(() => {
        vi.advanceTimersByTime(PEN_MS);
      });
    }
    expect(p.get()?.shown).toEqual([3]);
    rerender(<p.Probe names={["hello world"]} />);
    expect(p.get()?.shown).toEqual([3]);
    for (let i = 0; i < 2; i += 1) {
      act(() => {
        vi.advanceTimersByTime(PEN_MS);
      });
    }
    expect(p.get()?.shown).toEqual([5]);
    rerender(<p.Probe names={["he"]} />);
    expect(p.get()).toEqual({ idle: true, shown: [2], visible: 1 });
    rerender(<p.Probe names={["hallo"]} />);
    expect(p.get()?.shown).toEqual([1]);
  });

  it("站数变少时笔退回仍然成立的位置", () => {
    const p = probe();
    const { rerender } = render(<p.Probe names={["ab", "cd"]} />);
    for (const stepMs of [PEN_MS, PEN_MS, PEN_GAP_MS, PEN_MS]) {
      act(() => {
        vi.advanceTimersByTime(stepMs);
      });
    }
    expect(p.get()).toEqual({ idle: false, shown: [2, 1], visible: 2 });
    rerender(<p.Probe names={["ab"]} />);
    expect(p.get()).toEqual({ idle: true, shown: [2], visible: 1 });
  });

  it("reduced-motion：整站立即算写完，但站数仍一站一站揭示（渲染时派生）", () => {
    vi.stubGlobal(
      "matchMedia",
      vi.fn(() => ({
        matches: true,
        media: "(prefers-reduced-motion: reduce)",
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      })),
    );
    const p = probe();
    render(<p.Probe names={["ab", "cd"]} />);
    expect(p.get()).toEqual({ idle: false, shown: [2], visible: 1 });
    act(() => {
      vi.advanceTimersByTime(PEN_GAP_MS);
    });
    expect(p.get()).toEqual({ idle: true, shown: [2, 2], visible: 2 });
  });

  it("内容键控：同名新数组不打断正在走的笔", () => {
    const p = probe();
    const { rerender } = render(<p.Probe names={["ab"]} />);
    act(() => {
      vi.advanceTimersByTime(PEN_MS);
    });
    rerender(<p.Probe names={["ab"]} />);
    act(() => {
      vi.advanceTimersByTime(PEN_MS);
    });
    expect(p.get()).toEqual({ idle: true, shown: [2], visible: 1 });
  });
});

describe("useTimelineViewport", () => {
  interface ObserverLike {
    cb: () => void;
    disconnect: ReturnType<typeof vi.fn>;
    observed: Element[];
  }
  let observers: ObserverLike[] = [];
  let rafQueue: FrameRequestCallback[] = [];
  let dims: { clientWidth: number; scrollWidth: number; scrollLeft: number };

  class FakeResizeObserver {
    cb: () => void;
    disconnect = vi.fn();
    observed: Element[] = [];
    constructor(cb: () => void) {
      this.cb = cb;
      observers.push(this as unknown as ObserverLike);
    }
    observe(el: Element) {
      this.observed.push(el);
    }
    unobserve() {}
  }

  function makeElement() {
    const el = document.createElement("div");
    el.appendChild(document.createElement("div"));
    Object.defineProperties(el, {
      clientWidth: { configurable: true, get: () => dims.clientWidth },
      scrollWidth: { configurable: true, get: () => dims.scrollWidth },
      scrollLeft: {
        configurable: true,
        get: () => dims.scrollLeft,
        set: (v: number) => {
          dims.scrollLeft = v;
        },
      },
    });
    document.body.appendChild(el);
    return el;
  }

  function flushFrames() {
    const callbacks = rafQueue;
    rafQueue = [];
    for (const cb of callbacks) cb(0);
  }

  beforeEach(() => {
    vi.useFakeTimers();
    observers = [];
    rafQueue = [];
    dims = { clientWidth: 300, scrollWidth: 1000, scrollLeft: 0 };
    vi.stubGlobal("ResizeObserver", FakeResizeObserver);
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      rafQueue.push(cb);
      return rafQueue.length;
    });
    vi.stubGlobal(
      "cancelAnimationFrame",
      vi.fn(() => undefined),
    );
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("元素还没挂上时全零；元素出现后接线并立刻量到", () => {
    let captured: ReturnType<typeof useTimelineViewport> | undefined;
    function Probe({ element, contentKey }: { element: HTMLElement | null; contentKey: number }) {
      captured = useTimelineViewport(element, contentKey);
      return null;
    }
    const { rerender } = render(<Probe element={null} contentKey={0} />);
    expect(captured).toEqual({ clientWidth: 0, scrollLeft: 0, scrollWidth: 0, scrolling: false });
    const el = makeElement();
    rerender(<Probe element={el} contentKey={0} />);
    expect(captured).toEqual({
      clientWidth: 300,
      scrollLeft: 0,
      scrollWidth: 1000,
      scrolling: false,
    });
    // 内容层也观察（草稿笔揭示新站会变宽）。
    expect(observers[0]?.observed).toContain(el);
    expect(observers[0]?.observed).toContain<unknown>(el.firstElementChild);
  });

  it("contentKey 变了就重测；数没变时不换对象", () => {
    let captured: ReturnType<typeof useTimelineViewport> | undefined;
    function Probe({ element, contentKey }: { element: HTMLElement; contentKey: number }) {
      captured = useTimelineViewport(element, contentKey);
      return null;
    }
    const el = makeElement();
    const { rerender } = render(<Probe element={el} contentKey={1} />);
    const first = captured;
    rerender(<Probe element={el} contentKey={2} />);
    expect(captured).toBe(first);
    dims.clientWidth = 400;
    rerender(<Probe element={el} contentKey={3} />);
    expect(captured?.clientWidth).toBe(400);
    expect(captured).not.toBe(first);
  });

  it("滚动按帧合并并点亮 scrolling，800ms 后熄灭；ResizeObserver 并进同一份视口且不改 scrolling", () => {
    let captured: ReturnType<typeof useTimelineViewport> | undefined;
    function Probe({ element }: { element: HTMLElement }) {
      captured = useTimelineViewport(element, 0);
      return null;
    }
    const el = makeElement();
    render(<Probe element={el} />);
    dims.scrollLeft = 120;
    act(() => {
      el.dispatchEvent(new Event("scroll"));
    });
    // 帧还没到时数不变。
    expect(captured?.scrollLeft).toBe(0);
    act(() => {
      flushFrames();
    });
    expect(captured).toMatchObject({ scrollLeft: 120, scrolling: true });
    // 帧内再滚动一次，熄灭计时重新计。
    act(() => {
      vi.advanceTimersByTime(700);
    });
    dims.scrollLeft = 200;
    act(() => {
      el.dispatchEvent(new Event("scroll"));
    });
    act(() => {
      flushFrames();
    });
    dims.scrollWidth = 1200;
    act(() => {
      observers[0]?.cb();
    });
    expect(captured).toMatchObject({ scrollLeft: 200, scrollWidth: 1200, scrolling: true });
    act(() => {
      vi.advanceTimersByTime(799);
    });
    expect(captured?.scrolling).toBe(true);
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(captured?.scrolling).toBe(false);
  });

  it("帧内多次滚动只合并成一次测量；卸载时取消未落地的帧", () => {
    const cancel = vi.fn(() => undefined);
    vi.stubGlobal("cancelAnimationFrame", cancel);
    let captured: ReturnType<typeof useTimelineViewport> | undefined;
    function Probe({ element }: { element: HTMLElement }) {
      captured = useTimelineViewport(element, 0);
      return null;
    }
    const el = makeElement();
    const { unmount } = render(<Probe element={el} />);
    dims.scrollLeft = 42;
    act(() => {
      el.dispatchEvent(new Event("scroll"));
      el.dispatchEvent(new Event("scroll"));
      el.dispatchEvent(new Event("scroll"));
    });
    expect(rafQueue).toHaveLength(1);
    unmount();
    expect(cancel).toHaveBeenCalledTimes(1);
    // 队列里那帧即使被（在真实浏览器里会被取消）手动执行，也已卸载、不改状态。
    rafQueue = [];
    expect(captured?.scrollLeft).toBe(0);
  });

  it("卸载后拆监听：观察者断开，其后滚动/尺寸回调不再改状态", () => {
    let captured: ReturnType<typeof useTimelineViewport> | undefined;
    function Probe({ element }: { element: HTMLElement }) {
      captured = useTimelineViewport(element, 0);
      return null;
    }
    const el = makeElement();
    const { unmount } = render(<Probe element={el} />);
    const before = captured;
    unmount();
    expect(observers[0]?.disconnect).toHaveBeenCalledTimes(1);
    dims.scrollLeft = 500;
    act(() => {
      el.dispatchEvent(new Event("scroll"));
      flushFrames();
    });
    expect(captured).toBe(before);
    expect(rafQueue).toHaveLength(0);
  });
});

describe("faceState", () => {
  it("状态映射：running→scanning、done→content、failed→sad，其余（含 undefined）→waiting", () => {
    expect(faceState("running")).toBe("scanning");
    expect(faceState("done")).toBe("content");
    expect(faceState("failed")).toBe("sad");
    expect(faceState("pending")).toBe("waiting");
    expect(faceState(undefined)).toBe("waiting");
  });
});

describe("startFaceMotion", () => {
  let svg: SVGSVGElement;
  let ioCallback: ((entries: { isIntersecting: boolean }[]) => void) | undefined;
  let ioDisconnect: ReturnType<typeof vi.fn>;
  let mediaMatches = false;

  class FakeIntersectionObserver {
    observe = vi.fn();
    disconnect = vi.fn();
    constructor(cb: typeof ioCallback) {
      ioCallback = cb;
      ioDisconnect = this.disconnect;
    }
  }

  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(Math, "random").mockReturnValue(0.5);
    svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    document.body.appendChild(svg);
    mediaMatches = false;
    ioCallback = undefined;
    vi.stubGlobal("IntersectionObserver", FakeIntersectionObserver);
    vi.stubGlobal(
      "matchMedia",
      vi.fn(() => ({
        get matches() {
          return mediaMatches;
        },
        media: "(prefers-reduced-motion: reduce)",
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      })),
    );
    Object.defineProperty(document, "hidden", { configurable: true, value: false });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    svg.remove();
  });

  const advance = (ms: number) =>
    act(() => {
      vi.advanceTimersByTime(ms);
    });

  it("waiting：一开始是基础表情+idle，1200–2800 后 waves，900ms 后回 idle 再等待", () => {
    const stop = startFaceMotion(svg, "waiting");
    expect(svg.dataset.expression).toBe("dots");
    expect(svg.dataset.motion).toBe("idle");
    expect(svg.style.getPropertyValue("--wf-face-x")).toBe("0px");
    advance(1999);
    expect(svg.dataset.motion).toBe("idle");
    advance(1);
    expect(svg.dataset.motion).toBe("dots-wave");
    advance(900);
    expect(svg.dataset.motion).toBe("idle");
    advance(2249);
    expect(svg.dataset.motion).toBe("idle");
    advance(1);
    expect(svg.dataset.motion).toBe("dots-wave");
    stop();
    advance(10_000);
    expect(svg.dataset.motion).toBe("dots-wave");
    expect(ioDisconnect).toHaveBeenCalled();
  });

  it("sad：基础表情下沉 0.3px；cycle 浮起两层后 pause", () => {
    const stop = startFaceMotion(svg, "sad");
    expect(svg.dataset.expression).toBe("sad");
    expect(svg.style.getPropertyValue("--wf-face-y")).toBe("0.3px");
    advance(2000);
    expect(svg.dataset.motion).toBe("float");
    // Math.random 恒 0.5 → floats=2，2×600ms 后 roll：≥0.4 → pause。
    expect(svg.style.getPropertyValue("--wf-face-floats")).toBe("2");
    advance(1200);
    expect(svg.dataset.motion).toBe("idle");
    stop();
  });

  it("content：hop 后先 pill 再眨眼，最后恢复 happy", () => {
    const stop = startFaceMotion(svg, "content");
    expect(svg.dataset.expression).toBe("happy");
    advance(2000);
    expect(svg.dataset.motion).toBe("hop");
    advance(720); // 3 hops × 240
    expect(svg.dataset.expression).toBe("pill");
    expect(svg.dataset.motion).toBe("idle");
    advance(250);
    expect(svg.dataset.motion).toBe("blink");
    expect(svg.style.getPropertyValue("--wf-face-blinks")).toBe("1");
    advance(290);
    expect(svg.dataset.expression).toBe("happy");
    expect(svg.dataset.motion).toBe("idle");
    stop();
  });

  it("scanning：眨眼后巡视，x 在两侧间切换", () => {
    const stop = startFaceMotion(svg, "scanning");
    advance(2000);
    expect(svg.dataset.motion).toBe("blink");
    expect(svg.style.getPropertyValue("--wf-face-blinks")).toBe("3");
    advance(690); // 3 × 230
    expect(svg.dataset.motion).toBe("glance");
    expect(svg.style.getPropertyValue("--wf-face-x")).toBe("-4px");
    stop();
  });

  it("document.hidden 时只摆基础表情不排程；visibilitychange 后重新排程", () => {
    Object.defineProperty(document, "hidden", { configurable: true, value: true });
    const stop = startFaceMotion(svg, "waiting");
    expect(svg.dataset.expression).toBe("dots");
    advance(10_000);
    expect(svg.dataset.motion).toBe("idle");
    Object.defineProperty(document, "hidden", { configurable: true, value: false });
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    advance(2000);
    expect(svg.dataset.motion).toBe("dots-wave");
    stop();
  });

  it("prefers-reduced-motion 时同样不排程", () => {
    mediaMatches = true;
    const stop = startFaceMotion(svg, "waiting");
    advance(10_000);
    expect(svg.dataset.motion).toBe("idle");
    stop();
  });

  it("idle：只眨眼巡视，不借用任务表情", () => {
    const stop = startFaceMotion(svg, "idle");
    expect(svg.dataset.expression).toBe("pill");
    advance(2000);
    expect(svg.dataset.motion).toBe("blink");
    advance(870);
    expect(svg.dataset.motion).toBe("glance");
    expect(svg.style.getPropertyValue("--wf-face-x")).toBe("-4px");
    advance(360);
    expect(svg.dataset.motion).toBe("idle");
    expect(svg.dataset.expression).toBe("pill");
    stop();
  });

  it("scanning 两轮后可能闪一次 focused，再 morph 回基础表情", () => {
    vi.spyOn(Math, "random").mockReturnValue(0.4);
    const stop = startFaceMotion(svg, "scanning");
    advance(1840);
    expect(svg.dataset.motion).toBe("blink");
    advance(448);
    expect(svg.style.getPropertyValue("--wf-face-x")).toBe("-4px");
    advance(360);
    expect(svg.dataset.motion).toBe("idle");
    advance(1400 + 448 + 360);
    expect(svg.dataset.motion).toBe("morph");
    advance(80);
    expect(svg.dataset.expression).toBe("focused");
    advance(100);
    expect(svg.dataset.motion).toBe("idle");
    advance(1200 + 80);
    expect(svg.dataset.expression).toBe("pill");
    advance(100);
    expect(svg.dataset.motion).toBe("idle");
    stop();
  });

  it("sad 浮起后低概率摇头晃，再 morph 回 sad", () => {
    vi.spyOn(Math, "random").mockReturnValue(0.3);
    const stop = startFaceMotion(svg, "sad");
    advance(1680);
    expect(svg.dataset.motion).toBe("float");
    expect(svg.style.getPropertyValue("--wf-face-floats")).toBe("1");
    advance(600 + 80);
    expect(svg.dataset.expression).toBe("focused");
    advance(100);
    expect(svg.dataset.motion).toBe("shake");
    expect(svg.style.getPropertyValue("--wf-face-shakes")).toBe("3");
    advance(270);
    expect(svg.dataset.motion).toBe("idle");
    advance(650 + 80);
    expect(svg.dataset.expression).toBe("sad");
    advance(100);
    expect(svg.dataset.motion).toBe("idle");
    stop();
  });

  it("离屏（IntersectionObserver false）停摆，进屏恢复", () => {
    const stop = startFaceMotion(svg, "waiting");
    advance(1000);
    act(() => {
      ioCallback?.([{ isIntersecting: false }]);
    });
    advance(10_000);
    expect(svg.dataset.motion).toBe("idle");
    act(() => {
      ioCallback?.([{ isIntersecting: true }]);
    });
    advance(2000);
    expect(svg.dataset.motion).toBe("dots-wave");
    stop();
  });
});
