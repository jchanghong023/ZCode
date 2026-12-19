// @vitest-environment jsdom
import { act, type ComponentProps } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FreeDiscussion } from "../../../packages/web/src/chat/FreeDiscussion.js";
import type { ChatPane } from "../../../packages/web/src/chat/ChatPane.js";
import { render } from "../support/render.js";

// FreeDiscussion reaches ChatAppearance (via ChatApp's connectionLabels), which
// captures matchMedia at module load — install a minimal stub before imports run.
vi.hoisted(() => {
  const record = globalThis as Record<string, unknown>;
  record.matchMedia = () => ({
    matches: false,
    media: "",
    onchange: null,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    dispatchEvent: () => true,
  });
});
import { flush, makeFakeConnection } from "./support.js";

// Isolate the sidebar; the pane shows its target and owns a controlled input
// backed by FreeDiscussion's real useChatInput state.
vi.mock("../../../packages/web/src/chat/ChatPane.js", () => ({
  ChatPane({ input, discussion, draftNamespace }: ComponentProps<typeof ChatPane>) {
    return (
      <section data-discussion={discussion} data-draft-namespace={draftNamespace}>
        <span data-pane-target="">{input.target?.sessionId ?? "draft"}</span>
        <textarea
          aria-label="讨论输入"
          value={input.draft.text}
          onChange={(event) => input.setText(event.currentTarget.value)}
        />
      </section>
    );
  },
}));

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
  if (!el) throw new Error(`[aria-label="${label}"] missing`);
  return el;
}

function paneTarget(): string {
  return document.querySelector("[data-pane-target]")?.textContent ?? "";
}

function discussionEditor(): HTMLTextAreaElement {
  const editor = document.querySelector<HTMLTextAreaElement>('textarea[aria-label="讨论输入"]');
  if (!editor) throw new Error("missing discussion editor");
  return editor;
}

function recentGroup(sessionId: string, title: string) {
  return {
    sessions: [
      {
        sessionId,
        title,
        workspacePath: "/proj",
        workspaceIdentity: "proj:1",
        lastActivityAt: Date.now(),
        running: false,
      },
    ],
  };
}

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("FreeDiscussion", () => {
  it("becoming active invalidates and refetches the recent list; the pane receives discussion wiring", async () => {
    const recentSessions = vi.fn(async () => [recentGroup("sess-1", "讨论会话")]);
    const fake = makeFakeConnection({ recentSessions });
    const connect = vi.fn(async () => fake.connection);
    const view = render(
      <FreeDiscussion
        active={false}
        newSessionKey={0}
        connect={connect}
        employeeId="emp-1"
        clientId="client-1"
      />,
    );
    await flush();
    const callsWhileHidden = recentSessions.mock.calls.length;

    view.rerender(
      <FreeDiscussion
        active
        newSessionKey={0}
        connect={connect}
        employeeId="emp-1"
        clientId="client-1"
      />,
    );
    await flush();
    expect(connect).toHaveBeenCalled();
    // Activation invalidates the recent list, causing a fresh fetch.
    expect(recentSessions.mock.calls.length).toBeGreaterThan(callsWhileHidden);
    expect(byLabel("讨论会话")).toBeTruthy();
    // The embedded pane is a discussion pane in desktop presentation.
    const discussion = document.querySelector("[data-discussion='true']");
    expect(discussion?.getAttribute("data-draft-namespace")).toBe(
      JSON.stringify(["free-discussion:emp-1", "client-1"]),
    );
  });

  it("selecting a recent session opens it in the pane; the sidebar 新建会话 returns to a cleared draft", async () => {
    const fake = makeFakeConnection({
      recentSessions: async () => [recentGroup("sess-9", "讨论会话")],
    });
    render(
      <FreeDiscussion
        active
        newSessionKey={0}
        connect={async () => fake.connection}
        employeeId="emp-1"
        clientId="client-1"
      />,
    );
    await flush();
    click(byLabel("讨论会话"));
    await flush();
    expect(paneTarget()).toBe("sess-9");

    const editor = discussionEditor();
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(
        editor,
        "讨论草稿",
      );
      editor.dispatchEvent(new InputEvent("input", { bubbles: true }));
    });
    await flush();
    expect(discussionEditor().value).toBe("讨论草稿");

    click(byText("新建会话"));
    await flush();
    expect(paneTarget()).toBe("draft");
    // Fixed-directory mode: a fresh discussion does not inherit the previous draft.
    expect(discussionEditor().value).toBe("");
  });

  it("bumping newSessionKey resets the pane to a fresh draft even mid-session", async () => {
    const fake = makeFakeConnection({
      recentSessions: async () => [recentGroup("sess-9", "讨论会话")],
    });
    const connect = vi.fn(async () => fake.connection);
    const view = render(
      <FreeDiscussion
        active
        newSessionKey={3}
        connect={connect}
        employeeId="emp-2"
        clientId="client-2"
      />,
    );
    await flush();
    click(byLabel("讨论会话"));
    await flush();
    expect(paneTarget()).toBe("sess-9");

    view.rerender(
      <FreeDiscussion
        active
        newSessionKey={4}
        connect={connect}
        employeeId="emp-2"
        clientId="client-2"
      />,
    );
    await flush();
    expect(paneTarget()).toBe("draft");
  });

  it("recent failure shows the notice and its 重试 refetches", async () => {
    const recentSessions = vi
      .fn()
      .mockRejectedValueOnce(new Error("down"))
      .mockResolvedValue([recentGroup("sess-1", "恢复的讨论")]);
    const fake = makeFakeConnection({ recentSessions });
    render(
      <FreeDiscussion
        active
        newSessionKey={0}
        connect={async () => fake.connection}
        employeeId="e"
        clientId="c"
      />,
    );
    await flush();
    expect(document.body.textContent).toContain("无法读取最近会话。");

    click(byText("重试"));
    await flush();
    expect(recentSessions).toHaveBeenCalledTimes(2);
    expect(byLabel("恢复的讨论")).toBeTruthy();
  });

  it("pending connection shows 正在连接， and empty ready list invites the first message", async () => {
    const connect = vi.fn(() => new Promise<never>(() => undefined));
    const view = render(
      <FreeDiscussion active newSessionKey={0} connect={connect} employeeId="e" clientId="c" />,
    );
    await flush();
    expect(document.body.textContent).toContain("正在连接");
    expect(document.body.textContent).toContain("正在读取会话…");
    view.unmount();

    const fake = makeFakeConnection({ recentSessions: async () => [] });
    render(
      <FreeDiscussion
        active
        newSessionKey={0}
        connect={async () => fake.connection}
        employeeId="e"
        clientId="c"
      />,
    );
    await flush();
    expect(document.body.textContent).toContain("发送消息后，会话会显示在这里。");
    // Connected: the connection status block in the sidebar disappears.
    expect(document.querySelector(".connection-status")).toBeNull();
  });

  it("offline after backoff shows 连接暂不可用 with a working 重试", async () => {
    vi.useFakeTimers();
    let mode: "reject" | "pending" = "reject";
    const connect = vi.fn(async () => {
      if (mode === "reject") throw new Error("ws down");
      return new Promise<never>(() => undefined);
    });
    render(
      <FreeDiscussion active newSessionKey={0} connect={connect} employeeId="e" clientId="c" />,
    );
    for (const delay of [500, 1000, 2000, 4000, 8000]) {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(delay);
      });
      await flush(2);
    }
    expect(document.body.textContent).toContain("连接暂不可用");
    mode = "pending";
    click(byText("重试"));
    await flush(2);
    expect(document.body.textContent).toContain("正在重新连接");
  });
});
