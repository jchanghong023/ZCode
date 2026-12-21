import { createHmac, randomBytes } from "node:crypto";
import type { ProviderUsageView } from "@zcode/services";
import { createServiceLogger, diagnosticError } from "@zcode/services/logger";
import { diagnosticOperationId } from "../diagnostic-operation.js";
import type { OmpAuthStorage, OmpRoleSettings, SdkModules } from "./omp-sdk.js";

type Account = ProviderUsageView["accounts"][number];
type Limit = Account["limits"][number];

interface OmpUsageLimit {
  scope: { shared?: boolean; sharedGroup?: string; windowId?: string };
  window?: { id: string; durationMs?: number; resetsAt?: number };
  amount: {
    unit: string;
    used?: number;
    limit?: number;
    remaining?: number;
    usedFraction?: number;
    remainingFraction?: number;
  };
  status?: string;
}

interface OmpUsageReport {
  provider: string;
  fetchedAt: number;
  limits: readonly OmpUsageLimit[];
  metadata?: Record<string, unknown>;
}

export interface OmpProviderUsageRegistry {
  getAvailable(kind: "all"): readonly { provider: string }[];
  getProviderBaseUrl(provider: string): string | undefined;
  readonly authStorage: {
    close?(): void;
    credentials: {
      revalidate(): Promise<void>;
      snapshot(): {
        credentials: readonly {
          id: number;
          provider: string;
          credential: { type: "oauth" } | { type: "api_key"; key: string };
        }[];
      };
    };
    keys: { source(provider: string): { kind: string; concrete: boolean } | undefined };
    usage: {
      providerFor(provider: string): unknown;
      reports(options: {
        provider: string;
        baseUrlResolver(provider: string): string | undefined;
      }): Promise<readonly OmpUsageReport[] | null>;
      authRejection(provider: string, credentialId: number): number | undefined;
    };
  };
}

const logger = createServiceLogger("omp-provider-usage");
const recentFailures = new Set<string>();
let logWindow = 0;

function logUsageFailure(stage: string, cause: unknown, provider?: string) {
  const window = Math.floor(Date.now() / 60_000);
  if (window !== logWindow) {
    logWindow = window;
    recentFailures.clear();
  }
  const error = diagnosticError(cause);
  const providerRef = diagnosticOperationId(provider);
  const key = JSON.stringify([stage, providerRef, error.code, error.reason]);
  if (recentFailures.has(key)) return;
  recentFailures.add(key);
  logger.warn(undefined, "OMP provider usage failed", {
    operation: "provider-usage",
    stage,
    providerRef,
    error,
  });
}

// 有些提供商遇到 HTTP 错误后只发 SDK 告警并返回空报告，不能把正常的空报告当作故障。
export function openOmpAuthStorage(
  sdk: Pick<SdkModules, "discoverAuthStorage">,
  cwd: string,
  settings: OmpRoleSettings,
): Promise<OmpAuthStorage | undefined> {
  return Promise.resolve(
    sdk.discoverAuthStorage?.(undefined, {
      cwd,
      settings,
      authStorageOptions: { usageLogger: ompUsageLogger },
    }),
  );
}

export const ompUsageLogger = {
  debug() {},
  warn(message: string, meta?: Record<string, unknown>) {
    const stage = /response (?:invalid|rejected|was not|had no|missing)/i.test(message)
      ? "parse-report"
      : "request-report";
    logUsageFailure(
      stage,
      { status: meta?.status, code: meta?.code, message: meta?.error ?? meta?.message },
      typeof meta?.provider === "string" ? meta.provider : undefined,
    );
  },
};

const aliasKey = randomBytes(32);
const units = {
  percent: true,
  tokens: true,
  requests: true,
  credits: true,
  usd: true,
  minutes: true,
  bytes: true,
};
const providerId = /^[a-z\d][a-z\d_.-]*$/i;
const hour = 3_600_000;
const periods = [[7 * 24 * hour, "w"], [24 * hour, "d"], [hour, "h"], [60_000, "min"]] as const;

const nonnegative = (value?: number) =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
const timestamp = (value?: number) =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0 && value <= 8.64e15
    ? value
    : undefined;

function periodLabel(window: OmpUsageLimit["window"]): string {
  // 只读取 OMP 的结构化周期；上游的自由文本标题可能含账号、项目名或地址。
  const id = window?.id.toLowerCase();
  if (id && /^(?:\d{1,3}(?:min|h|d|w|mo)|daily|weekly|monthly)$/.test(id)) return id;
  const duration = window?.durationMs;
  if (duration && Number.isSafeInteger(duration) && duration > 0) {
    for (const [ms, suffix] of periods) {
      if (duration % ms === 0) return `${duration / ms}${suffix}`;
    }
  }
  return "额度";
}

function projectLimit(input: OmpUsageLimit): Limit {
  const { amount, scope, window } = input;
  const unit = Object.hasOwn(units, amount.unit) ? amount.unit : "unknown";
  const used = nonnegative(amount.used);
  const limit = nonnegative(amount.limit);
  const explicitRemaining = nonnegative(amount.remaining);
  const totalAndUsed = unit !== "unknown" && limit !== undefined && used !== undefined;
  const remaining = explicitRemaining ?? (totalAndUsed ? Math.max(0, limit - used) : undefined);
  const explicitRatio = nonnegative(amount.remainingFraction);
  const usedRatio = nonnegative(amount.usedFraction);
  const ratio = explicitRatio ??
    (usedRatio !== undefined ? 1 - usedRatio : undefined) ??
    (totalAndUsed && limit > 0 ? 1 - used / limit : undefined) ??
    (remaining !== undefined && limit !== undefined && limit > 0 ? remaining / limit : undefined) ??
    (unit === "percent" && explicitRemaining !== undefined ? explicitRemaining / 100 : undefined) ??
    (unit === "percent" && used !== undefined ? 1 - used / 100 : undefined) ??
    (input.status === "exhausted" ? 0 : undefined);
  const resetsAt = timestamp(window?.resetsAt);
  return {
    label: periodLabel(window),
    unit,
    ...(remaining === undefined ? {} : { remaining }),
    ...(limit === undefined ? {} : { limit }),
    ...(ratio === undefined ? {} : { remainingFraction: Math.max(0, Math.min(1, ratio)) }),
    ...(resetsAt === undefined ? {} : { resetsAt }),
    ...(scope.shared || scope.sharedGroup ? { shared: true } : {}),
  };
}

type ProviderAccounts = Map<number | "source", Account>;

function addAccount(accounts: ProviderAccounts, provider: string, id: number | "source"): Account {
  const existing = accounts.get(id);
  if (existing) return existing;
  const alias = createHmac("sha256", aliasKey).update(JSON.stringify([provider, id])).digest("hex");
  const account: Account = { provider, account: `账号 ${alias.slice(0, 10)}`, status: "unavailable", limits: [] };
  accounts.set(id, account);
  return account;
}

async function readProvider(
  registry: OmpProviderUsageRegistry,
  provider: string,
  accounts: ProviderAccounts,
): Promise<void> {
  const { usage } = registry.authStorage;
  if (!usage.providerFor(provider)) {
    for (const account of accounts.values()) account.status = "unsupported";
    return;
  }
  let reports: readonly OmpUsageReport[] | null;
  try {
    // 只用 SDK 的按需报告读取；不失效缓存或绕过最小间隔和失败退避。
    reports = await usage.reports({ provider, baseUrlResolver: (id) => registry.getProviderBaseUrl(id) });
  } catch (error) {
    logUsageFailure("read-report", error, provider);
    for (const account of accounts.values()) account.status = "failed";
    return;
  }
  for (const [id, account] of accounts) {
    const rejection = typeof id === "number" ? usage.authRejection(provider, id) : undefined;
    if (rejection !== undefined) {
      logUsageFailure("credential-rejected", { status: rejection }, provider);
      account.status = "failed";
    }
  }
  if (!reports?.length) return;
  const seen = new Set<string>();
  const assigned = new Set<Account>();
  // 同一共享配额可能随多个账号返回；优先显示查询时间最新的一组。
  const newestFirst = reports.length === 1 ? reports : [...reports].sort((a, b) => b.fetchedAt - a.fetchedAt);
  for (const report of newestFirst) {
    if (report.provider !== provider) continue;
    const { credentialId, credentialIds } = report.metadata ?? {};
    const ids: unknown[] = Array.isArray(credentialIds) ? credentialIds : [credentialId];
    const matches: Account[] = [];
    for (const id of ids) {
      const account = typeof id === "number" ? accounts.get(id) : undefined;
      if (account) matches.push(account);
    }
    if (matches.length === 0 && credentialId === undefined && credentialIds === undefined) {
      // SDK 的环境/配置密钥没有数据库行 ID；不把未归属的报告冒充成储存账号。
      const source = accounts.get("source");
      if (source) matches.push(source);
    }
    const account = matches.find((match) => !assigned.has(match));
    if (!account || report.limits.length === 0) continue;
    for (const match of matches) {
      if (assigned.has(match)) continue;
      assigned.add(match);
      const fetchedAt = timestamp(report.fetchedAt);
      if (fetchedAt !== undefined) match.fetchedAt = fetchedAt;
      // 若 OMP 明确确认刷新被拒，保留有时间标记的旧值，不将它标为成功。
      if (match.status !== "failed") match.status = "ok";
    }
    for (const limit of report.limits) {
      const group = limit.scope.sharedGroup;
      if (group) {
        // 同一共享池可以同时存在小时和周限额，跨账号去重不能吞掉另一个周期。
        const key = JSON.stringify([
          group,
          limit.window?.id ?? limit.scope.windowId ?? limit.window?.durationMs,
          limit.amount.unit,
        ]);
        if (seen.has(key)) continue;
        seen.add(key);
      }
      account.limits.push(projectLimit(limit));
    }
  }
}

export async function getProviderUsage(registry: OmpProviderUsageRegistry): Promise<ProviderUsageView> {
  const { credentials, keys } = registry.authStorage;
  try {
    await credentials.revalidate();
  } catch (error) {
    // SDK 可在凭据代理暂不可用时继续使用其上一份账号快照。
    logUsageFailure("refresh-credentials", error);
  }
  const byProvider = new Map<string, ProviderAccounts>();
  const groupFor = (provider: string) => {
    let group = byProvider.get(provider);
    if (!group) {
      group = new Map();
      byProvider.set(provider, group);
    }
    return group;
  };
  for (const { id, provider, credential } of credentials.snapshot().credentials) {
    if (!providerId.test(provider) || (credential.type === "api_key" && !credential.key)) continue;
    addAccount(groupFor(provider), provider, id);
  }
  const checkedSources = new Set<string>();
  for (const { provider } of registry.getAvailable("all")) {
    if (!providerId.test(provider) || checkedSources.has(provider)) continue;
    checkedSources.add(provider);
    const source = keys.source(provider);
    if (!source?.concrete) continue;
    const stored = source.kind === "oauth" || source.kind === "api_key";
    if (!stored || !byProvider.has(provider)) addAccount(groupFor(provider), provider, "source");
  }
  const ordered = [...byProvider].sort(([a], [b]) => a.localeCompare(b));
  await Promise.all(ordered.map(([provider, accounts]) => readProvider(registry, provider, accounts)));
  return { accounts: ordered.flatMap(([, accounts]) => Array.from(accounts.values())) };
}
