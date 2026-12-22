import { describe, expect, it } from "bun:test";
import { BUILTIN_MODEL_PROVIDER_IDS, type ZCodeConfigOption } from "@zcode/shared";
import {
  getConfigOptionEntryLabel,
  getModeOptionDescriptionMessageId,
  getModeOptionDisplayLabel,
  getModeOptionLabelMessageId,
  isHighPermissionModeValue,
  resolveModeOptionIcon,
} from "../../../packages/ui/src/chat-input-toolbar/display.js";
import { modeTriggerColor } from "../../../packages/ui/src/chat-input-toolbar/display-help.js";
import {
  getNextThoughtLevelValue,
  getThoughtLevelLabel,
  isNoThoughtLevel,
} from "../../../packages/ui/src/chat-input-toolbar/thoughtLevelOptions.js";
import { thoughtLevelLabelId } from "../../../packages/ui/src/chat-input-toolbar/thoughtLevelLabels.js";
import { resolveModelSelectTriggerDisplay } from "../../../packages/ui/src/chat-input-toolbar/modelSelection.js";
import { encodeCustomModelValue } from "../../../packages/ui/src/lib/zcodeCustomModelValue.js";
import {
  formatModelChangeLabel,
  formatProviderModelLabel,
  resolveV4ModelTriggerDisplay,
} from "../../../packages/ui/src/v4/composer/modelTriggerDisplay.js";
import { shouldIgnoreEscapeForStopGeneration } from "../../../packages/ui/src/v4/composer/escapeStop.js";
import { resolveV4ComposerConfigPickerState } from "../../../packages/ui/src/v4/composer/configPickerState.js";
import { resolveComposerAutoFocus } from "../../../packages/ui/src/v4/composer/composerAutoFocus.js";
import {
  getChatToolbarShortcutKey,
  getNextConfigSelectValue,
  resolveToolbarShortcutAction,
} from "../../../packages/ui/src/v4/composer/toolbarShortcuts.js";
import { resolveEffectiveShortcutBindings } from "../../../packages/ui/src/shortcuts/bindings.js";
import { projectTaskContextUsage } from "../../../packages/ui/src/chat-input-toolbar/contextUsage.js";
import { HandIcon, NotepadText, ShieldAlertIcon, ShieldCheckIcon } from "lucide-react";
import type { ModelSelectGroup } from "../../../packages/ui/src/ModelConfigSelect.js";

const intlById = {
  formatMessage: ({ id }: { id: string }) => `[${id}]`,
} as never;

function option(partial: Record<string, unknown>): ZCodeConfigOption {
  return partial as unknown as ZCodeConfigOption;
}

describe("thought level vocabulary", () => {
  it("maps aliases case/space-insensitively to shared label ids", () => {
    expect(thoughtLevelLabelId(" High ")).toBe("chat.toolbar.thoughtLevel.value.high");
    expect(thoughtLevelLabelId("extra-high")).toBe("chat.toolbar.thoughtLevel.value.xhigh");
    expect(thoughtLevelLabelId("extra_high")).toBe("chat.toolbar.thoughtLevel.value.xhigh");
    expect(thoughtLevelLabelId("no_think")).toBe("chat.toolbar.thoughtLevel.value.off");
    expect(thoughtLevelLabelId("default")).toBe("mode.default");
    expect(thoughtLevelLabelId("enabled")).toBe("chat.toolbar.thoughtLevel.value.on");
  });

  it("unknown and prototype-polluting values stay undefined", () => {
    expect(thoughtLevelLabelId("mega")).toBeUndefined();
    expect(thoughtLevelLabelId("constructor")).toBeUndefined();
    expect(thoughtLevelLabelId("toString")).toBeUndefined();
    expect(thoughtLevelLabelId("")).toBeUndefined();
  });

  it("isNoThoughtLevel recognizes the off family only", () => {
    expect(isNoThoughtLevel({ value: " OFF " })).toBe(true);
    expect(isNoThoughtLevel({ value: "nothink" })).toBe(true);
    expect(isNoThoughtLevel({ value: "low" })).toBe(false);
    expect(isNoThoughtLevel({ value: "default" })).toBe(false);
  });
});

describe("thought level cycling and labels", () => {
  const select = (currentValue: unknown, values: string[]) =>
    option({
      type: "select",
      category: "thought_level",
      currentValue,
      options: values.map((value) => ({ value, name: value })),
    });

  it("cycles in declared order, wraps, and unknown current restarts at first", () => {
    expect(getNextThoughtLevelValue(select("low", ["low", "high"]))).toBe("high");
    expect(getNextThoughtLevelValue(select("high", ["low", "high"]))).toBe("low");
    expect(getNextThoughtLevelValue(select("zzz", ["low", "high"]))).toBe("low");
  });

  it("needs a select with at least two options", () => {
    expect(getNextThoughtLevelValue(select("low", ["low"]))).toBeNull();
    expect(
      getNextThoughtLevelValue(
        option({
          type: "toggle",
          currentValue: "low",
          options: [{ value: "low" }, { value: "high" }],
        }),
      ),
    ).toBeNull();
    expect(getNextThoughtLevelValue(option({ type: "select", currentValue: "low" }))).toBeNull();
  });

  it("label prefers the shared vocabulary, falls back to the entry name", () => {
    const opt = select("high", ["high"]);
    expect(
      getThoughtLevelLabel(intlById, "glm", opt, { value: "high", name: "High!" } as never),
    ).toBe("[chat.toolbar.thoughtLevel.value.high]");
    expect(
      getThoughtLevelLabel(intlById, "glm", opt, { value: "mega", name: "Mega" } as never),
    ).toBe("Mega");
  });
});

describe("mode option display", () => {
  it("glm mode ids resolve through the label/description tables", () => {
    expect(getModeOptionLabelMessageId("glm", { value: "yolo" })).toBe("mode.label.glm.yolo");
    expect(getModeOptionDescriptionMessageId("glm", { value: "plan" })).toBe(
      "mode.description.glm.plan",
    );
    expect(getModeOptionLabelMessageId(undefined, { value: "yolo" })).toBeNull();
    expect(getModeOptionLabelMessageId("glm", { value: "unknown-mode" })).toBeNull();
    expect(getModeOptionDisplayLabel(intlById, "glm", { value: "plan", name: "Plan" })).toBe(
      "[mode.label.glm.plan]",
    );
    expect(getModeOptionDisplayLabel(intlById, undefined, { value: "plan", name: "Plan" })).toBe(
      "Plan",
    );
  });

  it("config entry label localizes only mode categories", () => {
    const entry = { value: "plan", name: "Plan" };
    expect(getConfigOptionEntryLabel(intlById, "glm", option({ category: "mode" }), entry)).toBe(
      "[mode.label.glm.plan]",
    );
    expect(
      getConfigOptionEntryLabel(intlById, "glm", option({ category: "thought_level" }), entry),
    ).toBe("Plan");
  });

  it("high-permission values include legacy and renamed full-access ids", () => {
    for (const value of ["yolo", "bypassPermissions", "full-access", "agent-full-access"]) {
      expect(isHighPermissionModeValue(value)).toBe(true);
    }
    for (const value of ["build", "plan", "guarded", "", 42, null, undefined]) {
      expect(isHighPermissionModeValue(value)).toBe(false);
    }
  });

  it("icons follow permission semantics", () => {
    expect(resolveModeOptionIcon("yolo")).toBe(ShieldAlertIcon);
    expect(resolveModeOptionIcon("agent-full-access")).toBe(ShieldAlertIcon);
    expect(resolveModeOptionIcon("plan")).toBe(NotepadText);
    expect(resolveModeOptionIcon("BUILD")).toBe(HandIcon);
    expect(resolveModeOptionIcon("guarded")).toBe(ShieldCheckIcon);
    expect(resolveModeOptionIcon("autoEdit")).toBe(ShieldCheckIcon);
    expect(resolveModeOptionIcon("something-else")).toBe(HandIcon);
    expect(resolveModeOptionIcon(undefined)).toBe(HandIcon);
  });

  it("trigger colors only for guarded/yolo", () => {
    expect(modeTriggerColor("guarded")).toContain("text-icon-blue");
    expect(modeTriggerColor("yolo")).toContain("text-warning");
    expect(modeTriggerColor("build")).toBeUndefined();
  });
});

describe("model select trigger display", () => {
  const groups = [
    { key: "g1", items: [{ value: "prov/model-1", name: "Model One" }] },
  ] as unknown as ModelSelectGroup[];

  it("found value passes through; synthetic is fully blank", () => {
    expect(resolveModelSelectTriggerDisplay("prov/model-1", groups, false)).toEqual({
      value: "prov/model-1",
      placeholder: undefined,
    });
    expect(resolveModelSelectTriggerDisplay("<synthetic>", [], true, "Manage")).toEqual({
      value: undefined,
      placeholder: undefined,
    });
  });

  it("custom model placeholder only when explicitly allowed", () => {
    const custom = encodeCustomModelValue("prov-x", "My Custom");
    expect(
      resolveModelSelectTriggerDisplay(custom, [], false, undefined, {
        allowUnavailableCustomModelPlaceholder: true,
      }),
    ).toEqual({ value: undefined, placeholder: "My Custom" });
    expect(resolveModelSelectTriggerDisplay(custom, [], false)).toEqual({
      value: undefined,
      placeholder: undefined,
    });
  });

  it("unavailable placeholder strips the provider prefix when allowed", () => {
    expect(
      resolveModelSelectTriggerDisplay("prov/Some Model", [], false, undefined, {
        allowUnavailableModelPlaceholder: true,
      }).placeholder,
    ).toBe("Some Model");
    expect(
      resolveModelSelectTriggerDisplay("prov/", [], false, undefined, {
        allowUnavailableModelPlaceholder: true,
      }).placeholder,
    ).toBe("prov/");
  });

  it("empty groups plus manage action shows the manage label", () => {
    expect(resolveModelSelectTriggerDisplay("", [], true, "Manage models")).toEqual({
      value: undefined,
      placeholder: "Manage models",
    });
    expect(
      resolveModelSelectTriggerDisplay("", [], false, "Manage models").placeholder,
    ).toBeUndefined();
  });
});

describe("v4 model trigger display", () => {
  const groups = [
    { key: "g", items: [{ value: "p/m", name: "Model M" }] },
  ] as unknown as ModelSelectGroup[];
  const intl = { formatMessage: ({ id }: { id: string }) => id } as never;

  it("builtin plan providers suppress the redundant provider name", () => {
    expect(
      formatProviderModelLabel(BUILTIN_MODEL_PROVIDER_IDS.zaiIndividualCodingPlan, "Z.ai", "GLM-5"),
    ).toBe("GLM-5");
    expect(formatProviderModelLabel("custom-prov", "Acme", "M1")).toBe("Acme/M1");
    expect(formatProviderModelLabel("custom-prov", "  ", "M1")).toBe("M1");
    expect(formatProviderModelLabel(undefined, undefined, "M1")).toBe("M1");
  });

  it("change label annotates builtin plan kinds from the provider id alone", () => {
    expect(
      formatModelChangeLabel(BUILTIN_MODEL_PROVIDER_IDS.zaiStartPlan, "Z.ai", "GLM-5", intl),
    ).toBe("GLM-5(settings.modelProvider.connectionMode.startPlan)");
    expect(
      formatModelChangeLabel(
        BUILTIN_MODEL_PROVIDER_IDS.bigmodelTeamCodingPlan,
        "BigModel",
        "M",
        intl,
      ),
    ).toBe("M(settings.modelProvider.connectionMode.teamPlan)");
    expect(
      formatModelChangeLabel(BUILTIN_MODEL_PROVIDER_IDS.zaiIndividualCodingPlan, "Z.ai", "M", intl),
    ).toBe("M(settings.modelProvider.connectionMode.codingPlan)");
    expect(formatModelChangeLabel("custom", "Acme", "M", intl)).toBe("Acme/M");
  });

  it("trigger display resolves found models and falls back cleanly", () => {
    expect(
      resolveV4ModelTriggerDisplay({
        modelGroups: groups,
        normalizedValue: "p/m",
        fallbackLabel: "Pick",
        providerId: "prov",
        providerName: "Acme",
      }),
    ).toEqual({ fullLabel: "Acme/Model M", modelLabel: "Model M" });
    expect(
      resolveV4ModelTriggerDisplay({
        modelGroups: groups,
        normalizedValue: "missing",
        fallbackLabel: "Pick a model",
        providerId: "prov",
      }),
    ).toEqual({ fullLabel: "Pick a model", modelLabel: "Pick a model" });
  });
});

describe("escape-stop guard", () => {
  function keyEvent(path: unknown[], defaultPrevented = false): KeyboardEvent {
    return {
      defaultPrevented,
      composedPath: () => path,
    } as unknown as KeyboardEvent;
  }

  it("already-handled events are ignored", () => {
    expect(shouldIgnoreEscapeForStopGeneration(keyEvent([], true))).toBe(true);
  });

  it("plain composer paths do not ignore", () => {
    expect(shouldIgnoreEscapeForStopGeneration(keyEvent([{}, null, "window"]))).toBe(false);
    expect(
      shouldIgnoreEscapeForStopGeneration(
        keyEvent([{ dataset: { slot: "trigger" }, getAttribute: () => null }]),
      ),
    ).toBe(false);
  });

  it("dialog paths in the composed path ignore (Radix closes, generation must not stop)", () => {
    expect(
      shouldIgnoreEscapeForStopGeneration(keyEvent([{}, { dataset: { slot: "dialog-content" } }])),
    ).toBe(true);
    expect(
      shouldIgnoreEscapeForStopGeneration(
        keyEvent([{ getAttribute: (name: string) => (name === "role" ? "dialog" : null) }]),
      ),
    ).toBe(true);
  });
});

describe("config picker and autofocus decisions", () => {
  it("picker open selects, close only clears the same picker", () => {
    expect(resolveV4ComposerConfigPickerState(null, "model", true)).toBe("model");
    expect(resolveV4ComposerConfigPickerState("mode", "model", true)).toBe("model");
    expect(resolveV4ComposerConfigPickerState("model", "model", false)).toBeNull();
    expect(resolveV4ComposerConfigPickerState("mode", "model", false)).toBe("mode");
    expect(resolveV4ComposerConfigPickerState(null, "thought", false)).toBeNull();
  });

  it("autofocus: skip beats defer on mobile or disabled host", () => {
    const base = { autoFocusEnabled: true, disabled: false, isMobileViewport: false };
    expect(resolveComposerAutoFocus(base)).toBe("focus-now");
    expect(resolveComposerAutoFocus({ ...base, disabled: true })).toBe("defer");
    expect(resolveComposerAutoFocus({ ...base, autoFocusEnabled: false })).toBe("skip");
    expect(resolveComposerAutoFocus({ ...base, isMobileViewport: true })).toBe("skip");
    expect(resolveComposerAutoFocus({ ...base, isMobileViewport: true, disabled: true })).toBe(
      "skip",
    );
  });
});

describe("toolbar shortcut actions", () => {
  const effective = resolveEffectiveShortcutBindings();

  function press(partial: Record<string, unknown>) {
    return {
      key: "m",
      ctrlKey: true,
      metaKey: false,
      shiftKey: false,
      altKey: false,
      defaultPrevented: false,
      repeat: false,
      isComposing: false,
      ...partial,
    } as never;
  }

  const state = {
    hasAnyOption: true,
    toolbarDisabled: false,
    modelMenuDisabled: false,
    modelOption: option({ category: "model" }),
    modeOption: option({ category: "mode" }),
    thoughtOption: option({ category: "thought_level" }),
  };

  it("default bindings drive open/cycle-mode/cycle-thought", () => {
    expect(resolveToolbarShortcutAction(press({}), effective, state)).toBe("openModelMenu");
    expect(
      resolveToolbarShortcutAction(press({ key: "M", shiftKey: true }), effective, state),
    ).toBe("cycleSessionMode");
    expect(resolveToolbarShortcutAction(press({ key: "t" }), effective, state)).toBe(
      "cycleThoughtLevel",
    );
    expect(resolveToolbarShortcutAction(press({ key: "x" }), effective, state)).toBeNull();
  });

  it("guards: repeat/composing/prevented/disabled/no-option suppress everything", () => {
    expect(resolveToolbarShortcutAction(press({ repeat: true }), effective, state)).toBeNull();
    expect(resolveToolbarShortcutAction(press({ isComposing: true }), effective, state)).toBeNull();
    expect(
      resolveToolbarShortcutAction(press({ defaultPrevented: true }), effective, state),
    ).toBeNull();
    expect(
      resolveToolbarShortcutAction(press({}), effective, { ...state, hasAnyOption: false }),
    ).toBeNull();
    expect(
      resolveToolbarShortcutAction(press({}), effective, { ...state, toolbarDisabled: true }),
    ).toBeNull();
    expect(
      resolveToolbarShortcutAction(press({ key: "t" }), effective, {
        ...state,
        thoughtOption: undefined,
      }),
    ).toBeNull();
  });

  it("model menu disabled blocks only the model action", () => {
    const disabled = { ...state, modelMenuDisabled: true };
    expect(resolveToolbarShortcutAction(press({}), effective, disabled)).toBeNull();
    expect(resolveToolbarShortcutAction(press({ key: "t" }), effective, disabled)).toBe(
      "cycleThoughtLevel",
    );
  });

  it("option category must match the expected slot", () => {
    expect(
      resolveToolbarShortcutAction(press({}), effective, {
        ...state,
        modelOption: option({ category: "mode" }),
      }),
    ).toBeNull();
  });

  it("rebound bindings replace defaults immediately", () => {
    const rebound = resolveEffectiveShortcutBindings({ openModelMenu: ["F9"] });
    expect(resolveToolbarShortcutAction(press({ key: "F9", ctrlKey: false }), rebound, state)).toBe(
      "openModelMenu",
    );
    expect(resolveToolbarShortcutAction(press({}), rebound, state)).toBeNull();
  });

  it("category-to-key mapping and select cycling helpers", () => {
    expect(getChatToolbarShortcutKey("model")).toBe("m");
    expect(getChatToolbarShortcutKey("mode")).toBe("ctrlShiftM");
    expect(getChatToolbarShortcutKey("thought_level")).toBe("t");
    expect(getChatToolbarShortcutKey("other" as never)).toBeNull();

    const select = (currentValue: unknown, values: string[]) =>
      option({ type: "select", currentValue, options: values.map((value) => ({ value })) });
    expect(getNextConfigSelectValue(select("b", ["a", "b", "c"]))).toBe("c");
    expect(getNextConfigSelectValue(select("c", ["a", "b", "c"]))).toBe("a");
    expect(getNextConfigSelectValue(select("missing", ["a", "b"]))).toBe("a");
    expect(
      getNextConfigSelectValue(option({ type: "text", options: [{ value: "a" }] })),
    ).toBeNull();
    expect(getNextConfigSelectValue(select("a", []))).toBeNull();
  });
});

describe("context usage projection", () => {
  it("maps window usage fields and nulls the absent case", () => {
    expect(projectTaskContextUsage(undefined)).toBeNull();
    const breakdown = [{ source: "system", chars: 10, percent: 5 }];
    expect(
      projectTaskContextUsage({
        usedTokens: 42,
        maxTokens: 100,
        cache: { hitRate: 0.5, cacheReadTokens: 7 },
        breakdown,
      } as never),
    ).toEqual<unknown>({
      used: 42,
      size: 100,
      cache: { hitRate: 0.5, cacheReadTokens: 7 },
      breakdown,
    });
  });
});
