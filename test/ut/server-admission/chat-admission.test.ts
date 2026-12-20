import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { IZCodeAgentService } from "@zcode/services";
import type { ConversationTopicWireCandidate } from "@zcode/shared/zcode-protocol-v4";
import { expect, it, vi } from "vitest";
import { ProductionStore } from "../../../packages/server/src/aireq/production-store.js";
import { createDiscussionServices } from "../../../packages/server/src/aireq/discussion-service.js";
import { createWebChatServices } from "../../../packages/server/src/chat/service.js";
import { bindWebChatConnection } from "../../../packages/server/src/native/standalone-connection.js";
import { workspaceRefOf, type WorkspaceRef } from "../../../packages/server/src/native/runtime.js";
import { SkillCatalogueUnavailable } from "../../../packages/server/src/production/omp-errors.js";
import { OmpEngine } from "../../../packages/server/src/production/omp.js";
import type { SdkModules } from "../../../packages/server/src/production/omp-sdk.js";
import { logicalFrames, sha256Ref } from "../server-native/helpers.js";
import { create, expectBusinessError, input, receipt, request, type Command } from "./helpers.js";

const unavailable = expectBusinessError("会话不存在或当前无法访问。");
const client = "chat-owner";
const employeeId = "a00000001";
const capability = "fault.command.capabilityUnsupported";

async function fixture(onTestFinished: (cleanup: () => Promise<void>) => void) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "zcode-admission-")));
  const data = join(root, "data");
  const exchange = join(root, "exchange");
  let store = new ProductionStore("yellow", data, exchange);
  onTestFinished(async () => {
    store.db.close();
    await rm(root, { recursive: true, force: true });
  });
  const chatRoot = join(root, "workspaces");
  const primary = join(chatRoot, "discussion-one");
  const secondary = join(chatRoot, "discussion-two");
  const outside = join(root, "outside");
  await Promise.all([primary, secondary, outside].map((path) => mkdir(path, { recursive: true })));
  const workspace = workspaceRefOf({ workspacePath: primary });
  const history = join(root, "history-one");
  const alternateHistory = join(root, "history-two");
  const catalogueFailures = new Set<string>();
  function open(historyRoot: string) {
    const sdk = {
      getSessionsDir: () => historyRoot,
      createAgentSession() {
        throw new Error("No agent may execute in an admission test");
      },
    } as unknown as SdkModules;
    const engine = new OmpEngine(sdk, store);
    const run = vi.spyOn(engine, "run");
    // Substitute only OMP's skills discovery boundary; the directory resolver and journal ownership are real.
    vi.spyOn(engine, "skills").mockImplementation(async (directory) => {
      if (catalogueFailures.has(directory))
        throw new SkillCatalogueUnavailable(new Error(`local probe failed: ${directory}`));
      return [];
    });
    const production = { engine, store };
    const personal = createWebChatServices(chatRoot, production);
    const discussionServices = createDiscussionServices(primary, production);
    function connect(clientId: string, discussion?: { employeeId: string; directory: string }) {
      const services = discussion ? discussionServices : personal;
      const bound = bindWebChatConnection(services.get(IZCodeAgentService), {
        clientId,
        discussion,
      });
      return {
        bound,
        send: async (at: WorkspaceRef, command: Command) =>
          bound.sendConversationCommandV4(request(at, clientId, command)),
      };
    }
    return { connect, run };
  }
  const initial = open(history);
  return {
    ...initial,
    workspace,
    outside,
    primary,
    secondary,
    catalogueFailures,
    restart({ changeHistory = false } = {}) {
      store.db.close();
      store = new ProductionStore("yellow", data, exchange);
      return open(changeHistory ? alternateHistory : history);
    },
  };
}

it("records precise first-input and capability rejections without reserving the draft, even after restart", async ({
  onTestFinished,
}) => {
  const f = await fixture(onTestFinished);
  const author = f.connect(client);
  const { workspace } = f;
  const sourceId = "attachment-source-draft";
  expect(await author.send(workspace, create("prepare-attachment-source", sourceId))).toMatchObject(
    { status: "accepted" },
  );
  const upload = {
    ...workspace,
    sessionId: sourceId,
    uploadId: "empty-text-file",
    fileName: "notes.txt",
    mime: "text/plain",
    totalBytes: 0,
    totalChunks: 0,
    checksum: sha256Ref(new Uint8Array()),
  };
  await author.bound.attachmentBeginV4(upload);
  const ref = (await author.bound.attachmentCommitV4(upload)).ref;
  const attachment = {
    ref,
    fileName: upload.fileName,
    mime: upload.mime,
    bytes: upload.totalBytes,
  };
  const cases = [
    {
      id: "empty",
      extra: { firstInput: { text: " \t\n" } },
      reasonCode: "fault.command.emptyInput",
      message: "请输入要发送的消息。",
    },
    {
      id: "disabled-skill",
      extra: { firstInput: { text: "/skill:unavailable please" } },
      reasonCode: "fault.command.unsupportedSlashCommand",
      message: "此会话未启用该技能。",
    },
    {
      id: "foreign-file",
      extra: { firstInput: { text: "", attachments: [attachment] } },
      reasonCode: "fault.command.invalidAttachment",
      message: "附件不属于当前原生输入范围或元数据不符。",
    },
    {
      id: "missing-override-selection",
      extra: { config: { modelOverridden: true } },
      reasonCode: capability,
      message: "当前服务暂不支持此操作。",
    },
    {
      id: "unavailable-model",
      extra: {
        config: {
          modelOverridden: true,
          modelSelection: { providerId: "missing-provider", modelId: "missing-model" },
        },
      },
      reasonCode: capability,
      message: "当前服务暂不支持此操作。",
    },
  ];
  const failed = [];
  for (const { id, extra, reasonCode, message } of cases) {
    const command = create(`submit-${id}`, id, extra);
    const decision = await author.send(workspace, command);
    expect(decision).toEqual({
      commandId: command.commandId,
      status: "rejected",
      reasonCode,
      message,
      revisionAtDecision: 0,
    });
    failed.push({ id, command, decision });
  }
  expect(f.run).not.toHaveBeenCalled();
  const restarted = f.restart();
  const renewed = restarted.connect(client);
  for (const { id, command, decision } of failed) {
    const check = receipt(workspace, command);
    await expect(renewed.bound.queryConversationCommandsV4(check.query)).resolves.toEqual(
      check.returns(decision),
    );
    await expect(renewed.send(workspace, command)).resolves.toEqual(decision);
    await expect(
      renewed.bound.subscribeConversationV4({ ...workspace, sessionId: id }),
    ).rejects.toMatchObject(unavailable);
    const corrected = await renewed.send(workspace, create(`draft-${id}`, id));
    expect(corrected).toMatchObject({
      status: "accepted",
      result: { type: "createSession", sessionId: id, workspace },
    });
    await expect(
      renewed.bound.conversationRowsRangeV4({ ...workspace, sessionId: id, limit: 10 }),
    ).resolves.toMatchObject({ rows: [], atRevision: 0 });
  }
  await expect(renewed.bound.attachmentBeginV4(upload)).resolves.toEqual({
    state: "committed",
    ref,
  });
  expect(restarted.run).not.toHaveBeenCalled();
});

it("distinguishes a directory admission failure from a durable, sanitized skills preflight rejection", async ({
  onTestFinished,
}) => {
  const f = await fixture(onTestFinished);
  const conn = f.connect(client);
  const { workspace } = f;
  const invalidDirectory = { workspacePath: f.outside };
  const attempt = create("first-draft", "directory-checked", {
    firstInput: { text: "保存这份草稿" },
  });
  await expect(conn.send(invalidDirectory, attempt)).rejects.toMatchObject({
    code: "fault.chat.invalidDirectory",
  });
  const absent = receipt(invalidDirectory, attempt);
  await expect(conn.bound.queryConversationCommandsV4(absent.query)).resolves.toEqual(
    absent.returns("unknown"),
  );

  f.catalogueFailures.add(f.primary);
  const rejection = await conn.send(workspace, attempt);
  expect(rejection).toEqual({
    commandId: attempt.commandId,
    status: "rejected",
    reasonCode: "fault.omp.skillCatalogueUnavailable",
    message: "无法读取 OMP 技能目录，请稍后重试。",
    revisionAtDecision: 0,
  });
  f.catalogueFailures.clear();
  const restarted = f.restart();
  const renewed = restarted.connect(client);
  const check = receipt(workspace, attempt);
  await expect(renewed.bound.queryConversationCommandsV4(check.query)).resolves.toEqual(
    check.returns(rejection),
  );
  await expect(renewed.send(workspace, attempt)).resolves.toEqual(rejection);
  await expect(
    renewed.bound.subscribeConversationV4({ ...workspace, sessionId: "directory-checked" }),
  ).rejects.toMatchObject(unavailable);
  await expect(
    renewed.send(workspace, create("new-create-after-recovery", "directory-checked")),
  ).resolves.toMatchObject({
    status: "accepted",
    result: { type: "createSession", sessionId: "directory-checked", workspace },
  });
  expect(f.run).not.toHaveBeenCalled();
  expect(restarted.run).not.toHaveBeenCalled();
});

it("keeps free-discussion drafts, subscriptions, and receipts within both the fixed directory and creating identity", async ({
  onTestFinished,
}) => {
  const f = await fixture(onTestFinished);
  const owner = f.connect(client, { employeeId, directory: f.primary });
  const alias = { workspacePath: "." };
  const { workspace } = f;
  const sessionId = "private-discussion";
  const draft = create("prepare-discussion", sessionId);
  const created = await owner.send(alias, draft);
  expect(created).toMatchObject({
    status: "accepted",
    result: { type: "createSession", sessionId, workspace },
  });
  const target = { ...workspace, sessionId };
  const frames: ConversationTopicWireCandidate[] = [];
  const listening = owner.bound.onDynamicConversationFrame(workspace)((frame) =>
    frames.push(frame),
  );
  onTestFinished(() => listening.dispose());
  const sub = await owner.bound.subscribeConversationV4(target);
  const subscription = { ...workspace, subscriptionId: sub.ack.subscriptionId };
  const help = input("discussion-info", sessionId, "/session info");
  const info = await owner.send(workspace, help);
  expect(info).toMatchObject({
    status: "accepted",
    result: { type: "localCommand", name: "session" },
  });

  const inputs = [
    { actor: f.connect("different-client", { employeeId, directory: f.primary }), at: workspace },
    { actor: f.connect(client, { employeeId: "a00000002", directory: f.primary }), at: workspace },
  ];
  for (const { actor, at } of inputs) {
    const duplicate = create("duplicate-from-other-scope", sessionId, {
      firstInput: { text: "不应进入现有会话" },
    });
    await expect(actor.send(at, duplicate)).rejects.toMatchObject(unavailable);
    await expect(actor.send(at, help)).rejects.toMatchObject(unavailable);
    await expect(actor.bound.subscribeConversationV4({ ...at, sessionId })).rejects.toMatchObject(
      unavailable,
    );
    await expect(
      actor.bound.resyncConversationV4({ ...subscription, ...at, base: null }),
    ).rejects.toThrow("fault.subscription.unknownSubscription");
    await expect(
      actor.bound.unsubscribeConversationV4({ ...subscription, ...at }),
    ).rejects.toMatchObject(unavailable);
    for (const command of [duplicate, help, draft]) {
      const check = receipt(at, command);
      await expect(actor.bound.queryConversationCommandsV4(check.query)).resolves.toEqual(
        check.returns("unknown"),
      );
    }
  }
  for (const bad of [
    { workspacePath: f.secondary },
    { ...workspace, workspaceIdentity: "not-this-directory" },
  ]) {
    await expect(owner.send(bad, create("invalid-scope", "never-created"))).rejects.toMatchObject(
      unavailable,
    );
  }
  const wrongDirectory = f.connect(client, { employeeId, directory: f.secondary });
  await expect(wrongDirectory.send(workspace, help)).rejects.toThrow("讨论连接身份无效");
  const historyCreate = create("prepare-via-history", "discussion-history-draft", {
    historyProjectSessionId: sessionId,
  });
  expect(await owner.send(alias, historyCreate)).toMatchObject({
    status: "rejected",
    reasonCode: capability,
  });
  await expect(
    owner.bound.resyncConversationV4({ ...subscription, base: null }),
  ).resolves.toMatchObject({ ack: sub.ack });
  expect(logicalFrames(frames)).toMatchObject([
    {
      subscriptionId: sub.ack.subscriptionId,
      payload: { kind: "snapshot", snapshot: { rows: { totalCount: 0 } } },
    },
    {
      subscriptionId: sub.ack.subscriptionId,
      payload: { kind: "snapshot", snapshot: { rows: { totalCount: 0 } } },
    },
  ]);
  const deleteAttempt = {
    type: "deleteSession",
    sessionId,
    commandId: "delete-discussion",
    baseRevision: 0,
    payload: {},
  } satisfies Command;
  const denied = await owner.send(workspace, deleteAttempt);
  expect(denied).toMatchObject({ status: "rejected", reasonCode: capability });
  for (const [command, decision] of [[deleteAttempt, denied], [help, info]] as const) {
    const recorded = receipt(workspace, command);
    await expect(owner.bound.queryConversationCommandsV4(recorded.query)).resolves.toEqual(
      recorded.returns(decision),
    );
  }
  expect(f.run).not.toHaveBeenCalled();
});

it("does not disclose persisted session state or its receipts under a different native history owner", async ({
  onTestFinished,
}) => {
  const f = await fixture(onTestFinished);
  const sessionId = "history-profile-session";
  const target = { ...f.workspace, sessionId };
  const original = f.connect(client);
  const draft = create("create-in-original-history", sessionId);
  expect(await original.send(f.workspace, draft)).toMatchObject({ status: "accepted" });
  const info = input("info-in-original-history", sessionId, "/session info");
  const originalDecision = await original.send(f.workspace, info);
  expect(originalDecision).toMatchObject({ status: "accepted" });
  const initial = await original.bound.conversationRowsRangeV4({ ...target, limit: 10 });

  const foreign = f.restart({ changeHistory: true }).connect(client);
  const duplicate = create("create-in-alternate-history", sessionId);
  await expect(foreign.send(f.workspace, duplicate)).rejects.toMatchObject(unavailable);
  await expect(
    foreign.bound.conversationRowsRangeV4({ ...target, limit: 10 }),
  ).rejects.toMatchObject(unavailable);
  const lookup = receipt(f.workspace, info);
  await expect(foreign.bound.queryConversationCommandsV4(lookup.query)).resolves.toEqual(
    lookup.returns("unknown"),
  );

  const recovered = f.restart().connect(client);
  await expect(recovered.bound.conversationRowsRangeV4({ ...target, limit: 10 })).resolves.toEqual(
    initial,
  );
  await expect(recovered.bound.queryConversationCommandsV4(lookup.query)).resolves.toEqual(
    lookup.returns(originalDecision),
  );
  const denied = receipt(f.workspace, duplicate);
  await expect(recovered.bound.queryConversationCommandsV4(denied.query)).resolves.toEqual(
    denied.returns("unknown"),
  );
});
