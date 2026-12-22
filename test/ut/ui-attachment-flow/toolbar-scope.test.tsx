// @vitest-environment jsdom
import { act, useState } from "react";
import { afterEach, expect, it, vi } from "bun:test";
import { BUILTIN_MODEL_PROVIDER_IDS } from "../../../packages/shared/src/index.js";
import { TID_CHAT_MODEL_SELECT_TRIGGER } from "../../../packages/shared/src/test-ids.js";
import type { WebModelSelectionView } from "../../../packages/services/src/index.js";
import {
  V4ComposerModelControls,
  type V4ComposerToolbarProps,
} from "../../../packages/ui/src/v4/composer/V4ComposerToolbar.js";
import { render } from "../support/render.js";
import { EditorProviders, makeEditorServices } from "../ui-editor/harness.js";

function required<T extends HTMLElement>(selector: string): T {
  const element = document.querySelector<T>(selector);
  if (!element) throw new Error(`Missing ${selector}`);
  return element;
}

const TEAM = BUILTIN_MODEL_PROVIDER_IDS.zaiTeamCodingPlan;
const catalog: WebModelSelectionView = {
  revision: 1,
  providers: [
    {
      providerId: TEAM,
      providerName: "Z.ai",
      config: {
        access: {
          type: "zhipu-account",
          accountType: "zai",
          mode: "team-coding-plan",
          entitled: true,
        },
      },
      models: [
        {
          modelId: "team-analysis",
          config: {
            properties: { inputFormat: { supportsImage: false } },
            optionSpecs: { reasoningLevel: { values: ["low", "high"] } },
          },
        },
      ],
    },
    {
      providerId: "acme",
      providerName: "Acme Lab",
      config: { access: { type: "api-key" } },
      models: [
        {
          modelId: "quick-review",
          config: {
            properties: { inputFormat: { supportsImage: false } },
            optionSpecs: { reasoningLevel: { values: [] } },
          },
        },
      ],
    },
  ],
};

afterEach(() => {
  vi.unstubAllGlobals();
});

it("drops the browsed provider on a target change and sends model intent with the selected team model as its source", () => {
  vi.stubGlobal("matchMedia", (media: string) => ({
    matches: media === "(max-width: 639px)",
    media,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
  }));
  const services = makeEditorServices();
  const selectModel = vi.fn<V4ComposerToolbarProps["onSelectModel"]>();
  const selectThought = vi.fn<V4ComposerToolbarProps["onSelectThought"]>();
  function Pane({ workspacePath }: { workspacePath: string }) {
    const [open, setOpen] = useState(false);
    return (
      <EditorProviders services={services}>
        <V4ComposerModelControls
          workspacePath={workspacePath}
          sessionId="same-id-on-two-hosts"
          draftConfig={{
            mode: "build",
            modelSelection: {
              providerId: TEAM,
              modelId: "team-analysis",
              options: { reasoningLevel: "low" },
            },
          }}
          modelSelectionView={catalog}
          modelSelectionState={{ status: "ready", view: catalog }}
          usage={null}
          disabled={false}
          activeConfigPicker={open ? "model" : null}
          onConfigPickerOpenChange={(_picker, requested) => setOpen(requested)}
          onSelectModel={selectModel}
          onSelectThought={selectThought}
          onSwitchMode={() => {}}
        />
      </EditorProviders>
    );
  }
  const view = render(<Pane workspacePath="/first-host" />);
  const modelTrigger = required(`[data-testid="${TID_CHAT_MODEL_SELECT_TRIGGER}"]`);
  act(() =>
    modelTrigger.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }),
    ),
  );
  const modelList = () => required("[data-composer-model-list]");
  const slider = () => required('[data-testid="composer-thought-slider"]');
  expect(modelList().textContent).toContain("team-analysis");
  expect(slider().getAttribute("aria-disabled")).toBe("false");
  const browseAcme = () => {
    act(() => required('[data-testid="composer-provider-trigger"]').click());
    act(() => required('[data-model-provider-key="registry-provider:acme"]').click());
  };
  browseAcme();
  expect(modelList().textContent).toContain("quick-review");
  expect(slider().getAttribute("aria-disabled")).toBe("true");
  expect(selectModel).not.toHaveBeenCalled();
  expect(selectThought).not.toHaveBeenCalled();

  view.rerender(<Pane workspacePath="/second-host" />);
  expect(modelList().textContent).toContain("team-analysis");
  expect(modelList().textContent).not.toContain("quick-review");
  expect(slider().getAttribute("aria-disabled")).toBe("false");
  browseAcme();
  act(() => required('[data-composer-model-list] [role="menuitemradio"]').click());
  expect(selectModel).toHaveBeenCalledExactlyOnceWith("acme", "quick-review", {
    provider: TEAM,
    model: "team-analysis",
  });
  expect(selectThought).not.toHaveBeenCalled();
});
