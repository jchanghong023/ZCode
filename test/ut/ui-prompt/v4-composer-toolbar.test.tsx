// @vitest-environment jsdom
import { act, useState } from "react";
import { beforeEach, expect, it, vi } from "bun:test";
import type { WebModelSelectionView } from "../../../packages/services/src/index.js";
import { BUILTIN_MODEL_PROVIDER_IDS } from "@zcode/shared";
import { TID_CHAT_MODEL_SELECT_TRIGGER, TID_V4_COMPOSER_INPUT } from "@zcode/shared/test-ids";
import { TooltipProvider } from "../../../packages/ui/src/components/ui/tooltip.js";
import { ZCodeIntlProvider } from "../../../packages/ui/src/i18n/IntlProvider.js";
import {
  V4ComposerModelControls,
  type V4ComposerToolbarProps,
} from "../../../packages/ui/src/v4/composer/V4ComposerToolbar.js";
import { render } from "../support/render.js";

vi.mock("@/hooks/useSettingService.js", () => ({ useSettings: () => ({ settings: null }) }));

const catalog: WebModelSelectionView = {
  revision: 7,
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
        {
          modelId: "quick-v2",
          config: {
            properties: { inputFormat: { supportsImage: true } },
            optionSpecs: { reasoningLevel: { values: [] } },
          },
        },
      ],
    },
  ],
};

const config: V4ComposerToolbarProps["draftConfig"] = {
  modelSelection: {
    providerId: "acme",
    modelId: "analysis-v1",
    options: { reasoningLevel: "low" },
  },
  mode: "build",
};

function mount(overrides: Partial<V4ComposerToolbarProps> = {}) {
  const props: V4ComposerToolbarProps = {
    workspacePath: "/workspace",
    sessionId: null,
    usage: null,
    draftMode: overrides.sessionId == null,
    modelSelectionView: catalog,
    modelSelectionState: { status: "ready", view: catalog },
    disabled: false,
    activeConfigPicker: null,
    onConfigPickerOpenChange: vi.fn(),
    onSelectModel: vi.fn(),
    onSelectThought: vi.fn(),
    onSwitchMode: vi.fn(),
    ...overrides,
  };
  function Toolbar({ overrides: next }: { overrides?: Partial<V4ComposerToolbarProps> }) {
    const [open, setOpen] = useState(false);
    return (
      <ZCodeIntlProvider>
        <TooltipProvider>
          <textarea data-testid={TID_V4_COMPOSER_INPUT} aria-label="编辑草稿" />
          <V4ComposerModelControls
            {...props}
            {...next}
            activeConfigPicker={open ? "model" : null}
            onConfigPickerOpenChange={(picker, requested) => {
              setOpen(requested);
              props.onConfigPickerOpenChange(picker, requested);
            }}
          />
        </TooltipProvider>
      </ZCodeIntlProvider>
    );
  }
  const view = render(<Toolbar />);
  return {
    ...view,
    props,
    update: (next: Partial<V4ComposerToolbarProps>) => view.rerender(<Toolbar overrides={next} />),
  };
}

function press(target: EventTarget, key: string, options: KeyboardEventInit = {}) {
  const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, key, ...options });
  act(() => {
    target.dispatchEvent(event);
  });
  return event;
}

function trigger(container: HTMLElement): HTMLButtonElement {
  const button = container.querySelector<HTMLButtonElement>(
    `[data-testid="${TID_CHAT_MODEL_SELECT_TRIGGER}"]`,
  );
  if (!button) throw new Error("model trigger is not rendered");
  return button;
}

function selectModel(name: string) {
  const row = [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].find(
    (candidate) => candidate.textContent?.includes(name),
  );
  if (!row) throw new Error(`model ${name} is not in the open menu`);
  act(() => {
    row.click();
  });
}

beforeEach(() => {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query === "(max-width: 639px)",
    media: query,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
  }));
});

it("opens the chooser with Ctrl+M and reports the clicked model with the current source selection", () => {
  const { container, props } = mount({ draftConfig: config });
  expect(trigger(container).textContent).toContain("analysis-v1");
  expect(press(window, "m", { ctrlKey: true, code: "KeyM" }).defaultPrevented).toBe(true);
  expect(trigger(container).getAttribute("aria-expanded")).toBe("true");
  expect(props.onConfigPickerOpenChange).toHaveBeenCalledWith("model", true);
  selectModel("quick-v2");
  expect(props.onSelectModel).toHaveBeenCalledExactlyOnceWith("acme", "quick-v2", {
    provider: "acme",
    model: "analysis-v1",
  });
  expect(trigger(container).getAttribute("aria-expanded")).toBe("true");
  expect(props.onSelectThought).not.toHaveBeenCalled();
});

it("starts empty without resurrecting stale aliases and selects without an existing source model", () => {
  const { container, props } = mount({
    draftConfig: { model: "quick-v2", provider: "acme", thought: "high" },
  });
  expect(trigger(container).textContent).toContain("选择模型");
  expect(trigger(container).textContent).not.toContain("quick-v2");
  press(trigger(container), "ArrowDown");
  selectModel("analysis-v1");
  expect(props.onSelectModel).toHaveBeenCalledExactlyOnceWith("acme", "analysis-v1", null);
});

it("the effort slider and Ctrl+T both target the current model; pending suppresses the shortcut", () => {
  const view = mount({ draftConfig: config });
  expect(press(window, "t", { ctrlKey: true, code: "KeyT" }).defaultPrevented).toBe(true);
  expect(view.props.onSelectThought).toHaveBeenCalledExactlyOnceWith("high", {
    provider: "acme",
    model: "analysis-v1",
  });
  press(trigger(view.container), "ArrowDown");
  const slider = document.querySelector<HTMLInputElement>(
    'input[type="range"][aria-label="思考强度"]',
  );
  if (!slider) throw new Error("effort slider not found");
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(slider, "1");
    slider.dispatchEvent(new Event("input", { bubbles: true }));
    slider.dispatchEvent(new KeyboardEvent("keyup", { key: "End", bubbles: true }));
  });
  expect(view.props.onSelectThought).toHaveBeenCalledTimes(2);
  expect(view.props.onSelectThought).toHaveBeenLastCalledWith("high", {
    provider: "acme",
    model: "analysis-v1",
  });
  view.update({ modelSelectionPending: true });
  expect(trigger(view.container).disabled).toBe(true);
  expect(press(window, "t", { ctrlKey: true, code: "KeyT" }).defaultPrevented).toBe(false);
  expect(view.props.onSelectThought).toHaveBeenCalledTimes(2);
});

it("disables an initial load but keeps the previous catalog usable during a refresh", () => {
  const view = mount({ draftConfig: config, modelSelectionState: { status: "loading" } });
  expect(trigger(view.container).disabled).toBe(true);
  view.update({ modelSelectionState: { status: "loading", catalog } });
  expect(trigger(view.container).disabled).toBe(false);
  press(trigger(view.container), "ArrowDown");
  expect(
    [...document.querySelectorAll('[role="menuitemradio"]')].map((item) => item.textContent),
  ).toEqual(["analysis-v1", expect.stringContaining("quick-v2")]);
});

it("renders no selector before the first catalog arrives when there is nowhere to manage models", () => {
  const { container, update } = mount({
    modelSelectionView: undefined,
    modelSelectionState: undefined,
  });
  expect(container.querySelector("button")).toBeNull();
  update({ modelSelectionView: catalog, modelSelectionState: { status: "ready", view: catalog } });
  expect(trigger(container).disabled).toBe(false);
  expect(trigger(container).textContent).toContain("选择模型");
});

it("does not show an empty-choice hint until the existing session configuration has resolved", () => {
  const view = mount({ sessionId: "existing-session" });
  expect(trigger(view.container).textContent?.trim()).toBe("");
  view.update({ draftConfig: { mode: "build" } });
  expect(trigger(view.container).textContent).toContain("选择模型");
  view.update({
    draftConfig: { ...config, modelSelection: { providerId: "retired", modelId: "<synthetic>" } },
  });
  const unavailable = trigger(view.container);
  expect(unavailable.textContent).toContain("选择模型");
  expect(unavailable.getAttribute("aria-label")).not.toContain("<synthetic>");
  press(unavailable, "ArrowDown");
  selectModel("quick-v2");
  expect(view.props.onSelectModel).toHaveBeenCalledExactlyOnceWith("acme", "quick-v2", {
    provider: "retired",
    model: "<synthetic>",
  });
});

it("ignores the effort hotkey for a fixed single level, without disabling model selection", () => {
  const fixed: WebModelSelectionView = {
    revision: 9,
    providers: catalog.providers.map((provider) => ({
      ...provider,
      models: provider.models.map((model) => ({
        ...model,
        config: { ...model.config, optionSpecs: { reasoningLevel: { values: ["low"] } } },
      })),
    })),
  };
  const { container, props } = mount({
    draftConfig: config,
    modelSelectionView: fixed,
    modelSelectionState: { status: "ready", view: fixed },
  });
  press(window, "t", { ctrlKey: true, code: "KeyT" });
  expect(props.onSelectThought).not.toHaveBeenCalled();
  press(trigger(container), "ArrowDown");
  expect(document.querySelector('input[type="range"]')).toBeNull();
  expect(document.querySelector('[data-testid="composer-thought-value"]')?.textContent).toBe("低");
  selectModel("quick-v2");
  expect(props.onSelectModel).toHaveBeenCalledOnce();
});

it("shows a supported API-key provider alongside account plans without allowing account identity changes", () => {
  const plans: WebModelSelectionView = {
    ...catalog,
    providers: [
      {
        providerId: BUILTIN_MODEL_PROVIDER_IDS.zaiIndividualCodingPlan,
        providerName: "Z.ai",
        config: {
          access: {
            type: "zhipu-account",
            accountType: "zai",
            mode: "individual-coding-plan",
            entitled: true,
          },
        },
        models: catalog.providers.flatMap((provider) => provider.models),
      },
      ...catalog.providers,
    ],
  };
  const { container, props } = mount({
    draftConfig: config,
    modelSelectionView: plans,
    modelSelectionState: { status: "ready", view: plans },
  });
  press(trigger(container), "ArrowDown");
  const provider = document.querySelector<HTMLElement>('[data-testid="composer-provider-trigger"]');
  if (!provider) throw new Error("provider page entry missing");
  act(() => {
    provider.click();
  });
  const providerOptions = [...document.querySelectorAll<HTMLElement>("[data-model-provider-key]")];
  expect(
    providerOptions.map((row) => [
      row.getAttribute("data-model-provider-key"),
      row.getAttribute("aria-disabled"),
    ]),
  ).toEqual([
    [`registry-provider:${BUILTIN_MODEL_PROVIDER_IDS.zaiIndividualCodingPlan}`, "true"],
    ["registry-provider:acme", null],
  ]);
  act(() => {
    providerOptions[0]?.click();
  });
  expect(props.onSelectModel).not.toHaveBeenCalled();
  expect(document.querySelector('[data-testid="composer-provider-back"]')).not.toBeNull();
});

it("offers a retry on catalog failure, then replaces it with the waiting and missing-target states", () => {
  const reload = vi.fn();
  const { container, update } = mount({
    modelSelectionState: { status: "error", error: new Error("catalog unavailable") },
    modelSelectionReload: reload,
  });
  const retry = [...container.querySelectorAll("button")].find(
    (button) => button.textContent === "模型加载失败，重试",
  );
  if (!retry) throw new Error("retry button missing");
  act(() => {
    retry.click();
  });
  expect(reload).toHaveBeenCalledTimes(1);
  update({ modelSelectionState: { status: "unavailable", reason: "remote-waiting" } });
  expect(container.textContent).toContain("等待远程模型");
  expect(retry.isConnected).toBe(false);
  update({ modelSelectionState: { status: "unavailable", reason: "missing-target" } });
  expect(container.textContent).toContain("暂无模型目标");
  expect(container.querySelector("button")).toBeNull();
});

it("opens model settings from a zero-model catalog and closes the chooser", () => {
  const onOpenModelSettings = vi.fn();
  const empty = { revision: 8, providers: [] } satisfies WebModelSelectionView;
  const { container, props } = mount({
    modelSelectionView: empty,
    modelSelectionState: { status: "ready", view: empty },
    onOpenModelSettings,
  });
  press(trigger(container), "ArrowDown");
  const provider = document.querySelector<HTMLElement>('[data-testid="composer-provider-trigger"]');
  if (!provider) throw new Error("provider page entry missing");
  act(() => {
    provider.click();
  });
  const manage = document.querySelector<HTMLElement>('[data-model-footer-action="manage-models"]');
  if (!manage) throw new Error("manage models action missing");
  act(() => {
    manage.click();
  });
  expect(onOpenModelSettings).toHaveBeenCalledTimes(1);
  expect(props.onConfigPickerOpenChange).toHaveBeenLastCalledWith("model", false);
  expect(trigger(container).getAttribute("aria-expanded")).toBe("false");
});
