import { expect, it } from "bun:test";
import {
  hostIncomingMessageSchema,
  hostResponseMessageSchema,
} from "../../../packages/shared/src/validation.js";
import { conversationSnapshotSchema } from "../../../packages/shared/src/zcode-protocol-v4/snapshot.js";
import { makeSnapshot } from "../protocol/helpers.js";

const plugin = {
  kind: "pluginInstall",
  pluginId: "document-preview@zcode-plugins-official",
  name: "Document Preview",
  reason: "  Required to open the preview  ",
  action: "install",
  scope: "workspace",
  toolCallId: "tool-4",
  displayNameI18n: { zh: "文档预览" },
};
const interaction = {
  interactionId: "review-4",
  kind: "pluginInstall",
  anchorRowId: null,
  createdAt: 10,
  payload: plugin,
};
const parseSnapshot = (value: unknown) =>
  conversationSnapshotSchema.safeParse({ ...makeSnapshot(), pendingInteractions: [value] });

it("restores historical plugin confirmations and rejects oversized localized text and maps", () => {
  expect(parseSnapshot(interaction).data?.pendingInteractions[0]).toEqual<unknown>({
    ...interaction,
    payload: { ...plugin, reason: plugin.reason.trim() },
  });
  const localized = [
    { zh: "界".repeat(1365) }, // JSON quotes push it past the per-string UTF-8 budget.
    Object.fromEntries(Array.from({ length: 17 }, (_, i) => [`locale-${i}`, "Preview"])),
    Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`locale-${i}`, "界".repeat(1200)])),
  ];
  for (const displayNameI18n of localized) {
    const result = parseSnapshot({ ...interaction, payload: { ...plugin, displayNameI18n } });
    expect(result.error?.issues[0]?.path.slice(0, 4)).toEqual([
      "pendingInteractions",
      0,
      "payload",
      "displayNameI18n",
    ]);
  }
  const internalPlugin = parseSnapshot({
    ...interaction,
    payload: { ...plugin, pluginId: "restore-legacy-sessions@zcode-plugins-official" },
  });
  expect(internalPlugin.error?.issues[0]?.path).toEqual([
    "pendingInteractions",
    0,
    "payload",
    "pluginId",
  ]);
});

it("does not deliver a blocking interaction to the wrong UI or make it auto-resolvable", () => {
  const wrongKind = parseSnapshot({ ...interaction, kind: "userInput" });
  expect(wrongKind.error?.issues[0]?.path).toEqual(["pendingInteractions", 0, "kind"]);
  const countdown = parseSnapshot({
    ...interaction,
    autoResolution: { state: "visibleCountdown", startedAt: 10, visibleAt: 11, deadlineAt: 20 },
  });
  expect(countdown.error?.issues[0]?.path).toEqual(["pendingInteractions", 0, "autoResolution"]);
  const ask = {
    ...interaction,
    kind: "permission",
    payload: {
      kind: "permission",
      toolCallId: "tool-4",
      toolName: "Read",
      summary: "Open details?",
      detail: "File report",
      options: [{ optionId: "allow", label: "Allow", kind: "allowOnce" }],
    },
  };
  const restored = parseSnapshot({
    ...ask,
    payload: { ...ask.payload, display: { kind: "future-preview" } },
  });
  expect(restored.data?.pendingInteractions[0]).toEqual<typeof ask>(ask);
});

it("binds the restored workspace-hook dialog to its immutable interaction ID", () => {
  const hook = {
    ...interaction,
    kind: "workspaceHookReview",
    payload: {
      kind: "workspaceHookReview",
      interactionId: interaction.interactionId,
      reviewFlowId: "flow-4",
      generation: 2,
      sessionId: "session-1",
      taskId: "task-1",
      runId: "run-1",
      workspaceIdentity: "workspace-4",
      workspaceLabel: "Design",
      bundleDigest: "a".repeat(64),
      createdAt: 10,
      deadlineAt: 20,
      sourceFiles: [],
      summary: { eventCount: 0, hookCount: 0, pendingCount: 0 },
      items: [],
      warningCode: "workspace_hooks_execute_code",
    },
  };
  expect(parseSnapshot(hook).data?.pendingInteractions[0]).toEqual<typeof hook>(hook);
  expect(parseSnapshot({ ...hook, interactionId: "other-flow" }).error?.issues[0]?.path).toEqual([
    "pendingInteractions",
    0,
    "interactionId",
  ]);
});

it("routes exactly one project navigation intent and allows reuse only for unclassified drafts", () => {
  const request = {
    type: "prepare-project-workspace",
    requestId: "navigation-4",
    clientMode: "web-remote-replayable",
  };
  const draftId = "36dc096f-e597-4d5e-9fb9-627b392f22ff";
  const task = { taskId: "task-4", workspaceKey: "workspace-3" };
  for (const intent of [
    { task },
    { projectId: "project-1" },
    { projectId: null, draftId, reuseDraft: true },
  ]) {
    const message = { ...request, ...intent };
    expect(hostIncomingMessageSchema.parse(message)).toEqual<typeof message>(message);
  }
  for (const intent of [
    {},
    { task, projectId: "project-1" },
    { projectId: "project-1", draftId },
    { projectId: null, reuseDraft: true },
    { task, workspacePath: "/caller-chosen" },
  ]) {
    expect(hostIncomingMessageSchema.safeParse({ ...request, ...intent }).success).toBe(false);
  }
});

it("keeps sandbox provenance and permissions distinct for extension, widget, and MCP views", () => {
  const request = {
    type: "plugin-sandbox-register-request",
    instance: {
      runtimeId: "runtime-7",
      generation: 1,
      appIdentity: "a".repeat(64),
      token: "fixture-token",
    },
    requestId: "sandbox-4",
    ownerWebContentsId: 5,
    scopeId: "surface:report",
    html: "<p>Report</p>",
  };
  const extension = { contentKind: "extension", pluginId: "reports" };
  const widget = { contentKind: "gen-ui", sessionId: "session-8" };
  const mcp = {
    sessionId: "session-8",
    pluginId: "reports",
    serverName: "reports-mcp",
    permissions: ["clipboardWrite"],
  };
  for (const provenance of [extension, widget, mcp]) {
    const message = { ...request, ...provenance };
    expect(hostResponseMessageSchema.parse(message)).toEqual<typeof message>(message);
  }
  for (const provenance of [
    { ...extension, sessionId: "session-8" },
    { ...extension, permissions: ["clipboardWrite"] },
    { ...widget, pluginId: "reports" },
    { ...widget, serverName: "reports-mcp" },
    { ...widget, permissions: ["camera"] },
    { ...mcp, pluginId: undefined },
    { ...mcp, serverName: undefined },
    { ...mcp, sessionId: undefined },
  ]) {
    expect(
      hostResponseMessageSchema.safeParse({ ...request, ...provenance }).error?.issues[0]?.message,
    ).toBe("Invalid sandbox provenance");
  }
});

it("preserves a concrete resolved WSL retry target but rejects an unspecified user", () => {
  const failure = {
    type: "remote-workspace-connect-failed",
    requestId: "connection-4",
    error: "Distro not running",
    reasonCode: "wsl_not_running",
    retryable: true,
  };
  const resolvedWslTarget = { kind: "wsl", distro: "Workspace Linux", user: " workspace-user " };
  expect(hostResponseMessageSchema.parse({ ...failure, resolvedWslTarget })).toEqual<unknown>({
    ...failure,
    resolvedWslTarget: { ...resolvedWslTarget, user: "workspace-user" },
  });
  expect(hostResponseMessageSchema.parse(failure)).toEqual<typeof failure>(failure);
  for (const user of [" ", "distro/user"]) {
    const rejected = hostResponseMessageSchema.safeParse({
      ...failure,
      resolvedWslTarget: { ...resolvedWslTarget, user },
    });
    expect(rejected.error?.issues[0]?.path).toEqual(["resolvedWslTarget", "user"]);
  }
});

it("accepts plugin lifecycle, usage, and error events on the host channel without accepting arbitrary UI events", () => {
  const event = {
    context: { clientTimezone: "UTC", clientLanguage: "zh-CN", screenResolution: "1280x720" },
    eventType: "event",
    eventRegion: "plugin",
    eventExtraDetail: { pluginId: "reports" },
  };
  for (const elementName of ["plugin_lifecycle", "plugin_usage", "plugin_runtime_error"]) {
    const response = { type: "plugin-telemetry", event: { ...event, elementName } };
    expect(hostResponseMessageSchema.parse(response)).toEqual<typeof response>(response);
  }
  expect(
    hostResponseMessageSchema.safeParse({
      type: "plugin-telemetry",
      event: { ...event, elementName: "compose_send" },
    }).error?.issues[0]?.path,
  ).toEqual(["event"]);
});
