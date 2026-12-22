// @vitest-environment jsdom
import { Activity, Bell } from "lucide-react";
import { act } from "react";
import { describe, expect, it, vi } from "bun:test";
import { ClientSceneLucideIcon } from "../../../packages/ui/src/components/ClientSceneLucideIcon.js";
import { render } from "../support/render.js";

const loaders = vi.hoisted(() => ({ activity: vi.fn(), bell: vi.fn() }));
vi.mock("lucide-react/dynamic.mjs", () => ({ dynamicIconImports: loaders }));

function scene(name?: string) {
  return (
    <ClientSceneLucideIcon
      name={name}
      fallback={<span>Scene fallback</span>}
      aria-label="Scene status"
      size={18}
    />
  );
}

function expectFallback(container: HTMLElement) {
  expect(container.textContent).toBe("Scene fallback");
  expect(container.querySelector("svg")).toBeNull();
}

function expectIcon(container: HTMLElement, name: string) {
  const icon = container.querySelector('svg[aria-label="Scene status"]');
  expect(icon?.getAttribute("data-client-scene-lucide-icon")).toBe(name);
  expect(icon?.getAttribute("width")).toBe("18");
  expect(container.textContent).not.toContain("Scene fallback");
}

function pendingIcon() {
  return Promise.withResolvers<{ default: typeof Activity }>();
}

describe("ClientSceneLucideIcon", () => {
  it("preserves the caller's fallback for missing, blank and unknown names, then swaps it for a resolved icon", async () => {
    const activity = pendingIcon();
    loaders.activity.mockReturnValueOnce(activity.promise);
    const { container, rerender } = render(scene());
    expectFallback(container);
    for (const name of [" \t ", "missing-scene-icon", "toString", "  activity  "]) {
      rerender(scene(name));
      expectFallback(container);
    }
    await act(async () => activity.resolve({ default: Activity }));
    expectIcon(container, "activity");

    rerender(scene("missing-scene-icon"));
    expectFallback(container);
  });

  it.each(["resolves", "rejects"] as const)(
    "keeps the newly selected icon when the discarded icon %s later",
    async (outcome) => {
      const activity = pendingIcon();
      const bell = pendingIcon();
      loaders.activity.mockReturnValueOnce(activity.promise);
      loaders.bell.mockReturnValueOnce(bell.promise);
      const { container, rerender } = render(scene("activity"));
      rerender(scene("bell"));
      expectFallback(container);
      await act(async () => bell.resolve({ default: Bell }));
      expectIcon(container, "bell");

      await act(async () => {
        if (outcome === "resolves") activity.resolve({ default: Activity });
        else activity.reject(new Error("Discarded icon could not load"));
      });
      expectIcon(container, "bell");
    },
  );

  it("keeps the fallback on an active load failure and can render another selection afterward", async () => {
    const activity = pendingIcon();
    const bell = pendingIcon();
    loaders.activity.mockReturnValueOnce(activity.promise);
    loaders.bell.mockReturnValueOnce(bell.promise);
    const { container, rerender } = render(scene("activity"));
    await act(async () => activity.resolve({ default: Activity }));
    expectIcon(container, "activity");

    rerender(scene("bell"));
    expectFallback(container);
    await act(async () => bell.reject(new Error("Selected icon could not load")));
    expectFallback(container);

    const reload = pendingIcon();
    loaders.activity.mockReturnValueOnce(reload.promise);
    rerender(scene("activity"));
    expectFallback(container);
    await act(async () => reload.resolve({ default: Activity }));
    expectIcon(container, "activity");
  });
});
