import type { SessionUsageState } from "@zcode/shared/zcode-protocol-v4";
import { expect, it } from "vitest";
import type {
  OmpSessionManager,
  Session,
} from "../../../packages/server/src/production/omp-sdk.js";
import {
  liveOmpMode,
  liveOmpTeamEnabled,
  projectOmpUsage,
  sameOmpUsage,
  savedOmpMode,
  savedOmpTeam,
} from "../../../packages/server/src/production/omp-usage.js";

type BranchEntry = {
  id: string;
  type: string;
  mode?: string;
  data?: { workModeId?: unknown };
};

function managerWithBranch(entries: BranchEntry[]): OmpSessionManager {
  return {
    getBranchView: () => entries,
  } as unknown as OmpSessionManager;
}

function managerWithStats(stats: Record<string, unknown>): OmpSessionManager {
  return {
    getUsageStatistics: () => stats,
  } as unknown as OmpSessionManager;
}

function sessionWith(modes: {
  plan?: unknown;
  prewalk?: unknown;
  goal?: unknown;
  vibe?: unknown;
}): Session {
  return {
    getPlanModeState: () => modes.plan,
    getPrewalkState: () => modes.prewalk,
    getGoalModeState: () => modes.goal,
    getVibeModeState: () => modes.vibe,
  } as unknown as Session;
}

it("liveOmpMode 按 plan > prewalk > goal > vibe 优先级投影", () => {
  const all = sessionWith({
    plan: { enabled: true },
    prewalk: { phase: "x" },
    goal: { enabled: true },
    vibe: { enabled: true, workModeId: "team" },
  });
  expect(liveOmpMode(all)).toBe("plan");
  expect(
    liveOmpMode(sessionWith({ plan: { enabled: false }, prewalk: 1, goal: { enabled: true } })),
  ).toBe("prewalk");
  expect(liveOmpMode(sessionWith({ goal: { enabled: true }, vibe: { enabled: true } }))).toBe(
    "goal",
  );
  expect(liveOmpMode(sessionWith({ goal: { goal: { status: "paused" } } }))).toBe("goal");
  expect(liveOmpMode(sessionWith({ goal: { goal: { status: "running" } } }))).toBeUndefined();
  expect(liveOmpMode(sessionWith({ vibe: { enabled: true, workModeId: "deep" } }))).toBe("deep");
  expect(liveOmpMode(sessionWith({ vibe: { enabled: true } }))).toBe("vibe");
  expect(
    liveOmpMode(sessionWith({ vibe: { enabled: false, workModeId: "deep" } })),
  ).toBeUndefined();
  expect(liveOmpMode(sessionWith({}))).toBeUndefined();
});

it("liveOmpTeamEnabled 仅在 vibe 启用且 workModeId 为 team 时为真", () => {
  expect(liveOmpTeamEnabled(sessionWith({ vibe: { enabled: true, workModeId: "team" } }))).toBe(
    true,
  );
  expect(liveOmpTeamEnabled(sessionWith({ vibe: { enabled: true, workModeId: "solo" } }))).toBe(
    false,
  );
  expect(liveOmpTeamEnabled(sessionWith({ vibe: { enabled: false, workModeId: "team" } }))).toBe(
    false,
  );
  expect(liveOmpTeamEnabled(sessionWith({}))).toBe(false);
});

it.each([
  [[{ id: "1", type: "mode_change", mode: "plan" }], "plan"],
  [[{ id: "1", type: "mode_change", mode: "prewalk" }], "prewalk"],
  [[{ id: "1", type: "mode_change", mode: "goal" }], "goal"],
  [[{ id: "1", type: "mode_change", mode: "goal_paused" }], "goal"],
  [[{ id: "1", type: "mode_change", mode: "vibe", data: { workModeId: "team" } }], "team"],
  [[{ id: "1", type: "mode_change", mode: "vibe" }], "vibe"],
  [[{ id: "1", type: "mode_change", mode: "vibe", data: { workModeId: 42 } }], "vibe"],
])("savedOmpMode 映射最近的模式变更 %j", (entries, expected) => {
  expect(savedOmpMode(managerWithBranch(entries as BranchEntry[]))).toBe(expected);
});

it("savedOmpMode 跳过非模式条目、取最近模式，未知模式直接返回 undefined", () => {
  expect(
    savedOmpMode(
      managerWithBranch([
        { id: "1", type: "mode_change", mode: "plan" },
        { id: "2", type: "message" },
        { id: "3", type: "mode_change", mode: "vibe", data: { workModeId: "solo" } },
      ]),
    ),
  ).toBe("solo");
  // 最近的 mode_change 是未知模式：不回退到更早的 plan。
  expect(
    savedOmpMode(
      managerWithBranch([
        { id: "1", type: "mode_change", mode: "plan" },
        { id: "2", type: "mode_change", mode: "mystery" },
      ]),
    ),
  ).toBeUndefined();
  expect(savedOmpMode(managerWithBranch([]))).toBeUndefined();
  expect(savedOmpMode(managerWithBranch([{ id: "1", type: "message" }]))).toBeUndefined();
});

it("savedOmpTeam 以最近一次模式变更为准：其后无变更才算启用", () => {
  expect(
    savedOmpTeam(
      managerWithBranch([
        { id: "t1", type: "mode_change", mode: "vibe", data: { workModeId: "team" } },
      ]),
    ),
  ).toEqual({ enabled: true, entryId: "t1" });
  expect(
    savedOmpTeam(
      managerWithBranch([
        { id: "p0", type: "mode_change", mode: "plan" },
        { id: "t1", type: "mode_change", mode: "vibe", data: { workModeId: "team" } },
        { id: "m9", type: "message" },
      ]),
    ),
  ).toEqual({ enabled: true, entryId: "t1" });
  // team 之后又有模式变更：禁用，entryId 指向其后的变更。
  expect(
    savedOmpTeam(
      managerWithBranch([
        { id: "t1", type: "mode_change", mode: "vibe", data: { workModeId: "team" } },
        { id: "p2", type: "mode_change", mode: "plan" },
      ]),
    ),
  ).toEqual({ enabled: false, entryId: "p2" });
  // 非 team 的 vibe 变更同样覆盖在先的 team。
  expect(
    savedOmpTeam(
      managerWithBranch([
        { id: "t1", type: "mode_change", mode: "vibe", data: { workModeId: "team" } },
        { id: "v2", type: "mode_change", mode: "vibe", data: { workModeId: "solo" } },
      ]),
    ),
  ).toEqual({ enabled: false, entryId: "v2" });
  expect(
    savedOmpTeam(managerWithBranch([{ id: "p1", type: "mode_change", mode: "plan" }])),
  ).toEqual({
    enabled: false,
  });
  expect(savedOmpTeam(managerWithBranch([]))).toEqual({ enabled: false });
});

it("projectOmpUsage 投影累计量、缓存命中率与上下文窗口", () => {
  const usage = projectOmpUsage(
    managerWithStats({ input: 10, output: 5, cacheRead: 30, cacheWrite: 10 }),
    {
      activeModel: { providerId: "p", modelId: "m", name: "Model" },
      activeMode: "plan",
      effectiveThinkingLevel: "high",
      tokensPerSecond: 12.5,
      context: { tokens: 100, contextWindow: 1000 },
    },
  );
  expect(usage.cumulative).toEqual({
    inputTokens: 10,
    outputTokens: 5,
    cacheReadTokens: 30,
    cacheWriteTokens: 10,
  });
  expect(usage.contextWindow).toEqual({
    usedTokens: 100,
    maxTokens: 1000,
    autoCompactThresholdTokens: null,
    cache: { inputTokens: 10, cacheReadTokens: 30, cacheWriteTokens: 10, hitRate: 30 / 50 },
  });
  expect(usage.activeModel).toEqual({ providerId: "p", modelId: "m", name: "Model" });
  expect(usage.activeMode).toBe("plan");
  expect(usage.effectiveThinkingLevel).toBe("high");
  expect(usage.tokensPerSecond).toBe(12.5);
});

it.each([-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 53, "12", null, undefined])(
  "projectOmpUsage 把无效计数 %j 归一为缺失且累计记 0、无缓存",
  (bad) => {
    const usage = projectOmpUsage(
      managerWithStats({ input: bad, output: 3, cacheRead: 0, cacheWrite: 0 }),
      {},
    );
    expect(usage.cumulative.inputTokens).toBe(0);
    expect(usage.cumulative.outputTokens).toBe(3);
    expect(usage.contextWindow).toBeNull();
  },
);

it("projectOmpUsage 保留真实缓存读取量，但分母缺失时不计算命中率", () => {
  const usage = projectOmpUsage(managerWithStats({ input: 100, output: 3, cacheRead: 7 }), {});
  expect(usage.cumulative.cacheReadTokens).toBe(7);
  expect(usage.contextWindow).toBeNull();
});

it("projectOmpUsage 仅有缓存时仍建立 contextWindow，计数全零时不建立缓存", () => {
  const withCache = projectOmpUsage(
    managerWithStats({ input: 0, output: 0, cacheRead: 7, cacheWrite: 0 }),
    {},
  );
  expect(withCache.contextWindow).toEqual({
    usedTokens: null,
    maxTokens: null,
    autoCompactThresholdTokens: null,
    cache: { inputTokens: 0, cacheReadTokens: 7, cacheWriteTokens: 0, hitRate: 1 },
  });

  const zero = projectOmpUsage(
    managerWithStats({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }),
    {
      context: { tokens: 0, contextWindow: 0 },
    },
  );
  // usedTokens=0 有效、maxTokens 的 0 被 || 归一为 null；无缓存。
  expect(zero.contextWindow).toEqual({
    usedTokens: 0,
    maxTokens: null,
    autoCompactThresholdTokens: null,
  });

  const invalidContext = projectOmpUsage(
    managerWithStats({ input: 1, output: 0, cacheRead: 0, cacheWrite: 0 }),
    {
      context: { tokens: 1.5, contextWindow: 2048 },
    },
  );
  expect(invalidContext.contextWindow?.usedTokens).toBeNull();
  expect(invalidContext.contextWindow?.maxTokens).toBe(2048);
});

it("projectOmpUsage 可选字段：空字符串不输出、tokensPerSecond=0 输出", () => {
  const usage = projectOmpUsage(
    managerWithStats({ input: 1, output: 2, cacheRead: 0, cacheWrite: 0 }),
    {
      activeMode: "",
      effectiveThinkingLevel: "",
      tokensPerSecond: 0,
    },
  );
  expect(usage).not.toHaveProperty("activeMode");
  expect(usage).not.toHaveProperty("effectiveThinkingLevel");
  expect(usage).not.toHaveProperty("activeModel");
  expect(usage.tokensPerSecond).toBe(0);
});

const baseUsage: SessionUsageState = {
  contextWindow: {
    usedTokens: 10,
    maxTokens: 100,
    autoCompactThresholdTokens: null,
    cache: { inputTokens: 10, cacheReadTokens: 30, cacheWriteTokens: 10, hitRate: 0.6 },
  },
  cumulative: { inputTokens: 10, outputTokens: 5, cacheReadTokens: 30, cacheWriteTokens: 10 },
  activeModel: { providerId: "p", modelId: "m", name: "Model" },
  activeMode: "plan",
  effectiveThinkingLevel: "high",
  tokensPerSecond: 3,
};

it("sameOmpUsage 对等对象为真，任一受比较字段变化为假", () => {
  expect(sameOmpUsage(baseUsage, structuredClone(baseUsage))).toBe(true);
  const variants: SessionUsageState[] = [
    { ...baseUsage, contextWindow: { ...baseUsage.contextWindow!, usedTokens: 11 } },
    { ...baseUsage, contextWindow: { ...baseUsage.contextWindow!, maxTokens: 101 } },
    { ...baseUsage, contextWindow: { ...baseUsage.contextWindow!, autoCompactThresholdTokens: 5 } },
    {
      ...baseUsage,
      contextWindow: {
        ...baseUsage.contextWindow!,
        cache: { ...baseUsage.contextWindow!.cache!, hitRate: 0.7 },
      },
    },
    { ...baseUsage, cumulative: { ...baseUsage.cumulative, inputTokens: 11 } },
    { ...baseUsage, cumulative: { ...baseUsage.cumulative, outputTokens: 6 } },
    { ...baseUsage, cumulative: { ...baseUsage.cumulative, cacheReadTokens: 31 } },
    { ...baseUsage, cumulative: { ...baseUsage.cumulative, cacheWriteTokens: 11 } },
    { ...baseUsage, activeModel: { ...baseUsage.activeModel!, providerId: "q" } },
    { ...baseUsage, activeModel: { ...baseUsage.activeModel!, modelId: "n" } },
    { ...baseUsage, activeModel: { ...baseUsage.activeModel!, name: "Other" } },
    { ...baseUsage, activeMode: "goal" },
    { ...baseUsage, effectiveThinkingLevel: "low" },
    { ...baseUsage, tokensPerSecond: 4 },
    { ...baseUsage, contextWindow: null },
  ];
  for (const variant of variants) expect(sameOmpUsage(baseUsage, variant)).toBe(false);
});

it("sameOmpUsage 不比较 cache 的原始拆分量，只比较 hitRate", () => {
  const redistributed: SessionUsageState = {
    ...baseUsage,
    contextWindow: {
      ...baseUsage.contextWindow!,
      cache: { inputTokens: 999, cacheReadTokens: 3, cacheWriteTokens: 0, hitRate: 0.6 },
    },
  };
  expect(sameOmpUsage(baseUsage, redistributed)).toBe(true);
  expect(
    sameOmpUsage({ ...baseUsage, contextWindow: null }, { ...baseUsage, contextWindow: null }),
  ).toBe(true);
});
