// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "bun:test";
import { AIReqRecentDiscussions } from "@/aireq/shell/AIReqRecentDiscussions.js";
import type { AIReqRecentDiscussion } from "@/aireq/contract.js";
import {
  buttonByText,
  deferred,
  flush,
  initEmployee,
  makeSource,
  makeView,
  menuItemByText,
  mount,
  openWithKeyboard,
  pickItem,
  type FakeSource,
} from "./helpers.js";

beforeEach(() => {
  initEmployee();
  window.history.replaceState(null, "", "/");
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const entry = (overrides: Partial<AIReqRecentDiscussion> = {}): AIReqRecentDiscussion => ({
  projectId: "project-a",
  irId: "IR001",
  releaseId: "release-1",
  phase: "requirements",
  projectName: "项目A开发",
  title: "导出记录讨论",
  lastActivityAt: Date.now() - 10_000,
  running: false,
  participated: false,
  ...overrides,
});

function mountDiscussions(source: FakeSource) {
  return mount(source, <AIReqRecentDiscussions />);
}

function openMenu(container: HTMLElement) {
  openWithKeyboard(buttonByText(container, "最近讨论"));
}

function itemContaining(text: string): HTMLElement {
  return menuItemByText(document.body, text);
}

describe("AIReqRecentDiscussions 历史讨论", () => {
  it("未打开菜单时不请求列表，打开后先显示正在读取", async () => {
    const gate = deferred<AIReqRecentDiscussion[]>();
    const source = makeSource();
    vi.mocked(source.listRecentDiscussions).mockImplementation(() => gate.promise);
    const { container } = mountDiscussions(source);
    await flush();
    expect(source.listRecentDiscussions).not.toHaveBeenCalled();
    openMenu(container);
    await flush();
    expect(source.listRecentDiscussions).toHaveBeenCalledTimes(1);
    expect(document.body.textContent).toContain("正在读取最近讨论…");
    expect(document.body.textContent).toContain("跨项目讨论");
    gate.resolve([entry({ title: "键盘聚焦条目" })]);
    await flush();
    await flush();
    expect(document.body.textContent).toContain("键盘聚焦条目");
    // opened via ArrowDown: focus moves into the first loaded item
    expect(document.activeElement?.getAttribute("role")).toBe("menuitem");
    expect(document.activeElement?.textContent).toContain("键盘聚焦条目");
  });

  it("按上方向键打开时，首批结果到达后聚焦第一条讨论", async () => {
    const gate = deferred<AIReqRecentDiscussion[]>();
    const source = makeSource();
    vi.mocked(source.listRecentDiscussions).mockImplementation(() => gate.promise);
    const { container } = mountDiscussions(source);
    await flush();
    const trigger = buttonByText(container, "最近讨论");
    act(() => trigger.focus());
    act(() => {
      trigger.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true, cancelable: true }),
      );
    });
    await flush();
    expect(source.listRecentDiscussions).toHaveBeenCalledTimes(1);
    expect(document.body.textContent).toContain("正在读取最近讨论…");
    gate.resolve([entry({ title: "上方向键首条" })]);
    await flush();
    await flush();
    expect(document.activeElement?.getAttribute("role")).toBe("menuitem");
    expect(document.activeElement?.textContent).toContain("上方向键首条");
  });

  it("无讨论记录时菜单给出引导文案", async () => {
    const source = makeSource();
    vi.mocked(source.listRecentDiscussions).mockResolvedValue([]);
    const { container } = mountDiscussions(source);
    await flush();
    openMenu(container);
    await flush();
    await flush();
    expect(document.body.textContent).toContain("在需求共创发起讨论后，可从这里继续。");
  });

  it("条目展示标题、项目、阶段、IR、相对时间与参与/处理标记", async () => {
    const now = Date.now();
    const source = makeSource();
    vi.mocked(source.listRecentDiscussions).mockResolvedValue([
      entry({ title: "刚刚讨论", lastActivityAt: now - 5_000 }),
      entry({
        title: "五分钟讨论",
        irId: "IR002",
        phase: "solution",
        lastActivityAt: now - 5 * 60_000,
        participated: true,
        running: true,
      }),
      entry({ title: "两小时讨论", irId: "IR003", lastActivityAt: now - 2 * 3_600_000 }),
      entry({ title: "三天前讨论", irId: "IR004", lastActivityAt: now - 3 * 86_400_000 }),
    ]);
    const { container } = mountDiscussions(source);
    await flush();
    openMenu(container);
    await flush();
    await flush();
    const justNow = itemContaining("刚刚讨论");
    expect(justNow.textContent).toContain("需求讨论");
    expect(justNow.textContent).toContain("IR001");
    expect(justNow.textContent).toContain("项目A开发");
    expect(justNow.textContent).toContain("刚刚");
    const fiveMin = itemContaining("五分钟讨论");
    expect(fiveMin.textContent).toContain("方案讨论");
    expect(fiveMin.textContent).toContain("5 分钟前");
    expect(fiveMin.textContent).toContain("我参与过");
    expect(fiveMin.textContent).toContain("正在处理");
    expect(itemContaining("两小时讨论").textContent).toContain("2 小时前");
    expect(itemContaining("三天前讨论").textContent).toContain("3 天前");
    // absolute time exposed for assistive tech / tooltips
    const time = justNow.querySelector("time");
    expect(time?.getAttribute("datetime")).toBe(new Date(now - 5_000).toISOString());
  });

  it("当前所选讨论被标记为当前讨论，点击条目进入对应聊天", async () => {
    const source = makeSource(
      makeView({
        requirements: [
          {
            id: "IR002",
            projectId: "project-a",
            releaseId: "release-1",
            title: "方案讨论需求",
            originalText: "",
            submittedBy: "s00000001",
            documentPath: "docs/IR002.md",
            createdAt: "2026-11-12T00:00:00Z",
            revision: 1,
            srIds: [],
            sessions: [],
            documentHistory: [],
            documentReviews: [],
          },
        ],
      }),
    );
    vi.mocked(source.listRecentDiscussions).mockResolvedValue([
      entry({ title: "目标讨论", irId: "IR002", releaseId: "release-1" }),
    ]);
    vi.mocked(source.resolveSession).mockReturnValue({
      projectId: "project-a",
      irId: "IR002",
      sessionId: "sess-1",
      phase: "requirements",
    } as never);
    const { container, box } = mountDiscussions(source);
    await flush();
    await flush();
    act(() => box.current!.select({ projectId: "project-a", irId: "IR002" }));
    await flush();
    act(() => box.current!.setMainView("chat"));
    await flush();
    openMenu(container);
    await flush();
    await flush();
    const item = itemContaining("目标讨论");
    expect(item.textContent).toContain("当前讨论");
    expect(item.getAttribute("aria-current")).toBe("page");
    // navigate away first so the click visibly re-enters the chat
    act(() => box.current!.setMainView("proposals"));
    await flush();
    pickItem(itemContaining("目标讨论"));
    await flush();
    await flush();
    expect(box.current!.mainView).toBe("chat");
    expect(box.current!.selection.projectId).toBe("project-a");
    expect(box.current!.selection.irId).toBe("IR002");
  });

  it("点击其他条目打开其项目/需求/阶段的讨论，空 releaseId 不带版本", async () => {
    const source = makeSource();
    vi.mocked(source.listRecentDiscussions).mockResolvedValue([
      entry({ title: "跨项目讨论", projectId: "project-b", irId: "IR009", releaseId: "" }),
    ]);
    const view = makeView({
      projects: [
        { id: "project-a", name: "项目A开发", revision: 0, defaultBranch: "main" },
        { id: "project-b", name: "项目B开发", revision: 0, defaultBranch: "main" },
      ],
    });
    vi.mocked(source.readWorkflow).mockResolvedValue(view);
    const { container, box } = mountDiscussions(source);
    await flush();
    await flush();
    openMenu(container);
    await flush();
    await flush();
    pickItem(itemContaining("跨项目讨论"));
    await flush();
    await flush();
    expect(box.current!.mainView).toBe("chat");
    expect(box.current!.selection.projectId).toBe("project-b");
    expect(box.current!.selection.irId).toBe("IR009");
    expect(box.current!.selection.releaseId).toBeUndefined();
  });

  it("首次读取失败显示重试入口，点击后重新读取并展示结果", async () => {
    const source = makeSource();
    vi.mocked(source.listRecentDiscussions)
      .mockRejectedValueOnce(new Error("down"))
      .mockResolvedValue([entry({ title: "恢复后的讨论" })]);
    const { container } = mountDiscussions(source);
    await flush();
    openMenu(container);
    await flush();
    await flush();
    const retryItem = itemContaining("最近讨论读取失败，重试");
    pickItem(retryItem);
    await flush();
    await flush();
    expect(itemContaining("恢复后的讨论")).toBeTruthy();
    expect(source.listRecentDiscussions).toHaveBeenCalledTimes(2);
  });

  it("已有列表时自动刷新失败保留旧条目并提示上次更新时间，可手动重试刷新", async () => {
    vi.useFakeTimers();
    const source = makeSource();
    vi.mocked(source.listRecentDiscussions)
      .mockResolvedValueOnce([entry({ title: "旧讨论" })])
      .mockRejectedValueOnce(new Error("down"))
      .mockResolvedValue([entry({ title: "新讨论", irId: "IR777" })]);
    const { container } = mountDiscussions(source);
    await act(async () => {
      await Promise.resolve();
    });
    openMenu(container);
    await act(async () => {
      await Promise.resolve();
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(document.body.textContent).toContain("旧讨论");
    // next scheduled refresh (4s) fails -> footer appears, entries kept
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4_000);
    });
    expect(document.body.textContent).toContain("旧讨论");
    expect(document.body.textContent).toContain("刷新失败。");
    expect(document.body.textContent).toContain("上次更新");
    pickItem(itemContaining("重试刷新"));
    await act(async () => {
      await Promise.resolve();
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(document.body.textContent).toContain("新讨论");
    expect(document.body.textContent).not.toContain("刷新失败。");
  });
});
