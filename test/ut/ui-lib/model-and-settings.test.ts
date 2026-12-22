import { afterEach, describe, expect, it, vi } from "bun:test";
import { shouldShowModelVisionBadge } from "../../../packages/ui/src/lib/modelVisionBadge.js";
import { resolveModelThoughtOption } from "../../../packages/ui/src/lib/modelThoughtOption.js";
import {
  decodeCustomModelValue,
  encodeCustomModelValue,
  parseModelPickerValue,
} from "../../../packages/ui/src/lib/zcodeCustomModelValue.js";
import { resolveProviderLabel } from "../../../packages/ui/src/lib/registryProviderView.js";
import { buildRegistryModelSelectGroups } from "../../../packages/ui/src/lib/modelSelectionGroups.js";
import {
  completeNewModelSelection,
  validateModelSelectionOptions,
} from "../../../packages/ui/src/lib/modelSelection/options.js";
import { normalizeInterfaceMode } from "../../../packages/ui/src/lib/interfaceMode.js";
import {
  loadPerformanceMode,
  PERFORMANCE_MODE_STORAGE_KEY,
} from "../../../packages/ui/src/lib/performanceMode.js";
import {
  applyUiFontSizePx,
  loadUiFontSizePx,
  normalizeUiFontSizePx,
} from "../../../packages/ui/src/lib/uiFontSize.js";
import { formatCompactTokenNumber } from "../../../packages/ui/src/lib/tokenNumberFormat.js";
import { areConfigOptionsEquivalent } from "../../../packages/ui/src/lib/configOptionsEquality.js";
import { mapToolStatus } from "../../../packages/ui/src/lib/mapToolStatus.js";
import { isSubagentColor, SUBAGENT_COLORS } from "../../../packages/ui/src/lib/subagentColors.js";
import {
  resolveSkillDisplayDescription,
  resolveSkillSourceLabel,
} from "../../../packages/ui/src/lib/builtinSkillI18n.js";
import {
  getCodePreviewTheme,
  isDarkCodePreviewTheme,
} from "../../../packages/ui/src/lib/codePreviewPreferences.js";
import { DEFAULT_CODE_PREVIEW_SETTINGS } from "../../../packages/ui/src/lib/codePreviewSettings.js";
import {
  readLastSettingsSectionPreference,
  writeLastSettingsSectionPreference,
} from "../../../packages/ui/src/lib/settingsNavigation.js";
import {
  readSafeLocalStorage,
  writeSafeLocalStorage,
} from "../../../packages/ui/src/lib/browserEnvironment.js";
import type { ZCodeConfigOption } from "@zcode/shared";

afterEach(() => vi.unstubAllGlobals());

class MemStorage {
  values = new Map<string, string>();
  getItem(k: string) {
    return this.values.get(k) ?? null;
  }
  setItem(k: string, v: string) {
    this.values.set(k, v);
  }
  removeItem(k: string) {
    this.values.delete(k);
  }
}
function stubWindow(storage: unknown) {
  vi.stubGlobal("window", { localStorage: storage });
  vi.stubGlobal("localStorage", storage);
}

describe("model vision badge exception", () => {
  const coding = { type: "zhipu-coding-plan-api-key" } as never;
  const account = (mode: string) =>
    ({ type: "zhipu-account", accountType: "zai", mode, entitled: true }) as never;
  it("hides the badge only for GLM-5.3 on plan access, keeps other models and access kinds", () => {
    expect(shouldShowModelVisionBadge("GLM-5.3", true, coding)).toBe(false);
    expect(shouldShowModelVisionBadge("glm-5.3", true, account("individual-coding-plan"))).toBe(
      false,
    );
    expect(shouldShowModelVisionBadge("glm-5.3", true, account("start-plan"))).toBe(false);
    expect(shouldShowModelVisionBadge("glm-5.3", true, account("off-peak"))).toBe(true);
    expect(shouldShowModelVisionBadge("glm-5-turbo", true, coding)).toBe(true);
    expect(shouldShowModelVisionBadge("glm-5.3", true, { type: "api-key" } as never)).toBe(true);
    expect(shouldShowModelVisionBadge("glm-5.3", true)).toBe(true);
  });
  it("never shows without a true image capability", () => {
    expect(shouldShowModelVisionBadge("gpt-x", false)).toBe(false);
    expect(shouldShowModelVisionBadge("gpt-x", null)).toBe(false);
    expect(shouldShowModelVisionBadge("gpt-x", undefined)).toBe(false);
  });
});

const view = (providers: unknown[]) => ({ providers }) as never;
function providerWith(reasoning: string[]) {
  return view([
    {
      providerId: "p1",
      providerName: "Provider One",
      models: [
        { modelId: "m1", config: { optionSpecs: { reasoningLevel: { values: reasoning } } } },
      ],
    },
  ]);
}

describe("resolveModelThoughtOption", () => {
  it("keeps a valid current value and formats level names", () => {
    const opt = resolveModelThoughtOption({
      modelSelectionView: providerWith(["low", "high"]),
      providerId: "p1",
      modelId: "m1",
      currentValue: "high",
      formatLevelName: (l) => `L-${l}`,
    });
    expect(opt).toEqual({
      id: "thought_level",
      name: "Thought Level",
      category: "thought_level",
      type: "select",
      currentValue: "high",
      options: [
        { value: "low", name: "L-low" },
        { value: "high", name: "L-high" },
      ],
    });
  });
  it("blanks an unknown current value and returns null for missing provider/model/spec", () => {
    expect(
      resolveModelThoughtOption({
        modelSelectionView: providerWith(["low"]),
        providerId: "p1",
        modelId: "m1",
        currentValue: "ultra",
      })?.currentValue,
    ).toBe("");
    expect(
      resolveModelThoughtOption({
        modelSelectionView: providerWith(["low"]),
        providerId: "nope",
        modelId: "m1",
      }),
    ).toBeNull();
    expect(
      resolveModelThoughtOption({
        modelSelectionView: providerWith(["low"]),
        providerId: "p1",
        modelId: "nope",
      }),
    ).toBeNull();
    expect(
      resolveModelThoughtOption({
        modelSelectionView: providerWith([]),
        providerId: "p1",
        modelId: "m1",
      }),
    ).toBeNull();
  });
});

describe("custom model picker values", () => {
  it("round-trips provider+model including encoded separators", () => {
    const v = encodeCustomModelValue("prov:1", "mod el/x");
    expect(decodeCustomModelValue(v)).toEqual({ providerId: "prov:1", modelName: "mod el/x" });
    expect(parseModelPickerValue(v)).toEqual({ providerId: "prov:1", modelId: "mod el/x" });
    expect(decodeCustomModelValue("plain-value")).toBeNull();
    expect(decodeCustomModelValue(encodeCustomModelValue("only-prov"))).toEqual({
      providerId: "only-prov",
    });
  });
  it("falls back to shared parsing when the custom value has no model name, which requires a provider/model pair", () => {
    expect(() => parseModelPickerValue(encodeCustomModelValue("p1"))).toThrow(
      "模型选择缺少 Provider",
    );
    expect(parseModelPickerValue("glm/glm-4")).toMatchObject({
      providerId: "glm",
      modelId: "glm-4",
    });
  });
});

describe("registry provider label and select groups", () => {
  const registry = view([
    { providerId: "p1", providerName: "  Named  ", models: [] },
    { providerId: "p2", providerName: " ", models: [] },
  ]);
  it("trims ids/names and falls back to the id", () => {
    expect(resolveProviderLabel(" p1 ", registry)).toBe("Named");
    expect(resolveProviderLabel("p2", registry)).toBe("p2");
    expect(resolveProviderLabel("unknown", registry)).toBe("unknown");
    expect(resolveProviderLabel("  ", registry)).toBe("");
    expect(resolveProviderLabel(undefined, registry)).toBe("");
    expect(resolveProviderLabel("p1", null)).toBe("p1");
  });
  it("returns no groups for a non-zcode-agent provider", () => {
    expect(buildRegistryModelSelectGroups("claude" as never, registry)).toEqual([]);
    expect(buildRegistryModelSelectGroups(null as never, registry)).toEqual([]);
  });
  it("builds groups with API badge, vision flag and custom values for the glm provider", () => {
    const v = view([
      {
        providerId: "p1",
        providerName: "Prov",
        config: { access: { type: "api-key" }, logo: "logo.png" },
        models: [
          { modelId: "glm-4", config: { properties: { inputFormat: { supportsImage: true } } } },
          { modelId: "glm-5.3", config: { properties: { inputFormat: { supportsImage: true } } } },
          { modelId: "glm-lite", config: {} },
        ],
      },
    ]) as never;
    const groups = buildRegistryModelSelectGroups("glm", v, { apiKeyBadgeLabel: "KEY" });
    expect(groups).toHaveLength(1);
    expect(groups[0]).toMatchObject({
      key: "registry-provider:p1",
      label: "Prov",
      logo: "logo.png",
      labelBadge: "KEY",
    });
    expect(groups[0]?.items[0]).toMatchObject({ name: "glm-4", supportsVisionInput: true });
    expect(groups[0]?.items[0]?.value).toBe(encodeCustomModelValue("p1", "glm-4"));
    // api-key access is not the plan exception: GLM-5.3 badge still shows
    expect(groups[0]?.items[1]).toMatchObject({ supportsVisionInput: true });
    expect(groups[0]?.items[2]?.supportsVisionInput).toBeUndefined();
  });
  it("uses account-plan presentation with direct items and translated labels", () => {
    const v = view([
      {
        providerId: "p1",
        providerName: "Prov",
        config: {
          access: { type: "zhipu-account", accountType: "zai", mode: "start-plan", entitled: true },
        },
        models: [
          { modelId: "glm-5.3", config: { properties: { inputFormat: { supportsImage: true } } } },
        ],
      },
    ]) as never;
    const groups = buildRegistryModelSelectGroups("glm", v, {
      startPlanLabel: "免费方案",
      startPlanBadgeLabel: "免费",
    });
    expect(groups[0]).toMatchObject({ label: "免费方案", labelBadge: "免费", directItems: true });
    expect(groups[0]?.items[0]?.supportsVisionInput).toBeUndefined();
  });
});

describe("model selection completion and validation", () => {
  const model = { config: { optionSpecs: { reasoningLevel: { values: ["low", "high"] } } } };
  const reg = {
    providers: [
      {
        providerId: "p1",
        models: [
          { modelId: "m1", ...model },
          { modelId: "m2", config: { optionSpecs: { reasoningLevel: { values: [] } } } },
        ],
      },
    ],
  } as never;
  it("completes a new selection with the highest reasoning level only when the model exists", () => {
    expect(completeNewModelSelection(reg, { providerId: "p1", modelId: "m1" })).toEqual({
      providerId: "p1",
      modelId: "m1",
      options: { reasoningLevel: "high" },
    });
    expect(completeNewModelSelection(reg, { providerId: "p1", modelId: "m2" })).toBeUndefined();
    expect(completeNewModelSelection(reg, { providerId: "nope", modelId: "m1" })).toBeUndefined();
  });
  it("validates missing and unsupported reasoning levels with frozen supported levels", () => {
    expect(
      validateModelSelectionOptions(model as never, {
        providerId: "p1",
        modelId: "m1",
        options: { reasoningLevel: "low" },
      }),
    ).toEqual({ ok: true });
    expect(
      validateModelSelectionOptions(model as never, { providerId: "p1", modelId: "m1" }),
    ).toEqual({ ok: false, code: "reasoning-level-missing", providerId: "p1", modelId: "m1" });
    const bad = validateModelSelectionOptions(model as never, {
      providerId: "p1",
      modelId: "m1",
      options: { reasoningLevel: "ultra" },
    });
    expect(bad).toMatchObject({
      ok: false,
      code: "reasoning-level-not-supported",
      reasoningLevel: "ultra",
    });
    if (!bad.ok && bad.code === "reasoning-level-not-supported") {
      expect(bad.supportedLevels).toEqual(["low", "high"]);
      expect(Object.isFrozen(bad.supportedLevels)).toBe(true);
    }
  });
});

describe("interface mode, performance mode and font size", () => {
  it("maps legacy office aliases and defaults everything else to coding", () => {
    expect(normalizeInterfaceMode("office")).toBe("office");
    expect(normalizeInterfaceMode("general")).toBe("office");
    expect(normalizeInterfaceMode("concise")).toBe("office");
    expect(normalizeInterfaceMode("coding")).toBe("coding");
    expect(normalizeInterfaceMode(undefined)).toBe("coding");
    expect(normalizeInterfaceMode(42)).toBe("coding");
  });
  it("reads performance mode only from the literal 'true'", () => {
    const s = new MemStorage();
    stubWindow(s);
    expect(loadPerformanceMode()).toBe(false);
    s.setItem(PERFORMANCE_MODE_STORAGE_KEY, "true");
    expect(loadPerformanceMode()).toBe(true);
    s.setItem(PERFORMANCE_MODE_STORAGE_KEY, "TRUE");
    expect(loadPerformanceMode()).toBe(false);
  });
  it("clamps and rounds font sizes, defaults non-numbers", () => {
    expect(normalizeUiFontSizePx(9)).toBe(12);
    expect(normalizeUiFontSizePx(99)).toBe(20);
    expect(normalizeUiFontSizePx(14.6)).toBe(15);
    expect(normalizeUiFontSizePx("16")).toBe(14);
    expect(normalizeUiFontSizePx(Number.NaN)).toBe(14);
    expect(normalizeUiFontSizePx(undefined)).toBe(14);
  });
  it("loads stored font size and tolerates garbage; applies the css variable", () => {
    const s = new MemStorage();
    stubWindow(s);
    expect(loadUiFontSizePx()).toBe(14);
    s.setItem("zcode-ui-font-size-px", "17.4");
    expect(loadUiFontSizePx()).toBe(17);
    s.setItem("zcode-ui-font-size-px", "junk");
    expect(loadUiFontSizePx()).toBe(14);
    const setProperty = vi.fn();
    vi.stubGlobal("document", { documentElement: { style: { setProperty } } });
    applyUiFontSizePx(30);
    expect(setProperty).toHaveBeenCalledWith("--ui-font-size", "20px");
    vi.stubGlobal("document", {});
    expect(() => applyUiFontSizePx(14)).not.toThrow();
  });
});

describe("number, config equality, tool status and subagent colors", () => {
  it("formats compact localized numbers and blank non-finite values", () => {
    expect(formatCompactTokenNumber("en-US", 42)).toBe("42");
    expect(formatCompactTokenNumber("en-US", 1500)).toMatch(/1\.5/);
    expect(formatCompactTokenNumber("en-US", Number.NaN)).toBe("");
    expect(formatCompactTokenNumber("en-US", Number.POSITIVE_INFINITY)).toBe("");
    expect(formatCompactTokenNumber("", 999)).toBe("999");
    expect(formatCompactTokenNumber("en-US", 1234, { maximumFractionDigits: 0 })).toBe("1K");
  });
  it("compares config options by JSON value and length", () => {
    const a = [{ id: "x", currentValue: "a" }] as unknown as ZCodeConfigOption[];
    const b = [{ id: "x", currentValue: "a" }] as unknown as ZCodeConfigOption[];
    const c = [{ id: "x", currentValue: "b" }] as unknown as ZCodeConfigOption[];
    expect(areConfigOptionsEquivalent(a, b)).toBe(true);
    expect(areConfigOptionsEquivalent(a, a)).toBe(true);
    expect(areConfigOptionsEquivalent(a, c)).toBe(false);
    expect(areConfigOptionsEquivalent(a, [])).toBe(false);
    expect(areConfigOptionsEquivalent(null, undefined)).toBe(false);
    expect(areConfigOptionsEquivalent(undefined, undefined)).toBe(true);
    expect(areConfigOptionsEquivalent([undefined] as never, [undefined] as never)).toBe(false);
  });
  it("maps tool statuses with an input-streaming default", () => {
    expect(mapToolStatus("pending")).toBe("input-streaming");
    expect(mapToolStatus("in_progress")).toBe("input-available");
    expect(mapToolStatus("completed")).toBe("output-available");
    expect(mapToolStatus("failed")).toBe("output-error");
    expect(mapToolStatus("stopped")).toBe("output-error");
    expect(mapToolStatus("denied")).toBe("output-denied");
    expect(mapToolStatus("something-else")).toBe("input-streaming");
  });
  it("recognises exactly the supported subagent colors", () => {
    for (const color of SUBAGENT_COLORS) expect(isSubagentColor(color)).toBe(true);
    expect(isSubagentColor("cyan")).toBe(true);
    expect(isSubagentColor("#fff")).toBe(false);
    expect(isSubagentColor("")).toBe(false);
  });
});

describe("builtin skill i18n", () => {
  const base = {
    name: "brainstorming",
    description: "orig desc",
    path: "/x/SKILL.md",
    scope: "plugin" as never,
    pluginName: "superpowers",
  };
  it("uses zh/en builtin descriptions for official plugin skills only", () => {
    const zh = resolveSkillDisplayDescription(base, "zh-CN");
    expect(zh).not.toBe("orig desc");
    expect(resolveSkillDisplayDescription(base, "en-US")).not.toBe(zh);
    expect(resolveSkillDisplayDescription(base, "ja-JP")).toBe(
      resolveSkillDisplayDescription(base, "en-US"),
    );
    expect(resolveSkillDisplayDescription({ ...base, pluginName: "third-party" }, "zh-CN")).toBe(
      "orig desc",
    );
    expect(resolveSkillDisplayDescription({ ...base, scope: "user" as never }, "zh-CN")).toBe(
      "orig desc",
    );
    expect(resolveSkillDisplayDescription({ ...base, name: "unknown-skill" }, "zh-CN")).toBe(
      "orig desc",
    );
  });
  it("recognises official skills by plugin path markers with windows separators", () => {
    const s = {
      ...base,
      pluginName: undefined,
      path: "C:\\home\\.zcode\\zcode-plugins-official\\brainstorming\\SKILL.md",
    };
    expect(resolveSkillDisplayDescription(s, "zh-CN")).not.toBe("orig desc");
  });
  it("labels scopes per locale with user as the default bucket", () => {
    expect(resolveSkillSourceLabel("workspace", "zh-CN")).toBe("工作区");
    expect(resolveSkillSourceLabel("plugin", "zh-CN")).toBe("插件");
    expect(resolveSkillSourceLabel("user", "zh-CN")).toBe("用户");
    expect(resolveSkillSourceLabel("workspace", "en-US")).toBe("Workspace");
    expect(resolveSkillSourceLabel("user", undefined)).toBe("User");
  });
});

describe("code preview settings", () => {
  it("picks theme by mode and only github-dark is dark", () => {
    const settings = {
      ...DEFAULT_CODE_PREVIEW_SETTINGS,
      lightTheme: "github-light" as never,
      darkTheme: "github-dark" as never,
    };
    expect(getCodePreviewTheme("light", settings)).toBe("github-light");
    expect(getCodePreviewTheme("dark", settings)).toBe("github-dark");
    expect(isDarkCodePreviewTheme("github-dark")).toBe(true);
    expect(isDarkCodePreviewTheme("github-light")).toBe(false);
  });
});

describe("settings navigation memory", () => {
  it("writes current names, reads legacy aliases, drops garbage and defaults to projects", () => {
    const s = new MemStorage();
    stubWindow(s);
    expect(readLastSettingsSectionPreference()).toBe("projects");
    writeLastSettingsSectionPreference("appearance");
    expect(s.values.get("zcode-settings-last-section")).toBe("appearance");
    expect(readLastSettingsSectionPreference()).toBe("appearance");
    s.setItem("zcode-settings-last-section", "codePreview");
    expect(readLastSettingsSectionPreference()).toBe("appearance");
    s.setItem("zcode-settings-last-section", "modelProvider");
    expect(readLastSettingsSectionPreference()).toBe("personalization");
    s.setItem("zcode-settings-last-section", "garbage");
    expect(readLastSettingsSectionPreference()).toBe("projects");
    expect(s.values.has("zcode-settings-last-section")).toBe(false);
  });
  it("falls back to the default section when storage throws", () => {
    const throwing = {
      getItem() {
        throw new Error("blocked");
      },
      setItem() {
        throw new Error("blocked");
      },
      removeItem() {},
    };
    stubWindow(throwing);
    expect(readLastSettingsSectionPreference()).toBe("projects");
    expect(() => writeLastSettingsSectionPreference("projects")).not.toThrow();
  });
});

describe("safe local storage", () => {
  it("reads/writes through a well-formed storage and swallows failures", () => {
    const s = new MemStorage();
    stubWindow(s);
    writeSafeLocalStorage("k", "v");
    expect(readSafeLocalStorage("k")).toBe("v");
    expect(readSafeLocalStorage("missing")).toBeNull();
    writeSafeLocalStorage("x", "y"); // then break it
    s.getItem = () => {
      throw new Error("no");
    };
    expect(readSafeLocalStorage("k")).toBeNull();
    s.setItem = () => {
      throw new Error("no");
    };
    expect(() => writeSafeLocalStorage("k", "v2")).not.toThrow();
  });
  it("returns null when storage is absent or malformed", () => {
    vi.stubGlobal("window", {});
    vi.stubGlobal("localStorage", undefined);
    expect(readSafeLocalStorage("k")).toBeNull();
    expect(() => writeSafeLocalStorage("k", "v")).not.toThrow();
    vi.stubGlobal("localStorage", { getItem: "not-a-function" });
    expect(readSafeLocalStorage("k")).toBeNull();
  });
});
