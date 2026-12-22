// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "bun:test";
import { AIReqIRQuickEdit } from "../../../packages/ui/src/aireq/proposals/AIReqIRFieldEditor.js";
import { AIReqIRChoicePicker } from "../../../packages/ui/src/aireq/proposals/AIReqIRChoicePicker.js";
import { AIReqIRDescriptionEditor } from "../../../packages/ui/src/aireq/proposals/AIReqIRDescriptionEditor.js";
import type { AIReqRequirementDetails } from "../../../packages/ui/src/aireq/contract.js";
import {
  buttonByLabel,
  buttonByText,
  click,
  flushAsync,
  installDomStubs,
  makeDetails,
  makeSource,
  openSelect,
  optionByText,
  pickItem,
  renderWith,
  selectOption,
  setInputValue,
  settle,
  waitFor,
} from "./helpers.js";

beforeEach(() => installDomStubs());
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const TARGET = { projectId: "project-a", irId: "IR001" };

function renderQuick(
  props: Partial<Parameters<typeof AIReqIRQuickEdit>[0]> = {},
  source = makeSource(),
) {
  const rendered = renderWith(
    source,
    <AIReqIRQuickEdit target={TARGET} field="process" value="开发" zh={true} {...props} />,
    { withAIReq: false, withSidePane: false },
  );
  return { source, ...rendered };
}

describe("AIReqIRQuickEdit", () => {
  it("选新进展立即保存（expected 为旧值），确认 Toast 显示新值", async () => {
    const source = makeSource();
    vi.mocked(source.editRequirementField).mockResolvedValue({
      status: "confirmed",
      target: TARGET,
      detail: makeDetails({
        fields: [{ name: "process", value: "测试" }],
      }),
    });
    const { container } = renderQuick({}, source);
    const trigger = buttonByLabel(container, "编辑进展");
    expect(trigger.textContent).toContain("开发");
    await selectOption(trigger, "测试");
    expect(source.editRequirementField).toHaveBeenCalledWith(TARGET, {
      field: "process",
      value: "测试",
      format: "text",
      expected: "开发",
    });
    await waitFor(() => {
      expect(document.body.textContent).toContain("已将进展保存为「测试」");
    });
  });

  it("选择与当前相同的值不发起写入", async () => {
    const { container, source } = renderQuick();
    await selectOption(buttonByLabel(container, "编辑进展"), "开发");
    await flushAsync();
    expect(source.editRequirementField).not.toHaveBeenCalled();
  });

  it("未定义值显示占位破折号，英文优先级显示英文标签并保存", async () => {
    const { container, source } = renderQuick({
      field: "priorityLevel",
      value: "高",
      zh: false,
    });
    const trigger = buttonByLabel(container, "Edit priority");
    expect(trigger.textContent).toContain("High");
    vi.mocked(source.editRequirementField).mockResolvedValue({
      status: "confirmed",
      target: TARGET,
      detail: makeDetails({ fields: [{ name: "priorityLevel", value: "低" }] }),
    });
    await selectOption(trigger, "Low");
    expect(source.editRequirementField).toHaveBeenCalledWith(
      TARGET,
      expect.objectContaining({ field: "priorityLevel", value: "低", expected: "高" }),
    );
    await waitFor(() => {
      expect(document.body.textContent).toContain("Saved priority as “Low”");
    });
    const empty = renderQuick({ field: "priorityLevel", value: undefined, zh: true });
    expect(buttonByLabel(empty.container, "编辑优先级").textContent).toContain("—");
  });

  it("写入未确认保留选择并提供核对入口，回读后重试保存成功", async () => {
    const source = makeSource();
    vi.mocked(source.editRequirementField)
      .mockRejectedValueOnce(new Error("响应丢失"))
      .mockResolvedValue({
        status: "confirmed",
        target: TARGET,
        detail: makeDetails(),
      });
    const { container } = renderQuick({}, source);
    await selectOption(buttonByLabel(container, "编辑进展"), "测试");
    await waitFor(() => {
      expect(document.body.textContent).toContain("无法确认保存。已保留选择，请核对当前值。");
    });
    const review = buttonByLabel(container, "核对进展");
    click(review);
    await flushAsync();
    await waitFor(() => {
      expect(document.body.textContent).toContain("核对进展 · IR001");
    });
    // 核对浮层载入字段后草稿从待回读转为就绪重试
    await waitFor(() => {
      expect(buttonByText(document.body, "重试保存")).toBeTruthy();
    });
    expect(document.body.textContent).toContain("测试");
    click(buttonByText(document.body, "重试保存"));
    await flushAsync();
    await waitFor(() => {
      expect(document.body.textContent).toContain("进展已保存到云龙。");
    });
    expect(source.editRequirementField).toHaveBeenCalledTimes(2);
  });

  it("冲突状态提示并保留待核对草稿", async () => {
    const source = makeSource();
    vi.mocked(source.editRequirementField).mockResolvedValue({
      status: "conflict",
      target: TARGET,
      detail: makeDetails(),
    });
    const { container } = renderQuick({}, source);
    await selectOption(buttonByLabel(container, "编辑进展"), "分析");
    await waitFor(() => {
      expect(document.body.textContent).toContain("云龙中的值已变化，已保留你的草稿。");
    });
    expect(buttonByLabel(container, "核对进展")).toBeTruthy();
    expect(buttonByLabel(container, "编辑进展").getAttribute("aria-description")).toContain(
      "有待核对的修改",
    );
  });

  it("保存中下拉保持打开且触发器忙碌", async () => {
    const gate = Promise.withResolvers<AIReqRequirementDetails>();
    const source = makeSource();
    vi.mocked(source.editRequirementField).mockImplementation(() =>
      gate.promise.then((detail) => ({
        status: "confirmed" as const,
        target: TARGET,
        detail,
      })),
    );
    const { container } = renderQuick({}, source);
    const trigger = buttonByLabel(container, "编辑进展");
    openSelect(trigger);
    await settle(30);
    pickItem(optionByText("测试"));
    await flushAsync(2);
    expect(trigger.getAttribute("aria-busy")).toBe("true");
    gate.resolve(makeDetails());
    await flushAsync();
    await waitFor(() => {
      expect(trigger.getAttribute("aria-busy")).toBe("false");
    });
  });

  it("readOnly 模式只渲染静态值", async () => {
    const { container } = renderQuick({ readOnly: <span>静态进展</span> });
    expect(container.textContent).toContain("静态进展");
    expect(container.querySelector('[data-slot="select-trigger"]')).toBeNull();
  });
});

const CHOICES = [
  { value: "a", label: "选项甲" },
  { value: "b", label: "选项乙" },
  { value: "c", label: "选项丙" },
];

describe("AIReqIRChoicePicker", () => {
  function renderPicker(multiple = false, selected: string[] = ["b"]) {
    const onChange = vi.fn();
    const rendered = renderWith(
      makeSource(),
      <AIReqIRChoicePicker
        id="choice"
        label="需求空间"
        options={CHOICES}
        selected={selected}
        multiple={multiple}
        disabled={false}
        zh={true}
        onChange={onChange}
      />,
      { withAIReq: false, withSidePane: false },
    );
    return { onChange, ...rendered };
  }

  it("单选显示已选标签，选中新项后回调并关闭", async () => {
    const { container, onChange } = renderPicker();
    const trigger = buttonByLabel(container, "需求空间");
    expect(trigger.textContent).toContain("选项乙");
    click(trigger);
    await flushAsync();
    const input = document.body.querySelector<HTMLInputElement>('input[aria-label="搜索需求空间"]');
    expect(input).toBeTruthy();
    setInputValue(input!, "丙");
    await flushAsync();
    const item = [...document.body.querySelectorAll<HTMLElement>('[role="option"]')].find((el) =>
      el.textContent?.includes("选项丙"),
    )!;
    expect(item).toBeTruthy();
    pickItem(item);
    await flushAsync();
    expect(onChange).toHaveBeenCalledWith(["c"]);
    await waitFor(() => {
      expect(trigger.getAttribute("aria-expanded")).toBe("false");
    });
  });

  it("多选增删保持浮层打开，已选带提示；无选中显示占位", async () => {
    const { container, onChange } = renderPicker(true, ["a"]);
    const trigger = buttonByLabel(container, "需求空间");
    click(trigger);
    await flushAsync();
    const itemB = [...document.body.querySelectorAll<HTMLElement>('[role="option"]')].find((el) =>
      el.textContent?.includes("选项乙"),
    )!;
    pickItem(itemB);
    await flushAsync();
    expect(onChange).toHaveBeenCalledWith(["a", "b"]);
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    const itemA = [...document.body.querySelectorAll<HTMLElement>('[role="option"]')].find((el) =>
      el.textContent?.includes("选项甲"),
    )!;
    expect(itemA.textContent).toContain("已选");
    pickItem(itemA);
    await flushAsync();
    expect(onChange).toHaveBeenLastCalledWith([]);
  });

  it("搜索无结果显示空提示；未知已选值原样显示", async () => {
    const { container } = renderPicker(false, ["legacy-x"]);
    const trigger = buttonByLabel(container, "需求空间");
    expect(trigger.textContent).toContain("legacy-x");
    click(trigger);
    await flushAsync();
    const input = document.body.querySelector<HTMLInputElement>(
      'input[aria-label="搜索需求空间"]',
    )!;
    setInputValue(input, "不存在");
    await flushAsync();
    expect(document.body.textContent).toContain("没有匹配的选项");
  });
});

describe("AIReqIRDescriptionEditor", () => {
  function renderDescription(value: string, disabled = false, onChange = vi.fn()) {
    const rendered = renderWith(
      makeSource(),
      <AIReqIRDescriptionEditor
        id="desc"
        label="描述"
        value={value}
        disabled={disabled}
        zh={true}
        onChange={onChange}
      />,
      { withAIReq: false, withSidePane: false },
    );
    return { onChange, ...rendered };
  }

  it("渲染时剔除脚本/危险链接并保留安全链接与图片", async () => {
    const value =
      '<p onclick="evil()">正文<script>alert(1)</script><a href="javascript:evil()">坏链</a>' +
      '<a href="https://example.com/a">好链</a></p>' +
      '<iframe src="https://x.example"></iframe>' +
      '<img src="data:image/png;base64,AAAA" alt="图" onerror="x()">';
    const { container } = renderDescription(value);
    const editor = container.querySelector<HTMLElement>('[role="textbox"]')!;
    expect(editor.innerHTML).not.toContain("script");
    expect(editor.innerHTML).not.toContain("onclick");
    expect(editor.innerHTML).not.toContain("javascript:");
    expect(editor.innerHTML).toContain('href="https://example.com/a"');
    expect(editor.innerHTML).toContain("data-ir-image");
    expect(editor.textContent).toContain("正文");
  });

  it("输入发布清洗后 HTML，清空内容发布空串", async () => {
    const { container, onChange } = renderDescription("<p>旧</p>");
    const editor = container.querySelector<HTMLElement>('[role="textbox"]')!;
    editor.innerHTML = "<p>新<u>内容</u></p>";
    editor.dispatchEvent(new Event("input", { bubbles: true }));
    await flushAsync();
    expect(onChange).toHaveBeenCalledWith(expect.stringContaining("新"));
    expect(vi.mocked(onChange).mock.calls.at(-1)![0]).toContain("<u>内容</u>");
    editor.innerHTML = "";
    editor.dispatchEvent(new Event("input", { bubbles: true }));
    await flushAsync();
    expect(onChange).toHaveBeenLastCalledWith("");
  });

  it("格式按钮调用 execCommand，粘贴走纯文本插入，拖放被阻止", async () => {
    const exec = vi.fn(() => true);
    const original = Object.getOwnPropertyDescriptor(document, "execCommand");
    Object.defineProperty(document, "execCommand", { configurable: true, value: exec });
    onTestFinished(() => {
      if (original) Object.defineProperty(document, "execCommand", original);
      else Reflect.deleteProperty(document, "execCommand");
    });
    const { container } = renderDescription("<p>文本</p>");
    const editor = container.querySelector<HTMLElement>('[role="textbox"]')!;
    click(buttonByLabel(container, "加粗"));
    expect(exec).toHaveBeenCalledWith("bold");
    click(buttonByLabel(container, "无序列表"));
    expect(exec).toHaveBeenCalledWith("insertUnorderedList");
    const paste = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(paste, "clipboardData", {
      value: { getData: () => "粘贴文本" },
    });
    act(() => {
      editor.dispatchEvent(paste);
    });
    expect(paste.defaultPrevented).toBe(true);
    expect(exec).toHaveBeenCalledWith("insertText", false, "粘贴文本");
    const drop = new Event("drop", { bubbles: true, cancelable: true });
    act(() => {
      editor.dispatchEvent(drop);
    });
    expect(drop.defaultPrevented).toBe(true);
  });

  it("禁用时只读且格式按钮禁用", async () => {
    const { container } = renderDescription("<p>x</p>", true);
    const editor = container.querySelector<HTMLElement>('[role="textbox"]')!;
    expect(editor.getAttribute("aria-readonly")).toBe("true");
    expect(editor.getAttribute("contenteditable")).not.toBe("true");
    expect(buttonByLabel(container, "加粗").disabled).toBe(true);
  });

  it("外部值变化时同步重绘编辑器内容", async () => {
    const onChange = vi.fn();
    const { container, rerender } = renderDescription("<p>第一版</p>", false, onChange);
    const editor = container.querySelector<HTMLElement>('[role="textbox"]')!;
    expect(editor.textContent).toContain("第一版");
    rerender(
      <AIReqIRDescriptionEditor
        id="desc"
        label="描述"
        value="<p>第二版</p>"
        disabled={false}
        zh={false}
        onChange={onChange}
      />,
    );
    await flushAsync();
    expect(editor.textContent).toContain("第二版");
  });
});
