// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "bun:test";
import type { ZCodeAgentSessionTarget } from "@zcode/client/aireq";
import type { AttachmentRef, CommandAck } from "@zcode/shared/zcode-protocol-v4";
import {
  conversationCommand,
  submitConversationCommand,
  useChatInput,
} from "../../../packages/web/src/chat/useChatInput.js";
import type { AgentConnection } from "../../../packages/web/src/chat/useAgentConnection.js";
import { actCall, deferred, flush, renderHook } from "./harness.js";

type ChatInputView = ReturnType<typeof useChatInput>;

const targetA: ZCodeAgentSessionTarget = {
  workspacePath: "/proj-a",
  workspaceIdentity: "proj:a",
  sessionId: "sess-a",
};
const targetB: ZCodeAgentSessionTarget = {
  workspacePath: "/proj-b",
  workspaceIdentity: "proj:b",
  sessionId: "sess-b",
};

type SendRequest = {
  workspacePath: string;
  workspaceIdentity?: string;
  envelope: {
    commandId: string;
    clientId: string;
    sessionId: string | null;
    type: string;
    payload: Record<string, unknown>;
    baseRevision?: number;
  };
};

function ackFor(request: SendRequest, patch: Partial<CommandAck> = {}): CommandAck {
  return {
    commandId: request.envelope.commandId,
    status: "accepted",
    revisionAtDecision: 7,
    ...patch,
  } as CommandAck;
}

function attachmentRef(name: string): AttachmentRef {
  return { ref: `ref-${name}`, fileName: `${name}.txt`, mime: "text/plain", bytes: 3 };
}

interface FakeAgent {
  send: ReturnType<typeof vi.fn<(request: SendRequest) => Promise<CommandAck>>>;
  query: ReturnType<typeof vi.fn<(params: Record<string, unknown>) => Promise<unknown>>>;
}

function fakeConnection(
  send: FakeAgent["send"],
  query?: FakeAgent["query"],
  clientId = "client-1",
): AgentConnection {
  return {
    agent: {
      sendConversationCommandV4: send,
      queryConversationCommandsV4: query ?? vi.fn(async () => ({ results: [] })),
    },
    clientId,
  } as unknown as AgentConnection;
}

function mount(
  connection: AgentConnection | null,
  options: { onActivity?: () => void; clientId?: string } = {},
) {
  const onActivity = options.onActivity ?? vi.fn();
  const view = renderHook(
    (p: { connection: AgentConnection | null }) =>
      useChatInput(options.clientId ?? "client-1", p.connection, onActivity),
    { connection },
  );
  return { view, onActivity };
}

async function select(
  view: ReturnType<typeof mount>["view"],
  target: ZCodeAgentSessionTarget | null,
) {
  await actCall(async () => view.latest().select(target));
}

function startSend(
  view: ReturnType<typeof mount>["view"],
  text: string,
  options?: Parameters<ChatInputView["send"]>[1],
): Promise<void> {
  // 长时间在途的发送不能关在 act 回调里等待，否则其同步状态更新无法提交。
  let promise!: Promise<void>;
  act(() => {
    promise = view.latest().send(text, options);
  });
  return promise;
}

async function sendText(
  view: ReturnType<typeof mount>["view"],
  text: string,
  options?: Parameters<ChatInputView["send"]>[1],
) {
  await actCall(async () => {
    await view.latest().send(text, options);
  });
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  localStorage.clear();
  vi.restoreAllMocks();
});

describe("conversationCommand", () => {
  it("组装信封：新命令 ID、连接客户端、时间与工作区，baseRevision 仅在显式传入时出现", () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_800_000_000_000);
    const connection = fakeConnection(
      vi.fn(async () => {
        throw new Error("unused");
      }),
    );
    const workspace = { workspacePath: "/p", workspaceIdentity: "p:1" };

    const withRevision = conversationCommand(
      connection,
      workspace,
      "sess",
      "sendText",
      { text: "hi" },
      0,
    );
    expect(withRevision).toMatchObject({
      workspacePath: "/p",
      workspaceIdentity: "p:1",
      envelope: {
        clientId: "client-1",
        issuedAt: 1_800_000_000_000,
        sessionId: "sess",
        type: "sendText",
        payload: { text: "hi" },
        baseRevision: 0,
      },
    });
    expect(withRevision.envelope.commandId).toMatch(/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i);

    const without = conversationCommand(connection, workspace, null, "createSession", {});
    expect("baseRevision" in without.envelope).toBe(false);
    expect(without.envelope.commandId).not.toBe(withRevision.envelope.commandId);
    expect(without.envelope.sessionId).toBeNull();
  });
});

describe("submitConversationCommand", () => {
  it("返回解析后的回执并剥离 Web 不消费的字段", async () => {
    const request = conversationCommand(
      fakeConnection(
        vi.fn(async () => {
          throw new Error("unused");
        }),
      ),
      { workspacePath: "/p" },
      "sess",
      "sendText",
      { text: "hi" },
    );
    const send = vi.fn(async () => ({
      ...ackFor(request as unknown as SendRequest),
      memoryEnabled: true,
    }));
    const connection = fakeConnection(send as unknown as FakeAgent["send"]);

    const ack = await submitConversationCommand(connection, request);
    expect(ack.commandId).toBe(request.envelope.commandId);
    expect("memoryEnabled" in ack).toBe(false);
  });

  it("回执命令 ID 不匹配时抛错，结构非法时由模式校验拒绝，代理拒绝原样传播", async () => {
    const connection = fakeConnection(
      vi.fn(async () => {
        throw new Error("unused");
      }),
    );
    const request = conversationCommand(connection, { workspacePath: "/p" }, "s", "sendText", {});

    const mismatched = fakeConnection(
      vi.fn(
        async () =>
          ({ commandId: "other", status: "accepted", revisionAtDecision: 1 }) as CommandAck,
      ),
    );
    await expect(submitConversationCommand(mismatched, request)).rejects.toThrow(
      "Command receipt mismatch",
    );

    const malformed = fakeConnection(
      vi.fn(async () => ({ status: "accepted" }) as unknown as CommandAck),
    );
    await expect(submitConversationCommand(malformed, request)).rejects.toThrow();
    await expect(submitConversationCommand(malformed, request)).rejects.not.toThrow(
      "Command receipt mismatch",
    );

    const failing = fakeConnection(
      vi.fn(async () => {
        throw new Error("rpc down");
      }),
    );
    await expect(submitConversationCommand(failing, request)).rejects.toThrow("rpc down");
  });

  it("回执超时按查询时限拒绝", async () => {
    vi.useFakeTimers();
    const connection = fakeConnection(vi.fn(() => new Promise<CommandAck>(() => undefined)));
    const request = conversationCommand(connection, { workspacePath: "/p" }, "s", "sendText", {});
    const pending = submitConversationCommand(connection, request);
    const assertion = expect(pending).rejects.toThrow("Command receipt timed out");
    await vi.advanceTimersByTimeAsync(10_000);
    await assertion;
  });
});

describe("useChatInput 草稿隔离", () => {
  it("每个目标独立保存文本，切换不串草稿；新建草稿与目标草稿分离", async () => {
    const { view } = mount(
      fakeConnection(
        vi.fn(async () => {
          throw new Error("unused");
        }),
      ),
    );
    await actCall(async () => view.latest().setText("new-draft"));
    await select(view, targetA);
    expect(view.latest().draft.text).toBe("");
    await actCall(async () => view.latest().setText("draft-a"));
    await select(view, targetB);
    expect(view.latest().draft.text).toBe("");
    await actCall(async () => view.latest().setText("draft-b"));
    await select(view, targetA);
    expect(view.latest().draft.text).toBe("draft-a");
    await select(view, null);
    expect(view.latest().draft.text).toBe("");
    view.unmount();
  });

  it("新建自由讨论清草稿与临时模型选择", async () => {
    const { view } = mount(
      fakeConnection(
        vi.fn(async () => {
          throw new Error("unused");
        }),
      ),
    );
    await actCall(async () => {
      view.latest().setDraftModel({ providerId: "p", modelId: "m" });
      view.latest().setText("secret draft");
    });
    await select(view, targetA);
    await select(view, null);
    expect(view.latest().draft.text).toBe("");
    expect(view.latest().draftModel).toBeNull();
    view.unmount();
  });

  it("附件上限与单文件上限拒绝时保留原附件并报错", async () => {
    const { view } = mount(
      fakeConnection(
        vi.fn(async () => {
          throw new Error("unused");
        }),
      ),
    );
    const valid = new File(["x"], "x.txt", { type: "text/plain" });
    await actCall(async () => view.latest().setFiles(() => [valid]));
    expect(view.latest().draft.files).toEqual([valid]);
    expect(view.latest().draft.error).toBeUndefined();

    await actCall(async () =>
      view
        .latest()
        .setFiles((files) => [
          ...files,
          ...Array.from({ length: 8 }, (_, i) => new File([String(i)], `f${i}.txt`)),
        ]),
    );
    expect(view.latest().draft.files).toEqual([valid]);
    expect(view.latest().draft.error).toBe("最多添加 8 个附件。");

    const huge = new File([new Uint8Array(20 * 1024 * 1024 + 1)], "huge.bin");
    await actCall(async () => view.latest().setFiles(() => [huge]));
    expect(view.latest().draft.files).toEqual([valid]);
    expect(view.latest().draft.error).toBe("单个附件不能超过 20 MiB。");

    await actCall(async () => view.latest().setFiles(() => [attachmentRef("ok")]));
    expect(view.latest().draft.error).toBeUndefined();
    expect(view.latest().draft.files).toEqual([attachmentRef("ok")]);
    view.unmount();
  });
});

describe("useChatInput 发送主路径", () => {
  it("排空明确拒绝后保留草稿并允许手动重发", async () => {
    const send = vi.fn(async (request: SendRequest) => ackFor(request));
    send.mockRejectedValueOnce(Object.assign(new Error("排空中"), { code: "INSTANCE_DRAINING" }));
    const { view } = mount(fakeConnection(send));
    await select(view, targetA);
    await sendText(view, "保留正文");
    expect(view.latest().draft).toMatchObject({ text: "保留正文", error: "排空中" });
    expect(view.latest().draft.receipt).toBeUndefined();
    await sendText(view, "保留正文");
    expect(view.latest().draft.text).toBe("");
    expect(send).toHaveBeenCalledTimes(2);
    view.unmount();
  });

  it("接纳后释放本批次全部上传句柄，不按相同引用去重", async () => {
    const send = vi.fn(async (request: SendRequest) => ackFor(request));
    const connection = fakeConnection(send);
    const released: string[] = [];
    const uploaded: string[] = [];
    Object.assign(connection.agent, {
      attachmentBeginV4: async ({ uploadId }: { uploadId: string }) => {
        uploaded.push(uploadId);
        return { state: "committed", ref: "ref-shared" };
      },
      attachmentAbortV4: async ({ uploadId }: { uploadId: string }) => {
        released.push(uploadId);
      },
    });
    const { view } = mount(connection);
    await select(view, targetA);
    await actCall(() => view.latest().setFiles(() => [
      new File(["abc"], "a.txt"), new File(["abc"], "b.txt"),
    ]));
    await sendText(view, "双附件");
    expect(view.latest().draft.text).toBe("");
    expect(new Set(uploaded).size).toBe(2);
    expect(released).toEqual(uploaded);
    view.unmount();
  });

  it("既有会话发送成功后清空已提交文本与附件、记录活动并留下提示历史", async () => {
    const send = vi.fn(async (request: SendRequest) => ackFor(request));
    const { view, onActivity } = mount(fakeConnection(send));
    await select(view, targetA);
    const ref = attachmentRef("a");
    await actCall(async () => {
      view.latest().setText("hello");
      view.latest().setFiles(() => [ref]);
    });

    await sendText(view, "hello");

    expect(send).toHaveBeenCalledTimes(1);
    const request = send.mock.calls[0]![0];
    expect(request.envelope.type).toBe("sendText");
    expect(request.envelope.sessionId).toBe("sess-a");
    expect(request.envelope.payload).toMatchObject({ text: "hello", attachments: [ref] });
    expect(view.latest().draft.text).toBe("");
    expect(view.latest().draft.files).toBeUndefined();
    expect(view.latest().draft.receipt).toBeUndefined();
    expect(onActivity).toHaveBeenCalledTimes(1);
    expect(view.latest().promptHistory).toContain("hello");
    view.unmount();
  });

  it("发送期间的新编辑不被成功回执覆盖，新附件保留而原附件消费", async () => {
    const gate = deferred<CommandAck>();
    const submittedRef = attachmentRef("submitted");
    const send = vi.fn((_request: SendRequest) => gate.promise);
    const { view } = mount(fakeConnection(send));
    await select(view, targetA);
    await actCall(async () => {
      view.latest().setText("original");
      view.latest().setFiles(() => [submittedRef]);
    });

    const pendingSend = startSend(view, "original");
    await flush();
    expect(view.latest().draft.receipt).toBe("sending");

    const lateRef = attachmentRef("late");
    await actCall(async () => {
      view.latest().setText("original + more");
      view.latest().setFiles((files) => [...files, lateRef]);
    });
    const request = send.mock.calls[0]![0];
    await actCall(async () => gate.resolve(ackFor(request)));
    await pendingSend;

    expect(view.latest().draft.text).toBe("original + more");
    expect(view.latest().draft.files).toEqual([lateRef]);
    expect(view.latest().draft.receipt).toBeUndefined();
    view.unmount();
  });

  it("同一轮交互重复提交时，即使界面还未显示待回执也只发送一次", async () => {
    const gate = deferred<void>();
    const send = vi.fn(async (request: SendRequest) => {
      await gate.promise;
      return ackFor(request);
    });
    const { view } = mount(fakeConnection(send));
    try {
      await select(view, targetA);
      await actCall(() => view.latest().setText("发布前先备份"));
      let attempts!: Promise<void>[];
      act(() => {
        const submit = view.latest().send;
        attempts = [submit("发布前先备份"), submit("发布前先备份")];
      });
      // 界面已显示待回执时，也继续阻止再次发送。
      const attemptedWhileWaiting = view.latest().draft.receipt;
      act(() => {
        attempts.push(view.latest().send("发布前先备份"));
      });
      await actCall(async () => {
        gate.resolve();
        await Promise.all(attempts);
      });

      expect(attemptedWhileWaiting).toBe("sending");
      expect(send).toHaveBeenCalledTimes(1);
      expect(view.latest().draft.text).toBe("");
    } finally {
      view.unmount();
    }
  });

  it("空文本且无附件不发送；无连接不发送；只有附件时仍可发送", async () => {
    const send = vi.fn(async (request: SendRequest) => ackFor(request));
    const { view } = mount(fakeConnection(send));
    await select(view, targetA);
    await sendText(view, "   ");
    expect(send).not.toHaveBeenCalled();

    const ref = attachmentRef("only");
    await actCall(async () => view.latest().setFiles(() => [ref]));
    await sendText(view, "  ");
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0]![0].envelope.payload).toMatchObject({ attachments: [ref] });
    view.unmount();

    const offline = mount(null);
    await select(offline.view, targetA);
    await actCall(async () => offline.view.latest().setText("x"));
    await sendText(offline.view, "x");
    expect(send).toHaveBeenCalledTimes(1);
    offline.view.unmount();
  });

  it("被拒绝时保留草稿并展示回执消息，不触发活动回调", async () => {
    const send = vi.fn(async (request: SendRequest) =>
      ackFor(request, { status: "rejected", message: "证据不足", reasonCode: "guard.denied" }),
    );
    const { view, onActivity } = mount(fakeConnection(send));
    await select(view, targetA);
    await actCall(async () => view.latest().setText("keep me"));

    await sendText(view, "keep me");

    expect(view.latest().draft.text).toBe("keep me");
    expect(view.latest().draft.error).toBe("证据不足");
    expect(view.latest().draft.receipt).toBeUndefined();
    expect(onActivity).not.toHaveBeenCalled();
    view.unmount();
  });

  it("网络异常进入待核对状态，目录类错误直接作为草稿错误展示", async () => {
    const send = vi.fn(async (request: SendRequest) => {
      void request;
      throw new Error("socket lost");
    });
    const { view } = mount(fakeConnection(send));
    await select(view, targetA);
    await actCall(async () => view.latest().setText("maybe sent"));
    await sendText(view, "maybe sent");
    expect(view.latest().draft.receipt).toBe("unknown");
    expect(view.latest().draft.text).toBe("maybe sent");
    view.unmount();

    const directoryError = Object.assign(new Error("目录不存在"), {
      code: "fault.chat.invalidDirectory",
    });
    const sendBadDir = vi.fn(async () => {
      throw directoryError;
    });
    const second = mount(fakeConnection(sendBadDir));
    await select(second.view, targetA);
    await actCall(async () => second.view.latest().setText("x"));
    await sendText(second.view, "x");
    expect(second.view.latest().draft.error).toBe("目录不存在");
    expect(second.view.latest().draft.receipt).toBeUndefined();
    second.view.unmount();
  });
});

describe("useChatInput 回执核对与退回输入", () => {
  it("退回八个附件与本地两个合并，逐个移除到限额后才可再次发送", async () => {
    const send = vi.fn(async (request: SendRequest) => ackFor(request));
    const { view } = mount(fakeConnection(send));
    await select(view, targetA);
    const refs = Array.from({ length: 10 }, (_, i) => attachmentRef(String(i)));
    await actCall(() => view.latest().setFiles(() => refs.slice(8)));
    await actCall(() => {
      view.latest().restoreReturnedInputs([
        { sourceCommandId: "cmd", text: "退回", attachments: refs.slice(0, 8) },
      ]);
    });
    await actCall(() => view.latest().setFiles((files) => files.slice(1)));
    expect(view.latest().draft.files).toEqual(refs.slice(1));
    await sendText(view, "退回");
    expect(send).not.toHaveBeenCalled();
    await actCall(() => view.latest().setFiles((files) => files.slice(1)));
    await sendText(view, "退回");
    expect(send.mock.calls[0]![0].envelope.payload.attachments).toEqual(refs.slice(2));
    view.unmount();
  });

  it("换上同客户端新连接后只查询原命令而不重发，查询确认后完成草稿", async () => {
    const gate = deferred<CommandAck>();
    const send = vi.fn((_request: SendRequest) => gate.promise);
    const first = mount(fakeConnection(send));
    await select(first.view, targetA);
    await actCall(async () => first.view.latest().setText("inflight"));
    void startSend(first.view, "inflight");
    await flush();
    const commandId = send.mock.calls[0]![0].envelope.commandId;

    const query = vi.fn(async (_params: Record<string, unknown>) => ({
      results: [
        {
          key: { commandId, sessionId: "sess-a" },
          result: { commandId, status: "accepted", revisionAtDecision: 9 },
        },
      ],
    }));
    first.view.rerender({
      connection: fakeConnection(
        vi.fn(async () => {
          throw new Error("must not resend");
        }),
        query,
      ),
    });
    await flush();

    expect(query).toHaveBeenCalledTimes(1);
    expect(query.mock.calls[0]![0]).toEqual({
      workspacePath: "/proj-a",
      workspaceIdentity: "proj:a",
      commands: [{ commandId, sessionId: "sess-a" }],
    });
    expect(first.view.latest().draft.text).toBe("");
    expect(first.view.latest().draft.receipt).toBeUndefined();
    first.view.unmount();
  });

  it("异客户端连接不查询原命令，人工核对在查询未知时停留在待核对", async () => {
    const gate = deferred<CommandAck>();
    const send = vi.fn((_request: SendRequest) => gate.promise);
    const first = mount(fakeConnection(send, undefined, "client-1"));
    await select(first.view, targetA);
    await actCall(async () => first.view.latest().setText("inflight"));
    void startSend(first.view, "inflight");
    await flush();
    const commandId = send.mock.calls[0]![0].envelope.commandId;

    const foreignQuery = vi.fn(async () => ({ results: [] }));
    first.view.rerender({
      connection: fakeConnection(
        vi.fn(async () => {
          throw new Error("unused");
        }),
        foreignQuery,
        "client-2",
      ),
    });
    await flush();
    expect(foreignQuery).not.toHaveBeenCalled();
    expect(first.view.latest().draft.receipt).toBe("sending");

    const ownQuery = vi.fn(async () => ({
      results: [{ key: { commandId, sessionId: "sess-a" }, result: "unknown" }],
    }));
    first.view.rerender({
      connection: fakeConnection(
        vi.fn(async () => {
          throw new Error("unused");
        }),
        ownQuery,
        "client-1",
      ),
    });
    await flush();
    expect(ownQuery).toHaveBeenCalledTimes(1);
    expect(first.view.latest().draft.receipt).toBe("unknown");
    expect(first.view.latest().draft.text).toBe("inflight");
    first.view.unmount();
  });

  it("退回输入需命中在途命令才恢复并合并编辑中文本与附件", async () => {
    const gate = deferred<CommandAck>();
    const submittedRef = attachmentRef("submitted");
    const send = vi.fn((_request: SendRequest) => gate.promise);
    const { view } = mount(fakeConnection(send));
    await select(view, targetA);
    await actCall(async () => {
      view.latest().setText("original");
      view.latest().setFiles(() => [submittedRef]);
    });
    const pendingSend = startSend(view, "original");
    await flush();
    const commandId = send.mock.calls[0]![0].envelope.commandId;

    let restored = false;
    await actCall(async () => {
      restored = view
        .latest()
        .restoreReturnedInputs([
          { sourceCommandId: "someone-else", text: "foreign", attachments: [] },
        ]);
    });
    expect(restored).toBe(false);
    expect(view.latest().draft.text).toBe("original");

    const lateRef = attachmentRef("late");
    const returnedRef = attachmentRef("returned");
    await actCall(async () => {
      view.latest().setText("edited");
      view.latest().setFiles((files) => [...files, lateRef]);
    });
    await actCall(async () => {
      restored = view
        .latest()
        .restoreReturnedInputs([
          { sourceCommandId: commandId, text: "returned", attachments: [returnedRef] },
        ]);
    });
    expect(restored).toBe(true);
    expect(view.latest().draft.text).toBe("returned\n\nedited");
    expect(view.latest().draft.files).toEqual([returnedRef, lateRef]);
    expect(view.latest().draft.receipt).toBeUndefined();
    expect(view.latest().promptHistory).toContain("original");

    // 在途记录已被退回消费，随后的原回执迟到不改写已恢复草稿。
    const request = send.mock.calls[0]![0];
    await actCall(async () => gate.resolve(ackFor(request)));
    await pendingSend;
    expect(view.latest().draft.text).toBe("returned\n\nedited");
    view.unmount();
  });

  it("无在途命令时退回输入直接恢复到当前草稿", async () => {
    const { view } = mount(
      fakeConnection(
        vi.fn(async () => {
          throw new Error("unused");
        }),
      ),
    );
    await select(view, targetA);
    const ref = attachmentRef("back");
    let restored = false;
    await actCall(async () => {
      restored = view
        .latest()
        .restoreReturnedInputs([{ sourceCommandId: "cmd-1", text: "回来了", attachments: [ref] }]);
    });
    expect(restored).toBe(true);
    expect(view.latest().draft.text).toBe("回来了");
    expect(view.latest().draft.files).toEqual([ref]);
    view.unmount();
  });
});

describe("useChatInput 首发创建会话", () => {
  it("首发拒绝不抢正在编辑的新草稿，两份输入都能重新打开", async () => {
    const gate = deferred<CommandAck>();
    const send = vi.fn((_request: SendRequest) => gate.promise);
    const { view } = mount(fakeConnection(send));
    const firstKey = view.latest().draftKey;
    const attempt = startSend(view, "原稿");
    await select(view, null);
    const nextKey = view.latest().draftKey;
    expect(view.latest().draft.text).toBe("");
    await actCall(() => view.latest().setText("另一个讨论"));
    await actCall(async () => {
      gate.resolve(ackFor(send.mock.calls[0]![0], { status: "rejected", message: "拒绝首发" }));
      await attempt;
    });
    expect(view.latest().draft.text).toBe("另一个讨论");
    await actCall(() => view.latest().reopen(firstKey));
    expect(view.latest().draft).toMatchObject({ text: "原稿", error: "拒绝首发" });
    await actCall(() => view.latest().reopen(nextKey));
    expect(view.latest().draft.text).toBe("另一个讨论");
    view.unmount();
  });

  it("迟到首发回执保留正式会话入口，打开后可恢复未交付正文", async () => {
    const gate = deferred<CommandAck>();
    const send = vi.fn((_request: SendRequest) => gate.promise);
    const { view } = mount(fakeConnection(send));
    const attempt = startSend(view, "未交付");
    await select(view, targetB);
    await actCall(() => view.latest().setText("继续编辑"));
    const request = send.mock.calls[0]![0];
    await actCall(async () => {
      gate.resolve(ackFor(request, {
        result: {
          type: "createSession", sessionId: targetA.sessionId,
          workspace: { workspacePath: targetA.workspacePath, workspaceIdentity: targetA.workspaceIdentity },
        },
      } as Partial<CommandAck>));
      await attempt;
    });
    expect(view.latest().target).toEqual(targetB);
    expect(view.latest().draft.text).toBe("继续编辑");
    const [key] = Object.keys(view.latest().recoveries);
    await actCall(() => view.latest().reopen(key!));
    expect(view.latest().target).toEqual(targetA);
    await actCall(() => {
      expect(view.latest().restoreReturnedInputs([
        { sourceCommandId: request.envelope.commandId, text: "未交付", attachments: [] },
      ])).toBe(true);
    });
    expect(view.latest().draft.text).toBe("未交付");
    view.unmount();
  });

  it("无附件时 createSession 携带首发文本，成功后切目标并迁移草稿状态", async () => {
    const send = vi.fn(async (request: SendRequest) =>
      request.envelope.type === "createSession"
        ? ackFor(request, {
            result: {
              type: "createSession",
              sessionId: "sess-new",
              workspace: { workspacePath: "/proj-new", workspaceIdentity: "proj:new" },
            },
          } as Partial<CommandAck>)
        : ackFor(request),
    );
    const { view } = mount(fakeConnection(send));
    await actCall(async () => {
      view.latest().setText("first words");
    });

    await sendText(view, "first words");

    const request = send.mock.calls[0]![0];
    expect(request.envelope.type).toBe("createSession");
    expect(request.envelope.sessionId).toBeNull();
    expect(request.envelope.payload).toMatchObject({ firstInput: { text: "first words" } });
    expect(view.latest().target?.sessionId).toBe("sess-new");
    expect(view.latest().draft.text).toBe("");
    expect(view.latest().promptHistory).toContain("first words");
    view.unmount();
  });

  it("带已上传附件引用时先建会话再以 sendText 附带引用发送", async () => {
    const send = vi.fn(async (request: SendRequest) =>
      request.envelope.type === "createSession"
        ? ackFor(request, {
            result: {
              type: "createSession",
              sessionId: "sess-new",
              workspace: { workspacePath: "/proj-new", workspaceIdentity: "proj:new" },
            },
          } as Partial<CommandAck>)
        : ackFor(request, {
            result: { type: "inputAccepted", delivery: "startNow", inputId: "in-1" },
          } as Partial<CommandAck>),
    );
    const { view } = mount(fakeConnection(send));
    const ref = attachmentRef("doc");
    await actCall(async () => {
      view.latest().setText("with file");
      view.latest().setFiles(() => [ref]);
    });

    await sendText(view, "with file");

    expect(send.mock.calls.map((call) => call[0].envelope.type)).toEqual([
      "createSession",
      "sendText",
    ]);
    expect(send.mock.calls[0]![0].envelope.payload).not.toHaveProperty("firstInput");
    expect(send.mock.calls[1]![0].envelope.sessionId).toBe("sess-new");
    expect(send.mock.calls[1]![0].envelope.payload).toMatchObject({ attachments: [ref] });
    expect(view.latest().target?.sessionId).toBe("sess-new");
    expect(view.latest().draft.files).toBeUndefined();
    view.unmount();
  });

  it("建会话被拒时保留首发草稿与附件且仍在新建视图", async () => {
    const send = vi.fn(async (request: SendRequest) =>
      ackFor(request, { status: "rejected", message: "目录不可用" }),
    );
    const { view } = mount(fakeConnection(send));
    const ref = attachmentRef("doc");
    await actCall(async () => {
      view.latest().setText("keep");
      view.latest().setFiles(() => [ref]);
    });

    await sendText(view, "keep");

    expect(send.mock.calls[0]![0].envelope.type).toBe("createSession");
    expect(view.latest().target).toBeNull();
    expect(view.latest().draft.text).toBe("keep");
    expect(view.latest().draft.files).toEqual([ref]);
    expect(view.latest().draft.error).toBe("目录不可用");
    view.unmount();
  });
});
