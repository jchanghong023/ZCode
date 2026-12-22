// @vitest-environment jsdom
import { act, type ComponentProps } from "react";
import { afterEach, expect, it, vi } from "bun:test";
import type { ZCodeElicitationRequest } from "../../../packages/shared/src/zcode-task-types-core.js";
import { ElicitationDialog } from "../../../packages/ui/src/ElicitationDialog.js";
import { ZCodeIntlProvider } from "../../../packages/ui/src/i18n/IntlProvider.js";
import { render } from "../support/render.js";
import { button, click, element, focus, frame, key, typeValue, useFrameClock } from "./dom.js";

type DialogProps = ComponentProps<typeof ElicitationDialog>;

const destination = "发布到哪里？";
const notifications = "通知谁？";

function request(patch: Partial<ZCodeElicitationRequest> = {}): ZCodeElicitationRequest {
  return {
    type: "elicitation_request",
    taskId: "task-8",
    traceId: "trace-3",
    requestId: "clarification-9",
    message: destination,
    options: [],
    questions: [
      {
        question: destination,
        header: "发布",
        options: [
          { value: "test", label: "测试环境" },
          { value: "prod", label: "生产环境" },
        ],
      },
      {
        question: notifications,
        header: "通知",
        multiSelect: true,
        options: [
          { value: "qa", label: "测试团队" },
          { value: "ops", label: "运维团队" },
        ],
      },
    ],
    ...patch,
  };
}

function mount(initial: Partial<DialogProps> = {}) {
  const respond = vi.fn<DialogProps["onRespond"]>();
  const props: DialogProps = { request: request(), onRespond: respond, ...initial };
  const tree = (next: DialogProps) => (
    <ZCodeIntlProvider>
      <ElicitationDialog {...next} />
    </ZCodeIntlProvider>
  );
  const view = render(tree(props));
  return {
    root: view.container,
    respond,
    update: (patch: Partial<DialogProps>) => view.rerender(tree({ ...props, ...patch })),
  };
}

function input(root: ParentNode): HTMLTextAreaElement {
  return element(root, "textarea");
}

function card(root: ParentNode): HTMLElement {
  return element(root, "[data-elicitation-dialog-card]");
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it("反向 Tab 进入自定义草稿；返回该题时恢复草稿焦点，翻页不被高亮的预设覆盖", () => {
  useFrameClock();
  const { root, respond } = mount();
  frame();
  expect(document.activeElement).toBe(card(root));
  key(card(root), "Tab", { shiftKey: true });
  frame();
  expect(document.activeElement).toBe(input(root));
  typeValue(input(root), "  隔离的验收环境  ");
  key(input(root), "ArrowDown");
  frame();
  expect(document.activeElement).toBe(button(root, "1.测试环境"));
  click(button(root, "下一题"));
  expect(root.textContent).toContain(notifications);
  click(button(root, "上一题"));
  frame();
  expect(document.activeElement).toBe(input(root));
  expect(input(root).value).toBe("  隔离的验收环境  ");
  click(button(root, "下一题"));
  click(button(root, "提交"));
  expect(respond.mock.calls).toEqual([
    [
      "clarification-9",
      "accept",
      {
        answers: { [destination]: "隔离的验收环境" },
        answer_0: "隔离的验收环境",
      },
    ],
  ]);
});

it("方向键高亮的单选值由翻页按钮保存；多选用 Space 勾选、Enter 提交且不偷选焦点项", () => {
  useFrameClock();
  const { root, respond } = mount();
  frame();
  key(card(root), "Tab");
  frame();
  const test = button(root, "1.测试环境");
  const prod = button(root, "2.生产环境");
  expect(document.activeElement).toBe(test);
  key(test, "ArrowRight");
  frame();
  key(prod, "ArrowLeft");
  frame();
  expect(document.activeElement).toBe(test);
  expect(test.getAttribute("aria-selected")).toBe("false");
  click(button(root, "下一题"));
  expect(respond).not.toHaveBeenCalled();
  const qa = button(root, "测试团队");
  const ops = button(root, "运维团队");
  focus(qa);
  key(qa, " ");
  expect(qa.getAttribute("aria-checked")).toBe("true");
  key(qa, "ArrowDown");
  frame();
  expect(document.activeElement).toBe(ops);
  expect(ops.getAttribute("aria-checked")).toBe("false");
  key(ops, "Enter");
  expect(respond.mock.calls).toEqual([
    [
      "clarification-9",
      "accept",
      {
        answers: { [destination]: "test", [notifications]: "qa" },
        answer_0: "test",
        answer_1: ["qa"],
      },
    ],
  ]);
});

it("卡片无高亮时 Escape 先回上一题，首题再 Escape 才拒绝整个请求", () => {
  useFrameClock();
  const { root, respond } = mount({ request: request({ currentQuestionIndex: 1 }) });
  frame();
  expect(document.activeElement).toBe(card(root));
  key(card(root), "Escape");
  expect(root.textContent).toContain(destination);
  expect(respond).not.toHaveBeenCalled();
  key(card(root), "Escape");
  expect(respond.mock.calls).toEqual([["clarification-9", "decline"]]);
});

it("自定义输入不把组词的 Enter 当提交；结束组词后 Ctrl+Enter 在首题提交部分答案", () => {
  const first = vi.fn();
  const { root, respond } = mount({ onFirstInteraction: first });
  const field = input(root);
  click(element(field.parentElement ?? root, "span"));
  expect(document.activeElement).toBe(field);
  act(() => {
    field.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
  });
  typeValue(field, "  灰度环境  ");
  key(field, "Enter", { ctrlKey: true });
  expect(root.textContent).toContain(destination);
  expect(respond).not.toHaveBeenCalled();
  act(() => {
    field.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
  });
  key(field, "Enter", { ctrlKey: true });
  expect(first.mock.calls).toEqual([["answer"]]);
  expect(respond.mock.calls).toEqual([
    [
      "clarification-9",
      "accept",
      {
        answers: { [destination]: "灰度环境" },
        answer_0: "灰度环境",
      },
    ],
  ]);
});

it("自定义多选行只把非空白值标记为已选，不会清掉已有勾选", () => {
  const { root, respond } = mount({ request: request({ currentQuestionIndex: 1 }) });
  click(button(root, "运维团队"));
  const field = input(root);
  const customCheck = field.closest('[role="checkbox"]');
  typeValue(field, "值班经理");
  expect(customCheck?.getAttribute("aria-checked")).toBe("true");
  typeValue(field, "  \n  ");
  expect(customCheck?.getAttribute("aria-checked")).toBe("false");
  expect(button(root, "运维团队").getAttribute("aria-checked")).toBe("true");
  click(button(root, "提交"));
  expect(respond.mock.calls).toEqual([
    [
      "clarification-9",
      "accept",
      {
        answers: { [notifications]: "ops" },
        answer_1: ["ops"],
      },
    ],
  ]);
});

it("展开长问题、折叠再展开整窗时保留自定义输入；翻到下一题时不继承展开状态", () => {
  const firstQuestion = "发布前需要补充的验收条件？\n请填写变更负责人、回滚负责人和监控项目。";
  const secondQuestion = "发布后如何确认恢复？\n请填写复核负责人和监控间隔。";
  const { root, respond } = mount({
    request: request({
      questions: [
        { header: "发布前", question: firstQuestion, options: [] },
        { header: "发布后", question: secondQuestion, options: [] },
      ],
    }),
  });
  typeValue(input(root), " 先跑回滚演练 ");
  const expandQuestion = button(root, "展开问题");
  expect(expandQuestion.getAttribute("aria-expanded")).toBe("false");
  click(expandQuestion);
  expect(button(root, "收起问题").getAttribute("aria-expanded")).toBe("true");
  click(button(root, "折叠问题弹窗"));
  const collapsedTitle = [...root.querySelectorAll("button")].find((item) =>
    item.textContent?.includes(firstQuestion),
  );
  if (!collapsedTitle) throw new Error("折叠摘要未保留问题");
  expect(collapsedTitle.textContent).toContain("发布前");
  click(collapsedTitle);
  expect(input(root).value).toBe(" 先跑回滚演练 ");
  click(button(root, "折叠问题弹窗"));
  const expandDialogs = root.querySelectorAll<HTMLButtonElement>('[aria-label="展开问题弹窗"]');
  const collapsedToggle = expandDialogs[1];
  if (!collapsedToggle) throw new Error("折叠摘要缺少展开按钮");
  click(collapsedToggle);
  expect(button(root, "折叠问题弹窗").getAttribute("aria-expanded")).toBe("true");
  click(button(root, "继续"));
  expect(root.textContent).toContain(secondQuestion);
  expect(button(root, "展开问题").getAttribute("aria-expanded")).toBe("false");
  click(button(root, "提交"));
  expect(respond.mock.calls).toEqual([
    [
      "clarification-9",
      "accept",
      {
        answers: { [firstQuestion]: "先跑回滚演练" },
        answer_0: "先跑回滚演练",
      },
    ],
  ]);
});

it("倒计时进入末分钟才亮起；隐藏页恢复时追上时间，归零后不擅自回答", () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
  const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  const start = Date.now();
  const { root, respond } = mount({
    autoResolution: {
      state: "hiddenGrace",
      startedAt: start,
      visibleAt: start + 2_000,
      deadlineAt: start + 62_000,
    },
  });
  const countdown = () => root.querySelector("[data-elicitation-countdown-seconds]")?.textContent;
  act(() => {
    vi.advanceTimersByTime(2_000);
  });
  expect(countdown()).toBeUndefined();
  act(() => {
    vi.advanceTimersByTime(1);
  });
  expect(countdown()).toBe("59秒");
  visibility.mockReturnValue("hidden");
  act(() => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
  act(() => {
    vi.advanceTimersByTime(59_850);
  });
  expect(countdown()).toBe("59秒");
  visibility.mockReturnValue("visible");
  act(() => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
  expect(countdown()).toBe("1秒");
  act(() => {
    vi.advanceTimersByTime(149);
  });
  expect(countdown()).toBeUndefined();
  expect(respond).not.toHaveBeenCalled();
});

it("首次悬停暂停请求异步失败后可由导航重试，成功暂停保留当前题", async () => {
  const { promise, reject } = Promise.withResolvers<boolean>();
  const first = vi
    .fn<NonNullable<DialogProps["onFirstInteraction"]>>()
    .mockReturnValueOnce(promise)
    .mockReturnValue(true);
  const start = Date.now();
  const { root, respond, update } = mount({
    onFirstInteraction: first,
    autoResolution: {
      state: "visibleCountdown",
      startedAt: start,
      visibleAt: start,
      deadlineAt: start + 30_000,
    },
  });
  act(() => {
    card(root).dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
  });
  click(button(root, "下一题"));
  expect(first.mock.calls).toEqual([["panelHover"]]);
  await act(async () => reject(new Error("pause request failed")));
  click(button(root, "上一题"));
  expect(first.mock.calls).toEqual([["panelHover"], ["navigation"]]);
  click(button(root, "下一题"));
  update({
    request: request(),
    autoResolution: { state: "snoozed", startedAt: start, snoozedAt: start },
  });
  expect(root.textContent).toContain(notifications);
  expect(root.querySelector("[data-elicitation-countdown-seconds]")).toBeNull();
  expect(first).toHaveBeenCalledTimes(2);
  expect(respond).not.toHaveBeenCalled();
});
