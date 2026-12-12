import { logger } from "@/logger.js";

// 目录、搜索和偏好恢复共用可见分区；旧名字只用于读取浏览器偏好，不作为导航项。
const sectionPreferences = {
  appearance: { current: "appearance", legacy: "codePreview" },
  projects: { current: "general", legacy: undefined },
  personalization: { current: "personalization", legacy: "modelProvider" },
} as const;

export type SettingsSectionId = keyof typeof sectionPreferences;
export const SETTINGS_SECTIONS: readonly SettingsSectionId[] = Object.keys(
  sectionPreferences,
) as SettingsSectionId[];

const SETTINGS_LAST_SECTION_STORAGE_KEY = "zcode-settings-last-section";
const DEFAULT_SETTINGS_SECTION: SettingsSectionId = "projects";

function getLocalStorage(): Storage | null {
  if (typeof window === "undefined") {
    return null;
  }
  try {
    return window.localStorage;
  } catch (error) {
    // 部分 WebView / 移动远控容器可能禁用 localStorage。
    // 设置页分区记忆只是 UI 偏好，存储不可用时回退默认入口，不应阻断打开设置页。
    logger.warn("[settingsNavigation] localStorage 不可用", {
      error: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
}

export function readLastSettingsSectionPreference(): SettingsSectionId {
  const storage = getLocalStorage();
  if (!storage) {
    return DEFAULT_SETTINGS_SECTION;
  }

  try {
    const raw = storage.getItem(SETTINGS_LAST_SECTION_STORAGE_KEY);
    if (raw !== null) {
      const section = SETTINGS_SECTIONS.find((id) => {
        const { current, legacy } = sectionPreferences[id];
        return raw === current || raw === legacy;
      });
      if (section) return section;
      storage.removeItem(SETTINGS_LAST_SECTION_STORAGE_KEY);
    }
  } catch (error) {
    logger.warn("[settingsNavigation] 读取上次设置分区失败", {
      error: error instanceof Error ? error.message : String(error),
    });
  }

  return DEFAULT_SETTINGS_SECTION;
}

export function writeLastSettingsSectionPreference(section: SettingsSectionId): void {
  const storage = getLocalStorage();
  if (!storage) {
    return;
  }

  try {
    storage.setItem(SETTINGS_LAST_SECTION_STORAGE_KEY, sectionPreferences[section].current);
  } catch (error) {
    logger.warn("[settingsNavigation] 写入上次设置分区失败", {
      error: error instanceof Error ? error.message : String(error),
    });
  }
}
