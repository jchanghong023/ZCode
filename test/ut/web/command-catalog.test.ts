// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ConversationCommandCatalogEntry } from "@zcode/shared/zcode-protocol-v4";
import { useCommandCatalog } from "../../../packages/web/src/chat/useCommandCatalog.js";
import type { AgentConnection } from "../../../packages/web/src/chat/useAgentConnection.js";
import { deferred, flush, renderHook } from "./harness.js";

interface Props {
  connection: AgentConnection | null;
  workspacePath: string;
  workspaceIdentity: string | undefined;
  sessionId: string | undefined;
  historyProjectSessionId: string | undefined;
}

const base: Omit<Props, "connection"> = {
  workspacePath: "/project",
  workspaceIdentity: "project:one",
  sessionId: "session-1",
  historyProjectSessionId: undefined,
};

function fakeConnection(
  getCatalog: (params: Record<string, unknown>) => Promise<{ commands: unknown[] }>,
): AgentConnection {
  const agent = { getConversationCommandCatalog: vi.fn(getCatalog) };
  return { agent, clientId: "client-1" } as unknown as AgentConnection;
}

function mount(props: Props) {
  return renderHook(
    (current: Props) =>
      useCommandCatalog(
        current.connection,
        current.workspacePath,
        current.workspaceIdentity,
        current.sessionId,
        current.historyProjectSessionId,
      ),
    props,
  );
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("useCommandCatalog", () => {
  it("无连接或空工作区时不请求且返回空目录", async () => {
    const connection = fakeConnection(async () => ({ commands: [] }));
    const noConnection = mount({ ...base, connection: null });
    expect(noConnection.result).toEqual([]);
    noConnection.unmount();

    const noWorkspace = mount({ ...base, connection, workspacePath: "" });
    await flush();
    expect(noWorkspace.result).toEqual([]);
    expect(connection.agent.getConversationCommandCatalog).not.toHaveBeenCalled();
    noWorkspace.unmount();
  });

  it("只保留合契约的条目并保持顺序，非法条目、额外字段与坏命令名被滤除", async () => {
    const valid: ConversationCommandCatalogEntry[] = [
      { name: "help", description: "帮助", source: "builtin" },
      { name: "skill:review", description: "评审", source: "skill" },
      { name: "skill:review/deep", description: "深评审", source: "skill" },
    ];
    const connection = fakeConnection(async () => ({
      commands: [
        valid[0],
        { name: "bad/name", description: "坏名字", source: "builtin" },
        { name: "skill:bad name", description: "坏技能名", source: "skill" },
        { name: "plain", description: "技能名缺前缀", source: "skill" },
        { name: "extra", description: "多字段", source: "builtin", bonus: 1 },
        { name: "nodesc", source: "builtin" },
        { name: "bad-source", description: "x", source: "plugin" },
        "not-an-object",
        null,
        valid[1],
        valid[2],
      ],
    }));
    const view = mount({ ...base, connection });
    await flush();

    expect(view.result).toEqual(valid);
    expect(connection.agent.getConversationCommandCatalog).toHaveBeenCalledWith({
      workspacePath: "/project",
      workspaceIdentity: "project:one",
      sessionId: "session-1",
    });
    view.unmount();
  });

  it("带历史项目会话时透传 historyProjectSessionId，并随作用域变化重新请求", async () => {
    const connection = fakeConnection(async () => ({ commands: [] }));
    const view = mount({ ...base, connection, historyProjectSessionId: "hist-1" });
    await flush();
    expect(connection.agent.getConversationCommandCatalog).toHaveBeenCalledWith(
      expect.objectContaining({ historyProjectSessionId: "hist-1" }),
    );

    view.rerender({ ...base, connection, historyProjectSessionId: "hist-1" });
    expect(connection.agent.getConversationCommandCatalog).toHaveBeenCalledTimes(1);

    view.rerender({
      ...base,
      connection,
      sessionId: "session-2",
      historyProjectSessionId: "hist-1",
    });
    await flush();
    expect(connection.agent.getConversationCommandCatalog).toHaveBeenCalledTimes(2);
    expect(connection.agent.getConversationCommandCatalog).toHaveBeenLastCalledWith(
      expect.objectContaining({ sessionId: "session-2" }),
    );
    view.unmount();
  });

  it("作用域切换后旧请求迟到不覆盖新目录，切换瞬间先返回空", async () => {
    const first = deferred<{ commands: unknown[] }>();
    const second = deferred<{ commands: unknown[] }>();
    let call = 0;
    const connection = fakeConnection(() => (++call === 1 ? first.promise : second.promise));
    const view = mount({ ...base, connection });
    expect(view.result).toEqual([]);

    view.rerender({ ...base, connection, workspacePath: "/other" });
    expect(view.result).toEqual([]);

    first.resolve({ commands: [{ name: "stale", description: "旧", source: "builtin" }] });
    await flush();
    expect(view.result).toEqual([]);

    second.resolve({ commands: [{ name: "fresh", description: "新", source: "builtin" }] });
    await flush();
    expect(view.result).toEqual([{ name: "fresh", description: "新", source: "builtin" }]);
    view.unmount();
  });

  it("连接对象替换后旧连接迟到结果不生效", async () => {
    const first = deferred<{ commands: unknown[] }>();
    const firstConnection = fakeConnection(() => first.promise);
    const view = mount({ ...base, connection: firstConnection });
    const secondConnection = fakeConnection(async () => ({
      commands: [{ name: "second", description: "二号连接", source: "builtin" }],
    }));

    view.rerender({ ...base, connection: secondConnection });
    expect(view.result).toEqual([]);
    await flush();
    expect(view.result).toEqual([{ name: "second", description: "二号连接", source: "builtin" }]);

    first.resolve({ commands: [{ name: "stale", description: "旧", source: "builtin" }] });
    await flush();
    expect(view.result).toEqual([{ name: "second", description: "二号连接", source: "builtin" }]);
    view.unmount();
  });

  it("请求失败清空目录；先成功后切换到失败作用域同样回到空目录", async () => {
    let failing = false;
    const connection = fakeConnection(async () => {
      if (failing) throw new Error("catalog unavailable");
      return { commands: [{ name: "ok", description: "好", source: "builtin" }] };
    });
    const view = mount({ ...base, connection });
    await flush();
    expect(view.result).toHaveLength(1);

    failing = true;
    view.rerender({ ...base, connection, sessionId: "session-2" });
    await flush();
    expect(view.result).toEqual([]);
    view.unmount();
  });

  it("卸载后迟到的结果不抛错", async () => {
    const pending = deferred<{ commands: unknown[] }>();
    const connection = fakeConnection(() => pending.promise);
    const view = mount({ ...base, connection });
    view.unmount();
    pending.resolve({ commands: [{ name: "late", description: "迟到", source: "builtin" }] });
    await flush();
    expect(connection.agent.getConversationCommandCatalog).toHaveBeenCalledTimes(1);
  });
});
