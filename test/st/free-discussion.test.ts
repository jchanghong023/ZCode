import { seedAnonymousAllowlist } from "../anonymous-allowlist.js";
import { execFile, spawn } from "node:child_process";
import { mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { join, toNamespacedPath } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { IAIReqService, IModelSelectionService, IZCodeAgentService } from "@zcode/services";
import { AIREQ_ROLE_ADMINISTRATOR } from "@zcode/services/aireq";
import {
  webCommandAckSchema,
  type CommandAck,
  type ConversationSnapshot,
} from "@zcode/shared/zcode-protocol-v4";
import { expect, it } from "vitest";
import {
  connectChatST,
  connectDiscussionST,
  connectSTAt,
  expectRpcUnavailable,
  unique,
  waitUntil,
  type DiscussionSTClient,
} from "./client.js";
import { discussionFixtureResult, type DiscussionJournal } from "./free-discussion-sdk.js";
import { childExitCode, stopManagedChild, withManagedStDiscussion } from "./launcher/backend.js";
import {
  initializeNative,
  openNative,
  openNativeSession,
  requireAccepted,
  requireRejected,
  type NativeSession,
} from "./native.js";

const execute = promisify(execFile);
const sdkFixture = fileURLToPath(new URL("./free-discussion-sdk.ts", import.meta.url));
const alice = "s00000001";
const bob = "s00000002";
const temporaryAdministrator = "s00000003";
const channel = IZCodeAgentService.channelName;
const draft = { workspacePath: "." };
const mockReply = "VidaiMock E2E response.";
const firstText = "自由讨论首发写入原生日志";
const retryText = "终端退出后显式续聊";
const terminalText = "终端恢复后追加的会话内容";
const busyText = "另一工号从空闲快照提交的跟进消息";
const slowText = "Chat E2E controls slow turn";
const modelText = "Chat E2E controls selected model";
const nativeTitles = Array.from({ length: 25 }, (_, index) => `自由讨论原生历史 ${index + 1}`);

type DiscussionAgent = DiscussionSTClient["agent"];
type Target = NativeSession["workspace"] & { sessionId: string };
interface ListedJournal {
  id: string;
  path: string;
  cwd: string;
  firstMessage: string;
}

function target({ workspacePath, workspaceIdentity, sessionId }: Target): Target {
  return { workspacePath, workspaceIdentity, sessionId };
}

function envelope(clientId: string, text: string, sessionId: string | null) {
  return {
    sessionId,
    clientId,
    commandId: unique("discussion"),
    issuedAt: Date.now(),
    ...(sessionId
      ? { type: "sendText" as const, payload: { text } }
      : { type: "createSession" as const, payload: { firstInput: { text } } }),
  };
}

async function firstSend(client: DiscussionSTClient, text: string) {
  const request = envelope(client.clientId, text, null);
  const ack = webCommandAckSchema.parse(
    await client.agent.sendConversationCommandV4({ ...draft, envelope: request }),
  );
  requireAccepted(ack);
  if (ack.result?.type !== "createSession" || !ack.result.workspace)
    throw new Error("ST 自由讨论未收到含规范目录的首发回执。");
  return {
    target: { ...ack.result.workspace, sessionId: ack.result.sessionId },
    key: { sessionId: null, commandId: request.commandId },
    ack,
  };
}

async function rejectSubmission(submission: Promise<CommandAck>) {
  await submission.then(requireRejected, (error: unknown) => {
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).not.toMatch(/ST 超时|ST 客户端已关闭/);
  });
}

async function expectCannotOpen(client: DiscussionSTClient, foreign: Target) {
  const { agent, clientId, mentions } = client;
  const request = { ...foreign, envelope: envelope(clientId, "禁止越目录写入", foreign.sessionId) };
  await Promise.all([
    expect(agent.subscribeConversationV4(foreign)).rejects.toThrow(),
    expect(agent.conversationRowsRangeV4({ ...foreign, limit: 5 })).rejects.toThrow(),
    expect(agent.getConversationCommandCatalog(foreign)).rejects.toThrow(),
    expectRpcUnavailable(client.probeRpc, "call", channel, "getSkillReferenceCatalog", [foreign]),
    expect(agent.listConversationSubagentsV4(foreign)).rejects.toThrow(),
    expect(
      mentions.searchWorkspaceFiles({
        rootPath: foreign.workspacePath,
        workspaceIdentity: foreign.workspaceIdentity,
        sessionId: foreign.sessionId,
        query: "marker",
      }),
    ).rejects.toThrow(),
    expect(
      agent.attachmentBeginV4({
        ...foreign,
        uploadId: unique("foreign-upload"),
        fileName: "foreign.txt",
        mime: "text/plain",
        totalBytes: 1,
        totalChunks: 1,
        checksum: "sha256:" + "0".repeat(64),
      }),
    ).rejects.toThrow(),
    rejectSubmission(agent.sendConversationCommandV4(request)),
  ]);
}

async function history(agent: DiscussionAgent, scope: Target) {
  return (await agent.conversationRowsRangeV4({ ...scope, limit: 40 })).rows;
}

async function waitCompleted(native: NativeSession, commandId: string, reply = mockReply) {
  const snapshot = await waitUntil("自由讨论结束", native.snapshot, ({ rows }) =>
    rows.window.some(
      (row) =>
        row.kind === "turnHeader" &&
        row.sourceCommandId === commandId &&
        row.state === "completedSuccess",
    ),
  );
  const turn = snapshot.rows.window.find(
    (row) => row.kind === "turnHeader" && row.sourceCommandId === commandId,
  );
  expect(
    snapshot.rows.window.flatMap((row) =>
      row.kind === "assistantText" && row.turnId === turn?.turnId
        ? [{ state: row.state, text: row.text.trim() }]
        : [],
    ),
  ).toEqual([{ state: "complete", text: reply }]);
  return snapshot;
}

function prompts(rows: ConversationSnapshot["rows"]["window"]) {
  return rows.flatMap((row) => (row.kind === "userInput" ? [row.text] : []));
}

it("固定目录的原生日志可往返续写，准入、写入占用、回执与 IR 入口相互隔离", async () => {
  await withManagedStDiscussion(sdkFixture, async ({ root, sdkEnv, restart }) => {
    const dataA = join(root, "Discussion A");
    const dataB = join(root, "Discussion B");
    seedAnonymousAllowlist(dataA);
    seedAnonymousAllowlist(dataB);
    const a = join(dataA, "discussion");
    const childOfA = join(a, "child");
    const similarToA = `${a} prefix`;
    const b = join(dataB, "discussion");
    await Promise.all([childOfA, similarToA].map((dir) => mkdir(dir, { recursive: true })));
    await writeFile(join(a, "only-a-marker.txt"), "in A");
    await writeFile(join(childOfA, "child-marker.txt"), "outside exact workspace identity");

    const sdkArgs = (mode: string, cwd: string, ...args: string[]) => [
      "--no-env-file",
      sdkFixture,
      mode,
      cwd,
      ...args,
    ];
    async function sdk<T>(mode: string, cwd: string, ...args: string[]): Promise<T> {
      const { stdout } = await execute(process.execPath, sdkArgs(mode, cwd, ...args), {
        env: sdkEnv,
        windowsHide: true,
        timeout: 60_000,
      });
      const result = stdout
        .split("\n")
        .findLast((line) => line.startsWith(discussionFixtureResult));
      if (!result) throw new Error(`ST SDK ${mode} 未返回隔离日志结果。`);
      return JSON.parse(result.slice(discussionFixtureResult.length)) as T;
    }
    const journals = await sdk<DiscussionJournal[]>("seed", a, ...nativeTitles);
    await sdk("seed", childOfA, "目录 A 的子目录历史");
    await sdk("seed", similarToA, "与目录 A 同前缀的历史");
    const tui = journals.at(-1)!;
    const { origin: originA, output: closedOperations } = await restart({
      dataDir: dataA,
      appendAdmins: [temporaryAdministrator],
      computer: false,
    });
    expect(closedOperations).toContain("浏览器操作：关闭，计算机操作：关闭");

    await expectAdministrator(originA, temporaryAdministrator, true);

    const clients: { close(): Promise<void> }[] = [];
    const natives: NativeSession[] = [];
    const trackClient = async <T extends { close(): Promise<void> }>(
      connect: Promise<T>,
    ): Promise<T> => {
      const client = await connect;
      clients.push(client);
      return client;
    };
    const closeClients = async () => {
      try {
        await Promise.all(natives.splice(0).map((native) => native.close()));
      } finally {
        await Promise.all(clients.splice(0).map((client) => client.close()));
      }
    };
    const connect = async (origin: string, employee: string, clientId?: string) => {
      const client = await trackClient(connectDiscussionST(origin, employee, clientId));
      await initializeNative(client.agent, client.clientId);
      return client;
    };
    const open = async (client: DiscussionSTClient, scope: Target) => {
      const native = await openNativeSession(client.agent, client.clientId, scope.sessionId, scope);
      natives.push(native);
      return native;
    };
    const recent = async (client: DiscussionSTClient, directory: string) => {
      const groups = await client.agent.listRecentChatSessions();
      expect(groups).toHaveLength(1);
      const { sessions } = groups[0]!;
      for (const session of sessions) {
        expect(session.workspacePath).toBe(directory);
        expect(session.lastActivityAt).toBeGreaterThan(0);
        expect(session).not.toHaveProperty("remoteSessionId");
      }
      expect(new Set(sessions.map(({ sessionId }) => sessionId)).size).toBe(sessions.length);
      return sessions;
    };

    try {
      const [first, second, personal] = await Promise.all([
        connect(originA, alice),
        connect(originA, bob),
        trackClient(connectChatST(undefined, originA)),
      ]);
      await initializeNative(personal.services.zcodeAgentService, personal.clientId);
      await expect(connectDiscussionST(originA, "s99999999")).rejects.toThrow();
      await Promise.all([
        expectRpcUnavailable(
          first.probeRpc,
          "listen",
          channel,
          "onDynamicRecentChatSessionsChanged",
        ),
        expectRpcUnavailable(
          first.probeRpc,
          "listen",
          channel,
          "onDynamicChatTurnState",
          "missing",
        ),
        expectRpcUnavailable(first.probeRpc, "call", channel, "listRecentAIReqDiscussions", []),
        expectRpcUnavailable(
          first.probeRpc,
          "call",
          IAIReqService.channelName,
          "bootstrap",
          [],
          true,
        ),
        expectRpcUnavailable(
          first.probeRpc,
          "call",
          IModelSelectionService.channelName,
          "setModelLevel",
          [],
        ),
        expectRpcUnavailable(
          personal.probeRpc,
          "listen",
          channel,
          "onDynamicFreeDiscussionChanged",
        ),
      ]);
      const rowsA = await recent(first, a);
      expect(rowsA.map(({ title }) => title)).toEqual(nativeTitles.slice(5).reverse());
      expect(rowsA.map(({ lastActivityAt }) => lastActivityAt)).toEqual(
        rowsA.map(({ lastActivityAt }) => lastActivityAt).sort((left, right) => right - left),
      );
      expect(await recent(second, a)).toEqual(rowsA);
      const normal = await personal.services.zcodeAgentService.listRecentChatSessions();
      expect(normal.find(({ sessions }) => sessions[0].workspacePath === a)?.sessions).toHaveLength(
        4,
      );
      const prefix = normal.find(({ sessions }) => sessions[0].workspacePath === similarToA)
        ?.sessions[0];
      const child = normal.find(({ sessions }) => sessions[0].workspacePath === childOfA)
        ?.sessions[0];
      expect(prefix?.title).toBe("与目录 A 同前缀的历史");
      expect(child?.title).toBe("目录 A 的子目录历史");
      for (const foreign of [target(prefix!), target(child!)]) {
        await expectCannotOpen(first, foreign);
        await expectCannotOpen(first, {
          ...target(rowsA[0]!),
          workspacePath: foreign.workspacePath,
        });
      }
      await first.agent.getConversationCommandCatalog(draft);
      expect(
        await first.mentions.searchWorkspaceFiles({ rootPath: ".", query: "only-a-marker" }),
      ).toContainEqual(expect.objectContaining({ relativePath: "only-a-marker.txt" }));
      expect(await recent(first, a)).toEqual(rowsA);
      await rejectSubmission(
        first.agent.sendConversationCommandV4({
          workspacePath: similarToA,
          envelope: envelope(first.clientId, "禁止伪造首发目录", null),
        }),
      );
      expect(await recent(first, a)).toEqual(rowsA);

      const tuiTarget = target(rowsA[0]!);
      const tuiOpen = await open(first, tuiTarget);
      expect(prompts((await tuiOpen.snapshot()).rows.window)).toEqual(tui.userTexts);
      const lease = spawn(process.execPath, sdkArgs("lease", a, tui.file, terminalText), {
        env: sdkEnv,
        detached: process.platform !== "win32",
        windowsHide: true,
        stdio: ["pipe", "pipe", "inherit"],
      });
      const exited = childExitCode(lease);
      const output = createInterface({ input: lease.stdout });
      const records: DiscussionJournal[] = [];
      output.on("line", (line) => {
        if (line.startsWith(discussionFixtureResult))
          records.push(JSON.parse(line.slice(discussionFixtureResult.length)) as DiscussionJournal);
      });
      try {
        await Promise.race([
          waitUntil("原生写入占用就绪", async () => records[0], Boolean, 10_000),
          exited.then((status) => {
            throw new Error(`ST SDK 未进入占用状态：${status}`);
          }),
        ]);
        expect(records[0]).toEqual(tui);
        expect(await sdk<boolean>("probe-lease", a, tui.file)).toBe(true);
        const before = await readFile(toNamespacedPath(tui.file));
        const blocked = await tuiOpen.send("sendText", { text: retryText });
        expect(blocked).toMatchObject({ status: "rejected", reasonCode: "guard.session.busy" });
        expect(blocked.message).toMatch(/占用|不可写/);
        expect(await readFile(toNamespacedPath(tui.file))).toEqual(before);
        expect(prompts(await history(first.agent, tuiTarget))).toEqual(tui.userTexts);

        // 另一条自由讨论可首发并实际完成，不能被全局锁误伤。
        const created = await firstSend(first, firstText);
        expect(created.target.workspacePath).toBe(a);
        const active = await open(first, created.target);
        await waitCompleted(active, created.key.commandId);
        const received = await open(second, created.target);
        expect(prompts((await received.snapshot()).rows.window)).toEqual([firstText]);

        const changes: (string | undefined)[] = [];
        const notice = second.agent.onDynamicRecentChatSessionsChanged()((event) => {
          changes.push(event?.completedSessionId);
        });
        try {
          const runningAck = await active.send("sendText", { text: slowText });
          requireAccepted(runningAck);
          await waitUntil(
            "另一工号看到主回合运行",
            () => recent(second, a),
            (sessions) =>
              sessions.some(
                ({ sessionId, running }) => sessionId === created.target.sessionId && running,
              ),
          );
          const execution = (await received.snapshot()).control.activeWorks.find(
            (work) => work.kind === "primaryTurn",
          )?.foregroundExecutionId;
          expect(execution).toEqual(expect.any(String));
          const queued = await received.send("sendText", { text: busyText });
          requireAccepted(queued);
          expect(queued.result).toMatchObject({ type: "inputAccepted", delivery: "queue" });
          requireAccepted(
            await received.send("stop", { expectedForegroundExecutionId: execution }),
          );
          const stopped = await active.waitIdle();
          expect(stopped.control.phase).toBe("completedInterrupted");
          expect(prompts(stopped.rows.window)).not.toContain(busyText);
          expect(stopped.queue.returnedInputs).toBeUndefined();
          expect((await received.snapshot()).queue.returnedInputs).toEqual([
            { sourceCommandId: queued.commandId, text: busyText, attachments: [] },
          ]);
          requireAccepted(
            await received.send("acknowledgeReturnedInputs", { commandIds: [queued.commandId] }),
          );
          const late = await received.send("sendText", {
            text: busyText,
            streamingBehavior: "steer",
            expectedForegroundExecutionId: execution,
          });
          expect(late).toMatchObject({ status: "rejected", reasonCode: "guard.chat.executionChanged" });
          await waitUntil(
            "停止通知及列表都已刷新",
            () => recent(second, a),
            (sessions) =>
              sessions.some(
                ({ sessionId, running }) => sessionId === created.target.sessionId && !running,
              ),
          );

          requireAccepted(
            await received.send("switchModelConfig", {
              provider: "vidaimock-e2e",
              model: "zcode-tools",
              thought: "high",
            }),
          );
          const resumed = await received.send("sendText", { text: modelText });
          requireAccepted(resumed);
          const reply = await waitCompleted(
            active,
            resumed.commandId,
            "Chat controls selected model: zcode-tools.",
          );
          expect(reply.config.modelSelection?.modelId).toBe("zcode-tools");
          const otherKey = { sessionId: created.target.sessionId, commandId: resumed.commandId };
          expect(
            await first.agent.queryConversationCommandsV4({
              ...active.workspace,
              commands: [otherKey],
            }),
          ).toEqual({ results: [{ key: otherKey, result: "unknown" }] });
          await waitUntil(
            "接收自由讨论正常完成事件",
            async () => changes,
            (events) => events.includes(created.target.sessionId),
          );
        } finally {
          notice.dispose();
        }

        lease.stdin.end();
        expect(await exited).toBe(0);
        expect(await waitUntil("原生续写完成", async () => records[1], Boolean, 10_000)).toEqual({
          ...tui,
          userTexts: [...tui.userTexts, terminalText],
        });
        const retry = await tuiOpen.send("sendText", { text: retryText });
        requireAccepted(retry);
        await waitCompleted(tuiOpen, retry.commandId);

        await Promise.all([active.close(), tuiOpen.close(), received.close()]);
        await first.close();
        const [reconnected, switchedEmployee] = await Promise.all([
          connect(originA, alice, first.clientId),
          connect(originA, bob, first.clientId),
        ]);
        expect(
          await reconnected.agent.queryConversationCommandsV4({
            ...draft,
            commands: [created.key],
          }),
        ).toEqual({ results: [{ key: created.key, result: created.ack }] });
        expect(
          await switchedEmployee.agent.queryConversationCommandsV4({
            ...draft,
            commands: [created.key],
          }),
        ).toEqual({ results: [{ key: created.key, result: "unknown" }] });
        const restoredSession = await open(reconnected, created.target);
        expect(
          prompts((await restoredSession.snapshot()).rows.window).filter(
            (text) => text === firstText,
          ),
        ).toEqual([firstText]);
        const personalAgent = personal.services.zcodeAgentService;
        const shared = (await personalAgent.listRecentChatSessions())
          .flatMap(({ sessions }) => sessions)
          .find(({ workspacePath, title }) => workspacePath === a && title === firstText);
        expect(shared).toBeDefined();
        expect(prompts(await history(personalAgent, target(shared!)))).toContain(firstText);
        await checkBusinessIsolation(originA, root, reconnected, tuiTarget);
      } finally {
        output.close();
        await stopManagedChild(lease, exited);
      }

      await closeClients();
      const blockedRoot = join(root, "not a discussion directory");
      await writeFile(blockedRoot, "must not be changed");
      await expect(restart({ dataDir: blockedRoot })).rejects.toThrow(/后端意外退出/);
      expect(await readFile(blockedRoot, "utf8")).toBe("must not be changed");
      const { origin: originB, output: enabledOperations } = await restart({
        dataDir: dataB,
        computer: true,
      });
      expect(enabledOperations).toContain("浏览器操作：开启，计算机操作：开启");
      expect(await realpath(b)).toBe(b);
      await expectAdministrator(originB, temporaryAdministrator, false);
      const replacement = await connect(originB, alice);
      expect(await replacement.agent.listRecentChatSessions()).toEqual([]);
      await expectCannotOpen(replacement, tuiTarget);
      await expectCannotOpen(replacement, { workspacePath: b, sessionId: tuiTarget.sessionId });
      const createdB = await firstSend(replacement, "目录 B 独享的首发");
      expect(createdB.target.workspacePath).toBe(b);
      await waitCompleted(await open(replacement, createdB.target), createdB.key.commandId);
      expect((await recent(replacement, b)).map(({ sessionId }) => sessionId)).toEqual([
        createdB.target.sessionId,
      ]);
      await closeClients();

      // 后端已切到 B，CLI 可在原文件上恢复并继续。文件路径、SDK 标识及全部用户消息均不变。
      const journalList = await sdk<ListedJournal[]>("list", a);
      const aJournals = journalList.filter(({ cwd }) => cwd === a);
      expect(aJournals).toHaveLength(26);
      const firstJournal = aJournals.find(({ firstMessage }) => firstMessage === firstText)!;
      expect(firstJournal).toBeDefined();
      const nativeFromFree = await sdk<DiscussionJournal>(
        "resume",
        a,
        firstJournal.path,
        terminalText,
      );
      expect(nativeFromFree).toMatchObject({ id: firstJournal.id, file: firstJournal.path });
      expect(nativeFromFree.userTexts).toContain(firstText);
      expect(nativeFromFree.userTexts.at(-1)).toBe(terminalText);
      expect(await sdk<DiscussionJournal>("resume", a, tui.file, "终端再次核对原会话")).toEqual({
        ...tui,
        userTexts: [...tui.userTexts, terminalText, retryText, "终端再次核对原会话"],
      });
      await sdk("resume", a, journals[0]!.file, "刷新二十名之外的原会话");

      const { origin: restoredOrigin } = await restart({ dataDir: dataA });
      const restored = await connect(restoredOrigin, bob);
      const restoredRows = await recent(restored, a);
      expect(restoredRows).toHaveLength(20);
      expect(restoredRows[0]?.title).toBe(nativeTitles[0]);
      expect(restoredRows.some(({ sessionId }) => sessionId === tuiTarget.sessionId)).toBe(true);
      expect(prompts(await history(restored.agent, tuiTarget))).toEqual([
        ...tui.userTexts,
        terminalText,
        retryText,
        "终端再次核对原会话",
      ]);
      const fromFree = restoredRows.find(({ title }) => title === firstText);
      expect(fromFree).toBeDefined();
      expect(prompts(await history(restored.agent, target(fromFree!)))).toEqual(
        nativeFromFree.userTexts,
      );
      await expectCannotOpen(restored, createdB.target);
    } finally {
      await closeClients();
    }
  });
});

async function expectAdministrator(origin: string, employee: string, expected: boolean) {
  const client = await connectSTAt(origin, employee);
  try {
    await client.bootstrap();
    const { view } = await client.read();
    expect(view.roleAdministrator === true).toBe(expected);
  } finally {
    await client.close();
  }
}

async function checkBusinessIsolation(
  origin: string,
  root: string,
  discussion: DiscussionSTClient,
  free: Target,
) {
  const projectId = "gmockdev01";
  const irId = "IR20990101000005";
  const workDirectory = join(root, "Business project");
  await mkdir(workDirectory);
  await execute("git", ["-C", workDirectory, "init"], { timeout: 10_000, windowsHide: true });
  const admin = await connectSTAt(origin, AIREQ_ROLE_ADMINISTRATOR);
  try {
    await admin.bootstrap();
    const { view } = await admin.read({ projectId });
    const project = view.projects.find(({ id }) => id === projectId)!;
    await admin.call("projects.saveRepository", [
      {
        projectId,
        repositoryUrl: "",
        defaultBranch: "",
        workDirectory,
        expectedRevision: project.revision,
        operationId: unique("discussion-business-workspace"),
      },
    ]);
  } finally {
    await admin.close();
  }
  const business = await connectSTAt(origin, alice);
  try {
    const remote = await business.read({ projectId, irId });
    const service = business.services.zcodeAgentService;
    await expectRpcUnavailable(
      business.probeRpc,
      "listen",
      channel,
      "onDynamicFreeDiscussionChanged",
    );
    const session = await openNative(business, remote);
    try {
      const text = "AIReq E2E 再确认一次范围";
      requireAccepted(await session.send("sendText", { text }));
      expect((await session.waitIdle()).control.phase).toBe("completedSuccess");
      const entries = await service.listRecentAIReqDiscussions();
      expect(entries).toMatchObject([{ projectId, irId }]);
      await expect(service.subscribeConversationV4(free)).rejects.toThrow();
      await expect(service.conversationRowsRangeV4({ ...free, limit: 5 })).rejects.toThrow();
      await expectCannotOpen(
        discussion,
        target({ ...session.workspace, sessionId: session.sessionId }),
      );
      await expectCannotOpen(discussion, { ...free, sessionId: session.sessionId });
    } finally {
      await session.close();
    }
  } finally {
    await business.close();
  }
}
