// @vitest-environment jsdom
import { act } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ModelLevelsView } from "@zcode/client/agent";
import {
  COMMAND_QUERY_UNAVAILABLE_REASON,
  type CommandAck,
  type ConversationSnapshot,
  type ConversationTopicFrame,
} from "../../../packages/shared/src/zcode-protocol-v4/index.js";
import { ChatPane } from "../../../packages/web/src/chat/ChatPane.js";
import { useChatInput } from "../../../packages/web/src/chat/useChatInput.js";
import type { AgentConnection } from "../../../packages/web/src/chat/useAgentConnection.js";
import { render } from "../support/render.js";
import {
  ackFor,
  agentViewState,
  deferred,
  editorProps,
  flush,
  headerRow,
  makeFakeConnection,
  resetStubs,
  snapshotFor,
  textRow,
  timelineProps,
  type SendRequestLike,
} from "./support.js";

// The product imports these surfaces from the "@zcode/ui/web-chat-view" barrel,
// which re-exports the deep files below; stubbing the barrel specifier does not
// intercept the re-export, so each deep module is mocked directly while all other
// exports (wire decoder, projections, thought labels…) stay real.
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

type ChatInputApi = ReturnType<typeof useChatInput>;
const apiRef: { current: ChatInputApi | undefined } = { current: undefined };

const MODELS_VIEW: ModelLevelsView = {
  revision: "r1",
  roles: ["default", "smol"],
  levels: {
    default: { providerId: "omp", modelId: "gpt-5", thought: "high" },
    smol: null,
  },
  unavailable: {},
  models: [
    {
      roles: ["default"],
      providerId: "omp",
      modelId: "gpt-5",
      thoughts: ["high"],
      defaultThought: "high",
    },
  ],
};

function fakeModels() {
  return {
    getModelLevels: vi.fn(async () => MODELS_VIEW),
    getSessionModelLevels: vi.fn(async () => MODELS_VIEW),
    getProviderUsage: vi.fn(async () => ({ accounts: [] })),
  };
}

interface PaneHarnessProps {
  fake: ReturnType<typeof makeFakeConnection>;
  compact?: boolean;
  discussion?: boolean;
  connectionOverride?: AgentConnection | null;
  onActivity?: () => void;
}

function PaneHarness(props: PaneHarnessProps) {
  const connection =
    props.connectionOverride === undefined ? props.fake.connection : props.connectionOverride;
  const input = useChatInput("client-1", connection, props.onActivity ?? (() => undefined));
  apiRef.current = input;
  return (
    <ChatPane
      theme="zai-light"
      input={input}
      connection={connection}
      draftNamespace="chat:client-1"
      onActivity={props.onActivity ?? (() => undefined)}
      projectPaths={[".", "/proj-a"]}
      compact={props.compact ?? false}
      discussion={props.discussion ?? false}
      mobileNavigation={<div data-mobile-nav="">移动导航</div>}
      headerActions={<button type="button">表头动作</button>}
    />
  );
}

function mountPane(
  fake: ReturnType<typeof makeFakeConnection>,
  props: Omit<PaneHarnessProps, "fake"> = {},
) {
  return render(<PaneHarness fake={fake} {...props} />);
}

const sessionTarget = {
  workspacePath: "/project",
  workspaceIdentity: "project:one",
  sessionId: "sess-1",
};

async function selectSession() {
  await act(async () => {
    apiRef.current?.select(sessionTarget);
  });
  await flush();
}

function emitReady(fake: ReturnType<typeof makeFakeConnection>, snapshot: ConversationSnapshot) {
  fake.emit(fake.snapshotFrame(snapshot));
}

function textarea(): HTMLTextAreaElement {
  const el = document.querySelector<HTMLTextAreaElement>("textarea[data-testid='web-chat-input']");
  if (!el) throw new Error(`editor missing; body=${document.body.textContent?.slice(0, 400)}`);
  return el;
}

function typeText(text: string) {
  const area = textarea();
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
  act(() => {
    setter?.call(area, text);
    area.dispatchEvent(new InputEvent("input", { bubbles: true }));
  });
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
  if (!el) throw new Error(`[aria-label="${label}"] missing`);
  return el;
}

function submit() {
  click(document.querySelector("button[data-stub-submit]"));
}

function title(): string {
  return document.querySelector(".conversation-title")?.textContent ?? "";
}

beforeEach(() => {
  resetStubs();
  apiRef.current = undefined;
  localStorage.clear();
});

describe("ChatPane draft flow", () => {
  it("draft pane shows the empty state, submits createSession with firstInput, then lands on the created session", async () => {
    const created: SendRequestLike[] = [];
    const fake = makeFakeConnection({
      models: fakeModels(),
      send: async (request) => {
        created.push(request);
        if (request.envelope.type === "createSession") {
          return ackFor(request, {
            result: {
              type: "createSession",
              sessionId: "sess-1",
              workspace: { workspacePath: "/proj-new", workspaceIdentity: "proj:new" },
            },
          });
        }
        return ackFor(request);
      },
    });
    mountPane(fake);
    await flush();
    expect(title()).toBe("新会话");
    expect(document.querySelector("[data-draft-empty]")).toBeTruthy();
    expect(
      document.querySelector("[data-testid='timeline']")?.getAttribute("data-session-key"),
    ).toBe("draft");
    // Draft directory had not been chosen yet: default "." is used.
    typeText("第一句话");
    submit();
    await flush();

    expect(created.map((r) => r.envelope.type)).toEqual(["createSession"]);
    expect(created[0]?.envelope.payload).toMatchObject({ firstInput: { text: "第一句话" } });
    expect(apiRef.current?.target?.sessionId).toBe("sess-1");
    expect(apiRef.current?.draft.text).toBe("");

    // The conversation hook subscribes to the created session; its snapshot titles the pane.
    emitReady(
      fake,
      snapshotFor([headerRow(), textRow(2, "created reply")], {
        sessionId: "sess-1",
        workspaceRef: { workspacePath: "/proj-new" },
      }),
    );
    expect(title()).toBe("测试会话");
    expect(document.querySelector("[data-testid='timeline']")?.textContent).toContain(
      "created reply",
    );
  });

  it("draft model label comes from getModelLevels, and applying a draft model only sets the draft selection", async () => {
    const models = fakeModels();
    const fake = makeFakeConnection({ models });
    mountPane(fake);
    await flush();
    expect(models.getModelLevels).toHaveBeenCalledWith({
      workspacePath: ".",
      historyProjectSessionId: undefined,
    });
    const trigger = byLabel("模型");
    expect(trigger.textContent).toContain("gpt-5");
    expect(trigger.textContent).toContain("高");

    click(trigger);
    await flush();
    expect(document.querySelector("[data-level-picker]")).toBeTruthy();
    click(byText("应用默认模型"));
    await flush();
    expect(apiRef.current?.draftModel).toEqual({
      providerId: "omp",
      modelId: "gpt-5",
      options: { reasoningLevel: "high" },
    });
    // No command was sent for a draft choice.
    expect(fake.send).not.toHaveBeenCalled();
  });

  it("mention sources for a draft carry the history project session id", async () => {
    const mentions = {
      readSessionTree: vi.fn(async () => []),
      searchWorkspaceFiles: vi.fn(async () => []),
    };
    const fake = makeFakeConnection({ models: fakeModels(), mentions });
    mountPane(fake);
    await act(async () => {
      apiRef.current?.setDirectory("/from-history", "sess-hist");
    });
    await flush();
    const provided = editorProps.current?.mentionSources as
      | {
          searchWorkspaceFiles?: (request: Record<string, unknown>) => Promise<unknown>;
          readSessionTree?: unknown;
        }
      | undefined;
    expect(provided?.readSessionTree).toBe(mentions.readSessionTree);
    await provided?.searchWorkspaceFiles?.({ workspacePath: "/from-history", query: "报" });
    expect(mentions.searchWorkspaceFiles).toHaveBeenCalledWith({
      workspacePath: "/from-history",
      query: "报",
      historyProjectSessionId: "sess-hist",
    });
  });
});

describe("ChatPane existing session", () => {
  it("renders snapshot title, workspace chip and rows; mention search is scoped to the session", async () => {
    const searchWorkspaceFiles = vi.fn(async () => []);
    const fake = makeFakeConnection({
      models: fakeModels(),
      mentions: { readSessionTree: vi.fn(async () => []), searchWorkspaceFiles },
    });
    mountPane(fake);
    await selectSession();
    expect(title()).toBe("会话");

    emitReady(fake, snapshotFor([headerRow(), textRow(2, "历史回复")]));
    expect(title()).toBe("测试会话");
    expect(document.querySelector(".workspace-chip")?.textContent).toContain("/project");
    expect(document.querySelector("[data-testid='timeline']")?.textContent).toContain("历史回复");
    // Session status slot is fed from the snapshot config.
    expect(document.querySelector("[data-session-status]")?.textContent).toContain("状态 model");

    const provided = editorProps.current?.mentionSources as
      | { searchWorkspaceFiles?: (request: Record<string, unknown>) => Promise<unknown> }
      | undefined;
    await provided?.searchWorkspaceFiles?.({ workspacePath: "/project", query: "x" });
    expect(searchWorkspaceFiles).toHaveBeenCalledWith({
      workspacePath: "/project",
      query: "x",
      sessionId: "sess-1",
      workspaceIdentity: "project:one",
    });
  });

  it("default-directory session chip reads 默认目录 instead of the raw dot path", async () => {
    const fake = makeFakeConnection({ models: fakeModels() });
    mountPane(fake);
    await act(async () => {
      apiRef.current?.select({
        workspacePath: ".",
        workspaceIdentity: "root:id",
        sessionId: "sess-1",
      });
    });
    await flush();
    emitReady(fake, snapshotFor([headerRow(), textRow(2)]));
    expect(document.querySelector(".workspace-chip")?.textContent).toContain("默认目录");
  });

  it("plan snapshot mounts the status panel and the variant toggle sticks", async () => {
    const fake = makeFakeConnection({ models: fakeModels() });
    mountPane(fake);
    await selectSession();
    emitReady(fake, snapshotFor([headerRow(), textRow(2)], { plan: { items: [], updatedAt: 1 } }));
    const panel = document.querySelector("[data-status-panel]");
    expect(panel?.getAttribute("data-variant")).toBe("mini");
    click(byText("展开摘要"));
    expect(document.querySelector("[data-status-panel]")?.getAttribute("data-variant")).toBe(
      "panel",
    );
    click(byText("收起摘要"));
    expect(document.querySelector("[data-status-panel]")?.getAttribute("data-variant")).toBe(
      "mini",
    );
  });

  it("composer predictions from a completed snapshot are offered on the empty draft and vanish after typing", async () => {
    const fake = makeFakeConnection({ models: fakeModels() });
    mountPane(fake);
    await selectSession();
    emitReady(
      fake,
      snapshotFor([headerRow(), textRow(2)], {
        composerPrediction: { turnId: "turn-1", choices: ["继续追问", "总结要点"] },
      }),
    );
    expect(document.querySelector("button[data-prediction='继续追问']")).toBeTruthy();
    typeText("我自己写");
    expect(document.querySelector("button[data-prediction='继续追问']")).toBeNull();
  });

  it("pending guide items from the queue are projected into the timeline, queued items are not", async () => {
    const guideItem = {
      sourceCommandId: "cmd-guide",
      queueItemId: "q-guide",
      clientId: "client-1",
      kind: "sendText" as const,
      text: "引导当前回合",
      attachments: [],
      delivery: { requested: "guide" as const, admitted: "guide" as const },
      order: { admissionSeq: 1 },
      steer: { state: "notRequested" as const },
      dispatch: { state: "queued" as const },
      admittedAt: 1,
    };
    const queuedItem = {
      ...guideItem,
      sourceCommandId: "cmd-queued",
      queueItemId: "q-queued",
      text: "排队等下一轮",
      delivery: { requested: "auto" as const, admitted: "queue" as const },
      order: { admissionSeq: 2 },
    };
    const fake = makeFakeConnection({ models: fakeModels() });
    mountPane(fake);
    await selectSession();
    emitReady(
      fake,
      snapshotFor([headerRow(), textRow(2)], {
        queuedInputs: [
          { item: guideItem, actor: "client-1" },
          { item: queuedItem, actor: "client-1" },
        ],
      }),
    );
    const pendings = document.querySelector("[data-pending-guides]");
    expect(pendings?.textContent).toContain("引导当前回合");
    expect(pendings?.textContent).not.toContain("排队等下一轮");
  });

  it("load-older fetches through the stub timeline button and prepends rows", async () => {
    const fake = makeFakeConnection({ models: fakeModels() });
    const many = [headerRow(), ...Array.from({ length: 69 }, (_, i) => textRow(i + 2))];
    fake.rowsRange.mockResolvedValueOnce({
      rows: [textRow(9, "older-nine"), textRow(10, "older-ten")],
      atRevision: 5,
      atLogEpoch: "epoch-1",
      hasMore: true,
    });
    mountPane(fake);
    await selectSession();
    emitReady(fake, snapshotFor(many));
    expect(
      document.querySelector("[data-testid='timeline']")?.getAttribute("data-can-load-older"),
    ).toBe("true");

    click(byText("加载更早消息"));
    await flush();
    expect(fake.rowsRange).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: "sess-1", beforeRowId: 11, limit: 60 }),
    );
    expect(document.querySelector("[data-testid='timeline']")?.textContent).toContain("older-nine");
  });
});

describe("ChatPane send routing", () => {
  const runningSnapshot = () =>
    snapshotFor([headerRow(), textRow(2)], {
      phase: "running",
      activeTurn: {
        controller: new AbortController(),
        work: { kind: "primaryTurn", foregroundExecutionId: "exec-1", startedAt: 1 },
      },
    });

  it("while a turn streams, ordinary input is steered with the foreground execution id", async () => {
    const fake = makeFakeConnection({ models: fakeModels() });
    mountPane(fake);
    await selectSession();
    emitReady(fake, runningSnapshot());
    expect(timelineProps.current?.sessionPhase).toBe("running");

    typeText("补充一点");
    submit();
    await flush();
    const request = fake.send.mock.calls[0]?.[0] as unknown as SendRequestLike;
    expect(request.envelope.type).toBe("sendText");
    expect(request.envelope.payload).toMatchObject({
      text: "补充一点",
      streamingBehavior: "steer",
      expectedForegroundExecutionId: "exec-1",
    });
  });

  it("enqueue routing blocks ordinary text but still lets /team through to the exit-confirmation flow", async () => {
    const fake = makeFakeConnection({
      models: fakeModels(),
      send: async (request) => {
        if (request.envelope.payload.teamExitToken) {
          return ackFor(request);
        }
        if (request.envelope.type === "sendText") {
          return ackFor(request, {
            result: {
              type: "localCommand",
              name: "team",
              output: "团队模式",
              teamExitToken: "tok-1",
            },
          });
        }
        return ackFor(request);
      },
    });
    mountPane(fake);
    await selectSession();
    const snapshot = snapshotFor([headerRow(), textRow(2)], {
      config: {
        provider: "provider",
        model: "model",
        thought: "medium",
        thoughtLevels: ["medium"],
        followupMode: "queue",
        mode: "build",
        team: { enabled: true, version: "v1" },
      },
    });
    snapshot.inputRouting = { mode: "enqueue" };
    emitReady(fake, snapshot);

    typeText("普通消息");
    expect((document.querySelector("button[data-stub-submit]") as HTMLButtonElement).disabled).toBe(
      true,
    );

    typeText("/team");
    expect((document.querySelector("button[data-stub-submit]") as HTMLButtonElement).disabled).toBe(
      false,
    );
    submit();
    await flush();
    // Exit confirmation dialog appears; confirming sends the token-carrying follow-up.
    expect(document.body.textContent).toContain("退出团队模式？");
    const teamRequest = fake.send.mock.calls[0]?.[0] as unknown as SendRequestLike;
    expect(teamRequest.envelope.payload).toMatchObject({ text: "/team", teamVersion: "v1" });

    click(byText("停止工作并退出"));
    await flush();
    const confirmRequest = fake.send.mock.calls[1]?.[0] as unknown as SendRequestLike;
    expect(confirmRequest.envelope.payload).toMatchObject({ teamExitToken: "tok-1" });
    expect(document.body.textContent).not.toContain("退出团队模式？");
  });

  it("cancelling the team-exit dialog dismisses the pending exit without a follow-up command", async () => {
    const fake = makeFakeConnection({
      models: fakeModels(),
      send: async (request) =>
        ackFor(request, {
          result: {
            type: "localCommand",
            name: "team",
            output: "团队模式",
            teamExitToken: "tok-2",
          },
        }),
    });
    mountPane(fake);
    await selectSession();
    emitReady(
      fake,
      snapshotFor([headerRow(), textRow(2)], {
        config: {
          provider: "provider",
          model: "model",
          thought: "medium",
          thoughtLevels: ["medium"],
          followupMode: "queue",
          mode: "build",
          team: { enabled: true, version: "v9" },
        },
      }),
    );
    typeText("/team");
    submit();
    await flush();
    expect(byText("取消")).toBeTruthy();
    click(byText("取消"));
    await flush();
    expect(document.body.textContent).not.toContain("退出团队模式？");
    expect(fake.send).toHaveBeenCalledTimes(1);
    expect(apiRef.current?.teamExitVersion).toBeUndefined();
  });

  it("discussion mode never opens the team-exit dialog and hides delete/directory chrome", async () => {
    const fake = makeFakeConnection({
      models: fakeModels(),
      send: async (request) =>
        ackFor(request, {
          result: {
            type: "localCommand",
            name: "team",
            output: "团队模式",
            teamExitToken: "tok-d",
          },
        }),
    });
    mountPane(fake, { discussion: true });
    await selectSession();
    emitReady(
      fake,
      snapshotFor([headerRow(), textRow(2)], {
        config: {
          provider: "provider",
          model: "model",
          thought: "medium",
          thoughtLevels: ["medium"],
          followupMode: "queue",
          mode: "build",
          team: { enabled: true, version: "v1" },
        },
      }),
    );
    expect(document.querySelector("main#chat-main")).toBeNull();
    expect(document.querySelector('[aria-label="删除会话"]')).toBeNull();
    typeText("/team");
    submit();
    await flush();
    expect(document.body.textContent).not.toContain("退出团队模式？");
    // In discussion the /team text goes out as an ordinary message (no teamVersion).
    const request = fake.send.mock.calls[0]?.[0] as unknown as SendRequestLike;
    expect(request.envelope.payload).not.toHaveProperty("teamVersion");
  });
});

describe("ChatPane stop, receipt and delete", () => {
  const runningSnapshot = () =>
    snapshotFor([headerRow(), textRow(2)], {
      phase: "running",
      activeTurn: {
        controller: new AbortController(),
        work: { kind: "primaryTurn", foregroundExecutionId: "exec-1", startedAt: 1 },
      },
    });

  it("stop button sends the stop command scoped to the foreground execution", async () => {
    const fake = makeFakeConnection({ models: fakeModels() });
    mountPane(fake);
    await selectSession();
    emitReady(fake, runningSnapshot());

    click(byLabel("停止当前任务"));
    await flush();
    const request = fake.send.mock.calls[0]?.[0] as unknown as SendRequestLike;
    expect(request.envelope.type).toBe("stop");
    expect(request.envelope.payload).toEqual({ expectedForegroundExecutionId: "exec-1" });
    expect(document.querySelector('[role="alert"]')).toBeNull();
  });

  it("rejected stop acknowledgement surfaces its message as an alert", async () => {
    const fake = makeFakeConnection({
      models: fakeModels(),
      send: async (request) =>
        ackFor(request, { status: "rejected", message: "任务已结束，无需停止" }),
    });
    mountPane(fake);
    await selectSession();
    emitReady(fake, runningSnapshot());
    click(byLabel("停止当前任务"));
    await flush();
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("任务已结束，无需停止");
  });

  it("thrown stop acknowledgement reports the unconfirmed result, and a second click while stopping sends nothing", async () => {
    const gate = deferred<never>();
    const fake = makeFakeConnection({
      models: fakeModels(),
      send: async () => gate.promise,
    });
    mountPane(fake);
    await selectSession();
    emitReady(fake, runningSnapshot());
    click(byLabel("停止当前任务"));
    await flush(2);
    const stopButton = byLabel("停止当前任务") as HTMLButtonElement;
    expect(stopButton.disabled).toBe(true);
    click(stopButton);
    await flush(2);
    expect(fake.send).toHaveBeenCalledTimes(1);

    await act(async () => {
      gate.reject(new Error("down"));
    });
    await flush();
    expect(document.querySelector('[role="alert"]')?.textContent).toContain(
      "暂时无法确认停止结果，请核对任务状态。",
    );
  });

  it("unknown receipt keeps the draft, shows the check action, and verification query completes it", async () => {
    const fake = makeFakeConnection({
      models: fakeModels(),
      send: async (request) => {
        if (request.envelope.type === "sendText") throw new Error("socket lost");
        return ackFor(request);
      },
    });
    mountPane(fake);
    await selectSession();
    emitReady(fake, snapshotFor([headerRow(), textRow(2)]));

    typeText("可能已发送的话");
    submit();
    await flush();
    expect(document.body.textContent).toContain("发送结果待确认，已保留草稿。");
    expect(apiRef.current?.draft.text).toBe("可能已发送的话");

    let inflight: SendRequestLike | undefined;
    fake.query.mockImplementationOnce(async (params) => {
      const commands = (params as { commands: Array<{ commandId: string; sessionId: string }> })
        .commands;
      inflight = {
        envelope: {
          commandId: commands[0]!.commandId,
          sessionId: commands[0]!.sessionId,
          type: "sendText",
          clientId: "client-1",
          payload: {},
        },
        workspacePath: "/project",
      } as SendRequestLike;
      return {
        results: [
          {
            key: { commandId: commands[0]!.commandId, sessionId: commands[0]!.sessionId },
            result: ackFor(inflight),
          },
        ],
      };
    });
    click(byText("核对发送回执"));
    await flush();
    expect(apiRef.current?.draft.text).toBe("");
    expect(document.body.textContent).not.toContain("发送结果待确认");
  });

  it("deleting from the pane sends revision-scoped deleteSession and returns to a fresh draft with activity callback", async () => {
    const onActivity = vi.fn();
    const fake = makeFakeConnection({ models: fakeModels() });
    mountPane(fake, { onActivity });
    await selectSession();
    emitReady(fake, snapshotFor([headerRow(), textRow(2)]));

    click(byLabel("删除会话"));
    click(byText("确认删除"));
    await flush();
    const request = fake.send.mock.calls[0]?.[0] as unknown as SendRequestLike;
    expect(request.envelope.type).toBe("deleteSession");
    expect(request.envelope.baseRevision).toBe(5);
    expect(title()).toBe("新会话");
    expect(apiRef.current?.target).toBeNull();
    expect(onActivity).toHaveBeenCalled();
  });

  it("delete trigger is disabled while the session is running (busy)", async () => {
    const fake = makeFakeConnection({ models: fakeModels() });
    mountPane(fake);
    await selectSession();
    emitReady(fake, runningSnapshot());
    const trigger = byLabel("删除会话") as HTMLButtonElement;
    expect(trigger.disabled).toBe(true);
    click(trigger);
    expect(document.body.textContent).not.toContain("将永久删除此会话");
  });
});

describe("ChatPane notices and history failure", () => {
  it("snapshot lastError renders as its own alert above the composer", async () => {
    const fake = makeFakeConnection({ models: fakeModels() });
    mountPane(fake);
    await selectSession();
    emitReady(
      fake,
      snapshotFor([headerRow(), textRow(2)], {
        lastError: {
          code: "provider.timeout",
          message: "模型调用超时",
          recoverable: true,
          at: 10,
          source: "provider",
        },
      }),
    );
    const alerts = [...document.querySelectorAll('[role="alert"]')];
    expect(alerts.some((el) => el.textContent?.includes("模型调用超时"))).toBe(true);
  });

  it("local command result for /session shows a dismiss button that clears it and refocuses the editor", async () => {
    const fake = makeFakeConnection({
      models: fakeModels(),
      send: async (request) =>
        ackFor(request, {
          result: { type: "localCommand", name: "session", output: "当前会话 sess-1" },
        }),
    });
    mountPane(fake);
    await selectSession();
    emitReady(fake, snapshotFor([headerRow(), textRow(2)]));
    typeText("/session");
    submit();
    await flush();
    expect(document.body.textContent).toContain("当前会话 sess-1");
    expect(document.body.textContent).toContain("/session");

    const dismiss = byLabel("关闭会话查询结果");
    click(dismiss);
    await flush();
    expect(document.body.textContent).not.toContain("当前会话 sess-1");
    expect(document.activeElement).toBe(textarea());
  });

  it("failed subscription shows the history error with reload; reload resubscribes and the snapshot clears it", async () => {
    const fake = makeFakeConnection({ models: fakeModels() });
    fake.subscribe.mockRejectedValueOnce(new Error("subscribe down"));
    mountPane(fake);
    await selectSession();
    await flush();
    expect(document.body.textContent).toContain("无法打开此会话，请重新加载历史。");

    click(byText("重新加载历史"));
    await flush();
    expect(fake.subscribe).toHaveBeenCalledTimes(2);
    emitReady(fake, snapshotFor([headerRow(), textRow(2, "重新加载后")]));
    expect(title()).toBe("测试会话");
    expect(document.querySelector("[data-testid='timeline']")?.textContent).toContain("重新加载后");
    expect(document.body.textContent).not.toContain("无法打开此会话");
  });

  it("returned inputs are restored into the draft and acknowledged by command id", async () => {
    const fake = makeFakeConnection({ models: fakeModels() });
    mountPane(fake);
    await selectSession();
    const snapshot = snapshotFor([headerRow(), textRow(2)]);
    snapshot.queue = {
      ...snapshot.queue,
      returnedInputs: [
        { sourceCommandId: "cmd-returned-1", text: "被退回的输入", attachments: [] },
      ] as ConversationSnapshot["queue"]["returnedInputs"],
    };
    emitReady(fake, snapshot);
    await flush();

    expect(textarea().value).toBe("被退回的输入");
    const ackRequest = fake.send.mock.calls
      .map((call) => call[0] as unknown as SendRequestLike)
      .find((request) => request.envelope.type === "acknowledgeReturnedInputs");
    expect(ackRequest?.envelope.payload).toEqual({ commandIds: ["cmd-returned-1"] });
  });

  it("switching a session model disables the composer until the acknowledgement settles", async () => {
    const gate = deferred<CommandAck>();
    let captured: SendRequestLike | undefined;
    const fake = makeFakeConnection({
      models: fakeModels(),
      send: async (request) => {
        captured = request;
        return gate.promise;
      },
    });
    mountPane(fake);
    await selectSession();
    emitReady(fake, snapshotFor([headerRow(), textRow(2)]));
    await flush();

    const trigger = byLabel("模型");
    expect(trigger.textContent).toContain("model");
    click(trigger);
    await flush();
    click(byText("应用默认模型"));
    await flush(2);
    expect(captured?.envelope.type).toBe("switchModelConfig");
    expect(captured?.envelope.baseRevision).toBe(5);
    expect((document.querySelector("button[data-stub-submit]") as HTMLButtonElement).disabled).toBe(
      true,
    );
    expect((byLabel("删除会话") as HTMLButtonElement).disabled).toBe(true);

    await act(async () => {
      gate.resolve(ackFor(captured!));
    });
    await flush();
    expect((document.querySelector("button[data-stub-submit]") as HTMLButtonElement).disabled).toBe(
      true,
    ); // still disabled: empty draft
    typeText("恢复后可发送");
    expect((document.querySelector("button[data-stub-submit]") as HTMLButtonElement).disabled).toBe(
      false,
    );
  });
});

describe("Draft receipts and history recovery through the pane", () => {
  it("uses the server-canonical session for a first attachment and releases its upload only after a definite rejection", async () => {
    type Agent = AgentConnection["agent"];
    const attachmentBeginV4 = vi.fn<Agent["attachmentBeginV4"]>(async () => ({
      state: "staging",
      nextChunkIndex: 0,
    }));
    const attachmentChunkV4 = vi.fn<Agent["attachmentChunkV4"]>(async ({ chunkIndex }) => ({
      nextChunkIndex: chunkIndex + 1,
    }));
    const attachmentCommitV4 = vi.fn<Agent["attachmentCommitV4"]>(async () => ({
      ref: "saved-notes",
    }));
    const attachmentAbortV4 = vi.fn<Agent["attachmentAbortV4"]>(async () => {});
    const fake = makeFakeConnection({
      attachments: { attachmentBeginV4, attachmentChunkV4, attachmentCommitV4, attachmentAbortV4 },
      send: async (request) => {
        if (request.envelope.type === "createSession") {
          return ackFor(request, {
            result: {
              type: "createSession",
              sessionId: "upload-session",
              workspace: sessionTarget,
            },
          });
        }
        throw new Error("send response disconnected");
      },
    });
    mountPane(fake);
    await flush();

    const bytes = new TextEncoder().encode("notes");
    const file = new File([bytes], "notes.txt", { type: "text/plain" });
    // Older jsdom File objects only provide FileReader, not the modern arrayBuffer method.
    if (!file.arrayBuffer)
      Object.defineProperty(file, "arrayBuffer", { value: async () => bytes.buffer });
    const fileInput = document.querySelector('input[type="file"]');
    if (!fileInput) throw new Error("file input missing");
    Object.defineProperty(fileInput, "files", { value: [file] });
    act(() => {
      fileInput.dispatchEvent(new Event("change", { bubbles: true }));
    });
    typeText("请查看附件");
    submit();
    await flush();

    const uploaded = attachmentBeginV4.mock.calls[0]?.[0];
    expect(uploaded).toMatchObject({
      workspacePath: sessionTarget.workspacePath,
      workspaceIdentity: sessionTarget.workspaceIdentity,
      sessionId: "upload-session",
      fileName: "notes.txt",
      totalBytes: 5,
    });
    expect(attachmentChunkV4.mock.calls[0]?.[0]).toMatchObject({
      uploadId: uploaded?.uploadId,
      dataBase64: "bm90ZXM=",
    });
    const [creation, sending] = fake.send.mock.calls.map(([request]) => request);
    expect(creation?.envelope.type).toBe("createSession");
    expect(creation?.envelope.payload).not.toHaveProperty("firstInput");
    expect(sending?.envelope).toMatchObject({
      sessionId: "upload-session",
      type: "sendText",
      payload: {
        text: "请查看附件",
        attachments: [{ ref: "saved-notes", fileName: "notes.txt", bytes: 5 }],
      },
    });
    expect(document.body.textContent).toContain("发送结果待确认");
    expect(attachmentAbortV4).not.toHaveBeenCalled();
    if (!sending) throw new Error("missing sendText command");
    const command = {
      sessionId: sending.envelope.sessionId,
      commandId: sending.envelope.commandId,
    };

    fake.query.mockResolvedValueOnce({
      results: [
        {
          key: command,
          result: ackFor(sending, {
            status: "failed",
            reasonCode: COMMAND_QUERY_UNAVAILABLE_REASON,
          }),
        },
      ],
    });
    click(byText("核对发送回执"));
    await flush();
    expect(document.body.textContent).toContain("发送结果待确认");
    expect(attachmentAbortV4).not.toHaveBeenCalled();

    fake.query.mockResolvedValueOnce({
      results: [
        { key: command, result: ackFor(sending, { status: "rejected", message: "附件不再可用" }) },
      ],
    });
    click(byText("核对发送回执"));
    await flush();
    expect(fake.query).toHaveBeenLastCalledWith({
      workspacePath: sessionTarget.workspacePath,
      workspaceIdentity: sessionTarget.workspaceIdentity,
      commands: [command],
    });
    expect(attachmentAbortV4).toHaveBeenCalledExactlyOnceWith({
      workspacePath: sessionTarget.workspacePath,
      workspaceIdentity: sessionTarget.workspaceIdentity,
      sessionId: "upload-session",
      uploadId: uploaded?.uploadId,
    });
    expect(fake.send).toHaveBeenCalledTimes(2);
    expect(title()).toBe("新会话");
    expect(textarea().value).toBe("请查看附件");
    expect(byLabel("移除附件：notes.txt")).toBeDefined();
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("附件不再可用");
  });

  it("does not navigate to a late first-send receipt after the user chooses a different project", async () => {
    const receipt = deferred<CommandAck>();
    const fake = makeFakeConnection({ send: () => receipt.promise });
    mountPane(fake);
    typeText("旧目录首发");
    submit();
    const request = fake.send.mock.calls[0]?.[0];
    if (!request) throw new Error("missing first-send command");

    act(() => {
      apiRef.current?.setDirectory("/next-project");
    });
    typeText("新目录草稿");
    await act(async () => {
      receipt.resolve(
        ackFor(request, {
          result: {
            type: "createSession",
            sessionId: "late-session",
            workspace: { workspacePath: "." },
          },
        }),
      );
    });

    expect(fake.subscribe).not.toHaveBeenCalled();
    expect(title()).toBe("新会话");
    expect(byLabel("选择项目：/next-project").textContent).toContain("/next-project");
    expect(textarea().value).toBe("新目录草稿");
  });

  it("waits for IME composition to end before merging and acknowledging returned input", async () => {
    const fake = makeFakeConnection();
    mountPane(fake);
    await selectSession();
    const snapshot = snapshotFor([headerRow(), textRow(2)], { sessionId: "sess-1" });
    emitReady(fake, snapshot);
    typeText("正在输入");
    act(() => {
      textarea().dispatchEvent(
        new CompositionEvent("compositionstart", { bubbles: true, data: "正在" }),
      );
    });
    emitReady(fake, {
      ...snapshot,
      seq: snapshot.seq + 1,
      queue: {
        ...snapshot.queue,
        returnedInputs: [
          { sourceCommandId: "ime-return", text: "退回的待发送内容", attachments: [] },
        ],
      },
    });
    await flush();
    expect(textarea().value).toBe("正在输入");
    expect(fake.send).not.toHaveBeenCalled();

    act(() => {
      textarea().dispatchEvent(
        new CompositionEvent("compositionend", { bubbles: true, data: "正在输入" }),
      );
    });
    await flush();
    expect(textarea().value).toBe("退回的待发送内容\n\n正在输入");
    expect(fake.send.mock.calls[0]?.[0].envelope).toMatchObject({
      type: "acknowledgeReturnedInputs",
      payload: { commandIds: ["ime-return"] },
    });
  });

  it("keeps readable history but blocks submit when a recovery delivery is invalid", async () => {
    const fake = makeFakeConnection();
    mountPane(fake);
    await selectSession();
    const snapshot = snapshotFor([headerRow(), textRow(2, "还可阅读的历史")]);
    emitReady(fake, snapshot);
    typeText("等待重新同步");
    expect(document.querySelector<HTMLButtonElement>("[data-stub-submit]")?.disabled).toBe(false);

    fake.emit(
      fake.wire(
        {
          topic: "conversation/sess-1",
          subscriptionId: "sub-sess-1",
          fromSeq: 0,
          toSeq: snapshot.seq + 1,
          sentAt: 1003,
          payload: { kind: "snapshot", snapshot: { ...snapshot, rows: null } },
        } as unknown as ConversationTopicFrame,
        "recovery",
      ),
    );

    expect(document.body.textContent).toContain("会话同步失败，请重新加载历史。");
    expect(document.body.textContent).toContain("还可阅读的历史");
    expect(textarea().value).toBe("等待重新同步");
    expect(document.querySelector<HTMLButtonElement>("[data-stub-submit]")?.disabled).toBe(true);
    expect(fake.resync).not.toHaveBeenCalled();
  });
});

describe("ChatPane compact chrome and child view", () => {
  it("compact header carries the directory chip, mobile nav and notices as a labelled region", async () => {
    const fake = makeFakeConnection({
      models: fakeModels(),
      send: async () => {
        throw new Error("socket lost");
      },
    });
    mountPane(fake, { compact: true });
    await flush();
    expect(document.querySelector("[data-mobile-nav]")).toBeTruthy();
    expect(document.querySelector('[aria-label="查看工作目录"]')).toBeTruthy();

    typeText("发不出去的话");
    submit();
    await flush();
    const notices = document.querySelector(".composer-notices");
    expect(notices?.getAttribute("role")).toBe("region");
    expect(notices?.getAttribute("aria-label")).toBe("聊天操作反馈");
    expect(notices?.textContent).toContain("发送结果待确认");
    expect(document.querySelector("header")?.contains(notices)).toBe(true);
  });

  it("desktop notices live above the composer, not in the header", async () => {
    const fake = makeFakeConnection({
      models: fakeModels(),
      send: async () => {
        throw new Error("socket lost");
      },
    });
    mountPane(fake);
    typeText("桌面也发不出去");
    submit();
    await flush();
    const notices = document.querySelector(".composer-notices");
    expect(notices?.textContent).toContain("发送结果待确认");
    expect(document.querySelector("header")?.contains(notices)).toBe(false);
    expect(notices?.hasAttribute("role")).toBe(false);
  });

  it("no connection disables the composer and the level trigger still renders the fallback label", async () => {
    const fake = makeFakeConnection({ models: fakeModels() });
    mountPane(fake, { connectionOverride: null });
    await flush();
    expect((document.querySelector("button[data-stub-submit]") as HTMLButtonElement).disabled).toBe(
      true,
    );
    expect(byLabel("模型").textContent).toContain("模型");
    // Mention sources disappear without a connection.
    expect(editorProps.current?.mentionSources).toBeUndefined();
    expect(editorProps.current?.enableMentionPanel).toBe(false);
  });

  it("viewing a child agent swaps in the child composer, child rows and failure notice; returning restores the parent composer", async () => {
    const fake = makeFakeConnection({ models: fakeModels() });
    const selectAgent = vi.fn((agentId: string | null) => {
      agentViewState.current.selectedAgentId = agentId;
    });
    agentViewState.current = {
      ...agentViewState.current,
      agents: [
        {
          id: "agent-1",
          label: "Reviewer",
          displayLabel: "代码审查员",
          status: "failed",
          canSend: false,
        },
      ],
      selectedAgentId: "agent-1",
      selectAgent,
      rows: [textRow(9, "child reply")],
      totalCount: 1,
      failureMessage: "子代理执行失败，未记录可确认的具体原因。",
      unavailable: true,
    };
    const view = mountPane(fake);
    await selectSession();
    emitReady(fake, snapshotFor([headerRow(), textRow(2, "parent reply")]));
    await flush();

    expect(
      document.querySelector("[data-testid='timeline']")?.getAttribute("data-session-key"),
    ).toBe("subagent:agent-1");
    expect(document.querySelector("[data-testid='timeline']")?.textContent).toContain(
      "child reply",
    );
    expect(document.querySelector("[data-child-composer]")?.textContent).toContain("代码审查员");
    // Parent composer is replaced while viewing the child.
    expect(document.querySelector("textarea[data-testid='web-chat-input']")).toBeNull();
    expect(document.body.textContent).toContain("子代理执行失败，未记录可确认的具体原因。");
    expect(document.body.textContent).toContain("此子代理的对话记录不可用。");

    click(document.querySelector('[aria-label="返回主会话"]'));
    expect(selectAgent).toHaveBeenCalledWith(null);
    view.rerender(<PaneHarness fake={fake} />);
    await flush();
    expect(document.querySelector("textarea[data-testid='web-chat-input']")).toBeTruthy();
    expect(document.querySelector("[data-testid='timeline']")?.textContent).toContain(
      "parent reply",
    );
  });

  it("child view surfaces load failure with a retry button wired to the agent view", async () => {
    const fake = makeFakeConnection({ models: fakeModels() });
    const retry = vi.fn();
    agentViewState.current = {
      ...agentViewState.current,
      selectedAgentId: "agent-1",
      agents: [
        {
          id: "agent-1",
          label: "Reviewer",
          displayLabel: "审查员",
          status: "running",
          canSend: true,
        },
      ],
      rows: [],
      error: new Error("down"),
      retry,
    };
    mountPane(fake);
    await selectSession();
    emitReady(fake, snapshotFor([headerRow(), textRow(2)]));
    await flush();
    expect(document.body.textContent).toContain("暂时无法刷新子代理对话。");
    click(byText("重新加载"));
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it("child empty states distinguish loading and unavailable", async () => {
    const fake = makeFakeConnection({ models: fakeModels() });
    agentViewState.current = {
      ...agentViewState.current,
      selectedAgentId: "agent-1",
      agents: [
        {
          id: "agent-1",
          label: "Reviewer",
          displayLabel: "审查员",
          status: "running",
          canSend: true,
        },
      ],
      rows: [],
      loading: true,
    };
    const view = mountPane(fake);
    await selectSession();
    emitReady(fake, snapshotFor([headerRow(), textRow(2)]));
    await flush();
    expect(document.body.textContent).toContain("正在读取子代理对话…");

    agentViewState.current = {
      ...agentViewState.current,
      loading: false,
      unavailable: true,
    };
    view.rerender(<PaneHarness fake={fake} />);
    await flush();
    expect(document.body.textContent).toContain("此子代理的对话记录不可用。");
  });
});
