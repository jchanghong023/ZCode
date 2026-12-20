import { readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "vitest";
import type { RecentChatChange } from "@zcode/services/zcode-agent";
import { filePlainReply, finishedFileTurn, firstFileTurn, runFileSdk, sdkFixture } from "./chat-file-fixture.js";
import { connectChatST, connectDiscussionST, unique, waitUntil } from "./client.js";
import type { DiscussionJournal } from "./free-discussion-sdk.js";
import { withManagedStSessionHost } from "./launcher/backend.js";
import { initializeNative, openNativeSession, requireAccepted } from "./native.js";

async function holdIsolatedModels(env: NodeJS.ProcessEnv) {
  const agentDir = join(env.OMP_CONFIG_ROOT!, "profiles", "glm", "agent");
  const config = join(agentDir, "config.yml");
  const settings = JSON.parse(await readFile(config, "utf8")) as { disabledProviders: string[] };
  // SDK 还提供内建 jch/free；用例只禁用隔离 Profile 的内建提供商和 VidaiMock 模型。
  settings.disabledProviders.push("jch");
  await writeFile(config, JSON.stringify(settings));
  const models = join(agentDir, "models.yml");
  const held = `${models}.held`;
  await rename(models, held);
  return { agentDir, restore: () => rename(held, models) };
}

it("opens the personal page and TUI history without models and discovers a restored configuration", async ({ signal }) => {
  await withManagedStSessionHost("omp-chat", sdkFixture, async ({ dataRoot, workspace, sdkEnv, restart }) => {
    const title = unique("history-without-models");
    await runFileSdk<DiscussionJournal[]>(sdkEnv, "seed", workspace, title);
    const { agentDir, restore } = await holdIsolatedModels(sdkEnv);
    let restored = false;
    try {
      const { origin } = await restart({}, "offline");
      const page = await fetch(origin, { signal: AbortSignal.timeout(5_000) });
      expect(page.status).toBe(200);
      expect(await page.text()).toContain("<title>ST offline</title>");
      const client = await connectChatST(undefined, origin);
      try {
        const { zcodeAgentService: agent, modelSelectionService: selection } = client.services;
        await initializeNative(agent, client.clientId);
        expect(await selection.getView()).toMatchObject({ providers: [] });
        const target = (await agent.listRecentChatSessions())
          .flatMap(({ sessions }) => sessions).find((entry) => entry.title === title);
        expect(target).toBeDefined();
        const history = await openNativeSession(agent, client.clientId, target!.sessionId, target!);
        try {
          expect((await history.snapshot()).rows.window).toContainEqual(
            expect.objectContaining({ kind: "userInput", text: title }),
          );
          const attempted = unique("not-delivered-without-models");
          requireAccepted(await history.send("sendText", { text: attempted }));
          await waitUntil("缺少模型时明确失败", history.snapshot, ({ rows }) =>
            rows.window.some((row) => row.kind === "assistantText" &&
              row.state === "failed" && row.text.includes("没有可用模型")),
          );
          // 已有真实输入的原生日志不因一次发送失败而从最近列表移除。
          const recent = (await agent.listRecentChatSessions()).flatMap(({ sessions }) => sessions);
          expect(recent).toContainEqual(expect.objectContaining({
            sessionId: target!.sessionId, running: false,
          }));
          const logs = await waitUntil(
            "默认警告日志定位模型不可用",
            () => readFile(join(dataRoot, "logs", "warn_omp-chat.log"), "utf8"),
            (lines) => lines.includes('"operation":"run-turn","stage":"execute-sdk-turn","reason":"model-unavailable"'),
          );
          expect(logs).toContain("[version:omp-chat/");
          expect(logs).toContain("fault.omp.modelUnavailable");
          expect(logs).not.toContain(attempted);
          expect(logs).not.toContain(agentDir);
          await restore();
          restored = true;
          expect(await selection.getView()).toMatchObject({
            preferredSelection: expect.objectContaining({ providerId: "vidaimock-e2e" }),
          });
          expect((await history.snapshot()).rows.window.filter((row) => row.kind === "userInput"))
            .toEqual([expect.objectContaining({ kind: "userInput", text: title })]);
          const retry = await history.send("sendText", { text: "Chat file plain text" });
          requireAccepted(retry);
          await finishedFileTurn(history, retry.commandId, filePlainReply);
        } finally {
          await history.close();
        }
      } finally {
        await client.close();
      }
    } finally {
      if (!restored) await restore();
    }
  }, signal);
});

for (const product of ["aireq", "omp-chat"] as const) {
  it(`${product} invalidates recent history when a first turn fails and returns the input only to its sender`, async ({ signal }) => {
    await withManagedStSessionHost(product, sdkFixture, async ({ sdkEnv, restart }) => {
      const { restore } = await holdIsolatedModels(sdkEnv);
      const { origin } = await restart({});
      const clientId = crypto.randomUUID();
      const connect = async (id: string, employeeId = "s00000001") => {
        if (product === "aireq") return connectDiscussionST(origin, employeeId, id);
        const client = await connectChatST(id, origin);
        return {
          ...client,
          agent: client.services.zcodeAgentService,
          models: client.services.modelSelectionService,
        };
      };
      const first = await connect(clientId);
      const text = "只退回给首发者的未交付正文";
      const { target, commandId } = await (async () => {
        try {
          await initializeNative(first.agent, clientId);
          expect(await first.models.getView()).toMatchObject({ providers: [] });
          const changes: RecentChatChange[] = [];
          const listener = first.agent.onDynamicRecentChatSessionsChanged()((change) => {
            changes.push(change);
          });
          try {
            expect(await first.agent.listRecentChatSessions()).toEqual([]);
            const result = await firstFileTurn(first.agent, clientId, ".", text);
            const failed = await openNativeSession(first.agent, clientId, result.target.sessionId, result.target);
            const terminal = await waitUntil("首发因无模型结算", failed.snapshot, ({ control, rows }) =>
              control.phase === "error" && rows.window.some(
                (row) => row.kind === "assistantText" && row.state === "failed" &&
                  row.text.includes("没有可用模型"),
              ),
            );
            expect(terminal.control.canStop).toBe(false);
            expect(terminal.queue.returnedInputs).toMatchObject([{ text, sourceCommandId: result.commandId }]);
            expect(terminal.rows.window).not.toContainEqual(expect.objectContaining({ kind: "userInput", text }));
            const run = terminal.rows.window.find((row) => row.kind === "turnHeader");
            if (!run) throw new Error("缺少首发的回合记录。");
            expect(run.state).toBe("failed");
            await waitUntil("收到开跑和移出列表通知", async () => changes, (events) => events.length >= 2, 5_000);
            expect(changes).toEqual([undefined, undefined]);
            expect(await first.agent.listRecentChatSessions()).toEqual([]);
            expect(await failed.send("stop", { expectedForegroundExecutionId: run.turnId }))
              .toMatchObject({ status: "noop" });
            return result;
          } finally {
            listener.dispose();
          }
        } finally {
          await first.close();
        }
      })();

      const peer = await connect(crypto.randomUUID(), "s00000002");
      try {
        await initializeNative(peer.agent, peer.clientId);
        expect(await peer.agent.listRecentChatSessions()).toEqual([]);
        if (product === "aireq") {
          await expect(peer.agent.subscribeConversationV4(target)).rejects.toThrow(/会话不存在/);
        } else {
          const shared = await openNativeSession(peer.agent, peer.clientId, target.sessionId, target);
          expect((await shared.snapshot()).queue.returnedInputs).toBeUndefined();
        }
      } finally {
        await peer.close();
      }

      const reconnected = await connect(clientId);
      try {
        const session = await openNativeSession(reconnected.agent, clientId, target.sessionId, target);
        expect((await session.snapshot()).queue.returnedInputs).toMatchObject([{ text, sourceCommandId: commandId }]);
        expect(await reconnected.agent.listRecentChatSessions()).toEqual([]);
        await restore();
        expect(await reconnected.models.getView()).toMatchObject({
          preferredSelection: expect.objectContaining({ providerId: "vidaimock-e2e" }),
        });
        requireAccepted(await session.send("sendText", { text: "Chat E2E controls slow turn" }));
        const active = await waitUntil("恢复模型后显式发送", session.snapshot, ({ control, rows }) =>
          control.canStop && rows.window.some(
            (row) => row.kind === "assistantText" && row.text.includes("Chat controls partial reply."),
          ),
        );
        const execution = active.control.activeWorks[0]?.foregroundExecutionId;
        if (!execution) throw new Error("缺少可停止的回合。");
        requireAccepted(await session.send("stop", { expectedForegroundExecutionId: execution }));
        await waitUntil("停止显式续聊回合", session.snapshot, ({ control }) =>
          control.phase === "completedInterrupted" && !control.canStop,
        );
        const retry = await session.send("sendText", { text: "Chat file plain text" });
        requireAccepted(retry);
        await finishedFileTurn(session, retry.commandId, filePlainReply);
        const { rows } = await session.snapshot();
        expect(rows.window.filter((row) => row.kind === "userInput").map((row) => row.text))
          .toEqual(["Chat E2E controls slow turn", "Chat file plain text"]);
      } finally {
        await reconnected.close();
      }
    }, signal);
  }, 40_000);
}
