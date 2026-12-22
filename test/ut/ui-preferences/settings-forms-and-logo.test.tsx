// @vitest-environment jsdom
import { act, useState } from "react";
import { beforeEach, describe, expect, it, vi } from "bun:test";

const mocks = vi.hoisted(() => ({ theme: "zai-dark" as string }));

vi.mock("@/store/StoreProvider.js", () => ({
  useZCodeStoreWithDefault: (_selector: unknown, fallback: string) => mocks.theme ?? fallback,
}));

import { render } from "../support/render.js";
import { SettingsFormActions } from "../../../packages/ui/src/settings/SettingsFormActions.js";
import { SettingsFormTextarea } from "../../../packages/ui/src/settings/SettingsFormTextarea.js";
import { ProviderLogo } from "../../../packages/ui/src/settings/model-provider-section/ProviderLogo.js";
import { click, polyfillDom, setInputValue, wrapIntl } from "./harness.js";

polyfillDom();

beforeEach(() => {
  mocks.theme = "zai-dark";
});

describe("SettingsFormTextarea", () => {
  it("renders a textarea honoring value, placeholder and rows", () => {
    const { container } = render(
      wrapIntl(<SettingsFormTextarea value="已有内容" placeholder="输入说明" rows={4} readOnly />),
    );
    const textarea = container.querySelector<HTMLTextAreaElement>("textarea")!;
    expect(textarea.value).toBe("已有内容");
    expect(textarea.getAttribute("placeholder")).toBe("输入说明");
    expect(textarea.rows).toBe(4);
    expect(textarea.className).toContain("rounded-lg");
    expect(textarea.className).toContain("border-input-border");
  });

  it("forwards edits through onChange", () => {
    const seen: string[] = [];
    function StatefulTextarea() {
      const [value, setValue] = useState("");
      return (
        <>
          <SettingsFormTextarea
            value={value}
            aria-label="备注"
            onChange={(event) => {
              seen.push(event.target.value);
              setValue(event.target.value);
            }}
          />
          <output data-testid="textarea-state">{value}</output>
        </>
      );
    }
    const { container } = render(wrapIntl(<StatefulTextarea />));
    const textarea = container.querySelector<HTMLTextAreaElement>("textarea")!;
    setInputValue(textarea, "新说明文字");
    expect(seen).toEqual(["新说明文字"]);
    expect(container.querySelector("[data-testid='textarea-state']")?.textContent).toBe(
      "新说明文字",
    );
    expect(textarea.value).toBe("新说明文字");
  });

  it("merges a custom class and respects disabled", () => {
    const { container } = render(
      wrapIntl(<SettingsFormTextarea value="x" disabled className="my-textarea" />),
    );
    const textarea = container.querySelector<HTMLTextAreaElement>("textarea")!;
    expect(textarea.disabled).toBe(true);
    expect(textarea.className).toContain("my-textarea");
    expect(textarea.className).toContain("bg-input");
  });
});

describe("SettingsFormActions", () => {
  it("renders the leading action before the primary actions", () => {
    const onSave = vi.fn();
    const { container } = render(
      wrapIntl(
        <SettingsFormActions leadingAction={<button type="button">测试连接</button>}>
          <button type="button">取消</button>
          <button type="button" onClick={onSave}>
            保存
          </button>
        </SettingsFormActions>,
      ),
    );
    const text = container.textContent ?? "";
    expect(text.indexOf("测试连接")).toBeLessThan(text.indexOf("取消"));
    expect(text.indexOf("取消")).toBeLessThan(text.indexOf("保存"));
    const save = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent === "保存",
    )!;
    click(save);
    expect(onSave).toHaveBeenCalledTimes(1);
  });

  it("works without a leading action", () => {
    const { container } = render(
      wrapIntl(
        <SettingsFormActions>
          <button type="button">确认</button>
        </SettingsFormActions>,
      ),
    );
    expect(container.textContent).toContain("确认");
    expect(container.querySelectorAll("button")).toHaveLength(1);
  });
});

describe("ProviderLogo", () => {
  it("falls back to the package icon when no logo is configured", () => {
    const { container } = render(wrapIntl(<ProviderLogo />));
    expect(container.querySelector("img")).toBeNull();
    const icon = container.querySelector("svg");
    expect(icon?.getAttribute("aria-hidden")).toBe("true");
  });

  it("falls back for an unknown builtin key and for a null logo", () => {
    const { container, rerender } = render(
      wrapIntl(<ProviderLogo logo={{ type: "builtin", key: "no-such-provider" }} />),
    );
    expect(container.querySelector("img")).toBeNull();
    rerender(wrapIntl(<ProviderLogo logo={null} className="logo-slot" />));
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("svg")?.getAttribute("class")).toContain("logo-slot");
  });

  it("renders an image with a resolved source for a known builtin key", () => {
    const { container } = render(
      wrapIntl(<ProviderLogo logo={{ type: "builtin", key: "openai" }} className="size-5" />),
    );
    const img = container.querySelector<HTMLImageElement>("img")!;
    expect(img).not.toBeNull();
    expect(img.getAttribute("src")).toBeTruthy();
    expect(img.getAttribute("alt")).toBe("");
    expect(img.getAttribute("aria-hidden")).toBe("true");
    expect(img.className).toContain("size-5");
    expect(img.className).toContain("object-contain");
  });

  it("switches the dual-variant logo between light and dark theme sources", () => {
    const logo = { type: "builtin", key: "openrouter" } as const;
    mocks.theme = "zai-light";
    const { container, rerender } = render(wrapIntl(<ProviderLogo logo={logo} />));
    const lightSrc = container.querySelector<HTMLImageElement>("img")?.getAttribute("src");
    expect(lightSrc).toBeTruthy();

    mocks.theme = "zai-dark";
    rerender(wrapIntl(<ProviderLogo logo={logo} />));
    const darkSrc = container.querySelector<HTMLImageElement>("img")?.getAttribute("src");
    expect(darkSrc).toBeTruthy();
    expect(darkSrc).not.toBe(lightSrc);
  });

  it("keeps the same source across themes for single-variant logos", () => {
    const logo = { type: "builtin", key: "anthropic" } as const;
    mocks.theme = "zai-light";
    const { container, rerender } = render(wrapIntl(<ProviderLogo logo={logo} />));
    const lightSrc = container.querySelector<HTMLImageElement>("img")?.getAttribute("src");
    mocks.theme = "zai-dark";
    rerender(wrapIntl(<ProviderLogo logo={logo} />));
    expect(container.querySelector<HTMLImageElement>("img")?.getAttribute("src")).toBe(lightSrc);
  });

  it("falls back when the logo image fails to load, and recovers for a different logo", async () => {
    const { container, rerender } = render(
      wrapIntl(<ProviderLogo logo={{ type: "builtin", key: "openai" }} />),
    );
    const img = container.querySelector<HTMLImageElement>("img")!;
    await act(async () => {
      img.dispatchEvent(new Event("error"));
    });
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("svg")).not.toBeNull();

    // 同一 src 再次渲染仍保持兜底，不反复请求坏图
    rerender(wrapIntl(<ProviderLogo logo={{ type: "builtin", key: "openai" }} />));
    expect(container.querySelector("img")).toBeNull();

    // 换到另一个 logo（不同 src）重新尝试加载
    rerender(wrapIntl(<ProviderLogo logo={{ type: "builtin", key: "deepseek" }} />));
    expect(container.querySelector("img")).not.toBeNull();
  });
});
