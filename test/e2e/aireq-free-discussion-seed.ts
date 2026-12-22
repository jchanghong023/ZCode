import { realpath, utimes } from "node:fs/promises";
import { isAbsolute, relative, sep, toNamespacedPath } from "node:path";
import { loadOmpSdk } from "../../packages/server/src/production/load-sdk.ts";
import { e2ePaths } from "./runtime.ts";

export type DiscussionSeed = {
  cwd: string;
  title: string;
  lastActivityAt: number;
};

// 独立进程确保 SDK 的路径解析不会继承其他测试已加载的 OMP 配置。
const zone = process.argv[2];
if (zone !== "yellow" && zone !== "red")
  throw new Error("个人 TUI 日志夹具只能写入已选择的验收实例。");
const seeds = (await Bun.stdin.json()) as DiscussionSeed[];
const configRoot = await realpath(e2ePaths(zone).configRoot);

async function isolatedPath(path: string) {
  const actual = await realpath(path);
  const subpath = relative(configRoot, actual);
  if (!subpath || subpath === ".." || subpath.startsWith(`..${sep}`) || isAbsolute(subpath))
    throw new Error("个人 TUI 日志夹具只能写入浏览器测试的隔离 OMP 配置。");
  return actual;
}

const sdk = await loadOmpSdk();
await isolatedPath(sdk.getAgentDir());
for (const seed of seeds) {
  const { cwd, lastActivityAt } = seed;
  const manager = sdk.SessionManager.create(cwd);
  let file: string | undefined;
  try {
    const journal = manager as typeof manager & {
      appendMessage(message: { role: "user"; content: string; timestamp: number }): string;
    };
    journal.appendMessage({ role: "user", content: seed.title, timestamp: lastActivityAt });
    await manager.ensureOnDisk();
    await manager.setSessionName(seed.title, "user");
    file = manager.getSessionFile();
  } finally {
    await manager.close();
  }
  if (!file) throw new Error("OMP 未保存自由讨论的测试会话。");
  const activity = new Date(lastActivityAt);
  await utimes(toNamespacedPath(await isolatedPath(file)), activity, activity);
}
