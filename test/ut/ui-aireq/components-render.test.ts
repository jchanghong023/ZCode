// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "bun:test";
import {
  AIReqEmployeeAvatar,
  AIReqPersonLabel,
  EmployeeAvatarTemplate,
} from "../../../packages/ui/src/aireq/AIReqEmployeeAvatar.js";
import { ZCodeIntlProvider } from "../../../packages/ui/src/i18n/IntlProvider.js";
import { AIReqPersonalConfigScope } from "../../../packages/ui/src/aireq/settings/AIReqPersonalConfigScope.js";
import { AIReqDiscardDraftButton } from "../../../packages/ui/src/aireq/settings/AIReqDiscardDraftButton.js";
import {
  AIReqWorkspaceActiveContext,
  useAIReqWorkspaceActive,
} from "../../../packages/ui/src/aireq/shell/AIReqWorkspaceActiveContext.js";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function avatarHtml(template: string | undefined, employeeNumber?: string) {
  return renderToStaticMarkup(
    createElement(
      EmployeeAvatarTemplate.Provider,
      { value: template },
      createElement(AIReqEmployeeAvatar, { employeeNumber }),
    ),
  );
}

describe("AIReqEmployeeAvatar template gating", () => {
  it("renders an encoded https avatar only for a real employee number", () => {
    const html = avatarHtml("https://cdn.example.test/u/{工号}/avatar.png", "12345678");
    expect(html).toContain('src="https://cdn.example.test/u/12345678/avatar.png"');
    expect(html).toContain('data-slot="avatar-image"');
    expect(html).toContain("no-referrer");
    expect(html).toContain('loading="lazy"');
  });

  it.each([
    ["http://cdn.example.test/{工号}.png", "12345678"],
    ["https://cdn.example.test/fixed.png", "12345678"],
    ["https://cdn.example.test/{工号}.png", "00000000"],
    ["https://cdn.example.test/{工号}.png", "s12345678"],
    ["https://cdn.example.test/{工号}.png", "abc"],
    ["https://cdn.example.test/{工号}.png", undefined],
    [undefined, "12345678"],
    ["", "12345678"],
  ])("no avatar image for template=%s employee=%s", (template, employee) => {
    const html = avatarHtml(template as string | undefined, employee as string | undefined);
    expect(html).not.toContain("avatar-image");
    // fallback icon still renders so the slot is not blank
    expect(html).toContain("svg");
  });

  it("hides the fallback once the image loads and brings it back on error", () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    try {
      act(() => {
        root.render(
          createElement(
            EmployeeAvatarTemplate.Provider,
            { value: "https://cdn.example.test/{工号}.png" },
            createElement(AIReqEmployeeAvatar, { employeeNumber: "12345678" }),
          ),
        );
      });
      const img = container.querySelector('img[data-slot="avatar-image"]')!;
      expect(img).not.toBeNull();
      expect(container.querySelector('[data-slot="avatar-fallback"]')).not.toBeNull();
      act(() => {
        img.dispatchEvent(new Event("load", { bubbles: true }));
      });
      expect(container.querySelector('[data-slot="avatar-fallback"]')).toBeNull();
      expect(container.querySelector('img[data-slot="avatar-image"]')!.className).not.toContain(
        "invisible",
      );
      act(() => {
        img.dispatchEvent(new Event("error", { bubbles: true }));
      });
      expect(container.querySelector('[data-slot="avatar-fallback"]')).not.toBeNull();
      expect(container.querySelector('img[data-slot="avatar-image"]')!.className).toContain(
        "invisible",
      );
    } finally {
      act(() => root.unmount());
      container.remove();
    }
  });
});

describe("AIReqPersonLabel", () => {
  it("converts a trailing account to the display number and keeps the name", () => {
    const html = renderToStaticMarkup(createElement(AIReqPersonLabel, { value: "张三 s12345678" }));
    expect(html).toContain("张三 12345678");
    expect(html).toContain('title="张三 12345678"');
  });

  it("plain account alone becomes just the number", () => {
    const html = renderToStaticMarkup(createElement(AIReqPersonLabel, { value: "s12345678" }));
    expect(html).toContain(">12345678<");
  });

  it("names without an account tail stay intact", () => {
    expect(renderToStaticMarkup(createElement(AIReqPersonLabel, { value: "张三" }))).toContain(
      "张三",
    );
    expect(
      renderToStaticMarkup(createElement(AIReqPersonLabel, { value: "John Smith" })),
    ).toContain("John Smith");
  });

  it("empty and dash values render the placeholder without avatar markup", () => {
    for (const value of [undefined, "", "   ", "—"] as Array<string | undefined>) {
      const html = renderToStaticMarkup(createElement(AIReqPersonLabel, { value }));
      expect(html).toBe("—");
    }
  });
});

describe("workspace-active context", () => {
  it("the shell provider deactivates workspace interaction for covered panes", () => {
    const inactive = renderToStaticMarkup(
      createElement(
        AIReqWorkspaceActiveContext.Provider,
        { value: false },
        createElement(function Probe() {
          return createElement("span", null, String(useAIReqWorkspaceActive()));
        }),
      ),
    );
    expect(inactive).toBe("<span>false</span>");
  });
});

describe("AIReqPersonalConfigScope (zh-CN fixed locale)", () => {
  it("announces shared scope and keeps explanation children inside details", () => {
    const html = renderToStaticMarkup(
      createElement(
        ZCodeIntlProvider,
        null,
        createElement(AIReqPersonalConfigScope, null, createElement("p", null, "自定义说明")),
      ),
    );
    expect(html).toContain('data-testid="aireq-personal-config-scope"');
    expect(html).toContain("所有项目和 Release 共享");
    expect(html).toContain("配置说明");
    expect(html).toContain("自定义说明");
    expect(html).toContain("切换工号不会创建独立配置");
    expect(html).toContain("外观设置仅保存在当前浏览器");
  });
});

describe("AIReqDiscardDraftButton", () => {
  function render(disabled: boolean) {
    return renderToStaticMarkup(
      createElement(
        ZCodeIntlProvider,
        null,
        createElement(AIReqDiscardDraftButton, {
          description: "未保存的修改将丢失。",
          disabled,
          onDiscard: () => undefined,
          focusAfterDiscard: { current: null },
        }),
      ),
    );
  }

  it("renders the discard trigger with disabled state", () => {
    expect(render(false)).toContain("放弃全部草稿");
    expect(render(false)).not.toMatch(/\bdisabled=""/);
    expect(render(true)).toMatch(/\bdisabled=""/);
  });
});
