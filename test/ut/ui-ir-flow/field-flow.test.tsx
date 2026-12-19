// @vitest-environment jsdom
import { act } from "react";
import { afterEach, expect, it, vi } from "vitest";
import type {
  AIReqEditableRequirementField,
  AIReqRequirementEditReceipt,
} from "../../../packages/ui/src/aireq/contract.js";
import { AIReqIRFieldEditor } from "../../../packages/ui/src/aireq/proposals/AIReqIRFieldEditor.js";
import {
  buttonByLabel,
  buttonByText,
  click,
  flushAsync,
  makeDetails,
  makeEditableFields,
  makeSource,
  renderWith,
  setInputValue,
  waitFor,
} from "../ui-proposals/helpers.js";

const target = { projectId: "project-a", irId: "IR001" };
const isolated = { withAIReq: false, withSidePane: false };

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function getField(name: string): AIReqEditableRequirementField {
  const field = makeEditableFields().find(({ field }) => field === name);
  if (!field) throw new Error(`Missing fixture: ${name}`);
  return field;
}

async function openField(field: AIReqEditableRequirementField) {
  const source = makeSource();
  vi.mocked(source.readRequirementEditFields).mockResolvedValue([field]);
  const { container } = renderWith(
    source,
    <AIReqIRFieldEditor target={target} singleField={field.field} zh={false} />,
    isolated,
  );
  await waitFor(() => expect(container.querySelector("form")).not.toBeNull());
  return { source, container };
}

function option(text: string): HTMLElement {
  const match = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((element) =>
    element.textContent?.includes(text),
  );
  if (!match) throw new Error(`Missing option: ${text}`);
  return match;
}

it("关联责任人加入目录账号时原样保留云龙历史对象，单独移除历史对象不影响其他责任人", async () => {
  const field = getField("relatedOwner");
  const source = makeSource();
  vi.mocked(source.readRequirementEditFields).mockResolvedValue([field]);
  vi.mocked(source.editRequirementField).mockResolvedValueOnce({
    status: "unconfirmed",
    target,
    detail: makeDetails(),
  });
  const { container } = renderWith(
    source,
    <AIReqIRFieldEditor target={target} singleField={field.field} zh={false} />,
    isolated,
  );
  await waitFor(() => expect(container.querySelector("form")).not.toBeNull());
  const picker = buttonByLabel(container, field.label);
  click(picker);
  await waitFor(() => expect(option("Li Si")).toBeTruthy(), 100);
  click(option("Li Si"));
  click(picker);
  click(buttonByText(container, "Save"));
  await waitFor(() => expect(container.textContent).toContain("CloudDragon did not confirm"));
  expect(source.editRequirementField).toHaveBeenNthCalledWith(1, target, {
    field: field.field,
    value: '["s77777777",{"legacy":1},"s87654321"]',
    format: "json",
    expected: field.value,
  });
  await waitFor(() => expect(buttonByText(container, "Retry save")).toBeTruthy());
  click(picker);
  await waitFor(() => expect(option('{"legacy":1}')).toBeTruthy());
  click(option('{"legacy":1}'));
  click(picker);
  click(buttonByText(container, "Retry save"));
  await waitFor(() =>
    expect(source.editRequirementField).toHaveBeenNthCalledWith(2, target, {
      field: field.field,
      value: '["s77777777","s87654321"]',
      format: "json",
      expected: field.value,
    }),
  );
});

it("清空可选微服务提交空列表，而非 null 或单个服务", async () => {
  const field = getField("serviceName");
  const { source, container } = await openField(field);
  const picker = buttonByLabel(container, field.label);
  click(picker);
  click(option("服务B"));
  expect(picker.textContent).toContain("服务A, 服务B");
  click(picker);
  click(buttonByText(container, "Clear"));
  expect(picker.textContent).toContain("Select");
  click(buttonByText(container, "Save"));
  expect(source.editRequirementField).toHaveBeenCalledWith(target, {
    field: field.field,
    value: "[]",
    format: "json",
    expected: ["svc-a"],
  });
  await flushAsync();
});

it("微服务含旧版对象时仅通过 JSON 修正，拒绝非法值并保留对象", async () => {
  const legacy = { id: "old-service", region: "east" };
  const field = { ...getField("serviceName"), value: [legacy, "svc-a"] };
  const { source, container } = await openField(field);
  const input = container.querySelector("textarea")!;
  setInputValue(input, "[broken");
  click(buttonByText(container, "Save"));
  expect(container.querySelector('[role="alert"]')?.textContent).toContain("Enter valid JSON");
  expect(source.editRequirementField).not.toHaveBeenCalled();
  const replacement = JSON.stringify([legacy, "svc-b"]);
  setInputValue(input, replacement);
  click(buttonByText(container, "Save"));
  expect(source.editRequirementField).toHaveBeenCalledWith(target, {
    field: field.field,
    value: replacement,
    format: "json",
    expected: field.value,
  });
  await flushAsync();
});

it("原迭代不属于当前 PI 时必须选有效迭代，提交仍核对原迭代 ID", async () => {
  const field = { ...getField("iterateId"), value: "retired-iteration", required: true };
  const { source, container } = await openField(field);
  expect(container.textContent).toContain("Select an iteration available for the current PI.");
  expect(buttonByText(container, "Save").disabled).toBe(true);
  click(buttonByLabel(container, field.label));
  click(option("迭代1"));
  expect(container.textContent).not.toContain("Select an iteration available for the current PI.");
  click(buttonByText(container, "Save"));
  expect(source.editRequirementField).toHaveBeenCalledWith(target, {
    field: field.field,
    value: "it-1",
    format: "text",
    expected: "retired-iteration",
  });
  await flushAsync();
});

it("JSON 输入失效后切回文本保留用户输入，不将无法解析的草稿丢弃或静默存成 null", async () => {
  const field = { ...getField("customNote"), value: "original note" };
  const { source, container } = await openField(field);
  click(container.querySelector("summary"));
  const format = buttonByText(container, "JSON");
  click(format);
  const json = container.querySelector("textarea")!;
  setInputValue(json, "[quoted text");
  click(buttonByText(container, "Save"));
  expect(container.querySelector('[role="alert"]')?.textContent).toContain("Enter valid JSON");
  expect(source.editRequirementField).not.toHaveBeenCalled();
  click(format);
  expect(container.querySelector<HTMLInputElement>("form input")?.value).toBe("[quoted text");
  expect(container.querySelector('[role="alert"]')).toBeNull();
  click(buttonByText(container, "Save"));
  expect(source.editRequirementField).toHaveBeenCalledWith(target, {
    field: field.field,
    value: "[quoted text",
    format: "text",
    expected: "original note",
  });
  await flushAsync();
});

it("切换 IR 不采纳迟到写入回执；返回后对照最新云龙值再提交保留草稿", async () => {
  const source = makeSource();
  const other = { ...target, irId: "IR002" };
  const field = getField("name");
  let current = "First requirement";
  vi.mocked(source.readRequirementEditFields).mockImplementation(async ({ irId }) => [
    {
      ...field,
      value: irId === target.irId ? current : "Other requirement",
    },
  ]);
  const delayed = Promise.withResolvers<AIReqRequirementEditReceipt>();
  vi.mocked(source.editRequirementField).mockReturnValueOnce(delayed.promise);
  const receipt = vi.fn();
  const editor = (selection: typeof target) => (
    <AIReqIRFieldEditor target={selection} singleField="name" zh={false} onReceipt={receipt} />
  );
  const { container, rerender } = renderWith(source, editor(target), isolated);
  const input = () => container.querySelector<HTMLInputElement>("form input")!;
  await waitFor(() => expect(input()?.value).toBe("First requirement"));
  setInputValue(input(), "My updated title");
  click(buttonByText(container, "Save"));
  expect(input().readOnly).toBe(true);

  rerender(editor(other));
  await waitFor(() => expect(input()?.value).toBe("Other requirement"));
  current = "Updated by someone else";
  await act(async () => delayed.resolve({ status: "unconfirmed", target, detail: makeDetails() }));
  expect(receipt).not.toHaveBeenCalled();
  expect(input().value).toBe("Other requirement");
  expect(input().readOnly).toBe(false);

  rerender(editor(target));
  await waitFor(() => expect(input()?.value).toBe("My updated title"));
  const comparison = container.querySelector('[aria-label="Compare CloudDragon and draft"]');
  expect(comparison?.textContent).toContain("Updated by someone else");
  expect(comparison?.textContent).toContain("My updated title");
  click(buttonByText(container, "Retry save"));
  expect(source.editRequirementField).toHaveBeenNthCalledWith(2, target, {
    field: "name",
    format: "text",
    value: "My updated title",
    expected: current,
  });
  await flushAsync();
});
