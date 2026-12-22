import { describe, expect, it } from "bun:test";
import {
  formatModelPickerValue,
  modelSelectionSchema,
  parseModelPickerValue,
  ZCODE_MODEL_REASONING_SEPARATOR,
} from "../../../packages/shared/src/model-selection.js";
import {
  buildCustomSupplierKey,
  buildGhostSupplierIdentity,
  buildGhostSupplierKey,
  buildNativeSupplierKey,
  CUSTOM_SUPPLIER_KEY_PREFIX,
  GHOST_SUPPLIER_KEY_PREFIX,
  NATIVE_SUPPLIER_KEY_PREFIX,
  normalizeSupplierBaseUrl,
  resolveSupplierKeyFromModelDisplayValue,
} from "../../../packages/shared/src/model-selection-key.js";
import {
  CUSTOM_MODEL_VALUE_PREFIX,
  decodeCustomModelValue,
  encodeCustomModelValue,
} from "../../../packages/shared/src/custom-model-value.js";
import {
  normalizeOfficialGlmModelId,
  OFFICIAL_GLM_MODEL_IDS,
} from "../../../packages/shared/src/official-glm-model-id.js";
import {
  providerFamilyConnectionSelectionSchema,
  providerFamilyConnectionSelectionSettingsSchema,
} from "../../../packages/shared/src/provider-family-connection-selection.js";
import {
  modelExecutionSchema,
  modelExecutionSelectionFallbackReasonSchema,
} from "../../../packages/shared/src/model-execution.js";
import {
  getZCodeAgentAvailableModes,
  getZCodeAgentModeSelectOptions,
} from "../../../packages/shared/src/zcode-agent-model-state.js";
import { agentProfileSchema } from "../../../packages/shared/src/subagent-profile.js";
import {
  resolveSubagentRuntimeProfiles,
  subagentRuntimeConfigSchema,
  subagentRuntimeStateSchema,
  type SubagentRuntimeState,
} from "../../../packages/shared/src/subagent-runtime-config.js";
import { createAgentStateId } from "../../../packages/shared/src/subagents-types.js";
import type { AgentProfile } from "../../../packages/shared/src/subagent-profile.js";

describe("modelSelectionSchema", () => {
  it("trims provider/model/reasoning and allows a bare selection", () => {
    expect(modelSelectionSchema.parse({ providerId: "  glm ", modelId: " GLM-5.2 " })).toEqual({
      providerId: "glm",
      modelId: "GLM-5.2",
    });
    expect(
      modelSelectionSchema.parse({
        providerId: "glm",
        modelId: "GLM-5.2",
        options: { reasoningLevel: " high " },
      }),
    ).toEqual({ providerId: "glm", modelId: "GLM-5.2", options: { reasoningLevel: "high" } });
    expect(modelSelectionSchema.parse({ providerId: "glm", modelId: "m", options: {} })).toEqual({
      providerId: "glm",
      modelId: "m",
      options: {},
    });
  });

  it("rejects empty, blank, missing and unknown fields strictly", () => {
    const bad: unknown[] = [
      { providerId: "", modelId: "m" },
      { providerId: "  ", modelId: "m" },
      { providerId: "p", modelId: "" },
      { providerId: "p", modelId: "  " },
      { providerId: "p" },
      { modelId: "m" },
      { providerId: "p", modelId: "m", options: { reasoningLevel: " " } },
      { providerId: "p", modelId: "m", options: { reasoningLevel: 3 } },
      { providerId: "p", modelId: "m", extra: 1 },
      { providerId: "p", modelId: "m", options: { reasoningLevel: "high", extra: 1 } },
      { providerId: 7, modelId: "m" },
      null,
      "p/m",
    ];
    for (const value of bad) {
      expect(modelSelectionSchema.safeParse(value).success, JSON.stringify(value)).toBe(false);
    }
  });
});

describe("model picker value formatting and parsing", () => {
  it("formats undefined as empty and joins provider/model with optional reasoning", () => {
    expect(formatModelPickerValue(undefined)).toBe("");
    expect(formatModelPickerValue({ providerId: "p", modelId: "m" })).toBe("p/m");
    expect(formatModelPickerValue({ providerId: "p", modelId: "m", options: {} })).toBe("p/m");
    expect(
      formatModelPickerValue({ providerId: "p", modelId: "m", options: { reasoningLevel: "" } }),
    ).toBe("p/m");
    expect(
      formatModelPickerValue({
        providerId: "p",
        modelId: "m",
        options: { reasoningLevel: "high" },
      }),
    ).toBe(`p/m${ZCODE_MODEL_REASONING_SEPARATOR}high`);
  });

  it("round-trips formatted values, keeping slashes inside the model id", () => {
    const plain = { providerId: "account:zai-start-plan", modelId: "GLM-5.2" } as const;
    expect(parseModelPickerValue(formatModelPickerValue(plain))).toEqual(plain);
    const withReasoning = {
      providerId: "glm",
      modelId: "GLM-5.2",
      options: { reasoningLevel: "high" },
    } as const;
    expect(parseModelPickerValue(formatModelPickerValue(withReasoning))).toEqual(withReasoning);
    expect(parseModelPickerValue("  glm/vendor/model-x  ")).toEqual({
      providerId: "glm",
      modelId: "vendor/model-x",
    });
    expect(parseModelPickerValue("glm/model$high$deeper")).toEqual({
      providerId: "glm",
      modelId: "model",
      options: { reasoningLevel: "high$deeper" },
    });
  });

  it("treats a leading or trailing reasoning separator as part of the model id", () => {
    expect(parseModelPickerValue("glm/$high")).toEqual({ providerId: "glm", modelId: "$high" });
    expect(parseModelPickerValue("glm/model$")).toEqual({ providerId: "glm", modelId: "model$" });
    expect(parseModelPickerValue("glm/$")).toEqual({ providerId: "glm", modelId: "$" });
  });

  it("throws without a provider segment and rejects an empty model through the schema", () => {
    for (const bad of ["", "   ", "no-slash", "/model", "  /model"]) {
      expect(() => parseModelPickerValue(bad), JSON.stringify(bad)).toThrow(/缺少 Provider/);
    }
    expect(() => parseModelPickerValue("glm/")).toThrow();
    expect(() => parseModelPickerValue("glm/   ")).toThrow();
  });
});

describe("custom model values", () => {
  it("round-trips provider ids and model names containing separators and unicode", () => {
    const cases: Array<[string, string]> = [
      ["my-provider", "my-model"],
      ["prov:ider/with?chars", "model:with/slash?and&amps"],
      ["提供方", "模型 名"],
      ["p%", "100% $x"],
    ];
    for (const [providerId, modelName] of cases) {
      const encoded = encodeCustomModelValue(providerId, modelName);
      expect(encoded.startsWith(CUSTOM_MODEL_VALUE_PREFIX)).toBe(true);
      expect(decodeCustomModelValue(encoded)).toEqual({ providerId, modelName });
      expect(decodeCustomModelValue(encodeCustomModelValue(providerId))).toEqual({ providerId });
    }
  });

  it("omits the model segment for empty model names", () => {
    expect(encodeCustomModelValue("p")).toBe("custom:p");
    expect(encodeCustomModelValue("p", "")).toBe("custom:p");
    expect(encodeCustomModelValue("p", undefined)).toBe("custom:p");
  });

  it("decodes non-custom values to null and tolerates malformed escapes", () => {
    expect(decodeCustomModelValue("glm/model")).toBeNull();
    expect(decodeCustomModelValue("")).toBeNull();
    expect(decodeCustomModelValue("custom")).toBeNull();
    expect(decodeCustomModelValue("custom:")).toEqual({ providerId: "" });
    expect(decodeCustomModelValue("custom:p:")).toEqual({ providerId: "p", modelName: "" });
    expect(decodeCustomModelValue("custom:p:a:b")).toEqual({ providerId: "p", modelName: "a:b" });
    expect(decodeCustomModelValue("custom:%E0%A4%A")).toEqual({ providerId: "%E0%A4%A" });
    expect(decodeCustomModelValue("custom:p:%E0%A4%A")).toEqual({
      providerId: "p",
      modelName: "%E0%A4%A",
    });
  });
});

describe("supplier keys", () => {
  it("normalises base urls by trimming and stripping only trailing slashes", () => {
    expect(normalizeSupplierBaseUrl("  https://api.example.com/v1///  ")).toBe(
      "https://api.example.com/v1",
    );
    expect(normalizeSupplierBaseUrl("https://api.example.com")).toBe("https://api.example.com");
    expect(normalizeSupplierBaseUrl("///")).toBe("");
    expect(normalizeSupplierBaseUrl("")).toBe("");
    expect(normalizeSupplierBaseUrl(" https://a//b/// ")).toBe("https://a//b");
  });

  it("builds native and custom supplier keys with trimmed custom ids", () => {
    expect(buildNativeSupplierKey("glm")).toBe(`${NATIVE_SUPPLIER_KEY_PREFIX}glm`);
    expect(buildCustomSupplierKey("  mine ")).toBe(`${CUSTOM_SUPPLIER_KEY_PREFIX}mine`);
    expect(buildCustomSupplierKey("mine")).not.toBe(buildNativeSupplierKey("glm"));
  });

  it("encodes ghost identities and hashes over-long ones deterministically", () => {
    expect(buildGhostSupplierIdentity("  ")).toBe("unknown");
    expect(buildGhostSupplierIdentity("")).toBe("unknown");
    expect(buildGhostSupplierIdentity("https://x/y:z")).toBe(encodeURIComponent("https://x/y:z"));
    expect(buildGhostSupplierIdentity("  padded  ")).toBe("padded");

    const longA = `https://gateway.example.com/${"a".repeat(200)}`;
    const longB = `https://gateway.example.com/${"b".repeat(200)}`;
    const hashed = buildGhostSupplierIdentity(longA);
    expect(hashed).toMatch(/^hash=[0-9a-f]{12}$/);
    expect(hashed.length).toBeLessThanOrEqual(20);
    expect(buildGhostSupplierIdentity(longA)).toBe(hashed);
    expect(buildGhostSupplierIdentity(longB)).not.toBe(hashed);

    const key = buildGhostSupplierKey("glm", "mismatch", "raw identity");
    expect(key).toBe(
      `${GHOST_SUPPLIER_KEY_PREFIX}glm:mismatch:${encodeURIComponent("raw identity")}`,
    );
    expect(buildGhostSupplierKey("glm", "providers-not-ready", longA)).toMatch(
      /^ghost:glm:providers-not-ready:hash=[0-9a-f]{12}$/,
    );
  });

  it("resolves display values to a custom supplier only when a provider id decodes", () => {
    expect(
      resolveSupplierKeyFromModelDisplayValue("glm", encodeCustomModelValue("mine", "m")),
    ).toBe("custom:mine");
    expect(resolveSupplierKeyFromModelDisplayValue("glm", encodeCustomModelValue("  mine  "))).toBe(
      "custom:mine",
    );
    expect(resolveSupplierKeyFromModelDisplayValue("glm", "GLM-5.2")).toBe("native:glm");
    expect(resolveSupplierKeyFromModelDisplayValue("glm", undefined)).toBe("native:glm");
    expect(resolveSupplierKeyFromModelDisplayValue("glm", true)).toBe("native:glm");
    expect(resolveSupplierKeyFromModelDisplayValue("glm", false)).toBe("native:glm");
    expect(resolveSupplierKeyFromModelDisplayValue("glm", "custom:")).toBe("native:glm");
    expect(resolveSupplierKeyFromModelDisplayValue("glm", "custom:%20")).toBe("custom:");
  });
});

describe("official GLM model ids", () => {
  it("canonicalises every listed id case-insensitively and idempotently", () => {
    expect(new Set(OFFICIAL_GLM_MODEL_IDS).size).toBe(OFFICIAL_GLM_MODEL_IDS.length);
    for (const id of OFFICIAL_GLM_MODEL_IDS) {
      expect(normalizeOfficialGlmModelId(id)).toBe(id);
      expect(normalizeOfficialGlmModelId(id.toLowerCase())).toBe(id);
      expect(normalizeOfficialGlmModelId(id.toUpperCase())).toBe(id);
    }
  });

  it("leaves unknown, padded and empty ids untouched", () => {
    expect(normalizeOfficialGlmModelId("some-other-model")).toBe("some-other-model");
    expect(normalizeOfficialGlmModelId(" glm-5.2 ")).toBe(" glm-5.2 ");
    expect(normalizeOfficialGlmModelId("")).toBe("");
    expect(normalizeOfficialGlmModelId("GLM-9.9")).toBe("GLM-9.9");
  });
});

describe("provider family connection selections", () => {
  it("accepts each plan kind and requires team scope fields", () => {
    expect(providerFamilyConnectionSelectionSchema.parse({ kind: "start-plan" })).toEqual({
      kind: "start-plan",
    });
    expect(
      providerFamilyConnectionSelectionSchema.parse({ kind: "individual-coding-plan" }),
    ).toEqual({
      kind: "individual-coding-plan",
    });
    expect(
      providerFamilyConnectionSelectionSchema.parse({
        kind: "team-coding-plan",
        productId: " prod ",
        organizationId: "org",
        projectId: "proj",
      }),
    ).toEqual({
      kind: "team-coding-plan",
      productId: "prod",
      organizationId: "org",
      projectId: "proj",
    });
    const bad: unknown[] = [
      { kind: "team-coding-plan", productId: "p", organizationId: "o" },
      { kind: "team-coding-plan", productId: " ", organizationId: "o", projectId: "x" },
      { kind: "start-plan", productId: "p" },
      { kind: "api-key" },
      {},
      null,
    ];
    for (const value of bad) {
      expect(
        providerFamilyConnectionSelectionSchema.safeParse(value).success,
        JSON.stringify(value),
      ).toBe(false);
    }
  });

  it("validates per-family settings and strips unknown families on parse", () => {
    expect(providerFamilyConnectionSelectionSettingsSchema.parse({})).toEqual({});
    expect(
      providerFamilyConnectionSelectionSettingsSchema.parse({
        zai: { kind: "start-plan" },
        bigmodel: { kind: "team-coding-plan", productId: "p", organizationId: "o", projectId: "x" },
      }),
    ).toEqual({
      zai: { kind: "start-plan" },
      bigmodel: { kind: "team-coding-plan", productId: "p", organizationId: "o", projectId: "x" },
    });
    expect(
      providerFamilyConnectionSelectionSettingsSchema.parse({ other: { kind: "start-plan" } }),
    ).toEqual({});
    expect(
      providerFamilyConnectionSelectionSettingsSchema.safeParse({ zai: { kind: "bogus" } }).success,
    ).toBe(false);
    expect(providerFamilyConnectionSelectionSettingsSchema.safeParse(null).success).toBe(false);
  });
});

describe("modelExecutionSchema", () => {
  const hex64 = "a".repeat(64);

  it("accepts a minimal execution and each optional block", () => {
    expect(modelExecutionSchema.parse({ selectionScope: "execution" })).toEqual({
      selectionScope: "execution",
    });
    expect(
      modelExecutionSchema.parse({
        selectionScope: "execution",
        memoryExtraction: "skip",
        offPeak: { executionId: "e1", ticketId: "t1", providerErrorCode: "3102" },
        requestAuth: {
          apiKey: "k",
          apiKeyId: " id ",
          accountScope: hex64,
          headers: { "x-a": "1" },
        },
        subagents: { foregroundModel: "submission", background: "deny" },
      }),
    ).toMatchObject({
      requestAuth: { apiKeyId: "id", accountScope: hex64 },
      subagents: { background: "deny" },
    });
    expect(
      modelExecutionSchema.parse({
        selectionScope: "execution",
        subagents: { foregroundModel: "submission", background: "allow" },
      }).subagents?.background,
    ).toBe("allow");
  });

  it("enforces strict shapes, literals and account-scope format", () => {
    const bad: unknown[] = [
      {},
      { selectionScope: "session" },
      { selectionScope: "execution", memoryExtraction: "run" },
      { selectionScope: "execution", memoryExtraction: "skip", extra: 1 },
      {
        selectionScope: "execution",
        offPeak: { executionId: "", ticketId: "t", providerErrorCode: "c" },
      },
      { selectionScope: "execution", offPeak: { executionId: "e", ticketId: "t" } },
      {
        selectionScope: "execution",
        offPeak: { executionId: "e", ticketId: "t", providerErrorCode: "c", extra: 1 },
      },
      { selectionScope: "execution", requestAuth: { apiKey: "" } },
      { selectionScope: "execution", requestAuth: { apiKeyId: "  " } },
      { selectionScope: "execution", requestAuth: { accountScope: "a".repeat(63) } },
      { selectionScope: "execution", requestAuth: { accountScope: "A".repeat(64) } },
      { selectionScope: "execution", requestAuth: { accountScope: "g".repeat(64) } },
      { selectionScope: "execution", requestAuth: { headers: { "": "v" } } },
      { selectionScope: "execution", requestAuth: { headers: { k: "" } } },
      { selectionScope: "execution", requestAuth: { apiKey: "k", extra: 1 } },
      {
        selectionScope: "execution",
        subagents: { foregroundModel: "session", background: "deny" },
      },
      {
        selectionScope: "execution",
        subagents: { foregroundModel: "submission", background: "ask" },
      },
    ];
    for (const value of bad) {
      expect(modelExecutionSchema.safeParse(value).success, JSON.stringify(value)).toBe(false);
    }
  });

  it("requires ordered fallback rules with known reasons and a valid optional target", () => {
    for (const reason of [
      "highspeed_card_expired",
      "highspeed_request_failed",
      "highspeed_selection_unavailable",
    ]) {
      expect(modelExecutionSelectionFallbackReasonSchema.parse(reason)).toBe<typeof reason>(reason);
      expect(
        modelExecutionSchema.parse({
          selectionScope: "execution",
          selectionFallback: { providerId: "p", rules: [{ reason }] },
        }).selectionFallback?.rules[0]?.reason,
      ).toBe<typeof reason>(reason);
    }
    expect(
      modelExecutionSchema.parse({
        selectionScope: "execution",
        selectionFallback: {
          providerId: "p",
          rules: [{ reason: "highspeed_card_expired", providerErrorCode: "3402" }],
          target: { providerId: "t", modelId: "m" },
        },
      }).selectionFallback?.target,
    ).toEqual({ providerId: "t", modelId: "m" });

    const bad: unknown[] = [
      {
        selectionScope: "execution",
        selectionFallback: { providerId: "", rules: [{ reason: "highspeed_card_expired" }] },
      },
      { selectionScope: "execution", selectionFallback: { providerId: "p", rules: [] } },
      {
        selectionScope: "execution",
        selectionFallback: { providerId: "p", rules: [{ reason: "timeout" }] },
      },
      {
        selectionScope: "execution",
        selectionFallback: {
          providerId: "p",
          rules: [{ reason: "highspeed_card_expired", providerErrorCode: "" }],
        },
      },
      {
        selectionScope: "execution",
        selectionFallback: {
          providerId: "p",
          rules: [{ reason: "highspeed_card_expired", extra: 1 }],
        },
      },
      {
        selectionScope: "execution",
        selectionFallback: {
          providerId: "p",
          rules: [{ reason: "highspeed_card_expired" }],
          target: { providerId: "", modelId: "m" },
        },
      },
      {
        selectionScope: "execution",
        selectionFallback: {
          providerId: "p",
          rules: [{ reason: "highspeed_card_expired" }],
          extra: 1,
        },
      },
    ];
    for (const value of bad) {
      expect(modelExecutionSchema.safeParse(value).success, JSON.stringify(value)).toBe(false);
    }
    expect(modelExecutionSelectionFallbackReasonSchema.safeParse("other").success).toBe(false);
  });
});

describe("zcode agent modes", () => {
  it("offers the four modes in order as select options and full infos", () => {
    expect(getZCodeAgentModeSelectOptions()).toEqual([
      { value: "build", name: "Ask before changes", description: "Ask before each file changes." },
      { value: "guarded", name: "Autonomous mode", description: "Ask when there’s risk" },
      {
        value: "plan",
        name: "Plan mode",
        description: "Inspect the code and present a plan before editing.",
      },
      {
        value: "yolo",
        name: "Full access",
        description: "Edit and run commands with fewer confirmations.",
      },
    ]);
    const modes = getZCodeAgentAvailableModes();
    expect(modes.map((m) => m.id)).toEqual(["build", "guarded", "plan", "yolo"]);
    for (const mode of modes) {
      expect(mode.name.length).toBeGreaterThan(0);
      expect((mode.description ?? "").length).toBeGreaterThan(0);
    }
  });

  it("returns fresh copies callers may mutate without polluting later calls", () => {
    const first = getZCodeAgentAvailableModes();
    const mutated = first[0];
    if (mutated) mutated.name = "mutated";
    first.push({ id: "build", name: "x", description: "y" });
    const second = getZCodeAgentAvailableModes();
    expect(second).toHaveLength(4);
    expect(second[0]?.name).toBe("Ask before changes");
    expect(getZCodeAgentModeSelectOptions()).not.toBe(getZCodeAgentModeSelectOptions());
  });
});

describe("subagent profile and runtime config schemas", () => {
  const profile = {
    name: "reviewer",
    description: "Reviews code",
    source: "user",
    systemPrompt: "Review.",
  } as const;

  it("accepts a full profile, trims nothing implicitly beyond schema rules, and rejects extras", () => {
    expect(
      agentProfileSchema.parse({
        ...profile,
        color: "cyan",
        permissionMode: "plan",
        memory: "project",
        maxTurns: 3,
        background: true,
        tools: ["Read"],
        modelSelection: { providerId: "glm", modelId: "GLM-5.2" },
      }),
    ).toMatchObject({ name: "reviewer", color: "cyan", maxTurns: 3 });
    const bad: unknown[] = [
      { ...profile, name: "" },
      { ...profile, description: 1 },
      { ...profile, source: "plugin" },
      { ...profile, color: "magenta" },
      { ...profile, permissionMode: "yolo" },
      { ...profile, memory: "workspace" },
      { ...profile, maxTurns: 0 },
      { ...profile, maxTurns: 1.5 },
      { ...profile, tools: "Read" },
      { ...profile, permissionModeRestrictOnly: true },
      { ...profile, modelSelection: { providerId: "", modelId: "m" } },
    ];
    for (const value of bad) {
      expect(agentProfileSchema.safeParse(value).success, JSON.stringify(value)).toBe(false);
    }
  });

  it("validates runtime state and both config kinds, refusing builtin profiles in ready snapshots", () => {
    const selection = { providerId: "glm", modelId: "GLM-5.2" };
    expect(
      subagentRuntimeStateSchema.parse({
        disabledAgentIds: ["user:user:reviewer"],
        builtInModelSelectionOverrides: { Explore: selection },
        pluginAgentModelSelectionOverrides: { "plugin:acme:rev": selection },
      }),
    ).toMatchObject({ disabledAgentIds: ["user:user:reviewer"] });
    expect(
      subagentRuntimeStateSchema.safeParse({
        disabledAgentIds: [],
        builtInModelSelectionOverrides: { Unknown: selection },
        pluginAgentModelSelectionOverrides: {},
      }).success,
    ).toBe(false);
    expect(
      subagentRuntimeStateSchema.safeParse({
        disabledAgentIds: [],
        builtInModelSelectionOverrides: {},
      }).success,
    ).toBe(false);

    const ready = {
      kind: "ready",
      profiles: [{ ...profile }],
      builtInModelSelectionOverrides: {},
      pluginAgentModelSelectionOverrides: {},
    };
    expect(subagentRuntimeConfigSchema.parse(ready).kind).toBe("ready");
    expect(subagentRuntimeConfigSchema.parse({ kind: "built-in-fallback" }).kind).toBe(
      "built-in-fallback",
    );
    expect(
      subagentRuntimeConfigSchema.safeParse({
        ...ready,
        profiles: [{ ...profile, source: "built-in" }],
      }).success,
    ).toBe(false);
    expect(subagentRuntimeConfigSchema.safeParse({ ...ready, kind: "loading" }).success).toBe(
      false,
    );
    expect(
      subagentRuntimeConfigSchema.safeParse({ kind: "built-in-fallback", profiles: [] }).success,
    ).toBe(false);
  });

  it("filters only disabled user profiles and passes overrides through untouched", () => {
    const userProfile: AgentProfile = { ...profile };
    const projectProfile: AgentProfile = { ...profile, name: "builder", source: "project" };
    const builtinProfile: AgentProfile = { ...profile, name: "Explore", source: "built-in" };
    const disabledId = createAgentStateId({ name: "Reviewer", scope: "user", source: "user" });
    expect(disabledId).toBe("user:user:reviewer");

    const state: SubagentRuntimeState = {
      disabledAgentIds: [disabledId],
      builtInModelSelectionOverrides: { Explore: { providerId: "glm", modelId: "GLM-5.2" } },
      pluginAgentModelSelectionOverrides: {},
    };
    const resolved = resolveSubagentRuntimeProfiles(
      [userProfile, projectProfile, builtinProfile],
      state,
    );
    expect(resolved.profiles.map((p) => p.name)).toEqual(["builder", "Explore"]);
    expect(resolved.builtInModelSelectionOverrides).toBe(state.builtInModelSelectionOverrides);
    expect(resolved.pluginAgentModelSelectionOverrides).toBe(
      state.pluginAgentModelSelectionOverrides,
    );

    // Same name under project scope is a different state id and stays enabled.
    const projectDisabled = resolveSubagentRuntimeProfiles([projectProfile], {
      ...state,
      disabledAgentIds: [
        createAgentStateId({ name: "builder", scope: "workspace", source: "user" }),
      ],
    });
    expect(projectDisabled.profiles).toHaveLength(1);
    expect(resolveSubagentRuntimeProfiles([], state).profiles).toEqual([]);
  });
});
