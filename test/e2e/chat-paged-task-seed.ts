import { isAbsolute, relative, resolve } from "node:path";
import { loadOmpSdk } from "../../packages/server/src/production/load-sdk.ts";
import { e2ePaths } from "./runtime.ts";

const [workspace, parentPrompt, lastPrompt, childFile] = process.argv.slice(2);
if (!workspace || !parentPrompt || !lastPrompt) throw new Error("缺少 Task 历史种子参数。");

const { agentSessions } = e2ePaths("yellow");
const sdk = await loadOmpSdk();
if (resolve(sdk.getSessionsDir()) !== agentSessions)
  throw new Error("Task 历史只能写入隔离的 OMP 目录。");

if (childFile) {
  const local = relative(agentSessions, childFile);
  if (!local || isAbsolute(local) || local.startsWith("..") || !local.endsWith(".jsonl"))
    throw new Error("子会话不在隔离目录内。");
}
const { session } = await sdk.createAgentSession({
  ...(childFile && {
    sessionManager: await sdk.SessionManager.open(childFile, undefined, undefined, {
      throwIfMissing: true,
    }),
  }),
  cwd: workspace,
  disableExtensionDiscovery: true,
  enableMCP: false,
  enableLsp: false,
});
try {
  if (childFile) {
    const alternate = session.modelRegistry.find("vidaimock-e2e", "zcode-chat");
    if (!alternate) throw new Error("缺少本地替换模型。");
    await session.setModel(alternate, "default", { persist: false });
    await session.prompt(lastPrompt, { throwOnDrop: true });
    await session.sessionManager.flush();
  } else {
    if (parentPrompt === "E2E recover child outcomes.") {
      const agent = session.modelRegistry.find("vidaimock-e2e", "zcode-agent");
      if (!agent) throw new Error("缺少本地 Task 模型。");
      await session.setModel(agent, "default", { persist: false });
    }
    await session.prompt(parentPrompt, { throwOnDrop: true });
    await session.setSessionName(parentPrompt, "user");
    // Native journal messages put the real Task outside the initial 60-row window.
    const manager = session.sessionManager as typeof session.sessionManager & {
      appendMessage(message: { role: "user"; content: string; timestamp: number }): string;
    };
    const now = Date.now();
    for (let index = 0; index < 32; index++) {
      manager.appendMessage({
        role: "user",
        content: index === 31 ? lastPrompt : `Saved journal input ${index + 1}.`,
        timestamp: now + index,
      });
    }
    await manager.flush();
  }
} finally {
  await session.dispose();
}
