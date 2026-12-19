import { describe, expect, it } from "vitest";
import {
  BUILTIN_MODEL_PROVIDER_IDS,
  BUILTIN_PROVIDER_TEMPLATE_IDS,
  isBigModelStartPlanProviderId,
  isBuiltinModelProviderId,
  isCodingPlanModelProviderId,
  isIndividualCodingPlanModelProviderId,
  isStartPlanModelProviderId,
  isZaiCodingPlanProviderId,
} from "../../../packages/shared/src/model-provider-types.js";
import {
  getModelProviderFamilySpec,
  normalizeProviderFamilyDomain,
  resolveModelProviderFamilyIdByBaseURL,
  resolveModelProviderFamilyIdByProviderId,
  resolveModelProviderFamilyLabelByProviderId,
  resolveModelProviderFamilySpecByProviderId,
  resolveProviderFamilyDomainFromOAuthProvider,
  resolveStartPlanFamilyFromOAuthProvider,
  shouldShowBuiltinModelProviderForActiveOAuth,
  shouldShowBuiltinModelProviderForDomain,
  shouldShowModelProviderFamilyForActiveOAuth,
  shouldShowModelProviderFamilyForDomain,
} from "../../../packages/shared/src/model-provider-family.js";
import {
  BIGMODEL_PROVIDER_ID,
  isCredentialDecryptError,
  isZaiOAuthProvider,
  ZAI_CN_PROVIDER_ID,
  ZAI_PROVIDER_ID,
} from "../../../packages/shared/src/oauth.js";
import { zcodeProviderSchema } from "../../../packages/shared/src/providers.js";

const ALL_BUILTIN_IDS = Object.values(BUILTIN_MODEL_PROVIDER_IDS);

describe("zcodeProviderSchema", () => {
  it("accepts only the single ZCode agent provider", () => {
    expect(zcodeProviderSchema.parse("glm")).toBe("glm");
    for (const bad of ["GLM", "claude", "codex", "", " glm", "zai", "bigmodel"]) {
      expect(zcodeProviderSchema.safeParse(bad).success, bad).toBe(false);
    }
    expect(zcodeProviderSchema.safeParse(undefined).success).toBe(false);
    expect(zcodeProviderSchema.safeParse(null).success).toBe(false);
  });
});

describe("builtin provider id predicates", () => {
  it("recognises exactly the six builtin ids and rejects lookalikes", () => {
    expect(new Set(ALL_BUILTIN_IDS).size).toBe(6);
    for (const id of ALL_BUILTIN_IDS) {
      expect(isBuiltinModelProviderId(id), id).toBe(true);
    }
    for (const bad of [
      "",
      "account:zai-individual",
      "builtin:zai-coding-plan",
      "custom:mine",
      "account:ZAI-START-PLAN",
      " account:zai-start-plan",
      "account:zai-start-plan ",
    ]) {
      expect(isBuiltinModelProviderId(bad), bad).toBe(false);
    }
  });

  it("keeps template ids and builtin ids in their own namespaces", () => {
    expect(BUILTIN_PROVIDER_TEMPLATE_IDS.zai).toBe("zai-api");
    expect(BUILTIN_PROVIDER_TEMPLATE_IDS.bigmodel).toBe("bigmodel-api");
    for (const id of Object.values(BUILTIN_PROVIDER_TEMPLATE_IDS)) {
      expect(isBuiltinModelProviderId(id)).toBe(false);
    }
  });

  it("classifies zai / bigmodel / start / individual / coding-plan plans orthogonally", () => {
    const ids = BUILTIN_MODEL_PROVIDER_IDS;
    const cases: Array<{
      id: string;
      zai: boolean;
      bigmodelStart: boolean;
      start: boolean;
      individual: boolean;
      codingPlan: boolean;
    }> = [
      {
        id: ids.zaiIndividualCodingPlan,
        zai: true,
        bigmodelStart: false,
        start: false,
        individual: true,
        codingPlan: true,
      },
      {
        id: ids.zaiTeamCodingPlan,
        zai: true,
        bigmodelStart: false,
        start: false,
        individual: false,
        codingPlan: true,
      },
      {
        id: ids.zaiStartPlan,
        zai: true,
        bigmodelStart: false,
        start: true,
        individual: false,
        codingPlan: true,
      },
      {
        id: ids.bigmodelIndividualCodingPlan,
        zai: false,
        bigmodelStart: false,
        start: false,
        individual: true,
        codingPlan: true,
      },
      {
        id: ids.bigmodelTeamCodingPlan,
        zai: false,
        bigmodelStart: false,
        start: false,
        individual: false,
        codingPlan: true,
      },
      {
        id: ids.bigmodelStartPlan,
        zai: false,
        bigmodelStart: true,
        start: true,
        individual: false,
        codingPlan: true,
      },
      {
        id: "custom:mine",
        zai: false,
        bigmodelStart: false,
        start: false,
        individual: false,
        codingPlan: false,
      },
      {
        id: "",
        zai: false,
        bigmodelStart: false,
        start: false,
        individual: false,
        codingPlan: false,
      },
    ];
    for (const c of cases) {
      expect(isZaiCodingPlanProviderId(c.id), c.id).toBe(c.zai);
      expect(isBigModelStartPlanProviderId(c.id), c.id).toBe(c.bigmodelStart);
      expect(isStartPlanModelProviderId(c.id), c.id).toBe(c.start);
      expect(isIndividualCodingPlanModelProviderId(c.id), c.id).toBe(c.individual);
      expect(isCodingPlanModelProviderId(c.id), c.id).toBe(c.codingPlan);
    }
  });
});

describe("model provider families", () => {
  it("exposes complete, distinct specs for both families", () => {
    const zai = getModelProviderFamilySpec("zai");
    expect(zai).toMatchObject({
      id: "zai",
      label: "Z.ai",
      rootDomain: "z.ai",
      oauthProviderId: ZAI_PROVIDER_ID,
      teamCodingPlanManageUrl: "https://z.ai/manage-apikey/subscription",
    });
    const bigmodel = getModelProviderFamilySpec("bigmodel");
    expect(bigmodel).toMatchObject({
      id: "bigmodel",
      label: "BigModel",
      rootDomain: "bigmodel.cn",
      oauthProviderId: BIGMODEL_PROVIDER_ID,
      teamCodingPlanManageUrl: "https://bigmodel.cn/coding-plan/team/plans",
    });
    expect(zai.startPlanProviderId).toBe(BUILTIN_MODEL_PROVIDER_IDS.zaiStartPlan);
    expect(bigmodel.individualCodingPlanProviderId).toBe(
      BUILTIN_MODEL_PROVIDER_IDS.bigmodelIndividualCodingPlan,
    );
    expect(zai.teamCodingPlanProviderId).not.toBe(bigmodel.teamCodingPlanProviderId);
  });

  it("resolves every builtin provider id back to its family, unknown ids to null", () => {
    const expected: Record<string, "zai" | "bigmodel"> = {
      [BUILTIN_MODEL_PROVIDER_IDS.zaiStartPlan]: "zai",
      [BUILTIN_MODEL_PROVIDER_IDS.zaiIndividualCodingPlan]: "zai",
      [BUILTIN_MODEL_PROVIDER_IDS.zaiTeamCodingPlan]: "zai",
      [BUILTIN_MODEL_PROVIDER_IDS.bigmodelStartPlan]: "bigmodel",
      [BUILTIN_MODEL_PROVIDER_IDS.bigmodelIndividualCodingPlan]: "bigmodel",
      [BUILTIN_MODEL_PROVIDER_IDS.bigmodelTeamCodingPlan]: "bigmodel",
    };
    for (const [providerId, family] of Object.entries(expected)) {
      expect(resolveModelProviderFamilyIdByProviderId(providerId)).toBe(family);
      expect(resolveModelProviderFamilySpecByProviderId(providerId)?.id).toBe(family);
      expect(resolveModelProviderFamilyLabelByProviderId(providerId)).toBe(
        family === "zai" ? "Z.ai" : "BigModel",
      );
    }
    for (const bad of ["", "custom:x", "zai", "builtin:zai-coding-plan"]) {
      expect(resolveModelProviderFamilyIdByProviderId(bad)).toBeNull();
      expect(resolveModelProviderFamilySpecByProviderId(bad)).toBeNull();
      expect(resolveModelProviderFamilyLabelByProviderId(bad)).toBeNull();
    }
  });

  it("resolves families from base URLs by exact or subdomain host match only", () => {
    const hits: Array<[string, string]> = [
      ["https://z.ai/api", "zai"],
      ["https://api.z.ai/v1?x=1", "zai"],
      ["https://API.Z.AI:8443/v1", "zai"],
      ["  https://bigmodel.cn/coding-plan  ", "bigmodel"],
      ["https://open.bigmodel.cn/api/paas/v4", "bigmodel"],
    ];
    for (const [url, family] of hits) {
      expect(resolveModelProviderFamilyIdByBaseURL(url), url).toBe(family);
    }
    const misses: Array<string | null | undefined> = [
      null,
      undefined,
      "",
      "   ",
      "not-a-url",
      "z.ai/api/paas",
      "https://notz.ai/api",
      "https://z.ai.evil.example/api",
      "https://evilz.ai.evil.example/",
      "https://example.com/?u=https://z.ai",
      "https://bigmodel.cn.evil.example/",
      "https://sub.bigmodel.cn.attacker.example/",
    ];
    for (const url of misses) {
      expect(resolveModelProviderFamilyIdByBaseURL(url), String(url)).toBeNull();
    }
  });

  it("normalises family domains strictly (case-sensitive)", () => {
    expect(normalizeProviderFamilyDomain("zai")).toBe("zai");
    expect(normalizeProviderFamilyDomain("bigmodel")).toBe("bigmodel");
    for (const bad of ["ZAI", "zai_cn", " zai", "", null, undefined]) {
      expect(normalizeProviderFamilyDomain(bad), String(bad)).toBeNull();
    }
  });

  it("maps OAuth providers to families, with zai_cn only for Start Plan", () => {
    expect(resolveProviderFamilyDomainFromOAuthProvider(ZAI_PROVIDER_ID)).toBe("zai");
    expect(resolveProviderFamilyDomainFromOAuthProvider(BIGMODEL_PROVIDER_ID)).toBe("bigmodel");
    expect(resolveProviderFamilyDomainFromOAuthProvider(ZAI_CN_PROVIDER_ID)).toBeNull();
    expect(resolveProviderFamilyDomainFromOAuthProvider("google")).toBeNull();
    expect(resolveProviderFamilyDomainFromOAuthProvider(null)).toBeNull();
    expect(resolveProviderFamilyDomainFromOAuthProvider(undefined)).toBeNull();

    // Start Plan is a user-level entitlement: domestic login belongs to BigModel.
    expect(resolveStartPlanFamilyFromOAuthProvider(ZAI_CN_PROVIDER_ID)).toBe("bigmodel");
    expect(resolveStartPlanFamilyFromOAuthProvider(ZAI_PROVIDER_ID)).toBe("zai");
    expect(resolveStartPlanFamilyFromOAuthProvider(BIGMODEL_PROVIDER_ID)).toBe("bigmodel");
    expect(resolveStartPlanFamilyFromOAuthProvider(null)).toBeNull();
    expect(resolveStartPlanFamilyFromOAuthProvider("other")).toBeNull();
  });

  it("shows all families when no domain is selected and only the selected family otherwise", () => {
    for (const domain of [null, undefined, "bogus" as never]) {
      expect(
        shouldShowModelProviderFamilyForDomain({ familyId: "zai", providerFamilyDomain: domain }),
      ).toBe(true);
      expect(
        shouldShowModelProviderFamilyForDomain({
          familyId: "bigmodel",
          providerFamilyDomain: domain,
        }),
      ).toBe(true);
    }
    expect(
      shouldShowModelProviderFamilyForDomain({ familyId: "zai", providerFamilyDomain: "zai" }),
    ).toBe(true);
    expect(
      shouldShowModelProviderFamilyForDomain({ familyId: "bigmodel", providerFamilyDomain: "zai" }),
    ).toBe(false);
    expect(
      shouldShowModelProviderFamilyForDomain({ familyId: "zai", providerFamilyDomain: "bigmodel" }),
    ).toBe(false);
    expect(
      shouldShowModelProviderFamilyForDomain({
        familyId: "bigmodel",
        providerFamilyDomain: "bigmodel",
      }),
    ).toBe(true);
  });

  it("derives visibility from the active OAuth provider, zai_cn revealing both families", () => {
    // zai_cn does not map to a paid-plan family, so nothing is hidden.
    for (const familyId of ["zai", "bigmodel"] as const) {
      expect(
        shouldShowModelProviderFamilyForActiveOAuth({
          familyId,
          activeOAuthProvider: ZAI_CN_PROVIDER_ID,
        }),
      ).toBe(true);
      expect(
        shouldShowModelProviderFamilyForActiveOAuth({ familyId, activeOAuthProvider: null }),
      ).toBe(true);
      expect(
        shouldShowModelProviderFamilyForActiveOAuth({ familyId, activeOAuthProvider: undefined }),
      ).toBe(true);
    }
    expect(
      shouldShowModelProviderFamilyForActiveOAuth({
        familyId: "zai",
        activeOAuthProvider: ZAI_PROVIDER_ID,
      }),
    ).toBe(true);
    expect(
      shouldShowModelProviderFamilyForActiveOAuth({
        familyId: "bigmodel",
        activeOAuthProvider: ZAI_PROVIDER_ID,
      }),
    ).toBe(false);
    expect(
      shouldShowModelProviderFamilyForActiveOAuth({
        familyId: "bigmodel",
        activeOAuthProvider: BIGMODEL_PROVIDER_ID,
      }),
    ).toBe(true);
    expect(
      shouldShowModelProviderFamilyForActiveOAuth({
        familyId: "zai",
        activeOAuthProvider: BIGMODEL_PROVIDER_ID,
      }),
    ).toBe(false);
  });

  it("always shows non-builtin providers and hides builtin providers of the other family", () => {
    expect(
      shouldShowBuiltinModelProviderForDomain({
        providerId: "custom:mine",
        providerFamilyDomain: "zai",
      }),
    ).toBe(true);
    expect(
      shouldShowBuiltinModelProviderForDomain({
        providerId: BUILTIN_MODEL_PROVIDER_IDS.bigmodelIndividualCodingPlan,
        providerFamilyDomain: "zai",
      }),
    ).toBe(false);
    expect(
      shouldShowBuiltinModelProviderForDomain({
        providerId: BUILTIN_MODEL_PROVIDER_IDS.bigmodelIndividualCodingPlan,
        providerFamilyDomain: "bigmodel",
      }),
    ).toBe(true);
    expect(
      shouldShowBuiltinModelProviderForDomain({
        providerId: BUILTIN_MODEL_PROVIDER_IDS.zaiStartPlan,
        providerFamilyDomain: null,
      }),
    ).toBe(true);
    expect(
      shouldShowBuiltinModelProviderForActiveOAuth({
        providerId: BUILTIN_MODEL_PROVIDER_IDS.zaiTeamCodingPlan,
        activeOAuthProvider: BIGMODEL_PROVIDER_ID,
      }),
    ).toBe(false);
    expect(
      shouldShowBuiltinModelProviderForActiveOAuth({
        providerId: "account:unknown-plan",
        activeOAuthProvider: BIGMODEL_PROVIDER_ID,
      }),
    ).toBe(true);
  });
});

describe("oauth helpers", () => {
  it("identifies zai oauth providers including the domestic alias", () => {
    expect(isZaiOAuthProvider(ZAI_PROVIDER_ID)).toBe(true);
    expect(isZaiOAuthProvider(ZAI_CN_PROVIDER_ID)).toBe(true);
    expect(isZaiOAuthProvider(BIGMODEL_PROVIDER_ID)).toBe(false);
    expect(isZaiOAuthProvider("ZAI")).toBe(false);
    expect(isZaiOAuthProvider(null)).toBe(false);
    expect(isZaiOAuthProvider(undefined)).toBe(false);
    expect(isZaiOAuthProvider("")).toBe(false);
  });

  it("detects credential-decrypt errors by stable code first, message prefix as fallback", () => {
    const coded = Object.assign(new Error("boom"), { code: "ZCODE_CREDENTIAL_DECRYPT_FAILED" });
    expect(isCredentialDecryptError(coded)).toBe(true);
    expect(isCredentialDecryptError({ code: "ZCODE_CREDENTIAL_DECRYPT_FAILED" })).toBe(true);
    // A present but different code wins over a matching legacy message.
    expect(
      isCredentialDecryptError(
        Object.assign(new Error("凭据解密失败：bad iv"), { code: "OTHER_CODE" }),
      ),
    ).toBe(false);
    expect(isCredentialDecryptError({ code: "OTHER", message: "凭据解密失败：x" })).toBe(false);
    // Without a code, the legacy message prefix decides.
    expect(isCredentialDecryptError(new Error("凭据解密失败：bad padding"))).toBe(true);
    expect(isCredentialDecryptError({ message: "凭据解密失败：x" })).toBe(true);
    expect(isCredentialDecryptError(new Error("凭据解密失败"))).toBe(false);
    expect(isCredentialDecryptError(new Error("network timeout"))).toBe(false);
    expect(isCredentialDecryptError({ code: 42, message: "凭据解密失败：x" })).toBe(false);
    expect(isCredentialDecryptError(null)).toBe(false);
    expect(isCredentialDecryptError(undefined)).toBe(false);
    expect(isCredentialDecryptError("凭据解密失败：x")).toBe(false);
    expect(isCredentialDecryptError({})).toBe(false);
  });
});
