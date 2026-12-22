import { expect, it } from "bun:test";
import { toPersistedSettingsLocaleFields } from "../../../packages/shared/src/locale.js";
import {
  createPluginAgentStateId,
  parsePluginSubagentModelSelectionOverrides,
} from "../../../packages/shared/src/subagents-types.js";
import { appSettingsSchema } from "../../../packages/shared/src/validationAppSettings.js";

it("restores a new-format locale preference when the resolved locale was not persisted", () => {
  const saved = { uiLocalePreference: "ru-RU", localePreference: "en-US" };
  const restored = appSettingsSchema.parse(saved);
  expect(restored.localePreference).toBe("ru-RU");
  expect(toPersistedSettingsLocaleFields(restored)).toMatchObject(saved);
  expect(restored).not.toHaveProperty("uiLocalePreference");
});

it("reports an invalid explicit legacy locale at its settings field rather than promoting it to a preference", () => {
  const restored = appSettingsSchema.safeParse({ locale: "es-MX", theme: "zai-dark" });
  expect(restored.error?.issues.map((issue) => issue.path)).toEqual([["locale"]]);
});

it("restores older remote tabs whose history has no local mapping or optional error metadata", () => {
  const history = {
    id: "analysis-tab",
    workspacePath: "/home/analyst/reports",
    target: { kind: "wsl", distro: "Debian", user: " analyst " },
    lastOpenedAt: 40,
    lastConnectionStatus: "connected",
  };
  const restored = appSettingsSchema.parse({
    remoteWorkspaceHistory: [null, [], { ...history, id: "damaged", target: "Debian" }, history],
    lastWorkspaceSession: [
      { kind: "remote", historyId: "damaged" },
      { kind: "remote", historyId: 9 },
      { kind: "remote", historyId: "analysis-tab" },
      { kind: "local", workspacePath: "/projects/notes", workspacePurpose: "conversation" },
    ],
    lastOpenTabs: ["/projects/notes", "/projects/dashboard"],
  });
  expect(restored.lastWorkspaceSession).toEqual<unknown>([
    {
      kind: "remote",
      workspacePath: history.workspacePath,
      target: { ...history.target, user: "analyst" },
      lastOpenedAt: 40,
      lastConnectionStatus: "connected",
      workspacePurpose: "project",
    },
    { kind: "local", workspacePath: "/projects/notes", workspacePurpose: "conversation" },
    { kind: "local", workspacePath: "/projects/dashboard", workspacePurpose: "project" },
  ]);
  expect(restored).not.toHaveProperty("remoteWorkspaceHistory");
});

it("keeps a plugin agent override across agent-name formatting changes without applying it to another marketplace", () => {
  const persistedId = "plugin:release-kit@private-market:reviewer";
  const stored = parsePluginSubagentModelSelectionOverrides({
    [persistedId]: { providerId: " glm ", modelId: " GLM-5.2 " },
    "plugin:release-kit@private-market:writer": { providerId: "glm" },
    "plugin:legacy@private-market:reviewer": "GLM-5.2",
    "user:user:reviewer": { providerId: "glm", modelId: "GLM-5.2" },
  });
  expect(stored).toEqual({ [persistedId]: { providerId: "glm", modelId: "GLM-5.2" } });
  expect(stored[createPluginAgentStateId("release-kit@private-market", "  REVIEWER ")]).toEqual({
    providerId: "glm",
    modelId: "GLM-5.2",
  });
  expect(stored[createPluginAgentStateId("release-kit@public-market", "Reviewer")]).toBeUndefined();
});

it.each([null, "GLM-5.2", [{ providerId: "glm", modelId: "GLM-5.2" }]])(
  "restores no plugin overrides from a non-map value (%j)",
  (saved) => {
    expect(parsePluginSubagentModelSelectionOverrides(saved)).toEqual({});
  },
);
