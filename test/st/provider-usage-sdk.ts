import { pathToFileURL } from "node:url";
import { startServiceLogs } from "../../packages/server/src/production/service-logs.js";
import {
  getProviderUsage,
  ompUsageLogger,
  type OmpProviderUsageRegistry,
} from "../../packages/server/src/production/omp-provider-usage.js";

type FixtureAuth = OmpProviderUsageRegistry["authStorage"] & {
  close(): void;
  credentials: {
    upsert(provider: string, credential: { type: "api_key"; key: string }): Promise<unknown>;
  };
};

const [root, db, origin, logRoot] = Bun.argv.slice(2);
if (!root || !db || !origin || !logRoot) throw new Error("缺少隔离额度测试参数");
const stopLogs = startServiceLogs(logRoot);
const entry = Bun.resolveSync("@oh-my-pi/pi-ai", root);
const { AuthStorage }: {
  AuthStorage: {
    create(db: string, options: {
      usageFetch(input: string | URL | Request, init?: RequestInit): Promise<Response>;
      usageLogger: typeof ompUsageLogger;
    }): Promise<FixtureAuth>;
  };
} = await import(pathToFileURL(entry).href);
const authStorage = await AuthStorage.create(db, {
  usageLogger: ompUsageLogger,
  usageFetch(input, init) {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.origin !== origin) throw new Error("额度测试禁止请求隔离端点外的地址");
    return fetch(input, { ...init, redirect: "error" });
  },
});
try {
  const registry: OmpProviderUsageRegistry = {
    authStorage,
    getAvailable: () => [],
    getProviderBaseUrl: () => origin,
  };
  const empty = await getProviderUsage(registry);
  await authStorage.credentials.upsert("zai", { type: "api_key", key: "synthetic-zcode-usage-a" });
  await authStorage.credentials.upsert("zai", { type: "api_key", key: "synthetic-zcode-usage-b" });
  await authStorage.credentials.upsert("zai", { type: "api_key", key: "synthetic-zcode-usage-rejected" });
  const first = await getProviderUsage(registry);
  const refreshed = await getProviderUsage(registry);
  process.stdout.write(JSON.stringify({ empty, first, refreshed }));
} finally {
  authStorage.close();
  stopLogs?.();
}
