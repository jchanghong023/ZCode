// @vitest-environment jsdom
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { render } from "../support/render.js";
import { WorkspaceSidebarFooter } from "../../../packages/ui/src/WorkspaceSidebarFooter.js";
import { TID_LOGIN_TRIGGER, TID_TASK_SETTINGS_BUTTON } from "@zcode/shared/test-ids";
import {
  byText,
  click,
  makePlatform,
  makeServices,
  openWithKeyboard,
  pickItem,
  polyfillRadix,
  providers,
  settle,
} from "./harness.js";

polyfillRadix();

afterEach(() => {
  vi.restoreAllMocks();
});

function mountFooter(props: Partial<Parameters<typeof WorkspaceSidebarFooter>[0]> = {}) {
  const platform = makePlatform();
  const services = makeServices({});
  const view = render(
    providers(
      platform,
      services,
      <WorkspaceSidebarFooter
        customMenuContent={<div data-testid="custom-content">自定义菜单项</div>}
        profileLabel="张三"
        profileAriaLabel="账户菜单"
        profileDescription="zhangsan@example.com"
        {...props}
      />,
    ),
  );
  return { view, platform, container: view.container };
}

function profileTrigger(container: HTMLElement): HTMLElement {
  const node = container.querySelector<HTMLElement>(`[data-testid="${TID_LOGIN_TRIGGER}"]`);
  if (!node) throw new Error("找不到账户触发器");
  return node;
}

function settingsButton(container: HTMLElement): HTMLButtonElement {
  const node = container.querySelector<HTMLButtonElement>(
    `[data-testid="${TID_TASK_SETTINGS_BUTTON}"]`,
  );
  if (!node) throw new Error("找不到设置按钮");
  return node;
}

describe("WorkspaceSidebarFooter 基本渲染", () => {
  it("显示 profileLabel 与描述，触发器带 profileAriaLabel，含默认头像", () => {
    const { container, view } = mountFooter();
    expect(container.textContent).toContain("张三");
    expect(container.textContent).toContain("zhangsan@example.com");
    const trigger = profileTrigger(container);
    expect(trigger.getAttribute("aria-label")).toBe("账户菜单");
    // 默认头像回退为 User 图标（AvatarFallback 内 svg 存在）。
    expect(trigger.querySelector("svg")).not.toBeNull();
    view.unmount();
  });

  it("自定义头像节点被使用而非默认头像", () => {
    const { container, view } = mountFooter({
      profileAvatar: <span data-testid="my-avatar">头像X</span>,
    });
    expect(container.querySelector('[data-testid="my-avatar"]')?.textContent).toBe("头像X");
    view.unmount();
  });

  it("无 profileDescription 时不渲染描述行", () => {
    const { container, view } = mountFooter({ profileDescription: undefined });
    expect(container.textContent).not.toContain("example.com");
    expect(container.textContent).toContain("张三");
    view.unmount();
  });

  it("profileLabel 可为任意 ReactNode", () => {
    const { container, view } = mountFooter({
      profileLabel: (
        <span>
          李四 <em>在线</em>
        </span>
      ),
    });
    expect(container.textContent).toContain("李四");
    expect(container.textContent).toContain("在线");
    view.unmount();
  });
});

describe("WorkspaceSidebarFooter 账户菜单", () => {
  it("点击账户触发器打开菜单，含自定义内容与界面缩放子菜单入口", async () => {
    const { container, view } = mountFooter();
    openWithKeyboard(profileTrigger(container));
    await settle(50);
    expect(document.body.textContent).toContain("自定义菜单项");
    expect(document.body.textContent).toContain("界面缩放");
    view.unmount();
  });

  it("界面缩放子菜单含放大/缩小/实际大小，分别调用平台缩放命令", async () => {
    const { container, view, platform } = mountFooter();
    openWithKeyboard(profileTrigger(container));
    await settle(50);
    const subTrigger = byText(document.body, "界面缩放");
    act(() => {
      subTrigger.dispatchEvent(
        new MouseEvent("pointermove", { bubbles: true, clientX: 10, clientY: 10 }),
      );
      subTrigger.focus();
    });
    await settle(200);
    act(() => {
      subTrigger.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }),
      );
    });
    await settle(200);
    expect(document.body.textContent).toContain("放大");
    expect(document.body.textContent).toContain("缩小");
    expect(document.body.textContent).toContain("实际大小");

    // 固定驱动顺序：可能重开子菜单，开合有动画定时器时重新悬停/展开一次。
    async function pickZoom(label: string) {
      if (!document.body.textContent.includes(label)) {
        openWithKeyboard(profileTrigger(container));
        await settle(50);
        const again = byText(document.body, "界面缩放");
        act(() => {
          again.dispatchEvent(
            new MouseEvent("pointermove", { bubbles: true, clientX: 10, clientY: 10 }),
          );
          again.focus();
        });
        await settle(200);
        act(() => {
          again.dispatchEvent(
            new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }),
          );
        });
        await settle(200);
      }
      pickItem(byText(document.body, label));
      await settle(60);
    }

    await pickZoom("放大");
    expect(platform.changeInterfaceZoom).toHaveBeenCalledWith("in");
    await pickZoom("缩小");
    expect(platform.changeInterfaceZoom).toHaveBeenCalledWith("out");
    await pickZoom("实际大小");
    expect(platform.changeInterfaceZoom).toHaveBeenCalledWith("reset");
    expect(platform.changeInterfaceZoom.mock.calls).toEqual([["in"], ["out"], ["reset"]]);
    view.unmount();
  });
});

describe("WorkspaceSidebarFooter 设置按钮", () => {
  it("默认模式点击调用 onSettingsButtonClick，aria-label 为设置", () => {
    const onSettingsButtonClick = vi.fn();
    const { container, view } = mountFooter({ onSettingsButtonClick });
    const button = settingsButton(container);
    expect(button.getAttribute("aria-label")).toBe("设置");
    expect(button.disabled).toBe(false);
    click(button);
    expect(onSettingsButtonClick).toHaveBeenCalledTimes(1);
    view.unmount();
  });

  it("settingsButtonMode=back 时 aria-label 为返回工作区且仍触发回调", () => {
    const onSettingsButtonClick = vi.fn();
    const { container, view } = mountFooter({
      onSettingsButtonClick,
      settingsButtonMode: "back",
    });
    const button = settingsButton(container);
    expect(button.getAttribute("aria-label")).toBe("返回工作区");
    click(button);
    expect(onSettingsButtonClick).toHaveBeenCalledTimes(1);
    view.unmount();
  });

  it("未传 onSettingsButtonClick 时按钮禁用", () => {
    const { container, view } = mountFooter();
    expect(settingsButton(container).disabled).toBe(true);
    view.unmount();
  });
});

describe("WorkspaceSidebarFooter 紧凑模式", () => {
  it("compact 时隐藏描述文本区（sr-only）且不显示 Chevron，触发器尺寸收紧", () => {
    const { container, view } = mountFooter({ compact: true });
    const trigger = profileTrigger(container);
    const labelBlock = trigger.querySelector(".sr-only");
    expect(labelBlock).not.toBeNull();
    expect(labelBlock?.textContent).toContain("张三");
    expect(trigger.className).toContain("size-10");
    view.unmount();
  });

  it("compact 时账户菜单仍可打开自定义内容", async () => {
    const { container, view } = mountFooter({ compact: true });
    openWithKeyboard(profileTrigger(container));
    await settle(50);
    expect(document.body.textContent).toContain("自定义菜单项");
    view.unmount();
  });

  it("非 compact 时文本区可见（无 sr-only）", () => {
    const { container, view } = mountFooter({ compact: false });
    const trigger = profileTrigger(container);
    expect(trigger.querySelector(".sr-only")).toBeNull();
    view.unmount();
  });
});

describe("WorkspaceSidebarFooter className 与菜单状态", () => {
  it("自定义 className 合并到 footer 根节点", () => {
    const { container, view } = mountFooter({ className: "my-footer-class" });
    const footer = container.querySelector("footer");
    expect(footer?.className).toContain("my-footer-class");
    view.unmount();
  });

  it("菜单打开状态由内部 state 驱动：Escape 关闭后可再次打开", async () => {
    const { container, view } = mountFooter();
    openWithKeyboard(profileTrigger(container));
    await settle(50);
    expect(document.body.textContent).toContain("自定义菜单项");
    act(() => {
      document.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      );
    });
    await settle(80);
    openWithKeyboard(profileTrigger(container));
    await settle(50);
    expect(document.body.textContent).toContain("自定义菜单项");
    view.unmount();
  });
});
