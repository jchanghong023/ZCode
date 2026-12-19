// @vitest-environment jsdom
import { act, useState } from "react";
import { expect, it, onTestFinished, vi } from "vitest";
import "../../../android-chat/web/src/back-navigation.js";
import { ConfirmTeamExitDialog } from "../../../packages/web/src/chat/ChatComposer.js";
import { render } from "../support/render.js";
import { flush } from "../web/harness.js";

function back() {
  const host = window as Window & { zcodeAndroidBack?: () => boolean };
  if (!host.zcodeAndroidBack) throw new Error("No WebView back handler");
  return host.zcodeAndroidBack();
}

it.each([false, true])("系统返回取消团队退出；紧凑模式 %s 不强制重新唤起键盘", async (compact) => {
  const ended = vi.fn();
  function TeamExit() {
    const [open, setOpen] = useState(false);
    return (
      <main id="chat-main">
        <textarea
          data-testid="web-chat-input"
          aria-label="消息草稿"
          defaultValue="仍在编辑的草稿"
        />
        <button onClick={() => setOpen(true)}>请求退出</button>
        <ConfirmTeamExitDialog
          open={open}
          compact={compact}
          onCancel={() => setOpen(false)}
          onConfirm={ended}
        />
      </main>
    );
  }
  const { container } = render(<TeamExit />);
  const action = container.querySelector("button");
  const editor = container.querySelector("textarea");
  if (!action || !editor) throw new Error("Missing chat controls");
  action.focus();
  act(() => action.click());
  expect(document.querySelector('[role="alertdialog"]')?.textContent).toContain("退出团队模式？");
  act(() => expect(back()).toBe(true));
  await flush();
  await vi.waitFor(
    () => {
      if (compact) expect(document.activeElement).not.toBe(editor);
      else expect(document.activeElement).toBe(editor);
    },
    { interval: 5, timeout: 200 },
  );
  expect(ended).not.toHaveBeenCalled();
  expect(editor.value).toBe("仍在编辑的草稿");
  expect(document.querySelector('[role="alertdialog"]')).toBeNull();
  expect(back()).toBe(false);
});

it("设置校验阻止关闭时不把系统返回传给下层对话框，修正后逐层返回", () => {
  const { container } = render(
    <>
      <dialog className="android-chat-settings" open>
        <input aria-label="服务器地址" />
      </dialog>
      <dialog className="level-dialog" open>
        会话模型
      </dialog>
    </>,
  );
  const [settings, levels] = container.querySelectorAll("dialog");
  if (!settings || !levels) throw new Error("Missing dialog layers");
  settings.close = () => {
    settings.open = false;
  };
  levels.close = () => {
    levels.open = false;
  };
  const validation = (event: Event) => event.preventDefault();
  settings.addEventListener("cancel", validation, { once: true });
  onTestFinished(() => settings.removeEventListener("cancel", validation));
  expect(back()).toBe(true);
  expect(settings.open).toBe(true);
  expect(levels.open).toBe(true);
  expect(back()).toBe(true);
  expect(settings.open).toBe(false);
  expect(levels.open).toBe(true);
  expect(back()).toBe(true);
  expect(levels.open).toBe(false);
  expect(back()).toBe(false);
});

it("弹层没消费 Escape 时回退到可见状态面板，不直接离开聊天", () => {
  function Surfaces() {
    const [expanded, setExpanded] = useState(true);
    return (
      <>
        <div data-state="open">
          <button>浮层里的操作</button>
        </div>
        {expanded && (
          <button
            data-status-panel-collapse
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.preventDefault();
                setExpanded(false);
              }
            }}
          >
            收起状态
          </button>
        )}
      </>
    );
  }
  const { container } = render(<Surfaces />);
  const panel = container.querySelector<HTMLButtonElement>("[data-status-panel-collapse]");
  const focused = container.querySelector<HTMLButtonElement>('[data-state="open"] button');
  if (!focused || !panel) throw new Error("Missing chat surfaces");
  Object.defineProperty(panel, "getClientRects", { value: () => [new DOMRect(0, 0, 20, 20)] });
  focused.focus();
  act(() => expect(back()).toBe(true));
  expect(container.querySelector("[data-status-panel-collapse]")).toBeNull();
  expect(document.activeElement).toBe(focused);
  expect(back()).toBe(false);
});
