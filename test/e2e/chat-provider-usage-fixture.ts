import { spawn, type ChildProcess } from "node:child_process";
import { mkdir, mkdtemp, readFile, realpath, writeFile } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { expect } from "@playwright/test";
import { loadOmpSdk } from "../../packages/server/src/production/load-sdk.ts";
import { prepareOmpSdkArchive } from "../../packages/server/src/production/sdk-archive.ts";
import { developmentPaths } from "../../scripts/start-production.ts";
import { prepareVidaiMockOmpProfile } from "../../scripts/vidaimock.ts";
import { childExitCode, startStWebProxy, stopManagedChild } from "../st/launcher/backend.ts";
import { e2eRoot } from "./runtime.ts";

const fixtureKeys = ["test-only-quota-alpha", "test-only-quota-beta"] as const;
const repo = fileURLToPath(new URL("../..", import.meta.url));
const quotaPath = "/api/monitor/usage/quota/limit";
export const quotaResetAt = Date.UTC(2031, 0, 2, 3, 4, 5);

type Meter = { tokens: number; requests: number; creditPercentage?: number };
type UsageFixtureOptions = {
  accounts: readonly Meter[];
  holdReport?: Promise<void>;
};

type CredentialEditor = {
  credentials: {
    upsert(provider: string, credential: { type: "api_key"; key: string }): Promise<unknown>;
  };
  close(): void;
};

// Reuse the isolated dev profile; only the account data and local provider endpoint change.
async function configureQuotaProfile(configRoot: string, options: UsageFixtureOptions) {
  const file = join(configRoot, "agent", "models.yml");
  const original = await readFile(file, "utf8");
  const config = JSON.parse(original) as {
    providers: Record<string, { apiKey?: string }>;
  };
  let credentials: CredentialEditor | undefined;
  const requests: string[] = [];
  const finished: string[] = [];
  const issuer = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const key = request.headers.get("authorization");
      const index = fixtureKeys.findIndex((candidate) => key === candidate);
      const account = options.accounts[index];
      if (!account || !key) return new Response(null, { status: 401 });
      const path = new URL(request.url).pathname;
      if (path === "/api/monitor/usage/model-usage") return Response.json({});
      if (path !== quotaPath) return new Response(null, { status: 404 });
      requests.push(key);
      await options.holdReport;
      finished.push(key);
      return Response.json({
        success: true,
        data: {
          limits: [
            {
              type: "TOKENS_LIMIT",
              unit: 3,
              number: 5,
              usage: 100,
              currentValue: 100 - account.tokens,
              remaining: account.tokens,
              percentage: 100 - account.tokens,
              nextResetTime: quotaResetAt,
            },
            {
              type: "TIME_LIMIT",
              unit: 6,
              usage: 20,
              currentValue: 20 - account.requests,
              remaining: account.requests,
              nextResetTime: quotaResetAt,
            },
            ...(account.creditPercentage === undefined
              ? []
              : [
                  {
                    type: "CREDIT_LIMIT",
                    unit: 5,
                    percentage: account.creditPercentage,
                    nextResetTime: quotaResetAt,
                  },
                ]),
          ],
        },
      });
    },
  });
  try {
    if (options.accounts.length === 0) {
      // No generation is performed in the empty-state case. Remove inline fixture keys only.
      for (const provider of Object.values(config.providers)) delete provider.apiKey;
      await writeFile(file, JSON.stringify(config));
    } else {
      const sdk = await prepareOmpSdkArchive();
      // The SDK's public module is resolved from the platform's verified archive, not workspace dependencies.
      const { AuthStorage } = (await import(
        pathToFileURL(Bun.resolveSync("@oh-my-pi/pi-ai", sdk)).href
      )) as { AuthStorage: { create(path: string): Promise<CredentialEditor> } };
      const provider = {
        api: "openai-completions",
        baseUrl: `${issuer.url.origin}/api/paas/v4`,
        models: [{ id: "glm-4.7", contextWindow: 32768, maxTokens: 4096 }],
      };
      await writeFile(
        file,
        JSON.stringify({
          ...config,
          providers: { ...config.providers, zai: provider },
        }),
      );
      // An explicit dev OMP_CONFIG_ROOT places default-profile credentials in agent/agent.db.
      credentials = await AuthStorage.create(join(dirname(file), "agent.db"));
      for (const key of fixtureKeys.slice(0, options.accounts.length)) {
        await credentials.credentials.upsert("zai", { type: "api_key", key });
      }
    }
    return { requests, finished, stop: () => issuer.stop(true) };
  } catch (error) {
    await issuer.stop(true);
    throw error;
  } finally {
    credentials?.close();
  }
}

async function seedQuotaProjects(workspace: string, configRoot: string) {
  const directory = await realpath(await mkdtemp(join(workspace, "quota-projects-")));
  const sdk = await loadOmpSdk();
  if (relative(join(configRoot, "agent", "sessions"), sdk.getSessionsDir()) !== "") {
    throw new Error("额度场景的历史只能写入 E2E 隔离目录。");
  }
  for (let index = 0; index < 10; index++) {
    const cwd = join(directory, `project-${index}`);
    await mkdir(cwd);
    const title = `额度验收项目 ${index + 1}`;
    const manager = sdk.SessionManager.create(cwd);
    try {
      // Seed the real native journal without generating a model response.
      const journal = manager as typeof manager & {
        appendMessage(message: { role: "user"; content: string; timestamp: number }): string;
      };
      journal.appendMessage({ role: "user", content: title, timestamp: Date.now() });
      await manager.ensureOnDisk();
      await manager.setSessionName(title, "user");
    } finally {
      await manager.close();
    }
  }
}

if (import.meta.main) {
  const directory = process.argv[2];
  if (!directory || !/^quota-chat-[\w-]+$/.test(directory))
    throw new Error("历史夹具需要本次测试的额度目录。");
  const { workspace, configRoot } = developmentPaths(join(e2eRoot(), directory), "chat");
  await seedQuotaProjects(workspace, configRoot);
}

export async function startQuotaChat(
  options: UsageFixtureOptions & { browser?: boolean; seedProjects?: boolean },
) {
  const root = await mkdtemp(join(e2eRoot(), "quota-chat-"));
  const { configRoot, workspace, data, home } = developmentPaths(root, "chat");
  let quota: Awaited<ReturnType<typeof configureQuotaProfile>> | undefined;
  let launch: { child: ChildProcess; exited: Promise<number> } | undefined;
  let stopProxy: (() => Promise<void>) | undefined;
  async function stop() {
    try {
      await Promise.all([stopProxy?.(), launch && stopManagedChild(launch.child, launch.exited)]);
    } finally {
      await quota?.stop();
      // The E2E runner owns the root and removes it after the worker exits.
    }
  }
  try {
    await Promise.all([
      prepareVidaiMockOmpProfile(configRoot),
      mkdir(workspace, { recursive: true }),
      mkdir(home, { recursive: true }),
    ]);
    if (options.seedProjects) {
      // OMP 首次导入时缓存配置路径；不能在已运行其他用例的 worker 中切换。
      const seeder = spawn(
        process.execPath,
        ["--no-env-file", import.meta.path, relative(e2eRoot(), root)],
        {
          env: { ...process.env, OMP_CONFIG_ROOT: configRoot, HOME: home, USERPROFILE: home },
          stdio: "inherit",
          windowsHide: true,
        },
      );
      if ((await childExitCode(seeder)) !== 0) throw new Error("初始化额度场景的原生历史失败。");
    }
    // OMP caches the model registry on first read, so both model endpoints and
    // account rows must be seeded before the real service process starts.
    quota = await configureQuotaProfile(configRoot, options);
    const host = "127.0.0.1";
    const reservations: { stop(): void }[] = [];
    const reserve = () => {
      while (true) {
        const listener = Bun.listen({ hostname: host, port: 0, socket: { data() {} } });
        reservations.push(listener);
        if (listener.port < 9332 || listener.port > 9337) return listener.port;
      }
    };
    const configPath = join(root, "quota deployment.yaml");
    let port: number;
    let web: number | undefined;
    try {
      port = reserve();
      web = options.browser ? reserve() : undefined;
      await writeFile(
        configPath,
        JSON.stringify({
          product: "omp-chat",
          host,
          workspace,
          dataDir: data,
          apiPort: port,
          webPort: web,
        }),
        "utf8",
      );
    } finally {
      for (const reservation of reservations) reservation.stop();
    }
    const env = {
      ...process.env,
      OMP_CONFIG_ROOT: configRoot,
      HOME: home,
      USERPROFILE: home,
      APPDATA: join(home, "AppData", "Roaming"),
      LOCALAPPDATA: join(home, "AppData", "Local"),
    };
    const entry = ["packages/server/src/production/entry-omp-chat.ts"];
    const child = spawn(process.execPath, ["--no-env-file", ...entry, "--config", configPath], {
      cwd: repo,
      env,
      stdio: "inherit",
      detached: process.platform !== "win32",
      windowsHide: true,
    });
    const exited = childExitCode(child);
    launch = { child, exited };
    const stopped = new AbortController();
    void exited.then(
      (code) => stopped.abort(new Error(`额度测试服务已退出：${code}`)),
      (error: unknown) => stopped.abort(error),
    );
    const api = `http://${host}:${port}`;
    let origin = api;
    async function waitForServer(address: string) {
      await expect
        .poll(
          async () => {
            stopped.signal.throwIfAborted();
            const response = await fetch(`${address}/api/v1/client/configs`, {
              signal: AbortSignal.timeout(500),
            }).catch(() => null);
            await response?.body?.cancel();
            return response?.ok ?? false;
          },
          { timeout: 20_000 },
        )
        .toBe(true);
    }
    await waitForServer(api);
    if (web !== undefined) {
      const proxy = await startStWebProxy("omp-chat", { api: port, web }, env, stopped.signal);
      origin = proxy.url;
      stopProxy = proxy.stop;
    }
    return { origin, port, requests: quota.requests, finished: quota.finished, stop };
  } catch (error) {
    await stop();
    throw error;
  }
}
