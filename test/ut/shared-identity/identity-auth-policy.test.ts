import { describe, expect, it } from "vitest";
import {
  BIGMODEL_PROVIDER_ID,
  CREDENTIAL_DECRYPT_ERROR_CODE,
  CREDENTIAL_DECRYPT_ERROR_PREFIX,
  isCredentialDecryptError,
  isZaiOAuthProvider,
  ZAI_CN_PROVIDER_ID,
  ZAI_PROVIDER_ID,
} from "../../../packages/shared/src/oauth.js";
import {
  createOfficialMcpTrustedOriginRegistry,
  findOfficialMcpReservedHeaders,
  isOfficialMcpOriginTrusted,
  isOfficialMcpReservedHeaderName,
  OFFICIAL_MCP_AUTH_HEADER_NAMES,
  OFFICIAL_MCP_RESERVED_HEADER_NAMES,
  summarizeOfficialMcpIdentityHeaders,
} from "../../../packages/shared/src/official-mcp-auth.js";
import { parseOfficialMcpToolError } from "../../../packages/shared/src/official-mcp-tool-error.js";
import {
  getZCodeToolFamilyForName,
  isZCodeFileContentWriteToolName,
  normalizeZCodeToolName,
} from "../../../packages/shared/src/tool-identity.js";
import {
  accountProviderUnavailableReasonSchema,
  zcodeProviderAccountAccessSchema,
} from "../../../packages/shared/src/account-provider-state.js";
import {
  allowRequestVerificationHeaders,
  isRequestVerificationMessage,
  readRequestVerificationConfig,
  readValidatedRequestVerificationConfig,
  requestVerificationClaimHeaders,
  requestVerificationReasons,
  requestVerificationTimeoutMessage,
  requiresRequestVerification,
  REQUEST_VERIFICATION_REQUIRED,
  summarizeRequestVerificationHeaders,
  withoutRequestVerificationHeaders,
  requestVerificationInteractionAvailable,
  requestVerificationDiagnostics,
  REQUEST_VERIFICATION_CONFIG_NETWORK,
} from "../../../packages/shared/src/request-security-edition/verification-policy.js";
import {
  isRequestSecurityFailure,
  requestSecuritySensitiveHeaders,
} from "../../../packages/shared/src/request-security-edition/policy.js";
import {
  parseZCodeProcessDiagnostic,
  ZCODE_PROCESS_DIAGNOSTIC_PREFIX,
} from "../../../packages/shared/src/process-diagnostic.js";
import { formatLogPrefix, formatTimestamp } from "../../../packages/shared/src/log-format.js";
import {
  ACTIVE_REMOTE_RESOURCE_PACKAGE_IDS,
  getRemoteResourcePackageDependencies,
  isActiveRemoteResourcePackage,
  isKnownRemoteResourcePackageId,
  isRemoteResourcePackageSelectedAsDependency,
  isRequiredRemoteResourcePackage,
  normalizeRemoteResourcePackageSelection,
  OPTIONAL_REMOTE_RESOURCE_PACKAGE_IDS,
  REQUIRED_REMOTE_RESOURCE_PACKAGE_IDS,
} from "../../../packages/shared/src/remoteResourcePackages.js";
import {
  DEFAULT_REMOTE_ASSET_INSTALL_MODE,
  normalizeRemoteAssetInstallMode,
} from "../../../packages/shared/src/remoteAssetInstallMode.js";
import {
  isValidWslUser,
  WSL_USER_MAX_LENGTH,
  wslUserSchema,
} from "../../../packages/shared/src/wslUserValidation.js";
import {
  MigrationChecksumError,
  storageMigrationReportSchema,
} from "../../../packages/shared/src/sqlite-migrations/contract.js";
import { normalizeOfficialGlmModelId } from "../../../packages/shared/src/official-glm-model-id.js";

describe("oauth provider identity and credential decrypt errors", () => {
  it("recognizes only the two zai oauth provider ids, case-sensitively", () => {
    expect(ZAI_PROVIDER_ID).toBe("zai");
    expect(ZAI_CN_PROVIDER_ID).toBe("zai_cn");
    expect(BIGMODEL_PROVIDER_ID).toBe("bigmodel");
    expect(isZaiOAuthProvider("zai")).toBe(true);
    expect(isZaiOAuthProvider("zai_cn")).toBe(true);
    expect(isZaiOAuthProvider("bigmodel")).toBe(false);
    expect(isZaiOAuthProvider("ZAI")).toBe(false);
    expect(isZaiOAuthProvider(" zai")).toBe(false);
    expect(isZaiOAuthProvider(null)).toBe(false);
    expect(isZaiOAuthProvider(undefined)).toBe(false);
    expect(isZaiOAuthProvider("")).toBe(false);
  });

  it("detects decrypt errors by stable code first", () => {
    expect(CREDENTIAL_DECRYPT_ERROR_CODE).toBe("ZCODE_CREDENTIAL_DECRYPT_FAILED");
    expect(CREDENTIAL_DECRYPT_ERROR_PREFIX).toBe("凭据解密失败：");
    expect(
      isCredentialDecryptError(
        Object.assign(new Error("anything"), { code: CREDENTIAL_DECRYPT_ERROR_CODE }),
      ),
    ).toBe(true);
    expect(isCredentialDecryptError({ code: CREDENTIAL_DECRYPT_ERROR_CODE, message: "x" })).toBe(
      true,
    );
    // a present-but-different code wins over a legacy-looking message
    expect(
      isCredentialDecryptError(
        Object.assign(new Error(`${CREDENTIAL_DECRYPT_ERROR_PREFIX}keyring gone`), {
          code: "OTHER",
        }),
      ),
    ).toBe(false);
  });

  it("falls back to the legacy message prefix only when no code is present", () => {
    expect(
      isCredentialDecryptError(new Error(`${CREDENTIAL_DECRYPT_ERROR_PREFIX}keyring gone`)),
    ).toBe(true);
    expect(isCredentialDecryptError({ message: `${CREDENTIAL_DECRYPT_ERROR_PREFIX}boom` })).toBe(
      true,
    );
    expect(
      isCredentialDecryptError(new Error(`wrapped: ${CREDENTIAL_DECRYPT_ERROR_PREFIX}boom`)),
    ).toBe(false);
    expect(isCredentialDecryptError(new Error("凭据解密失败: ascii colon"))).toBe(false);
    expect(
      isCredentialDecryptError({ code: undefined, message: `${CREDENTIAL_DECRYPT_ERROR_PREFIX}x` }),
    ).toBe(true);
    expect(isCredentialDecryptError(null)).toBe(false);
    expect(isCredentialDecryptError("凭据解密失败：x")).toBe(false);
    expect(isCredentialDecryptError(42)).toBe(false);
  });
});

describe("official MCP reserved headers", () => {
  it("matches header names case- and whitespace-insensitively", () => {
    expect(isOfficialMcpReservedHeaderName("Authorization")).toBe(true);
    expect(isOfficialMcpReservedHeaderName(" authorization ")).toBe(true);
    expect(isOfficialMcpReservedHeaderName("X-BIGMODEL-AUTHORIZATION")).toBe(true);
    expect(isOfficialMcpReservedHeaderName("Bigmodel-Organization")).toBe(true);
    expect(isOfficialMcpReservedHeaderName("x-coding-plan-api-key")).toBe(true);
    expect(isOfficialMcpReservedHeaderName("MCP-Session-Id")).toBe(true);
    expect(isOfficialMcpReservedHeaderName("mcp-protocol-version")).toBe(true);
    expect(isOfficialMcpReservedHeaderName("X-Custom-Header")).toBe(false);
    expect(isOfficialMcpReservedHeaderName("")).toBe(false);
    expect(OFFICIAL_MCP_AUTH_HEADER_NAMES.codingPlanAuthorization).toBe("X-Bigmodel-Authorization");
  });

  it("the legacy api-key header stays reserved even though it is no longer sent", () => {
    expect(OFFICIAL_MCP_RESERVED_HEADER_NAMES).toContain("x-coding-plan-api-key");
    expect(Object.values(OFFICIAL_MCP_AUTH_HEADER_NAMES).map((n) => n.toLowerCase())).not.toContain(
      "x-coding-plan-api-key",
    );
  });

  it("finds reserved headers deduplicated, lowercased and sorted", () => {
    expect(findOfficialMcpReservedHeaders(undefined)).toEqual([]);
    expect(findOfficialMcpReservedHeaders({})).toEqual([]);
    expect(findOfficialMcpReservedHeaders({ "X-Ok": "1" })).toEqual([]);
    expect(
      findOfficialMcpReservedHeaders({
        Authorization: "Bearer x",
        " x-coding-plan-api-key ": "k",
        AUTHORIZATION: "Bearer y",
        "Bigmodel-Project": "p",
        "X-Fine": "1",
      }),
    ).toEqual(["authorization", "bigmodel-project", "x-coding-plan-api-key"]);
  });

  it("summarizes identity headers without leaking any values", () => {
    const secret = "super-secret-value-123";
    const summary = summarizeOfficialMcpIdentityHeaders({
      Authorization: secret,
      "Bigmodel-Organization": "org-secret",
      "Bigmodel-Project": "proj-secret",
      "Bigmodel-Target-Type": "TEAM",
      "X-Trace": "t",
    });
    expect(JSON.stringify(summary)).not.toContain(secret);
    expect(JSON.stringify(summary)).not.toContain("org-secret");
    expect(JSON.stringify(summary)).not.toContain("proj-secret");
    expect(summary).toEqual({
      identityHeaderNames: [
        "authorization",
        "bigmodel-organization",
        "bigmodel-project",
        "bigmodel-target-type",
        "x-trace",
      ],
      identityOrganizationPresent: true,
      identityProjectPresent: true,
      identityTeamPaired: true,
      identityTargetType: "TEAM",
    });
  });

  it("reports unpaired team headers and absent target type", () => {
    expect(summarizeOfficialMcpIdentityHeaders({ "Bigmodel-Organization": "o" })).toMatchObject({
      identityTeamPaired: false,
      identityProjectPresent: false,
    });
    const empty = summarizeOfficialMcpIdentityHeaders({});
    // neither present counts as paired (both false) and no target type key is emitted
    expect(empty).toEqual({
      identityHeaderNames: [],
      identityOrganizationPresent: false,
      identityProjectPresent: false,
      identityTeamPaired: true,
    });
    expect(empty).not.toHaveProperty("identityTargetType");
  });
});

describe("official MCP origin trust", () => {
  const expected = "https://api.example.com";

  it("trusts an exact https origin match regardless of plugin id", () => {
    expect(
      isOfficialMcpOriginTrusted({
        origin: expected,
        pluginId: "any-plugin",
        zcodeApiOrigin: expected,
      }),
    ).toEqual({ trusted: true, detail: "ok" });
    expect(
      isOfficialMcpOriginTrusted({
        origin: "https://api.example.com/graphql?x=1",
        pluginId: "",
        zcodeApiOrigin: expected,
      }).trusted,
    ).toBe(true);
    expect(
      isOfficialMcpOriginTrusted({
        origin: "HTTPS://API.EXAMPLE.COM/",
        pluginId: "p",
        zcodeApiOrigin: expected,
      }).trusted,
    ).toBe(true);
    expect(
      isOfficialMcpOriginTrusted({
        origin: `${expected}:443`,
        pluginId: "p",
        zcodeApiOrigin: expected,
      }).trusted,
    ).toBe(true);
  });

  it("rejects mismatched hosts, ports and http origins", () => {
    expect(
      isOfficialMcpOriginTrusted({
        origin: "https://evil.example.com",
        pluginId: "p",
        zcodeApiOrigin: expected,
      }),
    ).toEqual({ trusted: false, detail: "origin_mismatch" });
    expect(
      isOfficialMcpOriginTrusted({
        origin: "https://api.example.com:8443",
        pluginId: "p",
        zcodeApiOrigin: expected,
      }).trusted,
    ).toBe(false);
    expect(
      isOfficialMcpOriginTrusted({
        origin: "http://api.example.com",
        pluginId: "p",
        zcodeApiOrigin: expected,
      }).trusted,
    ).toBe(false);
    expect(
      isOfficialMcpOriginTrusted({ origin: "not a url", pluginId: "p", zcodeApiOrigin: expected })
        .trusted,
    ).toBe(false);
  });

  it("rejects credentialed urls on either side", () => {
    expect(
      isOfficialMcpOriginTrusted({
        origin: "https://user:pass@api.example.com",
        pluginId: "p",
        zcodeApiOrigin: expected,
      }),
    ).toEqual({ trusted: false, detail: "origin_mismatch" });
    expect(
      isOfficialMcpOriginTrusted({
        origin: expected,
        pluginId: "p",
        zcodeApiOrigin: "https://user@api.example.com",
      }),
    ).toEqual({ trusted: false, detail: "zcode_origin_unresolved" });
  });

  it("fails closed when the expected origin is missing, invalid or non-https", () => {
    for (const zcodeApiOrigin of [undefined, "", "not a url", "http://api.example.com"] as const) {
      expect(
        isOfficialMcpOriginTrusted({ origin: expected, pluginId: "p", zcodeApiOrigin }),
      ).toEqual({ trusted: false, detail: "zcode_origin_unresolved" });
    }
  });

  it("reports empty origin input before resolving the expected origin", () => {
    expect(
      isOfficialMcpOriginTrusted({ origin: "  ", pluginId: "p", zcodeApiOrigin: undefined }),
    ).toEqual({
      trusted: false,
      detail: "invalid_input",
    });
    expect(
      isOfficialMcpOriginTrusted({ origin: "", pluginId: "p", zcodeApiOrigin: expected }).trusted,
    ).toBe(false);
  });

  it("registry delegates to the same check and fails closed when the resolver throws", async () => {
    const registry = createOfficialMcpTrustedOriginRegistry({
      resolveZCodeApiOrigin: async () => expected,
    });
    await expect(
      registry.isTrusted({ mcpKey: "k", origin: expected, pluginId: "p" }),
    ).resolves.toEqual({ trusted: true, detail: "ok" });
    await expect(
      registry.isTrusted({ mcpKey: "k", origin: "https://evil.example.com", pluginId: "p" }),
    ).resolves.toEqual({ trusted: false, detail: "origin_mismatch" });

    const throwing = createOfficialMcpTrustedOriginRegistry({
      resolveZCodeApiOrigin: () => {
        throw new Error("settings unavailable");
      },
    });
    await expect(
      throwing.isTrusted({ mcpKey: "k", origin: expected, pluginId: "p" }),
    ).resolves.toEqual({
      trusted: false,
      detail: "zcode_origin_unresolved",
    });

    const rejecting = createOfficialMcpTrustedOriginRegistry({
      resolveZCodeApiOrigin: async () => {
        throw new Error("boom");
      },
    });
    await expect(
      rejecting.isTrusted({ mcpKey: "k", origin: expected, pluginId: "p" }),
    ).resolves.toMatchObject({
      trusted: false,
    });
  });
});

describe("official MCP tool error parsing", () => {
  it("parses known structured tool errors, trimming fields", () => {
    expect(
      parseOfficialMcpToolError(
        JSON.stringify({
          error_code: " quota_exceeded ",
          message: " quota used up ",
          request_id: " req-1 ",
        }),
      ),
    ).toEqual({ code: "quota_exceeded", message: "quota used up", requestId: "req-1" });
    expect(
      parseOfficialMcpToolError(JSON.stringify({ error_code: "coding_plan_required" })),
    ).toEqual({ code: "coding_plan_required" });
  });

  it("omits blank message / request_id instead of emitting empty strings", () => {
    expect(
      parseOfficialMcpToolError(
        JSON.stringify({ error_code: "quota_exceeded", message: "  ", request_id: 42 }),
      ),
    ).toEqual({ code: "quota_exceeded" });
  });

  it.each([
    "plain error text",
    'prefix {"error_code":"quota_exceeded"}',
    "{not json",
    "{}",
    "[]",
    JSON.stringify({ error_code: "internal_error" }),
    JSON.stringify({ error_code: "" }),
    JSON.stringify({ error_code: 503 }),
    JSON.stringify({ message: "quota_exceeded" }),
    "",
    "   ",
  ])("returns undefined for %j", (text) => {
    expect(parseOfficialMcpToolError(text)).toBeUndefined();
  });
});

describe("tool identity normalization", () => {
  it("normalizes known tool names case-insensitively with trimming", () => {
    expect(normalizeZCodeToolName("Read")).toBe("Read");
    expect(normalizeZCodeToolName(" read ")).toBe("Read");
    expect(normalizeZCodeToolName("READ")).toBe("Read");
    expect(normalizeZCodeToolName("web_search")).toBe("web_search");
    expect(normalizeZCodeToolName("WEB_SEARCH")).toBe("web_search");
    expect(normalizeZCodeToolName("mcp__node_repl__js")).toBe("mcp__node_repl__js");
    expect(normalizeZCodeToolName("submit_result")).toBe("submit_result");
    expect(normalizeZCodeToolName("TotallyUnknownTool")).toBeNull();
    expect(normalizeZCodeToolName("")).toBeNull();
    expect(normalizeZCodeToolName("   ")).toBeNull();
    expect(normalizeZCodeToolName(null)).toBeNull();
    expect(normalizeZCodeToolName(undefined)).toBeNull();
  });

  it("maps representative tools to their families, including mcp-prefixed repl names", () => {
    expect(getZCodeToolFamilyForName("Read")).toBe("file-read");
    expect(getZCodeToolFamilyForName("write")).toBe("file-write");
    expect(getZCodeToolFamilyForName("ApplyPatch")).toBe("file-write");
    expect(getZCodeToolFamilyForName("Bash")).toBe("shell");
    expect(getZCodeToolFamilyForName("Grep")).toBe("search");
    expect(getZCodeToolFamilyForName("WebFetch")).toBe("web-fetch");
    expect(getZCodeToolFamilyForName("TodoRead")).toBe("todo");
    expect(getZCodeToolFamilyForName("GoalRead")).toBe("goal");
    expect(getZCodeToolFamilyForName("ReadSessionContext")).toBe("session-context");
    expect(getZCodeToolFamilyForName("AskUserQuestion")).toBe("ask-user-question");
    expect(getZCodeToolFamilyForName("SendMessage")).toBe("message");
    expect(getZCodeToolFamilyForName("TaskStop")).toBe("task-control");
    expect(getZCodeToolFamilyForName("js")).toBe("node-repl");
    expect(getZCodeToolFamilyForName("mcp__node_repl__js_reset")).toBe("node-repl");
    expect(getZCodeToolFamilyForName("Agent")).toBe("agent");
    expect(getZCodeToolFamilyForName("Skill")).toBe("skill");
    expect(getZCodeToolFamilyForName("CreateWorkflow")).toBe("workflow");
    expect(getZCodeToolFamilyForName("AmendWorkflow")).toBe("workflow");
    expect(getZCodeToolFamilyForName("FillWorkflowHole")).toBe("workflow");
    expect(getZCodeToolFamilyForName("submit_result")).toBe("workflow");
    expect(getZCodeToolFamilyForName("nope")).toBeNull();
    expect(getZCodeToolFamilyForName(null)).toBeNull();
  });

  it("treats only Write as the file-content write tool", () => {
    expect(isZCodeFileContentWriteToolName("Write")).toBe(true);
    expect(isZCodeFileContentWriteToolName("write")).toBe(true);
    expect(isZCodeFileContentWriteToolName("Edit")).toBe(false);
    expect(isZCodeFileContentWriteToolName("ApplyPatch")).toBe(false);
    expect(isZCodeFileContentWriteToolName(undefined)).toBe(false);
  });
});

describe("account provider access schemas", () => {
  it("accepts every unavailable reason and access mode, rejects extras", () => {
    for (const reason of [
      "not-authenticated",
      "not-connected",
      "credential-failed",
      "not-entitled",
    ] as const) {
      expect(accountProviderUnavailableReasonSchema.safeParse(reason).success).toBe(true);
    }
    expect(accountProviderUnavailableReasonSchema.safeParse("banned").success).toBe(false);
    for (const mode of [
      "start-plan",
      "individual-coding-plan",
      "team-coding-plan",
      "off-peak",
      "highspeed",
    ] as const) {
      expect(
        zcodeProviderAccountAccessSchema.safeParse({
          type: "zhipu-account",
          accountType: "zai",
          mode,
          entitled: true,
        }).success,
      ).toBe(true);
    }
    expect(
      zcodeProviderAccountAccessSchema.safeParse({
        type: "zhipu-account",
        accountType: "openai",
        mode: "off-peak",
        entitled: true,
      }).success,
    ).toBe(false);
    expect(
      zcodeProviderAccountAccessSchema.safeParse({
        type: "zhipu-account",
        accountType: "bigmodel",
        mode: "off-peak",
        entitled: true,
        productId: "p",
      }).success,
    ).toBe(false);
  });
});

describe("request verification edition policy (disabled edition)", () => {
  it("never reads a config, requires verification, or claims headers in this edition", () => {
    expect(readRequestVerificationConfig(null)).toBeNull();
    expect(readRequestVerificationConfig(undefined)).toBeNull();
    expect(readRequestVerificationConfig({})).toBeNull();
    expect(readValidatedRequestVerificationConfig(null)).toBeNull();
    expect(readValidatedRequestVerificationConfig({})).toBeNull();
    expect(requiresRequestVerification({ mode: "automation" })).toBe(false);
    expect(requiresRequestVerification(undefined)).toBe(false);
    expect(requiresRequestVerification({ mode: "x" }, null)).toBe(false);
    expect(requestVerificationClaimHeaders({})).toEqual({});
    expect(
      allowRequestVerificationHeaders({ Authorization: "Bearer x", "X-Api-Key": "k" }),
    ).toEqual({});
    expect(isRequestVerificationMessage("request_verification_unavailable")).toBe(false);
    expect(summarizeRequestVerificationHeaders({ Authorization: "Bearer x" })).toEqual({});
    expect(requestVerificationDiagnostics({ a: 1 })).toEqual({});
  });

  it("withoutRequestVerificationHeaders returns an unmodified copy", () => {
    const headers = { Authorization: "Bearer x", "Content-Type": "application/json" };
    const copy = withoutRequestVerificationHeaders(headers);
    expect(copy).toEqual(headers);
    expect(copy).not.toBe(headers);
    copy.Authorization = "changed";
    expect(headers.Authorization).toBe("Bearer x");
    expect(withoutRequestVerificationHeaders(undefined)).toEqual({});
  });

  it("pins the disabled-edition constants so an accidental enable is a deliberate diff", () => {
    expect(requestVerificationInteractionAvailable).toBe(false);
    expect(requestSecuritySensitiveHeaders).toEqual([]);
    expect(isRequestSecurityFailure({ code: "x" }, ["x"])).toBe(false);
    expect(requestVerificationReasons).toEqual(["model-request"]);
    expect(REQUEST_VERIFICATION_REQUIRED).toBe("request_verification_unavailable");
    expect(REQUEST_VERIFICATION_CONFIG_NETWORK).toBe("request_verification_config_network");
    expect(requestVerificationTimeoutMessage).toContain("timed out");
  });
});

describe("process diagnostic lines", () => {
  const ERROR_ID = "550e8400-e29b-41d4-a716-446655440000";
  const valid = {
    version: 1,
    errorId: ERROR_ID,
    kind: "uncaughtException",
    origin: "uncaughtException",
    name: "TypeError",
    message: "boom",
    stack: "at somewhere",
    occurredAt: 123,
  };

  it("parses a well-formed diagnostic line", () => {
    expect(
      parseZCodeProcessDiagnostic(`${ZCODE_PROCESS_DIAGNOSTIC_PREFIX}${JSON.stringify(valid)}`),
    ).toEqual(valid);
    const minimal = { ...valid, stack: undefined };
    delete (minimal as Record<string, unknown>).stack;
    expect(
      parseZCodeProcessDiagnostic(`${ZCODE_PROCESS_DIAGNOSTIC_PREFIX}${JSON.stringify(minimal)}`),
    ).toEqual(minimal);
  });

  it("rejects lines without the prefix, malformed json and schema violations", () => {
    expect(parseZCodeProcessDiagnostic(JSON.stringify(valid))).toBeUndefined();
    expect(parseZCodeProcessDiagnostic(`${ZCODE_PROCESS_DIAGNOSTIC_PREFIX}{nope`)).toBeUndefined();
    expect(parseZCodeProcessDiagnostic("")).toBeUndefined();
    expect(
      parseZCodeProcessDiagnostic(
        `${ZCODE_PROCESS_DIAGNOSTIC_PREFIX}${JSON.stringify({ ...valid, extra: 1 })}`,
      ),
    ).toBeUndefined();
    expect(
      parseZCodeProcessDiagnostic(
        `${ZCODE_PROCESS_DIAGNOSTIC_PREFIX}${JSON.stringify({ ...valid, version: 2 })}`,
      ),
    ).toBeUndefined();
    expect(
      parseZCodeProcessDiagnostic(
        `${ZCODE_PROCESS_DIAGNOSTIC_PREFIX}${JSON.stringify({ ...valid, errorId: "nope" })}`,
      ),
    ).toBeUndefined();
    expect(
      parseZCodeProcessDiagnostic(
        `${ZCODE_PROCESS_DIAGNOSTIC_PREFIX}${JSON.stringify({ ...valid, kind: "warning" })}`,
      ),
    ).toBeUndefined();
    expect(
      parseZCodeProcessDiagnostic(
        `${ZCODE_PROCESS_DIAGNOSTIC_PREFIX}${JSON.stringify({ ...valid, occurredAt: -1 })}`,
      ),
    ).toBeUndefined();
    expect(
      parseZCodeProcessDiagnostic(
        `${ZCODE_PROCESS_DIAGNOSTIC_PREFIX}${JSON.stringify({ ...valid, occurredAt: 1.5 })}`,
      ),
    ).toBeUndefined();
  });

  it("enforces the name/message/stack character bounds at their edges", () => {
    const line = (patch: Record<string, unknown>) =>
      `${ZCODE_PROCESS_DIAGNOSTIC_PREFIX}${JSON.stringify({ ...valid, ...patch })}`;
    expect(parseZCodeProcessDiagnostic(line({ name: "n".repeat(128) }))).toBeDefined();
    expect(parseZCodeProcessDiagnostic(line({ name: "n".repeat(129) }))).toBeUndefined();
    expect(parseZCodeProcessDiagnostic(line({ name: "" }))).toBeUndefined();
    expect(parseZCodeProcessDiagnostic(line({ message: "m".repeat(4_000) }))).toBeDefined();
    expect(parseZCodeProcessDiagnostic(line({ message: "m".repeat(4_001) }))).toBeUndefined();
    expect(parseZCodeProcessDiagnostic(line({ stack: "s".repeat(16_000) }))).toBeDefined();
    expect(parseZCodeProcessDiagnostic(line({ stack: "s".repeat(16_001) }))).toBeUndefined();
  });

  it("rejects over-long lines before parsing", () => {
    const huge = `${ZCODE_PROCESS_DIAGNOSTIC_PREFIX}${JSON.stringify({ ...valid, message: "x".repeat(200_000) })}`;
    expect(parseZCodeProcessDiagnostic(huge)).toBeUndefined();
  });
});

describe("log formatting", () => {
  it("formats timestamps with zero padding from local components", () => {
    expect(formatTimestamp(new Date(2026, 0, 5, 9, 7, 3, 42))).toBe("2026-01-05 09:07:03.042");
    expect(formatTimestamp(new Date(2026, 11, 25, 23, 59, 58, 999))).toBe(
      "2026-12-25 23:59:58.999",
    );
    expect(formatTimestamp(new Date(2026, 5, 1, 0, 0, 0, 5))).toBe("2026-06-01 00:00:00.005");
  });

  it("builds prefixes with and without pid (pid 0 still printed)", () => {
    expect(formatLogPrefix("main", 4242)).toMatch(
      /^\[\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{3}\] \[pid:4242\] \[main\]$/,
    );
    expect(formatLogPrefix("renderer")).toMatch(
      /^\[\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{3}\] \[renderer\]$/,
    );
    expect(formatLogPrefix("host", 0)).toContain("[pid:0]");
  });
});

describe("remote resource packages and asset install mode", () => {
  it("normalizes every legacy selection to the full active set, as a fresh copy", () => {
    const full = [...ACTIVE_REMOTE_RESOURCE_PACKAGE_IDS];
    expect(normalizeRemoteResourcePackageSelection()).toEqual(full);
    expect(normalizeRemoteResourcePackageSelection(null)).toEqual(full);
    expect(normalizeRemoteResourcePackageSelection({ selectedPackageIds: [] })).toEqual(full);
    expect(normalizeRemoteResourcePackageSelection({ selectedPackageIds: ["glm"] })).toEqual(full);
    expect(
      normalizeRemoteResourcePackageSelection({ selectedPackageIds: ["bogus-package"] }),
    ).toEqual(full);
    const mutated = normalizeRemoteResourcePackageSelection({ selectedPackageIds: ["glm"] });
    mutated.push("bogus-package" as never);
    expect(normalizeRemoteResourcePackageSelection()).toEqual(full);
  });

  it("classifies known / active / required / optional packages", () => {
    expect(isKnownRemoteResourcePackageId("glm")).toBe(true);
    expect(isKnownRemoteResourcePackageId("nope")).toBe(false);
    expect(isKnownRemoteResourcePackageId("")).toBe(false);
    expect(isRequiredRemoteResourcePackage("server-bundle")).toBe(true);
    expect(isRequiredRemoteResourcePackage("node-runtime")).toBe(true);
    expect(isRequiredRemoteResourcePackage("glm")).toBe(false);
    expect(isActiveRemoteResourcePackage("ripgrep")).toBe(true);
    expect(isActiveRemoteResourcePackage("unknown" as never)).toBe(false);
    expect(REQUIRED_REMOTE_RESOURCE_PACKAGE_IDS).toEqual(["server-bundle", "node-runtime"]);
    expect(OPTIONAL_REMOTE_RESOURCE_PACKAGE_IDS).toContain("glm");
    expect(OPTIONAL_REMOTE_RESOURCE_PACKAGE_IDS).not.toContain("server-bundle");
  });

  it("has no package dependencies, so nothing is selected as a dependency", () => {
    expect(getRemoteResourcePackageDependencies("glm")).toEqual([]);
    expect(getRemoteResourcePackageDependencies("server-bundle")).toEqual([]);
    expect(isRemoteResourcePackageSelectedAsDependency("node-runtime", ["server-bundle"])).toBe(
      false,
    );
    expect(isRemoteResourcePackageSelectedAsDependency("glm", ["glm"])).toBe(false);
    expect(isRemoteResourcePackageSelectedAsDependency("glm", [])).toBe(false);
  });

  it("only accepts the remote-download install mode verbatim", () => {
    expect(DEFAULT_REMOTE_ASSET_INSTALL_MODE).toBe("local-download-upload");
    expect(normalizeRemoteAssetInstallMode("remote-download")).toBe("remote-download");
    expect(normalizeRemoteAssetInstallMode("local-download-upload")).toBe("local-download-upload");
    expect(normalizeRemoteAssetInstallMode(undefined)).toBe("local-download-upload");
    expect(normalizeRemoteAssetInstallMode(null)).toBe("local-download-upload");
    expect(normalizeRemoteAssetInstallMode("carrier-pigeon" as never)).toBe(
      "local-download-upload",
    );
  });
});

describe("wsl user validation", () => {
  it("accepts ordinary usernames and trims surrounding whitespace in the schema", () => {
    expect(isValidWslUser("alice")).toBe(true);
    expect(isValidWslUser(" dev_user-1 ")).toBe(true);
    expect(isValidWslUser("a".repeat(WSL_USER_MAX_LENGTH))).toBe(true);
    expect(wslUserSchema.parse(" alice ")).toBe("alice");
    // empty string is allowed by the schema (means "no user specified")
    expect(wslUserSchema.parse("")).toBe("");
    expect(wslUserSchema.parse("   ")).toBe("");
  });

  it("rejects separators, controls and over-long values", () => {
    expect(isValidWslUser("")).toBe(false);
    expect(isValidWslUser("   ")).toBe(false);
    expect(isValidWslUser("a".repeat(WSL_USER_MAX_LENGTH + 1))).toBe(false);
    expect(isValidWslUser("a:b")).toBe(false);
    expect(isValidWslUser("a/b")).toBe(false);
    expect(isValidWslUser("a\\b")).toBe(false);
    expect(isValidWslUser("a\nb")).toBe(false);
    expect(isValidWslUser("a\tb")).toBe(false);
    expect(wslUserSchema.safeParse("a:b").success).toBe(false);
    expect(wslUserSchema.safeParse("a".repeat(65)).success).toBe(false);
  });
});

describe("sqlite migration contract artifacts", () => {
  it("MigrationChecksumError carries the migration id and a stable name/message", () => {
    const error = new MigrationChecksumError("2024-01-add-index");
    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe("MigrationChecksumError");
    expect(error.message).toBe("Migration checksum mismatch: 2024-01-add-index");
    expect(error.migrationId).toBe("2024-01-add-index");
  });

  it("storage migration report schema is strict and versioned", () => {
    expect(
      storageMigrationReportSchema.safeParse({
        version: 1,
        kind: "storage-migrated",
        applied: ["m1"],
        backupSkipped: true,
      }).success,
    ).toBe(true);
    expect(
      storageMigrationReportSchema.safeParse({
        version: 1,
        kind: "storage-migrated",
        applied: [],
        backupPath: "/backups/x",
        backupSkipped: false,
      }).success,
    ).toBe(true);
    expect(
      storageMigrationReportSchema.safeParse({
        version: 2,
        kind: "storage-migrated",
        applied: [],
        backupSkipped: true,
      }).success,
    ).toBe(false);
    expect(
      storageMigrationReportSchema.safeParse({
        version: 1,
        kind: "storage-migrated",
        applied: [],
        backupSkipped: true,
        extra: 1,
      }).success,
    ).toBe(false);
    expect(
      storageMigrationReportSchema.safeParse({ version: 1, kind: "storage-migrated", applied: [] })
        .success,
    ).toBe(false);
  });
});

describe("official GLM model id normalization", () => {
  it("canonicalizes case for known ids and passes unknown ids through", () => {
    expect(normalizeOfficialGlmModelId("glm-5.2")).toBe("GLM-5.2");
    expect(normalizeOfficialGlmModelId("GLM-5.3-FLASH")).toBe("GLM-5.3-Flash");
    expect(normalizeOfficialGlmModelId("glm-5v-turbo")).toBe("GLM-5V-Turbo");
    expect(normalizeOfficialGlmModelId("some-other-model")).toBe("some-other-model");
    expect(normalizeOfficialGlmModelId("")).toBe("");
  });
});
