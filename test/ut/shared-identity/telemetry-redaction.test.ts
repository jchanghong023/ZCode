import { describe, expect, it } from "bun:test";
import {
  redactTelemetryText,
  redactTelemetryUrl,
  resolveTelemetryModelId,
  resolveTelemetryProviderScope,
  sanitizeTelemetryModelValue,
  TELEMETRY_SAFE_BUILTIN_MODEL_IDS,
  TELEMETRY_TEXT_MAX_LENGTH,
} from "../../../packages/shared/src/telemetryRedaction.js";
import { encodeCustomModelValue } from "../../../packages/shared/src/custom-model-value.js";
import { BUILTIN_MODEL_PROVIDER_IDS } from "../../../packages/shared/src/model-provider-types.js";

describe("redactTelemetryText", () => {
  it("returns empty string for missing / non-string / empty input", () => {
    expect(redactTelemetryText(undefined)).toBe("");
    expect(redactTelemetryText(null)).toBe("");
    expect(redactTelemetryText("")).toBe("");
  });

  it("strips url query and fragment via url redaction", () => {
    const out = redactTelemetryText(
      "failed at https://api.example.test/v1/chat?api_key=sek&x=1#frag end",
    );
    expect(out).toContain("https://api.example.test/v1/chat");
    expect(out).not.toContain("sek");
    expect(out).not.toContain("frag");
    expect(out).not.toContain("api_key=");
  });

  it("redacts authorization values, bearer/basic schemes and sensitive fields", () => {
    expect(redactTelemetryText("Authorization: Bearer abc.def-123")).toBe(
      "Authorization: {redacted}",
    );
    expect(redactTelemetryText("authorization=Basic dXNlcg==")).toContain("{redacted}");
    expect(redactTelemetryText("token: abc.def")).toBe("token: {redacted}");
    expect(redactTelemetryText("?password=hunter2&ok=1")).not.toContain("hunter2");
    expect(redactTelemetryText("seen Bearer sk-live-1234567890 done")).toContain(
      "Bearer {redacted}",
    );
  });

  it("redacts well-known secret token shapes", () => {
    expect(redactTelemetryText("key sk-1234567890abcdef end")).toContain("{secret}");
    expect(redactTelemetryText("key pk-1234567890ab end")).toContain("{secret}");
    expect(redactTelemetryText(`short sk-abc end`)).toBe("short sk-abc end");
    expect(redactTelemetryText(`ghp_${"a".repeat(20)} end`)).toContain("{secret}");
    expect(redactTelemetryText("AKIAIOSFODNN7EXAMPLE here")).toContain("{secret}");
    expect(redactTelemetryText(`AIza${"a".repeat(32)} here`)).toContain("{secret}");
  });

  it("redacts emails and local absolute paths", () => {
    expect(redactTelemetryText("mail alice@example.com now")).toBe("mail {email} now");
    expect(redactTelemetryText("open /Users/alice/proj/file.ts failed")).toBe("open {path} failed");
    expect(redactTelemetryText("open /home/bob/x/y failed")).toContain("{path}");
    expect(redactTelemetryText("open /tmp/build123/out.log failed")).toContain("{path}");
    expect(redactTelemetryText("open C:\\Users\\alice\\proj\\f.ts failed")).toContain("{path}");
    expect(redactTelemetryText("open C:\\Users\\alice\\proj\\f.ts failed")).not.toContain("alice");
  });

  it("normalizes control characters and collapses whitespace", () => {
    expect(redactTelemetryText("ab\t\nc   d")).toBe("a b c d");
  });

  it("bounds output by maxLength option and the 2048 default", () => {
    expect(TELEMETRY_TEXT_MAX_LENGTH).toBe(2_048);
    expect(redactTelemetryText("x".repeat(5_000))).toHaveLength(2_048);
    expect(redactTelemetryText("abcdefghij".repeat(10), { maxLength: 12 })).toBe("abcdefghijab");
    expect(redactTelemetryText("short", { maxLength: 100 })).toBe("short");
  });

  it("does not scan past the 4096 scan limit before truncating to maxLength", () => {
    const out = redactTelemetryText(`${"a".repeat(4_100)} alice@example.com`);
    expect(out).not.toContain("alice@example.com");
    expect(out.length).toBeLessThanOrEqual(2_048);
  });

  it("leaves ordinary prose untouched (after whitespace normalization)", () => {
    expect(redactTelemetryText("workspace session started")).toBe("workspace session started");
  });
});

describe("redactTelemetryUrl", () => {
  it("returns unknown for empty or unparseable non-url text", () => {
    expect(redactTelemetryUrl(undefined)).toBe("unknown");
    expect(redactTelemetryUrl(null)).toBe("unknown");
    expect(redactTelemetryUrl("  ")).toBe("unknown");
    expect(redactTelemetryUrl("!!!")).toBe("unknown");
    expect(redactTelemetryUrl("hello world")).toBe("unknown");
    expect(redactTelemetryUrl("https://")).toBe("unknown");
  });

  it("keeps only a scheme marker for blob/data urls", () => {
    expect(redactTelemetryUrl("blob:https://x.test/123")).toBe("blob");
    expect(redactTelemetryUrl("data:text/plain;base64,SGVsbG8=")).toBe("data");
  });

  it("collapses file urls, windows paths and posix absolute paths to local_file", () => {
    expect(redactTelemetryUrl("file:///Users/alice/x")).toBe("local_file");
    expect(redactTelemetryUrl("C:\\Users\\alice\\x")).toBe("local_file");
    expect(redactTelemetryUrl("D:/work/x")).toBe("local_file");
    expect(redactTelemetryUrl("/opt/app/bin/tool")).toBe("local_file");
    expect(redactTelemetryUrl("/etc/hosts")).toBe("local_file");
  });

  it("keeps protocol, host and normal route, dropping query and fragment", () => {
    expect(redactTelemetryUrl("https://API.Example.Test:8443/v1/chat?token=sek#frag")).toBe(
      "https://api.example.test:8443/v1/chat",
    );
    expect(redactTelemetryUrl("http://h.test/a/b?x=1")).toBe("http://h.test/a/b");
  });

  it("redacts high-cardinality route segments", () => {
    expect(redactTelemetryUrl("https://h.test/users/1234567/profile")).toBe(
      "https://h.test/users/{segment}/profile",
    );
    expect(redactTelemetryUrl("https://h.test/users/alice@example.com/x")).toContain("{segment}");
    expect(redactTelemetryUrl("https://h.test/t/0123456789abcdef0123/x")).toContain("{segment}");
    expect(redactTelemetryUrl("https://h.test/t/550e8400-e29b-41d4-a716-446655440000/x")).toContain(
      "{segment}",
    );
    // short numeric segments survive
    expect(redactTelemetryUrl("https://h.test/v1/items/42")).toBe("https://h.test/v1/items/42");
  });

  it("truncates over-long route segments to 128 chars", () => {
    const out = redactTelemetryUrl(`https://h.test/${"s".repeat(200)}/tail`);
    expect(out).toContain("s".repeat(128));
    expect(out).not.toContain("s".repeat(129));
    expect(out.endsWith("/tail")).toBe(true);
  });

  it("treats a bare host[:port][/path] as https", () => {
    expect(redactTelemetryUrl("example.com/path?x=1")).toBe("https://example.com/path");
    expect(redactTelemetryUrl("example.com:8443/a")).toBe("https://example.com:8443/a");
    expect(redactTelemetryUrl("example.com")).toBe("https://example.com/");
  });
});

describe("telemetry provider scope and model identity", () => {
  it("keeps builtin provider ids verbatim and collapses custom/unknown", () => {
    expect(resolveTelemetryProviderScope(BUILTIN_MODEL_PROVIDER_IDS.zaiStartPlan)).toEqual({
      providerId: BUILTIN_MODEL_PROVIDER_IDS.zaiStartPlan,
      providerScope: "builtin",
    });
    expect(resolveTelemetryProviderScope("  account:bigmodel-team-coding-plan ")).toEqual({
      providerId: "account:bigmodel-team-coding-plan",
      providerScope: "builtin",
    });
    // "zai"/"bigmodel" are OAuth ids, not builtin model provider ids
    expect(resolveTelemetryProviderScope("zai")).toEqual({
      providerId: "custom",
      providerScope: "custom",
    });
    expect(resolveTelemetryProviderScope("my-private-provider")).toEqual({
      providerId: "custom",
      providerScope: "custom",
    });
    expect(resolveTelemetryProviderScope("")).toEqual({ providerId: "", providerScope: "unknown" });
    expect(resolveTelemetryProviderScope(null)).toEqual({
      providerId: "",
      providerScope: "unknown",
    });
    expect(resolveTelemetryProviderScope(undefined)).toEqual({
      providerId: "",
      providerScope: "unknown",
    });
  });

  it("resolveTelemetryModelId gates on scope and the builtin whitelist", () => {
    expect(resolveTelemetryModelId("unknown", "GLM-5.2")).toBe("");
    expect(resolveTelemetryModelId("builtin", "")).toBe("");
    expect(resolveTelemetryModelId("builtin", null)).toBe("");
    expect(resolveTelemetryModelId("builtin", "  ")).toBe("");
    expect(resolveTelemetryModelId("custom", "GLM-5.2")).toBe("custom");
    expect(resolveTelemetryModelId("custom", "anything")).toBe("custom");
    expect(resolveTelemetryModelId("builtin", "GLM-5.2")).toBe("glm-5.2");
    expect(resolveTelemetryModelId("builtin", "glm-5.3-flash")).toBe("glm-5.3-flash");
    expect(resolveTelemetryModelId("builtin", "my-own-model")).toBe("custom");
  });

  it("strips provider/model composites and custom: encodings before the whitelist check", () => {
    expect(resolveTelemetryModelId("builtin", "account:zai-start-plan/GLM-5")).toBe("glm-5");
    expect(resolveTelemetryModelId("builtin", "someone/GLM-5.1")).toBe("glm-5.1");
    expect(resolveTelemetryModelId("builtin", "someone/not-allowed")).toBe("custom");
    expect(
      resolveTelemetryModelId(
        "builtin",
        encodeCustomModelValue("account:zai-start-plan", "GLM-5V-Turbo"),
      ),
    ).toBe("glm-5v-turbo");
  });

  it("sanitizeTelemetryModelValue handles bare, composite and custom: forms", () => {
    expect(sanitizeTelemetryModelValue(undefined)).toBe("");
    expect(sanitizeTelemetryModelValue(null)).toBe("");
    expect(sanitizeTelemetryModelValue("  ")).toBe("");
    expect(sanitizeTelemetryModelValue("GLM-4.7")).toBe("glm-4.7");
    expect(sanitizeTelemetryModelValue("totally-custom-model")).toBe("custom");
    expect(sanitizeTelemetryModelValue(`${BUILTIN_MODEL_PROVIDER_IDS.zaiStartPlan}/GLM-5.3`)).toBe(
      "glm-5.3",
    );
    expect(sanitizeTelemetryModelValue("my-provider/GLM-5.3")).toBe("custom");
    expect(sanitizeTelemetryModelValue(encodeCustomModelValue("my-provider", "GLM-5.3"))).toBe(
      "custom",
    );
    expect(
      sanitizeTelemetryModelValue(
        encodeCustomModelValue(BUILTIN_MODEL_PROVIDER_IDS.bigmodelStartPlan, "GLM-5.2"),
      ),
    ).toBe("glm-5.2");
    // custom: encoding without a model name yields no model identity
    expect(sanitizeTelemetryModelValue(encodeCustomModelValue("my-provider"))).toBe("");
    expect(
      sanitizeTelemetryModelValue(encodeCustomModelValue(BUILTIN_MODEL_PROVIDER_IDS.zaiStartPlan)),
    ).toBe("");
  });

  it("whitelist is derived from official GLM ids plus legacy builtin ids", () => {
    expect(TELEMETRY_SAFE_BUILTIN_MODEL_IDS.has("glm-5.3")).toBe(true);
    expect(TELEMETRY_SAFE_BUILTIN_MODEL_IDS.has("glm-5.3-flash")).toBe(true);
    expect(TELEMETRY_SAFE_BUILTIN_MODEL_IDS.has("glm-5v-turbo")).toBe(true);
    expect(TELEMETRY_SAFE_BUILTIN_MODEL_IDS.has("charglm-4")).toBe(true);
    expect(TELEMETRY_SAFE_BUILTIN_MODEL_IDS.has("codegeex-4")).toBe(true);
    expect(TELEMETRY_SAFE_BUILTIN_MODEL_IDS.has("emohaa")).toBe(true);
    expect(TELEMETRY_SAFE_BUILTIN_MODEL_IDS.has("gpt-5")).toBe(false);
  });

  it("never leaks a custom provider or model name into the result", () => {
    const provider = "alice-secret-provider";
    const model = "alice-secret-model";
    const out = sanitizeTelemetryModelValue(`${provider}/${model}`);
    expect(out).toBe("custom");
    expect(JSON.stringify(resolveTelemetryProviderScope(provider))).not.toContain("alice");
    expect(JSON.stringify(resolveTelemetryProviderScope(provider))).not.toContain("secret");
  });
});
