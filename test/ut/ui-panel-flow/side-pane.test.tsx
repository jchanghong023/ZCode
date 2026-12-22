// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, expect, it, vi } from "bun:test";
import { useAIReq } from "../../../packages/ui/src/aireq/AIReqContext.js";
import { AIReqSidePaneHost } from "../../../packages/ui/src/aireq/side-pane/AIReqSidePaneHost.js";
import { useAIReqSidePane } from "../../../packages/ui/src/aireq/side-pane/AIReqSidePaneContext.js";
import { render } from "../support/render.js";
import {
  buttonByLabel,
  click,
  deferred,
  flush,
  initEmployee,
  makeSource,
  polyfillDom,
  setControlValue,
  withAIReq,
} from "../ui-workbench/helpers.js";

polyfillDom();
beforeEach(() => {
  initEmployee();
  window.history.replaceState(null, "", "/");
});
afterEach(() => vi.restoreAllMocks());

const selection = { projectId: "project-a", irId: "IR001" };

function setup() {
  function Main() {
    const pane = useAIReqSidePane();
    const ai = useAIReq()!;
    return (
      <>
        <button onClick={() => ai.setMainView("proposals")}>需求列表</button>
        <button onClick={() => ai.setMainView("projectProgress")}>项目进度</button>
        <button onClick={() => ai.select({ ...selection, discussionPhase: "requirements" })}>
          需求会话
        </button>
        <button onClick={() => pane.open({ selection, title: "导出记录", releaseId: "release-1" })}>
          打开需求正文
        </button>
        <button
          onClick={() =>
            pane.open({ kind: "original", selection, title: "原始需求", releaseId: "release-1" })
          }
        >
          打开原文
        </button>
      </>
    );
  }
  return render(
    withAIReq(
      makeSource(),
      <AIReqSidePaneHost>
        <Main />
      </AIReqSidePaneHost>,
    ),
  );
}

function tabs() {
  return [...document.querySelectorAll<HTMLElement>("[role='tab'][data-side-pane-tab-id]")];
}

async function menu(tab: HTMLElement, label: string) {
  act(() => {
    tab.dispatchEvent(
      new MouseEvent("contextmenu", { button: 2, bubbles: true, cancelable: true }),
    );
  });
  await flush();
  const item = [...document.querySelectorAll<HTMLElement>("[role='menuitem']")].find(
    (element) => element.textContent === label,
  );
  if (!item) throw new Error(`Missing menu item: ${label}`);
  return item;
}

function escape(target: EventTarget, prevented = false) {
  const event = new KeyboardEvent("keydown", {
    key: "Escape",
    code: "Escape",
    bubbles: true,
    cancelable: true,
  });
  if (prevented) event.preventDefault();
  act(() => target.dispatchEvent(event));
}

it("reorders through the tab menu and keeps the active document accessible while closing tabs", async () => {
  const { container } = setup();
  await flush();
  await click(buttonByLabel(container, "需求列表"));
  await click(buttonByLabel(container, "打开需求正文"));
  await click(buttonByLabel(container, "打开原文"));
  await flush();
  const [docs, original] = tabs();
  expect(docs?.getAttribute("aria-label")).toBe("导出记录 · 需求文档");
  expect(original?.getAttribute("aria-selected")).toBe("true");
  await click(await menu(original!, "左移标签"));
  expect(tabs().map((tab) => tab.getAttribute("aria-label"))).toEqual([
    "原始需求 · 云龙原文",
    "导出记录 · 需求文档",
  ]);
  expect(original?.getAttribute("aria-selected")).toBe("true");

  await click(buttonByLabel(container, "标签总览"));
  await flush();
  const overviewInput = document.querySelector<HTMLInputElement>("input[placeholder='搜索标签…']")!;
  setControlValue(overviewInput, "IR001 文档");
  const docOption = [...document.querySelectorAll("[role='option']")].find((item) =>
    item.textContent?.includes("导出记录"),
  );
  expect(docOption?.textContent).toContain("导出记录");
  await click(docOption!);
  expect(docs?.getAttribute("aria-selected")).toBe("true");
  expect(container.querySelector("[role='tabpanel']:not([hidden])")?.textContent).toContain(
    "导出完整记录。",
  );

  const beyondLeft = await menu(original!, "左移标签");
  expect(beyondLeft.getAttribute("aria-disabled")).toBe("true");
  escape(beyondLeft);
  await click(await menu(original!, "关闭其他标签"));
  expect(tabs().map((tab) => tab.getAttribute("aria-label"))).toEqual(["原始需求 · 云龙原文"]);
  expect(container.querySelector("[role='tabpanel']:not([hidden])")?.textContent).toContain(
    "原始正文",
  );

  // The close button on an inactive tab should leave focus on the active tab.
  await click(buttonByLabel(container, "打开需求正文"));
  await flush();
  const reopened = tabs()[1]!;
  await click(buttonByLabel(original!, "关闭 原始需求 · 云龙原文"));
  expect(document.activeElement).toBe(reopened);
  expect(reopened.getAttribute("aria-selected")).toBe("true");
});

it("focuses the overview after closing all tabs and focuses the tab when restoring the only document", async () => {
  const { container } = setup();
  await flush();
  await click(buttonByLabel(container, "需求列表"));
  await click(buttonByLabel(container, "打开需求正文"));
  await flush();
  await click(await menu(tabs()[0]!, "关闭全部标签"));
  const overview = buttonByLabel(container, "标签总览");
  expect(tabs()).toHaveLength(0);
  expect(container.textContent).toContain("没有打开的文档。");
  expect(document.activeElement).toBe(overview);
  await click(overview);
  await flush();
  const option = [...document.querySelectorAll("[role='option']")].find((item) =>
    item.textContent?.includes("导出记录"),
  );
  await click(option!);
  const frame = deferred<void>();
  requestAnimationFrame(() => frame.resolve());
  await act(async () => {
    await frame.promise;
  });
  expect(tabs()[0]?.getAttribute("aria-selected")).toBe("true");
  expect(container.querySelector("button[aria-label='标签总览']")).toBeNull();
  expect(container.querySelector("[role='tabpanel']:not([hidden])")?.textContent).toContain(
    "导出完整记录。",
  );
  expect(document.activeElement).toBe<unknown>(tabs()[0]);
});

it("does not exit full view on a consumed Escape, outside focus or an open overlay", async () => {
  const { container } = setup();
  await flush();
  await click(buttonByLabel(container, "需求会话"));
  const opener = buttonByLabel(container, "打开需求正文");
  act(() => opener.focus());
  await click(opener);
  await flush();
  const workspace = container.querySelector<HTMLElement>("aside")!;
  await click(buttonByLabel(workspace, "完整视图"));
  const exit = workspace.querySelector<HTMLButtonElement>("[data-testid='aireq-exit-full-view']")!;
  escape(exit, true);
  expect(exit.isConnected).toBe(true);
  act(() => exit.blur());
  escape(document.body);
  expect(exit.isConnected).toBe(true);
  act(() => exit.focus());
  const dialog = document.createElement("dialog");
  dialog.setAttribute("role", "dialog");
  dialog.open = true;
  const bounds = [new DOMRect(0, 0, 200, 100)];
  dialog.getClientRects = () =>
    Object.assign(bounds, { item: (index: number) => bounds[index] ?? null });
  exit.after(dialog);
  escape(exit);
  expect(exit.isConnected).toBe(true);
  dialog.hidden = true;
  escape(exit);
  expect(exit.isConnected).toBe(false);
  expect(document.activeElement).toBe(buttonByLabel(workspace, "完整视图"));
  // The previous opener is recorded when focus crosses into the pane.
  act(() => {
    opener.focus();
    buttonByLabel(workspace, "收起文档").focus();
  });
  await click(buttonByLabel(workspace, "收起文档"));
  expect(workspace.getAttribute("data-open")).toBe("false");
  expect(document.activeElement).toBe(opener);
});

it("announces pointer reordering by document title and keeps order when drag is cancelled or dropped in place", async () => {
  const { container } = setup();
  await flush();
  await click(buttonByLabel(container, "需求列表"));
  await click(buttonByLabel(container, "打开需求正文"));
  await click(buttonByLabel(container, "打开原文"));
  await flush();
  const [docs, original] = tabs();
  const firstSlot = new DOMRect(20, 10, 120, 28);
  const secondSlot = new DOMRect(160, 10, 120, 28);
  vi.spyOn(docs!, "getBoundingClientRect").mockReturnValue(firstSlot);
  vi.spyOn(original!, "getBoundingClientRect").mockReturnValue(secondSlot);
  // jsdom cannot lay out the drag overlay, so use its browser-assigned fixed position.
  const getClientRect = HTMLElement.prototype.getBoundingClientRect;
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    function (this: HTMLElement) {
      if (this.parentElement?.style.position === "fixed") {
        const { left, top, width, height } = this.parentElement.style;
        return new DOMRect(
          parseFloat(left),
          parseFloat(top),
          parseFloat(width),
          parseFloat(height),
        );
      }
      return getClientRect.call(this);
    },
  );

  function send(target: EventTarget, type: string, clientX: number) {
    const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX, clientY: 25 });
    Object.defineProperties(event, { isPrimary: { value: true }, pointerType: { value: "mouse" } });
    act(() => target.dispatchEvent(event));
  }
  const announcement = () => container.querySelector("[aria-live='assertive']")?.textContent;

  send(docs!, "pointerdown", 48);
  send(document, "pointermove", 54);
  expect(announcement()).toBe("导出记录已移到导出记录的位置。");
  send(document, "pointermove", 194);
  expect(announcement()).toBe("导出记录已移到原始需求的位置。");
  escape(document);
  expect(announcement()).toBe("已取消拖动导出记录。");
  expect(tabs().map((tab) => tab.getAttribute("aria-label"))).toEqual([
    "导出记录 · 需求文档",
    "原始需求 · 云龙原文",
  ]);

  send(docs!, "pointerdown", 48);
  send(document, "pointermove", 54);
  send(document, "pointerup", 54);
  expect(announcement()).toBe("已放下导出记录，顺序未改变。");
  expect(tabs().map((tab) => tab.getAttribute("aria-label"))).toEqual([
    "导出记录 · 需求文档",
    "原始需求 · 云龙原文",
  ]);

  send(docs!, "pointerdown", 48);
  send(document, "pointermove", 54);
  send(document, "pointermove", 194);
  send(document, "pointerup", 194);
  expect(announcement()).toBe("导出记录已移到原始需求的位置。");
  expect(tabs().map((tab) => tab.getAttribute("aria-label"))).toEqual([
    "原始需求 · 云龙原文",
    "导出记录 · 需求文档",
  ]);
  expect(original?.getAttribute("aria-selected")).toBe("true");
});

it("keeps the workspace collapsed after leaving a discussion for project progress", async () => {
  const { container } = setup();
  await flush();
  await click(buttonByLabel(container, "需求列表"));
  await click(buttonByLabel(container, "需求会话"));
  await flush();
  await click(buttonByLabel(container, "打开需求正文"));
  await flush();
  const workspace = container.querySelector("aside")!;
  expect(workspace.getAttribute("data-open")).toBe("true");
  await click(buttonByLabel(container, "项目进度"));
  await flush();
  await click(buttonByLabel(container, "需求会话"));
  await flush();
  expect(workspace.getAttribute("data-open")).toBe("false");
  expect(workspace.querySelector("[role='tabpanel']")?.hasAttribute("hidden")).toBe(true);
});
