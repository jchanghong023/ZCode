import { afterEach, expect, it, vi } from "vitest";
import { setServiceLogWriter } from "@zcode/services/logger";
import {
  getProviderUsage,
  ompUsageLogger,
  type OmpProviderUsageRegistry,
} from "../../../packages/server/src/production/omp-provider-usage.js";

type Credential = {
  id: number;
  provider: string;
  credential: { type: "oauth" } | { type: "api_key"; key: string };
};

type UsageRegistry = OmpProviderUsageRegistry["authStorage"]["usage"];
type Report = NonNullable<Awaited<ReturnType<UsageRegistry["reports"]>>>[number];
type LimitInput = Report["limits"][number];

interface FakeConfig {
  credentials?: Credential[];
  available?: string[];
  sources?: Map<string, { kind: string; concrete: boolean } | undefined>;
  providersWithUsage?: Set<string>;
  reports?: Map<string, Report[] | Error>;
  rejections?: Map<string, number>;
  revalidateError?: Error;
  baseUrls?: Map<string, string>;
}

const capturedLogs: { level: string; meta: Record<string, unknown> }[] = [];

function makeRegistry(config: FakeConfig) {
  const calls = {
    revalidate: 0,
    reports: [] as { provider: string; resolverResult: string | undefined }[],
    authRejection: [] as [string, number][],
  };
  const registry: OmpProviderUsageRegistry = {
    getAvailable: () => (config.available ?? []).map((provider) => ({ provider })),
    getProviderBaseUrl: (provider) => config.baseUrls?.get(provider),
    authStorage: {
      credentials: {
        revalidate: async () => {
          calls.revalidate++;
          if (config.revalidateError) throw config.revalidateError;
        },
        snapshot: () => ({ credentials: config.credentials ?? [] }),
      },
      keys: {
        source: (provider) => config.sources?.get(provider),
      },
      usage: {
        providerFor: (provider) =>
          config.providersWithUsage?.has(provider) ? { name: provider } : undefined,
        reports: async (options) => {
          calls.reports.push({
            provider: options.provider,
            resolverResult: options.baseUrlResolver(options.provider),
          });
          const entry = config.reports?.get(options.provider);
          if (entry instanceof Error) throw entry;
          return entry ?? [];
        },
        authRejection: (provider, credentialId) => {
          calls.authRejection.push([provider, credentialId]);
          return config.rejections?.get(`${provider}:${credentialId}`);
        },
      },
    },
  };
  return { registry, calls };
}

function apiKey(id: number, provider: string, key = "secret-key"): Credential {
  return { id, provider, credential: { type: "api_key", key } };
}

function oauth(id: number, provider: string): Credential {
  return { id, provider, credential: { type: "oauth" } };
}

function limit(overrides: Partial<LimitInput> = {}): LimitInput {
  return {
    scope: {},
    window: { id: "5h" },
    amount: { unit: "tokens", used: 25, limit: 100 },
    ...overrides,
  };
}

afterEach(() => {
  setServiceLogWriter(undefined);
  capturedLogs.length = 0;
  vi.restoreAllMocks();
});

function captureLogs() {
  setServiceLogWriter((level, _prefix, args) => {
    const meta = args[1];
    capturedLogs.push({
      level,
      meta: meta && typeof meta === "object" ? (meta as Record<string, unknown>) : {},
    });
  });
}

it("只登记有效供应商的凭据：空 key、非法供应商 ID 跳过，oauth 无 key 也登记", async () => {
  const { registry } = makeRegistry({
    credentials: [
      apiKey(1, "alpha"),
      apiKey(2, "alpha", ""),
      oauth(3, "beta"),
      apiKey(4, "bad/provider"),
      apiKey(5, "-leading"),
      apiKey(6, "UPPER.case_1"),
    ],
    providersWithUsage: new Set(),
  });
  const view = await getProviderUsage(registry);
  expect(view.accounts.map((a) => [a.provider, a.status])).toEqual([
    ["alpha", "unsupported"],
    ["beta", "unsupported"],
    ["UPPER.case_1", "unsupported"],
  ]);
  for (const account of view.accounts) {
    expect(account.account).toMatch(/^账号 [0-9a-f]{10}$/);
    expect(account.limits).toEqual([]);
  }
});

it("账号别名对同一 (provider, id) 稳定、不同 id 不同", async () => {
  const config: FakeConfig = { credentials: [apiKey(1, "alpha"), apiKey(2, "alpha")] };
  const first = await getProviderUsage(makeRegistry(config).registry);
  const second = await getProviderUsage(makeRegistry(config).registry);
  expect(first.accounts.map((a) => a.account)).toEqual(second.accounts.map((a) => a.account));
  expect(first.accounts[0]!.account).not.toBe(first.accounts[1]!.account);
});

it("环境/配置密钥的 source 账号按 concrete 与已存凭据情况补登记", async () => {
  // 无凭据 + concrete api_key 来源 → 补 source 账号。
  const envOnly = makeRegistry({
    available: ["gamma"],
    sources: new Map([["gamma", { kind: "api_key", concrete: true }]]),
  });
  expect((await getProviderUsage(envOnly.registry)).accounts).toHaveLength(1);

  // 非 concrete 来源不补。
  const notConcrete = makeRegistry({
    available: ["gamma"],
    sources: new Map([["gamma", { kind: "api_key", concrete: false }]]),
  });
  expect((await getProviderUsage(notConcrete.registry)).accounts).toEqual([]);

  // 已有储存凭据且来源是储存密钥 → 不再补 source。
  const stored = makeRegistry({
    credentials: [apiKey(1, "gamma")],
    available: ["gamma"],
    sources: new Map([["gamma", { kind: "api_key", concrete: true }]]),
  });
  expect((await getProviderUsage(stored.registry)).accounts).toHaveLength(1);

  // 来源不是储存密钥（env）即使已有凭据也补 source。
  const envWithStored = makeRegistry({
    credentials: [apiKey(1, "gamma")],
    available: ["gamma", "gamma"],
    sources: new Map([["gamma", { kind: "env", concrete: true }]]),
  });
  expect((await getProviderUsage(envWithStored.registry)).accounts).toHaveLength(2);
});

it("revalidate 失败时仍用旧快照继续，reports 抛错时账号标记 failed 且不泄漏原始错误", async () => {
  captureLogs();
  const { registry } = makeRegistry({
    credentials: [apiKey(1, "alpha")],
    providersWithUsage: new Set(["alpha"]),
    reports: new Map([["alpha", new Error("network down at https://private.example")]]),
    revalidateError: Object.assign(new Error("stale credentials"), { code: "EAI_AGAIN" }),
  });
  const view = await getProviderUsage(registry);
  expect(view.accounts[0]).toMatchObject({ provider: "alpha", status: "failed", limits: [] });
  const stages = capturedLogs.map((entry) => entry.meta.stage);
  expect(stages).toContain("refresh-credentials");
  expect(stages).toContain("read-report");
  expect(JSON.stringify(capturedLogs)).not.toContain("private.example");
});

it("providerFor 不支持时不请求 reports；多供应商并发读取且结果按供应商排序", async () => {
  const pending = new Map<string, (reports: Report[]) => void>();
  const providersWithUsage = new Set(["beta", "alpha"]);
  const registry: OmpProviderUsageRegistry = {
    getAvailable: () => [{ provider: "beta" }, { provider: "alpha" }, { provider: "zeta" }],
    getProviderBaseUrl: () => undefined,
    authStorage: {
      credentials: {
        revalidate: async () => {},
        snapshot: () => ({
          credentials: [apiKey(1, "beta"), apiKey(2, "alpha"), apiKey(3, "zeta")],
        }),
      },
      keys: { source: () => undefined },
      usage: {
        providerFor: (provider) => (providersWithUsage.has(provider) ? {} : undefined),
        reports: ({ provider }) => {
          const { promise, resolve } = Promise.withResolvers<Report[]>();
          pending.set(provider, resolve);
          return promise;
        },
        authRejection: () => undefined,
      },
    },
  };
  const viewPromise = getProviderUsage(registry);
  // 两个受支持供应商的 reports 都已在等待中（Promise.all 并发），zeta 不请求。
  await vi.waitFor(() => expect(pending.size).toBe(2));
  pending.get("beta")!([]);
  pending.get("alpha")!([]);
  const view = await viewPromise;
  expect(view.accounts.map((a) => a.provider)).toEqual(["alpha", "beta", "zeta"]);
  expect(view.accounts.map((a) => a.status)).toEqual(["unavailable", "unavailable", "unsupported"]);
});

it("报告按 credentialId/credentialIds 归属：共享报告只给首个未分配账号，全部匹配账号刷新时间", async () => {
  const fetchedAt = 1_700_000_000_000;
  const { registry, calls } = makeRegistry({
    credentials: [apiKey(1, "alpha"), apiKey(2, "alpha"), apiKey(3, "alpha")],
    providersWithUsage: new Set(["alpha"]),
    reports: new Map([
      [
        "alpha",
        [
          {
            provider: "alpha",
            fetchedAt,
            limits: [limit()],
            metadata: { credentialIds: [2, 1] },
          },
          {
            provider: "alpha",
            fetchedAt: fetchedAt + 1000,
            limits: [limit({ amount: { unit: "requests", used: 1, limit: 9 } })],
            metadata: { credentialId: 999 },
          },
          {
            provider: "other",
            fetchedAt,
            limits: [limit()],
            metadata: { credentialId: 3 },
          },
        ],
      ],
    ]),
    baseUrls: new Map([["alpha", "https://api.example.test"]]),
  });
  const view = await getProviderUsage(registry);
  expect(calls.reports).toEqual([
    { provider: "alpha", resolverResult: "https://api.example.test" },
  ]);
  const byIndex = view.accounts;
  // credentialIds[0] 是首个接收 limits 的账号；两个匹配账号都拿到 fetchedAt 与 ok。
  expect(byIndex[1]).toMatchObject({ status: "ok", fetchedAt });
  expect(byIndex[1]!.limits).toHaveLength(1);
  expect(byIndex[0]).toMatchObject({ status: "ok", fetchedAt });
  expect(byIndex[0]!.limits).toEqual([]);
  // 未匹配的报告与未知 credentialId 均被忽略。
  expect(byIndex[2]).toMatchObject({ status: "unavailable" });
  expect(byIndex[2]!.limits).toEqual([]);
});

it("无 credential 元数据的报告只归 source 账号；最新报告优先，空 limits 报告不占用账号", async () => {
  const older = 1_700_000_000_000;
  const newer = older + 60_000;
  const { registry } = makeRegistry({
    credentials: [apiKey(1, "alpha")],
    available: ["alpha", "delta"],
    sources: new Map([["delta", { kind: "env", concrete: true }]]),
    providersWithUsage: new Set(["alpha", "delta"]),
    reports: new Map([
      [
        "alpha",
        [
          { provider: "alpha", fetchedAt: older, limits: [limit()], metadata: { credentialId: 1 } },
          { provider: "alpha", fetchedAt: newer, limits: [], metadata: { credentialId: 1 } },
          {
            provider: "alpha",
            fetchedAt: newer + 1,
            limits: [limit({ amount: { unit: "usd", limit: 5 } })],
            metadata: { credentialId: 1 },
          },
        ],
      ],
      ["delta", [{ provider: "delta", fetchedAt: newer, limits: [limit()] }]],
    ]),
  });
  const view = await getProviderUsage(registry);
  const alpha = view.accounts.find((a) => a.provider === "alpha")!;
  // 最新（newer+1）报告胜出；中间的空 limits 报告没有占用账号。
  expect(alpha).toMatchObject({ status: "ok", fetchedAt: newer + 1 });
  expect(alpha.limits).toEqual([{ label: "5h", unit: "usd", limit: 5 }]);
  const delta = view.accounts.find((a) => a.provider === "delta")!;
  expect(delta).toMatchObject({ status: "ok", fetchedAt: newer });
  expect(delta.limits).toHaveLength(1);
});

it("凭据被拒（authRejection）时账号保持 failed，即使报告带有额度", async () => {
  captureLogs();
  const { registry } = makeRegistry({
    credentials: [apiKey(7, "alpha")],
    providersWithUsage: new Set(["alpha"]),
    reports: new Map([
      [
        "alpha",
        [
          {
            provider: "alpha",
            fetchedAt: 1_700_000_000_000,
            limits: [limit()],
            metadata: { credentialId: 7 },
          },
        ],
      ],
    ]),
    rejections: new Map([["alpha:7", 401]]),
  });
  const view = await getProviderUsage(registry);
  expect(view.accounts[0]).toMatchObject({ status: "failed" });
  expect(view.accounts[0]!.limits).toHaveLength(1);
  expect(capturedLogs.map((entry) => entry.meta.stage)).toContain("credential-rejected");
});

it("共享配额组按 组+窗口+单位 跨账号去重，不同窗口或单位保留", async () => {
  const shared = (windowId: string, unit: string): LimitInput =>
    limit({
      scope: { sharedGroup: "team-pool", windowId },
      window: { id: windowId },
      amount: { unit, used: 1, limit: 10 },
    });
  const { registry } = makeRegistry({
    credentials: [apiKey(1, "alpha"), apiKey(2, "alpha")],
    providersWithUsage: new Set(["alpha"]),
    reports: new Map([
      [
        "alpha",
        [
          {
            provider: "alpha",
            fetchedAt: 100,
            limits: [shared("5h", "tokens"), shared("5h", "usd")],
            metadata: { credentialId: 1 },
          },
          {
            provider: "alpha",
            fetchedAt: 100,
            limits: [shared("5h", "tokens"), shared("7d", "tokens")],
            metadata: { credentialId: 2 },
          },
        ],
      ],
    ]),
  });
  const view = await getProviderUsage(registry);
  expect(view.accounts[0]!.limits.map((l) => [l.label, l.unit, l.shared])).toEqual([
    ["5h", "tokens", true],
    ["5h", "usd", true],
  ]);
  // 同组同窗口同单位的第二份被去重；不同窗口的保留。
  expect(view.accounts[1]!.limits.map((l) => [l.label, l.unit])).toEqual([["7d", "tokens"]]);
});

async function projectLimits(limits: LimitInput[]): Promise<unknown[]> {
  const { registry } = makeRegistry({
    credentials: [apiKey(1, "alpha")],
    providersWithUsage: new Set(["alpha"]),
    reports: new Map([
      [
        "alpha",
        [
          {
            provider: "alpha",
            fetchedAt: 1_700_000_000_000,
            limits,
            metadata: { credentialId: 1 },
          },
        ],
      ],
    ]),
  });
  const view = await getProviderUsage(registry);
  return view.accounts[0]!.limits;
}

it("limit 投影：剩余量与比例的优先级、钳制和百分比回退", async () => {
  const limits = await projectLimits([
    // 显式 remainingFraction 优先，且钳制到 1。
    limit({ amount: { unit: "tokens", used: 10, limit: 100, remainingFraction: 1.5 } }),
    // usedFraction → 1 - usedFraction。
    limit({ amount: { unit: "tokens", usedFraction: 0.25 } }),
    // limit/used 计算。
    limit({ amount: { unit: "tokens", used: 30, limit: 100 } }),
    // 仅 remaining + limit。
    limit({ amount: { unit: "tokens", remaining: 40, limit: 50 } }),
    // percent 的 remaining。
    limit({ amount: { unit: "percent", remaining: 30 } }),
    // percent 的 used。
    limit({ amount: { unit: "percent", used: 25 } }),
    // exhausted 状态比例为 0。
    limit({ amount: { unit: "requests" }, status: "exhausted" }),
    // used 超过 limit：remaining 钳到 0，比例钳到 0。
    limit({ amount: { unit: "tokens", used: 150, limit: 100 } }),
  ]);
  expect(limits).toEqual([
    { label: "5h", unit: "tokens", remaining: 90, limit: 100, remainingFraction: 1 },
    { label: "5h", unit: "tokens", remainingFraction: 0.75 },
    { label: "5h", unit: "tokens", remaining: 70, limit: 100, remainingFraction: 0.7 },
    { label: "5h", unit: "tokens", remaining: 40, limit: 50, remainingFraction: 0.8 },
    { label: "5h", unit: "percent", remaining: 30, remainingFraction: 0.3 },
    { label: "5h", unit: "percent", used: undefined, remainingFraction: 0.75 },
    { label: "5h", unit: "requests", remainingFraction: 0 },
    { label: "5h", unit: "tokens", remaining: 0, limit: 100, remainingFraction: 0 },
  ]);
});

it("limit 投影：非法数值省略、未知单位（含 constructor）归 unknown、时间戳校验", async () => {
  const limits = await projectLimits([
    limit({
      amount: { unit: "tokens", used: -1, limit: Number.NaN, remaining: Number.POSITIVE_INFINITY },
    }),
    limit({ amount: { unit: "widgets", used: 1, limit: 2 } }),
    limit({ amount: { unit: "constructor", used: 1, limit: 2 } }),
    limit({
      amount: { unit: "credits", used: 1.5, limit: 0 },
      window: { id: "5h", resetsAt: 1_700_000_000_000 },
    }),
    limit({
      amount: { unit: "credits" },
      window: { id: "5h", resetsAt: 8.64e15 + 1 },
      scope: { shared: true },
    }),
  ]);
  expect(limits).toEqual([
    { label: "5h", unit: "tokens" },
    { label: "5h", unit: "unknown", limit: 2 },
    { label: "5h", unit: "unknown", limit: 2 },
    { label: "5h", unit: "credits", remaining: 0, limit: 0, resetsAt: 1_700_000_000_000 },
    { label: "5h", unit: "credits", shared: true },
  ]);
});

it("周期标签只取结构化窗口：合法 id、整除时长换算，否则回退额度", async () => {
  const limits = await projectLimits([
    limit({ window: { id: "Daily" } }),
    limit({ window: { id: "custom-title", durationMs: 14 * 24 * 3_600_000 } }),
    limit({ window: { id: "custom-title", durationMs: 90 * 60_000 } }),
    limit({ window: { id: "custom-title", durationMs: 7 * 24 * 3_600_000 } }),
    limit({ window: { id: "custom-title" } }),
    limit({ amount: { unit: "bytes" }, scope: {} }),
  ]);
  expect(limits.map((entry) => (entry as { label: string }).label)).toEqual([
    "daily",
    "2w",
    "90min",
    "1w",
    "额度",
    "5h",
  ]);
});

it("ompUsageLogger 按消息分类阶段，同一分钟内同键失败只记录一次", () => {
  captureLogs();
  const meta = { provider: "warn-classify-provider", status: 502 };
  ompUsageLogger.warn("response was not valid", meta);
  ompUsageLogger.warn("response was not valid", meta);
  ompUsageLogger.warn("upstream request failed", meta);
  ompUsageLogger.debug();
  expect(capturedLogs).toHaveLength(2);
  expect(capturedLogs.map((entry) => entry.meta.stage)).toEqual(["parse-report", "request-report"]);
  expect(capturedLogs[0]!.level).toBe("warn");
});
