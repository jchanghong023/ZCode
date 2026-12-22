// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "bun:test";
import {
  conversationSnapshotSchema,
  pendingInteractionSchema,
  permissionGrantCommittedReasons,
  type CommandAck,
  type CommandEnvelope,
  type ConversationSnapshot,
  type PendingInteraction,
  type PermissionRequestPayload,
  type UserInputRequestPayload,
} from "../../../packages/shared/src/zcode-protocol-v4/index.js";
import {
  getTaskUiState,
  getWorkspaceState,
  useZCodeSessionStore,
} from "../../../packages/ui/src/store/zcodeSessionStore.js";
import { updateWorkspaceState } from "../../../packages/ui/src/store/zcodeSessionStoreSelectors.js";
import {
  V4ConversationContext,
  type V4ConversationContextValue,
} from "../../../packages/ui/src/v4/V4ConversationContext.js";
import { V4InteractionDialogs } from "../../../packages/ui/src/v4/V4InteractionDialogs.js";
import { PendingCommandRegistry } from "../../../packages/ui/src/v4/pendingCommandRegistry.js";
import { pendingUserInputToElicitationRequest } from "../../../packages/ui/src/v4/pendingInteractionAdapter.js";
import { render } from "../support/render.js";
import { buttonByLabel, click, conversationHost, wrap } from "./helpers.js";

const SESSION = "interaction-session";
const WORKSPACE = "F:/interaction-dialogs";
const IDENTITY = "project:interaction-dialogs";
const CREATED = 1_800_000_000_000;
const ALLOWED = { allowed: true };

function snapshot(interactions: PendingInteraction[], sessionId = SESSION): ConversationSnapshot {
  return conversationSnapshotSchema.parse({
    protocolVersion: 1,
    sessionId,
    logEpoch: "epoch-1",
    seq: 10,
    revision: 2,
    control: {
      phase: "running",
      sessionEnded: false,
      canStop: true,
      stopState: "stoppable",
      stopTargetKind: "tool",
      activeWorks: [{ kind: "primaryTurn", startedAt: CREATED }],
      lastError: null,
      apiRetry: null,
    },
    availability: {
      fork: ALLOWED,
      compact: ALLOWED,
      switchModelConfig: ALLOWED,
      setFollowupMode: ALLOWED,
      queueEdit: ALLOWED,
      sendQueuedNow: ALLOWED,
      pauseGoal: ALLOWED,
      resumeGoal: ALLOWED,
    },
    inputRouting: { mode: "enqueue" },
    config: { provider: "glm", model: "glm-5", thought: "medium", followupMode: "queue" },
    usage: {
      contextWindow: null,
      cumulative: { inputTokens: 12, outputTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0 },
    },
    queue: { items: [], autoDrain: true },
    pendingInteractions: interactions,
    pendingCommands: [],
    backgroundWorks: [],
    goal: null,
    plan: null,
    rows: { window: [], totalCount: 0, firstRowId: null },
  });
}

function permission(over: Partial<PermissionRequestPayload> = {}): PendingInteraction {
  return pendingInteractionSchema.parse({
    kind: "permission",
    interactionId: "approve-checklist-command",
    anchorRowId: 7,
    createdAt: CREATED,
    payload: {
      kind: "permission",
      toolCallId: "call-7",
      toolName: "Bash",
      summary: "生成发布检查清单",
      detail: { input: { command: "npm run build" } },
      freeText: true,
      options: [
        { optionId: "allow-build", label: "Allow", kind: "allowOnce" },
        { optionId: "deny-build", label: "Deny", kind: "deny" },
      ],
      ...over,
    },
  });
}

function requestInput(interactionId: string, payload: Omit<UserInputRequestPayload, "kind">) {
  const input: UserInputRequestPayload = { kind: "userInput", ...payload };
  return {
    kind: "userInput",
    interactionId,
    anchorRowId: 8,
    createdAt: CREATED,
    payload: input,
  } as const;
}

const QUESTIONS = [
  {
    question: "如何发布？",
    header: "发布",
    options: [
      { value: "manual", label: "手动发布" },
      { value: "automatic", label: "自动发布" },
    ],
  },
  {
    question: "通知谁？",
    header: "通知",
    options: [
      { value: "team", label: "通知团队" },
      { value: "nobody", label: "不通知" },
    ],
  },
];

function ack(
  envelope: CommandEnvelope,
  status: CommandAck["status"],
  reasonCode?: string,
): CommandAck {
  return {
    commandId: envelope.commandId,
    status,
    revisionAtDecision: 2,
    ...(reasonCode === undefined ? {} : { reasonCode }),
  };
}

function draw(
  initialSnapshot: ConversationSnapshot | null,
  handler: V4ConversationContextValue["sendCommand"],
) {
  const commandRegistry = new PendingCommandRegistry({ storage: null });
  const { context, commands } = conversationHost(handler);
  const onCommandSettled = vi.fn<(commandId: string) => void>();
  const onPlanInteractionAccepted = vi.fn<(interactionId: string) => void>();
  const resolveRecentScope = vi.fn(async () => ({
    clientNamespace: "engineering-interaction-dialogs",
    hostId: "test-host",
    projectId: IDENTITY,
  }));
  const node = (projection: ConversationSnapshot | null) =>
    wrap(
      <V4ConversationContext.Provider value={context}>
        <V4InteractionDialogs
          sessionId={SESSION}
          workspacePath={WORKSPACE}
          workspaceIdentity={IDENTITY}
          remoteSessionId="remote-approval"
          provider="glm"
          snapshot={projection}
          commandRegistry={commandRegistry}
          onCommandSettled={onCommandSettled}
          onPlanInteractionAccepted={onPlanInteractionAccepted}
          resolveRecentScope={resolveRecentScope}
        />
      </V4ConversationContext.Provider>,
    );
  const view = render(node(initialSnapshot));
  return {
    ...view,
    project: (projection: ConversationSnapshot | null) => view.rerender(node(projection)),
    commandRegistry,
    commands,
    onCommandSettled,
    onPlanInteractionAccepted,
    resolveRecentScope,
  };
}

function enterText(field: HTMLInputElement | HTMLTextAreaElement | null, value: string) {
  if (!field) throw new Error("输入框不存在");
  act(() => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")?.set?.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function pressEnter(field: Element | null) {
  if (!field) throw new Error("输入框不存在");
  act(() => {
    field.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
    );
  });
}

function option(root: ParentNode, text: string) {
  const control = [...root.querySelectorAll<HTMLButtonElement>("button[role='option']")].find(
    (candidate) => candidate.textContent?.includes(text),
  );
  if (!control) throw new Error(`选项不存在：${text}`);
  return control;
}

function drafts() {
  return getTaskUiState(
    getWorkspaceState(useZCodeSessionStore.getState(), WORKSPACE, IDENTITY),
    SESSION,
  ).elicitationFormDraftsByRequestId;
}

beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});

afterEach(() => {
  useZCodeSessionStore.getState().removeTaskState(WORKSPACE, SESSION, IDENTITY);
  vi.unstubAllGlobals();
});

describe("V4InteractionDialogs 读取阻塞状态与简易输入", () => {
  it("不串会话和不支持的交互；等待当前会话投影后显示密码问题，换请求清空未提交文本", async () => {
    const legacy = pendingInteractionSchema.parse({
      kind: "pluginInstall",
      interactionId: "plugin-approval",
      anchorRowId: 4,
      createdAt: CREATED,
      payload: {
        kind: "pluginInstall",
        pluginId: "example-renderer@zcode-plugins-official",
        name: "示例插件",
        reason: "启用预览",
        action: "install",
        scope: "workspace",
        toolCallId: "install-call",
      },
    });
    const secret = requestInput("secret-1", {
      prompt: "输入发布密码",
      freeText: true,
      sensitive: true,
    });
    const next = requestInput("secret-2", { prompt: "输入通知邮箱", freeText: true });
    const view = draw(snapshot([secret], "previous-session"), async (envelope) =>
      ack(envelope, "accepted"),
    );
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    view.project(snapshot([legacy, secret]));
    const field = document.querySelector<HTMLInputElement>("input[aria-label='输入发布密码']")!;
    expect(field.type).toBe("password");
    enterText(field, "未提交密码");
    view.project(snapshot([next]));
    const email = document.querySelector<HTMLInputElement>("input[aria-label='输入通知邮箱']")!;
    expect(email.type).toBe("text");
    expect(email.value).toBe("");
    pressEnter(email);
    expect(view.commands).toEqual([]);
    enterText(email, "  qa@example.test  ");
    act(() => {
      email.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, isComposing: true }),
      );
      email.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      );
    });
    expect(view.commands).toEqual([]);
    expect(document.querySelector('[role="dialog"]')?.contains(email)).toBe(true);
    click(buttonByLabel(document.body, "提交"));
    await act(async () => {});
    expect(view.commands[0]).toMatchObject({
      sessionId: SESSION,
      type: "resolveInteraction",
      payload: { interactionId: "secret-2", answer: { freeText: "qa@example.test" } },
    });
    view.project(snapshot([]));
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it("在途锁住选项和文本，账本只保存摘要；拒绝后显示失败并保留文本可重试", async () => {
    const gate = Promise.withResolvers<CommandAck>();
    const input = requestInput("release-channel", {
      prompt: "请选择发布渠道",
      freeText: true,
      options: [{ optionId: "staging", label: "预发布" }],
    });
    const handler = vi
      .fn<V4ConversationContextValue["sendCommand"]>()
      .mockReturnValueOnce(gate.promise)
      .mockImplementation(async (envelope) => ack(envelope, "duplicate"));
    const view = draw(snapshot([input]), handler);
    const field = document.querySelector<HTMLInputElement>("input[aria-label='请选择发布渠道']")!;
    const staging = buttonByLabel(document.body, "预发布");
    enterText(field, "  项目专用渠道  ");
    pressEnter(field);
    expect(staging.disabled).toBe(true);
    expect(field.readOnly).toBe(true);
    click(staging);
    pressEnter(field);
    expect(view.commands).toHaveLength(1);
    const firstCommand = view.commands[0]!;
    expect(view.commandRegistry.list(SESSION)).toHaveLength(1);
    expect(JSON.stringify(view.commandRegistry.list(SESSION))).not.toContain("项目专用渠道");
    await act(async () => gate.resolve(ack(firstCommand, "rejected", "guard.interactionClosed")));
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("发送失败，请稍后重试");
    expect(field.value).toBe("  项目专用渠道  ");
    expect(staging.disabled).toBe(false);
    expect(view.commandRegistry.list(SESSION)).toEqual([]);
    click(staging);
    await act(async () => {});
    const retry = view.commands[1]!;
    expect(retry.payload).toEqual({
      interactionId: "release-channel",
      answer: { optionId: "staging" },
    });
    expect(retry.commandId).not.toBe(firstCommand.commandId);
    expect(view.onCommandSettled.mock.calls).toEqual([[firstCommand.commandId], [retry.commandId]]);
    expect(document.querySelector('[role="alert"]')).toBeNull();
  });

  it("旧请求迟到的失败回执不能解锁新请求正在提交的选项", async () => {
    const first = Promise.withResolvers<CommandAck>();
    const second = Promise.withResolvers<CommandAck>();
    const handler = vi
      .fn<V4ConversationContextValue["sendCommand"]>()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    const view = draw(
      snapshot([
        requestInput("week-one", {
          prompt: "第一周发布",
          freeText: false,
          options: [{ optionId: "on", label: "发布第一周" }],
        }),
      ]),
      handler,
    );
    click(buttonByLabel(document.body, "发布第一周"));
    view.project(
      snapshot([
        requestInput("week-two", {
          prompt: "第二周发布",
          freeText: false,
          options: [{ optionId: "off", label: "跳过第二周" }],
        }),
      ]),
    );
    const nextButton = buttonByLabel(document.body, "跳过第二周");
    click(nextButton);
    await act(async () =>
      first.resolve(ack(view.commands[0]!, "rejected", "guard.interactionClosed")),
    );
    expect(nextButton.disabled).toBe(true);
    expect(document.querySelector('[role="alert"]')).toBeNull();
    await act(async () => second.resolve(ack(view.commands[1]!, "noop", "guard.alreadyResolved")));
    expect(nextButton.disabled).toBe(false);
    expect(view.commands.map((command) => command.payload)).toEqual([
      { interactionId: "week-one", answer: { optionId: "on" } },
      { interactionId: "week-two", answer: { optionId: "off" } },
    ]);
  });
});

describe("V4InteractionDialogs 工具审批", () => {
  it("拒绝审批附带去空白的反馈，断连显示失败提示后可重新发送", async () => {
    const handler = vi
      .fn<V4ConversationContextValue["sendCommand"]>()
      .mockRejectedValueOnce(new Error("连接已断开"))
      .mockImplementation(async (envelope) => ack(envelope, "accepted"));
    const view = draw(snapshot([permission()]), handler);
    const feedback = view.container.querySelector<HTMLTextAreaElement>(
      "textarea[data-permission-feedback-option]",
    )!;
    enterText(feedback, "  先确认产物路径  ");
    act(() => feedback.focus());
    pressEnter(feedback);
    await act(async () => {});
    expect(view.container.querySelector('[role="alert"]')?.textContent).toBe(
      "审批未完成，请重试。",
    );
    expect(view.commands[0]?.payload).toEqual({
      interactionId: "approve-checklist-command",
      answer: { optionId: "deny-build", freeText: "先确认产物路径" },
    });
    pressEnter(feedback);
    await act(async () => {});
    expect(view.commands[1]?.payload).toEqual(view.commands[0]?.payload);
    expect(view.onCommandSettled).toHaveBeenCalledTimes(2);
    expect(view.container.querySelector('[role="alert"]')).toBeNull();
  });

  it("授权已提交但应答失败时提示用原模式重试；不给结果改写模式的机会", async () => {
    const gate = Promise.withResolvers<CommandAck>();
    const handler = vi
      .fn<V4ConversationContextValue["sendCommand"]>()
      .mockReturnValueOnce(gate.promise)
      .mockImplementation(async (envelope) => ack(envelope, "rejected", "guard.interactionClosed"));
    const view = draw(
      snapshot([
        permission({
          modeSwitch: "choose",
          fullAccessOption: {
            optionId: "fullAccess",
            kind: "custom",
            label: "Full access",
          },
        }),
      ]),
      handler,
    );
    const modeButton = () =>
      document.querySelector<HTMLButtonElement>('[data-testid="permission-allow-switch"]')!;
    click(modeButton());
    expect(view.commands[0]?.payload).toEqual({
      interactionId: "approve-checklist-command",
      answer: { optionId: "allowAndSwitchGuarded" },
    });
    expect(buttonByLabel(view.container, "确认").disabled).toBe(true);
    click(modeButton());
    expect(view.commands).toHaveLength(1);
    await act(async () =>
      gate.resolve(ack(view.commands[0]!, "failed", permissionGrantCommittedReasons.guarded)),
    );
    expect(view.resolveRecentScope).toHaveBeenCalledExactlyOnceWith(SESSION);
    expect(view.container.querySelector('[role="alert"]')?.textContent).toContain(
      "请再次点击该模式的批准选项，完成本次审批。",
    );
    click(modeButton());
    await act(async () => {});
    expect(view.commands[1]?.payload).toEqual(view.commands[0]?.payload);
  });
});

describe("V4InteractionDialogs 分题问答", () => {
  it("先于自动结束状态到达的作答会在投影就绪后补发一次暂停，再提交全部答案并清除草稿", async () => {
    const input = requestInput("release-questions", {
      prompt: "发布问答",
      freeText: true,
      toolName: "AskUserQuestion",
      questions: QUESTIONS,
    });
    const view = draw(snapshot([input]), async (envelope) => ack(envelope, "accepted"));
    click(option(view.container, "手动发布"));
    await act(async () => {});
    expect(view.container.textContent).toContain("通知谁？");
    expect(drafts()[input.interactionId]?.questionIndex).toBe(1);
    expect(view.commands).toEqual([]);
    const now = Date.now();
    view.project(
      snapshot([
        {
          ...input,
          autoResolution: {
            state: "visibleCountdown",
            startedAt: now,
            visibleAt: now,
            deadlineAt: now + 30_000,
          },
        },
      ]),
    );
    await act(async () => {});
    expect(view.commands.map(({ type, payload }) => ({ type, payload }))).toEqual([
      { type: "snoozeInteractionAutoResolution", payload: { interactionId: input.interactionId } },
    ]);
    click(option(view.container, "通知团队"));
    await act(async () => {});
    expect(view.commands).toHaveLength(2);
    expect(view.commands[1]).toMatchObject({
      type: "resolveInteraction",
      payload: {
        interactionId: input.interactionId,
        answer: {
          action: "accept",
          content: { answers: { "如何发布？": "manual", "通知谁？": "team" } },
        },
      },
    });
    expect(drafts()[input.interactionId]).toBeUndefined();
  });

  it("暂停请求遭拒后下一次点击倒计时可以重试，不会错误地提交问答", async () => {
    const input = requestInput("retry-snooze", {
      prompt: "发布问答",
      freeText: true,
      toolName: "AskUserQuestion",
      questions: QUESTIONS,
    });
    const now = Date.now();
    const handler = vi
      .fn<V4ConversationContextValue["sendCommand"]>()
      .mockImplementationOnce(async (envelope) =>
        ack(envelope, "rejected", "guard.snoozeUnavailable"),
      )
      .mockImplementation(async (envelope) => ack(envelope, "duplicate"));
    const view = draw(
      snapshot([
        {
          ...input,
          autoResolution: {
            state: "visibleCountdown",
            startedAt: now,
            visibleAt: now,
            deadlineAt: now + 30_000,
          },
        },
      ]),
      handler,
    );
    const countdown = view.container.querySelector("[data-elicitation-countdown-seconds]");
    click(countdown);
    await act(async () => {});
    click(countdown);
    await act(async () => {});
    expect(view.commands.map((command) => [command.type, command.payload])).toEqual([
      ["snoozeInteractionAutoResolution", { interactionId: "retry-snooze" }],
      ["snoozeInteractionAutoResolution", { interactionId: "retry-snooze" }],
    ]);
    expect(view.container.textContent).toContain("如何发布？");
  });

  it("错位投影不能清理本会话草稿，正确投影恢复草稿并淘汰已失效请求", () => {
    const input = requestInput("restore-release-draft", {
      prompt: "发布问答",
      freeText: true,
      questions: QUESTIONS,
    });
    const mark = useZCodeSessionStore.getState().setTaskElicitationFormDraft;
    mark(
      WORKSPACE,
      SESSION,
      input.interactionId,
      {
        questionIndex: 0,
        drafts: { "0:如何发布？": { selectedValues: [], customAnswer: "仅周五发布" } },
      },
      IDENTITY,
    );
    mark(WORKSPACE, SESSION, "answered-elsewhere", { questionIndex: 0, drafts: {} }, IDENTITY);
    const view = draw(snapshot([], "different-session"), async (envelope) =>
      ack(envelope, "accepted"),
    );
    expect(drafts()["answered-elsewhere"]).toBeDefined();
    view.project(snapshot([input]));
    expect(view.container.querySelector("textarea")?.value).toBe("仅周五发布");
    expect(drafts()["answered-elsewhere"]).toBeUndefined();
  });

  it("Bot 对同一请求的分题进度覆盖 renderer 草稿；其它请求的进度不能串进来", () => {
    const input = requestInput("bot-progress", {
      prompt: "发布问答",
      freeText: true,
      questions: QUESTIONS,
    });
    const progress = pendingUserInputToElicitationRequest(SESSION, input)!;
    const setBotProgress = (requestId: string) => {
      act(() =>
        useZCodeSessionStore.setState((state) =>
          updateWorkspaceState(
            state,
            WORKSPACE,
            (workspace) => ({
              ...workspace,
              taskUiByTaskId: {
                ...workspace.taskUiByTaskId,
                [SESSION]: {
                  ...getTaskUiState(workspace, SESSION),
                  elicitationRequest: {
                    ...progress,
                    requestId,
                    currentQuestionIndex: 1,
                    answerDrafts: { "如何发布？": ["manual"] },
                  },
                },
              },
            }),
            IDENTITY,
          ),
        ),
      );
    };
    setBotProgress("another-request");
    const view = draw(snapshot([input]), async (envelope) => ack(envelope, "accepted"));
    expect(view.container.textContent).toContain("如何发布？");
    setBotProgress(input.interactionId);
    expect(view.container.textContent).toContain("通知谁？");
  });

  it("计划审批只有成功回执才通知宿主；拒绝后可重新批准", async () => {
    const interaction = requestInput("approve-implementation-plan", {
      prompt: "计划已写好",
      freeText: false,
      toolName: " ExitPlanMode ",
      schema: { interaction: "plan_approval", toolName: "ExitPlanMode" },
      questions: [
        {
          question: "实施发布计划？",
          header: "计划",
          options: [{ value: "approve", label: "批准实施" }],
        },
      ],
    });
    const handler = vi
      .fn<V4ConversationContextValue["sendCommand"]>()
      .mockImplementationOnce(async (envelope) => ack(envelope, "rejected", "guard.planChanged"))
      .mockImplementation(async (envelope) => ack(envelope, "accepted"));
    const view = draw(snapshot([interaction]), handler);
    expect(view.container.textContent).toContain("实施计划");
    click(buttonByLabel(view.container, "提交"));
    await act(async () => {});
    expect(view.onPlanInteractionAccepted).not.toHaveBeenCalled();
    click(buttonByLabel(view.container, "提交"));
    await act(async () => {});
    expect(view.onPlanInteractionAccepted).toHaveBeenCalledExactlyOnceWith(
      interaction.interactionId,
    );
    expect(view.commands[1]?.payload).toMatchObject({
      interactionId: interaction.interactionId,
      answer: { action: "accept", content: { answer: "approve" } },
    });
  });
});
