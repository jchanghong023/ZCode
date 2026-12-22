// @vitest-environment jsdom
import { act } from "react";
import { afterEach, expect, it, vi } from "bun:test";
import type {
  AIReqDataSource,
  AIReqEditableRequirementField,
  AIReqRequirementEditReceipt,
} from "../../../packages/ui/src/aireq/contract.js";
import { AIReqIRFieldEditor } from "../../../packages/ui/src/aireq/proposals/AIReqIRFieldEditor.js";
import { render } from "../support/render.js";
import {
  buttonByLabel,
  buttonByText,
  click,
  installDomStubs,
  makeDetails,
  makeSource,
  optionByText,
  Providers,
  selectOption,
  setInputValue,
  waitFor,
} from "../ui-proposals/helpers.js";

const target = { projectId: "project-a", irId: "IR001" };

function field(
  overrides: Partial<AIReqEditableRequirementField> = {},
): AIReqEditableRequirementField {
  return {
    field: "name",
    label: "Title",
    type: "text",
    required: false,
    options: [],
    value: "Original",
    ...overrides,
  };
}

function confirmed(): AIReqRequirementEditReceipt {
  return { status: "confirmed", target, detail: makeDetails() };
}

function mount(
  source: AIReqDataSource,
  props: Partial<Parameters<typeof AIReqIRFieldEditor>[0]> = {},
) {
  installDomStubs();
  const tree = (next: typeof source, nextProps = props) => (
    <Providers source={next} withAIReq={false}>
      <AIReqIRFieldEditor target={target} zh={false} {...nextProps} />
    </Providers>
  );
  const { container, rerender } = render(tree(source));
  return {
    container,
    update: (next: typeof source, nextProps?: typeof props) => rerender(tree(next, nextProps)),
  };
}

function element<T extends Element>(container: ParentNode, selector: string): T {
  const match = container.querySelector<T>(selector);
  if (!match) throw new Error(`Missing element: ${selector}`);
  return match;
}

function input(container: ParentNode): HTMLInputElement {
  return element(container, "form input");
}

function submit(container: ParentNode) {
  act(() => element<HTMLFormElement>(container, "form").requestSubmit());
}

function alert(container: ParentNode) {
  return container.querySelector('[role="alert"]');
}

function comparison(container: ParentNode) {
  return [
    ...element(container, '[aria-label="Compare CloudDragon and draft"]').querySelectorAll("dd"),
  ].map((entry) => entry.textContent);
}

afterEach(() => vi.unstubAllGlobals());

it("工作量拒绝非有限值；清空写入 JSON null，回读后可以把零重新填入", async () => {
  const source = makeSource();
  const workload = field({
    field: "estimatedWorkloadManday",
    label: "Estimate",
    type: "number",
    value: 2.5,
  });
  let current: unknown = workload.value;
  vi.mocked(source.readRequirementEditFields).mockImplementation(async () => [
    { ...workload, value: current },
  ]);
  vi.mocked(source.editRequirementField).mockImplementation(async (_target, edit) => {
    current = JSON.parse(edit.value);
    return confirmed();
  });
  const { container } = mount(source, { singleField: workload.field });
  await waitFor(() => expect(input(container).value).toBe("2.5"));
  const estimate = input(container);
  expect(document.activeElement).toBe(estimate);
  setInputValue(estimate, "1e309");
  click(buttonByText(container, "Save"));
  expect(alert(container)?.textContent).toContain("Enter a number");
  expect(estimate.getAttribute("aria-invalid")).toBe("true");
  expect(estimate.getAttribute("aria-describedby")?.split(" ")).toContain(alert(container)?.id);
  expect(source.editRequirementField).not.toHaveBeenCalled();

  click(buttonByText(container, "Clear"));
  expect(estimate.value).toBe("");
  expect(alert(container)).toBeNull();
  click(buttonByText(container, "Save"));
  await waitFor(() => expect(buttonByText(container, "Save").disabled).toBe(true));
  expect(source.editRequirementField).toHaveBeenNthCalledWith(1, target, {
    field: workload.field,
    expected: 2.5,
    value: "null",
    format: "json",
  });
  setInputValue(estimate, "0");
  click(buttonByText(container, "Save"));
  await waitFor(() => expect(buttonByText(container, "Save").disabled).toBe(true));
  expect(source.editRequirementField).toHaveBeenNthCalledWith(2, target, {
    field: workload.field,
    expected: null,
    value: "0",
    format: "json",
  });
});

it("标题的纯空格不算必填值，修正后成功保存并将焦点返回字段行", async () => {
  const source = makeSource();
  vi.mocked(source.readRequirementEditFields).mockResolvedValue([field({ required: true })]);
  const onReceipt = vi.fn();
  const { container } = mount(source, { onReceipt });
  await waitFor(() =>
    expect(buttonByLabel(container, "Edit Title").textContent).toContain("Original"),
  );
  const row = buttonByLabel(container, "Edit Title");
  click(row);
  const title = input(container);
  expect(document.activeElement).toBe(title);
  setInputValue(title, "   ");
  click(buttonByText(container, "Save"));
  expect(alert(container)?.textContent).toBe("This field is required.");
  expect(title.value).toBe("   ");
  expect(source.editRequirementField).not.toHaveBeenCalled();
  setInputValue(title, "Updated title");
  expect(title.hasAttribute("aria-invalid")).toBe(false);
  click(buttonByText(container, "Save"));
  await waitFor(() => expect(document.activeElement).toBe(row));
  expect(onReceipt).toHaveBeenCalledOnce();
  expect(source.editRequirementField).toHaveBeenCalledExactlyOnceWith(target, {
    field: "name",
    expected: "Original",
    value: "Updated title",
    format: "text",
  });
});

it("必填布尔从未设置改为 No 时提交 JSON false，而不是空值或文本", async () => {
  const source = makeSource();
  const toggle = field({
    field: "needBreak",
    label: "Needs decomposition",
    type: "boolean",
    value: null,
    required: true,
  });
  vi.mocked(source.readRequirementEditFields).mockResolvedValue([toggle]);
  const { container } = mount(source, { singleField: toggle.field });
  const trigger = () => element<HTMLButtonElement>(container, 'button[role="combobox"]');
  await waitFor(() => expect(trigger().textContent).toContain("Select"));
  submit(container);
  expect(alert(container)?.textContent).toContain("This field is required.");
  expect(trigger().getAttribute("aria-describedby")).toBe<unknown>(alert(container)?.id);
  expect(source.editRequirementField).not.toHaveBeenCalled();

  await selectOption(trigger(), "No");
  expect(trigger().textContent).toContain("No");
  expect(trigger().hasAttribute("aria-invalid")).toBe(false);
  click(buttonByText(container, "Save"));
  await waitFor(() =>
    expect(container.querySelector('[role="status"]')?.textContent).toContain(
      "Saved Needs decomposition",
    ),
  );
  expect(source.editRequirementField).toHaveBeenCalledExactlyOnceWith(target, {
    field: toggle.field,
    expected: null,
    value: "false",
    format: "json",
  });
});

it("即使云龙将进展标为非必填，也只能选择有效进展，不能清空保存", async () => {
  const source = makeSource();
  const process = field({
    field: "process",
    label: "Status",
    value: "开发",
    required: false,
    options: [
      { value: "开发", label: "Development" },
      { value: "测试", label: "Testing" },
    ],
  });
  vi.mocked(source.readRequirementEditFields).mockResolvedValue([process]);
  const { container } = mount(source, { singleField: process.field });
  const trigger = () => element<HTMLButtonElement>(container, 'button[role="combobox"]');
  await waitFor(() => expect(trigger().textContent).toContain("Development"));
  const clear = [...container.querySelectorAll("button")].find(
    (button) => button.textContent === "Clear",
  );
  expect(clear === undefined || clear.disabled).toBe(true);
  expect(buttonByText(container, "Save").disabled).toBe(true);

  await selectOption(trigger(), "Testing");
  click(buttonByText(container, "Save"));
  await waitFor(() =>
    expect(container.querySelector('[role="status"]')?.textContent).toContain("Saved Status"),
  );
  expect(source.editRequirementField).toHaveBeenCalledExactlyOnceWith(target, {
    field: "process",
    expected: "开发",
    value: "测试",
    format: "text",
  });
});

it("数值选项展示人类可读标签，切换后按数字而非字符串核对和写入", async () => {
  const source = makeSource();
  const code = field({
    field: "customTier",
    label: "Support tier",
    type: "number",
    value: 10,
    options: [
      { value: "10", label: "Standard" },
      { value: "20", label: "Premium" },
    ],
  });
  vi.mocked(source.readRequirementEditFields).mockResolvedValue([code]);
  const { container } = mount(source);
  const row = () => buttonByLabel(container, "Edit Support tier");
  await waitFor(() => expect(row().textContent).toContain("Standard"));
  const search = element<HTMLInputElement>(container, 'input[placeholder="Find a field"]');
  setInputValue(search, "  support TIER  ");
  expect(row().closest("details")?.open).toBe(true);
  click(row());
  const trigger = element<HTMLButtonElement>(container, 'button[role="combobox"]');
  expect(trigger.textContent).toContain("Standard");
  await selectOption(trigger, "Premium");
  click(buttonByText(container, "Save"));
  await waitFor(() => expect(document.activeElement).toBe(row()));
  expect(source.editRequirementField).toHaveBeenCalledExactlyOnceWith(target, {
    field: code.field,
    expected: 10,
    value: "20",
    format: "json",
  });
});

it("可选责任人清空后可重新选择，写入新的目录账号而不是显示工号", async () => {
  const source = makeSource();
  const existing = field({ field: "owner", label: "Owner", value: "s22222222" });
  vi.mocked(source.readRequirementEditFields).mockResolvedValue([existing]);
  const { container } = mount(source, { singleField: existing.field });
  const picker = () => buttonByLabel(container, "Owner");
  await waitFor(() => expect(picker().textContent).toContain("22222222"));
  click(buttonByLabel(container, "Clear selected people"));
  expect(picker().textContent).toContain("Select people");
  expect(container.querySelector('[aria-label="Clear selected people"]')).toBeNull();
  click(picker());
  await waitFor(() => expect(optionByText("Li Si").textContent).toContain("87654321"));
  click(optionByText("Li Si"));
  expect(picker().textContent).toContain("Li Si");
  click(buttonByText(container, "Save"));
  await waitFor(() =>
    expect(container.querySelector('[role="status"]')?.textContent).toContain("Saved Owner"),
  );
  expect(source.editRequirementField).toHaveBeenCalledExactlyOnceWith(target, {
    field: existing.field,
    expected: existing.value,
    value: "s87654321",
    format: "text",
  });
});

it("可选日期先清空再填入时不沿用已经丢弃的旧时区或时间，仍核对原值", async () => {
  const source = makeSource();
  const date = field({
    field: "expectedImplementationDate",
    label: "Delivery date",
    type: "date",
    value: "2026-12-01T18:30:00+08:00",
  });
  vi.mocked(source.readRequirementEditFields).mockResolvedValue([date]);
  const { container } = mount(source, { singleField: date.field });
  await waitFor(() => expect(input(container).value).toBe("2026-12-01"));
  click(buttonByText(container, "Clear"));
  expect(input(container).value).toBe("");
  expect(buttonByText(container, "Clear").disabled).toBe(true);
  setInputValue(input(container), "2026-12-09");
  click(buttonByText(container, "Save"));
  await waitFor(() =>
    expect(container.querySelector('[role="status"]')?.textContent).toContain(
      "Saved Delivery date",
    ),
  );
  expect(source.editRequirementField).toHaveBeenCalledExactlyOnceWith(target, {
    field: date.field,
    expected: date.value,
    value: "2026-12-09",
    format: "text",
  });
});

it("切换 PI 回读后只接受新版迭代，旧迭代仍作为写入核对条件", async () => {
  const source = makeSource();
  const pi = field({
    field: "pi",
    label: "PI",
    value: "spring",
    options: [
      { value: "spring", label: "Spring" },
      { value: "summer", label: "Summer" },
    ],
  });
  const iteration = field({
    field: "iterateId",
    label: "Iteration",
    value: "sprint-1",
    required: true,
  });
  let changed = false;
  vi.mocked(source.readRequirementEditFields).mockImplementation(async () => [
    { ...pi, value: changed ? "summer" : "spring" },
    {
      ...iteration,
      options: changed
        ? [{ value: "sprint-2", label: "Summer sprint" }]
        : [{ value: "sprint-1", label: "Spring sprint" }],
    },
  ]);
  vi.mocked(source.editRequirementField).mockImplementation(async (_target, edit) => {
    if (edit.field === "pi") changed = true;
    return confirmed();
  });
  const { container } = mount(source);
  await waitFor(() => expect(buttonByLabel(container, "Edit PI").textContent).toContain("Spring"));
  click(buttonByLabel(container, "Edit PI"));
  click(buttonByLabel(container, "PI"));
  click(optionByText("Summer"));
  click(buttonByText(container, "Save"));
  await waitFor(() => expect(buttonByLabel(container, "Edit PI").textContent).toContain("Summer"));
  expect(source.editRequirementField).toHaveBeenNthCalledWith(1, target, {
    field: "pi",
    expected: "spring",
    value: "summer",
    format: "text",
  });

  click(buttonByLabel(container, "Edit Iteration"));
  expect(container.textContent).toContain("Select an iteration available for the current PI.");
  expect(buttonByText(container, "Save").disabled).toBe(true);
  submit(container);
  expect(source.editRequirementField).toHaveBeenCalledTimes(1);
  click(buttonByLabel(container, "Iteration"));
  expect(document.body.textContent).not.toContain("Spring sprint");
  click(optionByText("Summer sprint"));
  expect(buttonByLabel(container, "Iteration").textContent).toContain("Summer sprint");
  click(buttonByText(container, "Save"));
  await waitFor(() =>
    expect(container.querySelector('[role="status"]')?.textContent).toContain("Saved Iteration"),
  );
  expect(source.editRequirementField).toHaveBeenNthCalledWith(2, target, {
    field: "iterateId",
    expected: "sprint-1",
    value: "sprint-2",
    format: "text",
  });
});

it("从描述返回字段时保存草稿并恢复行焦点，重开可放弃 HTML 草稿", async () => {
  const source = makeSource();
  vi.mocked(source.readRequirementEditFields).mockResolvedValue([
    field({ field: "description", value: "<p>First paragraph</p><div>Second paragraph</div>" }),
  ]);
  const { container } = mount(source);
  const row = () => buttonByLabel(container, "Edit Description");
  const editor = () =>
    element<HTMLElement>(container, '[role="textbox"][aria-label="Description"]');
  await waitFor(() => expect(row().textContent).toContain("First paragraph Second paragraph"));
  click(row());
  expect(document.activeElement).toBe(editor());
  act(() => {
    const editable = editor();
    editable.innerHTML = "<p>My draft</p>";
    editable.dispatchEvent(new Event("input", { bubbles: true }));
  });
  click(buttonByText(container, "Back to fields"));
  await waitFor(() => expect(document.activeElement).toBe(row()));
  expect(row().textContent).toContain("Draft");
  click(row());
  expect(editor().textContent).toBe("My draft");
  click(buttonByText(container, "Discard draft"));
  await waitFor(() => expect(document.activeElement).toBe(row()));
  expect(row().textContent).not.toContain("Draft");
  click(row());
  expect(editor().textContent).toContain("First paragraph");
  expect(editor().textContent).toContain("Second paragraph");
  expect(editor().textContent).not.toContain("My draft");
  expect(source.editRequirementField).not.toHaveBeenCalled();
});

it("展开的描述回读失败也能重试；对照只显示正文，写入仍保留 HTML", async () => {
  const source = makeSource();
  const description = field({ field: "description", value: "<p>Original text</p>" });
  const updated = { ...description, value: "<p>New <strong>remote</strong> text</p>" };
  vi.mocked(source.readRequirementEditFields)
    .mockResolvedValueOnce([description])
    .mockRejectedValueOnce(new Error("read-back interrupted"))
    .mockResolvedValue([updated]);
  vi.mocked(source.editRequirementField).mockResolvedValueOnce({
    ...confirmed(),
    status: "unconfirmed",
  });
  const { container } = mount(source);
  await waitFor(() =>
    expect(buttonByLabel(container, "Edit Description").textContent).toContain("Original text"),
  );
  click(buttonByLabel(container, "Edit Description"));
  const editor = element<HTMLElement>(container, '[role="textbox"][aria-label="Description"]');
  act(() => {
    editor.innerHTML = "<p>Draft <em>text</em></p>";
    editor.dispatchEvent(new Event("input", { bubbles: true }));
  });
  click(buttonByText(container, "Save"));
  await waitFor(() => expect(container.textContent).toContain("Could not load CloudDragon fields"));
  expect(comparison(container)).toEqual(["Awaiting read-back", "Draft text"]);
  click(buttonByText(container, "Reload current value"));
  await waitFor(() => expect(comparison(container)).toEqual(["New remote text", "Draft text"]));
  click(buttonByText(container, "Retry save"));
  await waitFor(() =>
    expect(document.activeElement).toBe(buttonByLabel(container, "Edit Description")),
  );
  expect(source.editRequirementField).toHaveBeenNthCalledWith(2, target, {
    field: description.field,
    expected: updated.value,
    value: "<p>Draft <em>text</em></p>",
    format: "text",
  });
});

it("重连后拒绝迟到写入，失败回读时保留草稿且禁止重发，读到新值才可保存", async () => {
  const first = makeSource();
  const next = makeSource();
  vi.mocked(first.readRequirementEditFields).mockResolvedValue([field()]);
  const staleWrite = Promise.withResolvers<AIReqRequirementEditReceipt>();
  vi.mocked(first.editRequirementField).mockReturnValueOnce(staleWrite.promise);
  vi.mocked(next.readRequirementEditFields)
    .mockRejectedValueOnce(new Error("connection interrupted"))
    .mockResolvedValue([field({ value: "Changed remotely" })]);
  const onReceipt = vi.fn();
  const { container, update } = mount(first, { singleField: "name", onReceipt });
  await waitFor(() => expect(input(container).value).toBe("Original"));
  setInputValue(input(container), "My draft");
  click(buttonByText(container, "Save"));
  expect(input(container).readOnly).toBe(true);
  submit(container);
  expect(first.editRequirementField).toHaveBeenCalledTimes(1);

  update(next);
  await waitFor(() =>
    expect(alert(container)?.textContent).toContain("Could not load CloudDragon fields"),
  );
  expect(container.querySelector("form")).toBeNull();
  await act(async () => staleWrite.reject(new Error("late socket closure")));
  expect(onReceipt).not.toHaveBeenCalled();
  expect(next.editRequirementField).not.toHaveBeenCalled();

  click(buttonByText(container, "Retry loading"));
  await waitFor(() => expect(comparison(container)).toEqual(["Changed remotely", "My draft"]));
  expect(input(container).readOnly).toBe(false);
  click(buttonByText(container, "Retry save"));
  await waitFor(() => expect(onReceipt).toHaveBeenCalledExactlyOnceWith(confirmed()));
  expect(next.editRequirementField).toHaveBeenCalledExactlyOnceWith(target, {
    field: "name",
    expected: "Changed remotely",
    value: "My draft",
    format: "text",
  });
});

it("刷新字段失败时草稿保持待回读，后续读到空的当前值才允许选择采用当前值", async () => {
  const source = makeSource();
  vi.mocked(source.readRequirementEditFields)
    .mockResolvedValueOnce([field()])
    .mockRejectedValueOnce(new Error("failed during read-back"))
    .mockResolvedValue([field({ value: null })]);
  vi.mocked(source.editRequirementField).mockResolvedValueOnce({
    ...confirmed(),
    status: "conflict",
  });
  const { container } = mount(source);
  await waitFor(() =>
    expect(buttonByLabel(container, "Edit Title").textContent).toContain("Original"),
  );
  click(buttonByLabel(container, "Edit Title"));
  setInputValue(input(container), "Draft not yet saved");
  click(buttonByText(container, "Save"));
  await waitFor(() => expect(container.textContent).toContain("Could not load CloudDragon fields"));
  expect(comparison(container)).toEqual(["Awaiting read-back", "Draft not yet saved"]);
  expect(container.querySelector('button[type="submit"]')).toBeNull();
  submit(container);
  expect(source.editRequirementField).toHaveBeenCalledTimes(1);

  click(buttonByText(container, "Reload current value"));
  await waitFor(() => expect(comparison(container)).toEqual(["—", "Draft not yet saved"]));
  click(buttonByText(container, "Use current value"));
  await waitFor(() => expect(document.activeElement).toBe(buttonByLabel(container, "Edit Title")));
  click(buttonByLabel(container, "Edit Title"));
  expect(input(container).value).toBe("");
  expect(buttonByText(container, "Save").disabled).toBe(true);
  expect(source.editRequirementField).toHaveBeenCalledTimes(1);
});

it("同一字段另一入口提交更新后，旧表单不能再发送已被覆盖的草稿", async () => {
  installDomStubs();
  const source = makeSource();
  let current = "Original";
  vi.mocked(source.readRequirementEditFields).mockImplementation(async () => [
    field({ value: current }),
  ]);
  vi.mocked(source.editRequirementField).mockImplementation(async (_target, edit) => {
    current = edit.value;
    return confirmed();
  });
  const onReceipt = vi.fn();
  const { container } = render(
    <Providers source={source} withAIReq={false}>
      <section aria-label="Details">
        <AIReqIRFieldEditor target={target} zh={false} singleField="name" onReceipt={onReceipt} />
      </section>
      <section aria-label="Table">
        <AIReqIRFieldEditor target={target} zh={false} />
      </section>
    </Providers>,
  );
  const details = element(container, 'section[aria-label="Details"]');
  const table = element(container, 'section[aria-label="Table"]');
  await waitFor(() => expect(input(details).value).toBe("Original"));
  setInputValue(input(details), "Stale draft");
  click(buttonByLabel(table, "Edit Title"));
  expect(input(table).value).toBe("Stale draft");
  setInputValue(input(table), "Replacement draft");
  click(buttonByText(table, "Save"));
  await waitFor(() =>
    expect(buttonByLabel(table, "Edit Title").textContent).toContain("Replacement draft"),
  );
  click(buttonByText(details, "Save"));
  expect(onReceipt).not.toHaveBeenCalled();
  expect(source.editRequirementField).toHaveBeenCalledExactlyOnceWith(target, {
    field: "name",
    expected: "Original",
    value: "Replacement draft",
    format: "text",
  });
});

it.each(["success", "failure"] as const)(
  "同 IR 编号的项目切换后忽略旧字段读取的 %s 回执，并保留只读提示",
  async (result) => {
    const source = makeSource();
    const other = { ...target, projectId: "project-b" };
    const pending = Promise.withResolvers<AIReqEditableRequirementField[]>();
    vi.mocked(source.readRequirementEditFields).mockImplementation(({ projectId }) =>
      projectId === target.projectId ? pending.promise : Promise.resolve([]),
    );
    const onFieldsRead = vi.fn();
    const props = { singleField: "name", onFieldsRead };
    const { container, update } = mount(source, props);
    update(source, { ...props, target: other });
    await waitFor(() =>
      expect(container.querySelector('[role="status"]')?.textContent).toContain(
        "CloudDragon marks this field as read only.",
      ),
    );
    await act(async () => {
      if (result === "success") pending.resolve([field({ value: "Only project A can edit this" })]);
      else pending.reject(new Error("late read failed"));
    });
    expect(container.querySelector('[role="status"]')?.textContent).toContain("read only");
    expect(container.querySelector("form")).toBeNull();
    expect(alert(container)).toBeNull();
    expect(onFieldsRead).toHaveBeenCalledExactlyOnceWith([]);
    expect(source.editRequirementField).not.toHaveBeenCalled();
  },
);
