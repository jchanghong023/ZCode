// @vitest-environment jsdom
import { act } from "react";
import { beforeEach, describe, expect, it, vi } from "bun:test";
import { USER_INSTRUCTIONS_MAX_BYTES } from "../../../packages/shared/src/index.js";
import { AIReqPersonalizationSettings } from "../../../packages/ui/src/aireq/settings/AIReqPersonalizationSettings.js";
import type { AIReqSettingsDraftActions } from "../../../packages/ui/src/aireq/contract.js";
import { render } from "../support/render.js";
import {
  Providers,
  buttonByLabel,
  click,
  deferred,
  flush,
  initEmployee,
  makeSource,
  openSelect,
  polyfillDom,
  selectOption,
  setControlValue,
} from "../ui-workbench/helpers.js";

polyfillDom();
beforeEach(() => initEmployee());

function setup() {
  const source = makeSource(undefined, {
    promptState: { saved: { requirements: "旧需求", solution: "旧方案" }, revision: 8 },
  });
  const onDraftActionsChange = vi.fn<(actions: AIReqSettingsDraftActions | null) => void>();
  const { container } = render(
    <Providers source={source}>
      <AIReqPersonalizationSettings onDraftActionsChange={onDraftActionsChange} />
    </Providers>,
  );
  const editor = container.querySelector<HTMLTextAreaElement>("textarea");
  const agent = container.querySelector<HTMLButtonElement>("[role='combobox']");
  if (!editor || !agent) throw new Error("Missing instructions editor");
  return { container, source, editor, agent, onDraftActionsChange };
}

describe("AIReqPersonalizationSettings draft boundaries", () => {
  it("accepts multibyte instructions at the exact byte limit and explains a one-byte overage", async () => {
    const { container, editor, source } = setup();
    const bytes = USER_INSTRUCTIONS_MAX_BYTES;
    const exact = "文".repeat(Math.floor(bytes / 3)) + "x".repeat(bytes % 3);
    setControlValue(editor, `${exact}x`);
    expect(editor.getAttribute("aria-invalid")).toBe("true");
    expect(container.querySelector("[role='alert']")?.textContent).toContain("超出 1 字节");
    expect(buttonByLabel(container, "保存").disabled).toBe(true);
    expect(source.prompts?.save).not.toHaveBeenCalled();
    setControlValue(editor, exact);
    expect(editor.getAttribute("aria-invalid")).toBe("false");
    const save = buttonByLabel(container, "保存");
    expect(save.disabled).toBe(false);
    await click(save);
    expect(source.prompts?.save).toHaveBeenCalledWith(
      { requirements: exact, solution: "旧方案" },
      8,
    );
    expect(container.textContent).toContain("追加指令已保存。");
  });

  it("freezes the submitted draft and rejects a second save while the first remains pending", async () => {
    const { container, editor, agent, source, onDraftActionsChange } = setup();
    const prompts = source.prompts!;
    const savePrompt = vi.mocked(prompts.save).getMockImplementation();
    if (!savePrompt) throw new Error("Missing save fixture");
    const response = deferred<void>();
    vi.mocked(prompts.save).mockImplementationOnce(async (values, revision) => {
      await response.promise;
      await savePrompt(values, revision);
    });
    setControlValue(editor, "编辑稿");
    const action = onDraftActionsChange.mock.lastCall?.[0];
    if (!action) throw new Error("Missing dirty draft action");
    await click(buttonByLabel(container, "保存"));
    expect(editor.readOnly).toBe(true);
    expect(agent.disabled).toBe(true);
    expect(buttonByLabel(container, "放弃全部草稿").disabled).toBe(true);
    await expect(action.save()).resolves.toBe(false);
    expect(prompts.save).toHaveBeenCalledTimes(1);
    await act(async () => response.resolve());
    expect(editor.readOnly).toBe(false);
    expect(agent.disabled).toBe(false);
    expect(editor.value).toBe("编辑稿");
    expect(container.textContent).toContain("追加指令已保存。");
  });

  it("keeps an intentional clear through a failed conflict reload and merges newer untouched instructions on retry", async () => {
    const { container, editor, agent, source } = setup();
    const conflict = Object.assign(new Error("追加指令版本已变化，请重新读取。"), {
      code: "BUSINESS_RULE_VIOLATION",
    });
    vi.mocked(source.prompts!.save).mockRejectedValueOnce(conflict);
    const reload = deferred<void>();
    vi.mocked(source.refreshIdentity!).mockReturnValueOnce(reload.promise);
    setControlValue(editor, "");
    await click(buttonByLabel(container, "保存"));
    expect(container.textContent).toContain("正在重读已保存指令…");
    expect(buttonByLabel(container, "重读已保存指令").disabled).toBe(true);
    expect(buttonByLabel(container, "放弃全部草稿").disabled).toBe(true);
    await act(async () => reload.reject(new Error("offline")));
    expect(container.textContent).toContain(
      "追加指令版本已变化，请重新读取。；重读失败：重新读取失败，请重试。",
    );
    expect(editor.value).toBe("");
    expect(buttonByLabel(container, "保存").disabled).toBe(true);

    source.promptState.saved = { requirements: "服务端需求", solution: "服务端方案" };
    source.promptState.revision = 12;
    await click(buttonByLabel(container, "重读已保存指令"));
    expect(editor.value).toBe("");
    openSelect(agent);
    await flush();
    selectOption(document.body, "方案 Agent");
    await flush();
    expect(editor.value).toBe("服务端方案");
    await click(buttonByLabel(container, "保存"));
    expect(source.prompts?.save).toHaveBeenLastCalledWith(
      { requirements: "", solution: "服务端方案" },
      12,
    );
    expect(container.textContent).toContain("追加指令已保存。");
  });
});
