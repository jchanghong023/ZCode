// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "bun:test";
import { AIReqOnlinePresence } from "@/aireq/shell/AIReqOnlinePresence.js";
import type { AIReqPresenceSnapshot } from "@/aireq/contract.js";
import {
  buttonByText,
  click,
  deferred,
  flush,
  initEmployee,
  makeSource,
  mount,
  type FakeSource,
} from "./helpers.js";

beforeEach(() => {
  initEmployee();
  window.history.replaceState(null, "", "/");
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function withPresence(source: FakeSource, read: () => Promise<AIReqPresenceSnapshot>) {
  const listeners = new Set<(s: AIReqPresenceSnapshot) => void>();
  source.presence = {
    read,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  return {
    push(snapshot: AIReqPresenceSnapshot) {
      act(() => {
        for (const l of listeners) l(snapshot);
      });
    },
  };
}

const row = (
  employeeId: string,
  overrides: Partial<AIReqPresenceSnapshot["rows"][number]> = {},
): AIReqPresenceSnapshot["rows"][number] => ({
  employeeId,
  ip: "10.0.0.1",
  ...overrides,
});

describe("AIReqOnlinePresence 活跃用户", () => {
  it("无在线数据源时入口与弹窗都显示不可用，不显示人数", async () => {
    const source = makeSource();
    const { container } = mount(source, <AIReqOnlinePresence />);
    await flush();
    expect(container.textContent).toContain("在线状态暂不可用");
    click(buttonByText(container, "在线状态暂不可用"));
    await flush();
    const dialog = document.body.querySelector("[role='dialog']")!;
    expect(dialog.textContent).toContain("当前在线");
    expect(dialog.textContent).toContain("在线状态暂不可用");
  });

  it("读取未完成时入口显示省略号、弹窗显示正在读取", async () => {
    const gate = deferred<AIReqPresenceSnapshot>();
    const source = makeSource();
    withPresence(source, () => gate.promise);
    const { container } = mount(source, <AIReqOnlinePresence />);
    await flush();
    expect(container.textContent).toContain("在线人数…");
    click(buttonByText(container, "在线人数"));
    await flush();
    const dialog = document.body.querySelector("[role='dialog']")!;
    expect(dialog.textContent).toContain("正在读取…");
    gate.resolve({ revision: 1, rows: [] });
    await flush();
    expect(dialog.textContent).toContain("暂无在线人员。");
    expect(container.textContent).toContain("0 人");
  });

  it("按工号去重计数，弹窗列出姓名/工号/IP 且缺失字段回退", async () => {
    const source = makeSource();
    withPresence(source, async () => ({
      revision: 1,
      rows: [
        row("s12345678", { employeeName: { zh: "张三", en: "Zhang San" }, ip: "1.2.3.4" }),
        row("s12345678", { employeeName: { zh: "张三", en: "Zhang San" }, ip: "5.6.7.8" }),
        row("s99999999", { employeeNumber: undefined, ip: null }),
      ],
    }));
    const { container } = mount(source, <AIReqOnlinePresence />);
    await flush();
    expect(container.textContent).toContain("2 人");
    click(buttonByText(container, "在线人数"));
    await flush();
    const dialog = document.body.querySelector("[role='dialog']")!;
    expect(dialog.textContent).toContain("当前在线 · 2 人");
    expect(dialog.textContent).toContain("张三");
    expect(dialog.textContent).toContain("12345678");
    expect(dialog.textContent).toContain("1.2.3.4");
    expect(dialog.textContent).toContain("5.6.7.8");
    // missing name -> dash, missing employeeNumber -> derived from account, null ip -> 未知
    expect(dialog.textContent).toContain("99999999");
    expect(dialog.textContent).toContain("未知");
    for (const h of ["姓名", "工号", "访问 IP"]) expect(dialog.textContent).toContain(h);
  });

  it("订阅推送的新快照实时更新人数，过期版本不覆盖新人数", async () => {
    const source = makeSource();
    const presence = withPresence(source, async () => ({
      revision: 2,
      rows: [row("s11111111"), row("s22222222")],
    }));
    const { container } = mount(source, <AIReqOnlinePresence />);
    await flush();
    expect(container.textContent).toContain("2 人");
    presence.push({ revision: 3, rows: [row("s11111111"), row("s22222222"), row("s33333333")] });
    await flush();
    expect(container.textContent).toContain("3 人");
    presence.push({ revision: 1, rows: [row("s11111111")] });
    await flush();
    expect(container.textContent).toContain("3 人");
    expect(container.textContent).not.toContain("1 人");
  });

  it("读取失败显示不可用，随后订阅快照恢复人数", async () => {
    const source = makeSource();
    const presence = withPresence(source, async () => {
      throw new Error("presence down");
    });
    const { container } = mount(source, <AIReqOnlinePresence />);
    await flush();
    await flush();
    expect(container.textContent).toContain("在线状态暂不可用");
    presence.push({ revision: 1, rows: [row("s11111111")] });
    await flush();
    expect(container.textContent).toContain("1 人");
    expect(container.textContent).not.toContain("在线状态暂不可用");
  });
});
