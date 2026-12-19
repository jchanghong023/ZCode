// @vitest-environment jsdom
import { act } from "react";
import { createPortal } from "react-dom";
import { expect, it, vi } from "vitest";
import {
  bottomButton,
  browser,
  dispatch,
  get,
  mount,
  pointer,
  scroll,
  touch,
  turn,
  turns,
  wheel,
} from "./fixtures.js";

it("横向滚轮、内部消费的滚轮和聊天区外的门户不会中止追更", async () => {
  const dom = browser();
  const view = mount(turns(1, 4), {
    headerSlot: (
      <>
        <div data-horizontal-table onWheel={(event) => event.preventDefault()}>
          横向表格
        </div>
        {createPortal(<div data-detached-preview>弹出的图表</div>, document.body)}
      </>
    ),
  });
  await dom.frame(2);
  await act(async () => {
    wheel(view.viewport, 0, 100);
    wheel(get(view.viewport, "[data-horizontal-table]"), -100);
    wheel(get(document, "[data-detached-preview]"), -100);
  });
  view.update({ rows: turns(1, 5) });
  expect(view.viewport.scrollTop).toBe(960);
  expect(bottomButton(view.container)).toBeNull();
});

it("上滚输入早于 native scroll 时也能阻止终态和流式追底；手动滚回底部恢复跟随", async () => {
  const dom = browser();
  const history = turns(1, 4);
  const view = mount([...history, ...turn(5, { running: true })]);
  await dom.frame(2);
  expect(view.viewport.scrollTop).toBe(960);
  await act(async () => wheel(view.viewport, -90));
  expect(bottomButton(view.container)).not.toBeNull();
  dom.heights.set("turn-5", 340);
  view.update({ rows: [...history, ...turn(5)] });
  expect(view.viewport.scrollTop).toBe(960);
  await act(async () => scroll(view.viewport, 710));
  expect(view.viewport.scrollTop).toBe(710);
  await act(async () => {
    wheel(view.viewport, 330);
    scroll(view.viewport, view.viewport.scrollHeight);
  });
  expect(bottomButton(view.container)).toBeNull();
  expect(view.viewport.scrollTop).toBe(1060);
  view.update({ rows: [...history, ...turn(5), ...turn(6, { running: true })] });
  await dom.frame(2);
  expect(view.viewport.scrollTop).toBe(1300);
});

it("触点未移动或已取消的触摸不抢滚动权，拖动离底后保持位置，反向翻回末尾恢复追更", async () => {
  const dom = browser();
  const view = mount(turns(1, 5));
  await dom.frame(2);
  await act(async () => {
    touch(view.viewport, "touchstart");
    touch(view.viewport, "touchmove", 140);
    touch(view.viewport, "touchstart", 140);
    touch(view.viewport, "touchmove");
    touch(view.viewport, "touchmove", 140);
    touch(view.viewport, "touchcancel");
    touch(view.viewport, "touchmove", 175);
  });
  expect(bottomButton(view.container)).toBeNull();
  await act(async () => {
    touch(view.viewport, "touchstart", 105);
    touch(view.viewport, "touchmove", 180);
  });
  expect(bottomButton(view.container)).not.toBeNull();
  await act(async () => scroll(view.viewport, 800));
  view.update({ rows: turns(1, 6) });
  expect(view.viewport.scrollTop).toBe(800);
  await act(async () => {
    touch(view.viewport, "touchmove", 60);
    scroll(view.viewport, view.viewport.scrollHeight);
    touch(view.viewport, "touchend");
  });
  expect(bottomButton(view.container)).toBeNull();
  view.update({ rows: turns(1, 7) });
  expect(view.viewport.scrollTop).toBe(1440);
});

it("滚动条拖拽越过保护期仍算用户滚动，内容点击和已结束的指针不影响布局补偿", async () => {
  const dom = browser();
  const view = mount(turns(1, 5), { headerSlot: <button>打开详情</button> });
  await dom.frame(2);
  await act(async () => {
    pointer(get(view.viewport, "button"), "pointerdown", 8);
    scroll(view.viewport, 700);
  });
  expect(bottomButton(view.container)).toBeNull();
  let now = Date.now();
  const clock = vi.spyOn(Date, "now").mockImplementation(() => now);
  try {
    await act(async () => pointer(view.viewport, "pointerdown", 42));
    now += 1500;
    dom.layout.headerHeight = 40;
    await dom.resize(get(view.viewport, "[data-v4-timeline-header-slot]"));
    await act(async () => {
      pointer(view.viewport, "pointerup", 43); // 其他手指没有结束原拖拽。
      scroll(view.viewport, 620);
    });
    expect(bottomButton(view.container)).not.toBeNull();
    await act(async () => {
      scroll(view.viewport, view.viewport.scrollHeight);
      pointer(view.viewport, "pointercancel", 42);
    });
    expect(bottomButton(view.container)).toBeNull();
    now += 1500;
    dom.layout.headerHeight = 80;
    await dom.resize(get(view.viewport, "[data-v4-timeline-header-slot]"));
    await act(async () => scroll(view.viewport, 740));
    expect(bottomButton(view.container)).toBeNull();
    view.update({ rows: turns(1, 6) });
    expect(view.viewport.scrollTop).toBe(1280);
  } finally {
    clock.mockRestore();
  }
});

it("编辑控件用方向键而不滚动会话；正文可以用键盘离底，再按 End 跟随", async () => {
  const dom = browser();
  const view = mount(turns(1, 5), {
    bottomDock: (
      <>
        <input aria-label="关键词" />
        <textarea aria-label="草稿" />
        <select aria-label="模型">
          <option>默认</option>
        </select>
        <div data-editable contentEditable suppressContentEditableWarning>
          编辑正文
        </div>
        <button>普通内容</button>
      </>
    ),
  });
  await dom.frame(2);
  const editable = get(view.viewport, "[data-editable]");
  // jsdom exposes the contenteditable attribute but not the derived DOM property.
  Object.defineProperty(editable, "isContentEditable", { value: true });
  function key(target: Element, value: string, shiftKey = false) {
    return dispatch(target, new KeyboardEvent("keydown", { key: value, shiftKey, bubbles: true }));
  }
  for (const target of view.viewport.querySelectorAll("input,textarea,select,[data-editable]")) {
    await key(target, "PageUp");
    expect(bottomButton(view.container)).toBeNull();
  }
  await key(get(view.viewport, "button"), " ", true);
  expect(bottomButton(view.container)).not.toBeNull();
  await act(async () => scroll(view.viewport, 460));
  view.update({ rows: turns(1, 6) });
  expect(view.viewport.scrollTop).toBe(460);
  await key(view.viewport, "End");
  await act(async () => scroll(view.viewport, view.viewport.scrollHeight));
  expect(bottomButton(view.container)).toBeNull();
  expect(view.viewport.scrollTop).toBe(1200);
});

it("内容未满一屏时上滚不会立刻显示离底按钮，清空会话也会收起按钮", async () => {
  const dom = browser();
  const view = mount(turn(1), { scrollMemoryKey: "timeline-navigation/clear-rows" });
  await dom.frame(2);
  await act(async () => wheel(view.viewport, -100));
  expect(view.viewport.scrollTop).toBe(0);
  expect(bottomButton(view.container)).toBeNull();
  await act(async () => view.update({ rows: turns(1, 5) }));
  await act(async () => {
    pointer(view.viewport, "pointerdown", 5);
    scroll(view.viewport, 300);
    pointer(view.viewport, "pointerup", 5);
  });
  expect(bottomButton(view.container)).not.toBeNull();
  await act(async () => view.update({ rows: [] }));
  expect(bottomButton(view.container)).toBeNull();
  await act(async () => view.update({ rows: turns(1, 5) }));
  expect(view.viewport.scrollTop).toBe(960);
});

it("头部动态扩展后，普通布局滚动不改变跟随状态，紧接的键盘滚动仍可打断", async () => {
  const dom = browser();
  const view = mount(turns(1, 5), {
    headerSlot: (
      <div>
        <svg aria-label="共享记录图标" />
      </div>
    ),
    bottomDock: <button>发送</button>,
  });
  await dom.frame(2);
  dom.layout.headerHeight = 200;
  await dom.resize(get(view.viewport, "[data-v4-timeline-header-slot]"));
  expect(view.viewport.scrollTop).toBe(1160);
  await act(async () => scroll(view.viewport, 930));
  expect(bottomButton(view.container)).toBeNull();
  // An SVG target is not an editable HTML control.
  await dispatch(
    get(view.viewport, "svg[aria-label]"),
    new KeyboardEvent("keydown", { key: "PageUp", bubbles: true }),
  );
  expect(bottomButton(view.container)).not.toBeNull();
  await act(async () => view.update({ rows: turns(1, 6) }));
  expect(view.viewport.scrollTop).toBe(930);
});

it("触摸手势尚未有方向时接受浏览器滚动，手势结束后旧意图过期也不会吞掉辅助技术滚动", async () => {
  const dom = browser();
  const view = mount(turns(1, 5));
  await dom.frame(2);
  let now = Date.now();
  const clock = vi.spyOn(Date, "now").mockImplementation(() => now);
  try {
    await act(async () => {
      touch(view.viewport, "touchstart", 100);
      scroll(view.viewport, 800);
      touch(view.viewport, "touchend");
    });
    expect(bottomButton(view.container)).not.toBeNull();
    now += 1500;
    await act(async () => scroll(view.viewport, view.viewport.scrollHeight));
    expect(bottomButton(view.container)).toBeNull();
    await act(async () => view.update({ rows: turns(1, 6) }));
    expect(view.viewport.scrollTop).toBe(1200);
  } finally {
    clock.mockRestore();
  }
});

it("短屏草稿保留问候语顶部，切换紧凑模式保留输入，创建会话后定位最新消息", async () => {
  const dom = browser();
  dom.layout.emptyHeight = 570;
  const view = mount([], {
    sessionKey: "draft",
    centerEmptyStateWithDock: true,
    separateBottomDock: true,
    emptyState: <h2>开始新的会话</h2>,
    bottomDock: <textarea aria-label="消息" />,
  });
  await dom.frame(2);
  expect(view.viewport.scrollTop).toBe(0);
  const composer = get<HTMLTextAreaElement>(view.viewport, "textarea");
  composer.value = "尚未发送的输入";
  view.update({ compactEmptyStateWithDock: true, compactForRemoteControl: true });
  expect(view.viewport.querySelector("textarea")).toBe(composer);
  expect(composer.value).toBe("尚未发送的输入");
  view.update({ compactEmptyStateWithDock: false, compactForRemoteControl: false });
  expect(view.viewport.scrollTop).toBe(0);
  await act(async () => view.update({ rows: turns(1, 5), sessionKey: "created" }));
  expect(view.viewport.textContent).not.toContain("开始新的会话");
  expect(view.viewport.querySelector("textarea")).toBeNull();
  expect(get(view.container, "textarea").closest("[data-v4-composer-dock]")).not.toBeNull();
  expect(view.viewport.scrollTop).toBe(960);
});
