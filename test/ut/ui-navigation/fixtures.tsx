import { act } from "react";
import { onTestFinished } from "bun:test";
import type { ConversationRow } from "../../../packages/shared/src/zcode-protocol-v4/index.js";
import {
  ConversationTimeline,
  type ConversationTimelineProps,
} from "../../../packages/ui/src/v4/ConversationTimeline.js";
import {
  header,
  makeContext,
  makePlatform,
  stubMatchMedia,
  text,
  user,
  wrap,
} from "../ui-rows/helpers.js";
import { render } from "../support/render.js";

export { click, dispatch, until } from "../ui-rows/helpers.js";

export function turn(n: number, { guided = false, running = false } = {}): ConversationRow[] {
  const turnId = `turn-${n}`;
  return [
    header({
      rowId: 10 * n + 1,
      turnId,
      startedAt: Date.now() - 250,
      state: running ? "running" : "completedSuccess",
    }),
    user({ rowId: 10 * n + 2, turnId, text: `问题 ${n}` }),
    ...(guided ? [user({ rowId: 10 * n + 4, turnId, text: `补充问题 ${n}`, guided: true })] : []),
    text({
      rowId: 10 * n + 6,
      turnId,
      entityId: `answer-${n}`,
      text: `答复 ${n}`,
      state: running ? "streaming" : "complete",
    }),
  ];
}

export function turns(from: number, to: number): ConversationRow[] {
  return Array.from({ length: to - from + 1 }, (_, i) => turn(from + i)).flat();
}

export function get<T extends Element = HTMLElement>(root: ParentNode, selector: string): T {
  const element = root.querySelector<T>(selector);
  if (!element) throw new Error(`missing element: ${selector}`);
  return element;
}

export function bottomButton(root: ParentNode) {
  return root.querySelector<HTMLButtonElement>('[data-testid="v4-timeline-bottom"]');
}

export function navigationItem(root: ParentNode, rowId: number) {
  return get<HTMLButtonElement>(root, `button[data-query-row-id="${rowId}"]`);
}

const VIEWPORT = "[data-v4-timeline-scroll]";
const TURN = "[data-v4-turn-unit]";
const LIVE = "[data-v4-live-tail]";
const HISTORY = "[data-v4-timeline-virtual-history]";
const HEADER = "[data-v4-timeline-header-slot]";

/** Browser geometry and event delivery only: no timeline state or virtualizer callbacks are mocked. */
export function browser({ reducedMotion = false, withoutObserver = false } = {}) {
  const layout = { width: 1050, height: 240, headerHeight: 0, contentWidth: 720, emptyHeight: 0 };
  const heights = new Map<string, number>();
  const calls: ScrollToOptions[] = [];
  const offsets = new WeakMap<HTMLElement, number>();
  const frames = new Map<number, FrameRequestCallback>();
  const observers = new Set<{
    callback: ResizeObserverCallback;
    observer: ResizeObserver;
    elements: Set<Element>;
  }>();
  let frameId = 0;
  let frameTime = 0;
  const restore: (() => void)[] = [];
  function setProperty(object: object, key: PropertyKey, descriptor: PropertyDescriptor) {
    const previous = Object.getOwnPropertyDescriptor(object, key);
    Object.defineProperty(object, key, { ...descriptor, configurable: true });
    restore.push(() => {
      if (previous) Object.defineProperty(object, key, previous);
      else Reflect.deleteProperty(object, key);
    });
  }
  onTestFinished(() => restore.reverse().forEach((undo) => undo()));
  const originalMatchMedia = window.matchMedia;
  restore.push(() => {
    window.matchMedia = originalMatchMedia;
  });
  stubMatchMedia(reducedMotion);

  class BrowserResizeObserver implements ResizeObserver {
    private readonly elements = new Set<Element>();
    private readonly record: {
      callback: ResizeObserverCallback;
      observer: ResizeObserver;
      elements: Set<Element>;
    };
    constructor(callback: ResizeObserverCallback) {
      this.record = { callback, observer: this, elements: this.elements };
    }
    observe = (element: Element) => {
      this.elements.add(element);
      observers.add(this.record);
    };
    unobserve = (element: Element) => {
      this.elements.delete(element);
      if (this.elements.size === 0) observers.delete(this.record);
    };
    disconnect = () => {
      observers.delete(this.record);
      this.elements.clear();
    };
  }
  for (const environment of new Set([globalThis, window])) {
    setProperty(environment, "ResizeObserver", {
      value: withoutObserver ? undefined : BrowserResizeObserver,
    });
  }
  setProperty(window, "requestAnimationFrame", {
    value: (callback: FrameRequestCallback) => {
      frames.set(++frameId, callback);
      return frameId;
    },
  });
  setProperty(window, "cancelAnimationFrame", {
    value: (id: number) => {
      frames.delete(id);
    },
  });

  function height(element: Element): number {
    if (element.matches(HEADER)) return layout.headerHeight;
    if (element.matches(TURN))
      return heights.get(element.getAttribute("data-turn-id") ?? "") ?? 240;
    if (element.hasAttribute("data-row-id")) return 36;
    if (element.matches(HISTORY))
      return Number.parseFloat((element as HTMLElement).style.height) || 0;
    return layout.height;
  }
  function width(element: Element): number {
    return element.matches(`${HISTORY},${HEADER},${LIVE}`) ? layout.contentWidth : layout.width;
  }
  function scrollHeight(element: HTMLElement): number {
    if (!element.matches(VIEWPORT)) return height(element);
    const columns = element.querySelectorAll(`${HEADER},${HISTORY},${LIVE}`);
    const content =
      columns.length > 0
        ? Array.from(columns).reduce((sum, node) => sum + height(node), 0)
        : layout.emptyHeight;
    return Math.max(height(element), content);
  }
  function rect(element: Element): DOMRect {
    const viewport = element.closest<HTMLElement>(VIEWPORT);
    const unit = element.closest<HTMLElement>(TURN);
    let top = 0;
    if (viewport && unit) {
      const history = viewport.querySelector(HISTORY);
      const header = viewport.querySelector(HEADER);
      top = (header ? height(header) : 0) - viewport.scrollTop;
      top += unit.matches(LIVE)
        ? history
          ? height(history)
          : 0
        : Number(unit.style.transform.match(/translateY\(([-.\d]+)px\)/)?.[1] ?? 0);
      if (element.hasAttribute("data-row-id")) {
        top += (Number(element.getAttribute("data-row-id")) % 10) * 28;
      }
    }
    return new DOMRect(0, top, width(element), height(element));
  }
  setProperty(Element.prototype, "getBoundingClientRect", {
    value: function (this: Element) {
      return rect(this);
    },
  });
  for (const key of ["offsetHeight", "clientHeight"] as const) {
    setProperty(HTMLElement.prototype, key, {
      get: function (this: HTMLElement) {
        return height(this);
      },
    });
  }
  for (const key of ["offsetWidth", "clientWidth"] as const) {
    setProperty(HTMLElement.prototype, key, {
      get: function (this: HTMLElement) {
        return width(this);
      },
    });
  }
  setProperty(HTMLElement.prototype, "scrollHeight", {
    get: function (this: HTMLElement) {
      return scrollHeight(this);
    },
  });
  setProperty(HTMLElement.prototype, "scrollTop", {
    get: function (this: HTMLElement) {
      return Math.min(offsets.get(this) ?? 0, Math.max(0, this.scrollHeight - this.clientHeight));
    },
    set: function (this: HTMLElement, top: number) {
      offsets.set(
        this,
        Math.min(Math.max(top, 0), Math.max(0, this.scrollHeight - this.clientHeight)),
      );
    },
  });
  setProperty(HTMLElement.prototype, "scrollTo", {
    value: function (this: HTMLElement, options: ScrollToOptions) {
      if (this.matches(VIEWPORT)) calls.push(options);
      const before = this.scrollTop;
      this.scrollTop = options.top ?? before;
      if (before !== this.scrollTop) {
        void Promise.resolve().then(() => this.dispatchEvent(new Event("scroll")));
      }
    },
  });

  return {
    calls,
    layout,
    heights,
    async frame(count = 1) {
      for (let i = 0; i < count; i++) {
        await act(async () => {
          frameTime += 16;
          // 同一帧内注册的新回调留给下一帧；前一个回调也可以取消后一个。
          const last = frameId;
          for (const [id, callback] of frames) {
            if (id > last) break;
            frames.delete(id);
            callback(frameTime);
          }
        });
      }
    },
    async resize(element: Element, kind: "border" | "rect" | "empty" = "border") {
      await act(async () => {
        for (const { callback, observer, elements } of observers) {
          if (!elements.has(element)) continue;
          const box = { blockSize: height(element), inlineSize: width(element) };
          const entry = {
            target: element,
            contentRect: rect(element),
            contentBoxSize: [box],
            devicePixelContentBoxSize: [],
            borderBoxSize: kind === "border" ? [box] : [],
          };
          callback(kind === "empty" ? [] : [entry], observer);
        }
      });
    },
  };
}

export function mount(
  rows: readonly ConversationRow[],
  overrides: Partial<ConversationTimelineProps> = {},
) {
  let props: ConversationTimelineProps = {
    rows,
    totalCount: rows.length,
    sessionKey: "navigation-session",
    rowContext: makeContext(),
    ...overrides,
  };
  const platform = makePlatform().service;
  const node = () => wrap(<ConversationTimeline {...props} />, platform);
  const view = render(node());
  return {
    ...view,
    viewport: get<HTMLDivElement>(view.container, VIEWPORT),
    update(next: Partial<ConversationTimelineProps>) {
      props = { ...props, ...next };
      if (next.rows && next.totalCount === undefined) props.totalCount = next.rows.length;
      view.rerender(node());
    },
  };
}

export function scroll(viewport: HTMLElement, top: number) {
  viewport.scrollTop = top;
  viewport.dispatchEvent(new Event("scroll"));
}

export function wheel(target: Element, deltaY: number, deltaX = 0) {
  target.dispatchEvent(
    new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY, deltaX }),
  );
}

export function pointer(
  target: Element,
  type: "pointerdown" | "pointerup" | "pointercancel",
  pointerId: number,
) {
  const event = new MouseEvent(type, { bubbles: true });
  Object.defineProperty(event, "pointerId", { value: pointerId });
  target.dispatchEvent(event);
}

export function touch(
  target: Element,
  type: "touchstart" | "touchmove" | "touchend" | "touchcancel",
  clientY?: number,
) {
  target.dispatchEvent(
    new TouchEvent(type, {
      bubbles: true,
      touches: clientY === undefined ? [] : [{ clientY } as Touch],
    }),
  );
}
