// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, expect, it, vi } from "bun:test";
import type { CommandAck } from "@zcode/shared/zcode-protocol-v4";
import type { AgentConnection } from "../../../packages/web/src/chat/useAgentConnection.js";
import { useChatInput } from "../../../packages/web/src/chat/useChatInput.js";
import { ackFor, makeFakeConnection, type SendRequestLike } from "../ui-chat/support.js";
import { actCall, deferred, flush, renderHook } from "../web/harness.js";

const target = { workspacePath: "/project", workspaceIdentity: "project:one", sessionId: "sess-1" };
let unmount: (() => void) | undefined;

function mount(connection: AgentConnection) {
  const activity = vi.fn();
  const view = renderHook(
    (current: AgentConnection | null) => useChatInput("client-1", current, activity),
    connection as AgentConnection | null,
  );
  unmount = view.unmount;
  return { view, activity };
}

function start(
  view: ReturnType<typeof mount>["view"],
  ...args: Parameters<typeof view.result.send>
) {
  let done!: Promise<void>;
  act(() => {
    done = view.result.send(...args);
  });
  return done;
}

function onlyRequest(fake: ReturnType<typeof makeFakeConnection>) {
  const request = fake.send.mock.lastCall?.[0];
  if (!request) throw new Error("No command sent");
  return request;
}

function queryResult(request: SendRequestLike, patch: Partial<CommandAck>) {
  const { commandId, sessionId } = request.envelope;
  return { results: [{ key: { commandId, sessionId }, result: ackFor(request, patch) }] };
}

beforeEach(() => vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true));
afterEach(() => {
  unmount?.();
  unmount = undefined;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  localStorage.clear();
});

it("首发接纳但没有会话身份时保留草稿；核对到服务端的规范会话后才打开", async () => {
  const fake = makeFakeConnection();
  const { view, activity } = mount(fake.connection);
  await actCall(() => view.result.send("请核对发布范围"));
  const request = onlyRequest(fake);
  expect(request).toMatchObject({
    workspacePath: ".",
    envelope: {
      type: "createSession",
      sessionId: null,
      payload: {
        firstInput: { text: "请核对发布范围" },
      },
    },
  });
  expect(view.result.target).toBeNull();
  expect(view.result.draft).toMatchObject({ text: "请核对发布范围", receipt: "unknown" });
  expect(activity).not.toHaveBeenCalled();

  fake.query.mockResolvedValueOnce(
    queryResult(request, {
      status: "duplicate",
      result: { type: "createSession", sessionId: target.sessionId, workspace: target },
    }),
  );
  act(() => view.result.checkReceipt());
  await flush();
  expect(fake.send).toHaveBeenCalledTimes(1);
  expect(view.result.target).toEqual(target);
  expect(view.result.draft).toEqual({ text: "" });
  expect(view.result.promptHistory).toEqual(["请核对发布范围"]);
  expect(activity).toHaveBeenCalledOnce();
});

it("首发回执迟到时只结算原草稿，不抢回已切换的讨论", async () => {
  const receipt = deferred<CommandAck>();
  const requestSent = makeFakeConnection({ send: () => receipt.promise });
  const { view } = mount(requestSent.connection);
  act(() => view.result.setText("为新讨论保留已发送的首条消息"));
  const done = start(view, view.result.draft.text);
  const request = onlyRequest(requestSent);
  expect(request.envelope).toMatchObject({
    type: "createSession",
    sessionId: null,
    payload: { firstInput: { text: "为新讨论保留已发送的首条消息" } },
  });

  act(() => view.result.select(target));
  const file = new File(["new notes"], "release.txt", { type: "text/plain" });
  act(() => {
    view.result.setText("另一讨论未发送的内容");
    view.result.setFiles(() => [file]);
  });
  const created = { ...target, sessionId: "sess-created" };
  await actCall(async () => {
    receipt.resolve(
      ackFor(request, {
        result: { type: "createSession", sessionId: created.sessionId, workspace: target },
      }),
    );
    await done;
  });

  expect(view.result.target).toEqual(target);
  expect(view.result.draft).toMatchObject({ text: "另一讨论未发送的内容", files: [file] });
  expect(view.result.promptHistory).toEqual([]);
  act(() => view.result.select(created));
  expect(view.result.promptHistory).toEqual(["为新讨论保留已发送的首条消息"]);
  expect(requestSent.send).toHaveBeenCalledTimes(1);
});

it.each(["/team", "/session", "/rename 新标题", "/skill: 参数"])(
  "首次讨论附带文件时，拒绝 %s 不建会话、不上传且保留草稿",
  async (text) => {
    const begin = vi.fn<AgentConnection["agent"]["attachmentBeginV4"]>();
    const fake = makeFakeConnection({ attachments: { attachmentBeginV4: begin } });
    const { view, activity } = mount(fake.connection);
    const file = new File(["notes"], "release.txt", { type: "text/plain" });
    act(() => {
      view.result.setText(text);
      view.result.setFiles(() => [file]);
    });
    await actCall(() => view.result.send(text));

    expect(fake.send).not.toHaveBeenCalled();
    expect(begin).not.toHaveBeenCalled();
    expect(activity).not.toHaveBeenCalled();
    expect(view.result.target).toBeNull();
    expect(view.result.draft).toMatchObject({
      text,
      files: [file],
      error: "此命令或技能不可用。斜杠命令仅支持 /skill:<名称> [参数]。",
    });
  },
);

it("浏览器拒绝持久化历史时，已接纳的消息仍清稿并能从当前页面历史召回", async () => {
  const fake = makeFakeConnection();
  const { view } = mount(fake.connection);
  act(() => view.result.select(target));
  await actCall(() => view.result.send("已保存的第一条"));
  const storage = window.localStorage;
  const blocked = vi.spyOn(window, "localStorage", "get").mockImplementation(() => {
    throw new DOMException("Storage disabled", "SecurityError");
  });
  await actCall(() => view.result.send("仅在当前网页的第二条"));
  await actCall(() => view.result.send("仅在当前网页的第三条"));
  blocked.mockRestore();
  expect(view.result.promptHistory).toEqual([
    "已保存的第一条",
    "仅在当前网页的第二条",
    "仅在当前网页的第三条",
  ]);
  expect(Object.values(storage).join("")).not.toContain("仅在当前网页");
  expect(view.result.draft.text).toBe("");
  expect(view.result.draft.receipt).toBeUndefined();
});

it("退回的原文只放回一次；随后丢失的旧回执不再把草稿标为待核对", async () => {
  const receipt = deferred<CommandAck>();
  const fake = makeFakeConnection({ send: () => receipt.promise });
  const { view } = mount(fake.connection);
  act(() => view.result.select(target));
  const text = "延后执行这项变更";
  const done = start(view, text);
  const { commandId } = onlyRequest(fake).envelope;
  expect(
    await actCall(() =>
      view.result.restoreReturnedInputs([{ sourceCommandId: commandId, text, attachments: [] }]),
    ),
  ).toBe(true);
  await actCall(async () => {
    receipt.reject(new Error("socket closed"));
    await done;
  });
  expect(view.result.draft.text).toBe(text);
  expect(view.result.draft.receipt).toBeUndefined();
  act(() => view.result.checkReceipt());
  expect(fake.query).not.toHaveBeenCalled();
});

it.each(["accepted", "disconnected"] as const)(
  "两条重连核对交错时，废弃连接的 %s 回执不能抹掉最新的核对状态",
  async (stale) => {
    const fake = makeFakeConnection({
      send: async () => {
        throw new Error("socket closed");
      },
    });
    const { view } = mount(fake.connection);
    act(() => view.result.select(target));
    await actCall(() => view.result.send("保留未确认的变更"));
    const request = onlyRequest(fake);
    const former = deferred<unknown>();
    const latest = deferred<unknown>();
    const firstRetry = makeFakeConnection({ query: () => former.promise });
    const secondRetry = makeFakeConnection({ query: () => latest.promise });
    view.rerender(firstRetry.connection);
    view.rerender(secondRetry.connection);
    await actCall(async () => {
      if (stale === "accepted") former.resolve(queryResult(request, { status: "accepted" }));
      else former.reject(new Error("旧链路中断"));
    });
    expect(view.result.draft).toMatchObject({ text: "保留未确认的变更", receipt: "checking" });
    await actCall(async () => latest.resolve(queryResult(request, { status: "rejected" })));
    expect(view.result.draft).toMatchObject({
      text: "保留未确认的变更",
      error: "消息未发送，请重试。",
    });
    expect(view.result.draft.receipt).toBeUndefined();
    expect(secondRetry.send).not.toHaveBeenCalled();
  },
);

it("带附件的发送断线时不释放文件，核对为拒收后才释放原上传并保留本地草稿", async () => {
  type Agent = AgentConnection["agent"];
  const begin = vi.fn<Agent["attachmentBeginV4"]>(async () => ({
    state: "staging",
    nextChunkIndex: 0,
  }));
  const abort = vi.fn<Agent["attachmentAbortV4"]>(async () => {});
  const receipt = deferred<unknown>();
  const fake = makeFakeConnection({
    attachments: {
      attachmentBeginV4: begin,
      attachmentChunkV4: async ({ chunkIndex }) => ({ nextChunkIndex: chunkIndex + 1 }),
      attachmentCommitV4: async () => ({ ref: "committed-release-notes" }),
      attachmentAbortV4: abort,
    },
    send: async () => {
      throw new Error("socket closed");
    },
    query: () => receipt.promise,
  });
  const { view } = mount(fake.connection);
  const file = uploadableNotes();
  act(() => view.result.select(target));
  act(() => view.result.setFiles(() => [file]));
  await actCall(() => view.result.send("请检查发布附件"));
  const request = onlyRequest(fake);
  expect(request.envelope.payload).toMatchObject({
    attachments: [{ ref: "committed-release-notes", fileName: "release.txt" }],
  });
  expect(view.result.draft).toMatchObject({
    text: "请检查发布附件",
    files: [file],
    receipt: "unknown",
  });
  expect(abort).not.toHaveBeenCalled();

  act(() => view.result.checkReceipt());
  await actCall(async () => receipt.resolve(queryResult(request, { status: "rejected" })));

  expect(abort).toHaveBeenCalledExactlyOnceWith({
    ...target,
    uploadId: begin.mock.lastCall?.[0].uploadId,
  });
  expect(view.result.draft).toMatchObject({
    text: "请检查发布附件",
    files: [file],
    error: "消息未发送，请重试。",
  });
  expect(view.result.draft.receipt).toBeUndefined();
  expect(fake.send).toHaveBeenCalledTimes(1);
});

function uploadableNotes(): File {
  const file = new File(["notes"], "release.txt", { type: "text/plain" });
  if (!file.arrayBuffer) {
    Object.defineProperty(file, "arrayBuffer", {
      value: () => {
        const { promise, resolve, reject } = deferred<ArrayBuffer>();
        const reader = new FileReader();
        reader.onload = () => {
          if (reader.result instanceof ArrayBuffer) resolve(reader.result);
          else reject(new Error("FileReader did not return bytes"));
        };
        reader.onerror = () => reject(reader.error);
        reader.readAsArrayBuffer(file);
        return promise;
      },
    });
  }
  return file;
}

it.each(["before", "after"] as const)(
  "上传失败后保留草稿；释放失败时按同一客户端重接（%s），再发送才重新上传",
  async (reconnect) => {
    type Agent = AgentConnection["agent"];
    const failedRelease = deferred<void>();
    const oldAbort = vi.fn<Agent["attachmentAbortV4"]>(() => failedRelease.promise);
    const latestAbort = vi.fn<Agent["attachmentAbortV4"]>(async () => {});
    const originalBegin = vi.fn<Agent["attachmentBeginV4"]>(async () => {
      throw new Error("上传时连接中断");
    });
    const first = makeFakeConnection({
      attachments: { attachmentBeginV4: originalBegin, attachmentAbortV4: oldAbort },
    });
    const latestBegin = vi.fn<Agent["attachmentBeginV4"]>(async () => ({
      state: "staging",
      nextChunkIndex: 0,
    }));
    const latestChunk = vi.fn<Agent["attachmentChunkV4"]>(async ({ chunkIndex }) => ({
      nextChunkIndex: chunkIndex + 1,
    }));
    const latestCommit = vi.fn<Agent["attachmentCommitV4"]>(async ({ uploadId }) => ({
      ref: uploadId,
    }));
    const second = makeFakeConnection({
      attachments: {
        attachmentBeginV4: latestBegin,
        attachmentChunkV4: latestChunk,
        attachmentCommitV4: latestCommit,
        attachmentAbortV4: latestAbort,
      },
    });
    const { view, activity } = mount(first.connection);
    const file = uploadableNotes();
    act(() => view.result.select(target));
    act(() => view.result.setFiles(() => [file]));
    await actCall(() => view.result.send("请检查发布附件"));
    expect(view.result.draft).toMatchObject({
      text: "请检查发布附件",
      files: [file],
      error: "上传时连接中断",
    });
    expect(view.result.draft.receipt).toBeUndefined();
    expect(first.send).not.toHaveBeenCalled();
    expect(activity).not.toHaveBeenCalled();

    const uploadId = originalBegin.mock.lastCall?.[0].uploadId;
    expect(oldAbort).toHaveBeenCalledExactlyOnceWith({
      workspacePath: target.workspacePath,
      workspaceIdentity: target.workspaceIdentity,
      sessionId: target.sessionId,
      uploadId,
    });
    if (reconnect === "before") view.rerender(second.connection);
    await actCall(async () => failedRelease.reject(new Error("原连接无法释放")));
    if (reconnect === "after") {
      const differentClient = makeFakeConnection({
        clientId: "different-client",
        attachments: { attachmentAbortV4: latestAbort },
      });
      view.rerender(differentClient.connection);
      await flush();
      expect(latestAbort).not.toHaveBeenCalled();
      view.rerender(second.connection);
    }
    await flush();
    expect(latestAbort).toHaveBeenCalledExactlyOnceWith({
      workspacePath: target.workspacePath,
      workspaceIdentity: target.workspaceIdentity,
      sessionId: target.sessionId,
      uploadId,
    });
    expect(second.send).not.toHaveBeenCalled();
    await actCall(() => view.result.send(view.result.draft.text));
    const newUploadId = latestBegin.mock.lastCall?.[0].uploadId;
    expect(newUploadId).toBeDefined();
    expect(newUploadId).not.toBe(uploadId);
    expect(latestChunk.mock.lastCall?.[0]).toMatchObject({
      uploadId: newUploadId,
      dataBase64: "bm90ZXM=",
    });
    expect(onlyRequest(second).envelope.payload).toMatchObject({
      text: "请检查发布附件",
      attachments: [{ ref: newUploadId, fileName: "release.txt", mime: "text/plain", bytes: 5 }],
    });
    expect(view.result.draft.text).toBe("");
    expect(view.result.draft.files).toBeUndefined();
    expect(view.result.draft.error).toBeUndefined();
    expect(activity).toHaveBeenCalledOnce();
  },
);

it("附件首发的建会话错误没有详情时仍保留档位和本地文件供重试", async () => {
  const fake = makeFakeConnection({
    send: async (request) => ackFor(request, { status: "rejected" }),
  });
  const { view } = mount(fake.connection);
  const file = { ref: "returned-file", fileName: "notes.txt", mime: "text/plain", bytes: 3 };
  act(() => {
    view.result.setDraftRoleModels({ smol: "p/fast:low" });
    view.result.setFiles(() => [file]);
    view.result.setText("核对附件");
  });
  await actCall(() => view.result.send("核对附件"));
  expect(onlyRequest(fake).envelope).toMatchObject({
    type: "createSession",
    payload: {
      config: { roleModels: { smol: "p/fast:low" } },
    },
  });
  expect(view.result.target).toBeNull();
  expect(view.result.draft).toMatchObject({
    text: "核对附件",
    files: [file],
    error: "无法创建附件会话。",
  });
  expect(view.result.draft.receipt).toBeUndefined();
});
