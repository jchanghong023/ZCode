// @vitest-environment jsdom
import { act } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ChatDirectory } from "../../../packages/web/src/chat/ChatDirectory.js";
import { ChatProjectPicker } from "../../../packages/web/src/chat/ChatProjectPicker.js";
import { render } from "../support/render.js";
import { flush } from "./support.js";

function polyfill() {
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
}
polyfill();

function click(el: Element | null | undefined) {
  if (!el) throw new Error("click target missing");
  act(() => {
    (el as HTMLElement).click();
  });
}

function byLabel(label: string): HTMLElement {
  const el = document.querySelector<HTMLElement>(`[aria-label="${label}"]`);
  if (!el)
    throw new Error(
      `[aria-label="${label}"] missing; body=${document.body.textContent?.slice(0, 300)}`,
    );
  return el;
}

function byText(text: string): HTMLElement {
  const el = [...document.querySelectorAll<HTMLElement>("button")].find(
    (button) => button.textContent?.trim() === text,
  );
  if (!el)
    throw new Error(`button "${text}" missing; body=${document.body.textContent?.slice(0, 300)}`);
  return el;
}

function popoverContent(): HTMLElement | null {
  return document.querySelector<HTMLElement>("[data-slot='popover-content']");
}

async function openPicker() {
  click(document.querySelector("button.chat-project-trigger"));
  await flush(6);
}

function typeInto(input: HTMLInputElement, text: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  act(() => {
    setter?.call(input, text);
    input.dispatchEvent(new InputEvent("input", { bubbles: true }));
  });
}

beforeEach(() => {
  document.body.replaceChildren();
});

describe("ChatProjectPicker", () => {
  it("trigger labels the default directory as 选择项目 and a chosen directory by path", () => {
    const first = render(
      <ChatProjectPicker directory="." projectPaths={["."]} onSelect={vi.fn()} />,
    );
    expect(first.container.querySelector(".chat-project-trigger")?.textContent).toContain(
      "选择项目",
    );
    expect(first.container.querySelector(".chat-project-trigger")?.getAttribute("aria-label")).toBe(
      "选择项目",
    );
    first.unmount();

    const second = render(
      <ChatProjectPicker
        directory="/work/alpha"
        projectPaths={["/work/alpha"]}
        onSelect={vi.fn()}
      />,
    );
    const trigger = second.container.querySelector(".chat-project-trigger");
    expect(trigger?.textContent).toContain("/work/alpha");
    expect(trigger?.getAttribute("aria-label")).toBe("选择项目：/work/alpha");
    expect(trigger?.getAttribute("title")).toBe("/work/alpha");
  });

  it("opening lists projects with the current one pressed, and choosing another calls onSelect and closes", async () => {
    const onSelect = vi.fn();
    render(
      <ChatProjectPicker
        directory="/work/beta"
        projectPaths={[".", "/work/alpha", "/work/beta"]}
        onSelect={onSelect}
      />,
    );
    await openPicker();
    const content = popoverContent();
    expect(content?.textContent).toContain("默认工作目录");
    expect(content?.textContent).toContain("/work/alpha");
    const rows = [...(content?.querySelectorAll("button") ?? [])];
    const pressed = rows.filter((row) => row.getAttribute("aria-pressed") === "true");
    expect(pressed.map((row) => row.textContent)).toEqual(["/work/beta"]);

    click(rows.find((row) => row.textContent?.includes("/work/alpha")));
    await flush(6);
    expect(onSelect).toHaveBeenCalledWith("/work/alpha");
    expect(popoverContent()).toBeNull();
  });

  it("manual path form is prefilled, trims on apply, and disables 应用 while blank", async () => {
    const onSelect = vi.fn();
    render(<ChatProjectPicker directory="." projectPaths={["."]} onSelect={onSelect} />);
    await openPicker();
    click(byText("选择其他目录…"));
    await flush(4);
    const input = byLabel("工作目录路径") as HTMLInputElement;
    expect(input.value).toBe("");
    expect((byText("应用") as HTMLButtonElement).disabled).toBe(true);

    typeInto(input, "  /work/manual  ");
    expect((byText("应用") as HTMLButtonElement).disabled).toBe(false);
    click(byText("应用"));
    await flush(4);
    expect(onSelect).toHaveBeenCalledWith("/work/manual");
    expect(popoverContent()).toBeNull();
  });

  it("manual form starts from the current directory and 取消 closes without selecting", async () => {
    const onSelect = vi.fn();
    render(
      <ChatProjectPicker
        directory="/work/current"
        projectPaths={["/work/current"]}
        onSelect={onSelect}
      />,
    );
    await openPicker();
    click(byText("选择其他目录…"));
    await flush(4);
    const input = byLabel("工作目录路径") as HTMLInputElement;
    expect(input.value).toBe("/work/current");
    expect(document.body.textContent).toContain(
      "输入工作目录路径，支持默认工作目录下的相对目录或绝对目录。",
    );

    typeInto(input, "/work/other");
    click(byText("取消"));
    await flush(4);
    expect(onSelect).not.toHaveBeenCalled();
    expect(popoverContent()).toBeNull();
  });

  it("Escape closes the popover and restores focus to the trigger", async () => {
    const onSelect = vi.fn();
    render(<ChatProjectPicker directory="." projectPaths={["."]} onSelect={onSelect} />);
    await openPicker();
    expect(popoverContent()).toBeTruthy();
    const inside = popoverContent()?.querySelector("button") as HTMLElement | null;
    inside?.focus();
    act(() => {
      (inside ?? popoverContent())?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      );
    });
    await flush(6);
    expect(popoverContent()).toBeNull();
    expect(document.activeElement?.getAttribute("aria-label")).toBe("选择项目");
    expect(onSelect).not.toHaveBeenCalled();
  });
});

describe("ChatDirectory", () => {
  it("draft chip shows the last path segment, session chip shows the full path, default shows 默认目录", () => {
    const draft = render(<ChatDirectory directory="/work/alpha" draft />);
    expect(byLabel("查看工作目录").textContent).toContain("alpha");
    expect(byLabel("查看工作目录").textContent).not.toContain("/work");
    draft.unmount();

    const session = render(<ChatDirectory directory="/work/alpha" draft={false} />);
    expect(byLabel("查看工作目录").textContent).toContain("/work/alpha");
    session.unmount();

    render(<ChatDirectory directory="." draft />);
    expect(byLabel("查看工作目录").textContent).toContain("默认目录");
  });

  it("popover explains the default directory root, or shows the full session directory", async () => {
    const first = render(<ChatDirectory directory="." draft />);
    click(byLabel("查看工作目录"));
    await flush(6);
    expect(popoverContent()?.textContent).toContain("默认目录（服务端工作目录根）");
    first.unmount();

    render(<ChatDirectory directory="/srv/work" draft={false} />);
    click(byLabel("查看工作目录"));
    await flush(6);
    expect(popoverContent()?.textContent).toContain("/srv/work");
  });

  it("draft chip falls back to the raw value for a root-only path", () => {
    render(<ChatDirectory directory="/" draft />);
    expect(byLabel("查看工作目录").textContent).toContain("/");
  });
});
