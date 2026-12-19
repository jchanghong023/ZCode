import { describe, expect, it } from "vitest";
import {
  appSettingsOccupationEnum,
  appSettingsPatchSchema,
  appSettingsSchema,
  integratedTerminalShellSelectionSchema,
  localePreferenceSchema,
  localeSchema,
} from "../../../packages/shared/src/validationAppSettings.js";

const sshTarget = {
  kind: "ssh",
  host: "dev.example.com",
  username: "dev",
  resourcePackages: { selectedPackageIds: ["glm"] },
} as const;

describe("appSettingsSchema defaults and migrations", () => {
  it("fills documented defaults for an empty settings object", () => {
    const parsed = appSettingsSchema.parse({});
    expect(parsed).toMatchObject({
      theme: "zai-motion",
      uiFontSizePx: 14,
      recentProjects: [],
      locale: "zh-CN",
      localePreference: "system",
      terminalInheritSystemProfile: true,
      computerUseComposerEntryHidden: true,
      taskAutoArchiveEnabled: false,
      taskAutoArchiveResetVersion: 1,
      taskAutoArchiveOlderThanDays: 30,
      closeToTrayOnWindows: true,
      closeToTrayOnWindowsMigrationInitialized: true,
      closeToTrayLinuxMigrationInitialized: false,
      keepAwakeWhileRunning: false,
      desktopChromiumHardwareAccelerationEnabled: true,
      messageStreamShowReasoning: true,
      messageStreamShowReasoningMigrationInitialized: true,
      messageStreamShowTodos: false,
      zcodeInteractionBehavior: "queue",
      askUserQuestionAutoResolutionEnabled: true,
      modelIoFullRetentionEnabled: false,
      enabledBuiltinAgentCliProviders: ["glm"],
      providerFamilyConnectionSelections: {},
      providerFamilyDomainMigrated: false,
      nativeSearchEnhancementsEnabled: true,
      toolSearchMode: "off",
      memoryEnabled: false,
      lastWorkspaceSession: [],
      sourceServers: [],
      connectionProfiles: [],
      sourceServerWorkspaceHistory: [],
      lastActiveTabIndex: 0,
    });
  });

  it("rejects non-object settings and strips unknown keys on full parse", () => {
    for (const bad of [null, undefined, "settings", 42, []]) {
      expect(appSettingsSchema.safeParse(bad).success, String(bad)).toBe(false);
    }
    const parsed = appSettingsSchema.parse({
      totallyUnknown: 1,
      uiLocale: "ja-JP",
      locale: "en-US",
    });
    expect(parsed).not.toHaveProperty("totallyUnknown");
    expect(parsed).not.toHaveProperty("uiLocale");
    expect(parsed.locale).toBe("ja-JP");
  });

  it("rewrites retired themes to the default AIReq theme and rejects unknown themes", () => {
    for (const retired of ["aireq-slate", "aireq-violet", "aireq-aurora"]) {
      expect(appSettingsSchema.parse({ theme: retired }).theme).toBe("aireq-cobalt");
    }
    expect(appSettingsSchema.parse({ theme: "aireq-cobalt" }).theme).toBe("aireq-cobalt");
    expect(appSettingsSchema.parse({ theme: "zai-dark" }).theme).toBe("zai-dark");
    expect(appSettingsSchema.safeParse({ theme: "bogus" }).success).toBe(false);
    expect(appSettingsPatchSchema.safeParse({ theme: "aireq-slate" }).success).toBe(false);
  });

  it("drops a corrupt desktop window size on read but keeps strict patch validation", () => {
    const shrunk = appSettingsSchema.parse({
      locale: "ja-JP",
      desktopWindowSize: { width: 100, height: 100, maximized: false },
    });
    expect(shrunk.locale).toBe("ja-JP");
    expect(shrunk.desktopWindowSize).toBeUndefined();

    const boundary = { width: 480, height: 640, maximized: true };
    expect(appSettingsSchema.parse({ desktopWindowSize: boundary }).desktopWindowSize).toEqual(
      boundary,
    );
    expect(
      appSettingsSchema.parse({ desktopWindowSize: { ...boundary, width: 479 } }).desktopWindowSize,
    ).toBeUndefined();

    expect(
      appSettingsPatchSchema.safeParse({
        desktopWindowSize: { width: 100, height: 640, maximized: false },
      }).success,
    ).toBe(false);
    expect(appSettingsPatchSchema.parse({ desktopWindowSize: boundary }).desktopWindowSize).toEqual(
      boundary,
    );
  });

  it("migrates remote-boundary version 3 back to the version-2 contract", () => {
    const migrated = appSettingsSchema.parse({ remoteBoundaryOnboardingVersion: 3 });
    expect(migrated.remoteBoundaryOnboardingVersion).toBe(2);
    expect(migrated.remoteBoundaryIntroAcknowledgedVersion).toBe(1);
    expect(
      appSettingsSchema.parse({ remoteBoundaryOnboardingVersion: 2 })
        .remoteBoundaryOnboardingVersion,
    ).toBe(2);
    expect(appSettingsSchema.safeParse({ remoteBoundaryOnboardingVersion: 1 }).success).toBe(false);
    expect(appSettingsPatchSchema.safeParse({ remoteBoundaryOnboardingVersion: 3 }).success).toBe(
      false,
    );
  });

  it("force-disables legacy auto-archive once, then respects explicit choices", () => {
    expect(appSettingsSchema.parse({ taskAutoArchiveEnabled: true }).taskAutoArchiveEnabled).toBe(
      false,
    );
    expect(
      appSettingsSchema.parse({ taskAutoArchiveEnabled: true, taskAutoArchiveResetVersion: 1 })
        .taskAutoArchiveEnabled,
    ).toBe(true);
    // The patch schema does not run the one-time reset migration.
    expect(
      appSettingsPatchSchema.parse({ taskAutoArchiveEnabled: true }).taskAutoArchiveEnabled,
    ).toBe(true);
  });

  it("initialises close-to-tray/show-reasoning once and then preserves explicit values", () => {
    expect(appSettingsSchema.parse({}).closeToTrayOnWindows).toBe(true);
    expect(appSettingsSchema.parse({ closeToTrayOnWindows: false }).closeToTrayOnWindows).toBe(
      true,
    );
    expect(
      appSettingsSchema.parse({
        closeToTrayOnWindows: false,
        closeToTrayOnWindowsMigrationInitialized: true,
      }).closeToTrayOnWindows,
    ).toBe(false);
    expect(
      appSettingsSchema.parse({ messageStreamShowReasoning: false }).messageStreamShowReasoning,
    ).toBe(true);
    expect(
      appSettingsSchema.parse({
        messageStreamShowReasoning: false,
        messageStreamShowReasoningMigrationInitialized: true,
      }).messageStreamShowReasoning,
    ).toBe(false);
  });

  it("merges persisted UI locale fields with legacy fields winning hand edits", () => {
    expect(appSettingsSchema.parse({ locale: "en-US", uiLocale: "ja-JP" }).locale).toBe("ja-JP");
    expect(appSettingsSchema.parse({ locale: "zh-CN", uiLocale: "ja-JP" }).locale).toBe("zh-CN");
    // Legacy-only files: the stored locale becomes the explicit preference.
    const legacyOnly = appSettingsSchema.parse({ locale: "ja-JP" });
    expect(legacyOnly.localePreference).toBe("ja-JP");
    const both = appSettingsSchema.parse({
      locale: "en-US",
      uiLocale: "ja-JP",
      localePreference: "en-US",
      uiLocalePreference: "ko-KR",
    });
    expect(both.locale).toBe("ja-JP");
    expect(both.localePreference).toBe("ko-KR");
    const handEdited = appSettingsSchema.parse({
      locale: "zh-CN",
      uiLocale: "ja-JP",
      localePreference: "system",
      uiLocalePreference: "ja-JP",
    });
    expect(handEdited.locale).toBe("zh-CN");
    expect(handEdited.localePreference).toBe("system");
  });

  it("normalises legacy builtin agent providers to glm on read regardless of stored garbage", () => {
    expect(
      appSettingsSchema.parse({ enabledBuiltinAgentCliProviders: ["claude", "codex"] })
        .enabledBuiltinAgentCliProviders,
    ).toEqual(["glm"]);
    expect(
      appSettingsSchema.parse({ enabledBuiltinAgentCliProviders: ["bogus-input"] })
        .enabledBuiltinAgentCliProviders,
    ).toEqual(["glm"]);
    expect(
      appSettingsSchema.parse({ enabledBuiltinAgentCliProviders: "not-an-array" })
        .enabledBuiltinAgentCliProviders,
    ).toEqual(["glm"]);
    // Patch input goes through the enum transform instead, still rejecting unknown providers.
    expect(
      appSettingsPatchSchema.parse({ enabledBuiltinAgentCliProviders: ["claude", "glm"] })
        .enabledBuiltinAgentCliProviders,
    ).toEqual(["glm"]);
    expect(
      appSettingsPatchSchema.safeParse({ enabledBuiltinAgentCliProviders: ["bogus"] }).success,
    ).toBe(false);
  });
});

describe("legacy workspace session migration", () => {
  it("converts lastOpenTabs to local sessions, dropping non-strings and duplicates", () => {
    const parsed = appSettingsSchema.parse({ lastOpenTabs: ["/a", 42, "/b", null] });
    expect(parsed.lastWorkspaceSession).toEqual([
      { kind: "local", workspacePath: "/a", workspacePurpose: "project" },
      { kind: "local", workspacePath: "/b", workspacePurpose: "project" },
    ]);
    expect(parsed).not.toHaveProperty("lastOpenTabs");
  });

  it("keeps conversation purpose, coerces unknown purposes, and dedupes against lastOpenTabs", () => {
    const parsed = appSettingsSchema.parse({
      lastWorkspaceSession: [
        { kind: "local", workspacePath: "/a", workspacePurpose: "conversation" },
        { kind: "local", workspacePath: "/b", workspacePurpose: "bogus" },
        null,
        42,
        { kind: "weird", workspacePath: "/c" },
        { kind: "local" },
      ],
      lastOpenTabs: ["/a", "/c"],
    });
    expect(parsed.lastWorkspaceSession).toEqual([
      { kind: "local", workspacePath: "/a", workspacePurpose: "conversation" },
      { kind: "local", workspacePath: "/b", workspacePurpose: "project" },
      { kind: "local", workspacePath: "/c", workspacePurpose: "project" },
    ]);
  });

  it("resolves historyId remote entries from legacy history and strips resource packages", () => {
    const parsed = appSettingsSchema.parse({
      remoteWorkspaceHistory: [
        {
          id: "h1",
          workspacePath: "/remote/ws",
          localWorkspacePath: "/local/ws",
          workspaceIdentity: "ws-id",
          target: sshTarget,
          lastOpenedAt: 10,
          lastConnectionStatus: "failed",
          lastConnectionError: "boom",
        },
        {
          id: "h-bad",
          workspacePath: "/bad",
          target: { kind: "docker", container: "c" },
          lastOpenedAt: 1,
          lastConnectionStatus: "reconnecting",
        },
      ],
      lastWorkspaceSession: [
        { kind: "remote", historyId: "h1" },
        { kind: "remote", historyId: "h-bad" },
        { kind: "remote", historyId: "missing" },
      ],
    });
    expect(parsed.lastWorkspaceSession).toHaveLength(1);
    expect(parsed.lastWorkspaceSession[0]).toMatchObject({
      kind: "remote",
      workspacePath: "/remote/ws",
      localWorkspacePath: "/local/ws",
      workspaceIdentity: "ws-id",
      workspacePurpose: "project",
      lastOpenedAt: 10,
      lastConnectionStatus: "failed",
      lastConnectionError: "boom",
      target: { kind: "ssh", host: "dev.example.com", username: "dev" },
    });
    expect(parsed.lastWorkspaceSession[0]).not.toHaveProperty("historyId");
    expect(parsed).not.toHaveProperty("remoteWorkspaceHistory");
  });

  it("strips historical resource packages from direct remote session targets", () => {
    const parsed = appSettingsSchema.parse({
      lastWorkspaceSession: [
        {
          kind: "remote",
          workspacePath: "/remote/ws",
          target: sshTarget,
          lastOpenedAt: 5,
          lastConnectionStatus: "connected",
        },
      ],
    });
    const entry = parsed.lastWorkspaceSession[0];
    expect(entry?.kind).toBe("remote");
    if (entry?.kind === "remote") {
      expect(entry.target).toEqual({ kind: "ssh", host: "dev.example.com", username: "dev" });
    }
  });
});

describe("appSettingsPatchSchema", () => {
  it("is strict about unknown keys while the full schema strips them", () => {
    expect(appSettingsPatchSchema.parse({})).toEqual({});
    expect(appSettingsPatchSchema.safeParse({ unknownKey: 1 }).success).toBe(false);
    expect(appSettingsPatchSchema.safeParse({ taskAutoArchiveResetVersion: 1 }).success).toBe(
      false,
    );
  });

  it("enforces numeric bounds at both ends", () => {
    for (const ok of [12, 20]) {
      expect(appSettingsPatchSchema.parse({ uiFontSizePx: ok }).uiFontSizePx).toBe(ok);
    }
    for (const bad of [11, 21, 14.5]) {
      expect(appSettingsPatchSchema.safeParse({ uiFontSizePx: bad }).success, String(bad)).toBe(
        false,
      );
      expect(appSettingsSchema.safeParse({ uiFontSizePx: bad }).success, String(bad)).toBe(false);
    }
    for (const ok of [-3, 5]) {
      expect(appSettingsPatchSchema.parse({ desktopZoomLevel: ok }).desktopZoomLevel).toBe(ok);
    }
    for (const bad of [-4, 6, 0.5]) {
      expect(appSettingsPatchSchema.safeParse({ desktopZoomLevel: bad }).success, String(bad)).toBe(
        false,
      );
    }
    for (const ok of [1, 365]) {
      expect(
        appSettingsPatchSchema.parse({ taskAutoArchiveOlderThanDays: ok })
          .taskAutoArchiveOlderThanDays,
      ).toBe(ok);
    }
    for (const bad of [0, 366]) {
      expect(
        appSettingsPatchSchema.safeParse({ taskAutoArchiveOlderThanDays: bad }).success,
        String(bad),
      ).toBe(false);
    }
    expect(appSettingsPatchSchema.safeParse({ lastActiveTabIndex: -1 }).success).toBe(false);
  });

  it("trims non-empty strings and rejects blank ones", () => {
    expect(appSettingsPatchSchema.parse({ httpProxy: "  http://proxy:8080 " }).httpProxy).toBe(
      "http://proxy:8080",
    );
    expect(appSettingsPatchSchema.safeParse({ httpProxy: "   " }).success).toBe(false);
    expect(appSettingsPatchSchema.parse({ dataBaseDir: " /data " }).dataBaseDir).toBe("/data");
    expect(appSettingsPatchSchema.safeParse({ terminalFontFamily: "" }).success).toBe(false);
    expect(appSettingsPatchSchema.parse({ recentProjects: [" /any "] }).recentProjects).toEqual([
      " /any ",
    ]);
  });

  it("normalises an empty providerFamilyDomain patch to undefined and rejects other values", () => {
    expect(
      appSettingsPatchSchema.parse({ providerFamilyDomain: "" }).providerFamilyDomain,
    ).toBeUndefined();
    expect(appSettingsPatchSchema.parse({ providerFamilyDomain: "zai" }).providerFamilyDomain).toBe(
      "zai",
    );
    expect(appSettingsPatchSchema.safeParse({ providerFamilyDomain: "zai_cn" }).success).toBe(
      false,
    );
    expect(appSettingsSchema.safeParse({ providerFamilyDomain: "" }).success).toBe(false);
    expect(appSettingsSchema.parse({ providerFamilyDomain: "bigmodel" }).providerFamilyDomain).toBe(
      "bigmodel",
    );
  });

  it("shares the occupation enum (incl. null) between patch and full schemas", () => {
    for (const occupation of ["office", "developer", "design", "finance", "other"]) {
      expect(appSettingsOccupationEnum.parse(occupation)).toBe(occupation);
      expect(
        appSettingsPatchSchema.parse({ onboardingOccupation: occupation }).onboardingOccupation,
      ).toBe(occupation);
    }
    expect(appSettingsOccupationEnum.safeParse("pilot").success).toBe(false);
    expect(appSettingsPatchSchema.safeParse({ onboardingOccupation: "pilot" }).success).toBe(false);
    expect(
      appSettingsPatchSchema.parse({ onboardingOccupation: null }).onboardingOccupation,
    ).toBeNull();
    expect(appSettingsSchema.parse({ onboardingOccupation: null }).onboardingOccupation).toBeNull();
  });

  it("validates locale enums and shortcut binding shapes", () => {
    for (const locale of ["zh-CN", "en-US", "ja-JP", "ru-RU", "ko-KR"]) {
      expect(localeSchema.parse(locale)).toBe(locale);
    }
    expect(localeSchema.safeParse("system").success).toBe(false);
    expect(localePreferenceSchema.parse("system")).toBe("system");
    expect(localePreferenceSchema.safeParse("fr-FR").success).toBe(false);
    expect(
      appSettingsPatchSchema.parse({ shortcutBindings: { openSettings: ["CmdOrCtrl+,"] } })
        .shortcutBindings,
    ).toEqual({ openSettings: ["CmdOrCtrl+,"] });
    expect(
      appSettingsPatchSchema.safeParse({ shortcutBindings: { openSettings: "CmdOrCtrl+," } })
        .success,
    ).toBe(false);
    expect(
      appSettingsPatchSchema.safeParse({ shortcutBindings: { openSettings: [42] } }).success,
    ).toBe(false);
  });

  it("validates per-plan provider family connection selections in settings", () => {
    expect(
      appSettingsPatchSchema.parse({
        providerFamilyConnectionSelections: {
          zai: { kind: "individual-coding-plan" },
          bigmodel: {
            kind: "team-coding-plan",
            productId: "p",
            organizationId: "o",
            projectId: "x",
          },
        },
      }).providerFamilyConnectionSelections?.bigmodel?.kind,
    ).toBe("team-coding-plan");
    expect(
      appSettingsPatchSchema.safeParse({
        providerFamilyConnectionSelections: { zai: { kind: "team-coding-plan", productId: "p" } },
      }).success,
    ).toBe(false);
  });
});

describe("nested settings schemas", () => {
  it("validates integrated terminal shell selections", () => {
    expect(integratedTerminalShellSelectionSchema.parse({ mode: "auto" })).toEqual({
      mode: "auto",
    });
    expect(
      integratedTerminalShellSelectionSchema.parse({
        mode: "shell",
        dialect: "git-bash",
        id: " locks ",
        label: "Git Bash",
        path: "/bin/bash",
      }),
    ).toMatchObject({ mode: "shell", dialect: "git-bash", id: "locks" });
    for (const bad of [
      { mode: "shell", dialect: "powershell", id: "i", label: "l", path: "/p" },
      { mode: "shell", dialect: "cmd", id: " ", label: "l", path: "/p" },
      { mode: "shell", dialect: "cmd", id: "i", label: "l" },
      { mode: "other" },
    ]) {
      expect(
        integratedTerminalShellSelectionSchema.safeParse(bad).success,
        JSON.stringify(bad),
      ).toBe(false);
    }
    expect(
      appSettingsPatchSchema.parse({ integratedTerminalShell: { mode: "auto" } })
        .integratedTerminalShell,
    ).toEqual({ mode: "auto" });
  });

  it("validates workspace session entries incl. remote targets and wsl users", () => {
    expect(
      appSettingsPatchSchema.parse({
        lastWorkspaceSession: [{ kind: "local", workspacePath: "/ws" }],
      }).lastWorkspaceSession,
    ).toEqual([{ kind: "local", workspacePath: "/ws", workspacePurpose: "project" }]);

    const wslRemote = {
      kind: "remote",
      workspacePath: "/remote",
      target: { kind: "wsl", distro: "Ubuntu", user: "dev" },
      lastOpenedAt: 1,
      lastConnectionStatus: "connected",
    };
    expect(
      appSettingsPatchSchema.parse({ lastWorkspaceSession: [wslRemote] }).lastWorkspaceSession,
    ).toHaveLength(1);
    expect(
      appSettingsPatchSchema.safeParse({
        lastWorkspaceSession: [{ ...wslRemote, target: { kind: "wsl", user: "bad:user" } }],
      }).success,
    ).toBe(false);
    expect(
      appSettingsPatchSchema.safeParse({
        lastWorkspaceSession: [
          { ...wslRemote, target: { kind: "ssh", host: "h", username: "u", port: 70000 } },
        ],
      }).success,
    ).toBe(false);
    expect(
      appSettingsPatchSchema.safeParse({
        lastWorkspaceSession: [
          {
            ...wslRemote,
            target: {
              kind: "ssh",
              host: "h",
              username: "u",
              resourcePackages: { selectedPackageIds: ["nope"] },
            },
          },
        ],
      }).success,
    ).toBe(false);
    // lastActiveWorkspace is nullable but a present entry must be complete.
    expect(
      appSettingsPatchSchema.parse({ lastActiveWorkspace: null }).lastActiveWorkspace,
    ).toBeNull();
    expect(
      appSettingsPatchSchema.safeParse({ lastActiveWorkspace: { kind: "local" } }).success,
    ).toBe(false);
  });

  it("validates remote conversation workspace records strictly", () => {
    expect(
      appSettingsPatchSchema.parse({
        remoteConversationWorkspaceBySourceServerId: {
          srv1: { workspacePath: "/ws", lastResolvedAt: 3 },
        },
      }).remoteConversationWorkspaceBySourceServerId,
    ).toEqual({ srv1: { workspacePath: "/ws", lastResolvedAt: 3 } });
    for (const bad of [
      { srv1: { workspacePath: " ", lastResolvedAt: 3 } },
      { srv1: { workspacePath: "/ws", lastResolvedAt: -1 } },
      { srv1: { workspacePath: "/ws", lastResolvedAt: 1.5 } },
      { srv1: { workspacePath: "/ws", lastResolvedAt: 3, extra: 1 } },
    ]) {
      expect(
        appSettingsPatchSchema.safeParse({ remoteConversationWorkspaceBySourceServerId: bad })
          .success,
        JSON.stringify(bad),
      ).toBe(false);
    }
  });
});
