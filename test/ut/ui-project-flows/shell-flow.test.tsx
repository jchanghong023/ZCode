// @vitest-environment jsdom
import { beforeEach, expect, it, onTestFinished, vi } from "bun:test";
import {
  buttonByLabel,
  buttonByText,
  click,
  deferred,
  flush,
  makeRequirement,
  makeSource,
  makeView,
} from "../ui-projects/helpers.js";
import { initProjectFlow, mountShell } from "./fixtures.js";

beforeEach(() => {
  initProjectFlow();
  // jsdom 没有布局；表格在浏览器取得可用宽度后才会显示。
  const width = vi
    .spyOn(Element.prototype, "clientWidth", "get")
    .mockImplementation(function (this: Element) {
      return this.getAttribute("aria-label") === "需求表格" ? 960 : 0;
    });
  onTestFinished(() => {
    width.mockRestore();
  });
});

it("首次工作流读取失败不显示空项目，重试时恢复加载并进入正式总览", async () => {
  const view = makeView();
  const first = deferred<typeof view>();
  const retry = deferred<typeof view>();
  const source = makeSource(view);
  vi.mocked(source.readWorkflow)
    .mockReturnValueOnce(first.promise)
    .mockReturnValueOnce(retry.promise);
  const { container } = mountShell(source);
  expect(container.querySelector("[role='status']")?.textContent).toContain("正在读取项目");
  first.reject(new Error("internal request metadata"));
  await flush();
  const alert = container.querySelector("[role='alert']")!;
  expect(alert.textContent).toContain("操作暂时未能完成，请重试。");
  expect(alert.textContent).not.toContain("internal request metadata");
  click(buttonByText(alert, "重试"));
  expect(container.textContent).toContain("正在读取项目…");
  retry.resolve(view);
  await flush();
  expect(container.querySelector("[role='alert']")).toBeNull();
  expect(container.textContent).toContain("近期版本");
  expect(buttonByText(container.querySelector("nav")!, "需求共创")).not.toBeDisabled();
});

it.each([
  ["/?aireqIr=IR001", "需求链接无效：缺少项目或需求标识。"],
  ["/?aireqProject=project-a&aireqIr=IR999", "需求链接无效或目标已不存在"],
])("无效对象链接 %s 可以关闭且不影响项目总览", async (url, error) => {
  window.history.replaceState(null, "", url);
  const { container } = mountShell(makeSource());
  await flush();
  const alert = container.querySelector("[role='alert']")!;
  expect(alert.textContent).toContain(error);
  expect(container.querySelector("[data-testid='aireq-agent-workspace']")).toBeNull();
  const overview = container.querySelector("[data-testid='aireq-project-progress']")!;
  expect(
    buttonByText(container.querySelector("nav")!, "项目总览").getAttribute("aria-current"),
  ).toBe("page");
  click(buttonByText(alert, "关闭"));
  expect(container.querySelector("[role='alert']")).toBeNull();
  expect(overview.isConnected).toBe(true);
  expect(buttonByText(overview, "刷新项目")).not.toBeDisabled();
});

it("只在所选范围读取成功后显示需求，同时允许从列表内重试", async () => {
  const view = makeView();
  const attempt = deferred<typeof view>();
  const source = makeSource(view);
  const { container } = mountShell(source);
  await flush();
  vi.mocked(source.readWorkflow).mockReturnValueOnce(attempt.promise);
  click(buttonByText(container.querySelector("nav")!, "需求共创"));
  const scopedStatus = () =>
    [...container.querySelectorAll("[role='status']")].find(
      (element) =>
        element.textContent?.includes("正在读取需求") ||
        element.textContent?.includes("需求尚未读取"),
    );
  expect(scopedStatus()?.textContent).toContain("正在读取需求");
  const detail = buttonByLabel(container, "导出记录 · 查看需求详情");
  expect(detail.closest("[inert]")).not.toBeNull();
  attempt.reject(new Error("scoped read failed"));
  await flush();
  expect(scopedStatus()?.textContent).toContain("需求尚未读取，请重试。");
  click(buttonByText(scopedStatus()!, "重试"));
  await flush();
  expect(scopedStatus()).toBeUndefined();
  expect(container.querySelector("[role='alert']")).toBeNull();
  expect(
    buttonByLabel(container, "导出记录 · 查看需求详情").closest("[hidden], [inert]"),
  ).toBeNull();
});

it.each([true, false])(
  "从需求返回共创时恢复可见入口的焦点（入口可见：%s），否则聚焦标题",
  async (rowVisible) => {
    const view = makeView({
      requirements: [
        makeRequirement({
          sessions: [
            { projectId: "project-a", irId: "IR001", phase: "requirements", sessionId: "req-1" },
          ],
        }),
      ],
    });
    const source = makeSource(view);
    const { container } = mountShell(source);
    await flush();
    click(buttonByText(container.querySelector("nav")!, "需求共创"));
    await flush();
    const entry = container.querySelector<HTMLButtonElement>(
      "button[data-aireq-proposal-entry='IR001'][data-aireq-agent='requirements']",
    )!;
    expect(entry.closest("[hidden], [inert]")).toBeNull();
    const rectangle = new DOMRect(0, 0, 100, 32);
    const rects = Object.assign([rectangle], {
      item: (index: number) => (index === 0 ? rectangle : null),
    });
    vi.spyOn(entry, "getClientRects").mockReturnValue(rects);
    click(entry);
    await flush();
    expect(document.activeElement?.textContent).toBe("导出记录");
    if (!rowVisible) {
      vi.mocked(source.readWorkflow).mockResolvedValueOnce({
        ...view,
        revision: 2,
        requirements: [],
      });
    }
    click(buttonByLabel(container, "返回需求共创"));
    await flush();
    if (rowVisible) expect(document.activeElement).toBe(entry);
    else {
      expect(entry.isConnected).toBe(false);
      expect(document.activeElement?.tagName).toBe("H1");
      expect(document.activeElement?.textContent).toBe("需求共创");
    }
  },
);
