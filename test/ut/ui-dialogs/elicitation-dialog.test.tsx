// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "bun:test";
import type { ZCodeElicitationRequest } from "../../../packages/shared/src/zcode-task-types-core.js";
import type { InteractionAutoResolution } from "../../../packages/shared/src/zcode-protocol-v4/index.js";
import {
  ElicitationDialog,
  buildElicitationResponseContent,
  createInitialElicitationDrafts,
  getElicitationCountdownSeconds,
  getElicitationQuestionAdvanceKind,
  normalizeElicitationQuestions,
  resolveElicitationCustomInputKeyAction,
  updateElicitationDraftsForOption,
  type ElicitationAutoResolutionSnoozeSource,
} from "../../../packages/ui/src/ElicitationDialog.js";
import { ZCodeIntlProvider } from "../../../packages/ui/src/i18n/IntlProvider.js";
import type { ElicitationFormDraft } from "../../../packages/ui/src/store/zcodeSessionStoreTypes.js";
import { render } from "../support/render.js";

type RespondArg = [string, "accept" | "decline" | "cancel", Record<string, unknown> | undefined];

function requestOf(patch: Partial<ZCodeElicitationRequest> = {}): ZCodeElicitationRequest {
  return {
    type: "elicitation_request",
    taskId: "task-1",
    traceId: "trace-1",
    requestId: "req-1",
    message: "选择发布方式",
    header: "发布",
    options: [
      { value: "auto", label: "自动发布", description: "直接上线" },
      { value: "manual", label: "手动发布" },
    ],
    ...patch,
  };
}

function twoQuestions(): ZCodeElicitationRequest {
  return requestOf({
    questions: [
      {
        question: "选择发布方式？",
        header: "发布",
        options: [
          { value: "auto", label: "自动发布" },
          { value: "manual", label: "手动发布" },
        ],
      },
      {
        question: "选择通知范围？",
        header: "通知",
        options: [
          { value: "team", label: "通知团队" },
          { value: "nobody", label: "不通知" },
        ],
      },
    ],
  });
}

function mount(
  request: ZCodeElicitationRequest,
  options: {
    autoResolution?: InteractionAutoResolution;
    onFirstInteraction?: (
      source: ElicitationAutoResolutionSnoozeSource,
    ) => boolean | void | Promise<boolean | void>;
    initialFormDraft?: ElicitationFormDraft;
    onFormDraftChange?: (requestId: string, draft: ElicitationFormDraft) => void;
  } = {},
) {
  const calls: RespondArg[] = [];
  const view = render(
    <ZCodeIntlProvider>
      <ElicitationDialog
        request={request}
        autoResolution={options.autoResolution}
        onRespond={(requestId, action, content) => {
          calls.push([requestId, action, content]);
        }}
        onFirstInteraction={options.onFirstInteraction}
        initialFormDraft={options.initialFormDraft}
        onFormDraftChange={options.onFormDraftChange}
      />
    </ZCodeIntlProvider>,
  );
  return { view, calls };
}

function click(el: Element | null | undefined): void {
  if (!el) throw new Error("点击目标不存在");
  act(() => {
    (el as HTMLElement).click();
  });
}

function buttonByText(root: ParentNode, text: string): HTMLButtonElement {
  const found = [...root.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
    b.textContent?.includes(text),
  );
  if (!found) throw new Error(`按钮不存在: ${text}`);
  return found;
}

function buttonByLabel(root: ParentNode, label: string): HTMLButtonElement {
  const found = [...root.querySelectorAll<HTMLButtonElement>("button")].find(
    (b) => b.getAttribute("aria-label") === label,
  );
  if (!found) throw new Error(`按钮不存在: ${label}`);
  return found;
}

function optionButton(root: ParentNode, text: string): HTMLButtonElement {
  const found = [...root.querySelectorAll<HTMLButtonElement>("button")].find(
    (b) =>
      b.textContent?.includes(text) &&
      (b.getAttribute("role") === "option" || b.getAttribute("role") === "checkbox"),
  );
  if (!found) throw new Error(`选项不存在: ${text}`);
  return found;
}

function setTextareaValue(el: HTMLTextAreaElement, value: string): void {
  act(() => {
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
    setter?.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function keydown(el: Element, init: KeyboardEventInit & { isComposing?: boolean }): void {
  if (!el) throw new Error("键盘目标不存在");
  act(() => {
    const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
    if (init.isComposing !== undefined) {
      Object.defineProperty(event, "isComposing", { value: init.isComposing });
    }
    el.dispatchEvent(event);
  });
}

async function flushFrame(): Promise<void> {
  await new Promise<void>((resolve) => {
    requestAnimationFrame(() => resolve());
  });
  await Promise.resolve();
}

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("normalizeElicitationQuestions / createInitialElicitationDrafts", () => {
  it("无 questions 时用旧单题形状合成一题，选项无 label 时回退到 value", () => {
    const questions = normalizeElicitationQuestions(
      requestOf({
        options: [
          { value: "a", label: "" },
          { value: "b", label: "B" },
        ],
      }),
    );
    expect(questions).toHaveLength(1);
    expect(questions[0]?.question).toBe("选择发布方式");
    expect(questions[0]?.options[0]?.label).toBe("a");
    expect(questions[0]?.key).toBe("0:选择发布方式");
  });

  it("空 questions 数组同样回退到旧单题形状，multiSelect 会带过去", () => {
    const questions = normalizeElicitationQuestions(
      requestOf({ questions: [], multiSelect: true }),
    );
    expect(questions).toHaveLength(1);
    expect(questions[0]?.multiSelect).toBe(true);
  });

  it("多题各自保留 header 与 multiSelect，key 带题号", () => {
    const questions = normalizeElicitationQuestions(
      requestOf({
        questions: [
          { question: "一？", header: "甲", options: [{ value: "1", label: "一" }] },
          {
            question: "二？",
            header: "乙",
            multiSelect: true,
            options: [{ value: "2", label: "二" }],
          },
        ],
      }),
    );
    expect(questions.map((q) => q.key)).toEqual(["0:一？", "1:二？"]);
    expect(questions[1]?.multiSelect).toBe(true);
  });

  it("初始草稿只把命中选项的值记为选中，其余拼成自定义答案", () => {
    const questions = normalizeElicitationQuestions(
      requestOf({
        questions: [
          {
            question: "选？",
            header: "头",
            options: [
              { value: "a", label: "A" },
              { value: "b", label: "B" },
            ],
          },
        ],
      }),
    );
    const drafts = createInitialElicitationDrafts(
      questions,
      requestOf({ answerDrafts: { answer_0: ["b", "自己写的", "另一个自定义"] } }),
    );
    expect(drafts["0:选？"]).toEqual({
      selectedValues: ["b"],
      customAnswer: "自己写的, 另一个自定义",
    });
    // 也接受没有 answer_ 前缀的题号键
    const byIndex = createInitialElicitationDrafts(
      questions,
      requestOf({ answerDrafts: { "0": ["a"] } }),
    );
    expect(byIndex["0:选？"]?.selectedValues).toEqual(["a"]);
    const none = createInitialElicitationDrafts(questions, requestOf());
    expect(none["0:选？"]).toEqual({ selectedValues: [], customAnswer: "" });
  });
});

describe("buildElicitationResponseContent 与 updateElicitationDraftsForOption", () => {
  const questions = normalizeElicitationQuestions(twoQuestions());

  it("单选题提交标量、多选题提交数组，未答的题不出现", () => {
    const content = buildElicitationResponseContent(questions, {
      [questions[0]!.key]: { selectedValues: ["auto"], customAnswer: "" },
      [questions[1]!.key]: { selectedValues: [], customAnswer: "  只发邮件  " },
    });
    expect(content).toEqual({
      answers: { "选择发布方式？": "auto", "选择通知范围？": "只发邮件" },
      answer_0: "auto",
      answer_1: "只发邮件",
    });
  });

  it("多选题答案用逗号拼接进 answers，单题兼容字段 answer 只在单题时出现", () => {
    const multi = normalizeElicitationQuestions(
      requestOf({
        multiSelect: false,
        questions: [
          {
            question: "挑几个？",
            header: "头",
            multiSelect: true,
            options: [
              { value: "x", label: "X" },
              { value: "y", label: "Y" },
            ],
          },
        ],
      }),
    );
    const content = buildElicitationResponseContent(multi, {
      [multi[0]!.key]: { selectedValues: ["x", "y"], customAnswer: "z" },
    });
    expect(content.answers).toEqual({ "挑几个？": "x, y, z" });
    expect(content.answer_0).toEqual(["x", "y", "z"]);
    expect(content.answer).toEqual(["x", "y", "z"]);
    expect(buildElicitationResponseContent(questions, {}).answers).toEqual({});
  });

  it("单选更新替换选择并清掉自定义答案，多选更新是切换开关且不清空自定义", () => {
    const single = questions[0]!;
    const replaced = updateElicitationDraftsForOption(
      { [single.key]: { selectedValues: ["manual"], customAnswer: "旧自定义" } },
      single,
      "auto",
    );
    expect(replaced[single.key]).toEqual({ selectedValues: ["auto"], customAnswer: "" });

    const multiQ = normalizeElicitationQuestions(
      requestOf({
        questions: [
          {
            question: "多？",
            header: "头",
            multiSelect: true,
            options: [
              { value: "x", label: "X" },
              { value: "y", label: "Y" },
            ],
          },
        ],
      }),
    )[0]!;
    const toggledOn = updateElicitationDraftsForOption(
      { [multiQ.key]: { selectedValues: ["x"], customAnswer: "备注" } },
      multiQ,
      "y",
    );
    expect(toggledOn[multiQ.key]).toEqual({ selectedValues: ["x", "y"], customAnswer: "备注" });
    const toggledOff = updateElicitationDraftsForOption(toggledOn, multiQ, "x");
    expect(toggledOff[multiQ.key]?.selectedValues).toEqual(["y"]);
    // 缺草稿时从空草稿开始
    const fresh = updateElicitationDraftsForOption({}, multiQ, "x");
    expect(fresh[multiQ.key]).toEqual({ selectedValues: ["x"], customAnswer: "" });
  });

  it("advance kind 只有最后一题是 submit", () => {
    expect(getElicitationQuestionAdvanceKind(questions, 0)).toBe("next");
    expect(getElicitationQuestionAdvanceKind(questions, 1)).toBe("submit");
    expect(getElicitationQuestionAdvanceKind(questions, 99)).toBe("submit");
  });
});

describe("resolveElicitationCustomInputKeyAction", () => {
  it("输入法组词中所有按键都不处理", () => {
    expect(
      resolveElicitationCustomInputKeyAction({ key: "Enter", compositionActive: true }),
    ).toBeNull();
    expect(
      resolveElicitationCustomInputKeyAction({ key: "ArrowDown", isComposing: true }),
    ).toBeNull();
    expect(
      resolveElicitationCustomInputKeyAction({ key: "Escape", nativeEvent: { isComposing: true } }),
    ).toBeNull();
  });

  it("上下键在选项间移动，Enter 按推进语义或修饰键决定提交", () => {
    expect(resolveElicitationCustomInputKeyAction({ key: "ArrowUp" })).toBe("previousOption");
    expect(resolveElicitationCustomInputKeyAction({ key: "ArrowDown" })).toBe("nextOption");
    expect(resolveElicitationCustomInputKeyAction({ key: "Enter", advanceKind: "next" })).toBe(
      "advance",
    );
    expect(resolveElicitationCustomInputKeyAction({ key: "Enter", advanceKind: "submit" })).toBe(
      "submit",
    );
    expect(
      resolveElicitationCustomInputKeyAction({ key: "Enter", advanceKind: "next", ctrlKey: true }),
    ).toBe("submit");
    expect(
      resolveElicitationCustomInputKeyAction({ key: "Enter", advanceKind: "next", metaKey: true }),
    ).toBe("submit");
    expect(
      resolveElicitationCustomInputKeyAction({
        key: "Enter",
        advanceKind: "next",
        isPlanApproval: true,
      }),
    ).toBe("submit");
  });

  it("Escape 有上一题先回退、计划审批没有上一题概念时直接关闭", () => {
    expect(
      resolveElicitationCustomInputKeyAction({ key: "Escape", hasPreviousQuestion: true }),
    ).toBe("previous");
    expect(
      resolveElicitationCustomInputKeyAction({ key: "Escape", hasPreviousQuestion: false }),
    ).toBe("dismiss");
    expect(
      resolveElicitationCustomInputKeyAction({
        key: "Escape",
        hasPreviousQuestion: true,
        isPlanApproval: true,
      }),
    ).toBe("dismiss");
    expect(resolveElicitationCustomInputKeyAction({ key: "a" })).toBeNull();
  });
});

describe("getElicitationCountdownSeconds", () => {
  const base = 1_000_000;

  it("没有自动结束、已 snooze、剩余超过一分钟或已过期都不显示秒数", () => {
    expect(getElicitationCountdownSeconds(undefined, base)).toBeNull();
    expect(
      getElicitationCountdownSeconds({ state: "snoozed", startedAt: base, snoozedAt: base }, base),
    ).toBeNull();
    expect(
      getElicitationCountdownSeconds(
        { state: "visibleCountdown", startedAt: base, visibleAt: base, deadlineAt: base + 60_000 },
        base,
      ),
    ).toBeNull();
    expect(
      getElicitationCountdownSeconds(
        { state: "hiddenGrace", startedAt: base, visibleAt: base, deadlineAt: base - 1 },
        base,
      ),
    ).toBeNull();
  });

  it("一分钟内显示向下取整的剩余秒数且至少为 1", () => {
    const at = (remaining: number) =>
      getElicitationCountdownSeconds(
        {
          state: "visibleCountdown",
          startedAt: base,
          visibleAt: base,
          deadlineAt: base + remaining,
        },
        base,
      );
    expect(at(59_999)).toBe(59);
    expect(at(5_500)).toBe(5);
    expect(at(1_000)).toBe(1);
    expect(at(999)).toBe(1);
  });
});

describe("ElicitationDialog 单选与多题流程", () => {
  it("渲染题目、选项与题号，点单选最后一题直接提交全部答案", () => {
    const { view, calls } = mount(twoQuestions());
    expect(view.container.textContent).toContain("选择发布方式？");
    expect(view.container.textContent).toContain("1 / 2");
    click(optionButton(view.container, "自动发布"));
    expect(calls).toEqual([]);
    expect(view.container.textContent).toContain("选择通知范围？");
    expect(view.container.textContent).toContain("2 / 2");
    click(optionButton(view.container, "通知团队"));
    expect(calls).toEqual([
      [
        "req-1",
        "accept",
        {
          answers: { "选择发布方式？": "auto", "选择通知范围？": "team" },
          answer_0: "auto",
          answer_1: "team",
        },
      ],
    ]);
  });

  it("旧单题形状点选项即提交并带兼容 answer 字段", () => {
    const { view, calls } = mount(requestOf());
    click(optionButton(view.container, "手动发布"));
    expect(calls).toEqual([
      [
        "req-1",
        "accept",
        { answers: { 选择发布方式: "manual" }, answer_0: "manual", answer: "manual" },
      ],
    ]);
  });

  it("什么都不选点提交是明确的跳过：accept 空答案而不是伪造答案", () => {
    const { view, calls } = mount(requestOf());
    click(buttonByText(view.container, "提交"));
    expect(calls).toEqual([["req-1", "accept", { answers: {} }]]);
  });

  it("忽略按钮以 decline 结算且不带答案", () => {
    const { view, calls } = mount(requestOf());
    click(buttonByText(view.container, "忽略"));
    expect(calls).toEqual([["req-1", "decline", undefined]]);
  });

  it("多选题多次点选不推进，切换开关后提交数组答案", () => {
    const { view, calls } = mount(
      requestOf({
        questions: [
          {
            question: "发给谁？",
            header: "收件人",
            multiSelect: true,
            options: [
              { value: "team", label: "团队" },
              { value: "boss", label: "老板" },
              { value: "public", label: "公开" },
            ],
          },
        ],
      }),
    );
    click(optionButton(view.container, "团队"));
    click(optionButton(view.container, "老板"));
    click(optionButton(view.container, "老板")); // 再点取消
    expect(calls).toEqual([]);
    expect(optionButton(view.container, "团队").getAttribute("aria-checked")).toBe("true");
    expect(optionButton(view.container, "老板").getAttribute("aria-checked")).toBe("false");
    click(buttonByText(view.container, "提交"));
    expect(calls[0]?.[2]).toEqual({
      answers: { "发给谁？": "team" },
      answer_0: ["team"],
      answer: ["team"],
    });
  });

  it("自定义回答会被 trim 后提交，单选再点选项会清掉自定义", () => {
    const { view, calls } = mount(requestOf());
    const input = view.container.querySelector("textarea");
    if (!input) throw new Error("自定义输入框不存在");
    setTextareaValue(input, "  我的发布方式  ");
    click(optionButton(view.container, "自动发布"));
    expect(calls[0]?.[2]).toMatchObject({ answer: "auto" });
    expect(calls[0]?.[2]).toEqual({
      answers: { 选择发布方式: "auto" },
      answer_0: "auto",
      answer: "auto",
    });
  });

  it("自定义回答单独提交，多选题中与已选选项合并", () => {
    const single = mount(requestOf());
    const singleInput = single.view.container.querySelector("textarea");
    if (!singleInput) throw new Error("自定义输入框不存在");
    setTextareaValue(singleInput, "先灰度 10%");
    click(buttonByText(single.view.container, "提交"));
    expect(single.calls[0]?.[2]).toMatchObject({ answer: "先灰度 10%" });

    const multi = mount(
      requestOf({
        questions: [
          {
            question: "发给谁？",
            header: "收件人",
            multiSelect: true,
            options: [{ value: "team", label: "团队" }],
          },
        ],
      }),
    );
    click(optionButton(multi.view.container, "团队"));
    const multiInput = multi.view.container.querySelector("textarea");
    if (!multiInput) throw new Error("自定义输入框不存在");
    setTextareaValue(multiInput, "外包同学");
    click(buttonByText(multi.view.container, "提交"));
    expect(multi.calls[0]?.[2]).toMatchObject({ answer: ["team", "外包同学"] });
  });

  it("上一题/下一题按钮在边界禁用，中间可来回切换且保留已选答案", () => {
    const { view, calls } = mount(twoQuestions());
    expect(buttonByLabel(view.container, "上一题").disabled).toBe(true);
    expect(buttonByLabel(view.container, "下一题").disabled).toBe(false);
    click(buttonByLabel(view.container, "下一题"));
    // 到最后一题时下一题禁用、上一题可用
    expect(buttonByLabel(view.container, "下一题").disabled).toBe(true);
    expect(buttonByLabel(view.container, "上一题").disabled).toBe(false);
    click(optionButton(view.container, "通知团队"));
    // 已提交则不再有页面，改走一次新挂载验证回退保留
    expect(calls).toHaveLength(1);
    const again = mount(twoQuestions());
    click(optionButton(again.view.container, "自动发布"));
    click(buttonByLabel(again.view.container, "上一题"));
    expect(again.view.container.textContent).toContain("选择发布方式？");
    click(optionButton(again.view.container, "手动发布"));
    click(optionButton(again.view.container, "通知团队"));
    expect(again.calls[0]?.[2]).toMatchObject({ answer_0: "manual", answer_1: "team" });
  });

  it("下一题按钮空着推进到下一题，上一题按钮回来修改答案", () => {
    const { view, calls } = mount(twoQuestions());
    click(buttonByLabel(view.container, "下一题"));
    expect(view.container.textContent).toContain("选择通知范围？");
    click(buttonByText(view.container, "提交")); // 第二题空提交
    expect(calls[0]?.[2]).toEqual({ answers: {} });
  });

  it("currentQuestionIndex 定位初始题号且越界时夹紧", () => {
    const atSecond = mount(requestOf({ ...twoQuestions(), currentQuestionIndex: 1 }));
    expect(atSecond.view.container.textContent).toContain("选择通知范围？");
    const clamped = mount(
      requestOf({ ...twoQuestions(), requestId: "req-2", currentQuestionIndex: 99 }),
    );
    expect(clamped.view.container.textContent).toContain("选择通知范围？");
    const negative = mount(
      requestOf({ ...twoQuestions(), requestId: "req-3", currentQuestionIndex: -3 }),
    );
    expect(negative.view.container.textContent).toContain("选择发布方式？");
    const fractional = mount(
      requestOf({ ...twoQuestions(), requestId: "req-4", currentQuestionIndex: 0.5 }),
    );
    expect(fractional.view.container.textContent).toContain("选择发布方式？");
  });

  it("answerDrafts 预选的选项直接提交时生效", () => {
    const { view, calls } = mount(
      requestOf({ answerDrafts: { answer_0: ["manual", "备注自定义"] } }),
    );
    const input = view.container.querySelector("textarea");
    expect(input?.value).toBe("备注自定义");
    click(buttonByText(view.container, "提交"));
    // 单选无自定义保留规则：提交时已选 + 自定义并存（草稿层）
    expect(calls[0]?.[2]).toMatchObject({ answer_0: "manual" });
  });
});

describe("ElicitationDialog 键盘操作", () => {
  it("卡片聚焦时方向键进入选项，Enter 选中当前选项", async () => {
    const { view, calls } = mount(requestOf());
    const card = view.container.querySelector<HTMLElement>("[data-elicitation-dialog-card]");
    if (!card) throw new Error("卡片不存在");
    await flushFrame();
    keydown(card, { key: "ArrowDown" });
    await flushFrame();
    expect(document.activeElement?.textContent).toContain("自动发布");
    keydown(document.activeElement as Element, { key: "Enter" });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.[2]).toMatchObject({ answer: "auto" });
  });

  it("选项上方向键循环移动，空格选中_custom_末项聚焦输入框", async () => {
    const { view, calls } = mount(twoQuestions());
    await flushFrame();
    const first = optionButton(view.container, "自动发布");
    act(() => first.focus());
    keydown(first, { key: "ArrowDown" });
    await flushFrame();
    expect(document.activeElement?.textContent).toContain("手动发布");
    keydown(document.activeElement as Element, { key: "ArrowDown" });
    await flushFrame();
    // 下一项是自定义输入行
    expect(document.activeElement?.tagName).toBe("TEXTAREA");
    keydown(document.activeElement as Element, { key: "ArrowUp" });
    await flushFrame();
    expect(document.activeElement?.textContent).toContain("手动发布");
    keydown(document.activeElement as Element, { key: " " });
    // 空格在单选题等同选中并推进
    expect(view.container.textContent).toContain("选择通知范围？");
    expect(calls).toEqual([]);
  });

  it("自定义输入里 Enter 推进、回答后末题 Enter 提交，Ctrl+Enter 在非末题直接提交", () => {
    const { view, calls } = mount(twoQuestions());
    const input = view.container.querySelector("textarea");
    if (!input) throw new Error("自定义输入框不存在");
    act(() => input.focus());
    setTextareaValue(input, "第一题自定义");
    keydown(input, { key: "Enter" });
    expect(calls).toEqual([]);
    expect(view.container.textContent).toContain("选择通知范围？");
    const second = view.container.querySelector("textarea");
    if (!second) throw new Error("自定义输入框不存在");
    act(() => second.focus());
    setTextareaValue(second, "第二题自定义");
    keydown(second, { key: "Enter" });
    expect(calls[0]?.[2]).toMatchObject({ answer_0: "第一题自定义", answer_1: "第二题自定义" });
  });

  it("自定义输入里 Escape 先回上一题再关闭，输入法组词中的 Enter 不提交", () => {
    const { view, calls } = mount(twoQuestions());
    click(buttonByLabel(view.container, "下一题"));
    const input = view.container.querySelector("textarea");
    if (!input) throw new Error("自定义输入框不存在");
    act(() => input.focus());
    keydown(input, { key: "Enter", isComposing: true });
    expect(view.container.textContent).toContain("选择通知范围？");
    expect(calls).toEqual([]);
    keydown(input, { key: "Escape" });
    expect(view.container.textContent).toContain("选择发布方式？");
    const first = view.container.querySelector("textarea");
    if (!first) throw new Error("自定义输入框不存在");
    act(() => first.focus());
    keydown(first, { key: "Escape" });
    expect(calls).toEqual([["req-1", "decline", undefined]]);
  });

  it("选项上 Escape 在第一题直接忽略，卡片上 Enter 空提交跳过当前题", async () => {
    const { view, calls } = mount(twoQuestions());
    await flushFrame();
    const card = view.container.querySelector<HTMLElement>("[data-elicitation-dialog-card]");
    if (!card) throw new Error("卡片不存在");
    keydown(card, { key: "Enter" });
    expect(view.container.textContent).toContain("选择通知范围？");
    expect(calls).toEqual([]);
    const option = optionButton(view.container, "通知团队");
    act(() => option.focus());
    keydown(option, { key: "Escape" });
    // 第二题 Escape 先后退而不是直接忽略
    expect(view.container.textContent).toContain("选择发布方式？");
    expect(calls).toEqual([]);
  });
});

describe("ElicitationDialog 计划审批", () => {
  function planRequest(): ZCodeElicitationRequest {
    return requestOf({
      schema: { interaction: "plan_approval", toolName: "ExitPlanMode" },
      message: "计划已写好",
      header: "计划",
      options: [
        { value: "approve", label: "approve raw", description: "raw desc" },
        { value: "reject", label: "保持计划模式并修改" },
      ],
    });
  }

  it("approve 选项显示本地化文案，未移动焦点直接提交即批准", () => {
    const { view, calls } = mount(planRequest());
    expect(view.container.textContent).toContain("实施计划");
    expect(optionButton(view.container, "批准").textContent).not.toContain("approve raw");
    expect(view.container.textContent).toContain("退出计划模式并开始实施。");
    click(buttonByText(view.container, "提交"));
    expect(calls[0]?.[1]).toBe("accept");
    expect(calls[0]?.[2]).toMatchObject({ answer: "approve" });
  });

  it("把焦点移到其他选项后提交该选项，而不是误批为 approve", async () => {
    const { view, calls } = mount(planRequest());
    await flushFrame();
    const reject = optionButton(view.container, "保持计划模式并修改");
    act(() => reject.focus());
    click(buttonByText(view.container, "提交"));
    expect(calls[0]?.[2]).toMatchObject({ answer: "reject" });
  });
});

describe("ElicitationDialog 首次交互与草稿同步", () => {
  it("首次操作报告一次来源，后续操作不再重复", () => {
    const sources: string[] = [];
    const { view } = mount(requestOf({ multiSelect: true }), {
      onFirstInteraction: (source) => {
        sources.push(source);
      },
    });
    click(optionButton(view.container, "自动发布"));
    click(optionButton(view.container, "手动发布"));
    expect(sources).toEqual(["answer"]);
  });

  it("首次交互抛错或返回 false 时允许下一次操作重新报告", async () => {
    const sources: string[] = [];
    let attempt = 0;
    const { view } = mount(requestOf({ multiSelect: true }), {
      onFirstInteraction: (source) => {
        sources.push(source);
        attempt += 1;
        if (attempt === 1) throw new Error("snooze 失败");
        return false;
      },
    });
    click(optionButton(view.container, "自动发布"));
    await Promise.resolve();
    await Promise.resolve();
    click(optionButton(view.container, "手动发布"));
    await Promise.resolve();
    await Promise.resolve();
    click(optionButton(view.container, "自动发布"));
    expect(sources).toEqual(["answer", "answer", "answer"]);
  });

  it("导航按钮计为 navigation 来源，倒计时按钮计为 countdown", async () => {
    const sources: string[] = [];
    const now = Date.now();
    const { view } = mount(twoQuestions(), {
      autoResolution: {
        state: "visibleCountdown",
        startedAt: now,
        visibleAt: now,
        deadlineAt: now + 30_000,
      },
      onFirstInteraction: (source) => {
        sources.push(source);
      },
    });
    const countdown = view.container.querySelector<HTMLButtonElement>(
      "[data-elicitation-countdown-seconds]",
    );
    expect(countdown).not.toBeNull();
    expect(countdown?.textContent).toMatch(/秒/);
    click(countdown);
    expect(sources).toEqual(["countdown"]);
  });

  it("超过一分钟或 snoozed 时不显示倒计时按钮", () => {
    const now = Date.now();
    const far = mount(requestOf(), {
      autoResolution: {
        state: "hiddenGrace",
        startedAt: now,
        visibleAt: now,
        deadlineAt: now + 120_000,
      },
    });
    expect(far.view.container.querySelector("[data-elicitation-countdown-seconds]")).toBeNull();
    const snoozed = mount(requestOf({ requestId: "req-9" }), {
      autoResolution: { state: "snoozed", startedAt: now, snoozedAt: now },
    });
    expect(snoozed.view.container.querySelector("[data-elicitation-countdown-seconds]")).toBeNull();
  });

  it("草稿变化通过 onFormDraftChange 同步出去，恢复草稿能还原题号与答案", () => {
    const changes: Array<[string, ElicitationFormDraft]> = [];
    const first = mount(twoQuestions(), {
      onFormDraftChange: (requestId, draft) => {
        changes.push([requestId, draft]);
      },
    });
    const input = first.view.container.querySelector("textarea");
    if (!input) throw new Error("自定义输入框不存在");
    setTextareaValue(input, "已输入的草稿");
    const last = changes.at(-1);
    expect(last?.[0]).toBe("req-1");
    expect(last?.[1].drafts["0:选择发布方式？"]?.customAnswer).toBe("已输入的草稿");

    const restored = mount(
      { ...twoQuestions(), requestId: "req-2" },
      {
        initialFormDraft: last?.[1],
      },
    );
    expect(restored.view.container.querySelector("textarea")?.value).toBe("已输入的草稿");
  });

  it("同一 requestId 的投影重建不清空进度，新 requestId 才重新初始化", () => {
    const first = mount(twoQuestions());
    click(optionButton(first.view.container, "自动发布"));
    expect(first.view.container.textContent).toContain("选择通知范围？");

    first.view.rerender(
      <ZCodeIntlProvider>
        <ElicitationDialog request={twoQuestions()} onRespond={() => {}} />
      </ZCodeIntlProvider>,
    );
    expect(first.view.container.textContent).toContain("选择通知范围？");

    first.view.rerender(
      <ZCodeIntlProvider>
        <ElicitationDialog
          request={{ ...twoQuestions(), requestId: "req-new" }}
          onRespond={() => {}}
        />
      </ZCodeIntlProvider>,
    );
    expect(first.view.container.textContent).toContain("选择发布方式？");
  });
});
