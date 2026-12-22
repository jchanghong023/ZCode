import { describe, expect, it } from "bun:test";
import {
  armsCustomEventPayloadSchema,
  collectTelemetryRendererContext,
  normalizeTelemetryUiMode,
  PLUGIN_TELEMETRY_EVENTS,
  rendererTelemetryEventPayloadSchema,
  resolveSafeTelemetryHostname,
  sanitizePluginTelemetryDetail,
  sanitizeTelemetryErrorMessage,
  sanitizeTelemetryEventDetail,
  sanitizeTelemetryEventRequest,
  sanitizeTelemetrySkillName,
  telemetryEventRequestSchema,
  type TelemetryEventRequest,
} from "../../../packages/shared/src/telemetry.js";
import {
  buildRemoteWorkspaceConnectResultTelemetry,
  classifyRemoteUsageError,
  resolveWorkspaceTelemetryDetail,
} from "../../../packages/shared/src/remoteUsageTelemetry.js";
import {
  checkProcessResourceEventProperties,
  PERF_PROCESS_WINDOW_PROPERTY_KEYS,
  PERF_SYSTEM_WINDOW_PROPERTY_KEYS,
  PERF_TOOL_EXEC_RESOURCE_PROPERTY_KEYS,
  PROCESS_RESOURCE_EVENT_NAMES,
  resolveCliProcessResourceRole,
} from "../../../packages/shared/src/processResourceTelemetry.js";
import {
  networkCaptureBatchSchema,
  networkCaptureControlSchema,
  sanitizeNetworkCaptureUrl,
} from "../../../packages/shared/src/networkCapture.js";
import {
  automationSessionCreateTelemetrySchema,
  sessionCreateTelemetrySchema,
} from "../../../packages/shared/src/sessionCreateTelemetry.js";
import {
  zcodeMcpResourceSamplesSchema,
  zcodeMcpTelemetryEventSchema,
  zcodeProcessResourceSampleSchema,
  zcodeToolExecResourceSchema,
} from "../../../packages/shared/src/zcode-protocol/resource-telemetry.js";

describe("sanitizePluginTelemetryDetail", () => {
  it("keeps only whitelisted enum, numeric and safe identifier dimensions", () => {
    expect(
      sanitizePluginTelemetryDetail({
        result: "success",
        source_type: "builtin",
        action: "install",
        duration_ms: "42",
        plugin_id: "com.example.plugin-1",
        version_before: "1.2.0",
        unknown_key: "whatever",
        error_msg: "free text",
      }),
    ).toEqual({
      result: "success",
      source_type: "builtin",
      action: "install",
      duration_ms: "42",
      plugin_id: "com.example.plugin-1",
      version_before: "1.2.0",
    });
  });

  it("drops enum values outside the whitelist, case-sensitively", () => {
    expect(sanitizePluginTelemetryDetail({ result: "SUCCESS" })).toEqual({});
    expect(sanitizePluginTelemetryDetail({ result: "exploded" })).toEqual({});
    expect(sanitizePluginTelemetryDetail({ remote_kind: "" })).toEqual({ remote_kind: "" });
    expect(sanitizePluginTelemetryDetail({ remote_kind: "ssh" })).toEqual({ remote_kind: "ssh" });
    expect(sanitizePluginTelemetryDetail({ remote_kind: "carrier-pigeon" })).toEqual({});
  });

  it("bounds numeric dimensions to 1-15 digits", () => {
    expect(sanitizePluginTelemetryDetail({ duration_ms: "0" })).toEqual({ duration_ms: "0" });
    expect(sanitizePluginTelemetryDetail({ duration_ms: "123456789012345" })).toEqual({
      duration_ms: "123456789012345",
    });
    expect(sanitizePluginTelemetryDetail({ duration_ms: "1234567890123456" })).toEqual({});
    expect(sanitizePluginTelemetryDetail({ target_count: "-1" })).toEqual({});
    expect(sanitizePluginTelemetryDetail({ result_count: "1.5" })).toEqual({});
  });

  it("drops identifier values that telemetry redaction would change or that are unsafe", () => {
    expect(sanitizePluginTelemetryDetail({ plugin_id: "/Users/alice/plugin" })).toEqual({});
    expect(sanitizePluginTelemetryDetail({ plugin_id: "alice@example.com" })).toEqual({});
    expect(sanitizePluginTelemetryDetail({ batch_id: "a".repeat(257) })).toEqual({});
    expect(sanitizePluginTelemetryDetail({ batch_id: "a".repeat(256) })).toEqual({
      batch_id: "a".repeat(256),
    });
    expect(sanitizePluginTelemetryDetail({ version_after: "1.0+build" })).toEqual({
      version_after: "1.0+build",
    });
  });

  it("exposes the plugin event names", () => {
    expect(PLUGIN_TELEMETRY_EVENTS).toEqual([
      "plugin_lifecycle",
      "plugin_discovery",
      "plugin_usage",
      "plugin_runtime_error",
    ]);
  });
});

describe("sanitizeTelemetryEventDetail", () => {
  it("routes plugin events through the plugin sanitizer", () => {
    expect(
      sanitizeTelemetryEventDetail("plugin_lifecycle", {
        result: "failure",
        error_msg: "anything goes here",
        plugin_id: "ok-plugin",
      }),
    ).toEqual({ result: "failure", plugin_id: "ok-plugin" });
  });

  it("normalizes ui_mode only for the known launch/message events", () => {
    expect(sanitizeTelemetryEventDetail("app_launch", { ui_mode: "work" })).toEqual({
      ui_mode: "work",
    });
    expect(sanitizeTelemetryEventDetail("app_launch", { ui_mode: "bogus" })).toEqual({
      ui_mode: "unknown",
    });
    expect(sanitizeTelemetryEventDetail("send_btn", {})).toEqual({ ui_mode: "unknown" });
    expect(sanitizeTelemetryEventDetail("some_other_event", { ui_mode: "bogus" })).toEqual({
      ui_mode: "bogus",
    });
  });

  it("redacts error_msg wholesale and sanitizes skill names", () => {
    expect(
      sanitizeTelemetryEventDetail("message_completion", { error_msg: "token=abc boom" }),
    ).toEqual({
      error_msg: "[redacted]",
      ui_mode: "unknown",
    });
    expect(sanitizeTelemetryEventDetail("agent_step", { skill_name: "my-skill_1" })).toEqual({
      skill_name: "my-skill_1",
      ui_mode: "unknown",
    });
    expect(sanitizeTelemetryEventDetail("agent_step", { skill_name: "/etc/passwd" })).toEqual({
      skill_name: "unknown",
      ui_mode: "unknown",
    });
  });

  it("for agent_step keeps plugin dimensions only when they pass plugin rules", () => {
    expect(
      sanitizeTelemetryEventDetail("agent_step", {
        plugin_id: "good.plugin-1",
        plugin_component: "mcp",
        other: "x",
      }),
    ).toEqual({
      plugin_id: "good.plugin-1",
      plugin_component: "mcp",
      other: "x",
      ui_mode: "unknown",
    });
    expect(
      sanitizeTelemetryEventDetail("agent_step", {
        plugin_id: "/Users/alice/p",
        plugin_component: "bogus",
      }),
    ).toEqual({ ui_mode: "unknown" });
    // outside agent_step, plugin_id is an ordinary key and passes through untouched
    expect(
      sanitizeTelemetryEventDetail("app_launch", { plugin_id: "/Users/alice/p" }),
    ).toMatchObject({
      plugin_id: "/Users/alice/p",
    });
  });

  it("extracts only the hostname for app_login_ck login_url", () => {
    expect(
      sanitizeTelemetryEventDetail("app_login_ck", {
        login_url: "https://User:Pass@Example.COM:8443/login?next=/x",
      }),
    ).toEqual({ login_url: "example.com" });
    expect(sanitizeTelemetryEventDetail("app_login_ck", { login_url: "Example.COM" })).toEqual({
      login_url: "example.com",
    });
    expect(sanitizeTelemetryEventDetail("app_login_ck", { login_url: "/local/path?x=1" })).toEqual({
      login_url: "",
    });
    expect(sanitizeTelemetryEventDetail("app_login_ck", { login_url: "ftp://h.test/x" })).toEqual({
      login_url: "",
    });
    // login_url on other events is not special-cased here
    expect(sanitizeTelemetryEventDetail("other", { login_url: "https://h.test/x" })).toEqual({
      login_url: "https://h.test/x",
    });
  });
});

describe("small sanitizers", () => {
  it("normalizeTelemetryUiMode accepts only work/code", () => {
    expect(normalizeTelemetryUiMode("work")).toBe("work");
    expect(normalizeTelemetryUiMode("code")).toBe("code");
    expect(normalizeTelemetryUiMode("WORK")).toBe("unknown");
    expect(normalizeTelemetryUiMode(undefined)).toBe("unknown");
    expect(normalizeTelemetryUiMode(null)).toBe("unknown");
    expect(normalizeTelemetryUiMode(2)).toBe("unknown");
  });

  it("resolveSafeTelemetryHostname returns only lowercased http(s) hostnames", () => {
    expect(resolveSafeTelemetryHostname("https://User:Pass@Example.COM:8443/p?q")).toBe(
      "example.com",
    );
    expect(resolveSafeTelemetryHostname("http://h.test")).toBe("h.test");
    expect(resolveSafeTelemetryHostname("ftp://h.test/x")).toBe("");
    expect(resolveSafeTelemetryHostname("ws://h.test")).toBe("");
    expect(resolveSafeTelemetryHostname("not a url")).toBe("");
    expect(resolveSafeTelemetryHostname("")).toBe("");
    expect(resolveSafeTelemetryHostname(null)).toBe("");
    expect(resolveSafeTelemetryHostname(undefined)).toBe("");
  });

  it("sanitizeTelemetryErrorMessage drops the whole text", () => {
    expect(sanitizeTelemetryErrorMessage("stack with secret")).toBe("[redacted]");
    expect(sanitizeTelemetryErrorMessage("")).toBe("");
    expect(sanitizeTelemetryErrorMessage(null)).toBe("");
    expect(sanitizeTelemetryErrorMessage(undefined)).toBe("");
  });

  it("sanitizeTelemetrySkillName accepts only simple bounded identifiers", () => {
    expect(sanitizeTelemetrySkillName("skill-1_x")).toBe("skill-1_x");
    expect(sanitizeTelemetrySkillName("a".repeat(64))).toBe("a".repeat(64));
    expect(sanitizeTelemetrySkillName("a".repeat(65))).toBe("unknown");
    expect(sanitizeTelemetrySkillName("-leading-dash")).toBe("unknown");
    expect(sanitizeTelemetrySkillName("has space")).toBe("unknown");
    expect(sanitizeTelemetrySkillName("alice@example.com")).toBe("unknown");
    expect(sanitizeTelemetrySkillName("")).toBe("unknown");
    expect(sanitizeTelemetrySkillName(42)).toBe("unknown");
    expect(sanitizeTelemetrySkillName(undefined)).toBe("unknown");
  });
});

describe("sanitizeTelemetryEventRequest", () => {
  const context = {
    uiMode: "code" as const,
    clientTimezone: "Asia/Shanghai",
    clientLanguage: "zh-CN",
    screenResolution: "1920x1080",
  };

  it("sanitizes a ui request without mutating the input", () => {
    const input: TelemetryEventRequest = {
      kind: "ui",
      payload: {
        elementName: "app_launch",
        eventRegion: "home",
        eventType: "view",
        eventText: "see https://h.test/a?token=sek",
        userId: "user-1",
        eventExtraDetail: { token: "raw-secret", note: "mail alice@example.com", ui_mode: "bogus" },
        context,
      },
    };
    const out = sanitizeTelemetryEventRequest(input);
    expect(out.kind).toBe("ui");
    if (out.kind !== "ui") throw new Error("expected ui");
    expect(out.payload.eventText).not.toContain("sek");
    expect(out.payload.eventExtraDetail).toEqual({
      token: "[redacted]",
      note: "mail {email}",
      ui_mode: "unknown",
    });
    expect(out.payload.context).toEqual(context);
    // input untouched
    expect(input.kind === "ui" && input.payload.eventExtraDetail.token).toBe("raw-secret");
  });

  it("sanitizes sensitive arms properties wholesale, keeping typed non-sensitive values", () => {
    const input: TelemetryEventRequest = {
      kind: "arms",
      payload: {
        name: "evt https://h.test/x?api_key=sek",
        group: "g",
        value: 3,
        properties: {
          password: "hunter2",
          api_key: 12345,
          count: 7,
          ok: true,
          note: "alice@example.com",
        },
      },
    };
    const out = sanitizeTelemetryEventRequest(input);
    if (out.kind !== "arms") throw new Error("expected arms");
    expect(out.payload.name).not.toContain("sek");
    expect(out.payload.properties).toEqual({
      password: "[redacted]",
      api_key: "[redacted]",
      count: 7,
      ok: true,
      note: "{email}",
    });
    expect(input.kind === "arms" && input.payload.properties?.password).toBe("hunter2");
  });

  it("telemetry request schemas are strict", () => {
    const ui = {
      elementName: "e",
      eventRegion: "r",
      eventType: "t",
      eventExtraDetail: {},
      context: { clientTimezone: "UTC", clientLanguage: "en", screenResolution: "1x1" },
    };
    expect(rendererTelemetryEventPayloadSchema.safeParse(ui).success).toBe(true);
    expect(rendererTelemetryEventPayloadSchema.safeParse({ ...ui, extra: 1 }).success).toBe(false);
    expect(
      rendererTelemetryEventPayloadSchema.safeParse({
        ...ui,
        context: { ...ui.context, uiMode: "bogus" },
      }).success,
    ).toBe(false);
    expect(
      armsCustomEventPayloadSchema.safeParse({ name: "n", group: "g", value: "3" }).success,
    ).toBe(false);
    expect(telemetryEventRequestSchema.safeParse({ kind: "ui", payload: ui }).success).toBe(true);
    expect(telemetryEventRequestSchema.safeParse({ kind: "nope", payload: ui }).success).toBe(
      false,
    );
    expect(
      telemetryEventRequestSchema.safeParse({ kind: "arms", payload: { name: "n", group: "g" } })
        .success,
    ).toBe(true);
  });
});

describe("collectTelemetryRendererContext", () => {
  it("uses explicit window-like options verbatim and adds no uiMode", () => {
    expect(
      collectTelemetryRendererContext({
        timeZone: "Europe/Berlin",
        intlLocale: "de-DE",
        screen: { width: 1440, height: 900 },
      }),
    ).toEqual({
      clientTimezone: "Europe/Berlin",
      clientLanguage: "de-DE",
      screenResolution: "1440x900",
    });
  });

  it("falls back to Intl / global screen / zero screen", () => {
    const ctx = collectTelemetryRendererContext();
    expect(ctx.clientTimezone.length).toBeGreaterThan(0);
    expect(ctx.clientLanguage.length).toBeGreaterThan(0);
    expect(ctx.screenResolution).toMatch(/^\d+x\d+$/);
  });
});

describe("remote usage telemetry", () => {
  it("classifies workspace kind without exposing identity details", () => {
    expect(resolveWorkspaceTelemetryDetail({})).toEqual({
      workspace_kind: "local",
      remote_kind: "",
    });
    expect(
      resolveWorkspaceTelemetryDetail({ workspaceIdentity: "  ", remoteSessionId: " " }),
    ).toEqual({
      workspace_kind: "local",
      remote_kind: "",
    });
    expect(resolveWorkspaceTelemetryDetail({ remoteSessionId: "sess-1" })).toEqual({
      workspace_kind: "remote",
      remote_kind: "",
    });
    expect(resolveWorkspaceTelemetryDetail({ workspaceIdentity: "remote:ssh:h:22:u:/w" })).toEqual({
      workspace_kind: "remote",
      remote_kind: "ssh",
    });
    expect(
      resolveWorkspaceTelemetryDetail({ workspaceIdentity: "remote:wsl:Ubuntu:alice:/w" }),
    ).toEqual({
      workspace_kind: "remote",
      remote_kind: "wsl",
    });
    expect(resolveWorkspaceTelemetryDetail({ workspaceIdentity: "remote:unknown:x:/w" })).toEqual({
      workspace_kind: "remote",
      remote_kind: "",
    });
    expect(resolveWorkspaceTelemetryDetail({ workspaceIdentity: "/local/path" })).toEqual({
      workspace_kind: "remote",
      remote_kind: "",
    });
  });

  it("builds connect-result telemetry with a blank category on success", () => {
    expect(
      buildRemoteWorkspaceConnectResultTelemetry({
        result: "success",
        remoteKind: "ssh",
        connectTrigger: "new",
        errorCategory: "auth",
      }),
    ).toEqual({
      elementName: "remote_workspace_connect_result",
      eventRegion: "remote_workspace",
      eventType: "result",
      eventExtraDetail: {
        result: "success",
        remote_kind: "ssh",
        connect_trigger: "new",
        error_category: "",
      },
    });
    const failed = buildRemoteWorkspaceConnectResultTelemetry({
      result: "failure",
      remoteKind: "docker",
      connectTrigger: "reconnect",
    });
    expect(failed.eventExtraDetail.error_category).toBe("unknown");
    const failedTyped = buildRemoteWorkspaceConnectResultTelemetry({
      result: "failure",
      remoteKind: "wsl",
      connectTrigger: "restore",
      errorCategory: "deploy",
    });
    expect(failedTyped.eventExtraDetail.error_category).toBe("deploy");
  });

  it.each([
    ["password authentication failed", "auth"],
    ["credential token expired", "auth"],
    ["permission denied by host", "auth"],
    ["download of asset failed checksum", "deploy"],
    ["install step failed", "deploy"],
    ["spawn process exited early", "host_start"],
    ["host start failed", "host_start"],
    ["workspace identity mismatch", "attach"],
    ["desktop_host_missing", "attach"],
    ["remote_session not found", "attach"],
    ["websocket pair device kicked", "relay"],
    ["relay websocket closed", "relay"],
    ["ssh connect timeout", "connect"],
    ["ECONNREFUSED", "connect"],
    ["socket hang up", "connect"],
    ["something entirely different", "unknown"],
  ] as const)("classifies %j as %s", (message, expected) => {
    expect(classifyRemoteUsageError(new Error(message))).toBe(expected);
  });

  it("classifies from code fields and applies category precedence", () => {
    expect(classifyRemoteUsageError({ code: "EAUTH_EXPIRED", message: "x" })).toBe("auth");
    expect(classifyRemoteUsageError({ code: "ECONNREFUSED" })).toBe("connect");
    // auth wins over deploy/connect mentions later in the same text
    expect(classifyRemoteUsageError("auth token download connect failed")).toBe("auth");
    // deploy wins over host_start/connect mentions
    expect(classifyRemoteUsageError("download spawn connect")).toBe("deploy");
    expect(classifyRemoteUsageError(42)).toBe("unknown");
    expect(classifyRemoteUsageError(null)).toBe("unknown");
    expect(classifyRemoteUsageError(undefined)).toBe("unknown");
    expect(classifyRemoteUsageError("")).toBe("unknown");
  });
});

describe("process resource telemetry contract", () => {
  it("maps cli lanes to roles with chat as the default", () => {
    expect(resolveCliProcessResourceRole(undefined)).toBe("cli_chat");
    expect(resolveCliProcessResourceRole("chat")).toBe("cli_chat");
    expect(resolveCliProcessResourceRole("plugin")).toBe("cli_aux");
    expect(resolveCliProcessResourceRole("mcp-status")).toBe("cli_aux");
  });

  it("accepts events whose keys are all whitelisted, ignoring undefined values", () => {
    const check = checkProcessResourceEventProperties(PROCESS_RESOURCE_EVENT_NAMES.processWindow, {
      platform: "darwin",
      app_version: "1.0.0",
      process_role: "main",
      mcp_id: undefined,
      pid: undefined,
    });
    expect(check).toEqual({
      ok: true,
      count: 3,
      overLimit: false,
      unknownKeys: [],
      forbiddenKeys: [],
    });
  });

  it("flags unknown and forbidden keys (paths, pids, sessions) distinctly", () => {
    const check = checkProcessResourceEventProperties(PROCESS_RESOURCE_EVENT_NAMES.systemWindow, {
      platform: "linux",
      workspace_path: "/w",
      session_id: "s",
      bogus_key: 1,
    });
    expect(check.ok).toBe(false);
    expect(check.unknownKeys).toEqual(["workspace_path", "session_id", "bogus_key"]);
    expect(check.forbiddenKeys).toEqual(["workspace_path", "session_id"]);
    // device_mid / mcp_id are explicitly not forbidden despite containing "id"
    const ok = checkProcessResourceEventProperties(PROCESS_RESOURCE_EVENT_NAMES.processWindow, {
      device_mid: "m",
      mcp_id: "x",
    });
    expect(ok.forbiddenKeys).toEqual([]);
    expect(ok.ok).toBe(true);
  });

  it("flags events over the 20-property ARMS limit", () => {
    const all = Object.fromEntries(PERF_PROCESS_WINDOW_PROPERTY_KEYS.map((k) => [k, "v"]));
    const check = checkProcessResourceEventProperties(
      PROCESS_RESOURCE_EVENT_NAMES.processWindow,
      all,
    );
    expect(PERF_PROCESS_WINDOW_PROPERTY_KEYS.length).toBeGreaterThan(20);
    expect(check.count).toBe(PERF_PROCESS_WINDOW_PROPERTY_KEYS.length);
    expect(check.overLimit).toBe(true);
    expect(check.ok).toBe(false);
    expect(check.unknownKeys).toEqual([]);
  });

  it("keeps each event whitelist scoped to its own keys", () => {
    expect(
      checkProcessResourceEventProperties(PROCESS_RESOURCE_EVENT_NAMES.systemWindow, {
        mcp_id: "x",
      }).ok,
    ).toBe(false);
    expect(
      checkProcessResourceEventProperties(PROCESS_RESOURCE_EVENT_NAMES.toolExecResource, {
        tool_name: "bash",
        tree_rss_kb_peak: 1,
      }).ok,
    ).toBe(true);
    expect(PERF_SYSTEM_WINDOW_PROPERTY_KEYS).not.toContain("mcp_id");
    expect(PERF_TOOL_EXEC_RESOURCE_PROPERTY_KEYS).not.toContain("heap_used_kb_mean");
  });
});

describe("resource telemetry wire schemas", () => {
  const base = { arch: "x64", occurredAt: 100, platform: "linux" } as const;

  it("validates mcp process events and their id shapes", () => {
    const start = {
      ...base,
      kind: "process_start" as const,
      mcpId: "builtin:search",
      mcpInstanceId: "inst-1",
      mcpIsolation: "session" as const,
      mcpSource: "builtin" as const,
    };
    expect(zcodeMcpTelemetryEventSchema.safeParse(start).success).toBe(true);
    expect(
      zcodeMcpTelemetryEventSchema.safeParse({ ...start, mcpId: "plugin:0123456789ab" }).success,
    ).toBe(true);
    expect(
      zcodeMcpTelemetryEventSchema.safeParse({ ...start, mcpId: "custom:/Users/alice/evil" })
        .success,
    ).toBe(false);
    expect(zcodeMcpTelemetryEventSchema.safeParse({ ...start, mcpId: "custom:XYZ" }).success).toBe(
      false,
    );
    expect(zcodeMcpTelemetryEventSchema.safeParse({ ...start, platform: "plan9" }).success).toBe(
      false,
    );
    expect(zcodeMcpTelemetryEventSchema.safeParse({ ...start, extra: 1 }).success).toBe(false);
  });

  it("validates crash / startup / memory variants with their own fields", () => {
    const proc = {
      mcpId: "builtin:search",
      mcpInstanceId: "i",
      mcpIsolation: "workspace" as const,
      mcpSource: "plugin" as const,
    };
    expect(
      zcodeMcpTelemetryEventSchema.safeParse({
        ...base,
        kind: "process_crash",
        ...proc,
        affectedSessionCount: 2,
        exitCode: null,
        signal: "SIGSEGV",
        uptimeMs: 5,
      }).success,
    ).toBe(true);
    expect(
      zcodeMcpTelemetryEventSchema.safeParse({
        ...base,
        kind: "session_startup",
        configuredCount: 1,
        connectedCount: 1,
        failedCount: 0,
        processCount: 1,
        sessionId: "s1",
      }).success,
    ).toBe(true);
    expect(
      zcodeMcpTelemetryEventSchema.safeParse({
        ...base,
        kind: "memory",
        ...proc,
        memoryKb: 10,
        memoryScope: "process_tree",
        orphanSuspected: false,
        ownerSessionCount: 1,
        unownedSeconds: 0,
      }).success,
    ).toBe(true);
    // process_start must not accept crash-only fields, and unknown kinds fail
    expect(
      zcodeMcpTelemetryEventSchema.safeParse({
        ...base,
        kind: "process_start",
        ...proc,
        exitCode: 1,
      }).success,
    ).toBe(false);
    expect(zcodeMcpTelemetryEventSchema.safeParse({ ...base, kind: "explode" }).success).toBe(
      false,
    );
  });

  it("validates process resource samples, with optional newer fields", () => {
    const sample = {
      platform: "win32" as const,
      arch: "x64" as const,
      logicalCpuCount: 8,
      intervalMs: 60_000,
      cpuCores: 8,
      cpuPercent: 12.5,
      rssKb: 1024,
    };
    expect(zcodeProcessResourceSampleSchema.safeParse(sample).success).toBe(true);
    expect(
      zcodeProcessResourceSampleSchema.safeParse({
        ...sample,
        heapUsedKb: 512,
        instanceToken: "abcDEF12_-",
      }).success,
    ).toBe(true);
    expect(zcodeProcessResourceSampleSchema.safeParse({ ...sample, cpuPercent: -1 }).success).toBe(
      false,
    );
    expect(
      zcodeProcessResourceSampleSchema.safeParse({ ...sample, logicalCpuCount: 0 }).success,
    ).toBe(false);
    expect(
      zcodeProcessResourceSampleSchema.safeParse({ ...sample, instanceToken: "short" }).success,
    ).toBe(false);
    expect(
      zcodeProcessResourceSampleSchema.safeParse({ ...sample, instanceToken: "has/slash-token" })
        .success,
    ).toBe(false);
    expect(zcodeProcessResourceSampleSchema.safeParse({ ...sample, pid: 42 }).success).toBe(false);
  });

  it("bounds mcp resource sample batches and tool-exec facts", () => {
    const one = {
      mcpId: "builtin:search",
      instanceToken: "token1234",
      sampledAt: 1,
      intervalMs: 1000,
      processCount: 1,
      rssKbTotal: 1,
      rssKbMaxProcess: 1,
      cpuTimeMsDelta: 1,
      uptimeMinutes: 1,
      platform: "darwin" as const,
      arch: "arm64" as const,
      logicalCpuCount: 4,
      totalMemoryGb: 16,
    };
    expect(zcodeMcpResourceSamplesSchema.safeParse([one]).success).toBe(true);
    expect(
      zcodeMcpResourceSamplesSchema.safeParse(Array.from({ length: 1025 }, () => one)).success,
    ).toBe(false);

    const toolExec = {
      platform: "linux" as const,
      toolName: "bash" as const,
      durationMs: 15_000,
      exitKind: "completed" as const,
      sampleCount: 3,
      cliRssKb: 10,
      systemFreeMemoryKb: 20,
    };
    expect(zcodeToolExecResourceSchema.safeParse(toolExec).success).toBe(true);
    expect(zcodeToolExecResourceSchema.safeParse({ ...toolExec, durationMs: 14_999 }).success).toBe(
      false,
    );
    expect(zcodeToolExecResourceSchema.safeParse({ ...toolExec, toolName: "read" }).success).toBe(
      false,
    );
    expect(zcodeToolExecResourceSchema.safeParse({ ...toolExec, sampleCount: 21 }).success).toBe(
      false,
    );
    expect(zcodeToolExecResourceSchema.safeParse({ ...toolExec, command: "ls -la" }).success).toBe(
      false,
    );
  });
});

describe("network capture sanitization", () => {
  it("redacts query values, credentials and fragments but keeps scheme/host/path/keys", () => {
    expect(sanitizeNetworkCaptureUrl("https://user:pass@h.test/p?a=1&a=2&b=3#frag")).toBe(
      "https://h.test/p?a=%5Bredacted%5D&b=%5Bredacted%5D",
    );
    expect(sanitizeNetworkCaptureUrl("wss://h.test/socket?token=sek")).toBe(
      "wss://h.test/socket?token=%5Bredacted%5D",
    );
  });

  it("rejects non-network schemes, relative and invalid urls", () => {
    expect(sanitizeNetworkCaptureUrl("ftp://h.test/x")).toBeUndefined();
    expect(sanitizeNetworkCaptureUrl("file:///etc/hosts")).toBeUndefined();
    expect(sanitizeNetworkCaptureUrl("javascript:alert(1)")).toBeUndefined();
    expect(sanitizeNetworkCaptureUrl("/relative/path")).toBeUndefined();
    expect(sanitizeNetworkCaptureUrl("not a url")).toBeUndefined();
    expect(sanitizeNetworkCaptureUrl("")).toBeUndefined();
  });

  it("truncates over-long urls to the 2048 cap", () => {
    const out = sanitizeNetworkCaptureUrl(`https://h.test/${"a".repeat(3_000)}`);
    expect(out).toBeDefined();
    expect(out).toHaveLength(2_048);
  });

  it("capture schemas bound ids, records and batch size", () => {
    expect(networkCaptureControlSchema.safeParse({ captureId: null }).success).toBe(true);
    expect(networkCaptureControlSchema.safeParse({ captureId: "c1" }).success).toBe(true);
    expect(networkCaptureControlSchema.safeParse({ captureId: "x".repeat(101) }).success).toBe(
      false,
    );
    expect(networkCaptureControlSchema.safeParse({ captureId: "c1", extra: 1 }).success).toBe(
      false,
    );
    const record = {
      timestamp: 1,
      processType: "main" as const,
      pid: 7,
      method: "GET",
      url: "https://h.test/",
    };
    expect(
      networkCaptureBatchSchema.safeParse({ captureId: "c", records: [record], dropped: 0 })
        .success,
    ).toBe(true);
    expect(
      networkCaptureBatchSchema.safeParse({
        captureId: "c",
        records: Array.from({ length: 101 }, () => record),
        dropped: 0,
      }).success,
    ).toBe(false);
    expect(
      networkCaptureBatchSchema.safeParse({
        captureId: "c",
        records: [{ ...record, processType: "kernel" }],
        dropped: 0,
      }).success,
    ).toBe(false);
  });
});

describe("session-create telemetry schemas", () => {
  const mobile = {
    elementName: "session_create" as const,
    eventRegion: "app" as const,
    eventType: "result" as const,
    talkId: "t1",
    messageId: "m1",
    context: { clientTimezone: "UTC", clientLanguage: "en", screenResolution: "1x1" },
    eventExtraDetail: {
      create_source: "project" as const,
      client_kind: "mobile" as const,
      workspace_kind: "remote" as const,
      remote_kind: "ssh" as const,
    },
  };

  it("accepts mobile events and rejects automation sources / desktop kind", () => {
    expect(sessionCreateTelemetrySchema.safeParse(mobile).success).toBe(true);
    expect(
      sessionCreateTelemetrySchema.safeParse({
        ...mobile,
        eventExtraDetail: { ...mobile.eventExtraDetail, create_source: "automation_idle" },
      }).success,
    ).toBe(false);
    expect(
      sessionCreateTelemetrySchema.safeParse({
        ...mobile,
        eventExtraDetail: { ...mobile.eventExtraDetail, client_kind: "desktop" },
      }).success,
    ).toBe(false);
  });

  it("accepts automation events only from the desktop host with automation sources", () => {
    const automation = {
      ...mobile,
      eventExtraDetail: {
        create_source: "automation_scheduled" as const,
        client_kind: "desktop" as const,
        workspace_kind: "local" as const,
        remote_kind: "" as const,
      },
    };
    expect(automationSessionCreateTelemetrySchema.safeParse(automation).success).toBe(true);
    expect(
      automationSessionCreateTelemetrySchema.safeParse({
        ...automation,
        eventExtraDetail: { ...automation.eventExtraDetail, create_source: "project" },
      }).success,
    ).toBe(false);
    expect(
      automationSessionCreateTelemetrySchema.safeParse({
        ...automation,
        eventExtraDetail: { ...automation.eventExtraDetail, client_kind: "mobile" },
      }).success,
    ).toBe(false);
  });

  it("bounds ids and rejects unknown fields at every level", () => {
    expect(sessionCreateTelemetrySchema.safeParse({ ...mobile, talkId: "" }).success).toBe(false);
    expect(
      sessionCreateTelemetrySchema.safeParse({ ...mobile, messageId: "x".repeat(513) }).success,
    ).toBe(false);
    expect(sessionCreateTelemetrySchema.safeParse({ ...mobile, extra: 1 }).success).toBe(false);
    expect(
      sessionCreateTelemetrySchema.safeParse({
        ...mobile,
        eventExtraDetail: { ...mobile.eventExtraDetail, user_id: "u" },
      }).success,
    ).toBe(false);
    expect(
      sessionCreateTelemetrySchema.safeParse({
        ...mobile,
        context: { ...mobile.context, extra: "x" },
      }).success,
    ).toBe(false);
    expect(
      sessionCreateTelemetrySchema.safeParse({
        ...mobile,
        eventExtraDetail: { ...mobile.eventExtraDetail, remote_kind: "carrier" },
      }).success,
    ).toBe(false);
  });
});
