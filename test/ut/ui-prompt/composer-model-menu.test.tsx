// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "bun:test";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "../../../packages/ui/src/components/ui/dropdown-menu.js";
import { TooltipProvider } from "../../../packages/ui/src/components/ui/tooltip.js";
import { ZCodeIntlProvider } from "../../../packages/ui/src/i18n/IntlProvider.js";
import {
  ComposerModelMenu,
  ComposerThoughtIndicator,
  type ComposerModelOptions,
} from "../../../packages/ui/src/chat-input-toolbar/ComposerModelMenu.js";
import type { ModelSelectGroup } from "../../../packages/ui/src/ModelConfigSelect.js";
import type { ComposerPlanGroup } from "../../../packages/ui/src/lib/composerPlanGroups.js";
import { render } from "../support/render.js";

function stubMedia(narrow: boolean) {
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => ({
      matches: narrow && query.includes("max-width: 639px"),
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: () => false,
    })),
  );
}

const LEVELS = [
  { value: "off", label: "Off" },
  { value: "low", label: "Low" },
  { value: "high", label: "High" },
  { value: "max", label: "Max" },
];

function groups(): ModelSelectGroup[] {
  return [
    {
      key: "g1",
      label: "Provider One",
      labelBadge: "API Key",
      items: [
        { key: "m1", value: "g1/m1", name: "Model One" },
        { key: "m2", value: "g1/m2", name: "GLM-5 Highspeed" },
      ],
    },
    {
      key: "g2",
      label: "Provider Two",
      items: [{ key: "m3", value: "g2/m3", name: "Model Three" }],
    },
  ];
}

function baseOptions(overrides: Partial<ComposerModelOptions> = {}): ComposerModelOptions {
  return {
    providerLabel: "Provider",
    modelsLabel: "Models",
    effortLabel: "Effort",
    selectModelLabel: "Select model",
    levels: LEVELS,
    value: "low",
    onValueChange: vi.fn(),
    ...overrides,
  };
}

function mount(
  opts: {
    narrow?: boolean;
    normalizedValue?: string;
    options?: ComposerModelOptions;
    menuGroups?: ModelSelectGroup[];
    renderItems?: (items: ModelSelectGroup["items"]) => React.ReactNode;
    providerFooter?: React.ReactNode;
  } = {},
) {
  stubMedia(opts.narrow ?? false);
  const onValueChange = opts.options?.onValueChange ?? vi.fn();
  const options = baseOptions({ onValueChange, ...opts.options });
  const renderItems =
    opts.renderItems ??
    ((items: ModelSelectGroup["items"]) => (
      <div data-model-list="">
        {items.map((item) => (
          <div key={item.key} data-model-item={item.value}>
            {item.name}
          </div>
        ))}
      </div>
    ));
  const view = render(
    <ZCodeIntlProvider>
      <TooltipProvider>
        <DropdownMenu open modal={false}>
          <DropdownMenuTrigger>menu</DropdownMenuTrigger>
          <DropdownMenuContent>
            <ComposerModelMenu
              groups={opts.menuGroups ?? groups()}
              normalizedValue={opts.normalizedValue ?? "g1/m1"}
              options={options}
              renderItems={renderItems}
              providerFooter={opts.providerFooter}
            />
          </DropdownMenuContent>
        </DropdownMenu>
      </TooltipProvider>
    </ZCodeIntlProvider>,
  );
  return { ...view, onValueChange, options };
}

function rootOf(container: HTMLElement): HTMLElement {
  const trigger = container.querySelector('button[aria-haspopup="menu"]');
  const id = trigger?.getAttribute("aria-controls");
  const el = id ? document.getElementById(id) : null;
  if (!el)
    throw new Error(`menu content not found for container: ${container.innerHTML.slice(0, 300)}`);
  return el;
}
function slider(container: HTMLElement): HTMLInputElement {
  const el = rootOf(container).querySelector<HTMLInputElement>(
    '[data-testid="composer-thought-slider"]',
  );
  if (!el) throw new Error(`slider not found: ${rootOf(container).innerHTML.slice(0, 500)}`);
  return el;
}
function headingValue(container: HTMLElement): string {
  return (
    rootOf(container).querySelector('[data-testid="composer-thought-value"]')?.textContent ?? ""
  );
}
function setRangeValue(el: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  setter.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
}
function firePointer(el: Element, type: string, overrides: PointerEventInit = {}) {
  const event = new PointerEvent(type, {
    bubbles: true,
    cancelable: true,
    button: 0,
    pointerId: 1,
    clientX: 10,
    clientY: 10,
    ...overrides,
  });
  act(() => {
    el.dispatchEvent(event);
  });
  return event;
}
function fireKey(el: Element, type: string, key: string, init: KeyboardEventInit = {}) {
  const ev = new KeyboardEvent(type, { key, bubbles: true, cancelable: true, ...init });
  act(() => {
    el.dispatchEvent(ev);
  });
  return ev;
}
async function settle() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(30);
  });
}

beforeEach(() => {
  vi.useFakeTimers({
    toFake: ["setTimeout", "clearTimeout", "requestAnimationFrame", "cancelAnimationFrame"],
  });
  stubMedia(false);
  const proto = HTMLElement.prototype as unknown as Record<string, unknown>;
  proto.hasPointerCapture ??= () => false;
  proto.setPointerCapture ??= () => {};
  proto.releasePointerCapture ??= () => {};
  proto.scrollIntoView ??= () => {};
  if (typeof globalThis.ResizeObserver === "undefined") {
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
  }
});

afterEach(() => {
  vi.useRealTimers();
});

describe("ComposerThoughtIndicator", () => {
  function mountIndicator(value: string, highspeed = false) {
    return render(
      <ComposerThoughtIndicator options={baseOptions({ value })} highspeed={highspeed} />,
    );
  }

  it("shows the current thought label and scaled progress, 0% for off/unknown", () => {
    const low = mountIndicator("low");
    expect(low.container.textContent).toContain("Low");
    expect(
      Number(
        low.container
          .querySelector('[data-testid="composer-thought-meter"]')
          ?.getAttribute("data-progress"),
      ),
    ).toBeCloseTo(100 / 3);

    const off = mountIndicator("off");
    expect(
      off.container
        .querySelector('[data-testid="composer-thought-meter"]')
        ?.getAttribute("data-progress"),
    ).toBe("0");

    const unknown = mountIndicator("nope");
    expect(unknown.container.textContent).toContain("—");
    expect(
      unknown.container
        .querySelector('[data-testid="composer-thought-meter"]')
        ?.getAttribute("data-progress"),
    ).toBe("0");
  });

  it("marks the highspeed variant on the meter", () => {
    const { container } = mountIndicator("high", true);
    expect(
      container
        .querySelector('[data-testid="composer-thought-meter"]')
        ?.getAttribute("data-highspeed"),
    ).toBe("true");
  });
});

describe("ComposerModelMenu effort slider", () => {
  it("renders the slider at the current level with stop markers and the effort heading", () => {
    const { container } = mount({});
    const s = slider(container);
    expect(s.value).toBe("1");
    expect(s.getAttribute("aria-valuetext")).toBe("Low");
    expect(s.getAttribute("data-levels")).toBe(JSON.stringify(["off", "low", "high", "max"]));
    expect(rootOf(container).querySelectorAll("[data-composer-thought-stop]").length).toBe(4);
    expect(headingValue(container)).toContain("Low");
  });

  it("dragging only previews locally; pointer-up commits the final level once", () => {
    const { container, onValueChange } = mount({});
    const s = slider(container);
    act(() => {
      setRangeValue(s, "3");
    });
    expect(onValueChange).not.toHaveBeenCalled();
    expect(headingValue(container)).toContain("Max");
    firePointer(s, "pointerup");
    expect(onValueChange).toHaveBeenCalledTimes(1);
    expect(onValueChange).toHaveBeenCalledWith("max");
    expect(headingValue(container)).toContain("Low");
  });

  it("pointer-cancel discards the drag preview without committing", () => {
    const { container, onValueChange } = mount({});
    const s = slider(container);
    act(() => {
      setRangeValue(s, "2");
    });
    expect(headingValue(container)).toContain("High");
    firePointer(s, "pointercancel");
    expect(onValueChange).not.toHaveBeenCalled();
    expect(headingValue(container)).toContain("Low");
  });

  it("arrow-key release commits; Home at the first stop commits the off level", () => {
    const { container, onValueChange } = mount({});
    const s = slider(container);
    act(() => {
      setRangeValue(s, "2");
    });
    fireKey(s, "keyup", "ArrowRight");
    expect(onValueChange).toHaveBeenCalledWith("high");

    const second = mount({ options: baseOptions({ value: "low" }) });
    const s2 = slider(second.container);
    act(() => {
      setRangeValue(s2, "0");
    });
    fireKey(s2, "keyup", "Home");
    expect(second.onValueChange).toHaveBeenCalledWith("off");
  });

  it("releasing on the already-current level does not re-commit", () => {
    const { container, onValueChange } = mount({});
    firePointer(slider(container), "pointerup");
    expect(onValueChange).not.toHaveBeenCalled();
  });

  it("browseOnly disables the slider: no commit on release and keys are swallowed", () => {
    const { container, onValueChange } = mount({ options: baseOptions({ browseOnly: true }) });
    const s = slider(container);
    expect(s.getAttribute("aria-disabled")).toBe("true");
    act(() => {
      setRangeValue(s, "3");
    });
    firePointer(s, "pointerup");
    expect(onValueChange).not.toHaveBeenCalled();
    const ev = fireKey(s, "keydown", "ArrowRight");
    expect(ev.defaultPrevented).toBe(true);
    expect(firePointer(s, "pointerdown").defaultPrevented).toBe(true);
    expect(fireKey(s, "keydown", "Tab").defaultPrevented).toBe(false);
  });

  it("hover follows range coordinates without a commit, and touch movement clears it", () => {
    const { container, onValueChange } = mount();
    const input = slider(container);
    input.getBoundingClientRect = () => new DOMRect(5, 0, 148, 30);
    const hovered = () =>
      [...rootOf(container).querySelectorAll("[data-composer-thought-stop]")].map((stop) =>
        stop.getAttribute("data-hovered"),
      );
    firePointer(input, "pointermove", { clientX: 99, pointerType: "mouse" });
    expect(hovered()).toEqual(["false", "false", "true", "false"]);
    firePointer(input, "pointermove", { clientX: 99, pointerType: "touch" });
    expect(hovered()).toEqual(["false", "false", "false", "false"]);
    firePointer(input, "pointermove", { clientX: 55, pointerType: "mouse" });
    expect(hovered()).toEqual(["false", "true", "false", "false"]);
    firePointer(input, "pointerout");
    expect(hovered()).toEqual(["false", "false", "false", "false"]);
    expect(onValueChange).not.toHaveBeenCalled();
  });

  it("moves menu focus into the slider and abandons a preview if focus leaves before release", () => {
    const { container, onValueChange } = mount();
    const input = slider(container);
    const item = input.closest<HTMLElement>('[role="menuitem"]');
    if (!item) throw new Error("effort row is not keyboard focusable");
    act(() => {
      item.focus();
    });
    expect(document.activeElement).toBe(input);
    act(() => {
      setRangeValue(input, "3");
    });
    expect(input.getAttribute("aria-valuetext")).toBe("Max");
    fireKey(input, "keyup", "Enter");
    expect(onValueChange).not.toHaveBeenCalled();
    act(() => {
      input.blur();
    });
    expect(input.getAttribute("aria-valuetext")).toBe("Low");
  });

  it("a single level renders a heading without a slider", () => {
    const { container } = mount({
      options: baseOptions({ levels: [{ value: "low", label: "Low" }] }),
    });
    expect(rootOf(container).querySelector('[data-testid="composer-thought-slider"]')).toBeNull();
    expect(headingValue(container)).toContain("Low");
  });

  it("modelOnly hides the effort section entirely", () => {
    const { container } = mount({ options: baseOptions({ modelOnly: true }) });
    expect(rootOf(container).querySelector('[data-testid="composer-thought-slider"]')).toBeNull();
    expect(rootOf(container).textContent).not.toContain("Effort");
  });

  it("empty catalog with a pending model value still shows a disabled slider", () => {
    const { container } = mount({
      menuGroups: [],
      normalizedValue: "g1/m1",
      options: baseOptions({ levels: [] }),
    });
    const s = slider(container);
    expect(s.getAttribute("aria-disabled")).toBe("true");
    expect(s.max).toBe("0");
  });

  it("max level on a GLM highspeed model animates many bubbles; a normal model fewer", () => {
    const fast = mount({ normalizedValue: "g1/m2", options: baseOptions({ value: "max" }) });
    const fastBubbles = rootOf(fast.container).querySelector(
      '[data-testid="composer-thought-bubbles"]',
    );
    expect(fastBubbles).toBeTruthy();
    expect(fastBubbles?.childElementCount).toBeGreaterThan(12);

    const plain = mount({ options: baseOptions({ value: "max" }) });
    const plainBubbles = rootOf(plain.container).querySelector(
      '[data-testid="composer-thought-bubbles"]',
    );
    expect(plainBubbles?.childElementCount).toBe(12);
  });

  it("the off level leaves the track unfilled", () => {
    const { container } = mount({ options: baseOptions({ value: "off" }) });
    expect(
      rootOf(container)
        .querySelector('[data-testid="composer-thought-track"]')
        ?.getAttribute("data-progress"),
    ).toBe("0");
    expect(headingValue(container)).toContain("Off");
  });
});

describe("ComposerProviderMenu (narrow)", () => {
  function openProviderPage(container: HTMLElement) {
    const triggerEl = rootOf(container).querySelector<HTMLElement>(
      '[data-testid="composer-provider-trigger"]',
    );
    if (!triggerEl) throw new Error("provider trigger not found");
    firePointer(triggerEl, "pointerdown");
    firePointer(triggerEl, "pointerup");
    act(() => {
      triggerEl.click();
    });
  }

  it("shows the current provider with its access badge on the trigger row", () => {
    const { container } = mount({ narrow: true });
    const t = rootOf(container).querySelector('[data-testid="composer-provider-trigger"]');
    expect(t?.textContent).toContain("Provider One");
    expect(t?.textContent).toContain("API Key");
  });

  it("browsing another provider shows its models without changing or exposing the current model's effort", async () => {
    const { container, onValueChange } = mount({ narrow: true });
    openProviderPage(container);
    await settle();
    expect(document.querySelector('[data-testid="composer-provider-back"]')).toBeTruthy();
    const g2 = document.querySelector<HTMLElement>('[data-model-provider-key="g2"]');
    expect(g2).toBeTruthy();
    firePointer(g2!, "pointerdown");
    firePointer(g2!, "pointerup");
    act(() => {
      g2!.click();
    });
    await settle();
    const content = rootOf(container);
    expect(content.textContent).toContain("Model Three");
    expect(content.textContent).not.toContain("Model One");
    expect(
      content.querySelector('[data-testid="composer-provider-trigger"]')?.textContent,
    ).toContain("Provider Two");
    expect(slider(container).getAttribute("aria-valuetext")).toBe("—");
    expect(slider(container).getAttribute("aria-disabled")).toBe("true");
    expect(onValueChange).not.toHaveBeenCalled();
  });

  it("the back row returns to the models page", async () => {
    const { container } = mount({ narrow: true });
    openProviderPage(container);
    await settle();
    act(() => {
      document.querySelector<HTMLElement>('[data-testid="composer-provider-back"]')?.click();
    });
    await settle();
    expect(document.querySelector('[data-testid="composer-provider-back"]')).toBeNull();
    expect(
      rootOf(container).querySelector('[data-testid="composer-provider-trigger"]'),
    ).toBeTruthy();
  });

  it("Escape on the provider page returns to the models page", async () => {
    const { container } = mount({ narrow: true });
    openProviderPage(container);
    await settle();
    expect(document.querySelector('[data-testid="composer-provider-back"]')).toBeTruthy();
    act(() => {
      window.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      );
    });
    await settle();
    expect(document.querySelector('[data-testid="composer-provider-back"]')).toBeNull();
  });

  it("provider footer renders inside the provider page", async () => {
    const { container } = mount({
      narrow: true,
      providerFooter: <div data-provider-footer="">footer</div>,
    });
    openProviderPage(container);
    await settle();
    expect(document.querySelector("[data-provider-footer]")?.textContent).toBe("footer");
  });

  it("keeps the provider page closed during a pending selection", async () => {
    const menuGroups = groups();
    const { container } = mount({
      narrow: true,
      menuGroups,
      options: baseOptions({
        providerMenu: { groups: menuGroups, selectedKey: "g1", pending: true },
      }),
    });
    const menu = rootOf(container);
    const trigger = menu.querySelector('[data-testid="composer-provider-trigger"]');
    expect(trigger?.getAttribute("aria-busy")).toBe("true");
    expect(trigger?.getAttribute("aria-disabled")).toBe("true");
    expect(trigger?.querySelector('[role="status"]')).not.toBeNull();
    openProviderPage(container);
    await settle();
    expect(menu.querySelector('[data-testid="composer-provider-back"]')).toBeNull();
    expect(menu.textContent).toContain("Model One");
    expect(slider(container).getAttribute("aria-disabled")).toBe("true");
  });
});

describe("ComposerProviderMenu (wide)", () => {
  it("wide trigger names the current provider and badge", () => {
    const { container } = mount({ narrow: false });
    const t = rootOf(container).querySelector('[data-testid="composer-provider-trigger"]');
    expect(t?.textContent).toContain("Provider One");
    expect(t?.getAttribute("aria-label")).toContain("Provider One");
  });

  it("opens the provider submenu from the keyboard and ignores a disabled connection", () => {
    const [first, second] = groups();
    if (!first || !second) throw new Error("requires two catalog groups");
    const unavailable: ComposerPlanGroup = {
      ...second,
      connection: {
        family: "zai",
        providerId: second.key,
        key: second.key,
        label: second.label,
        items: second.items,
        disabled: true,
      },
    };
    const { container } = mount({
      menuGroups: [first, unavailable],
      options: baseOptions({ providerMenu: { groups: [first, unavailable], pending: false } }),
      providerFooter: <span>Provider settings</span>,
    });
    const main = rootOf(container);
    const trigger = main.querySelector<HTMLElement>('[data-testid="composer-provider-trigger"]');
    if (!trigger) throw new Error("provider submenu trigger missing");
    act(() => {
      trigger.focus();
    });
    fireKey(trigger, "keydown", "ArrowRight");
    expect(trigger.getAttribute("data-state")).toBe("open");
    const row = document.querySelector<HTMLElement>('[data-model-provider-key="g2"]');
    expect(row?.getAttribute("aria-disabled")).toBe("true");
    act(() => {
      row?.click();
    });
    expect(main.textContent).toContain("Model One");
    expect(main.textContent).not.toContain("Model Three");
    expect(document.body.textContent).toContain("Provider settings");
  });

  it("no groups and no footer disables the trigger", () => {
    const { container } = mount({ narrow: false, menuGroups: [], normalizedValue: "" });
    const t = rootOf(container).querySelector('[data-testid="composer-provider-trigger"]');
    expect(t?.getAttribute("aria-disabled")).toBe("true");
  });
});
