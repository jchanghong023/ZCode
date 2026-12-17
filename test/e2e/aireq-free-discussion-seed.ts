import { utimes } from "node:fs/promises";
import { resolve, toNamespacedPath } from "node:path";
import { loadOmpSdk } from "../../packages/server/src/production/load-sdk.ts";
import { e2ePaths, type E2EZone } from "./runtime.ts";

export type DiscussionSeed = {
  cwd: string;
  lastActivityAt: number;
} & ({ title: string } | { file: string; text: string });

// 独立进程确保 SDK 的路径解析不会继承其他测试已加载的 OMP 配置。
const zone = process.argv[2] as E2EZone;
const seeds = (await Bun.stdin.json()) as DiscussionSeed[];
const sdk = await loadOmpSdk();
if (resolve(sdk.getSessionsDir()) !== e2ePaths(zone).agentSessions) {
  throw new Error("自由讨论历史只能写入浏览器测试的隔离 OMP 配置。");
}
for (const seed of seeds) {
  const { cwd, lastActivityAt } = seed;
  const manager = "file" in seed
    ? await sdk.SessionManager.open(seed.file, undefined, undefined, { throwIfMissing: true })
    : sdk.SessionManager.create(cwd);
  let file: string | undefined;
  try {
    const journal = manager as typeof manager & {
      appendMessage(message: { role: "user"; content: string; timestamp: number }): string;
    };
    const content = "text" in seed ? seed.text : seed.title;
    journal.appendMessage({ role: "user", content, timestamp: lastActivityAt });
    await manager.ensureOnDisk();
    if ("title" in seed) await manager.setSessionName(seed.title, "user");
    file = manager.getSessionFile();
  } finally {
    await manager.close();
  }
  if (!file) throw new Error("OMP 未保存自由讨论的测试会话。");
  const activity = new Date(lastActivityAt);
  await utimes(toNamespacedPath(file), activity, activity);
}
