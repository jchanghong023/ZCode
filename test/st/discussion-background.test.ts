import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, toNamespacedPath } from "node:path";
import { expect, test } from "bun:test";
import { firstFileTurn, finishedFileTurn, sdkFixture } from "./chat-file-fixture.js";
import { connectDiscussionST, waitUntil } from "./client.js";
import { withManagedStSessionHost } from "./launcher/backend.js";
import { initializeNative, openNativeSession } from "./native.js";

async function journalMessages(file: string) {
  const content = await readFile(toNamespacedPath(file), "utf8");
  // 新追加的最后一行可能还在写入，只观察已提交的 JSONL 消息。
  return content.slice(0, content.lastIndexOf("\n") + 1).split("\n").flatMap((line) => {
    if (!line) return [];
    const { type, message } = JSON.parse(line) as {
      type: string;
      message?: { role: string; content?: string | { type: string; text?: string }[] };
    };
    if (type !== "message" || !message) return [];
    const body = message.content;
    const text = typeof body === "string" ? body : body?.filter(({ type }) => type === "text")
      .map(({ text }) => text ?? "").join("");
    return [{ role: message.role, text: text?.trim() }];
  });
}

const it = test.extend({});
it("lets a detached SDK Task finish with no connected browser and restores the original parent and child once", async ({ signal }) => {
  await withManagedStSessionHost("yellow", sdkFixture, async ({ dataRoot, sdkEnv, restart }) => {
    const workspace = join(dataRoot, "discussion");
    const agents = join(workspace, ".omp", "agents");
    await mkdir(agents, { recursive: true });
    const configRoot = sdkEnv.OMP_CONFIG_ROOT;
    const profile = sdkEnv.OMP_PROFILE;
    if (!configRoot || !profile) throw new Error("ST 缺少隔离的 OMP 配置或 Profile。");
    const agentDir = join(configRoot, "profiles", profile, "agent");
    // 复用隔离 VidaiMock Profile 的 SDK Task 定义，只在本用例工作目录声明不阻塞。
    const task = await readFile(join(agentDir, "agents", "task.md"), "utf8");
    await writeFile(join(agents, "task.md"), task.replace(/^blocking: true$/m, "blocking: false"));
    const { origin } = await restart({});
    const prompt = `E2E delegate to background child. ${randomUUID().slice(0, 8)}`;
    // 自由讨论从首条输入生成最多 24 字符的标题，正文仍保留完整输入。
    const title = "E2E delegate to backgrou";
    const dispatched = "VidaiMock E2E background Task dispatched.";
    const acknowledged = "VidaiMock E2E background Task result received.";
    const childReply = "VidaiMock E2E detached child finished.";
    const assignment = "E2E detached background assignment.";
    const starter = await connectDiscussionST(origin, "s00000001");
    const started = await (async () => {
      try {
        const { agent } = starter;
        const { target, commandId } = await firstFileTurn(agent, starter.clientId, ".", prompt);
        const parent = await openNativeSession(agent, starter.clientId, target.sessionId, target);
        await finishedFileTurn(parent, commandId, dispatched);
        // 父回合的派发回执不代表 SDK 已登记子任务运行状态。只在确实运行时断开浏览器。
        const roster = await waitUntil(
          "后台子任务开始运行",
          () => agent.listConversationSubagentsV4(target),
          (rows) => rows.length === 1 && rows[0]?.status === "running",
        );
        expect(roster).toEqual([expect.objectContaining({ status: "running" })]);
        return { target, commandId, agentId: roster[0]!.id };
      } finally {
        // 直接关掉唯一的 WebSocket，不另开观察客户端等子代理完成。
        await starter.close();
      }
    })();

    const journals = join(dataRoot, "omp-sessions", "discussion");
    const logs = [...new Bun.Glob("*.jsonl").scanSync({ cwd: journals, absolute: true })];
    expect(logs).toHaveLength(1);
    const file = logs[0]!;
    const acknowledgedCount = async () => (await journalMessages(file)).filter(
      ({ role, text }) => role === "assistant" && text === acknowledged,
    ).length;
    expect(await acknowledgedCount()).toBe(0);
    await waitUntil("没有浏览器连接时真实后台回复交付", acknowledgedCount, (count) => count === 1, 25_000);

    const reopened = await connectDiscussionST(origin, "s00000001", starter.clientId);
    try {
      const { agent } = reopened;
      const { target, commandId, agentId } = started;
      await initializeNative(agent, reopened.clientId);
      const listed = (await agent.listRecentChatSessions()).flatMap(({ sessions }) => sessions);
      expect(listed).toEqual([expect.objectContaining({ sessionId: target.sessionId, title })]);
      const parent = await openNativeSession(agent, reopened.clientId, target.sessionId, target);
      const { meta, rows: { window } } = await parent.snapshot();
      expect(meta).toEqual({ title, titleSource: "generated" });
      const inputs = window.filter((row) => row.kind === "userInput");
      expect(inputs).toEqual([expect.objectContaining({ text: prompt, sourceCommandId: commandId })]);
      expect(window.filter((row) => row.kind === "turnHeader" && row.turnId === inputs[0]!.turnId))
        .toEqual([expect.objectContaining({ state: "completedSuccess" })]);
      expect(window.filter((row) => row.kind === "assistantText").map((row) => row.text.trim()))
        .toEqual([dispatched, acknowledged]);
      expect(await agent.listConversationSubagentsV4(target))
        .toEqual([expect.objectContaining({ id: agentId, status: "success" })]);
      const child = await agent.conversationSubagentRowsRangeV4({ ...target, agentId, limit: 30 });
      expect(child?.status).toBe("success");
      expect(child?.rows.filter((row) => row.kind === "userInput" && row.text.includes(assignment)))
        .toHaveLength(1);
      expect(child?.rows.filter((row) => row.kind === "assistantText").map((row) => row.text.trim()))
        .toEqual([childReply]);
    } finally {
      await reopened.close();
    }
    expect((await journalMessages(file)).filter(({ role }) => role === "user"))
      .toEqual([{ role: "user", text: prompt }]);
    expect(await acknowledgedCount()).toBe(1);
  }, signal);
}, 55_000);
