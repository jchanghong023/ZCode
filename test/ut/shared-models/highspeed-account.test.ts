import { describe, expect, it } from "bun:test";
import {
  HIGHSPEED_CARD_EXPIRED_PROVIDER_ERROR_CODE,
  HIGHSPEED_DRAW_PROVIDER_IDS,
  HIGHSPEED_PROVIDER_IDS,
  highspeedCardSchema,
  highspeedDrawRequestSchema,
  highspeedDrawResponseSchema,
  highspeedHealthyResponseSchema,
  highspeedMessageMetaSchema,
  isHighspeedProviderId,
  resolveHighspeedDrawProviderId,
  resolveHighspeedProviderId,
} from "../../../packages/shared/src/highspeed.js";
import {
  accountProviderUnavailableReasonSchema,
  zcodeProviderAccountAccessSchema,
} from "../../../packages/shared/src/account-provider-state.js";
import {
  isOffPeakTerminalStatus,
  isOffPeakTicketExpiredCode,
  isOffPeakTicketExpiredError,
  OFF_PEAK_PROVIDER_IDS,
  OFF_PEAK_TERMINAL_STATUSES,
  OFF_PEAK_TICKET_EXPIRED_MARKER,
  resolveOffPeakProviderId,
} from "../../../packages/shared/src/off-peak-types.js";
import { BUILTIN_MODEL_PROVIDER_IDS } from "../../../packages/shared/src/model-provider-types.js";

describe("highspeed provider ids", () => {
  it("resolves hidden highspeed provider ids per family without crossing families", () => {
    expect(resolveHighspeedProviderId("zai")).toBe("account:zai-highspeed-card");
    expect(resolveHighspeedProviderId("bigmodel")).toBe("account:bigmodel-highspeed-card");
    expect(HIGHSPEED_PROVIDER_IDS.zai).not.toBe(HIGHSPEED_PROVIDER_IDS.bigmodel);
    expect(isHighspeedProviderId(HIGHSPEED_PROVIDER_IDS.zai)).toBe(true);
    expect(isHighspeedProviderId(HIGHSPEED_PROVIDER_IDS.bigmodel)).toBe(true);
    expect(isHighspeedProviderId(undefined)).toBe(false);
    expect(isHighspeedProviderId("")).toBe(false);
    expect(isHighspeedProviderId(BUILTIN_MODEL_PROVIDER_IDS.zaiIndividualCodingPlan)).toBe(false);
    expect(isHighspeedProviderId("account:ZAI-HIGHSPEED-CARD")).toBe(false);
    expect(HIGHSPEED_CARD_EXPIRED_PROVIDER_ERROR_CODE).toBe("3402");
  });

  it("maps only individual/team coding-plan providers to draw whitelist ids", () => {
    expect(resolveHighspeedDrawProviderId(BUILTIN_MODEL_PROVIDER_IDS.zaiIndividualCodingPlan)).toBe(
      HIGHSPEED_DRAW_PROVIDER_IDS.zai,
    );
    expect(resolveHighspeedDrawProviderId(BUILTIN_MODEL_PROVIDER_IDS.zaiTeamCodingPlan)).toBe(
      HIGHSPEED_DRAW_PROVIDER_IDS.zai,
    );
    expect(
      resolveHighspeedDrawProviderId(BUILTIN_MODEL_PROVIDER_IDS.bigmodelIndividualCodingPlan),
    ).toBe(HIGHSPEED_DRAW_PROVIDER_IDS.bigmodel);
    expect(resolveHighspeedDrawProviderId(BUILTIN_MODEL_PROVIDER_IDS.bigmodelTeamCodingPlan)).toBe(
      HIGHSPEED_DRAW_PROVIDER_IDS.bigmodel,
    );
    expect(HIGHSPEED_DRAW_PROVIDER_IDS.zai).toBe("builtin:zai-coding-plan");
    expect(HIGHSPEED_DRAW_PROVIDER_IDS.bigmodel).toBe("builtin:bigmodel-coding-plan");

    const rejected = [
      BUILTIN_MODEL_PROVIDER_IDS.zaiStartPlan,
      BUILTIN_MODEL_PROVIDER_IDS.bigmodelStartPlan,
      HIGHSPEED_PROVIDER_IDS.zai,
      OFF_PEAK_PROVIDER_IDS.zai,
      OFF_PEAK_PROVIDER_IDS.bigmodel,
      "builtin:zai-coding-plan",
      "zai",
      "custom:mine",
      "",
    ];
    for (const id of rejected) {
      expect(resolveHighspeedDrawProviderId(id), id).toBeNull();
    }
  });
});

describe("highspeed wire schemas", () => {
  const card = {
    card_id: "card-1",
    task_id: "task-1",
    provider: "builtin:zai-coding-plan",
    model: "GLM-5.2",
    issued_at: 100,
    expires_at: 200,
  };

  it("validates cards with non-negative integer timestamps", () => {
    expect(highspeedCardSchema.parse(card)).toEqual(card);
    expect(highspeedCardSchema.parse({ ...card, issued_at: 0, expires_at: 0 }).expires_at).toBe(0);
    const bad: unknown[] = [
      { ...card, card_id: "" },
      { ...card, task_id: "" },
      { ...card, provider: "" },
      { ...card, model: "" },
      { ...card, issued_at: -1 },
      { ...card, expires_at: 1.5 },
      { ...card, issued_at: "100" },
      { card_id: "c", task_id: "t", provider: "p", model: "m", issued_at: 0 },
    ];
    for (const value of bad) {
      expect(highspeedCardSchema.safeParse(value).success, JSON.stringify(value)).toBe(false);
    }
  });

  it("validates strict message meta, including owner key and optional stats", () => {
    const minimal = {
      schemaVersion: 1,
      cardId: "card-1",
      taskId: "task-1",
      provider: "builtin:zai-coding-plan",
      model: "GLM-5.2",
      issuedAt: 100,
      expiresAt: 200,
    } as const;
    expect(highspeedMessageMetaSchema.parse(minimal)).toEqual(minimal);
    const full = {
      ...minimal,
      ownerKey: `v1:${"0123456789abcdef".repeat(4)}`,
      regularTps: 12.5,
      outputTokens: 340,
      durationMs: 1500.25,
      highspeedTps: 88,
      savedDurationMs: 900,
      modelDurationMs: 1000,
      toolDurationMs: 300,
      otherDurationMs: 200,
      fallbackAt: 250,
      fallbackReason: "highspeed_card_expired" as const,
    };
    expect(highspeedMessageMetaSchema.parse(full)).toEqual(full);
    for (const reason of ["highspeed_request_failed", "highspeed_selection_unavailable"] as const) {
      expect(
        highspeedMessageMetaSchema.safeParse({ ...minimal, fallbackReason: reason }).success,
      ).toBe(true);
    }

    const bad: unknown[] = [
      { ...minimal, schemaVersion: 2 },
      { ...minimal, cardId: "" },
      { ...minimal, issuedAt: -1 },
      { ...minimal, expiresAt: 2.5 },
      { ...minimal, ownerKey: "a".repeat(64) },
      { ...minimal, ownerKey: `v1:${"A".repeat(64)}` },
      { ...minimal, ownerKey: `v1:${"a".repeat(63)}` },
      { ...minimal, ownerKey: `v2:${"a".repeat(64)}` },
      { ...minimal, regularTps: 0 },
      { ...minimal, regularTps: -3 },
      { ...minimal, highspeedTps: 0 },
      { ...minimal, outputTokens: -1 },
      { ...minimal, outputTokens: 1.5 },
      { ...minimal, durationMs: -0.1 },
      { ...minimal, fallbackAt: -1 },
      { ...minimal, fallbackReason: "expired" },
      { ...minimal, unknownField: 1 },
    ];
    for (const value of bad) {
      expect(highspeedMessageMetaSchema.safeParse(value).success, JSON.stringify(value)).toBe(
        false,
      );
    }
  });

  it("validates draw request/response and healthy-usage payloads", () => {
    expect(
      highspeedDrawRequestSchema.parse({
        task_id: "t",
        provider: "builtin:zai-coding-plan",
        model: "GLM-5.2",
      }),
    ).toEqual({ task_id: "t", provider: "builtin:zai-coding-plan", model: "GLM-5.2" });
    expect(
      highspeedDrawRequestSchema.safeParse({ task_id: "", provider: "p", model: "m" }).success,
    ).toBe(false);
    expect(highspeedDrawRequestSchema.safeParse({ task_id: "t", provider: "p" }).success).toBe(
      false,
    );

    const response = { code: 0, msg: "ok", data: { card, next_draw_at: 300 } };
    expect(highspeedDrawResponseSchema.parse(response)).toEqual(response);
    expect(
      highspeedDrawResponseSchema.parse({
        code: 3001,
        msg: "bad",
        data: { card: null, next_draw_at: 0 },
      }).data.card,
    ).toBeNull();
    for (const value of [
      { code: 0.5, msg: "ok", data: { card: null, next_draw_at: 0 } },
      { code: 0, msg: "ok", data: { card: null, next_draw_at: -1 } },
      { code: 0, msg: "ok", data: { card: { ...card, expires_at: -1 }, next_draw_at: 0 } },
      { code: "0", msg: "ok", data: { card: null, next_draw_at: 0 } },
    ]) {
      expect(highspeedDrawResponseSchema.safeParse(value).success).toBe(false);
    }

    const healthy = {
      code: 0,
      msg: "ok",
      data: { card_id: "c", prompt_tokens: 10, completion_tokens: 20, duration_seconds: 3 },
    };
    expect(highspeedHealthyResponseSchema.parse(healthy)).toEqual(healthy);
    for (const value of [
      { ...healthy, data: { ...healthy.data, prompt_tokens: -1 } },
      { ...healthy, data: { ...healthy.data, completion_tokens: 1.5 } },
      { ...healthy, data: { ...healthy.data, card_id: "" } },
      { ...healthy, data: { ...healthy.data, duration_seconds: -3 } },
    ]) {
      expect(highspeedHealthyResponseSchema.safeParse(value).success).toBe(false);
    }
  });
});

describe("account provider state schemas", () => {
  it("accepts exactly the four unavailable reasons", () => {
    for (const reason of [
      "not-authenticated",
      "not-connected",
      "credential-failed",
      "not-entitled",
    ]) {
      expect(accountProviderUnavailableReasonSchema.parse(reason)).toBe<typeof reason>(reason);
    }
    for (const bad of ["", "expired", "NOT-ENTITLED", "unauthorized", null, 3102]) {
      expect(accountProviderUnavailableReasonSchema.safeParse(bad).success, String(bad)).toBe(
        false,
      );
    }
  });

  it("validates strict account access incl. highspeed and off-peak modes", () => {
    for (const mode of [
      "start-plan",
      "individual-coding-plan",
      "team-coding-plan",
      "off-peak",
      "highspeed",
    ]) {
      for (const accountType of ["zai", "bigmodel"]) {
        expect(
          zcodeProviderAccountAccessSchema.parse({
            type: "zhipu-account",
            accountType,
            mode,
            entitled: true,
          }),
        ).toEqual<unknown>({ type: "zhipu-account", accountType, mode, entitled: true });
      }
    }
    const bad: unknown[] = [
      { type: "api-key", accountType: "zai", mode: "start-plan", entitled: true },
      { type: "zhipu-account", accountType: "zai_cn", mode: "start-plan", entitled: true },
      { type: "zhipu-account", accountType: "zai", mode: "personal", entitled: true },
      { type: "zhipu-account", accountType: "zai", mode: "start-plan" },
      { type: "zhipu-account", accountType: "zai", mode: "start-plan", entitled: "true" },
      {
        type: "zhipu-account",
        accountType: "zai",
        mode: "start-plan",
        entitled: true,
        planKind: "start-plan",
      },
    ];
    for (const value of bad) {
      expect(zcodeProviderAccountAccessSchema.safeParse(value).success, JSON.stringify(value)).toBe(
        false,
      );
    }
  });
});

describe("off-peak helpers", () => {
  it("treats exactly the three terminal statuses as terminal", () => {
    expect([...OFF_PEAK_TERMINAL_STATUSES]).toEqual(["completed", "failed", "cancelled"]);
    for (const status of ["completed", "failed", "cancelled"] as const) {
      expect(isOffPeakTerminalStatus(status), status).toBe(true);
    }
    for (const status of ["queued", "paused", "running"] as const) {
      expect(isOffPeakTerminalStatus(status), status).toBe(false);
    }
  });

  it("recognises ticket-expired business codes in string and numeric form only", () => {
    expect(OFF_PEAK_TICKET_EXPIRED_MARKER).toBe("off-peak-ticket-expired");
    for (const code of ["3102", 3102, "3106", 3106] as const) {
      expect(isOffPeakTicketExpiredCode(code), String(code)).toBe(true);
    }
    for (const code of ["3101", 3101, "3103", "3102 ", " 3106", "", undefined] as const) {
      expect(isOffPeakTicketExpiredCode(code), String(code)).toBe(false);
    }
    expect(isOffPeakTicketExpiredError("gateway: off-peak-ticket-expired (3102)")).toBe(true);
    expect(isOffPeakTicketExpiredError("off-peak-ticket-expired")).toBe(true);
    expect(isOffPeakTicketExpiredError("OFF-PEAK-TICKET-EXPIRED")).toBe(false);
    expect(isOffPeakTicketExpiredError("ticket expired")).toBe(false);
    expect(isOffPeakTicketExpiredError(undefined)).toBe(false);
    expect(isOffPeakTicketExpiredError("")).toBe(false);
  });

  it("resolves off-peak provider ids per family", () => {
    expect(resolveOffPeakProviderId("zai")).toBe("account:zai-offpeak-idle-plan");
    expect(resolveOffPeakProviderId("bigmodel")).toBe("account:bigmodel-offpeak-idle-plan");
    expect(OFF_PEAK_PROVIDER_IDS.zai).not.toBe(OFF_PEAK_PROVIDER_IDS.bigmodel);
    for (const id of Object.values(OFF_PEAK_PROVIDER_IDS)) {
      expect(isHighspeedProviderId(id)).toBe(false);
      expect(resolveHighspeedDrawProviderId(id)).toBeNull();
    }
  });
});
