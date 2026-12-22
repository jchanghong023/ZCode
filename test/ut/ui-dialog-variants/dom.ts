import { act } from "react";
import { vi } from "bun:test";

export function element<T extends HTMLElement>(root: ParentNode, selector: string): T {
  const match = root.querySelector<T>(selector);
  if (!match) throw new Error(`Missing control: ${selector}`);
  return match;
}

export function button(root: ParentNode, label: string): HTMLButtonElement {
  const match = [...root.querySelectorAll<HTMLButtonElement>("button")].find(
    (item) => (item.getAttribute("aria-label") ?? item.textContent?.trim()) === label,
  );
  if (!match) throw new Error(`Missing button: ${label}`);
  return match;
}

export function click(target: HTMLElement): void {
  act(() => target.click());
}

export function focus(target: HTMLElement): void {
  act(() => target.focus());
}

export function key(target: Element, value: string, modifiers: KeyboardEventInit = {}): boolean {
  const event = new KeyboardEvent("keydown", {
    key: value,
    bubbles: true,
    cancelable: true,
    ...modifiers,
  });
  act(() => {
    target.dispatchEvent(event);
  });
  return event.defaultPrevented;
}

export function typeValue(target: HTMLTextAreaElement, value: string): void {
  act(() => {
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
    if (!setter) throw new Error("Missing textarea value setter");
    setter.call(target, value);
    target.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

export function useFrameClock(): void {
  vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame"] });
}

export function frame(): void {
  act(() => {
    vi.advanceTimersToNextFrame();
  });
}
