import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ProviderUsageView } from "@zcode/services";
import { expect, it } from "vitest";
import {
  getProviderUsage,
  type OmpProviderUsageRegistry,
} from "../../packages/server/src/production/omp-provider-usage.js";
import { prepareOmpSdkArchive } from "../../packages/server/src/production/sdk-archive.js";

it("isolates report failures, redacts raw data, and projects each shared quota once", async () => {
  const secret = "synthetic-credential@example.test";
  const privateHost = "https://private-quota.example.test";
  const fetchedAt = 1_800_000_000_000;
  const shared = {
    label: privateHost,
    scope: { sharedGroup: secret },
    window: { id: "5h", resetsAt: fetchedAt + 3_600_000 },
    amount: { unit: "tokens", limit: 200, used: 50 },
  };
  const registry: OmpProviderUsageRegistry = {
    getAvailable: () => [{ provider: "keyless" }, { provider: "inline-key" }],
    getProviderBaseUrl: () => privateHost,
    authStorage: {
      credentials: {
        async revalidate() {},
        snapshot: () => ({
          credentials: ["supported", "supported", "supported", "supported", "broken", "unsupported"].map(
            (provider, index) => ({
              id: index + 1,
              provider,
              credential: { type: "api_key", key: secret },
            }),
          ),
        }),
      },
      keys: { source: (provider) => provider === "inline-key" ? { kind: "config", concrete: true } : undefined },
      usage: {
        providerFor: (provider) => provider === "supported" || provider === "broken",
        authRejection: (_, id) => id === 2 ? 401 : undefined,
        async reports({ provider }) {
          if (provider === "broken") throw new Error(`upstream error: ${secret} ${privateHost}`);
          return [
            {
              provider,
              fetchedAt: fetchedAt - 300_000,
              metadata: { credentialId: 2, email: secret },
              raw: privateHost,
              limits: [shared, { scope: {}, amount: { unit: "credits", remaining: 9 } }],
            },
            {
              provider,
              fetchedAt,
              metadata: { credentialId: 1, accountId: secret },
              limits: [
                shared,
                { ...shared, window: { id: "1w" }, amount: { unit: "tokens", remaining: 25, limit: 100 } },
                { scope: {}, window: { id: "1w" }, amount: { unit: "percent", remainingFraction: 0 } },
                { scope: {}, window: { id: privateHost }, amount: { unit: secret } },
              ],
            },
            {
              provider,
              fetchedAt,
              metadata: { credentialId: 4 },
              limits: [{ ...shared, scope: { shared: true }, amount: { unit: "requests", remaining: 2 } }],
            },
          ];
        },
      },
    },
  };

  const result = await getProviderUsage(registry);
  const { accounts } = result;
  expect(accounts).toEqual([
    { provider: "broken", account: expect.any(String), status: "failed", limits: [] },
    { provider: "inline-key", account: expect.any(String), status: "unsupported", limits: [] },
    {
      provider: "supported", account: expect.any(String), status: "ok", fetchedAt,
      limits: [
        { label: "5h", unit: "tokens", remaining: 150, remainingFraction: 0.75, limit: 200, shared: true, resetsAt: fetchedAt + 3_600_000 },
        { label: "1w", unit: "tokens", remaining: 25, remainingFraction: 0.25, limit: 100, shared: true },
        { label: "1w", unit: "percent", remainingFraction: 0 },
        { label: "额度", unit: "unknown" },
      ],
    },
    {
      provider: "supported", account: expect.any(String), status: "failed", fetchedAt: fetchedAt - 300_000,
      limits: [{ label: "额度", unit: "credits", remaining: 9 }],
    },
    { provider: "supported", account: expect.any(String), status: "unavailable", limits: [] },
    {
      provider: "supported", account: expect.any(String), status: "ok", fetchedAt,
      limits: [{ label: "5h", unit: "requests", remaining: 2, shared: true, resetsAt: fetchedAt + 3_600_000 }],
    },
    { provider: "unsupported", account: expect.any(String), status: "unsupported", limits: [] },
  ]);
  expect(new Set(accounts.map(({ account }) => account)).size).toBe(accounts.length);
  expect(JSON.stringify(result)).not.toContain(secret);
  expect(JSON.stringify(result)).not.toContain(privateHost);
});

it("lists real SDK accounts and reuses the SDK cache on immediate demand refresh", async () => {
  const root = await prepareOmpSdkArchive();
  const directory = await mkdtemp(join(tmpdir(), "zcode-provider-usage-"));
  const probes: string[] = [];
  const issuer = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const path = new URL(request.url).pathname;
      if (path === "/api/monitor/usage/model-usage") return Response.json({});
      if (path !== "/api/monitor/usage/quota/limit") return new Response(null, { status: 404 });
      const key = request.headers.get("authorization");
      if (key === "synthetic-zcode-usage-rejected") {
        probes.push(key);
        return new Response("synthetic-private-quota-body", {
          status: 401,
          statusText: "synthetic-private-quota-status",
        });
      }
      if (key !== "synthetic-zcode-usage-a" && key !== "synthetic-zcode-usage-b") {
        return new Response(null, { status: 403 });
      }
      probes.push(key);
      const used = key.endsWith("-a") ? 25 : 100;
      return Response.json({
        success: true,
        data: {
          limits: [
            { type: "TOKENS_LIMIT", unit: 3, number: 5, usage: 100, currentValue: used },
            { type: "CREDIT_LIMIT", unit: 6, percentage: 20 },
          ],
        },
      });
    },
  });
  try {
    // OMP 的原生加载器依赖 Bun 自带的 import.meta.dir，不能由 Vitest 转译。
    const child = Bun.spawn([
      process.execPath,
      fileURLToPath(new URL("./provider-usage-sdk.ts", import.meta.url)),
      root,
      join(directory, "credentials.sqlite"),
      issuer.url.origin,
      directory,
    ], { stdout: "pipe", stderr: "pipe" });
    const [exitCode, stdout, stderr] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);
    expect(exitCode, stderr).toBe(0);
    const { empty, first, refreshed } = JSON.parse(stdout) as Record<
      "empty" | "first" | "refreshed",
      ProviderUsageView
    >;
    expect(empty).toEqual({ accounts: [] });
    expect(first.accounts).toHaveLength(3);
    expect(first.accounts.filter(({ status }) => status === "unavailable")).toHaveLength(1);
    expect(first.accounts[0]?.account).not.toBe(first.accounts[1]?.account);
    expect(first.accounts.map((account) => account.limits)).toEqual(expect.arrayContaining([
      expect.arrayContaining([
        { label: "5h", unit: "tokens", remaining: 75, remainingFraction: 0.75, limit: 100, shared: true },
        { label: "1w", unit: "percent", remainingFraction: 0.8, shared: true },
      ]),
      expect.arrayContaining([
        { label: "5h", unit: "tokens", remaining: 0, remainingFraction: 0, limit: 100, shared: true },
      ]),
    ]));
    expect(refreshed).toEqual(first);
    expect(probes.sort()).toEqual([
      "synthetic-zcode-usage-a",
      "synthetic-zcode-usage-b",
      "synthetic-zcode-usage-rejected",
    ]);
    const log = await readFile(join(directory, "logs", "warn_aireq.log"), "utf8");
    expect(log).toMatch(/\[omp-provider-usage[^\]]*\].*stage: 'request-report'.*code: '401'.*authentication-failed/);
    expect(log).not.toContain("synthetic-zcode-usage-rejected");
    expect(log).not.toContain("synthetic-private-quota");
    expect(log).not.toContain(issuer.url.origin);
  } finally {
    await issuer.stop(true);
    await rm(directory, { recursive: true, force: true });
  }
});
