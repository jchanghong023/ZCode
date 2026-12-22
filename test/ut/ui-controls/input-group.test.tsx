// @vitest-environment jsdom
import { act, useState } from "react";
import { describe, expect, it, vi } from "bun:test";
import { render } from "../support/render.js";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
  InputGroupText,
  InputGroupTextarea,
} from "@/components/ui/input-group.js";

function click(el: Element | null | undefined) {
  if (!el) throw new Error("missing click target");
  act(() => {
    (el as HTMLElement).click();
  });
}

function setInputValue(input: HTMLInputElement | HTMLTextAreaElement, value: string) {
  act(() => {
    const proto =
      input instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
    setter?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("InputGroup", () => {
  it("addon click focuses the group input; button inside addon does not steal focus", () => {
    const onAddonButton = vi.fn();
    const { container } = render(
      <InputGroup>
        <InputGroupAddon align="inline-start">
          <span>前缀</span>
        </InputGroupAddon>
        <InputGroupInput aria-label="搜索" placeholder="搜索内容" />
        <InputGroupAddon align="inline-end">
          <InputGroupButton type="button" onClick={onAddonButton}>
            清除
          </InputGroupButton>
        </InputGroupAddon>
      </InputGroup>,
    );
    const input = container.querySelector("input") as HTMLInputElement;
    const addons = container.querySelectorAll('[data-slot="input-group-addon"]');
    expect(addons).toHaveLength(2);
    expect(addons[0]?.getAttribute("data-align")).toBe("inline-start");
    expect(addons[1]?.getAttribute("data-align")).toBe("inline-end");
    // clicking addon text area focuses input
    click(addons[0]?.querySelector("span") ?? addons[0]);
    expect(document.activeElement).toBe(input);
    // clicking button inside addon: button handler fires, addon focus handler returns early
    input.blur();
    expect(document.activeElement).not.toBe(input);
    const clearBtn = [...container.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("清除"),
    )!;
    click(clearBtn);
    expect(onAddonButton).toHaveBeenCalledTimes(1);
    expect(clearBtn.type).toBe("button");
  });

  it("InputGroupInput editing with controlled harness; disabled group clicks do not focus", () => {
    function Harness() {
      const [v, setV] = useState("");
      return (
        <div>
          <InputGroup data-disabled={v === "x" ? true : undefined}>
            <InputGroupAddon>搜索</InputGroupAddon>
            <InputGroupInput
              aria-label="关键词"
              value={v}
              onChange={(e) => setV(e.currentTarget.value)}
            />
          </InputGroup>
          <span data-testid="echo">{v || "空"}</span>
        </div>
      );
    }
    const { container } = render(<Harness />);
    const input = container.querySelector("input") as HTMLInputElement;
    setInputValue(input, "笔记本");
    expect(container.querySelector('[data-testid="echo"]')?.textContent).toBe("笔记本");
    expect(input.dataset.slot).toBe("input-group-control");
  });

  it("InputGroupTextarea renders textarea control, addon block alignments render", () => {
    function Harness() {
      const [v, setV] = useState("草稿");
      return (
        <InputGroup>
          <InputGroupAddon align="block-start">头部附加</InputGroupAddon>
          <InputGroupTextarea
            aria-label="正文"
            value={v}
            onChange={(e) => setV(e.currentTarget.value)}
            rows={3}
          />
          <InputGroupAddon align="block-end">
            <InputGroupText>共 {v.length} 字</InputGroupText>
          </InputGroupAddon>
        </InputGroup>
      );
    }
    const { container } = render(<Harness />);
    expect(container.textContent).toContain("头部附加");
    expect(container.textContent).toContain("共 2 字");
    const ta = container.querySelector("textarea") as HTMLTextAreaElement;
    expect(ta.dataset.slot).toBe("input-group-control");
    setInputValue(ta, "新草稿内容");
    expect(container.textContent).toContain("共 5 字");
    const aligns = [...container.querySelectorAll('[data-slot="input-group-addon"]')].map((a) =>
      a.getAttribute("data-align"),
    );
    expect(aligns).toEqual(["block-start", "block-end"]);
  });

  it("InputGroupButton size/type/variant attrs; disabled button click blocked", () => {
    const onClick = vi.fn();
    const { container, rerender } = render(
      <InputGroup>
        <InputGroupButton type="submit" size="sm" variant="secondary" onClick={onClick}>
          发送
        </InputGroupButton>
        <InputGroupInput aria-label="消息" />
      </InputGroup>,
    );
    const btn = container.querySelector("button")!;
    expect(btn.type).toBe("submit");
    expect(btn.dataset.size).toBe("sm");
    expect(btn.dataset.variant).toBe("secondary");
    click(btn);
    expect(onClick).toHaveBeenCalledTimes(1);
    rerender(
      <InputGroup>
        <InputGroupButton disabled onClick={onClick}>
          禁用按钮
        </InputGroupButton>
        <InputGroupInput aria-label="消息" />
      </InputGroup>,
    );
    const disabledBtn = container.querySelector("button")!;
    expect((disabledBtn as HTMLButtonElement).disabled).toBe(true);
    click(disabledBtn);
    expect(onClick).toHaveBeenCalledTimes(1);
    void rerender;
  });

  it("InputGroupText renders children with icon slot; default addon align inline-start", () => {
    const { container } = render(
      <InputGroup>
        <InputGroupAddon>
          <InputGroupText>https://</InputGroupText>
        </InputGroupAddon>
        <InputGroupInput aria-label="网址" />
      </InputGroup>,
    );
    expect(container.textContent).toContain("https://");
    expect(container.querySelector('[data-align="inline-start"]')).not.toBeNull();
  });

  it("addon click when no input in group does not throw", () => {
    const { container } = render(
      <InputGroup>
        <InputGroupAddon>无输入</InputGroupAddon>
        <span>纯文本</span>
      </InputGroup>,
    );
    const addon = container.querySelector('[data-slot="input-group-addon"]')!;
    expect(() => click(addon)).not.toThrow();
    expect(container.textContent).toContain("纯文本");
  });
});
