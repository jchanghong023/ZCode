// @vitest-environment jsdom
import { describe, expect, it } from "bun:test";
import {
  clampWorkflowRunSettingsBound,
  describeWorkflowRunSettingsRejection,
  initialWorkflowRunSettingsDraft,
  isWorkflowRunConfigurable,
  workflowRunDefaultConcurrency,
  workflowRunSettingsChange,
  workflowRunSettingsConsequenceId,
  workflowRunSettingsModelCanonical,
  workflowRunSettingsModelOf,
  workflowRunSettingsRejectionDetail,
  workflowRunSettingsRejectionMessageId,
  workflowSessionModelOf,
  type WorkflowRunSettingsDraft,
} from "../../../packages/ui/src/components/workflow-timeline/workflowRunSettings.js";
import {
  initialWorkflowAskSettingsDraft,
  workflowAskSettingsChangedLines,
  workflowAskSettingsContent,
} from "../../../packages/ui/src/components/workflow-timeline/workflowAskSettings.js";
import { workflowSettingsChangeSegments } from "../../../packages/ui/src/components/workflow-timeline/workflowSettingsChange.js";
import { WORKFLOW_RUN_SETTINGS_REJECTED_FAULT_PREFIX } from "../../../packages/shared/src/zcode-protocol-v4/index.js";
import { fakeFormatMessage, makeRun } from "./fixtures.js";

const model = (providerId: string, modelId: string, level?: string) => ({
  kind: "model" as const,
  providerId,
  modelId,
  ...(level === undefined ? {} : { level }),
});
const draft = (over: Partial<WorkflowRunSettingsDraft> = {}): WorkflowRunSettingsDraft => ({
  model: { kind: "session" },
  bound: null,
  ...over,
});

describe("workflowSessionModelOf", () => {
  it("null/undefined 没有会话模型", () => {
    expect(workflowSessionModelOf(null)).toBeUndefined();
    expect(workflowSessionModelOf(undefined)).toBeUndefined();
  });

  it("优先会话持久选择，即使它为空串", () => {
    expect(
      workflowSessionModelOf({
        modelSelection: { providerId: "sel-p", modelId: "sel-m" },
        provider: "eff-p",
        model: "eff-m",
      }),
    ).toEqual({ providerId: "sel-p", modelId: "sel-m" });
    expect(
      workflowSessionModelOf({
        modelSelection: { providerId: "", modelId: "" },
        provider: "eff-p",
        model: "eff-m",
      }),
    ).toEqual({ providerId: "", modelId: "" });
  });

  it("无持久选择时用 effective 投影，trim 后任一为空即缺席", () => {
    expect(workflowSessionModelOf({ provider: " p ", model: " m " })).toEqual({
      providerId: "p",
      modelId: "m",
    });
    expect(workflowSessionModelOf({ provider: "  ", model: "m" })).toBeUndefined();
    expect(workflowSessionModelOf({ provider: "p", model: "" })).toBeUndefined();
  });
});

describe("isWorkflowRunConfigurable", () => {
  it("pending/running/errored 可配，completed 与没有 run 不可配", () => {
    expect(isWorkflowRunConfigurable(undefined)).toBe(false);
    expect(isWorkflowRunConfigurable(makeRun({ status: "pending" }))).toBe(true);
    expect(isWorkflowRunConfigurable(makeRun({ status: "running" }))).toBe(true);
    expect(isWorkflowRunConfigurable(makeRun({ status: "errored" }))).toBe(true);
    expect(isWorkflowRunConfigurable(makeRun({ status: "completed" }))).toBe(false);
  });

  it("stopped 可配，除非被修订替代（supersededBy 或 stopReason）", () => {
    expect(isWorkflowRunConfigurable(makeRun({ status: "stopped" }))).toBe(true);
    expect(isWorkflowRunConfigurable(makeRun({ status: "stopped", stopReason: "user" }))).toBe(
      true,
    );
    expect(isWorkflowRunConfigurable(makeRun({ status: "stopped", supersededBy: "run-2" }))).toBe(
      false,
    );
    expect(
      isWorkflowRunConfigurable(makeRun({ status: "stopped", stopReason: "superseded" })),
    ).toBe(false);
  });
});

describe("workflowRunDefaultConcurrency", () => {
  it("只读 concurrencyCeiling，绝不拿见过的最大 cap 充默认", () => {
    expect(workflowRunDefaultConcurrency(makeRun({ concurrencyCeiling: 5 }))).toBe(5);
    expect(
      workflowRunDefaultConcurrency(makeRun({ concurrency: { cap: 1, ceiling: 99, limit: 2 } })),
    ).toBeUndefined();
    expect(workflowRunDefaultConcurrency(makeRun())).toBeUndefined();
  });
});

describe("模型规范串互转", () => {
  it("workflowRunSettingsModelOf：空/缺席即会话模型", () => {
    expect(workflowRunSettingsModelOf(undefined)).toEqual({ kind: "session" });
    expect(workflowRunSettingsModelOf("")).toEqual({ kind: "session" });
    expect(workflowRunSettingsModelOf("   ")).toEqual({ kind: "session" });
  });

  it("解析 provider/model 与 $level，level 缺席时不设键", () => {
    expect(workflowRunSettingsModelOf("prov/model")).toEqual(model("prov", "model"));
    expect(workflowRunSettingsModelOf("prov/model$high")).toEqual(model("prov", "model", "high"));
    expect(workflowRunSettingsModelOf(" prov/model$low ")).toEqual(model("prov", "model", "low"));
  });

  it("解析不动的坏串原样保留成 providerId 为空的具体模型", () => {
    expect(workflowRunSettingsModelOf("modelonly")).toEqual({
      kind: "model",
      providerId: "",
      modelId: "modelonly",
    });
    expect(workflowRunSettingsModelOf("/model")).toEqual({
      kind: "model",
      providerId: "",
      modelId: "/model",
    });
  });

  it("canonical：会话模型无串；具体模型拼 prov/model[$level]；空 provider 退回裸名（档位丢）", () => {
    expect(workflowRunSettingsModelCanonical({ kind: "session" })).toBeUndefined();
    expect(workflowRunSettingsModelCanonical(model("prov", "model"))).toBe("prov/model");
    expect(workflowRunSettingsModelCanonical(model("prov", "model", "high"))).toBe(
      "prov/model$high",
    );
    expect(
      workflowRunSettingsModelCanonical({
        kind: "model",
        providerId: "",
        modelId: "x",
        level: "high",
      }),
    ).toBe("x");
  });

  it("往返：canonical → modelOf 保持 provider/model/level", () => {
    for (const canonical of ["prov/model", "prov/model$high", "a/b/c"]) {
      expect(workflowRunSettingsModelCanonical(workflowRunSettingsModelOf(canonical))).toBe(
        canonical,
      );
    }
  });
});

describe("initialWorkflowRunSettingsDraft", () => {
  it("模型取 run 指定，上界取 run 自己的 limit", () => {
    const run = makeRun({
      subagentModel: "prov/model$low",
      concurrency: { cap: 9, ceiling: 9, limit: 3 },
      concurrencyCeiling: 5,
    });
    expect(initialWorkflowRunSettingsDraft(run)).toEqual({
      model: model("prov", "model", "low"),
      bound: 3,
    });
  });

  it("没有自己的界时停在默认上；默认也未知时为 null", () => {
    expect(initialWorkflowRunSettingsDraft(makeRun({ concurrencyCeiling: 5 }))).toEqual({
      model: { kind: "session" },
      bound: 5,
    });
    expect(initialWorkflowRunSettingsDraft(makeRun())).toEqual({
      model: { kind: "session" },
      bound: null,
    });
    // concurrency 在场但 limit 缺席、水位 ceiling 也不算默认。
    expect(
      initialWorkflowRunSettingsDraft(makeRun({ concurrency: { cap: 7, ceiling: 7 } })).bound,
    ).toBeNull();
  });
});

describe("workflowRunSettingsChange", () => {
  it("什么都没改 → undefined", () => {
    const initial = draft({ model: model("prov", "model", "high"), bound: 3 });
    expect(workflowRunSettingsChange(initial, { ...initial }, 5)).toBeUndefined();
    expect(workflowRunSettingsChange(draft(), draft(), undefined)).toBeUndefined();
  });

  it("只改思考档也算改模型；回会话模型发 null；从会话改到具体发规范串", () => {
    const initial = draft({ model: model("prov", "model", "low") });
    expect(
      workflowRunSettingsChange(
        initial,
        draft({ model: model("prov", "model", "high") }),
        undefined,
      ),
    ).toEqual({ subagentModel: "prov/model$high" });
    expect(workflowRunSettingsChange(initial, draft(), undefined)).toEqual({ subagentModel: null });
    expect(
      workflowRunSettingsChange(draft(), draft({ model: model("prov", "model") }), undefined),
    ).toEqual({ subagentModel: "prov/model" });
    expect(
      workflowRunSettingsChange(
        draft({ model: model("prov", "old") }),
        draft({ model: model("prov", "new") }),
        undefined,
      ),
    ).toEqual({ subagentModel: "prov/new" });
  });

  it("界：等于默认即解除（null），高于默认是真数，null 与默认等价无变化", () => {
    expect(workflowRunSettingsChange(draft({ bound: 3 }), draft({ bound: 5 }), 5)).toEqual({
      maxConcurrency: null,
    });
    expect(workflowRunSettingsChange(draft({ bound: 5 }), draft({ bound: 3 }), undefined)).toEqual({
      maxConcurrency: 3,
    });
    expect(
      workflowRunSettingsChange(draft({ bound: null }), draft({ bound: 5 }), 5),
    ).toBeUndefined();
    expect(
      workflowRunSettingsChange(draft({ bound: 5 }), draft({ bound: null }), 5),
    ).toBeUndefined();
    expect(workflowRunSettingsChange(draft({ bound: 5 }), draft({ bound: 8 }), 5)).toEqual({
      maxConcurrency: 8,
    });
    expect(workflowRunSettingsChange(draft({ bound: null }), draft({ bound: 2 }), 5)).toEqual({
      maxConcurrency: 2,
    });
  });

  it("两项都改时两键都在", () => {
    expect(
      workflowRunSettingsChange(
        draft({ bound: 1 }),
        draft({ model: model("p2", "m2"), bound: 9 }),
        undefined,
      ),
    ).toEqual({ subagentModel: "p2/m2", maxConcurrency: 9 });
  });
});

describe("clampWorkflowRunSettingsBound", () => {
  it("下限 1、向下取整、没有上限", () => {
    expect(clampWorkflowRunSettingsBound(2.9)).toBe(2);
    expect(clampWorkflowRunSettingsBound(1)).toBe(1);
    expect(clampWorkflowRunSettingsBound(0)).toBe(1);
    expect(clampWorkflowRunSettingsBound(-5)).toBe(1);
    expect(clampWorkflowRunSettingsBound(0.5)).toBe(1);
    expect(clampWorkflowRunSettingsBound(99999)).toBe(99999);
  });
});

describe("workflowRunSettingsConsequenceId", () => {
  it("什么都没改不念后果句", () => {
    for (const status of ["pending", "running", "stopped", "errored", "completed"] as const) {
      expect(workflowRunSettingsConsequenceId(status, undefined)).toBeUndefined();
    }
  });

  it("running 只改并发（含解除界）就地生效换词；混改模型仍是整轮修订词", () => {
    expect(workflowRunSettingsConsequenceId("running", { maxConcurrency: 3 })).toBe(
      "chat.toolCall.workflow.run.settings.consequence.concurrencyLive",
    );
    expect(workflowRunSettingsConsequenceId("running", { maxConcurrency: null })).toBe(
      "chat.toolCall.workflow.run.settings.consequence.concurrencyLive",
    );
    expect(
      workflowRunSettingsConsequenceId("running", { maxConcurrency: 3, subagentModel: "p/m" }),
    ).toBe("chat.toolCall.workflow.run.settings.consequence.running");
    expect(workflowRunSettingsConsequenceId("running", { subagentModel: null })).toBe(
      "chat.toolCall.workflow.run.settings.consequence.running",
    );
  });

  it("其余状态各有词；pending 只改并发不算就地；completed 落默认分支", () => {
    expect(workflowRunSettingsConsequenceId("pending", { maxConcurrency: 3 })).toBe(
      "chat.toolCall.workflow.run.settings.consequence.pending",
    );
    expect(workflowRunSettingsConsequenceId("stopped", { maxConcurrency: 3 })).toBe(
      "chat.toolCall.workflow.run.settings.consequence.stopped",
    );
    expect(workflowRunSettingsConsequenceId("errored", { subagentModel: "p/m" })).toBe(
      "chat.toolCall.workflow.run.settings.consequence.errored",
    );
    expect(workflowRunSettingsConsequenceId("completed", { maxConcurrency: 3 })).toBe(
      "chat.toolCall.workflow.run.settings.consequence.running",
    );
  });
});

describe("拒绝 ACK → 人话", () => {
  const rejected = (over: { reasonCode?: string; message?: string; status?: string }) => ({
    status: (over.status ?? "rejected") as never,
    ...(over.reasonCode === undefined ? {} : { reasonCode: over.reasonCode }),
    ...(over.message === undefined ? {} : { message: over.message }),
  });

  it("accepted / noop 不是拒绝", () => {
    expect(describeWorkflowRunSettingsRejection(rejected({ status: "accepted" }))).toBeUndefined();
    expect(
      describeWorkflowRunSettingsRejection(
        rejected({ status: "noop", reasonCode: "fault.command.x" }),
      ),
    ).toBeUndefined();
  });

  it("词表内 reason 逐个反查（八个）", () => {
    for (const reason of [
      "not_found",
      "not_configurable",
      "unchanged",
      "script_missing",
      "model_unavailable",
      "compile_failed",
      "missing_boundaries",
      "start_failed",
    ]) {
      const rejection = describeWorkflowRunSettingsRejection(
        rejected({
          reasonCode: `${WORKFLOW_RUN_SETTINGS_REJECTED_FAULT_PREFIX}${reason}`,
          message: "详情",
        }),
      );
      expect(rejection).toEqual({
        reason,
        code: `${WORKFLOW_RUN_SETTINGS_REJECTED_FAULT_PREFIX}${reason}`,
        message: "详情",
      });
      expect(workflowRunSettingsRejectionMessageId(rejection!)).toBe(
        `chat.toolCall.workflow.run.settings.rejection.${reason}`,
      );
    }
  });

  it("能力缺席 fault → unsupported；前缀对但词表外 → generic；无 reasonCode 时 code 退回 status", () => {
    expect(
      describeWorkflowRunSettingsRejection(
        rejected({ reasonCode: "fault.command.capabilityUnsupported" }),
      ),
    ).toEqual({ reason: "unsupported", code: "fault.command.capabilityUnsupported" });
    expect(
      describeWorkflowRunSettingsRejection(
        rejected({
          reasonCode: `${WORKFLOW_RUN_SETTINGS_REJECTED_FAULT_PREFIX}weird`,
          message: "r",
        }),
      ),
    ).toEqual({
      reason: "generic",
      code: `${WORKFLOW_RUN_SETTINGS_REJECTED_FAULT_PREFIX}weird`,
      message: "r",
    });
    expect(describeWorkflowRunSettingsRejection(rejected({ status: "failed" }))).toEqual({
      reason: "generic",
      code: "failed",
    });
    expect(
      describeWorkflowRunSettingsRejection(rejected({ status: "stale", reasonCode: "other" })),
    ).toMatchObject({ reason: "generic", code: "other" });
  });

  it("空 message 不进结果；start_failed 的 message 不重复进细节块，其余都进", () => {
    const empty = describeWorkflowRunSettingsRejection(
      rejected({
        reasonCode: `${WORKFLOW_RUN_SETTINGS_REJECTED_FAULT_PREFIX}compile_failed`,
        message: "",
      }),
    )!;
    expect(empty).toEqual({
      reason: "compile_failed",
      code: `${WORKFLOW_RUN_SETTINGS_REJECTED_FAULT_PREFIX}compile_failed`,
    });
    expect(workflowRunSettingsRejectionDetail(empty)).toBeUndefined();

    const startFailed = describeWorkflowRunSettingsRejection(
      rejected({
        reasonCode: `${WORKFLOW_RUN_SETTINGS_REJECTED_FAULT_PREFIX}start_failed`,
        message: "端口缺席",
      }),
    )!;
    expect(workflowRunSettingsRejectionDetail(startFailed)).toBeUndefined();

    const compile = describeWorkflowRunSettingsRejection(
      rejected({
        reasonCode: `${WORKFLOW_RUN_SETTINGS_REJECTED_FAULT_PREFIX}compile_failed`,
        message: "第 3 行报错",
      }),
    )!;
    expect(workflowRunSettingsRejectionDetail(compile)).toBe("第 3 行报错");
    expect(workflowRunSettingsRejectionDetail({ reason: "generic", code: "x", message: "m" })).toBe(
      "m",
    );
    expect(workflowRunSettingsRejectionDetail({ reason: "generic", code: "x" })).toBeUndefined();
  });
});

describe("workflowAskSettings（确认窗）", () => {
  it("起点读入参：模型与并发；非法值退默认；非对象入参全缺席", () => {
    expect(
      initialWorkflowAskSettingsDraft({ subagent_model: "prov/model$high", max_concurrency: 3 }, 5),
    ).toEqual({ model: model("prov", "model", "high"), bound: 3 });
    expect(initialWorkflowAskSettingsDraft({}, 5)).toEqual({
      model: { kind: "session" },
      bound: 5,
    });
    expect(initialWorkflowAskSettingsDraft({}, undefined).bound).toBeNull();
    expect(initialWorkflowAskSettingsDraft(null, 4).bound).toBe(4);
    expect(initialWorkflowAskSettingsDraft("text", undefined)).toEqual({
      model: { kind: "session" },
      bound: null,
    });
    expect(initialWorkflowAskSettingsDraft([], undefined).bound).toBeNull();
    for (const bad of [0, -2, 1.5, "3", true]) {
      expect(initialWorkflowAskSettingsDraft({ max_concurrency: bad }, 7).bound).toBe(7);
    }
    expect(initialWorkflowAskSettingsDraft({ subagent_model: "  " }, undefined).model).toEqual({
      kind: "session",
    });
    expect(initialWorkflowAskSettingsDraft({ subagent_model: 42 }, undefined).model).toEqual({
      kind: "session",
    });
  });

  it("出口：只发改过的字段（工具字段名、三态），没改过 undefined", () => {
    const initial = draft({ model: model("prov", "model", "low"), bound: 3 });
    expect(workflowAskSettingsContent(initial, { ...initial }, 5)).toBeUndefined();
    expect(
      workflowAskSettingsContent(
        initial,
        draft({ model: model("prov", "model", "high"), bound: 3 }),
        5,
      ),
    ).toEqual({ subagent_model: "prov/model$high" });
    expect(workflowAskSettingsContent(initial, draft({ bound: 3 }), 5)).toEqual({
      subagent_model: null,
    });
    expect(
      workflowAskSettingsContent(initial, draft({ model: initial.model, bound: 5 }), 5),
    ).toEqual({ max_concurrency: null });
    expect(
      workflowAskSettingsContent(initial, draft({ model: initial.model, bound: 9 }), 5),
    ).toEqual({ max_concurrency: 9 });
    expect(
      workflowAskSettingsContent(initial, draft({ model: { kind: "session" }, bound: 9 }), 5),
    ).toEqual({ subagent_model: null, max_concurrency: 9 });
  });

  it("changedLines 与出口一致：重置为 null 也算改了", () => {
    const initial = draft({ model: model("prov", "model"), bound: 3 });
    expect(workflowAskSettingsChangedLines(initial, { ...initial }, undefined)).toEqual({
      model: false,
      bound: false,
    });
    expect(workflowAskSettingsChangedLines(initial, draft({ bound: 3 }), undefined)).toEqual({
      model: true,
      bound: false,
    });
    expect(
      workflowAskSettingsChangedLines(
        initial,
        draft({ model: initial.model, bound: null }),
        undefined,
      ),
    ).toEqual({ model: false, bound: true });
  });
});

describe("workflowSettingsChangeSegments", () => {
  const deps = {
    formatMessage: fakeFormatMessage,
    providerName: (id: string) => (id === "prov" ? "Prov" : undefined),
  };

  it("什么都没改 → 空段", () => {
    expect(workflowSettingsChangeSegments({}, deps)).toEqual([]);
    expect(workflowSettingsChangeSegments({ predecessorRunId: "r0" }, deps)).toEqual([]);
  });

  it("模型段：恢复会话模型念默认，给定模型念屏幕名（不含档位）", () => {
    expect(workflowSettingsChangeSegments({ subagentModel: {} }, deps)).toEqual([
      "chat.toolCall.workflow.settingsChange.modelSession",
    ]);
    expect(
      workflowSettingsChangeSegments(
        { subagentModel: { from: "prov/old", to: "prov/model$high" } },
        deps,
      ),
    ).toEqual(["chat.toolCall.workflow.settingsChange.model#model=Prov/model"]);
  });

  it("上限段：to 缺席或等于 ceiling → 恢复默认；其余念自己的数（高于默认也念数）", () => {
    expect(workflowSettingsChangeSegments({ maxConcurrency: {}, ceiling: 4 }, deps)).toEqual([
      "chat.toolCall.workflow.settingsChange.limitDefault",
    ]);
    expect(workflowSettingsChangeSegments({ maxConcurrency: { to: 4 }, ceiling: 4 }, deps)).toEqual(
      ["chat.toolCall.workflow.settingsChange.limitDefault"],
    );
    expect(
      workflowSettingsChangeSegments({ maxConcurrency: { from: 2, to: 9 }, ceiling: 4 }, deps),
    ).toEqual(["chat.toolCall.workflow.settingsChange.limit#n=9"]);
    expect(workflowSettingsChangeSegments({ maxConcurrency: { to: 9 } }, deps)).toEqual([
      "chat.toolCall.workflow.settingsChange.limit#n=9",
    ]);
  });

  it("两项都在场：模型在前、上限在后", () => {
    expect(
      workflowSettingsChangeSegments(
        { maxConcurrency: { to: 3 }, subagentModel: { to: "prov/model" } },
        deps,
      ),
    ).toEqual([
      "chat.toolCall.workflow.settingsChange.model#model=Prov/model",
      "chat.toolCall.workflow.settingsChange.limit#n=3",
    ]);
  });

  it("没有 providerName 时模型名退回裸 modelId（不显示 provider id）", () => {
    expect(
      workflowSettingsChangeSegments(
        { subagentModel: { to: "prov/model" } },
        { formatMessage: fakeFormatMessage },
      ),
    ).toEqual(["chat.toolCall.workflow.settingsChange.model#model=model"]);
  });
});
