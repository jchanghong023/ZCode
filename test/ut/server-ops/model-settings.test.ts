import { expect, it, vi } from "vitest";
import { ZodError } from "zod";
import type { ModelSelection } from "../../../packages/shared/src/model-selection.js";
import {
  applyOmpEffort,
  applyTemporaryModel,
  chatDefaultSelection,
  OmpChatModelLevels,
  projectModelSelectionView,
  readSessionModelLevels,
  supportsRoleSelector,
} from "../../../packages/server/src/production/omp-chat-model-levels.js";
import type {
  Model,
  OmpRoleSettings,
  SdkModules,
  Session,
} from "../../../packages/server/src/production/omp-sdk.js";

const EFFORTS = ["low", "medium", "high"];

const m1: Model = { provider: "p", id: "m1", name: "Reasoning model", reasoning: true };
const m2: Model = {
  provider: "p",
  id: "m2",
  name: "Image model",
  reasoning: false,
  input: ["image"],
};
const m3: Model = {
  provider: "q",
  id: "m3",
  name: "Unverified model",
  reasoning: true,
  thinking: { unverified: true },
};

interface FakeSettingsState {
  values: Map<string, string>;
  globals: Map<string, string>;
  provenance: Map<string, string>;
  setModelRole: ReturnType<typeof vi.fn>;
  flush: ReturnType<typeof vi.fn>;
  cancelPendingSaves: ReturnType<typeof vi.fn>;
}

function fakeSettings(initial: Record<string, string> = {}): {
  settings: OmpRoleSettings;
  state: FakeSettingsState;
} {
  const state: FakeSettingsState = {
    values: new Map(Object.entries(initial)),
    globals: new Map(Object.entries(initial)),
    provenance: new Map(),
    setModelRole: vi.fn((role: string, value: string) => {
      state.values.set(role, value);
      state.globals.set(role, value);
    }),
    flush: vi.fn(async () => {}),
    cancelPendingSaves: vi.fn(),
  };
  const settings = {
    getModelRole: (role: string) => state.values.get(role),
    getGlobalModelRole: (role: string) => state.globals.get(role),
    getProjectModelRole: () => undefined,
    getModelRoleProvenance: (role: string) => state.provenance.get(role) ?? "default",
    getGlobalSettings: () => ({ disabledProviders: [] }),
    setModelRole: state.setModelRole,
    setSessionModelPreset: vi.fn(),
    flush: state.flush,
    cancelPendingSaves: state.cancelPendingSaves,
    reloadFromDisk: vi.fn(async () => {}),
  } as OmpRoleSettings;
  return { settings, state };
}

interface FakeSessionOptions {
  model?: Model;
  configured?: string;
  thinkingLevel?: string;
  roleModel?: { model?: Model; explicitThinkingLevel: boolean; thinkingLevel?: string };
  settings?: OmpRoleSettings;
  models?: Model[];
  effortSelectors?: string[];
}

function fakeSession(options: FakeSessionOptions = {}) {
  const session = {
    model: "model" in options ? options.model : m1,
    thinkingLevel: options.thinkingLevel,
    settings: options.settings ?? fakeSettings().settings,
    modelRegistry: {
      getAvailable: () => options.models ?? [m1, m2, m3],
      find: (provider: string, id: string) =>
        (options.models ?? [m1, m2, m3]).find((m) => m.provider === provider && m.id === id),
    },
    sessionManager: { getCwd: () => "/work" },
    configuredThinkingLevel: () => options.configured ?? "low",
    getAvailableEffortSelectors: () => options.effortSelectors ?? [...EFFORTS],
    resolveRoleModelWithThinking: () =>
      options.roleModel ?? { model: options.model ?? m1, explicitThinkingLevel: false },
    setThinkingLevel: vi.fn(),
    setModelTemporary: vi.fn(async (model: Model) => {
      session.model = model;
    }),
  };
  return session as unknown as Session & {
    setThinkingLevel: ReturnType<typeof vi.fn>;
    setModelTemporary: ReturnType<typeof vi.fn>;
  };
}

function fakeSdk(overrides: Partial<SdkModules> = {}): SdkModules {
  const sdk = {
    getSupportedEfforts: (model: Model) => (model.reasoning ? EFFORTS : []),
    resolveConfiguredThinkingLevel: (_model: Model, thought: string) =>
      thought === "bogus" ? undefined : thought === "ultra" ? "high" : thought,
    newSessionThinkingLevel: (
      _model: Model,
      roleLevel: string | undefined,
      configuredDefault: string,
    ) => roleLevel ?? configuredDefault,
    getDefaultThinkingLevel: () => "medium",
    getKnownRoleIds: () => ["default", "smol", "slow", "task", "reviewer"],
    builtinModelRoleIds: ["default", "smol", "slow", "task"],
    getRoleInfo: (role: string) => ({
      section: (role === "smol" ? "kind" : "chat") as "chat" | "kind",
      accepts: (model: Model) => !(role === "task" && model.provider !== "p"),
    }),
    resolveModelRoleValue: (value: string, pool: Model[]) => {
      const parse = (
        candidate: string,
      ): { model?: Model; thinkingLevel?: string; explicitThinkingLevel: boolean } => {
        if (candidate.startsWith("@")) {
          const role = candidate.slice(1);
          const configured = (currentSettings?.getModelRole(role) ?? candidate) as string;
          return configured === candidate ? { explicitThinkingLevel: false } : parse(configured);
        }
        const model = pool.find(
          (m) =>
            candidate === `${m.provider}/${m.id}` || candidate.startsWith(`${m.provider}/${m.id}:`),
        );
        if (!model) return { explicitThinkingLevel: false };
        const thought = candidate.slice(`${model.provider}/${model.id}`.length).replace(/^:/, "");
        return {
          model,
          ...(thought ? { thinkingLevel: thought } : {}),
          explicitThinkingLevel: Boolean(thought),
        };
      };
      return parse(value);
    },
  };
  return { ...sdk, ...overrides } as unknown as SdkModules;
}

// resolveModelRoleValue 的 @role 回退需要当前 session 的 settings，由各用例在构造 session 后注入。
let currentSettings: OmpRoleSettings | undefined;
function wireSettings(session: Session): Session {
  currentSettings = session.settings;
  return session;
}

it("supportsRoleSelector 覆盖裸选择器、显式档位与非推理模型", () => {
  const sdk = fakeSdk();
  expect(supportsRoleSelector(sdk, [m1, m2], undefined)).toBe(false);
  expect(supportsRoleSelector(sdk, [m1, m2], "p/m1")).toBe(true);
  expect(supportsRoleSelector(sdk, [m1, m2], "p/m1:high")).toBe(true);
  expect(supportsRoleSelector(sdk, [m1, m2], "p/m1:auto")).toBe(true);
  expect(supportsRoleSelector(sdk, [m1, m2], "p/m1:default")).toBe(false);
  expect(supportsRoleSelector(sdk, [m1, m2], "p/m2")).toBe(true);
  expect(supportsRoleSelector(sdk, [m1, m2], "p/m2:off")).toBe(false);
  expect(supportsRoleSelector(sdk, [m1], "p/missing")).toBe(false);
});

it("chatDefaultSelection：auto 直通、thinkingLevel 优先、无效档位回退 off、非推理为 default", () => {
  const sdk = fakeSdk();
  expect(
    chatDefaultSelection(sdk, fakeSession({ configured: "auto", thinkingLevel: "high" })),
  ).toEqual({
    providerId: "p",
    modelId: "m1",
    options: { reasoningLevel: "auto" },
  });
  expect(
    chatDefaultSelection(sdk, fakeSession({ configured: "low", thinkingLevel: "high" })),
  ).toEqual({
    providerId: "p",
    modelId: "m1",
    options: { reasoningLevel: "high" },
  });
  expect(chatDefaultSelection(sdk, fakeSession({ configured: "ultra" }))).toMatchObject({
    options: { reasoningLevel: "high" },
  });
  expect(chatDefaultSelection(sdk, fakeSession({ configured: "bogus" }))).toMatchObject({
    options: { reasoningLevel: "off" },
  });
  expect(chatDefaultSelection(sdk, fakeSession({ model: m2, configured: "high" }))).toMatchObject({
    providerId: "p",
    modelId: "m2",
    options: { reasoningLevel: "default" },
  });
  expect(chatDefaultSelection(sdk, fakeSession({ model: undefined }))).toBeUndefined();
});

it("applyOmpEffort：default 按角色规则重算、显式档位校验、未指定不触碰", () => {
  const sdk = fakeSdk();
  const withRole = fakeSession({
    roleModel: { model: m1, explicitThinkingLevel: true, thinkingLevel: "low" },
  });
  applyOmpEffort(sdk, withRole, m1, "default");
  expect(withRole.setThinkingLevel).toHaveBeenCalledWith("low", false);

  const foreignRole = fakeSession({
    roleModel: { model: m2, explicitThinkingLevel: true, thinkingLevel: "low" },
  });
  applyOmpEffort(sdk, foreignRole, m1, "default");
  expect(foreignRole.setThinkingLevel).toHaveBeenCalledWith("medium", false);

  const explicit = fakeSession({});
  applyOmpEffort(sdk, explicit, m1, "high");
  expect(explicit.setThinkingLevel).toHaveBeenCalledWith("high", false);
  expect(() => applyOmpEffort(sdk, explicit, m1, "bogus-thought")).toThrow(
    expect.objectContaining({ publicMessage: true }),
  );
  explicit.setThinkingLevel.mockClear();
  applyOmpEffort(sdk, explicit, m1, undefined);
  expect(explicit.setThinkingLevel).not.toHaveBeenCalled();
});

it("applyTemporaryModel：缺失模型拒绝、同模型不重复切换、切换后未生效拒绝", async () => {
  const sdk = fakeSdk();
  const same = fakeSession({ model: m1 });
  await applyTemporaryModel(sdk, same, { provider: "p", model: "m1", thought: "high" });
  expect(same.setModelTemporary).not.toHaveBeenCalled();
  expect(same.setThinkingLevel).toHaveBeenCalledWith("high", false);

  const switching = fakeSession({ model: m1 });
  await applyTemporaryModel(sdk, switching, { provider: "q", model: "m3", thought: "low" });
  expect(switching.setModelTemporary).toHaveBeenCalledWith(m3);

  const missing = fakeSession({});
  await expect(
    applyTemporaryModel(sdk, missing, { provider: "p", model: "nope", thought: "low" }),
  ).rejects.toMatchObject({ code: "fault.omp.modelUnavailable" });
  expect(missing.setModelTemporary).not.toHaveBeenCalled();

  const stuck = fakeSession({ model: m1 });
  stuck.setModelTemporary.mockResolvedValue(undefined);
  await expect(
    applyTemporaryModel(sdk, stuck, { provider: "p", model: "m2", thought: "default" }),
  ).rejects.toMatchObject({ code: "fault.omp.modelUnavailable" });
  expect(stuck.setThinkingLevel).not.toHaveBeenCalled();
});

it("readSessionModelLevels（session 域）：四角色、候选并集、不可用原因与 revision 稳定性", () => {
  const sdk = fakeSdk();
  const { settings, state } = fakeSettings({ smol: "p/m2", slow: "p/gone", task: "q/m3:high" });
  const session = wireSettings(fakeSession({ settings, configured: "low" }));
  const view = readSessionModelLevels(sdk, session);
  expect(view.roles).toEqual(["default", "smol", "slow", "task"]);
  expect(view.levels.default).toEqual({ providerId: "p", modelId: "m1", thought: "low" });
  expect(view.levels.smol).toEqual({ providerId: "p", modelId: "m2", thought: "default" });
  expect(view.levels.slow).toBeNull();
  expect(view.unavailable).toEqual({ slow: "unavailable", task: "unavailable" });
  // task 只接受 provider=p：q/m3 被排除 → unavailable。
  expect(view.levels.task).toBeNull();
  expect(view.unavailable?.task).toBe("unavailable");
  expect(view.revision).toMatch(/^[a-f0-9]{64}$/);
  expect(readSessionModelLevels(sdk, session).revision).toBe(view.revision);

  state.values.set("smol", "p/m1");
  state.globals.set("smol", "p/m1");
  expect(readSessionModelLevels(sdk, session).revision).not.toBe(view.revision);

  const modelIds = view.models.map((m) => `${m.providerId}/${m.modelId}`);
  expect(modelIds).toEqual(["p/m1", "p/m2", "q/m3"]);
  expect(view.models.find((m) => m.modelId === "m1")?.thoughts).toEqual([
    "off",
    "auto",
    ...EFFORTS,
  ]);
  expect(view.models.find((m) => m.modelId === "m1")?.defaultThought).toBe("medium");
  expect(view.models.find((m) => m.modelId === "m2")?.thoughts).toEqual(["default"]);
  expect(view.models.find((m) => m.modelId === "m1")?.roles).toContain("default");
});

it("readSessionModelLevels 未配置角色标记 unconfigured，defaultSelection 覆盖默认角色", () => {
  const sdk = fakeSdk();
  const { settings } = fakeSettings({ smol: "p/m2" });
  const session = wireSettings(fakeSession({ settings }));

  const selection: ModelSelection = {
    providerId: "p",
    modelId: "m2",
    options: { reasoningLevel: "high" },
  };
  const view = readSessionModelLevels(sdk, session, selection);
  expect(view.levels.default).toEqual({ providerId: "p", modelId: "m2", thought: "default" });
  expect(view.levels.slow).toBeNull();
  expect(view.unavailable?.slow).toBe("unconfigured");

  const missing = readSessionModelLevels(sdk, session, {
    providerId: "p",
    modelId: "ghost",
  });
  expect(missing.levels.default).toBeNull();
  expect(missing.unavailable?.default).toBe("unavailable");
});

function fakeLevels(
  overrides: {
    known?: (cwd: string) => boolean;
    session?: Session;
  } = {},
) {
  const sdk = fakeSdk();
  const session = overrides.session ?? wireSettings(fakeSession());
  const updateCatalogue = vi.fn();
  const levels = new OmpChatModelLevels(
    sdk,
    async (_cwd, read) => read(session),
    () => "/work",
    overrides.known ?? (() => true),
    updateCatalogue,
  );
  return { levels, updateCatalogue };
}

it("OmpChatModelLevels.read：参数校验、已知目录会话域、未知目录与未初始化拒绝", async () => {
  const { levels } = fakeLevels({ known: (cwd) => cwd === "/work" });
  await expect(levels.read([])).resolves.toMatchObject({
    roles: expect.arrayContaining(["reviewer"]),
  });
  await expect(levels.read([{ workspacePath: "/work" }])).resolves.toMatchObject({
    roles: ["default", "smol", "slow", "task"],
  });
  await expect(levels.read([{ workspacePath: "/elsewhere" }])).rejects.toThrow(
    "无法读取此工作目录的模型。",
  );
  await expect(levels.read([{ workspacePath: "" }])).rejects.toThrow("模型查询参数无效。");
  await expect(levels.read([42])).rejects.toThrow("模型查询参数无效。");
  await expect(levels.read([{ workspacePath: "/work" }, "extra"])).rejects.toThrow(
    "模型查询参数无效。",
  );

  const noDir = new OmpChatModelLevels(
    fakeSdk(),
    async (_cwd, read) => read(fakeSession()),
    () => undefined,
    () => true,
    () => {},
  );
  await expect(noDir.read([])).rejects.toThrow("OMP 尚未初始化。");
});

it("全局域：自定义角色分组与已验证模型不含 auto", async () => {
  const { settings } = fakeSettings({ reviewer: "q/m3" });
  // reviewer 角色的 accepts 在 fakeSdk 中对所有模型放行（仅 task 受限）。
  const session = wireSettings(fakeSession({ settings }));
  const { levels } = fakeLevels({ session });
  const view = await levels.read([]);
  expect(view.roleGroups).toMatchObject({
    default: "chat",
    smol: "special",
    reviewer: "custom",
  });
  const m3 = view.models.find((m) => m.modelId === "m3");
  expect(m3?.thoughts).toEqual(["default", "off", ...EFFORTS]);
  const m1 = view.models.find((m) => m.modelId === "m1");
  expect(m1?.thoughts).toEqual(["default", "off", "auto", ...EFFORTS]);
});

it("write 全流程：revision 校验、拼装选择器、落盘验证与目录更新", async () => {
  const { settings, state } = fakeSettings({ smol: "p/m2" });
  const session = wireSettings(fakeSession({ settings }));
  const { levels, updateCatalogue } = fakeLevels({ session });
  const before = await levels.read([]);
  updateCatalogue.mockClear();

  const after = await levels.write([
    {
      revision: before.revision,
      role: "smol",
      selection: { providerId: "p", modelId: "m1", thought: "high" },
    },
  ]);
  expect(state.setModelRole).toHaveBeenCalledWith("smol", "p/m1:high");
  expect(state.flush).toHaveBeenCalledTimes(1);
  expect(after.levels.smol).toEqual({ providerId: "p", modelId: "m1", thought: "high" });
  expect(updateCatalogue).toHaveBeenCalled();

  // thought=default 时写入裸选择器。
  const current = await levels.read([]);
  await levels.write([
    {
      revision: current.revision,
      role: "slow",
      selection: { providerId: "p", modelId: "m2", thought: "default" },
    },
  ]);
  expect(state.setModelRole).toHaveBeenLastCalledWith("slow", "p/m2");
});

it("write 拒绝：参数无效、revision 过时、角色未知、选择不兼容、选择器解析不一致", async () => {
  const { settings } = fakeSettings();
  const session = wireSettings(fakeSession({ settings }));
  const { levels } = fakeLevels({ session });
  const view = await levels.read([]);

  await expect(
    levels.write([
      {
        revision: "zz",
        role: "smol",
        selection: { providerId: "p", modelId: "m1", thought: "high" },
      },
    ]),
  ).rejects.toThrow("模型设置参数无效。");
  await expect(levels.write([])).rejects.toThrow("模型设置参数无效。");
  await expect(
    levels.write([
      {
        revision: view.revision,
        role: "smol",
        selection: { providerId: "p", modelId: "m1", thought: "high" },
        extra: 1,
      },
    ]),
  ).rejects.toThrow("模型设置参数无效。");

  await expect(
    levels.write([
      {
        revision: "0".repeat(64),
        role: "smol",
        selection: { providerId: "p", modelId: "m1", thought: "high" },
      },
    ]),
  ).rejects.toThrow("OMP 设置已变化，请刷新后重试。");

  await expect(
    levels.write([
      {
        revision: view.revision,
        role: "nope",
        selection: { providerId: "p", modelId: "m1", thought: "high" },
      },
    ]),
  ).rejects.toThrow("OMP 模型角色不可用。");

  await expect(
    levels.write([
      {
        revision: view.revision,
        role: "task",
        selection: { providerId: "q", modelId: "m3", thought: "low" },
      },
    ]),
  ).rejects.toThrow("模型或思考档位与此角色不兼容。");

  await expect(
    levels.write([
      {
        revision: view.revision,
        role: "smol",
        selection: { providerId: "p", modelId: "m1", thought: "bogus" },
      },
    ]),
  ).rejects.toThrow("模型或思考档位与此角色不兼容。");
});

it("write 拒绝更高优先级来源与不可解析的选择器，flush 失败时取消pending", async () => {
  const { settings, state } = fakeSettings();
  const session = wireSettings(fakeSession({ settings }));
  const { levels } = fakeLevels({ session });
  state.provenance.set("smol", "project");
  const view = await levels.read([]);
  await expect(
    levels.write([
      {
        revision: view.revision,
        role: "smol",
        selection: { providerId: "p", modelId: "m1", thought: "high" },
      },
    ]),
  ).rejects.toThrow("此角色受更高优先级的项目或 OMP 配置控制，不能在此覆盖。");
  state.provenance.delete("smol");

  const freshView = await levels.read([]);
  state.flush.mockRejectedValueOnce(new Error("flush exploded"));
  await expect(
    levels.write([
      {
        revision: freshView.revision,
        role: "smol",
        selection: { providerId: "p", modelId: "m1", thought: "high" },
      },
    ]),
  ).rejects.toThrow("OMP 设置未能保存，请刷新后重试。");
  expect(state.cancelPendingSaves).toHaveBeenCalledTimes(1);
});

it("write 落盘后验证不一致时拒绝并提示重新读取", async () => {
  const { settings, state } = fakeSettings();
  // setModelRole 不真正写入，模拟 SDK 同键并发保护跳过陈旧写入。
  state.setModelRole.mockImplementation(() => {});
  const session = wireSettings(fakeSession({ settings }));
  const { levels } = fakeLevels({ session });
  const view = await levels.read([]);
  await expect(
    levels.write([
      {
        revision: view.revision,
        role: "smol",
        selection: { providerId: "p", modelId: "m1", thought: "high" },
      },
    ]),
  ).rejects.toThrow("未能确认已保存，请重新读取 OMP 设置。");
});

it("读探针在 open-probe 阶段失败时仅给通用文案，不记录阶段日志", async () => {
  const failing = new OmpChatModelLevels(
    fakeSdk(),
    async () => {
      throw new Error("probe exploded");
    },
    () => "/work",
    () => true,
    () => {},
  );
  await expect(failing.read([])).rejects.toThrow("无法读取 OMP 模型设置。");
});

it("并发 write 串行执行：第二个写在第一个完成后才开始", async () => {
  const { settings } = fakeSettings();
  const session = wireSettings(fakeSession({ settings }));
  const events: string[] = [];
  const { promise: gate, resolve: releaseFirst } = Promise.withResolvers<void>();
  let probeCalls = 0;
  let gateArmed = false;
  const sdk = fakeSdk();
  const levels = new OmpChatModelLevels(
    sdk,
    async (_cwd, read) => {
      probeCalls++;
      if (gateArmed && probeCalls === 1) {
        events.push("first-probe-start");
        await gate;
        events.push("first-probe-end");
      }
      return read(session);
    },
    () => "/work",
    () => true,
    () => {},
  );
  const changes = (revision: string) => ({
    revision,
    role: "ghostname" as string,
    selection: { providerId: "p", modelId: "m1", thought: "high" },
  });
  // 先取一个 revision 供两次写入共用（第一个写入因未知角色失败，revision 不变）。
  const view = await levels.read([]);
  events.length = 0;
  probeCalls = 0;
  gateArmed = true;
  const first = levels.write([changes(view.revision)]).then(
    () => events.push("first-settled-ok"),
    () => events.push("first-settled-error"),
  );
  const second = levels.write([changes(view.revision)]).then(
    () => events.push("second-settled-ok"),
    () => events.push("second-settled-error"),
  );
  await vi.waitFor(() => expect(probeCalls).toBeGreaterThan(0));
  expect(events).toEqual(["first-probe-start"]);
  releaseFirst();
  await Promise.all([first, second]);
  expect(events[0]).toBe("first-probe-start");
  expect(events.findIndex((e) => e.startsWith("second-settled"))).toBeGreaterThan(
    events.indexOf("first-probe-end"),
  );
  expect(events.findIndex((e) => e.startsWith("second-settled"))).toBeGreaterThan(
    events.indexOf("first-settled-error"),
  );
});

it("turnSelection 返回默认选择并更新目录，无模型时拒绝", async () => {
  const session = wireSettings(fakeSession({}));
  const { levels, updateCatalogue } = fakeLevels({ session });
  await expect(levels.turnSelection("/work")).resolves.toEqual({
    providerId: "p",
    modelId: "m1",
    options: { reasoningLevel: "low" },
  });
  expect(updateCatalogue).toHaveBeenCalledWith("/work", session);

  const empty = fakeLevels({ session: fakeSession({ model: undefined }) });
  await expect(empty.levels.turnSelection("/work")).rejects.toMatchObject({
    code: "fault.omp.modelUnavailable",
  });
});

it("projectModelSelectionView：分组、默认偏好、三种 selectionIssue 与参数上限", () => {
  const levelsOf = (model: Model) => (model.reasoning ? ["default", "high"] : ["default"]);
  const catalogue = (preferred?: ModelSelection) => ({ models: [m3, m1, m2], preferred });
  const selectionFor = (wanted?: ModelSelection) => {
    if (!wanted) return undefined;
    const model = [m1, m2, m3].find(
      (m) => m.provider === wanted.providerId && m.id === wanted.modelId,
    );
    if (!model) return undefined;
    const thought = wanted.options?.reasoningLevel ?? "default";
    return levelsOf(model).includes(thought) ? wanted : undefined;
  };

  const preferred: ModelSelection = {
    providerId: "p",
    modelId: "m1",
    options: { reasoningLevel: "default" },
  };
  const view = projectModelSelectionView([], catalogue(preferred), levelsOf, selectionFor);
  expect(view.revision).toBe(1);
  expect(view.providers.map((p) => p.providerId)).toEqual(["q", "p"]);
  expect(view.preferredSelection).toEqual(preferred);
  expect(view.effectiveSelection).toEqual(preferred);
  expect(view).not.toHaveProperty("selectionIssue");
  const pProvider = view.providers.find((p) => p.providerId === "p")!;
  expect(pProvider.providerName).toBe("p");
  expect(pProvider.models.find((m) => m.modelId === "m2")!.config.properties.inputFormat).toEqual({
    supportsImage: true,
  });
  expect(pProvider.models.find((m) => m.modelId === "m1")!.config.properties.inputFormat).toEqual({
    supportsImage: false,
  });
  expect(
    pProvider.models.find((m) => m.modelId === "m1")!.config.optionSpecs.reasoningLevel,
  ).toEqual({
    values: ["default", "high"],
  });

  // 旧形态 {selection: null} 回退到 preferred。
  expect(
    projectModelSelectionView([{ selection: null }], catalogue(preferred), levelsOf, selectionFor)
      .effectiveSelection,
  ).toEqual(preferred);

  // 模型存在但思考档位不支持。
  const badLevel = projectModelSelectionView(
    [{ selection: { providerId: "p", modelId: "m2", options: { reasoningLevel: "high" } } }],
    catalogue(preferred),
    levelsOf,
    selectionFor,
  );
  expect(badLevel.effectiveSelection).toBeNull();
  expect(badLevel.selectionIssue).toBe("reasoning-level-not-supported");

  // 模型不存在。
  const missing = projectModelSelectionView(
    [{ selection: { providerId: "p", modelId: "ghost" } }],
    catalogue(preferred),
    levelsOf,
    selectionFor,
  );
  expect(missing.selectionIssue).toBe("model-not-found");

  // 无 wanted 且无 preferred。
  const none = projectModelSelectionView([], catalogue(undefined), levelsOf, selectionFor);
  expect(none.selectionIssue).toBe("selection-missing");
  expect(none).not.toHaveProperty("preferredSelection");

  const validQuery = { selection: null };
  // 多余参数和无效选择都是来自非 TypeScript 调用方的输入。
  expect(() =>
    Reflect.apply(projectModelSelectionView, undefined, [
      [validQuery, validQuery],
      catalogue(preferred),
      levelsOf,
      selectionFor,
    ]),
  ).toThrow(expect.objectContaining({ code: "INVALID_ARGUMENT" }));
  expect(() =>
    Reflect.apply(projectModelSelectionView, undefined, [
      [{ selection: { providerId: 42, modelId: "m1" } }],
      catalogue(preferred),
      levelsOf,
      selectionFor,
    ]),
  ).toThrow(ZodError);
});
