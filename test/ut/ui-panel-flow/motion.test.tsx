// @vitest-environment jsdom
import { act, useRef } from "react";
import { afterEach, expect, it, onTestFinished, vi } from "bun:test";
import { AIReqMotion } from "../../../packages/ui/src/aireq/shell/AIReqMotion.js";
import { useZCodeStore } from "../../../packages/ui/src/store/StoreProvider.js";
import { render } from "../support/render.js";
import {
  Providers,
  buttonByLabel,
  click,
  makeSource,
  polyfillDom,
} from "../ui-workbench/helpers.js";

polyfillDom();
afterEach(() => vi.restoreAllMocks());

function setup(initiallyReduced = false) {
  let hidden = false;
  const media = Object.assign(new EventTarget(), {
    media: "(prefers-reduced-motion: reduce)",
    matches: initiallyReduced,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
  });
  const matchMedia = window.matchMedia.bind(window);
  vi.spyOn(window, "matchMedia").mockImplementation((query) =>
    query === media.media ? media : matchMedia(query),
  );
  vi.spyOn(document, "hidden", "get").mockImplementation(() => hidden);
  const oldAnimate = Object.getOwnPropertyDescriptor(Element.prototype, "animate");
  const animations: { cancel: () => void; onfinish: (() => void) | null }[] = [];
  const animate = vi.fn(() => {
    const animation = { cancel: vi.fn(), onfinish: null };
    animations.push(animation);
    return animation;
  });
  Object.defineProperty(Element.prototype, "animate", { configurable: true, value: animate });
  const storage = Object.entries(localStorage);
  onTestFinished(() => {
    if (oldAnimate) Object.defineProperty(Element.prototype, "animate", oldAnimate);
    else Reflect.deleteProperty(Element.prototype, "animate");
    localStorage.clear();
    for (const [key, value] of storage) localStorage.setItem(key, value);
  });

  function Shell() {
    const root = useRef<HTMLDivElement>(null);
    const setTheme = useZCodeStore((state) => state.setTheme);
    const setPerformanceMode = useZCodeStore((state) => state.setPerformanceMode);
    return (
      <>
        <button
          onClick={() => {
            setPerformanceMode(false);
            setTheme("zai-motion");
          }}
        >
          Enable motion
        </button>
        <button onClick={() => setPerformanceMode(true)}>Save resources</button>
        <div ref={root}>
          <AIReqMotion rootRef={root} />
          <main>
            <p>Document text</p>
          </main>
          <div data-aireq-motion-main="" />
          <nav>
            <button data-aireq-motion-nav="">Requirements</button>
            <button data-aireq-motion-nav="">Plan</button>
          </nav>
          <button disabled>Disabled</button>
          <div inert>
            <button>Inactive</button>
          </div>
        </div>
      </>
    );
  }
  const view = render(
    <Providers source={makeSource()}>
      <Shell />
    </Providers>,
  );
  return {
    ...view,
    animations,
    animate,
    setReduced(next: boolean) {
      media.matches = next;
      act(() => media.dispatchEvent(new Event("change")));
    },
    setHidden(next: boolean) {
      hidden = next;
      act(() => document.dispatchEvent(new Event("visibilitychange")));
    },
  };
}

function pointer(
  target: Element,
  type: string,
  clientX: number,
  clientY: number,
  options: {
    pointerType?: string;
    timeStamp?: number;
    button?: number;
  } = {},
) {
  const event = new MouseEvent(type, {
    bubbles: true,
    clientX,
    clientY,
    button: options.button ?? 0,
  });
  Object.defineProperties(event, {
    pointerType: { value: options.pointerType ?? "mouse" },
    timeStamp: { value: options.timeStamp ?? 0 },
  });
  act(() => target.dispatchEvent(event));
}

function locate(element: Element, x: number, y: number, width: number, height: number) {
  vi.spyOn(element, "getBoundingClientRect").mockReturnValue(new DOMRect(x, y, width, height));
}

it("keeps the mouse aura within the scroll surface and removes it on content, scrolling and preference changes", async () => {
  const shell = setup(true);
  const { container } = shell;
  const main = container.querySelector("main")!;
  const second = container.querySelector("[data-aireq-motion-main]")!;
  locate(main, 100, 200, 500, 400);
  Object.defineProperties(main, {
    clientWidth: { value: 500 },
    clientHeight: { value: 400 },
    scrollHeight: { value: 800 },
    clientLeft: { value: 10 },
    clientTop: { value: 5 },
    scrollTop: { value: 50 },
  });
  const aura = () => container.querySelector<HTMLElement>(".aireq-motion-aura");
  await click(buttonByLabel(container, "Enable motion"));
  pointer(main, "pointermove", 390, 455);
  expect(aura()).toBeNull();

  shell.setReduced(false);
  pointer(main, "pointermove", 390, 455);
  expect(aura()?.parentElement).toBe(main);
  expect(aura()?.style.transform).toBe("translate(160px, 180px)");
  pointer(main, "pointermove", 999, 999, { timeStamp: 25 });
  pointer(main, "pointermove", 999, 999, { timeStamp: 60, pointerType: "touch" });
  expect(aura()?.style.transform).toBe("translate(160px, 180px)");
  pointer(main, "pointermove", 999, 999, { timeStamp: 60 });
  expect(aura()?.style.transform).toBe("translate(260px, 560px)");
  pointer(main.querySelector("p")!, "pointerover", 0, 0);
  expect(aura()?.style.opacity).toBe("0");

  pointer(second, "pointermove", 0, 0, { timeStamp: 120 });
  expect(aura()?.parentElement).toBe<typeof second>(second);
  expect(aura()?.style.opacity).toBe("1");
  expect(main.classList.contains("aireq-motion-surface")).toBe(false);
  second.dispatchEvent(new Event("scroll"));
  expect(aura()?.style.opacity).toBe("0");
  shell.setHidden(true);
  pointer(second, "pointermove", 0, 0);
  expect(aura()).toBeNull();
  shell.setHidden(false);
  pointer(second, "pointermove", 0, 0);
  expect(aura()?.parentElement).toBe<typeof second>(second);
  await click(buttonByLabel(container, "Save resources"));
  pointer(second, "pointermove", 0, 0, { timeStamp: 100 });
  expect(aura()).toBeNull();
  expect(second.classList.contains("aireq-motion-surface")).toBe(false);
});

it("moves the navigation highlight and cleans up only the currently active press", async () => {
  const { container, animate, animations } = setup();
  await click(buttonByLabel(container, "Enable motion"));
  const nav = container.querySelector("nav")!;
  const requirements = buttonByLabel(container, "Requirements");
  const plan = buttonByLabel(container, "Plan");
  locate(nav, 20, 10, 300, 40);
  locate(requirements, 30, 15, 80, 30);
  locate(plan, 115, 15, 45, 30);
  pointer(requirements, "pointerover", 41, 20);
  const highlight = nav.querySelector<HTMLElement>(".aireq-motion-nav-highlight")!;
  expect(highlight.style.transform).toBe("translate(10px, 5px)");
  locate(highlight, 30, 15, 80, 30);
  pointer(requirements, "pointerover", 50, 20);
  expect(animate).not.toHaveBeenCalled();
  pointer(plan, "pointerover", 120, 23);
  expect(highlight.style.width).toBe("45px");
  expect(highlight.style.transform).toBe("translate(95px, 5px)");
  pointer(nav, "pointerover", 21, 12);
  expect(highlight.style.opacity).toBe("0");
  expect(animations[0]?.cancel).toHaveBeenCalledOnce();

  const press = (button: HTMLButtonElement) =>
    button.querySelector<HTMLElement>(".aireq-motion-press");
  for (const label of ["Disabled", "Inactive"])
    pointer(buttonByLabel(container, label), "pointerdown", 0, 0);
  pointer(requirements, "pointerdown", 41, 20, { button: 2 });
  expect(container.querySelector(".aireq-motion-press")).toBeNull();
  pointer(requirements, "pointerdown", 41, 23);
  expect(press(requirements)?.style.left).toBe("11px");
  expect(press(requirements)?.style.top).toBe("8px");
  pointer(plan, "pointerdown", 120, 25);
  expect(press(requirements)).toBeNull();
  expect(animations[1]?.cancel).toHaveBeenCalledOnce();
  expect(press(plan)?.style.left).toBe("5px");
  act(() => animations[2]?.onfinish?.());
  expect(press(plan)).toBeNull();
  expect(plan.classList.contains("aireq-motion-press-host")).toBe(false);
  pointer(plan, "pointerdown", 120, 25);
  window.dispatchEvent(new Event("blur"));
  expect(press(plan)).toBeNull();
});
