// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChatApp } from "../../../packages/web/src/chat/ChatApp.js";
import { ChatProtocolMismatchError, WebChat } from "../../../packages/web/src/chat/index.js";
import { PublishedFileResult } from "../../../packages/ui/src/v4/PublishedFileResult.js";
import { render } from "../support/render.js";
import {
  ackFor,
  flush,
  headerRow,
  makeFakeConnection,
  resetStubs,
  snapshotFor,
  textRow,
} from "./support.js";

vi.mock("@/prompt-editor/ChatPromptEditor.js", async (importOriginal) => {
  const stubs = await import("./support.js");
  return stubs.withOverrides(await importOriginal(), {
    ChatPromptEditor: stubs.StubChatPromptEditor,
  });
});
vi.mock("@/prompt-editor/ChatPromptActionMenu.js", async (importOriginal) => {
  const stubs = await import("./support.js");
  return stubs.withOverrides(await importOriginal(), {
    openAttachmentPicker: stubs.stubOpenAttachmentPicker,
  });
});
vi.mock("@/v4/ConversationTimeline.js", async (importOriginal) => {
  const stubs = await import("./support.js");
  return stubs.withOverrides(await importOriginal(), {
    ConversationTimeline: stubs.StubConversationTimeline,
  });
});
vi.mock("@/v4/ConversationAgentComposer.js", async (importOriginal) => {
  const stubs = await import("./support.js");
  return stubs.withOverrides(await importOriginal(), {
    ConversationAgentComposer: stubs.StubConversationAgentComposer,
  });
});
vi.mock("@/v4/ConversationAgentStrip.js", async (importOriginal) => {
  const stubs = await import("./support.js");
  return stubs.withOverrides(await importOriginal(), {
    ConversationAgentStrip: stubs.StubConversationAgentStrip,
  });
});
vi.mock("@/v4/ConversationStatusPanel.js", async (importOriginal) => {
  const stubs = await import("./support.js");
  return stubs.withOverrides(await importOriginal(), {
    ConversationStatusPanel: stubs.StubConversationStatusPanel,
  });
});
vi.mock("@/chat-input-toolbar/contextUsage.js", async (importOriginal) => {
  const stubs = await import("./support.js");
  return stubs.withOverrides(await importOriginal(), {
    OmpSessionStatus: stubs.StubOmpSessionStatus,
  });
});
vi.mock("@/v4/ConversationDraftEmptyState.js", async (importOriginal) => {
  const stubs = await import("./support.js");
  return stubs.withOverrides(await importOriginal(), {
    ConversationDraftEmptyState: stubs.StubConversationDraftEmptyState,
  });
});
vi.mock("@/v4/ChatLevelPicker.js", async (importOriginal) => {
  const stubs = await import("./support.js");
  return stubs.withOverrides(await importOriginal(), {
    ChatLevelPicker: stubs.StubChatLevelPicker,
    DefaultModels: stubs.StubDefaultModels,
  });
});
vi.mock("@/v4/useConversationAgentView.js", async (importOriginal) => {
  const stubs = await import("./support.js");
  return stubs.withOverrides(await importOriginal(), {
    useConversationAgentView: () => stubs.agentViewState.current,
  });
});

interface MediaState {
  compact: boolean;
  dark: boolean;
  listeners: Set<() => void>;
}

// ChatAppearance captures two MediaQueryList objects at module load, before any
// beforeEach can stub the global — install the controllable stub while hoisted.
const mediaState: MediaState = vi.hoisted(() => {
  const state = {
    compact: false,
    dark: false,
    listeners: new Set<() => void>(),
    queries: new Map<string, Record<string, unknown>>(),
  };
  const globalRecord = globalThis as Record<string, unknown>;
  globalRecord.matchMedia = (media: string) => {
    const existing = state.queries.get(media);
    if (existing) return existing;
    const query: Record<string, unknown> = {
      media,
      onchange: null,
      addEventListener: (_type: string, listener: () => void) => state.listeners.add(listener),
      removeEventListener: (_type: string, listener: () => void) => {
        state.listeners.delete(listener);
      },
      dispatchEvent: () => true,
    };
    Object.defineProperty(query, "matches", {
      get: () => (media.includes("prefers-color-scheme: dark") ? state.dark : state.compact),
    });
    state.queries.set(media, query);
    return query;
  };
  return state as MediaState & { queries: Map<string, Record<string, unknown>> };
});

function resetMedia() {
  mediaState.compact = false;
  mediaState.dark = false;
  mediaState.listeners.clear();
}

function click(el: Element | null | undefined) {
  if (!el) throw new Error("click target missing");
  act(() => {
    (el as HTMLElement).click();
  });
}

function byText(text: string): HTMLElement {
  const el = [...document.querySelectorAll<HTMLElement>("button")].find(
    (button) => button.textContent?.trim() === text,
  );
  if (!el)
    throw new Error(`button "${text}" missing; body=${document.body.textContent?.slice(0, 400)}`);
  return el;
}

function byLabel(label: string): HTMLElement {
  const el = document.querySelector<HTMLElement>(`[aria-label="${label}"]`);
  if (!el)
    throw new Error(
      `[aria-label="${label}"] missing; body=${document.body.textContent?.slice(0, 400)}`,
    );
  return el;
}

function recentGroup(
  sessionId: string,
  title: string,
  workspacePath: string,
  lastActivityAt: number,
) {
  return {
    sessions: [
      {
        sessionId,
        title,
        workspacePath,
        workspaceIdentity: `id:${workspacePath}`,
        lastActivityAt,
        running: false,
      },
    ],
  };
}

const now = () => Date.now();

beforeEach(() => {
  resetStubs();
  localStorage.clear();
  resetMedia();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  document.documentElement.removeAttribute("data-chat-compact");
  document.documentElement.removeAttribute("data-chat-page");
});

describe("ChatApp connection states", () => {
  it("unconfigured: shows 未设置服务器, 连接电脑 and the settings button both invoke onConfigureConnection", async () => {
    const onConfigureConnection = vi.fn();
    render(<ChatApp connect={null} onConfigureConnection={onConfigureConnection} />);
    await flush();
    expect(document.querySelector(".connection-status")?.textContent).toContain("未设置服务器");
    click(byText("连接电脑"));
    expect(onConfigureConnection).toHaveBeenCalledTimes(1);

    click(byLabel("设置"));
    expect(onConfigureConnection).toHaveBeenCalledTimes(2);
    expect(document.querySelector("[data-default-models]")).toBeNull();
    // No recent fetch happens while unconfigured: neither the loading nor the empty copy shows.
    expect(document.body.textContent).not.toContain("发送消息后，会话会显示在这里。");
    expect(document.body.textContent).not.toContain("正在读取会话…");
  });

  it("连接沿用持久化标识、重渲染不重连，卸载时取消未完成的连接", async () => {
    localStorage.setItem("zcode-web-chat-client", "persisted-id");
    let seenSignal: AbortSignal | undefined;
    const connect = vi.fn(
      ({ signal }: { signal: AbortSignal }) =>
        new Promise<never>(() => {
          seenSignal = signal;
        }),
    );
    const view = render(<ChatApp connect={connect} />);
    await flush();
    expect(document.querySelector(".connection-status")?.textContent).toContain("正在连接");
    expect(document.body.textContent).toContain("正在读取会话…");
    expect(seenSignal?.aborted).toBe(false);
    expect(connect).toHaveBeenCalledWith(expect.objectContaining({ clientId: "persisted-id" }));
    view.rerender(<ChatApp connect={connect} />);
    await flush();
    expect(connect).toHaveBeenCalledTimes(1);
    view.unmount();
    expect(seenSignal?.aborted).toBe(true);
  });

  it("offline after exhausting backoff retries, then 重试 reconnects with the reconnecting status", async () => {
    vi.useFakeTimers();
    let mode: "reject" | "pending" = "reject";
    const connect = vi.fn(async () => {
      if (mode === "reject") throw new Error("ws down");
      return new Promise<never>(() => undefined);
    });
    render(<ChatApp connect={connect} />);
    for (const delay of [500, 1000, 2000, 4000, 8000]) {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(delay);
      });
      await flush(2);
    }
    expect(connect).toHaveBeenCalledTimes(6);
    expect(document.querySelector(".connection-status")?.textContent).toContain("连接暂不可用");

    mode = "pending";
    click(byText("重试"));
    await flush(2);
    expect(connect).toHaveBeenCalledTimes(7);
    expect(document.querySelector(".connection-status")?.textContent).toContain("正在重新连接");
  });

  it("协议不匹配会提示安装匹配版本，并且仅在手动重试后连接", async () => {
    vi.useFakeTimers();
    const fake = makeFakeConnection();
    const connect = vi.fn(async () => fake.connection);
    connect.mockRejectedValueOnce(new ChatProtocolMismatchError());
    render(<ChatApp connect={connect} />);
    await flush();
    expect(document.querySelector(".connection-status")?.textContent).toContain("安装匹配版本");
    expect(document.body.textContent).not.toContain("正在读取会话…");
    await act(async () => vi.advanceTimersByTimeAsync(5_000));
    expect(connect).toHaveBeenCalledTimes(1);

    click(byText("重试"));
    await flush();
    expect(document.querySelector(".connection-status")?.textContent).toContain("已连接");
  });

  it("connected: settings button opens the default-models surface and its close button dismisses it", async () => {
    const fake = makeFakeConnection();
    const connect = vi.fn(async () => fake.connection);
    render(
      <ChatApp
        connect={connect}
        connectionSettings={<div data-conn-settings="">连接设置区</div>}
      />,
    );
    await flush();
    expect(document.querySelector(".connection-status")?.textContent).toContain("已连接");
    click(byLabel("设置"));
    await flush();
    expect(document.querySelector("[data-default-models]")).toBeTruthy();
    expect(document.querySelector("[data-conn-settings]")).toBeTruthy();
    click(byText("关闭默认模型设置"));
    await flush();
    expect(document.querySelector("[data-default-models]")).toBeNull();
  });
});

it("WebChat sends actual download actions to the hosted handler, reverting to browser downloads when removed", async () => {
  const fake = makeFakeConnection();
  const connect = async () => fake.connection;
  const file = { id: "preview-7", name: "导出的清单.txt", size: 72 };
  const settings = (
    <div aria-label="已发布文件">
      <PublishedFileResult file={file} />
    </div>
  );
  const downloadPublishedFile = vi.fn(async () => {});
  const tab = { opener: window };
  const open = vi.spyOn(window, "open").mockReturnValue(tab as unknown as Window);
  try {
    const view = render(
      <WebChat
        connect={connect}
        connectionSettings={settings}
        downloadPublishedFile={downloadPublishedFile}
      />,
    );
    await flush();
    click(byLabel("设置"));
    const download = () => document.querySelector('[aria-label="已发布文件"] button');

    expect(document.body.textContent).toContain("导出的清单.txt");
    click(download());
    await flush();
    expect(downloadPublishedFile).toHaveBeenCalledExactlyOnceWith("preview-7");
    expect(open).not.toHaveBeenCalled();

    view.rerender(<WebChat connect={connect} connectionSettings={settings} />);
    click(download());
    await flush();
    expect(open).toHaveBeenCalledExactlyOnceWith("/api/v1/chat/files/preview-7", "_blank");
    expect(tab.opener).toBeNull();
    expect(downloadPublishedFile).toHaveBeenCalledTimes(1);
  } finally {
    open.mockRestore();
  }
});

it("WebChat passes host preview sources and lets a native host disable inline images", async () => {
  const fake = makeFakeConnection();
  const connect = async () => fake.connection;
  const file = { id: "preview-8", name: "图表.png", size: 68, mediaType: "image/png" as const };
  const settings = (
    <div aria-label="已发布图片">
      <PublishedFileResult file={file} />
    </div>
  );
  const view = render(<WebChat connect={connect} connectionSettings={settings} />);
  await flush();
  click(byLabel("设置"));
  await flush();
  const root = () => document.querySelector('[aria-label="已发布图片"]');
  expect(root()?.querySelector("img")?.getAttribute("src")).toBe(
    "/api/v1/chat/files/preview-8/preview",
  );

  view.rerender(
    <WebChat
      connect={connect}
      connectionSettings={settings}
      publishedFilePreviewUrl={(id) => `/custom-preview/${id}`}
    />,
  );
  await flush();
  expect(root()?.querySelector("img")?.getAttribute("src")).toBe("/custom-preview/preview-8");

  view.rerender(
    <WebChat
      connect={connect}
      connectionSettings={settings}
      publishedFilePreviewUrl={() => undefined}
    />,
  );
  await flush();
  expect(root()?.querySelector("img")).toBeNull();
  expect(root()?.textContent).toContain("图表.png");
});

describe("ChatApp recent sessions and navigation", () => {
  it("lists recent sessions, opens one into the pane, and 新建会话 returns to a draft", async () => {
    const fake = makeFakeConnection({
      recentSessions: async () => [
        recentGroup("sess-1", "历史会话", "/project", now()),
        recentGroup("sess-old", "旧项目会话", "/proj-old", now()),
      ],
    });
    const connect = vi.fn(async () => fake.connection);
    render(<ChatApp connect={connect} />);
    await flush();
    expect(byLabel("历史会话")).toBeTruthy();
    expect(byLabel("旧项目会话")).toBeTruthy();
    expect(document.body.textContent).not.toContain("正在读取会话…");

    click(byLabel("历史会话"));
    await flush();
    expect(document.querySelector(".conversation-title")?.textContent).toBe("会话");
    fake.emit(
      fake.snapshotFrame(
        snapshotFor([headerRow(), textRow(2, "从列表打开的回复")], { sessionId: "sess-1" }),
      ),
    );
    expect(document.querySelector(".conversation-title")?.textContent).toBe("测试会话");
    expect(document.querySelector("[data-testid='timeline']")?.textContent).toContain(
      "从列表打开的回复",
    );

    click(byText("新建会话"));
    await flush();
    expect(document.querySelector(".conversation-title")?.textContent).toBe("新会话");
  });

  it("新建任务 in a directory group starts a draft scoped to that directory and history session", async () => {
    const fake = makeFakeConnection({
      recentSessions: async () => [recentGroup("sess-1", "历史会话", "/project", now())],
    });
    render(<ChatApp connect={async () => fake.connection} />);
    await flush();
    click(byLabel("新建任务：/project"));
    await flush();
    expect(document.querySelector(".conversation-title")?.textContent).toBe("新会话");
    // The composer project picker now reflects the inherited directory.
    expect(byLabel("选择项目：/project")).toBeTruthy();
  });

  it("recent-fetch failure shows the notice and 重试 refetches successfully", async () => {
    const recentSessions = vi
      .fn()
      .mockRejectedValueOnce(new Error("list down"))
      .mockResolvedValue([recentGroup("sess-1", "恢复后的会话", "/project", now())]);
    const fake = makeFakeConnection({ recentSessions });
    render(<ChatApp connect={async () => fake.connection} />);
    await flush();
    expect(document.body.textContent).toContain("无法读取最近会话。");

    click(byText("重试"));
    await flush();
    expect(recentSessions).toHaveBeenCalledTimes(2);
    expect(byLabel("恢复后的会话")).toBeTruthy();
    expect(document.body.textContent).not.toContain("无法读取最近会话。");
  });

  it("near-2-hours filter hides stale sessions and switches the empty copy", async () => {
    const threeHoursAgo = now() - 3 * 60 * 60 * 1000;
    const fake = makeFakeConnection({
      recentSessions: async () => [recentGroup("sess-old", "三小时前会话", "/proj", threeHoursAgo)],
    });
    render(<ChatApp connect={async () => fake.connection} />);
    await flush();
    expect(byLabel("三小时前会话")).toBeTruthy();

    const toggle = byText("近 2 小时");
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    click(toggle);
    await flush();
    expect(document.querySelector('button[aria-label="三小时前会话"]')).toBeNull();
    expect(document.body.textContent).toContain("近 2 小时没有更新的会话");
    expect(toggle.getAttribute("aria-pressed")).toBe("true");

    click(toggle);
    await flush();
    expect(byLabel("三小时前会话")).toBeTruthy();
  });

  it("observeTurn subscribes to turn-state for the selected session and disposes on unmount", async () => {
    const fake = makeFakeConnection({
      recentSessions: async () => [recentGroup("sess-1", "历史会话", "/project", now())],
    });
    const view = render(<ChatApp connect={async () => fake.connection} observeTurn />);
    await flush();
    click(byLabel("历史会话"));
    await flush();
    expect([...fake.turnListeners.keys()]).toEqual(["sess-1"]);
    view.unmount();
    expect(fake.turnDispose).toHaveBeenCalled();
  });

  it("sending from the empty draft creates and opens the session, then refreshes recent sessions", async () => {
    const recentSessions = vi.fn(async () => [] as unknown[]);
    const fake = makeFakeConnection({
      recentSessions,
      send: async (request) =>
        ackFor(request, {
          result: {
            type: "createSession",
            sessionId: "sess-1",
            workspace: { workspacePath: "/proj-new", workspaceIdentity: "proj:new" },
          },
        }),
    });
    render(<ChatApp connect={async () => fake.connection} />);
    await flush();
    expect(recentSessions).toHaveBeenCalledTimes(1);
    expect(document.body.textContent).toContain("发送消息后，会话会显示在这里。");
    expect(document.querySelector(".conversation-title")?.textContent).toBe("新会话");
    expect(document.querySelector("[data-draft-empty]")).not.toBeNull();
    const timeline = "[data-testid='timeline']";
    expect(document.querySelector(timeline)?.getAttribute("data-session-key")).toBe("draft");

    const area = document.querySelector<HTMLTextAreaElement>(
      "textarea[data-testid='web-chat-input']",
    );
    if (!area) throw new Error("editor missing");
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
    act(() => {
      setter?.call(area, "第一条消息");
      area.dispatchEvent(new InputEvent("input", { bubbles: true }));
    });
    click(document.querySelector("button[data-stub-submit]"));
    await flush();
    expect(fake.send.mock.calls.map(([request]) => request.envelope)).toEqual([
      expect.objectContaining({
        type: "createSession",
        payload: expect.objectContaining({ firstInput: { text: "第一条消息" } }),
      }),
    ]);
    expect(recentSessions).toHaveBeenCalledTimes(2);
    expect(fake.subscribe).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: "sess-1", workspacePath: "/proj-new" }),
    );

    fake.emit(
      fake.snapshotFrame(
        snapshotFor([headerRow(), textRow(2, "新会话的回复")], {
          workspaceRef: { workspacePath: "/proj-new" },
        }),
      ),
    );
    expect(document.querySelector(".conversation-title")?.textContent).toBe("测试会话");
    expect(document.querySelector(timeline)?.textContent).toContain("新会话的回复");
    expect(
      document.querySelector<HTMLTextAreaElement>("textarea[data-testid='web-chat-input']")?.value,
    ).toBe("");
  });
});

describe("ChatApp compact navigation", () => {
  it("mobile shell toggles sessions via header button, back button and sidebar Escape", async () => {
    mediaState.compact = true;
    const fake = makeFakeConnection({
      recentSessions: async () => [recentGroup("sess-1", "历史会话", "/project", now())],
    });
    render(<ChatApp connect={async () => fake.connection} />);
    await flush();
    const shell = document.querySelector(".chat-shell");
    expect(shell?.getAttribute("data-mobile-view")).toBe("chat");

    click(byLabel("打开会话列表"));
    await flush();
    expect(shell?.getAttribute("data-mobile-view")).toBe("sessions");
    expect(document.activeElement?.getAttribute("aria-label")).toBe("返回聊天");
    // While the compact sidebar is open on a draft, the project picker is offered there.
    expect(byLabel("选择项目")).toBeTruthy();

    click(byLabel("返回聊天"));
    await flush();
    expect(shell?.getAttribute("data-mobile-view")).toBe("chat");

    click(byLabel("打开会话列表"));
    await flush();
    expect(shell?.getAttribute("data-mobile-view")).toBe("sessions");
    const sidebar = document.querySelector("#chat-sessions");
    act(() => {
      sidebar?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    await flush();
    expect(shell?.getAttribute("data-mobile-view")).toBe("chat");
  });

  it("Escape inside the compact project's portal dismisses only the picker, then Escape in the sidebar returns to chat", async () => {
    mediaState.compact = true;
    render(<ChatApp connect={null} />);
    click(byLabel("打开会话列表"));
    click(byLabel("选择项目"));
    await flush();
    const picker = document.querySelector('[role="dialog"][aria-label="选择项目"]');
    if (!picker) throw new Error("project picker did not open");

    act(() => {
      picker.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      );
    });
    await flush();
    const shell = document.querySelector(".chat-shell");
    expect(document.querySelector('[role="dialog"][aria-label="选择项目"]')).toBeNull();
    expect(shell?.getAttribute("data-mobile-view")).toBe("sessions");

    act(() => {
      byLabel("返回聊天").dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      );
    });
    expect(shell?.getAttribute("data-mobile-view")).toBe("chat");
    expect(document.activeElement?.getAttribute("aria-label")).toBe("打开会话列表");
  });

  it("selecting a session in compact mode closes the sidebar back to the chat view", async () => {
    mediaState.compact = true;
    const fake = makeFakeConnection({
      recentSessions: async () => [recentGroup("sess-1", "历史会话", "/project", now())],
    });
    render(<ChatApp connect={async () => fake.connection} />);
    await flush();
    click(byLabel("打开会话列表"));
    await flush();
    click(byLabel("历史会话"));
    await flush();
    expect(document.querySelector(".chat-shell")?.getAttribute("data-mobile-view")).toBe("chat");
    expect(document.querySelector(".conversation-title")?.textContent).toBe("会话");
  });
});
