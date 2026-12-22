// @vitest-environment jsdom
import { act } from "react";
import { afterEach, expect, it, vi } from "bun:test";
import { AIReqCreateRequirementDialog } from "../../../packages/ui/src/aireq/proposals/AIReqCreateRequirementDialog.js";
import type { AIReqWorkflowView } from "../../../packages/ui/src/aireq/contract.js";
import {
  buttonByText,
  click,
  flushAsync,
  keyDown,
  makeSource,
  renderWith,
  selectOption,
  setInputValue,
  waitFor,
} from "../ui-proposals/helpers.js";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("提交未收到回执时关闭重开仍可刷新核对；刷新失败保留输入且不会重新创建", async () => {
  const source = makeSource();
  vi.mocked(source.createRequirement).mockRejectedValueOnce(new Error("request disconnected"));
  const { container } = renderWith(
    source,
    <AIReqCreateRequirementDialog
      zh={false}
      projectId="project-a"
      domains={[{ id: "payments", name: "   " }]}
      disabled={false}
    />,
  );
  const trigger = buttonByText(container, "New IR");
  const titleInput = () =>
    document.querySelector<HTMLInputElement>('input[placeholder="Enter a title"]')!;
  await waitFor(() => expect(trigger.disabled).toBe(false));
  click(trigger);
  await selectOption(document.querySelector('[data-slot="select-trigger"]')!, "payments");
  setInputValue(titleInput(), "  Display charges by currency  ");
  click(buttonByText(document.body, "Confirm create"));
  await waitFor(() =>
    expect(document.querySelector('input[aria-invalid="true"]')).toBe(titleInput()),
  );
  expect(titleInput().readOnly).toBe(true);
  click(buttonByText(document.body, "Cancel"));
  await waitFor(() => expect(titleInput()).toBeNull());
  click(trigger);
  expect(titleInput().value).toBe("  Display charges by currency  ");
  expect(titleInput().readOnly).toBe(true);
  expect(document.querySelector('[data-slot="select-trigger"]')?.textContent).toContain("payments");

  const refresh = Promise.withResolvers<AIReqWorkflowView>();
  const refreshCalls = vi.mocked(source.refreshProjects);
  refreshCalls.mockClear();
  refreshCalls.mockReturnValueOnce(refresh.promise);
  click(buttonByText(document.body, "Refresh projects"));
  expect(buttonByText(document.body, "Submitting…").disabled).toBe(true);
  keyDown(titleInput(), { key: "Escape" });
  expect(document.querySelector('[role="dialog"]')).not.toBeNull();
  await act(async () => refresh.reject(new Error("project refresh disconnected")));
  await waitFor(() =>
    expect(document.body.textContent).toContain("Could not refresh projects. Try again."),
  );
  expect(titleInput().value).toBe("  Display charges by currency  ");
  expect(titleInput().readOnly).toBe(true);
  expect(source.createRequirement).toHaveBeenCalledTimes(1);
  expect(refreshCalls).toHaveBeenCalledTimes(1);

  click(buttonByText(document.body, "Refresh projects"));
  await flushAsync();
  expect(refreshCalls).toHaveBeenCalledTimes(2);
  expect(source.createRequirement).toHaveBeenCalledTimes(1);
  expect(buttonByText(document.body, "Abandon verification")).toBeTruthy();
  click(buttonByText(document.body, "Abandon verification"));
  click(buttonByText(document.body, "Confirm abandon"));
  expect(titleInput().readOnly).toBe(false);
  expect(source.createRequirement).toHaveBeenCalledTimes(1);
  click(buttonByText(document.body, "Confirm create"));
  await waitFor(() => expect(titleInput()).toBeNull());
  const [first, second] = vi.mocked(source.createRequirement).mock.calls;
  expect(second?.[0]).toMatchObject({
    projectId: "project-a",
    domainId: "payments",
    title: "Display charges by currency",
  });
  expect(second?.[0].operationId).not.toBe(first?.[0].operationId);
});

it("待核对回执只有内部 ID 时，即使目录刷新失败也不会再次发送创建", async () => {
  const source = makeSource();
  vi.mocked(source.createRequirement).mockResolvedValueOnce({ status: "pending", id: "cloud-902" });
  const refresh = vi.mocked(source.refreshProjects);
  refresh.mockRejectedValueOnce(new Error("catalog unavailable"));
  const { container } = renderWith(
    source,
    <AIReqCreateRequirementDialog
      zh={false}
      projectId="project-a"
      domains={[{ id: "reports", name: "Reporting" }]}
      disabled={false}
    />,
  );
  const trigger = buttonByText(container, "New IR");
  await waitFor(() => expect(trigger.disabled).toBe(false));
  click(trigger);
  await selectOption(document.querySelector('[data-slot="select-trigger"]')!, "Reporting");
  const title = document.querySelector<HTMLInputElement>('input[placeholder="Enter a title"]')!;
  setInputValue(title, "Release audit export");
  click(buttonByText(document.body, "Confirm create"));
  await waitFor(() =>
    expect(document.body.textContent).toContain(
      "The create result is pending and the list did not update",
    ),
  );
  expect(document.body.textContent).toContain("Internal ID: cloud-902");
  expect(title.readOnly).toBe(true);
  const refreshOnly = buttonByText(document.body, "Refresh projects");
  click(refreshOnly);
  await waitFor(() => {
    expect(document.body.textContent).toContain("The create result is pending.");
    expect(document.body.textContent).not.toContain("the list did not update");
  });
  expect(document.body.textContent).toContain("Internal ID: cloud-902");
  expect(source.createRequirement).toHaveBeenCalledTimes(1);
  expect(refresh).toHaveBeenCalledTimes(2);
  expect(title.readOnly).toBe(true);
});
