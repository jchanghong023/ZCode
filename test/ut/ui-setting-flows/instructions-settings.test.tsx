// @vitest-environment jsdom
import { act, useState } from "react";
import { beforeEach, expect, it, vi } from "bun:test";
import { USER_INSTRUCTIONS_MAX_BYTES } from "../../../packages/shared/src/index.js";
import { AIReqSettingsPage } from "../../../packages/ui/src/aireq/settings/AIReqSettingsPage.js";
import type { SettingsSectionId } from "../../../packages/ui/src/lib/settingsNavigation.js";
import { render } from "../support/render.js";
import { settle } from "../ui-preferences/harness.js";
import {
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
  withAIReq,
} from "../ui-workbench/helpers.js";

polyfillDom();
beforeEach(() => {
  initEmployee();
  window.history.replaceState(null, "", "/");
});

function query<T extends HTMLElement>(root: ParentNode, selector: string) {
  const node = root.querySelector<T>(selector);
  if (!node) throw new Error(`Missing ${selector}`);
  return node;
}

function dialog(text: string, role = "dialog") {
  const node = [...document.querySelectorAll<HTMLElement>(`[role='${role}']`)].find((candidate) =>
    candidate.textContent?.includes(text),
  );
  if (!node) throw new Error(`Missing dialog: ${text}`);
  return node;
}

function setup(
  source = makeSource(undefined, {
    promptState: { saved: { requirements: "原需求", solution: "原方案" }, revision: 4 },
  }),
  start: SettingsSectionId = "personalization",
) {
  const onClose = vi.fn();
  const onHelp = vi.fn();
  function Settings() {
    const [section, setSection] = useState(start);
    return (
      <AIReqSettingsPage
        active
        section={section}
        onSectionChange={setSection}
        onClose={onClose}
        onHelp={onHelp}
      />
    );
  }
  return { ...render(withAIReq(source, <Settings />)), source, onClose };
}

async function chooseAgent(trigger: HTMLElement, name: string) {
  openSelect(trigger);
  await flush();
  selectOption(document.body, name);
  await flush();
}

function unloadIsBlocked() {
  const event = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
}

it("locates each oversized Agent draft, blocks leaving with Save, and reverts all drafts only after confirmation", async () => {
  const { container, source, onClose } = setup();
  const editor = query<HTMLTextAreaElement>(container, "textarea");
  const picker = query<HTMLButtonElement>(container, "[role='combobox']");
  expect(unloadIsBlocked()).toBe(false);
  const requirements = "a".repeat(USER_INSTRUCTIONS_MAX_BYTES + 1);
  setControlValue(editor, requirements);
  await chooseAgent(picker, "方案 Agent");
  const solution = "b".repeat(USER_INSTRUCTIONS_MAX_BYTES + 2);
  setControlValue(editor, solution);
  expect(unloadIsBlocked()).toBe(true);

  await click(buttonByLabel(container, "AI 配置"));
  expect(document.body.textContent).not.toContain("保存更改？");
  const back = buttonByLabel(container, "返回工作区");
  act(() => back.focus());
  await click(back);
  const leave = dialog("保存更改？");
  expect(leave.querySelector("[role='alert']")?.textContent).toContain(
    "需求 Agent（超出 1 字节）、方案 Agent（超出 2 字节）",
  );
  expect(buttonByLabel(leave, "保存并离开").disabled).toBe(true);
  act(() => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
  await settle();
  expect(document.body.textContent).not.toContain("保存更改？");
  expect(document.activeElement).toBe(back);
  expect(editor.value).toBe(solution);
  expect(onClose).not.toHaveBeenCalled();

  const locate = buttonByLabel(container, "编辑超限指令");
  await click(locate);
  expect(document.activeElement).toBe(editor);
  expect(editor.value).toBe(requirements);
  act(() => locate.focus());
  await click(locate);
  expect(document.activeElement).toBe(editor);
  setControlValue(editor, "缩短后的需求指令");
  await click(locate);
  expect(document.activeElement).toBe(editor);
  expect(editor.value).toBe(solution);
  expect(container.querySelector("#agent-prompt-error")?.textContent).toBe("超出 2 字节");

  const discard = buttonByLabel(container, "放弃全部草稿");
  await click(discard);
  const confirm = dialog("放弃全部草稿？", "alertdialog");
  expect(confirm.textContent).toContain("需求 Agent、方案 Agent");
  await click(buttonByLabel(confirm, "继续编辑"));
  await settle();
  expect(editor.value).toBe(solution);
  await click(discard);
  await click(buttonByLabel(dialog("放弃全部草稿？", "alertdialog"), "放弃全部草稿"));
  await settle();
  expect(document.activeElement).toBe(picker);
  expect(editor.value).toBe("原方案");
  await chooseAgent(picker, "需求 Agent");
  expect(editor.value).toBe("原需求");
  expect(unloadIsBlocked()).toBe(false);
  expect(source.prompts?.save).not.toHaveBeenCalled();
  await click(back);
  expect(onClose).toHaveBeenCalledTimes(1);
});

it("保存回读包含他人的新方案时不保留旧方案为本地修改", async () => {
  const { container, source } = setup();
  const editor = query<HTMLTextAreaElement>(container, "textarea");
  const picker = query<HTMLButtonElement>(container, "[role='combobox']");
  vi.mocked(source.prompts!.save).mockImplementationOnce(async () => {
    source.promptState.saved = { requirements: "新需求", solution: "同事的新方案" };
    source.promptState.revision = 6;
  });
  setControlValue(editor, "新需求");
  await click(buttonByLabel(container, "保存"));
  expect(unloadIsBlocked()).toBe(false);
  await chooseAgent(picker, "方案 Agent");
  expect(editor.value).toBe("同事的新方案");
  await chooseAgent(picker, "需求 Agent");
  setControlValue(editor, "更新需求");
  await click(buttonByLabel(container, "保存"));
  expect(source.promptState.saved.solution).toBe("同事的新方案");
});

it("keeps the exit pending after a save conflict and resubmits only after rereading the new revision", async () => {
  const { container, source, onClose } = setup();
  const refresh = deferred<void>();
  vi.mocked(source.refreshIdentity!).mockReturnValueOnce(refresh.promise);
  const prompts = source.prompts!;
  vi.mocked(prompts.save).mockRejectedValueOnce(
    Object.assign(new Error("追加指令版本已变化，请重新读取。"), {
      code: "BUSINESS_RULE_VIOLATION",
    }),
  );
  const editor = query<HTMLTextAreaElement>(container, "textarea");
  setControlValue(editor, "未合并的需求指令");
  await click(buttonByLabel(container, "返回工作区"));
  const leave = dialog("保存更改？");
  await click(buttonByLabel(leave, "保存并离开"));
  expect(buttonByLabel(leave, "保存中…").disabled).toBe(true);
  expect(buttonByLabel(leave, "丢弃").disabled).toBe(true);
  expect(editor.readOnly).toBe(true);
  expect(container.querySelector("[role='status']")?.textContent).toContain("未保存：需求 Agent");
  expect(container.textContent).toContain("正在重读已保存指令…");
  expect(onClose).not.toHaveBeenCalled();
  source.promptState.saved = { requirements: "服务端的需求指令", solution: "服务端新方案" };
  source.promptState.revision = 6;
  await act(async () => refresh.resolve());
  expect(editor.value).toBe("未合并的需求指令");
  expect(container.textContent).toContain("已重读已保存内容；本次修改仍保留，请重试保存");
  expect(leave.querySelector("[role='alert']")?.textContent).toContain("保存失败");
  expect(onClose).not.toHaveBeenCalled();
  await click(buttonByLabel(leave, "保存并离开"));
  expect(prompts.save).toHaveBeenNthCalledWith(
    1,
    { requirements: "未合并的需求指令", solution: "原方案" },
    4,
  );
  expect(prompts.save).toHaveBeenNthCalledWith(
    2,
    { requirements: "未合并的需求指令", solution: "服务端新方案" },
    6,
  );
  expect(source.promptState.saved.solution).toBe("服务端新方案");
  expect(onClose).toHaveBeenCalledTimes(1);
  expect(document.body.textContent).not.toContain("保存更改？");
});

it("allows discarding an uncertain save instead of forcing a reload before leaving", async () => {
  const { container, source, onClose } = setup();
  const prompts = source.prompts!;
  vi.mocked(prompts.save).mockRejectedValueOnce(new Error("connection lost"));
  const editor = query<HTMLTextAreaElement>(container, "textarea");
  setControlValue(editor, "无法确认的修改");
  await click(buttonByLabel(container, "保存"));
  expect(container.textContent).toContain("保存失败：指令保存失败，请重试。");
  expect(editor.value).toBe("无法确认的修改");
  expect(buttonByLabel(container, "保存").disabled).toBe(true);
  expect(buttonByLabel(container, "重读已保存指令").disabled).toBe(false);
  expect(unloadIsBlocked()).toBe(true);
  await click(buttonByLabel(container, "返回工作区"));
  const leave = dialog("保存更改？");
  expect(buttonByLabel(leave, "保存并离开").disabled).toBe(true);
  await click(buttonByLabel(leave, "丢弃"));
  expect(onClose).toHaveBeenCalledTimes(1);
  expect(source.refreshIdentity).not.toHaveBeenCalled();
  expect(prompts.save).toHaveBeenCalledExactlyOnceWith(
    { requirements: "无法确认的修改", solution: "原方案" },
    4,
  );
  expect(editor.value).toBe("原需求");
  expect(unloadIsBlocked()).toBe(false);
});

it("opens a matching settings section without reusing the focus target from an earlier field search", async () => {
  const { container } = setup();
  const chooseResult = async (queryText: string, target: string) => {
    await click(buttonByLabel(container, "搜索设置"));
    const search = query<HTMLElement>(document.body, "[data-testid='settings-search-dialog']");
    setControlValue(query<HTMLInputElement>(search, "input"), queryText);
    await click(query(search, `[data-settings-search-result='${target}']`));
    await settle();
  };
  await chooseResult("追加指令", "aireq.instructions.prompt");
  expect(document.activeElement?.getAttribute("data-settings-search-id")).toBe(
    "aireq.instructions.prompt",
  );
  await chooseResult("外观", "appearance");
  expect(container.querySelector("h1")?.textContent).toBe("外观");
  await chooseResult("AI 配置", "personalization");
  expect(container.querySelector("h1")?.textContent).toBe("AI 配置");
  expect(document.activeElement?.getAttribute("data-settings-search-id")).not.toBe(
    "aireq.instructions.prompt",
  );
});

it("validates an invalid project path from the settings shortcut without opening a leave dialog", async () => {
  const { container, source, onClose } = setup(undefined, "projects");
  await flush();
  const project = [...container.querySelectorAll("article")].find((node) =>
    node.textContent?.includes("项目A"),
  );
  if (!project) throw new Error("Missing project settings");
  await click(buttonByLabel(project, "编辑配置"));
  const formDialog = dialog("编辑项目配置");
  const directory = query<HTMLInputElement>(formDialog, "#project-work-directory");
  setControlValue(directory, "relative/project");
  await act(async () =>
    window.dispatchEvent(
      new KeyboardEvent("keydown", { key: "s", ctrlKey: true, cancelable: true }),
    ),
  );
  expect(formDialog.textContent).toContain("请输入项目工作目录的绝对路径。");
  expect(document.activeElement).toBe(directory);
  expect(directory.value).toBe("relative/project");
  expect(document.body.textContent).not.toContain("保存更改？");
  expect(source.projects.saveRepository).not.toHaveBeenCalled();
  expect(onClose).not.toHaveBeenCalled();
});
