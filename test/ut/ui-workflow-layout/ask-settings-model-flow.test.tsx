// @vitest-environment jsdom
import { act } from "react";
import { expect, it, vi } from "bun:test";
import type { WebModelSelectionView } from "../../../packages/services/src/index.js";
import {
  TID_CHAT_THOUGHT_LEVEL_SELECT_ITEM,
  TID_CHAT_THOUGHT_LEVEL_SELECT_TRIGGER,
  testId,
} from "../../../packages/shared/src/test-ids.js";
import { WorkflowAskSettings } from "../../../packages/ui/src/components/workflow-timeline/WorkflowAskSettingsLines.js";
import { ServiceProvider } from "../../../packages/ui/src/hooks/useServices.js";
import { click, intl, keyDown } from "../ui-workflow-views/fixtures.js";
import { render } from "../support/render.js";

const catalog: WebModelSelectionView = {
  revision: 1,
  providers: [
    {
      providerId: "acme",
      providerName: "Acme Lab",
      config: { access: { type: "api-key" } },
      models: [
        {
          modelId: "analysis-v1",
          config: {
            properties: { inputFormat: { supportsImage: false } },
            optionSpecs: { reasoningLevel: { values: ["low", "high"] } },
          },
        },
      ],
    },
  ],
};

function mount(input: unknown, getView: () => Promise<WebModelSelectionView>) {
  const onBlockedChange = vi.fn();
  const onContentChange = vi.fn();
  const services = { modelSelectionService: { getView } } as never;
  const node = (disabled: boolean) =>
    intl(
      <ServiceProvider services={services}>
        <WorkflowAskSettings
          adjustable={{ subagentModel: true, defaultConcurrency: 5 }}
          disabled={disabled}
          input={input}
          onBlockedChange={onBlockedChange}
          onContentChange={onContentChange}
          scope={{
            workspacePath: "/fixture/ask",
            sessionModel: { providerId: "acme", modelId: "session-v1" },
          }}
        />
      </ServiceProvider>,
    );
  const view = render(node(false));
  const el = <T extends HTMLElement = HTMLElement>(id: string) =>
    view.container.querySelector<T>(`[data-testid="${id}"]`);
  return {
    ...view,
    el,
    onBlockedChange,
    onContentChange,
    setDisabled: (disabled: boolean) => view.rerender(node(disabled)),
  };
}

const modelTrigger = "workflow-permission-settings-model-trigger";
const modelLine = "workflow-permission-settings-model";

function chooseModel(trigger: HTMLButtonElement, name: RegExp) {
  keyDown(trigger, "ArrowDown");
  let item = [...document.querySelectorAll('[role="menuitemradio"]')].find((el) =>
    name.test(el.textContent ?? ""),
  );
  if (item === undefined) {
    keyDown(
      document.querySelector('[data-model-provider-key="registry-provider:acme"]')!,
      "ArrowRight",
    );
    item = [...document.querySelectorAll('[role="menuitemradio"]')].find((el) =>
      name.test(el.textContent ?? ""),
    );
  }
  if (item === undefined) throw new Error(`未找到菜单模型 ${name}`);
  click(item);
}

it("目录加载好才确认旧模型不可用；选可用模型解除阻塞，调档和复位准确更新 Allow 内容", async () => {
  const oldScrollIntoView = Object.getOwnPropertyDescriptor(
    HTMLElement.prototype,
    "scrollIntoView",
  );
  if (oldScrollIntoView === undefined) {
    Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
      configurable: true,
      value: vi.fn(),
    });
  }
  const pending = Promise.withResolvers<WebModelSelectionView>();
  const view = mount(
    { subagent_model: "retired/legacy$high", model_bindings: { review: "author/pinned" } },
    () => pending.promise,
  );
  try {
    const trigger = view.el<HTMLButtonElement>(modelTrigger)!;
    expect(trigger.disabled).toBe(true);
    expect(view.onBlockedChange).toHaveBeenLastCalledWith(false);
    expect(view.onContentChange).not.toHaveBeenCalled();
    await act(async () => pending.resolve(catalog));
    expect(trigger.disabled).toBe(false);
    expect(view.el(modelLine)?.textContent).toContain("子代理默认运行在");
    expect(view.el("workflow-permission-settings-model-unavailable")?.textContent).toBe("不可用");
    expect(view.onBlockedChange).toHaveBeenLastCalledWith(true);
    expect(view.el(TID_CHAT_THOUGHT_LEVEL_SELECT_TRIGGER)).toBeNull();

    chooseModel(trigger, /analysis-v1/);
    expect(view.onBlockedChange).toHaveBeenLastCalledWith(false);
    expect(view.onContentChange).toHaveBeenLastCalledWith({
      subagent_model: "acme/analysis-v1$high",
    });
    expect(view.el(modelLine)?.getAttribute("data-changed")).toBe("true");
    expect(view.el("workflow-permission-settings-model-was")?.textContent).toContain("legacy");
    expect(view.el("workflow-permission-settings-model-unavailable")).toBeNull();

    const thought = view.el<HTMLButtonElement>(TID_CHAT_THOUGHT_LEVEL_SELECT_TRIGGER)!;
    keyDown(thought, "ArrowDown");
    click(
      document.querySelector(
        `[data-testid="${testId(TID_CHAT_THOUGHT_LEVEL_SELECT_ITEM, "low")}"]`,
      )!,
    );
    expect(view.onContentChange).toHaveBeenLastCalledWith({
      subagent_model: "acme/analysis-v1$low",
    });
    view.onContentChange.mockClear();
    keyDown(thought, "ArrowDown");
    click(
      document.querySelector(
        `[data-testid="${testId(TID_CHAT_THOUGHT_LEVEL_SELECT_ITEM, "low")}"]`,
      )!,
    );
    expect(view.onContentChange).not.toHaveBeenCalled();

    keyDown(thought, "ArrowDown");
    expect(thought.getAttribute("aria-expanded")).toBe("true");
    view.setDisabled(true);
    expect(thought.disabled).toBe(true);
    expect(thought.getAttribute("aria-expanded")).toBe("false");
    expect(view.el<HTMLButtonElement>("workflow-permission-settings-model-reset")?.disabled).toBe(
      true,
    );
    view.setDisabled(false);

    chooseModel(trigger, /session-v1/);
    expect(view.onContentChange).toHaveBeenLastCalledWith({ subagent_model: null });
    expect(view.el(modelTrigger)?.getAttribute("aria-label")).toContain("Acme Lab/session-v1");
    expect(view.el(TID_CHAT_THOUGHT_LEVEL_SELECT_TRIGGER)).toBeNull();
    click(view.el("workflow-permission-settings-model-reset")!);
    expect(view.onContentChange).toHaveBeenLastCalledWith(undefined);
    expect(view.onBlockedChange).toHaveBeenLastCalledWith(true);
    expect(view.el(modelLine)?.hasAttribute("data-changed")).toBe(false);
  } finally {
    view.unmount();
    if (oldScrollIntoView === undefined)
      Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
  }
});

it("空目录时描述脚本默认沿用会话；目录读取失败时保留显式模型及规范串，而非暗中改选", async () => {
  const empty = mount({ model_bindings: { review: "author/pinned" } }, async () => ({
    revision: 0,
    providers: [],
  }));
  const failed = mount({ subagent_model: "acme/analysis-v1$low" }, async () => {
    throw new Error("catalog unavailable");
  });
  await act(async () => {});
  expect(empty.el(modelLine)?.textContent).toContain("子代理默认沿用会话模型");
  expect(empty.el(modelLine)?.textContent).toContain("当前 agent 没有模型目录");
  expect(empty.el(modelTrigger)).toBeNull();
  const failedLine = failed.el(modelLine)!;
  expect(failedLine.textContent).toContain("子代理运行在 analysis-v1");
  expect(failedLine.textContent).toContain("模型目录读取失败");
  expect(failedLine.querySelector("[title]")?.getAttribute("title")).toContain(
    "acme/analysis-v1$low",
  );
  expect(failed.el(modelTrigger)).toBeNull();
  expect(failed.onBlockedChange).toHaveBeenLastCalledWith(false);
  expect(failed.onContentChange).not.toHaveBeenCalled();
});
