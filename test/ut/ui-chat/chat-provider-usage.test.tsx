// @vitest-environment jsdom
import { act } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ProviderUsageView } from "@zcode/client/agent";
import { ChatProviderUsage } from "../../../packages/web/src/chat/ChatProviderUsage.js";
import type { AgentConnection } from "../../../packages/web/src/chat/useAgentConnection.js";
import { render } from "../support/render.js";
import { deferred, flush } from "./support.js";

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

type Models = AgentConnection["models"];

function modelsWith(getProviderUsage: () => Promise<ProviderUsageView>) {
  return { getProviderUsage: vi.fn(getProviderUsage) } as unknown as Models;
}

function click(el: Element | null | undefined) {
  if (!el) throw new Error("click target missing");
  act(() => {
    (el as HTMLElement).click();
  });
}

function byText(text: string): HTMLElement {
  const el = [...document.querySelectorAll<HTMLElement>("button")].find(
    (button) => button.textContent?.trim() === text,
  );
  if (!el)
    throw new Error(`button "${text}" missing; body=${document.body.textContent?.slice(0, 400)}`);
  return el;
}

function trigger(): HTMLElement {
  return byText("提供商额度");
}

async function openDialog() {
  click(trigger());
  await flush(6);
}

function dialogText(): string {
  return document.querySelector("[role='dialog']")?.textContent ?? "";
}

const account = (
  overrides: Partial<ProviderUsageView["accounts"][number]> = {},
): ProviderUsageView["accounts"][number] => ({
  provider: "omp",
  account: "user***@example.com",
  status: "ok",
  limits: [],
  ...overrides,
});

beforeEach(() => {
  document.body.replaceChildren();
});

describe("ChatProviderUsage", () => {
  it("without models the dialog explains the connection is required and refresh is a no-op", async () => {
    render(<ChatProviderUsage models={undefined} compact={false} />);
    await openDialog();
    expect(dialogText()).toContain("连接服务器后可查看额度。");
    click(byText("刷新额度"));
    await flush(4);
    expect(dialogText()).toContain("连接服务器后可查看额度。");
    expect(dialogText()).not.toContain("正在读取额度");
  });

  it("opening fetches usage and renders accounts, limits, reset time and progress", async () => {
    const fetchedAt = new Date(2026, 6, 18, 10, 30).getTime();
    const resetsAt = new Date(2026, 6, 19, 0, 0).getTime();
    const models = modelsWith(async () => ({
      accounts: [
        account({
          fetchedAt,
          limits: [
            {
              label: "5 小时窗口",
              remaining: 80,
              limit: 100,
              remainingFraction: 0.8,
              unit: "次",
              resetsAt,
              shared: true,
            },
          ],
        }),
      ],
    }));
    render(<ChatProviderUsage models={models} compact={false} />);
    await openDialog();
    await flush();
    const getProviderUsage = (models as unknown as { getProviderUsage: ReturnType<typeof vi.fn> })
      .getProviderUsage;
    expect(getProviderUsage).toHaveBeenCalledTimes(1);

    const text = dialogText();
    expect(text).toContain("omp");
    expect(text).toContain("user***@example.com");
    expect(text).toContain("查询时间：");
    expect(document.querySelector("time")?.getAttribute("dateTime")).toBe(
      new Date(fetchedAt).toISOString(),
    );
    expect(text).toContain("5 小时窗口");
    expect(text).toContain("共享额度");
    expect(text).toContain("剩余 80 次");
    expect(text).toContain("总额度 100 次");
    expect(text).toContain("剩余 80%");
    expect(text).toContain("重置时间：");
    const progress = document.querySelector("progress");
    expect(progress?.getAttribute("max")).toBe("1");
    expect(progress?.getAttribute("value")).toBe("0.8");
    // ok status carries no status label.
    expect(text).not.toContain("查询失败");
  });

  it("non-ok accounts show their status labels", async () => {
    const models = modelsWith(async () => ({
      accounts: [
        account({ provider: "a-provider", account: "a1", status: "unsupported" }),
        account({ provider: "b-provider", account: "b1", status: "unavailable" }),
        account({ provider: "c-provider", account: "c1", status: "failed" }),
      ],
    }));
    render(<ChatProviderUsage models={models} compact={false} />);
    await openDialog();
    await flush();
    const text = dialogText();
    expect(text).toContain("不支持查询额度");
    expect(text).toContain("暂无额度报告");
    expect(text).toContain("查询失败");
  });

  it("limit edge cases: exhausted, tiny fraction, and unknown remaining", async () => {
    const models = modelsWith(async () => ({
      accounts: [
        account({
          limits: [
            { label: "已耗尽窗", remaining: 0, remainingFraction: 0, unit: "次" },
            { label: "微小剩余窗", remainingFraction: 0.0005, unit: "次" },
            { label: "未知窗", unit: "次" },
          ],
        }),
      ],
    }));
    render(<ChatProviderUsage models={models} compact={false} />);
    await openDialog();
    await flush();
    const text = dialogText();
    expect(text).toContain("已耗尽");
    expect(text).toContain("<0.1%");
    expect(text).toContain("剩余量未知");
  });

  it("first-load failure invites retry; failure after success keeps the previous result with a notice", async () => {
    const getProviderUsage = vi
      .fn()
      .mockRejectedValueOnce(new Error("down"))
      .mockResolvedValueOnce({ accounts: [account({ provider: "retry-prov" })] })
      .mockRejectedValueOnce(new Error("down again"));
    const models = { getProviderUsage } as unknown as Models;
    render(<ChatProviderUsage models={models} compact={false} />);
    await openDialog();
    await flush();
    expect(dialogText()).toContain("无法读取额度，请重试。");

    click(byText("刷新额度"));
    await flush();
    expect(dialogText()).toContain("retry-prov");

    click(byText("刷新额度"));
    await flush();
    expect(dialogText()).toContain("额度刷新失败，仍显示上次结果。");
    expect(dialogText()).toContain("retry-prov");
    expect(getProviderUsage).toHaveBeenCalledTimes(3);
  });

  it("concurrent refresh clicks share one in-flight request and show the loading notice", async () => {
    const gate = deferred<ProviderUsageView>();
    const getProviderUsage = vi.fn(() => gate.promise);
    const models = { getProviderUsage } as unknown as Models;
    render(<ChatProviderUsage models={models} compact={false} />);
    await openDialog();
    await flush(2);
    expect(dialogText()).toContain("正在读取额度…");

    click(byText("刷新额度"));
    click(byText("刷新额度"));
    await flush(2);
    expect(getProviderUsage).toHaveBeenCalledTimes(1);

    await act(async () => {
      gate.resolve({ accounts: [account({ provider: "slow-prov" })] });
    });
    await flush();
    expect(dialogText()).toContain("slow-prov");
    expect(dialogText()).not.toContain("正在读取额度…");
  });

  it("empty accounts report that no provider account is configured", async () => {
    const models = modelsWith(async () => ({ accounts: [] }));
    render(<ChatProviderUsage models={models} compact={false} />);
    await openDialog();
    await flush();
    expect(dialogText()).toContain("当前服务器未配置提供商账号。");
  });

  it("switching servers hides stale quota and a late refresh cannot replace the new report", async () => {
    const oldRefresh = deferred<ProviderUsageView>();
    const getFirstUsage = vi
      .fn<Models["getProviderUsage"]>()
      .mockResolvedValueOnce({ accounts: [account({ provider: "first-prov" })] })
      .mockReturnValueOnce(oldRefresh.promise);
    const first = { getProviderUsage: getFirstUsage } as unknown as Models;
    const second = modelsWith(async () => ({
      accounts: [account({ provider: "second-prov" })],
    }));
    const view = render(<ChatProviderUsage models={first} compact={false} />);
    await openDialog();
    await flush();
    expect(dialogText()).toContain("first-prov");

    click(byText("刷新额度"));
    expect(dialogText()).toContain("正在刷新额度，仍显示上次结果。");
    expect(dialogText()).toContain("first-prov");

    view.rerender(<ChatProviderUsage models={second} compact={false} />);
    await flush();
    expect(dialogText()).not.toContain("first-prov");
    expect(dialogText()).toContain("点击刷新查看当前服务器额度。");

    click(byText("刷新额度"));
    await flush();
    expect(dialogText()).toContain("second-prov");

    await act(async () => {
      oldRefresh.resolve({ accounts: [account({ provider: "late-first-prov" })] });
    });
    expect(dialogText()).toContain("second-prov");
    expect(dialogText()).not.toContain("late-first-prov");
  });

  it("compact flag is exposed on the dialog and the close button dismisses it", async () => {
    const models = modelsWith(async () => ({ accounts: [] }));
    render(<ChatProviderUsage models={models} compact />);
    await openDialog();
    await flush();
    const dialog = document.querySelector("[role='dialog']");
    expect(dialog?.getAttribute("data-compact")).toBe("true");
    click(document.querySelector('button[aria-label="关闭提供商额度"]'));
    await flush(6);
    expect(document.querySelector("[role='dialog']")).toBeNull();
  });
});
