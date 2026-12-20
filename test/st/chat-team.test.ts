import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { webCommandAckSchema, type CommandAck } from "@zcode/shared/zcode-protocol-v4";
import { expect, it } from "vitest";
import {
  connectChatST,
  connectDiscussionST,
  unique,
  waitUntil,
  type ChatSTClient,
} from "./client.js";
import { config } from "./config.js";
import { discussionFixtureResult, type DiscussionJournal } from "./free-discussion-sdk.js";
import { withManagedStSessionHost } from "./launcher/backend.js";
import {
  initializeNative,
  openNativeSession,
  readNativeCommandCatalog,
  requireAccepted,
  requireRejected,
  type NativeSession,
} from "./native.js";

const sdkFixture = fileURLToPath(new URL("./free-discussion-sdk.ts", import.meta.url));
const execute = promisify(execFile);
const modelSelection = { providerId: "vidaimock-e2e", modelId: "zcode-chat" };
type SessionTarget = NativeSession["workspace"] & { sessionId: string };
interface CreatedChat {
  ack: CommandAck;
  target: SessionTarget;
}

function createRequest(clientId: string, workspacePath: string, text: string) {
  return {
    workspacePath,
    envelope: {
      sessionId: null,
      commandId: unique("team-first"),
      clientId,
      issuedAt: Date.now(),
      type: "createSession" as const,
      payload: { firstInput: { text }, config: { modelSelection } },
    },
  };
}

async function create(
  client: ChatSTClient,
  workspacePath: string,
  text: string,
): Promise<CreatedChat> {
  const service = client.services.zcodeAgentService;
  const request = createRequest(client.clientId, workspacePath, text);
  const ack = webCommandAckSchema.strict().parse(await service.sendConversationCommandV4(request));
  requireAccepted(ack);
  if (ack.result?.type !== "createSession") throw new Error("缺少个人 Chat 首发回执。");
  return {
    ack,
    target: { ...(ack.result.workspace ?? { workspacePath }), sessionId: ack.result.sessionId },
  };
}

async function open(client: ChatSTClient, target: SessionTarget) {
  return openNativeSession(
    client.services.zcodeAgentService,
    client.clientId,
    target.sessionId,
    target,
  );
}

function completed(native: NativeSession, commandId: string) {
  return waitUntil("团队主会话回合完成", native.snapshot, ({ rows }) =>
    rows.window.some(
      (row) =>
        row.kind === "turnHeader" &&
        row.sourceCommandId === commandId &&
        row.state === "completedSuccess",
    ),
  );
}

async function team(native: NativeSession, enabled: boolean) {
  const { config } = await native.snapshot();
  expect(config.team).toEqual({ enabled, version: expect.stringMatching(/\S/) });
  return config.team!.version;
}

async function uploadedText(client: ChatSTClient, target: SessionTarget) {
  const agent = client.services.zcodeAgentService;
  const terminal = { ...target, uploadId: unique("team-attachment") };
  const bytes = Buffer.from("团队草稿附件");
  const file = { fileName: "team.txt", mime: "text/plain", bytes: bytes.length };
  await agent.attachmentBeginV4({
    ...terminal,
    fileName: file.fileName,
    mime: file.mime,
    totalBytes: file.bytes,
    totalChunks: 1,
    checksum: `sha256:${createHash("sha256").update(bytes).digest("hex")}`,
  });
  await agent.attachmentChunkV4({
    ...terminal,
    chunkIndex: 0,
    dataBase64: bytes.toString("base64"),
  });
  return { ...(await agent.attachmentCommitV4(terminal)), ...file };
}

it("个人 /team 无虚构回合，冲突不反转模式，续聊与原生日志恢复保持同一团队", async () => {
  await withManagedStSessionHost("omp-chat", sdkFixture, async ({ workspace, sdkEnv, stop, restart }) => {
    async function sdk<T>(mode: string, ...args: string[]): Promise<T> {
      const { stdout } = await execute(
        process.execPath,
        ["--no-env-file", sdkFixture, mode, ...args],
        { env: sdkEnv, windowsHide: true, timeout: 30_000 },
      );
      const line = stdout
        .split(/\r?\n/u)
        .findLast((entry) => entry.startsWith(discussionFixtureResult));
      if (!line) throw new Error(`ST SDK ${mode} 未返回原生日志。`);
      return JSON.parse(line.slice(discussionFixtureResult.length)) as T;
    }

    const workDir = join(workspace, "docs");
    const { origin } = await restart({});
    const first = await connectChatST(undefined, origin);
    // 用同一身份的第二条连接核对服务端广播，而不是从提交回执推断模式。
    const second = await connectChatST(first.clientId, origin);
    const service = first.services.zcodeAgentService;
    const openSessions: NativeSession[] = [];
    const firstText = "从团队命令一次提交的任务";
    const secondText = "在现有团队中继续工作";
    const tuiText = "原生终端续写个人团队历史";
    const continuedId = unique("team-follow-up");
    let started: CreatedChat;
    const closeSessions = async () => {
      await Promise.all(openSessions.splice(0).map((native) => native.close()));
    };
    try {
      await initializeNative(service, first.clientId);
      expect(await readNativeCommandCatalog(service, { workspacePath: "docs" })).toContainEqual(
        expect.objectContaining({ name: "team", source: "builtin" }),
      );
      const bare = await create(first, "docs", "/team");
      const left = await open(first, bare.target);
      openSessions.push(left);
      const right = await open(second, bare.target);
      openSessions.push(right);
      const enabled = await team(left, true);
      expect(await team(right, true)).toBe(enabled);
      expect((await left.snapshot()).rows.window).toEqual([]);
      const recent = (await service.listRecentChatSessions()).flatMap(({ sessions }) => sessions);
      expect(recent).not.toContainEqual(
        expect.objectContaining({ sessionId: bare.target.sessionId }),
      );

      const blocked = await right.send("sendText", {
        text: "/team 不应偷偷交付的任务",
        teamVersion: enabled,
      });
      requireRejected(blocked);
      expect(blocked).toMatchObject({
        reasonCode: "fault.command.invalidArguments",
        message: "团队模式已开启，请直接发送任务正文。",
      });
      const exitId = unique("team-toggle-off");
      const exitInput = { text: "/team", teamVersion: enabled };
      const exited = await left.send("sendText", exitInput, { commandId: exitId });
      requireAccepted(exited);
      expect(exited.result).toMatchObject({ type: "localCommand", name: "team" });
      expect(exited.result).not.toHaveProperty("teamExitToken");
      const disabled = await team(right, false);
      expect(disabled).not.toBe(enabled);
      await waitUntil(
        "另一端收到团队模式退出状态",
        async () =>
          right.frames.some(
            ({ payload }) =>
              payload.kind === "deltas" &&
              payload.deltas.some(
                (delta) =>
                  delta.op === "state.updated" && delta.patch.config?.team?.version === disabled,
              ),
          ),
        Boolean,
      );
      const duplicate = await left.send("sendText", exitInput, { commandId: exitId });
      requireAccepted(duplicate);
      expect(duplicate.result).toEqual(exited.result);
      const stale = await right.send("sendText", exitInput);
      requireRejected(stale);
      expect(stale.reasonCode).toBe("proto.staleRevision");
      const attachment = await uploadedText(first, bare.target);
      const withAttachment = await left.send("sendText", {
        text: "/team 附件不能丢失",
        teamVersion: disabled,
        attachments: [attachment],
      });
      requireRejected(withAttachment);
      expect(withAttachment.reasonCode).toBe("fault.command.invalidAttachment");
      expect(await team(left, false)).toBe(disabled);
      expect((await right.snapshot()).rows.window).toEqual([]);

      const enter = { text: "/team", teamVersion: disabled };
      const concurrent = await Promise.all([
        left.send("sendText", enter),
        right.send("sendText", enter),
      ]);
      expect(concurrent.map(({ status }) => status).sort()).toEqual(["accepted", "rejected"]);
      expect(concurrent.find(({ status }) => status === "rejected")?.reasonCode).toBe(
        "proto.staleRevision",
      );
      const nextVersion = await team(left, true);
      expect(nextVersion).not.toBe(enabled);
      expect(await team(right, true)).toBe(nextVersion);

      started = await create(first, "docs", `/team ${firstText}`);
      const native = await open(first, started.target);
      openSessions.push(native);
      const initial = await completed(native, started.ack.commandId);
      expect(initial.config).toMatchObject({ modelSelection, team: { enabled: true } });
      const continued = await native.send(
        "sendText",
        { text: secondText },
        { commandId: continuedId },
      );
      requireAccepted(continued);
      const final = await completed(native, continuedId);
      expect(final.config.team).toEqual(initial.config.team);
      expect(final.rows.window.filter((row) => row.kind === "userInput")).toEqual([
        expect.objectContaining({ text: firstText, sourceCommandId: started.ack.commandId }),
        expect.objectContaining({ text: secondText, sourceCommandId: continuedId }),
      ]);

      const discussion = await connectDiscussionST(config.baseUrl, "s00000001");
      try {
        await initializeNative(discussion.agent, discussion.clientId);
        const catalog = await readNativeCommandCatalog(discussion.agent, { workspacePath: "." });
        expect(catalog).not.toContainEqual(expect.objectContaining({ name: "team" }));
        const denied = await discussion.agent.sendConversationCommandV4(
          createRequest(discussion.clientId, ".", "/team"),
        );
        requireRejected(webCommandAckSchema.parse(denied));
      } finally {
        await discussion.close();
      }
    } finally {
      try {
        await closeSessions();
      } finally {
        await Promise.all([first.close(), second.close()]);
      }
    }

    const reconnected = await connectChatST(first.clientId, origin);
    try {
      const agent = reconnected.services.zcodeAgentService;
      await initializeNative(agent, reconnected.clientId);
      const key = { sessionId: null, commandId: started.ack.commandId };
      expect(
        await agent.queryConversationCommandsV4({ workspacePath: "docs", commands: [key] }),
      ).toEqual({ results: [{ key, result: started.ack }] });
    } finally {
      await reconnected.close();
    }
    await stop();
    const listed = await sdk<{ firstMessage: string; path: string }[]>("list", workDir);
    const journal = listed.find(({ firstMessage }) => firstMessage === firstText);
    if (!journal) throw new Error("未在 OMP 原生历史中找到团队会话。");
    const resumed = await sdk<DiscussionJournal>("resume", workDir, journal.path, tuiText);
    expect(resumed.userTexts).toEqual([firstText, secondText, tuiText]);

    const restarted = await restart({});
    const reader = await connectChatST(undefined, restarted.origin);
    try {
      const recovered = await open(reader, started.target);
      try {
        await team(recovered, true);
        const resumedText = "重启后继续在同一团队中工作";
        const id = unique("team-after-restart");
        requireAccepted(await recovered.send("sendText", { text: resumedText }, { commandId: id }));
        const snapshot = await completed(recovered, id);
        expect(snapshot.config.team?.enabled).toBe(true);
        expect(
          snapshot.rows.window.flatMap((row) => (row.kind === "userInput" ? [row.text] : [])),
        ).toEqual([firstText, secondText, tuiText, resumedText]);
      } finally {
        await recovered.close();
      }
    } finally {
      await reader.close();
    }
  });
});

function exitToken(ack: CommandAck): string {
  requireAccepted(ack);
  expect(ack.result).toMatchObject({
    type: "localCommand",
    name: "team",
    output: expect.stringContaining("停止运行中的子代理"),
  });
  if (ack.result?.type !== "localCommand" || !ack.result.teamExitToken) {
    throw new Error("正在运行工作者时，退出团队缺少确认令牌。");
  }
  return ack.result.teamExitToken;
}

it("个人团队退出只接受当前发起连接的确认，并停止真实 OMP 工作者", async () => {
  await withManagedStSessionHost("omp-chat", sdkFixture, async ({ restart }) => {
    const { origin } = await restart({});
    const first = await connectChatST(undefined, origin);
    const peers: ChatSTClient[] = [first];
    const sessions: NativeSession[] = [];
    const openPeer = async (client: ChatSTClient, target: SessionTarget) => {
      const native = await open(client, target);
      sessions.push(native);
      return native;
    };
    try {
      await initializeNative(first.services.zcodeAgentService, first.clientId);
      const prompt = "E2E start a Team worker.";
      const firstText = "普通会话先发送一条消息";
      const { ack, target } = await create(first, ".", firstText);
      const native = await openPeer(first, target);
      const ordinary = await completed(native, ack.commandId);
      expect(ordinary.config.team).toBeUndefined();
      const observer = await connectChatST(undefined, origin);
      peers.push(observer);
      const remote = await openPeer(observer, target);
      const read = observer.services.zcodeAgentService;
      const roster = () => read.listConversationSubagentsV4(target);
      const teamTaskId = unique("team-continuation");
      const taskAck = await native.send(
        "sendText",
        { text: `/team ${prompt}` },
        { commandId: teamTaskId },
      );
      requireAccepted(taskAck);
      expect(taskAck.result).toMatchObject({ type: "inputAccepted", delivery: "startNow" });
      const mainTurn = await completed(native, teamTaskId);
      expect(mainTurn.rows.window).toContainEqual(
        expect.objectContaining({
          kind: "assistantText",
          text: expect.stringContaining("VidaiMock Team worker dispatched."),
        }),
      );
      const workers = await waitUntil("团队工作者开始执行", roster, (items) =>
        items.some(({ status }) => status === "running"),
      );
      expect(workers).toHaveLength(1);
      const { id: agentId } = workers[0]!;
      const worker = { ...target, agentId };
      const childRows = () => read.conversationSubagentRowsRangeV4({ ...worker, limit: 30 });
      const child = await waitUntil("读取真实团队子对话", childRows, (page) =>
        Boolean(
          page?.rows.some(
            (row) =>
              row.kind === "userInput" &&
              row.text.includes("Hold the Team worker open for exit confirmation."),
          ),
        ),
      );
      expect(child?.status).toBe("running");
      const childCommand = await read.sendConversationSubagentTextV4({
        ...worker,
        text: "/team",
        commandId: unique("team-child-denied"),
      });
      requireRejected(childCommand);
      expect(childCommand.reasonCode).toBe("fault.command.unsupportedSlashCommand");

      const teamVersion = await team(remote, true);
      const exit = { text: "/team", teamVersion };
      const commandId = unique("request-team-exit");
      const requestExit = await native.send("sendText", exit, { commandId });
      const token = exitToken(requestExit);
      expect(exitToken(await native.send("sendText", exit, { commandId }))).toBe(token);
      const obsolete = { ...exit, teamExitToken: token };
      requireRejected(await remote.send("sendText", obsolete));
      expect(await team(remote, true)).toBe(teamVersion);
      expect(await roster()).toContainEqual(
        expect.objectContaining({ id: agentId, status: "running" }),
      );

      // 关闭发起连接是取消，不终止工作；同一客户端标识重连也不能批准旧请求。
      await native.close();
      await first.close();
      const reconnected = await connectChatST(first.clientId, origin);
      peers.push(reconnected);
      const resumed = await openPeer(reconnected, target);
      const key = { sessionId: target.sessionId, commandId };
      expect(
        await reconnected.services.zcodeAgentService.queryConversationCommandsV4({
          workspacePath: target.workspacePath,
          workspaceIdentity: target.workspaceIdentity,
          commands: [key],
        }),
      ).toEqual({ results: [{ key, result: requestExit }] });
      requireRejected(await resumed.send("sendText", obsolete));
      expect(await team(remote, true)).toBe(teamVersion);
      expect(await roster()).toContainEqual(
        expect.objectContaining({ id: agentId, status: "running" }),
      );

      const latest = exitToken(await resumed.send("sendText", exit));
      expect(latest).not.toBe(token);
      const approved = { ...exit, teamExitToken: latest };
      const approvalId = unique("confirm-team-exit");
      const exited = await resumed.send("sendText", approved, { commandId: approvalId });
      requireAccepted(exited);
      expect(exited.result).toMatchObject({ type: "localCommand", name: "team" });
      expect(exited.result).not.toHaveProperty("teamExitToken");
      await team(remote, false);
      const stopped = await waitUntil(
        "确认退出停止工作者",
        childRows,
        (page) => page?.status === "cancelled",
        15_000,
      );
      expect(stopped?.rows).not.toContainEqual(
        expect.objectContaining({
          kind: "assistantText",
          text: expect.stringContaining("VidaiMock Team worker completed."),
        }),
      );
      const duplicate = await resumed.send("sendText", approved, { commandId: approvalId });
      requireAccepted(duplicate);
      expect(duplicate.result).toEqual(exited.result);
      requireRejected(await resumed.send("sendText", approved));
      requireRejected(await remote.send("sendText", exit));
      const rows = (await remote.snapshot()).rows.window;
      expect(rows.filter((row) => row.kind === "userInput")).toEqual([
        expect.objectContaining({ text: firstText }),
        expect.objectContaining({ text: prompt, sourceCommandId: teamTaskId }),
      ]);
    } finally {
      try {
        await Promise.all(sessions.map((native) => native.close()));
      } finally {
        await Promise.all(peers.map((client) => client.close()));
      }
    }
  });
});

it("默认日志区分原生历史不可读与上传一致性故障，并关联续写和上传", async () => {
  await withManagedStSessionHost("omp-chat", sdkFixture, async ({ dataRoot, workspace, sdkEnv, restart }) => {
    const { origin } = await restart({}, "offline");
    const client = await connectChatST(undefined, origin);
    let native: NativeSession | undefined;
    try {
      const service = client.services.zcodeAgentService;
      await initializeNative(service, client.clientId);
      expect(await service.listRecentChatSessions()).toEqual([]);

      const title = unique("history-secret");
      const { stdout } = await execute(
        process.execPath,
        ["--no-env-file", sdkFixture, "seed", workspace, title],
        { env: sdkEnv, windowsHide: true, timeout: 30_000 },
      );
      const result = stdout
        .split(/\r?\n/u)
        .findLast((line) => line.startsWith(discussionFixtureResult));
      if (!result) throw new Error("ST SDK 未返回原生历史。");
      const [journal] = JSON.parse(
        result.slice(discussionFixtureResult.length),
      ) as DiscussionJournal[];
      if (!journal) throw new Error("ST SDK 未写入原生历史。");
      const [target] = (await service.listRecentChatSessions()).flatMap(({ sessions }) => sessions);
      expect(target?.title).toBe(title);
      if (!target) throw new Error("ST 未列出原生历史。");
      native = await open(client, target);

      const heldJournal = `${journal.file}.held`;
      const commandId = crypto.randomUUID();
      const message = unique("resume-secret");
      await rename(journal.file, heldJournal);
      try {
        await expect(
          service.subscribeConversationV4({
            workspacePath: target.workspacePath,
            workspaceIdentity: target.workspaceIdentity,
            sessionId: target.sessionId,
          }),
        ).rejects.toThrow(/会话不存在或当前无法访问/u);
        expect(await native.send("sendText", { text: message }, { commandId })).toMatchObject({
          status: "rejected",
          reasonCode: "guard.session.busy",
          message: "无法打开原 OMP 会话，请重新打开历史后重试。",
        });
      } finally {
        await rename(heldJournal, journal.file);
      }

      const sessionsRoot = dirname(dirname(journal.file));
      expect(basename(sessionsRoot)).toBe("sessions");
      expect(sessionsRoot).not.toBe(workspace);
      const heldRoot = `${sessionsRoot}.held`;
      await rename(sessionsRoot, heldRoot);
      try {
        await writeFile(sessionsRoot, "not a directory", { flag: "wx" });
        // SDK 对根枚举失败的公开返回可能是空历史；服务层需要记录真实的读取异常。
        expect(await service.listRecentChatSessions()).toEqual([]);
      } finally {
        await rm(sessionsRoot, { force: true });
        await rename(heldRoot, sessionsRoot);
      }

      const uploadId = unique("upload-secret");
      const fileName = unique("filename-secret");
      const bytes = Buffer.from(unique("attachment-secret"));
      const checksum = `sha256:${"0".repeat(64)}`;
      const terminal = { ...native.workspace, sessionId: target.sessionId, uploadId };
      const upload = {
        ...terminal,
        fileName,
        mime: "text/plain",
        totalBytes: bytes.length,
        totalChunks: 1,
        checksum,
      };
      expect(await service.attachmentBeginV4(upload)).toEqual({
        state: "staging",
        nextChunkIndex: 0,
      });
      await expect(
        service.attachmentBeginV4({ ...upload, fileName: `${fileName}.changed` }),
      ).rejects.toThrow("请求未能完成，请稍后重试。");
      await service.attachmentChunkV4({
        ...terminal,
        chunkIndex: 0,
        dataBase64: bytes.toString("base64"),
      });
      await expect(
        service.attachmentChunkV4({
          ...terminal,
          chunkIndex: 0,
          dataBase64: Buffer.from("different bytes").toString("base64"),
        }),
      ).rejects.toThrow("请求未能完成，请稍后重试。");
      await expect(service.attachmentCommitV4(terminal)).rejects.toThrow("请求未能完成，请稍后重试。");

      const log = await waitUntil(
        "原生历史和上传故障落入默认 warn 日志",
        () => readFile(join(dataRoot, "logs", "warn_omp-chat.log"), "utf8"),
        (text) => text.includes("attachment-checksum-mismatch"),
        5_000,
      );
      const lines = log.split("\n");
      const history = lines.filter((line) => line.includes("OMP chat history unavailable"));
      expect(history).toHaveLength(2);
      expect(history[0]).toMatch(
        /operation: 'open'.*stage: 'resolve-session-file'.*code: 'ENOENT'.*reason: 'not-found'/u,
      );
      expect(history[1]).toMatch(
        /operation: 'resume'.*stage: 'resolve-session-file'.*code: 'ENOENT'.*reason: 'not-found'/u,
      );
      expect(history[1]).toContain(commandId);
      const rootFailures = lines.filter((line) => line.includes("OMP chat history list failed"));
      expect(rootFailures).toHaveLength(1);
      expect(rootFailures[0]).toMatch(
        /operation: 'list'.*stage: 'read-root'.*code: 'ENOTDIR'.*reason: 'not-a-directory'/u,
      );
      const uploads = lines.filter((line) => line.includes("OMP attachment upload failed"));
      expect(uploads).toHaveLength(3);
      expect(uploads[0]).toMatch(/operation: 'begin'.*validate-consistency.*upload-metadata-conflict/u);
      expect(uploads[1]).toMatch(/operation: 'chunk'.*validate-consistency.*chunk-replay-mismatch/u);
      expect(uploads[2]).toMatch(
        /operation: 'commit'.*validate-consistency.*attachment-checksum-mismatch/u,
      );
      const uploadFingerprint = `id-${createHash("sha256").update(uploadId).digest("hex").slice(0, 24)}`;
      for (const line of uploads) expect(line).toContain(`uploadId: '${uploadFingerprint}'`);
      const diagnostics = [...history, ...rootFailures, ...uploads].join("\n");
      expect(diagnostics).toMatch(/\[version:[^\]\r\n]+\]/u);
      for (const secret of [
        journal.file,
        title,
        uploadId,
        fileName,
        message,
        bytes.toString(),
        bytes.toString("base64"),
        checksum,
      ])
        expect(diagnostics).not.toContain(secret);
    } finally {
      try {
        await native?.close();
      } finally {
        await client.close();
      }
    }
  });
});
