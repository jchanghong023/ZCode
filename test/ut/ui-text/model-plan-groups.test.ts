import { describe, expect, it } from "bun:test";
import type { WebModelSelectionView } from "../../../packages/services/src/model-provider/providerFacadeServices.js";
import { BUILTIN_MODEL_PROVIDER_IDS as providers } from "../../../packages/shared/src/model-provider-types.js";
import { buildComposerPlanGroups } from "../../../packages/ui/src/lib/composerPlanGroups.js";
import { buildRegistryModelSelectGroups } from "../../../packages/ui/src/lib/modelSelectionGroups.js";
import { parseModelPickerValue } from "../../../packages/ui/src/lib/zcodeCustomModelValue.js";

type CatalogProvider = WebModelSelectionView["providers"][number];
type Access = NonNullable<CatalogProvider["config"]["access"]>;
type AccountAccess = Extract<Access, { type: "zhipu-account" }>;

function account(
  accountType: AccountAccess["accountType"],
  mode: AccountAccess["mode"],
): AccountAccess {
  return { type: "zhipu-account", accountType, mode, entitled: true };
}

function catalogProvider(
  providerId: string,
  access?: Access,
  modelId = "glm-5.3",
): CatalogProvider {
  return {
    providerId,
    providerName: "  ",
    config: { access },
    models: [
      {
        modelId,
        config: {
          properties: { inputFormat: { supportsImage: true } },
          optionSpecs: { reasoningLevel: { values: [] } },
        },
      },
    ],
  };
}

describe("model picker plan presentation", () => {
  it("shows account family labels and distinct localized badges for the same model", () => {
    const groups = buildRegistryModelSelectGroups(
      "glm",
      {
        revision: 2,
        providers: [
          catalogProvider(
            providers.zaiIndividualCodingPlan,
            account("zai", "individual-coding-plan"),
          ),
          catalogProvider(providers.zaiTeamCodingPlan, account("zai", "team-coding-plan")),
        ],
      },
      { codingPlanBadgeLabel: "个人套餐", teamPlanBadgeLabel: "团队套餐" },
    );

    expect(groups).toMatchObject([
      { label: "Z.ai", labelBadge: "个人套餐", directItems: true, items: [{ name: "glm-5.3" }] },
      { label: "Z.ai", labelBadge: "团队套餐", directItems: true, items: [{ name: "glm-5.3" }] },
    ]);
    expect(groups.map((group) => parseModelPickerValue(group.items[0]!.value))).toEqual([
      { providerId: providers.zaiIndividualCodingPlan, modelId: "glm-5.3" },
      { providerId: providers.zaiTeamCodingPlan, modelId: "glm-5.3" },
    ]);
  });

  it("distinguishes free, team, individual and API-backed catalog entries without UI overrides", () => {
    const groups = buildRegistryModelSelectGroups("glm", {
      revision: 2,
      providers: [
        catalogProvider(providers.zaiStartPlan, account("zai", "start-plan")),
        catalogProvider(providers.bigmodelTeamCodingPlan, account("bigmodel", "team-coding-plan")),
        catalogProvider("personal-account", account("bigmodel", "individual-coding-plan")),
        catalogProvider("coding-key", { type: "zhipu-coding-plan-api-key" }),
        catalogProvider("personal-key", { type: "api-key" }),
        catalogProvider("managed-models"),
      ],
    });
    expect(
      groups.map(({ label, labelBadge, directItems }) => ({ label, labelBadge, directItems })),
    ).toEqual([
      { label: "Start Plan", labelBadge: "Free", directItems: true },
      { label: "BigModel", labelBadge: "Team", directItems: true },
      { label: "personal-account", labelBadge: "Individual", directItems: true },
      { label: "coding-key", labelBadge: "API", directItems: undefined },
      { label: "personal-key", labelBadge: "API", directItems: undefined },
      { label: "managed-models", labelBadge: undefined, directItems: undefined },
    ]);
    expect(groups[3]?.items[0]?.supportsVisionInput).toBeUndefined();
    expect(groups[4]?.items[0]?.supportsVisionInput).toBe(true);
  });
});

describe("composer model picker plan groups", () => {
  it("prioritizes sorted paid plans while exposing account switching for individual plans only", () => {
    const registry = buildRegistryModelSelectGroups("glm", {
      revision: 3,
      providers: [
        catalogProvider("custom", undefined, "local-model"),
        catalogProvider(providers.zaiStartPlan, account("zai", "start-plan")),
        {
          ...catalogProvider(providers.zaiTeamCodingPlan, account("zai", "team-coding-plan")),
          models: [],
        },
        catalogProvider(
          providers.zaiIndividualCodingPlan,
          account("zai", "individual-coding-plan"),
        ),
        catalogProvider(
          providers.bigmodelTeamCodingPlan,
          account("bigmodel", "team-coding-plan"),
          "team-model",
        ),
      ],
    });
    const groups = buildComposerPlanGroups(registry);
    expect(groups.map((group) => [group.label, group.labelBadge])).toEqual([
      ["BigModel", "Team"],
      ["Z.ai", "Individual"],
      ["custom", undefined],
      ["Start Plan", "Free"],
    ]);
    expect(groups.map((group) => group.connection?.selection?.kind)).toEqual([
      undefined,
      "individual-coding-plan",
      undefined,
      undefined,
    ]);
    expect(groups[0]?.items.map((item) => item.name)).toEqual(["team-model"]);
    expect(groups[1]?.connection).toMatchObject({
      label: "Individual",
      family: "zai",
      providerId: providers.zaiIndividualCodingPlan,
      items: [expect.objectContaining({ name: "glm-5.3" })],
    });
  });
});
