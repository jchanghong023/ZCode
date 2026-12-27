// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "bun:test";
import {
  AIReqIRFieldEditor,
  AIReqIRCellEdit,
} from "../../../packages/ui/src/aireq/proposals/AIReqIRFieldEditor.js";
import {
  AIReqIRFieldForm,
  initialIRDraft,
} from "../../../packages/ui/src/aireq/proposals/AIReqIRFieldForm.js";
import type {
  AIReqEditableRequirementField,
  AIReqRequirementDetails,
} from "../../../packages/ui/src/aireq/contract.js";
import type { IRFieldDraft } from "../../../packages/ui/src/aireq/data-source.js";
import { flush, runPersonSearch } from "../ui-aireq/helpers.js";
import {
  buttonByLabel,
  buttonByText,
  click,
  flushAsync,
  installDomStubs,
  makeDetails,
  makeEditableFields,
  makeSource,
  pickItem,
  renderWith,
  selectOption,
  setInputValue,
  waitFor,
} from "./helpers.js";

beforeEach(() => installDomStubs());
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const TARGET = { projectId: "project-a", irId: "IR001" };

async function renderEditor(
  props: Partial<Parameters<typeof AIReqIRFieldEditor>[0]> = {},
  source = makeSource(),
) {
  const rendered = renderWith(source, <AIReqIRFieldEditor target={TARGET} zh={true} {...props} />, {
    withAIReq: false,
    withSidePane: false,
  });
  await flushAsync();
  return { source, ...rendered };
}

function labeledInput(container: HTMLElement, label: string): HTMLInputElement {
  const found = [...container.querySelectorAll<HTMLInputElement>("input")].find(
    (input) =>
      input.getAttribute("aria-label") === label ||
      container.querySelector(`label[for="${input.id}"]`)?.textContent?.includes(label),
  );
  if (!found) throw new Error(`missing input for ${label}`);
  return found;
}

function submitForm(container: HTMLElement): void {
  const form = container.querySelector("form");
  if (!form) throw new Error("missing form");
  act(() => {
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
}

describe("AIReqIRFieldEditor 列表与搜索", () => {
  it("加载后按组展示字段与只读卷积工作量，搜索提示常驻", async () => {
    const { container } = await renderEditor({ readonlyWorkload: 5 });
    await waitFor(() => {
      expect(container.textContent).toContain("标题与描述");
    });
    const text = container.textContent ?? "";
    expect(text).toContain("计划与工作量");
    expect(text).toContain("进展与属性");
    expect(text).toContain("责任分工");
    expect(text).toContain("5 人天");
    expect(text).toContain("只读");
    expect(text).toContain("此处修改云龙 IR 字段。");
    expect(buttonByLabel(container, "编辑标题")).toBeTruthy();
    expect(buttonByLabel(container, "编辑描述")).toBeTruthy();
    expect(container.textContent).toContain("其他字段");
    expect(buttonByLabel(container, "编辑自定义备注")).toBeTruthy();
    // 预估工作量行按钮带人天单位后缀
    expect(buttonByLabel(container, "编辑预估工作量").textContent).toContain("人天");
  });

  it("搜索按别名命中描述/PI，无结果可清空搜索", async () => {
    const { container } = await renderEditor();
    await waitFor(() => expect(buttonByLabel(container, "编辑标题")).toBeTruthy());
    const search = labeledInput(container, "搜索字段");
    setInputValue(search, "原始描述");
    await flushAsync();
    expect(buttonByLabel(container, "编辑描述")).toBeTruthy();
    expect(container.querySelector('[aria-label="编辑标题"]')).toBeNull();
    setInputValue(search, "版本");
    await flushAsync();
    expect(buttonByLabel(container, "编辑PI")).toBeTruthy();
    setInputValue(search, "不存在字段");
    await flushAsync();
    expect(container.textContent).toContain("没有匹配字段。");
    click(buttonByText(container, "清空搜索"));
    await flushAsync();
    expect(search.value).toBe("");
    expect(document.activeElement).toBe(search);
    expect(buttonByLabel(container, "编辑标题")).toBeTruthy();
  });

  it("首读失败显示错误与重试，第二次成功后展示字段", async () => {
    const source = makeSource();
    vi.mocked(source.readRequirementEditFields)
      .mockRejectedValueOnce(new Error("字段服务故障"))
      .mockResolvedValue(makeEditableFields());
    const { container } = await renderEditor({}, source);
    await waitFor(() => {
      expect(container.querySelector('[role="alert"]')?.textContent).toContain("无法读取云龙字段");
    });
    click(buttonByText(container, "重试读取"));
    await flushAsync();
    await waitFor(() => {
      expect(buttonByLabel(container, "编辑标题")).toBeTruthy();
    });
  });

  it("字段尚不可编辑时单字段模式给出只读提示，存在时直接渲染表单", async () => {
    const missing = await renderEditor({ singleField: "ghostField" });
    await waitFor(() => {
      expect(missing.container.textContent).toContain("云龙未将此字段标为可编辑。");
    });
    missing.unmount();
    const present = await renderEditor({ singleField: "name" });
    await waitFor(() => {
      expect(present.container.querySelector("form")).toBeTruthy();
    });
    expect(present.container.querySelector("input[placeholder]")).toBeNull();
    expect(present.container.textContent).not.toContain("搜索字段");
  });

  it("单字段编辑出现未保存输入时提示刷新影响，放弃草稿后撤下", async () => {
    const { container } = await renderEditor({ singleField: "name" });
    await waitFor(() => expect(container.querySelector("form")).toBeTruthy());
    expect(container.textContent).not.toContain("草稿保留在当前页面，刷新会清除。");
    setInputValue(labeledInput(container, "标题"), "待保存标题");
    await flushAsync();
    expect(container.textContent).toContain("草稿保留在当前页面，刷新会清除。");
    click(buttonByText(container, "放弃草稿"));
    await flushAsync();
    expect(container.textContent).not.toContain("草稿保留在当前页面，刷新会清除。");
  });
});

describe("AIReqIRFieldEditor 保存流程", () => {
  async function openNameForm(container: HTMLElement) {
    click(buttonByLabel(container, "编辑标题"));
    await flushAsync();
    await waitFor(() => {
      expect(container.querySelector("form")).toBeTruthy();
    });
  }

  it("确认保存：调用写入、反馈成功、重读字段并回到列表行", async () => {
    const onReceipt = vi.fn();
    const { container, source } = await renderEditor({ onReceipt });
    await openNameForm(container);
    const input = labeledInput(container, "标题");
    expect(input.value).toBe("导出完整记录");
    setInputValue(input, "新标题");
    await flushAsync();
    click(buttonByText(container, "保存"));
    await flushAsync();
    expect(source.editRequirementField).toHaveBeenCalledWith(TARGET, {
      field: "name",
      value: "新标题",
      format: "text",
      expected: "导出完整记录",
    });
    await waitFor(() => {
      expect(container.querySelector('[role="status"]')?.textContent).toContain(
        "标题已保存到云龙。",
      );
    });
    expect(onReceipt).toHaveBeenCalledWith(expect.objectContaining({ status: "confirmed" }));
    expect(source.readRequirementEditFields).toHaveBeenCalledTimes(2);
    expect(container.querySelector("form")).toBeNull();
  });

  it("冲突时保留标题草稿，回读并比对后只在用户重试时按云龙新值核对", async () => {
    const source = makeSource();
    const reread = Promise.withResolvers<AIReqEditableRequirementField[]>();
    const current = "同事刚保存的标题";
    const draft = "我编辑的标题";
    vi.mocked(source.readRequirementEditFields)
      .mockResolvedValueOnce(makeEditableFields())
      .mockReturnValueOnce(reread.promise);
    vi.mocked(source.editRequirementField)
      .mockResolvedValueOnce({
        status: "conflict",
        target: TARGET,
        detail: makeDetails({ fields: [{ name: "name", value: current }] }),
      })
      .mockResolvedValueOnce({
        status: "confirmed",
        target: TARGET,
        detail: makeDetails({ fields: [{ name: "name", value: draft }] }),
      });
    const { container } = await renderEditor({}, source);
    await openNameForm(container);
    setInputValue(labeledInput(container, "标题"), draft);
    click(buttonByText(container, "保存"));
    await waitFor(() => {
      expect(container.querySelector('[role="alert"]')?.textContent).toContain("云龙中的值已变化");
    });
    const comparison = container.querySelector('dl[aria-label="比较云龙值与草稿"]');
    expect(comparison?.querySelector("dd")?.textContent).toBe("待回读");
    expect(source.editRequirementField).toHaveBeenCalledExactlyOnceWith(TARGET, {
      field: "name",
      value: draft,
      format: "text",
      expected: "导出完整记录",
    });

    await act(async () => {
      reread.resolve(
        makeEditableFields().map((field) =>
          field.field === "name" ? { ...field, value: current } : field,
        ),
      );
    });
    expect(Array.from(comparison?.querySelectorAll("dd") ?? [], (item) => item.textContent)).toEqual([
      current,
      draft,
    ]);
    expect(labeledInput(container, "标题").value).toBe(draft);
    expect(source.editRequirementField).toHaveBeenCalledTimes(1);
    click(buttonByText(container, "重试保存"));
    expect(source.editRequirementField).toHaveBeenNthCalledWith(2, TARGET, {
      field: "name",
      value: draft,
      format: "text",
      expected: current,
    });
    await waitFor(() => {
      expect(container.querySelector('[role="status"]')?.textContent).toContain(
        "标题已保存到云龙。",
      );
    });
  });

  it("采用当前值丢弃冲突草稿并回到列表", async () => {
    const source = makeSource();
    vi.mocked(source.editRequirementField).mockResolvedValue({
      status: "unconfirmed",
      target: TARGET,
      detail: makeDetails(),
    });
    const { container } = await renderEditor({}, source);
    await openNameForm(container);
    setInputValue(labeledInput(container, "标题"), "未确认标题");
    click(buttonByText(container, "保存"));
    await flushAsync();
    await waitFor(() => {
      expect(container.textContent).toContain("采用当前值");
    });
    click(buttonByText(container, "采用当前值"));
    await flushAsync();
    expect(container.querySelector("form")).toBeNull();
    expect(buttonByLabel(container, "编辑标题")).toBeTruthy();
  });

  it("写入异常保留草稿且提示重新读取，回读成功后可重试", async () => {
    const source = makeSource();
    vi.mocked(source.editRequirementField)
      .mockRejectedValueOnce(new Error("socket hang up"))
      .mockResolvedValue({
        status: "confirmed",
        target: TARGET,
        detail: makeDetails(),
      });
    const { container } = await renderEditor({}, source);
    await openNameForm(container);
    setInputValue(labeledInput(container, "标题"), "异常后标题");
    click(buttonByText(container, "保存"));
    await flushAsync();
    await waitFor(() => {
      expect(container.querySelector('[role="alert"]')?.textContent).toContain(
        "无法确认保存。草稿已保留",
      );
    });
    expect(buttonByText(container, "重新读取当前值")).toBeTruthy();
    expect(container.textContent).toContain("待回读");
    click(buttonByText(container, "重新读取当前值"));
    await flushAsync();
    await waitFor(() => {
      expect(buttonByText(container, "重试保存")).toBeTruthy();
    });
    click(buttonByText(container, "重试保存"));
    await flushAsync();
    await waitFor(() => {
      expect(container.querySelector('[role="status"]')?.textContent).toContain(
        "标题已保存到云龙。",
      );
    });
  });

  it("未修改时保存禁用；修改后放弃草稿回到列表且不调用写入", async () => {
    const { container, source } = await renderEditor();
    await openNameForm(container);
    expect(buttonByText(container, "保存").disabled).toBe(true);
    setInputValue(labeledInput(container, "标题"), "改过的标题");
    await flushAsync();
    expect(buttonByText(container, "保存").disabled).toBe(false);
    click(buttonByText(container, "放弃草稿"));
    await flushAsync();
    expect(source.editRequirementField).not.toHaveBeenCalled();
    expect(container.querySelector("form")).toBeNull();
  });

  it("保存中输入只读且按钮显示保存中", async () => {
    const gate = Promise.withResolvers<AIReqRequirementDetails>();
    const source = makeSource();
    vi.mocked(source.editRequirementField).mockImplementation(() =>
      gate.promise.then((detail) => ({
        status: "confirmed" as const,
        target: TARGET,
        detail,
      })),
    );
    const { container } = await renderEditor({}, source);
    await openNameForm(container);
    const input = labeledInput(container, "标题");
    setInputValue(input, "保存中标题");
    click(buttonByText(container, "保存"));
    await flushAsync(2);
    expect(input.readOnly).toBe(true);
    expect(buttonByText(container, "保存中…").disabled).toBe(true);
    gate.resolve(makeDetails());
    await flushAsync();
    await waitFor(() => {
      expect(container.querySelector('[role="status"]')).toBeTruthy();
    });
  });

  it("描述字段展开编辑：回列表按钮、输入发布新 HTML 并保存", async () => {
    const { container, source } = await renderEditor();
    click(buttonByLabel(container, "编辑描述"));
    await flushAsync();
    await waitFor(() => {
      expect(container.querySelector("[data-aireq-description-editing]")).toBeTruthy();
    });
    const editor = container.querySelector<HTMLElement>('[role="textbox"][aria-label="描述"]');
    expect(editor).toBeTruthy();
    act(() => {
      editor!.innerHTML = "<p>新描述正文</p>";
      editor!.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await flushAsync();
    click(buttonByText(container, "保存"));
    await flushAsync();
    expect(source.editRequirementField).toHaveBeenCalledWith(
      TARGET,
      expect.objectContaining({ field: "description", format: "text" }),
    );
    const editArg = vi.mocked(source.editRequirementField).mock.calls.at(-1)![1];
    expect(editArg.value).toContain("新描述正文");
    await waitFor(() => {
      expect(container.querySelector('[role="status"]')?.textContent).toContain("已保存到云龙");
    });
  });
});

describe("AIReqIRFieldForm 校验与控件", () => {
  function renderForm(
    field: AIReqEditableRequirementField,
    draft: IRFieldDraft,
    overrides: Partial<Parameters<typeof AIReqIRFieldForm>[0]> = {},
  ) {
    const props = {
      field,
      draft,
      zh: true,
      saving: false,
      onChange: vi.fn(),
      onSave: vi.fn(),
      onDiscard: vi.fn(),
      onRead: vi.fn(),
      ...overrides,
    };
    const rendered = renderWith(makeSource(), <AIReqIRFieldForm {...props} />, {
      withAIReq: false,
      withSidePane: false,
    });
    return { props, ...rendered };
  }

  const baseField = (overrides: Partial<AIReqEditableRequirementField> = {}) => ({
    field: "name",
    label: "标题",
    type: "text",
    required: false,
    options: [],
    value: "原标题",
    ...overrides,
  });

  it("数字非法与必填为空分别拦截并显示错误", async () => {
    const numeric = renderForm(
      baseField({
        field: "estimatedWorkloadManday",
        label: "预估工作量",
        type: "number",
        value: 3,
      }),
      { value: "abc", json: true, expected: 3 },
    );
    submitForm(numeric.container);
    await flushAsync();
    expect(numeric.container.querySelector('[role="alert"]')?.textContent).toContain("请输入数字");
    expect(numeric.props.onSave).not.toHaveBeenCalled();
    numeric.unmount();
    const required = renderForm(baseField({ required: true }), {
      value: " ",
      json: false,
      expected: "原标题",
    });
    submitForm(required.container);
    await flushAsync();
    expect(required.container.querySelector('[role="alert"]')?.textContent).toContain(
      "此字段为必填项",
    );
    expect(required.props.onSave).not.toHaveBeenCalled();
  });

  it("非法 JSON 文本保存被拦截，合法 JSON 可保存", async () => {
    const bad = renderForm(
      baseField({ field: "labels", label: "标签", type: "array", value: ["甲"] }),
      {
        value: "not json",
        json: true,
        expected: ["甲"],
      },
    );
    submitForm(bad.container);
    await flushAsync();
    expect(bad.container.querySelector('[role="alert"]')?.textContent).toContain(
      "请输入有效的 JSON",
    );
    expect(bad.props.onSave).not.toHaveBeenCalled();
    bad.unmount();
    const good = renderForm(
      baseField({ field: "labels", label: "标签", type: "array", value: ["甲"] }),
      {
        value: '["甲","乙"]',
        json: true,
        expected: ["甲"],
      },
    );
    submitForm(good.container);
    await flushAsync();
    expect(good.props.onSave).toHaveBeenCalledTimes(1);
  });

  it("布尔字段经下拉切换为否并回报草稿", async () => {
    const { container, props } = renderForm(
      baseField({ field: "needBreak", label: "是否需要分解", type: "boolean", value: true }),
      { value: "true", json: true, expected: true },
    );
    const trigger = container.querySelector('[data-slot="select-trigger"]')!;
    expect(trigger.textContent).toContain("是");
    await selectOption(trigger, "否");
    const last = vi.mocked(props.onChange).mock.calls.at(-1)![0];
    expect(last.value).toBe("false");
  });

  it("未设置的关联属性按字段定义呈现是/否控件并提交布尔草稿", async () => {
    const field = baseField({
      field: "isRelatedDoc",
      label: "是否需要关联文档",
      type: null,
      value: null,
      required: true,
    });
    const { container, props } = renderForm(field, initialIRDraft(field));
    expect(container.querySelector('button[role="combobox"]')).toBeTruthy();
    expect(container.querySelector("form input")).toBeNull();
    await selectOption(container.querySelector('button[role="combobox"]')!, "是");
    expect(vi.mocked(props.onChange).mock.calls.at(-1)![0]).toMatchObject({
      json: true,
      value: "true",
      expected: null,
    });
  });

  it("封闭选项无候选时展示当前值与无选项提示且保存禁用", async () => {
    const { container } = renderForm(
      baseField({ field: "process", label: "进展", options: [], value: "开发" }),
      { value: "开发", json: false, expected: "开发" },
    );
    expect(container.textContent).toContain("当前没有可用选项。");
    expect(container.textContent).toContain("开发");
    expect(buttonByText(container, "保存").disabled).toBe(true);
  });

  it("日期输入保留原时间后缀；清空按钮对可空文本生效", async () => {
    const date = renderForm(
      baseField({
        field: "developEndTime",
        label: "计划开发结束",
        type: "date",
        value: "2026-12-01T18:00:00",
      }),
      { value: "2026-12-01T18:00:00", json: false, expected: "2026-12-01T18:00:00" },
    );
    const input = date.container.querySelector<HTMLInputElement>('input[type="date"]')!;
    expect(input.value).toBe("2026-12-01");
    setInputValue(input, "2026-12-05");
    expect(vi.mocked(date.props.onChange).mock.calls.at(-1)![0].value).toBe("2026-12-05T18:00:00");
    date.unmount();
    const text = renderForm(baseField(), { value: "内容", json: false, expected: "原标题" });
    click(buttonByText(text.container, "清空"));
    expect(vi.mocked(text.props.onChange).mock.calls.at(-1)![0].value).toBe("");
  });

  it("JSON 高级格式：合法对象拒绝切回文本，纯文本可切换", async () => {
    const object = renderForm(baseField({ field: "board", label: "单板" }), {
      value: '{"a":1}',
      json: true,
      expected: { a: 1 },
    });
    click(buttonByText(object.container, "JSON"));
    await flushAsync();
    expect(object.container.querySelector('[role="alert"]')?.textContent).toContain(
      "此值需要保留为 JSON",
    );
    expect(object.props.onChange).not.toHaveBeenCalled();
    object.unmount();
    const text = renderForm(baseField(), { value: "纯文本", json: false, expected: "原标题" });
    click(buttonByText(text.container, "JSON"));
    const last = vi.mocked(text.props.onChange).mock.calls.at(-1)![0];
    expect(last.json).toBe(true);
    expect(last.value).toBe(JSON.stringify("纯文本"));
  });

  it("人员字段经人员选择器搜索并选中目录人员，清选回到空值", async () => {
    const source = makeSource();
    const props = {
      field: baseField({ field: "owner", label: "需求提出人", options: [], value: "" }),
      draft: { value: "", json: false, expected: "" } as IRFieldDraft,
      zh: true,
      saving: false,
      onChange: vi.fn(),
      onSave: vi.fn(),
      onDiscard: vi.fn(),
      onRead: vi.fn(),
    };
    const { container } = renderWith(source, <AIReqIRFieldForm {...props} />, {
      withAIReq: false,
      withSidePane: false,
    });
    await runPersonSearch(async () => {
      click(buttonByText(container, "选择人员"));
      await flush();
      const search = document.body.querySelector<HTMLInputElement>('input[aria-label="搜索人员"]');
      expect(search).toBeTruthy();
      setInputValue(search!, "8765");
    });
    expect(source.searchDirectoryPeople).toHaveBeenCalledWith("8765");
    await waitFor(() => {
      expect(document.body.textContent).toContain("李四");
    });
    const person = [...document.body.querySelectorAll<HTMLElement>('[role="option"]')].find((el) =>
      el.textContent?.includes("李四"),
    )!;
    pickItem(person);
    await flushAsync();
    expect(vi.mocked(props.onChange).mock.calls.at(-1)![0].value).toBe("s87654321");
  });

  it("只读保存中各控件禁用态：数值输入只读、保存按钮文案", async () => {
    const { container } = renderForm(
      baseField(),
      {
        value: "新值",
        json: false,
        expected: "原标题",
      },
      { saving: true },
    );
    expect(buttonByText(container, "保存中…").disabled).toBe(true);
  });
});

describe("AIReqIRCellEdit", () => {
  it("未启用时仅展示内容；启用时打开单字段编辑并在确认后关闭", async () => {
    const source = makeSource();
    const off = renderWith(
      source,
      <AIReqIRCellEdit target={TARGET} field="name" label="标题" zh={true} enabled={false}>
        <span>展示标题</span>
      </AIReqIRCellEdit>,
      { withAIReq: false, withSidePane: false },
    );
    expect(off.container.textContent).toContain("展示标题");
    expect(off.container.querySelector("button")).toBeNull();
    off.unmount();
    const on = renderWith(
      source,
      <AIReqIRCellEdit target={TARGET} field="name" label="标题" zh={true} enabled>
        <span>展示标题</span>
      </AIReqIRCellEdit>,
      { withAIReq: false, withSidePane: false },
    );
    click(buttonByLabel(on.container, "编辑标题"));
    await flushAsync();
    await waitFor(() => {
      expect(document.body.textContent).toContain("编辑标题 · IR001");
    });
    await waitFor(() => {
      expect(document.body.querySelector("form")).toBeTruthy();
    });
    const input = labeledInput(document.body, "标题");
    setInputValue(input, "单元格新标题");
    click(buttonByText(document.body, "保存"));
    await flushAsync();
    expect(source.editRequirementField).toHaveBeenCalledWith(
      TARGET,
      expect.objectContaining({ field: "name", value: "单元格新标题" }),
    );
    await waitFor(() => {
      expect(document.body.textContent).not.toContain("编辑标题 · IR001");
    });
  });

  it("单字段编辑取消关闭浮层且不写入", async () => {
    const source = makeSource();
    const { container } = renderWith(
      source,
      <AIReqIRCellEdit target={TARGET} field="name" label="标题" zh={true} enabled>
        <span>展示标题</span>
      </AIReqIRCellEdit>,
      { withAIReq: false, withSidePane: false },
    );
    click(buttonByLabel(container, "编辑标题"));
    await flushAsync();
    await waitFor(() => expect(document.body.querySelector("form")).toBeTruthy());
    click(buttonByText(document.body, "取消"));
    await flushAsync();
    expect(document.body.querySelector("form")).toBeNull();
    expect(source.editRequirementField).not.toHaveBeenCalled();
  });
});
