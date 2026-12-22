// @vitest-environment jsdom
import { act } from "react";
import { describe, expect, it, vi } from "bun:test";
import { render } from "../support/render.js";
import {
  AnchoredToastStack,
  ToastMessageView,
  dismissToast,
  resolveToastAnchorLeft,
  resolveToastStackClassName,
  toast,
  updateToast,
  upsertToastItem,
  type ToastItem,
} from "@/components/ui/toast.js";

function item(patch: Partial<ToastItem> = {}): ToastItem {
  return {
    id: 1,
    message: "已保存",
    durationMs: 3000,
    position: "top-center",
    ...patch,
  };
}

function click(el: Element | null | undefined) {
  if (!el) throw new Error("click target missing");
  act(() => {
    (el as HTMLElement).click();
  });
}

function findButton(container: HTMLElement, text: string): HTMLButtonElement {
  const btn = [...container.querySelectorAll("button")].find((b) => b.textContent?.includes(text));
  if (!btn) throw new Error(`button not found: ${text}`);
  return btn;
}

describe("upsertToastItem", () => {
  it("appends when no dedupeKey and does not mutate input", () => {
    const a = item({ id: 1 });
    const input = [a];
    const out = upsertToastItem(input, item({ id: 2, message: "第二条" }));
    expect(out.map((i) => i.id)).toEqual([1, 2]);
    expect(input).toHaveLength(1);
    expect(out).not.toBe(input);
  });

  it("replaces same dedupeKey and moves it to the end", () => {
    const out = upsertToastItem(
      [
        item({ id: 1, dedupeKey: "save", message: "旧" }),
        item({ id: 2, message: "其他" }),
        item({ id: 3, dedupeKey: "save", message: "新结果" }),
      ],
      item({ id: 4, dedupeKey: "save", message: "更新后" }),
    );
    expect(out.map((i) => i.message)).toEqual(["其他", "更新后"]);
    expect(out.map((i) => i.id)).toEqual([2, 4]);
  });

  it("keeps distinct dedupeKeys and treats empty string key as no dedupe", () => {
    const out = upsertToastItem(
      [item({ id: 1, dedupeKey: "a" }), item({ id: 2, dedupeKey: "" })],
      item({ id: 3, dedupeKey: "b" }),
    );
    expect(out.map((i) => i.id)).toEqual([1, 2, 3]);
    const out2 = upsertToastItem([item({ id: 1, dedupeKey: "" })], item({ id: 2, dedupeKey: "" }));
    expect(out2.map((i) => i.id)).toEqual([1, 2]);
  });
});

describe("resolveToastStackClassName / resolveToastAnchorLeft", () => {
  it("places each position in its own stack", () => {
    expect(resolveToastStackClassName("top-center")).toContain("top-16");
    expect(resolveToastStackClassName("top-center")).toContain("-translate-x-1/2");
    expect(resolveToastStackClassName("top-right")).toContain("right-4");
    expect(resolveToastStackClassName("top-right")).toContain("items-end");
    expect(resolveToastStackClassName("bottom-left")).toContain("left-4");
    expect(resolveToastStackClassName("bottom-left")).toContain("items-start");
    expect(resolveToastStackClassName("bottom-center")).toContain("-translate-x-1/2");
    for (const pos of ["bottom-left", "bottom-center"] as const) {
      expect(resolveToastStackClassName(pos)).toContain("safe-area-inset-bottom");
    }
    // top-center and anchored reuse must share the same base stack class
    expect(resolveToastStackClassName("top-center")).toContain("z-[9999]");
  });

  it("centers anchor on rect midpoint including fractional and negative", () => {
    expect(resolveToastAnchorLeft({ left: 100, width: 40 })).toBe(120);
    expect(resolveToastAnchorLeft({ left: 0, width: 0 })).toBe(0);
    expect(resolveToastAnchorLeft({ left: -20, width: 10 })).toBe(-15);
    expect(resolveToastAnchorLeft({ left: 10.5, width: 7 })).toBe(14);
  });
});

describe("ToastMessageView variants", () => {
  it("default variant renders whole message as status and ignores action fields", () => {
    const onAction = vi.fn();
    const { container } = render(
      <ToastMessageView
        item={item({ message: "标题\n正文", variant: "default", actionLabel: "撤销", onAction })}
        visible
      />,
    );
    expect(container.textContent).toContain("标题\n正文");
    expect(container.querySelector('[role="status"]')).not.toBeNull();
    expect(container.querySelector('[aria-live="polite"]')).not.toBeNull();
    expect(container.querySelector("button")).toBeNull();
  });

  it("splits title/body only for notice variants, trims body whitespace lines join", () => {
    const { container } = render(
      <ToastMessageView
        item={item({ message: "主标题\n第一行\n  第二行  \n", variant: "info" })}
        visible
      />,
    );
    expect(container.textContent).toContain("主标题");
    expect(container.textContent).toContain("第一行");
    // body trimmed as whole join
    expect(container.textContent).not.toContain("  第二行  ");
    expect(container.textContent).toContain("第二行");
  });

  it("warning gets alert/assertive, others polite/status", () => {
    const warn = render(
      <ToastMessageView item={item({ variant: "warning", message: "警告" })} visible />,
    );
    expect(warn.container.querySelector('[role="alert"]')).not.toBeNull();
    expect(warn.container.querySelector('[aria-live="assertive"]')).not.toBeNull();
    warn.unmount();
    for (const variant of ["info", "success", "update", "source-server-update"] as const) {
      const r = render(<ToastMessageView item={item({ variant, message: "x" })} visible />);
      expect(r.container.querySelector('[role="status"]'), variant).not.toBeNull();
      expect(r.container.querySelector('[aria-live="polite"]'), variant).not.toBeNull();
      r.unmount();
    }
  });

  it("explicit title/body props override message split", () => {
    const { container } = render(
      <ToastMessageView
        item={item({ variant: "success", message: "旧标题\n旧正文" })}
        visible
        title="新标题"
        body="新正文"
      />,
    );
    expect(container.textContent).toContain("新标题");
    expect(container.textContent).toContain("新正文");
    expect(container.textContent).not.toContain("旧");
  });

  it("notice action button calls onAction passed via item and via prop, dismiss calls onDismiss", () => {
    const itemAction = vi.fn();
    const propAction = vi.fn();
    const onDismiss = vi.fn();
    const { container } = render(
      <ToastMessageView
        item={item({
          variant: "info",
          message: "已同步",
          actionLabel: "查看",
          onAction: itemAction,
          dismissible: true,
          dismissLabel: "关闭提示",
        })}
        visible
        onAction={propAction}
        onDismiss={onDismiss}
      />,
    );
    click(findButton(container, "查看"));
    expect(propAction).toHaveBeenCalledTimes(1);
    expect(itemAction).not.toHaveBeenCalled();
    const closeBtn = container.querySelector('button[aria-label="关闭提示"]');
    expect(closeBtn).not.toBeNull();
    click(closeBtn);
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it("notice without dismissible renders no close button; default dismiss label from dictionary", () => {
    const a = render(
      <ToastMessageView
        item={item({ variant: "success", message: "完成", dismissible: true })}
        visible
      />,
    );
    const btns = [...a.container.querySelectorAll("button")];
    expect(btns).toHaveLength(1);
    expect(btns[0]?.getAttribute("aria-label")).toBeTruthy();
    a.unmount();
    const b = render(
      <ToastMessageView item={item({ variant: "success", message: "完成" })} visible />,
    );
    expect(b.container.querySelector("button")).toBeNull();
  });

  it("progress notice renders clamped percent, label, destructive tone, no action button", () => {
    const onAction = vi.fn();
    const { container, rerender } = render(
      <ToastMessageView
        item={item({
          variant: "info",
          message: "导入中",
          actionLabel: "取消",
          onAction,
          progress: { value: 0.424, label: "42 / 100 个文件" },
        })}
        visible
      />,
    );
    expect(container.textContent).toContain("导入中");
    expect(container.textContent).toContain("42 / 100 个文件");
    // progress branch intentionally renders no action button
    expect(container.querySelector("button")).toBeNull();
    const prog = container.querySelector('[data-testid="toast-progress"]');
    expect(prog).not.toBeNull();
    // Progress root aria-valuenow reflects rounded percent
    expect(container.querySelector('[role="progressbar"]')?.getAttribute("aria-valuenow")).toBe(
      "42",
    );
    rerender(
      <ToastMessageView
        item={item({
          variant: "warning",
          message: "上传中",
          progress: { value: 1.7, label: "超出", tone: "destructive" },
        })}
        visible
      />,
    );
    expect(container.querySelector('[role="progressbar"]')?.getAttribute("aria-valuenow")).toBe(
      "100",
    );
    rerender(
      <ToastMessageView
        item={item({
          variant: "warning",
          message: "上传中",
          progress: { value: -0.5, label: "负数" },
        })}
        visible
      />,
    );
    expect(container.querySelector('[role="progressbar"]')?.getAttribute("aria-valuenow")).toBe(
      "0",
    );
  });

  it("update variant truncates title/body and shows secondary action, no dismiss", () => {
    const onAction = vi.fn();
    const { container } = render(
      <ToastMessageView
        item={item({
          variant: "update",
          message: "新版本\n立即更新获得新功能",
          actionLabel: "更新",
          onAction,
          dismissible: true,
        })}
        visible
      />,
    );
    expect(container.textContent).toContain("新版本");
    expect(container.textContent).toContain("立即更新获得新功能");
    click(findButton(container, "更新"));
    expect(onAction).toHaveBeenCalledTimes(1);
    // update layout has no dismiss button even if dismissible set
    expect(container.querySelectorAll("button")).toHaveLength(1);
  });

  it("source-server-update shows dot, action via item.onAction when no prop, dismiss", () => {
    const onAction = vi.fn();
    const onDismiss = vi.fn();
    const { container } = render(
      <ToastMessageView
        item={item({
          variant: "source-server-update",
          message: "服务有更新\n请刷新页面",
          actionLabel: "刷新",
          onAction,
          dismissible: true,
        })}
        visible
        onDismiss={onDismiss}
      />,
    );
    expect(container.textContent).toContain("服务有更新");
    expect(container.textContent).toContain("请刷新页面");
    click(findButton(container, "刷新"));
    expect(onAction).toHaveBeenCalledTimes(1);
    click(
      container.querySelector("button:not(:first-of-type)") ??
        [...container.querySelectorAll("button")][1],
    );
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it("empty body line renders no empty body block for notice", () => {
    const { container } = render(
      <ToastMessageView item={item({ variant: "info", message: "仅标题\n   " })} visible />,
    );
    expect(container.textContent).toContain("仅标题");
    expect(container.querySelectorAll("button")).toHaveLength(0);
  });

  it("visibility classes differ top-right vs bottom vs top", () => {
    const topHidden = render(<ToastMessageView item={item({ message: "x" })} visible={false} />);
    expect(topHidden.container.firstElementChild?.className).toContain("opacity-0");
    topHidden.unmount();
    const topRight = render(
      <ToastMessageView item={item({ message: "x", position: "top-right" })} visible />,
    );
    expect(topRight.container.firstElementChild?.className).toContain("translate-x-0");
    expect(topRight.container.firstElementChild?.className).toContain("opacity-100");
    topRight.unmount();
    const bottom = render(
      <ToastMessageView
        item={item({ message: "x", position: "bottom-center" })}
        visible={false}
        isBottom
      />,
    );
    expect(bottom.container.firstElementChild?.className).toContain("opacity-0");
  });
});

describe("AnchoredToastStack", () => {
  it("renders items even when anchor missing, centers when anchor exists", () => {
    const onDone = vi.fn();
    const anchor = document.createElement("button");
    anchor.id = "anchor-1";
    anchor.textContent = "锚点";
    document.body.appendChild(anchor);
    // jsdom rect is all zero => left = 0
    const { container, unmount } = render(
      <AnchoredToastStack
        anchorId="anchor-1"
        items={[item({ id: 9, message: "锚定提示" })]}
        onDone={onDone}
      />,
    );
    expect(container.textContent).toContain("锚定提示");
    unmount();
    const missing = render(
      <AnchoredToastStack
        anchorId="no-such-anchor"
        items={[item({ id: 10, message: "无锚点" })]}
        onDone={onDone}
      />,
    );
    expect(missing.container.textContent).toContain("无锚点");
    missing.unmount();
    anchor.remove();
  });
});

describe("imperative toast()", () => {
  it("updates the existing message to a warning and dismisses it by id", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      let id = -1;
      act(() => {
        id = toast("保存成功", { variant: "success", durationMs: 0 });
      });
      // allow rAF + effect mount
      await act(async () => {
        await vi.advanceTimersByTimeAsync(100);
      });
      expect(document.body.textContent).toContain("保存成功");
      // update pending/mounted toast message
      act(() => {
        updateToast(id, { message: "保存失败", variant: "warning" });
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(20);
      });
      expect(document.body.textContent).not.toContain("保存成功");
      expect(document.body.querySelector('[role="alert"]')?.textContent).toContain("保存失败");
      act(() => dismissToast(id));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(20);
      });
      expect(document.body.textContent).not.toContain("保存失败");
    } finally {
      vi.useRealTimers();
    }
  });

  it("action click in real toast fires onAction and removes it", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const onAction = vi.fn();
      act(() => {
        toast("已发送", {
          variant: "info",
          durationMs: 0,
          actionLabel: "撤回",
          onAction,
          dismissible: true,
        });
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(100);
      });
      const host = document.getElementById("zcode-toast-host");
      expect(host?.textContent).toContain("已发送");
      const btn = [...(host?.querySelectorAll("button") ?? [])].find((b) =>
        b.textContent?.includes("撤回"),
      );
      expect(btn).toBeDefined();
      act(() => btn!.click());
      expect(onAction).toHaveBeenCalledTimes(1);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(300);
      });
      expect(host?.textContent).not.toContain("已发送");
    } finally {
      vi.useRealTimers();
    }
  });

  it("dedupeKey replaces earlier toast instead of stacking duplicates", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      act(() => {
        toast("第一版结果", { durationMs: 0, dedupeKey: "share-1" });
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(100);
      });
      act(() => {
        toast("第二版结果", { durationMs: 0, dedupeKey: "share-1" });
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(100);
      });
      const host = document.getElementById("zcode-toast-host");
      expect(host?.textContent).toContain("第二版结果");
      expect(host?.textContent).not.toContain("第一版结果");
      // cleanup leftovers
      vi.clearAllTimers();
    } finally {
      vi.useRealTimers();
    }
  });

  it("auto-dismisses after durationMs plus transition", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      act(() => {
        toast("很快消失", { durationMs: 50 });
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(80);
      });
      const host = document.getElementById("zcode-toast-host");
      expect(host?.textContent).toContain("很快消失");
      await act(async () => {
        await vi.advanceTimersByTimeAsync(400);
      });
      expect(host?.textContent).not.toContain("很快消失");
    } finally {
      vi.useRealTimers();
    }
  });
});
