import { describe, expect, it } from "bun:test";
import {
  hasLegacyIncompatiblePersistedLocale,
  isLocale,
  isLocalePreference,
  LOCALE_NATIVE_NAMES,
  resolveLocaleFromLanguageTag,
  resolvePersistedUiLocale,
  resolvePersistedUiLocalePreference,
  toLegacyPersistedLocalePreference,
  toPersistedSettingsLocaleFields,
  toZhOrEnLocale,
} from "../../../packages/shared/src/locale.js";
import {
  mapZCodeEnvToArmsRumEnv,
  normalizeZCodeEnv,
  normalizeZCodeProductFlavor,
  ZCODE_ENV,
} from "../../../packages/shared/src/env.js";
import { resolveZCodeRuntimeEnv } from "../../../packages/shared/src/runtimeEnv.js";
import {
  appRuntimePreferencesChangedBroadcastPayloadSchema,
  appToolSearchModeSchema,
} from "../../../packages/shared/src/app-runtime-preferences.js";
import { SUPPORTED_LOCALES } from "../../../packages/shared/src/protocol.js";

describe("locale predicates", () => {
  it("accepts exactly the supported locales, case-sensitively", () => {
    for (const locale of SUPPORTED_LOCALES) {
      expect(isLocale(locale), locale).toBe(true);
    }
    for (const bad of [
      "zh-cn",
      "ZH-CN",
      "zh",
      "en",
      "fr-FR",
      "",
      "system",
      null,
      undefined,
      42,
      {},
    ]) {
      expect(isLocale(bad), String(bad)).toBe(false);
    }
  });

  it("accepts system only as a preference", () => {
    expect(isLocalePreference("system")).toBe(true);
    for (const locale of SUPPORTED_LOCALES) {
      expect(isLocalePreference(locale), locale).toBe(true);
    }
    for (const bad of ["SYSTEM", "auto", "", null, undefined, 0]) {
      expect(isLocalePreference(bad), String(bad)).toBe(false);
    }
  });

  it("provides a native display name for every supported locale", () => {
    for (const locale of SUPPORTED_LOCALES) {
      expect(LOCALE_NATIVE_NAMES[locale].length, locale).toBeGreaterThan(0);
    }
    expect(LOCALE_NATIVE_NAMES["zh-CN"]).toBe("中文简体");
    expect(LOCALE_NATIVE_NAMES["en-US"]).toBe("English");
  });
});

describe("language tag resolution", () => {
  it("maps primary subtags incl. underscore and case variants to supported locales", () => {
    const cases: Array<[string | null | undefined, string]> = [
      ["zh-CN", "zh-CN"],
      ["zh_TW", "zh-CN"],
      ["ZH-Hans-CN", "zh-CN"],
      ["  zh  ", "zh-CN"],
      ["ja-JP", "ja-JP"],
      ["JA_jp", "ja-JP"],
      ["ru-RU", "ru-RU"],
      ["ru", "ru-RU"],
      ["ko-KR", "ko-KR"],
      ["ko_KP", "ko-KR"],
      ["en-US", "en-US"],
      ["en_GB", "en-US"],
      ["fr-FR", "en-US"],
      ["de", "en-US"],
      ["", "en-US"],
      ["   ", "en-US"],
      [null, "en-US"],
      [undefined, "en-US"],
    ];
    for (const [tag, expected] of cases) {
      expect(resolveLocaleFromLanguageTag(tag), String(tag)).toBe<typeof expected>(expected);
    }
  });

  it("collapses to zh-CN/en-US only for zh/en-only surfaces", () => {
    expect(toZhOrEnLocale("zh-CN")).toBe("zh-CN");
    for (const locale of [...SUPPORTED_LOCALES, null, undefined]) {
      if (locale !== "zh-CN") {
        expect(toZhOrEnLocale(locale), String(locale)).toBe("en-US");
      }
    }
  });
});

describe("legacy persisted locale fields", () => {
  it("degrades non-zh/en locales to en-US in legacy fields while keeping the real locale", () => {
    expect(toLegacyPersistedLocalePreference("system")).toBe("system");
    expect(toLegacyPersistedLocalePreference("zh-CN")).toBe("zh-CN");
    expect(toLegacyPersistedLocalePreference("en-US")).toBe("en-US");
    expect(toLegacyPersistedLocalePreference("ja-JP")).toBe("en-US");
    expect(toLegacyPersistedLocalePreference("ko-KR")).toBe("en-US");

    expect(toPersistedSettingsLocaleFields({ locale: "ja-JP", localePreference: "ja-JP" })).toEqual(
      {
        locale: "en-US",
        localePreference: "en-US",
        uiLocale: "ja-JP",
        uiLocalePreference: "ja-JP",
      },
    );
    expect(
      toPersistedSettingsLocaleFields({ locale: "ru-RU", localePreference: "system" }),
    ).toEqual({
      locale: "en-US",
      localePreference: "system",
      uiLocale: "ru-RU",
      uiLocalePreference: "system",
    });
  });

  it("omits both preference fields entirely when no preference was ever chosen", () => {
    const fields = toPersistedSettingsLocaleFields({ locale: "zh-CN" });
    expect(fields).toEqual({ locale: "zh-CN", uiLocale: "zh-CN" });
    expect(Object.keys(fields).sort()).toEqual(["locale", "uiLocale"]);
    const explicit = toPersistedSettingsLocaleFields({
      locale: "en-US",
      localePreference: undefined,
    });
    expect(Object.keys(explicit).sort()).toEqual(["locale", "uiLocale"]);
  });

  it("round-trips persisted fields back to the real locale and preference", () => {
    for (const locale of SUPPORTED_LOCALES) {
      const fields = toPersistedSettingsLocaleFields({ locale, localePreference: locale });
      expect(resolvePersistedUiLocale(fields), locale).toBe(locale);
      expect(resolvePersistedUiLocalePreference(fields), locale).toBe(locale);
    }
    const systemFields = toPersistedSettingsLocaleFields({
      locale: "ko-KR",
      localePreference: "system",
    });
    expect(resolvePersistedUiLocale(systemFields)).toBe("ko-KR");
    expect(resolvePersistedUiLocalePreference(systemFields)).toBe("system");
  });

  it("prefers hand-edited legacy fields over inconsistent new fields", () => {
    expect(resolvePersistedUiLocale({ uiLocale: "ja-JP", locale: "en-US" })).toBe("ja-JP");
    expect(resolvePersistedUiLocale({ uiLocale: "ja-JP", locale: "zh-CN" })).toBe("zh-CN");
    expect(
      resolvePersistedUiLocalePreference({
        uiLocalePreference: "ja-JP",
        localePreference: "en-US",
      }),
    ).toBe("ja-JP");
    expect(
      resolvePersistedUiLocalePreference({
        uiLocalePreference: "ja-JP",
        localePreference: "system",
      }),
    ).toBe("system");
    // Missing legacy field: the new field is used directly, even if it is a newer locale.
    expect(resolvePersistedUiLocale({ uiLocale: "ko-KR" })).toBe("ko-KR");
    // Invalid new field: fall back to whatever the legacy field holds.
    expect(resolvePersistedUiLocale({ uiLocale: "fr-FR", locale: "en-US" })).toBe("en-US");
    expect(resolvePersistedUiLocale({ uiLocale: "system", locale: "zh-CN" })).toBe("zh-CN");
    expect(
      resolvePersistedUiLocalePreference({
        uiLocalePreference: "fr-FR",
        localePreference: "system",
      }),
    ).toBe("system");
    expect(resolvePersistedUiLocale({})).toBeUndefined();
    expect(resolvePersistedUiLocalePreference({})).toBeUndefined();
    // A legacy field already holding a newer locale is returned as-is (migrated on next write).
    expect(resolvePersistedUiLocale({ uiLocale: "ja-JP", locale: "ja-JP" })).toBe("ja-JP");
  });

  it("flags legacy-incompatible persisted values that would reset all settings on old versions", () => {
    expect(hasLegacyIncompatiblePersistedLocale({ locale: "ja-JP" })).toBe(true);
    expect(hasLegacyIncompatiblePersistedLocale({ locale: "fr-FR" })).toBe(true);
    expect(hasLegacyIncompatiblePersistedLocale({ locale: "" })).toBe(true);
    expect(hasLegacyIncompatiblePersistedLocale({ localePreference: "ko-KR" })).toBe(true);
    expect(
      hasLegacyIncompatiblePersistedLocale({ locale: "en-US", localePreference: "ja-JP" }),
    ).toBe(true);
    expect(
      hasLegacyIncompatiblePersistedLocale({ locale: "zh-CN", localePreference: "system" }),
    ).toBe(false);
    expect(
      hasLegacyIncompatiblePersistedLocale({ locale: "en-US", localePreference: "zh-CN" }),
    ).toBe(false);
    expect(hasLegacyIncompatiblePersistedLocale({})).toBe(false);
    expect(
      hasLegacyIncompatiblePersistedLocale({ locale: undefined, localePreference: undefined }),
    ).toBe(false);
  });
});

describe("build/runtime environment resolution", () => {
  it("normalises only the exact production token to production", () => {
    expect(normalizeZCodeEnv("production")).toBe("production");
    expect(normalizeZCodeEnv("  Production ")).toBe("production");
    expect(normalizeZCodeEnv("PRODUCTION")).toBe("production");
    for (const bad of ["prod", "development", "test", "", undefined]) {
      expect(normalizeZCodeEnv(bad), String(bad)).toBe("test");
    }
    expect(ZCODE_ENV).toBe(normalizeZCodeEnv("test"));
  });

  it("honours an explicit flavour and otherwise follows the backend env", () => {
    expect(normalizeZCodeProductFlavor("production", "test")).toBe("production");
    expect(normalizeZCodeProductFlavor("preview", "production")).toBe("preview");
    expect(normalizeZCodeProductFlavor(" Preview ", "production")).toBe("preview");
    expect(normalizeZCodeProductFlavor(undefined, "production")).toBe("production");
    expect(normalizeZCodeProductFlavor(undefined, "test")).toBe("preview");
    expect(normalizeZCodeProductFlavor("bogus", "production")).toBe("production");
    expect(normalizeZCodeProductFlavor("", "test")).toBe("preview");
  });

  it("resolves the runtime env from ZCODE_RUNTIME_ENV with a configurable fallback", () => {
    expect(resolveZCodeRuntimeEnv({ ZCODE_RUNTIME_ENV: "development" })).toBe("development");
    expect(resolveZCodeRuntimeEnv({ ZCODE_RUNTIME_ENV: " Production " })).toBe("production");
    expect(resolveZCodeRuntimeEnv({ ZCODE_RUNTIME_ENV: "TEST" })).toBe("test");
    expect(resolveZCodeRuntimeEnv({})).toBe("production");
    expect(resolveZCodeRuntimeEnv({ ZCODE_RUNTIME_ENV: "staging" })).toBe("production");
    expect(resolveZCodeRuntimeEnv({ ZCODE_RUNTIME_ENV: "staging" }, "development")).toBe(
      "development",
    );
    expect(resolveZCodeRuntimeEnv({}, "test")).toBe("test");
    // Other env vars are not consulted.
    expect(resolveZCodeRuntimeEnv({ NODE_ENV: "development" })).toBe("production");
    expect(resolveZCodeRuntimeEnv({ ZCODE_RUNTIME_ENV: undefined })).toBe("production");
  });

  it("maps only non-development runtime on a production build to the prod ARMS env", () => {
    expect(mapZCodeEnvToArmsRumEnv("development")).toBe("local");
    expect(mapZCodeEnvToArmsRumEnv("test")).toBe(ZCODE_ENV === "production" ? "prod" : "local");
    expect(mapZCodeEnvToArmsRumEnv("production")).toBe(
      ZCODE_ENV === "production" ? "prod" : "local",
    );
  });
});

describe("app runtime preferences payloads", () => {
  it("defaults the full-retention flag to false in broadcasts", () => {
    expect(
      appRuntimePreferencesChangedBroadcastPayloadSchema.parse({
        askUserQuestionAutoResolutionEnabled: true,
      }),
    ).toEqual({ askUserQuestionAutoResolutionEnabled: true, modelIoFullRetentionEnabled: false });
    expect(
      appRuntimePreferencesChangedBroadcastPayloadSchema.parse({
        askUserQuestionAutoResolutionEnabled: false,
        modelIoFullRetentionEnabled: true,
      }),
    ).toEqual({ askUserQuestionAutoResolutionEnabled: false, modelIoFullRetentionEnabled: true });
    const bad: unknown[] = [
      {},
      { modelIoFullRetentionEnabled: true },
      { askUserQuestionAutoResolutionEnabled: "yes" },
      { askUserQuestionAutoResolutionEnabled: true, modelIoFullRetentionEnabled: "no" },
      { askUserQuestionAutoResolutionEnabled: true, extra: 1 },
    ];
    for (const value of bad) {
      expect(
        appRuntimePreferencesChangedBroadcastPayloadSchema.safeParse(value).success,
        JSON.stringify(value),
      ).toBe(false);
    }
  });

  it("accepts exactly the three tool-search modes", () => {
    for (const mode of ["auto", "local", "off"]) {
      expect(appToolSearchModeSchema.parse(mode)).toBe<typeof mode>(mode);
    }
    for (const bad of ["", "AUTO", "always", null, undefined]) {
      expect(appToolSearchModeSchema.safeParse(bad).success, String(bad)).toBe(false);
    }
  });
});
