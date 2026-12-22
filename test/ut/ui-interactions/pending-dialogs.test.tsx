// @vitest-environment jsdom
import { act } from "react";
import { afterEach, expect, it, onTestFinished, vi } from "bun:test";
import {
  permissionRequestPayloadSchema,
  userInputRequestPayloadSchema,
  type CommandAck,
  type CommandEnvelope,
  type PendingInteraction,
  type PermissionRequestPayload,
  type UserInputRequestPayload,
} from "../../../packages/shared/src/zcode-protocol-v4/index.js";
import type { IServiceAccessor } from "../../../packages/services/src/index.js";
import { ServiceProvider } from "../../../packages/ui/src/hooks/useServices.js";
import { getDisconnectedRemoteServices } from "../../../packages/ui/src/hooks/useWorkspaceServices.js";
import { ZCodeIntlProvider } from "../../../packages/ui/src/i18n/IntlProvider.js";
import {
  getTaskUiState,
  getWorkspaceState,
  useZCodeSessionStore,
} from "../../../packages/ui/src/store/zcodeSessionStore.js";
import {
  V4ConversationContext,
  type V4ConversationContextValue,
} from "../../../packages/ui/src/v4/V4ConversationContext.js";
import { V4InteractionDialogs } from "../../../packages/ui/src/v4/V4InteractionDialogs.js";
import { PendingCommandRegistry } from "../../../packages/ui/src/v4/pendingCommandRegistry.js";
import { SessionDataLayer } from "../../../packages/ui/src/v4/sessionDataLayer.js";
import {
  pendingPermissionToDialogRequest,
  pendingUserInputToElicitationRequest,
  pendingUserInputToViewModel,
} from "../../../packages/ui/src/v4/pendingInteractionAdapter.js";
import { render } from "../support/render.js";
import { FakeTransport, makeSnapshot } from "../ui-session/fakeTransport.js";

const SESSION = "pending-v4-integration";
const WORKSPACE = "/pending-v4-integration";
const CREATED = 1_800_000_000_000;
const origin = {
  kind: "subagent",
  agentId: "agent-release",
  agentType: "验收员",
  childSessionId: "child-release",
  parentSessionId: SESSION,
  description: "发布清单验收",
} as const;

function permission(interactionId: string, overrides: Partial<PermissionRequestPayload> = {}) {
  return {
    kind: "permission",
    interactionId,
    anchorRowId: 12,
    createdAt: CREATED,
    payload: permissionRequestPayloadSchema.parse({
      kind: "permission",
      toolCallId: "call-release",
      toolName: "Bash",
      summary: "读取发布清单",
      detail: null,
      options: [
        { optionId: "allow", label: "Allow", kind: "allowOnce" },
        { optionId: "deny", label: "Deny", kind: "deny" },
      ],
      ...overrides,
    }),
  } as const;
}

function input(interactionId: string, payload: Omit<UserInputRequestPayload, "kind">) {
  return {
    kind: "userInput",
    interactionId,
    anchorRowId: 13,
    createdAt: CREATED,
    payload: userInputRequestPayloadSchema.parse({ kind: "userInput", ...payload }),
  } as const;
}

it("权限适配保留权威应答和来源，旧式长期授权按第一个有效字段生成原样规则", () => {
  const detail = {
    command: "   ",
    url: 4,
    file_path: "/release/checklist.md",
    path: "/not-the-authorized-path",
  };
  const request = pendingPermissionToDialogRequest(
    SESSION,
    permission("file-permission", {
      toolName: "Read",
      detail,
      freeText: true,
      origin,
      display: { kind: "resume_workflow_run", runId: "release-check" },
      modeSwitch: "fullAccessOnly",
      fullAccessOption: {
        optionId: "fullAccess",
        kind: "custom",
        label: "Switch and continue",
        response: { decision: "escalate" },
      },
      options: [
        { optionId: "project", kind: "allowAlways", label: "Always Allow" },
        { optionId: "once", kind: "allowOnce", label: "Allow" },
        { optionId: "deny", kind: "deny", label: "Deny" },
        {
          optionId: "from-authority",
          kind: "allowAlways",
          label: "Use redacted input",
          response: {
            decision: "modify",
            modifiedInput: { file_path: "/release/redacted.md" },
          },
        },
      ],
    }),
  );
  expect(request).toMatchObject({
    description: "读取发布清单",
    freeText: true,
    origin,
    display: { kind: "resume_workflow_run", runId: "release-check" },
    raw: detail,
  });
  expect(request.options).toEqual([
    {
      optionId: "project",
      kind: "allowAlways",
      name: "Always Allow",
      response: {
        decision: "allow",
        permissionUpdates: [
          {
            behavior: "allow",
            type: "addRules",
            rules: [{ toolName: "Read", ruleContent: "/release/checklist.md" }],
          },
        ],
      },
    },
    { optionId: "once", kind: "allowOnce", name: "Allow", response: { decision: "allow" } },
    { optionId: "deny", kind: "deny", name: "Deny", response: { decision: "deny" } },
    {
      optionId: "from-authority",
      kind: "allowAlways",
      name: "Use redacted input",
      response: {
        decision: "modify",
        modifiedInput: { file_path: "/release/redacted.md" },
      },
    },
    {
      optionId: "fullAccess",
      kind: "custom",
      name: "Switch and continue",
      response: { decision: "escalate" },
    },
  ]);
});

it("旧快照缺少审批详情时留住工具关联；仅显式完全访问能力合成独立选项且不当作普通放行", () => {
  const legacy = permission("legacy", {
    detail: null,
    options: [{ optionId: "workspace", kind: "allowAlways", label: "Allow in this project" }],
  });
  const ordinary = pendingPermissionToDialogRequest(SESSION, legacy);
  expect(ordinary.raw).toEqual({ toolCallId: "call-release", toolName: "Bash" });
  expect(ordinary.options).toEqual([
    {
      optionId: "workspace",
      kind: "allowAlways",
      name: "Allow in this project",
      response: {
        decision: "allow",
        permissionUpdates: [{ behavior: "allow", type: "addRules", rules: [{ toolName: "Bash" }] }],
      },
    },
  ]);
  const upgraded = pendingPermissionToDialogRequest(SESSION, {
    ...legacy,
    payload: { ...legacy.payload, modeSwitch: "fullAccessOnly" },
  });
  expect(upgraded.options).toEqual([
    ...ordinary.options,
    { optionId: "fullAccess", kind: "custom", name: "Full access", response: { decision: "deny" } },
  ]);
  expect(upgraded.freeText).toBeUndefined();
});

it("空分题回退简易输入；有效分题保留多选、进度、来源及显式 schema", () => {
  const simple = input("password", {
    prompt: "发布凭据",
    freeText: true,
    sensitive: true,
    questions: [],
  });
  expect(pendingUserInputToElicitationRequest(SESSION, simple)).toBeNull();
  expect(pendingUserInputToViewModel(simple)).toEqual({
    interactionId: "password",
    prompt: "发布凭据",
    freeText: true,
    sensitive: true,
    options: [],
  });
  const choices = [
    { value: "runbook", label: "操作手册", preview: "# 发布步骤" },
    { value: "notes", label: "变更记录" },
  ];
  const structured = input("documents", {
    prompt: "不是题目标题",
    freeText: true,
    origin,
    traceId: "trace-release",
    questions: [
      { question: "附加哪些文档？", header: "发布资料", multiSelect: true, options: choices },
    ],
    currentQuestionIndex: 0,
    answerDrafts: { "附加哪些文档？": ["notes"] },
    input: { legacy: true },
    schema: { type: "object", properties: { document: { type: "string" } } },
  });
  const projected = pendingUserInputToElicitationRequest(SESSION, structured);
  expect(projected).toMatchObject({
    requestId: "documents",
    traceId: "trace-release",
    origin,
    message: "附加哪些文档？",
    header: "发布资料",
    multiSelect: true,
    options: choices,
    currentQuestionIndex: 0,
    answerDrafts: { "附加哪些文档？": ["notes"] },
    schema: structured.payload.schema,
  });
  const legacy = input("legacy-docs", {
    prompt: "旧式选项",
    freeText: false,
    input: { legacy: true },
    questions: [{ question: "附加清单？", header: "资料", options: [] }],
  });
  expect(pendingUserInputToElicitationRequest(SESSION, legacy)).toMatchObject({
    traceId: SESSION,
    schema: { legacy: true },
  });
});

function mount(
  pending: PendingInteraction[],
  handle: V4ConversationContextValue["sendCommand"],
  withModel = false,
) {
  const transport = new FakeTransport();
  transport.sendCommandImpl = handle;
  const wire = transport.asTransport();
  const layer = new SessionDataLayer({ transport: wire });
  onTestFinished(() => layer.dispose());
  const unavailable = async (): Promise<never> => {
    throw new Error("此场景不支持该调用");
  };
  const context: V4ConversationContextValue = {
    layer,
    sendCommand: transport.sendCommand.bind(transport),
    attachmentPut: unavailable,
    attachmentRead: wire.attachmentRead.bind(wire),
    attachmentReadRange: wire.attachmentReadRange.bind(wire),
  };
  const commandRegistry = new PendingCommandRegistry({ storage: null });
  const disconnected = getDisconnectedRemoteServices();
  const services: IServiceAccessor = {
    aiReqService: disconnected.aiReqService,
    fileService: disconnected.fileService,
    settingService: disconnected.settingService,
    broadcastService: disconnected.broadcastService,
    zcodeAgentService: disconnected.zcodeAgentService,
    modelSelectionService: {
      getView: async () => ({
        revision: 1,
        providers: [
          {
            providerId: "team",
            providerName: "团队模型",
            config: {
              access: {
                type: "zhipu-account",
                accountType: "zai",
                mode: "start-plan",
                entitled: true,
              },
            },
            models: [
              {
                modelId: "release-model",
                config: {
                  properties: { inputFormat: { supportsImage: false } },
                  optionSpecs: { reasoningLevel: { values: [] } },
                },
              },
            ],
          },
        ],
      }),
      getSessionModelLevels: unavailable,
    },
  };
  const resolveRecentScope = async () => ({
    clientNamespace: "engineering",
    hostId: "isolated",
    projectId: "release",
  });
  const node = (interactions: PendingInteraction[]) => {
    const snapshot = makeSnapshot(SESSION, [], {
      pendingInteractions: interactions,
      config: withModel
        ? {
            provider: "glm",
            model: "effective-model",
            thought: "medium",
            mode: "build",
            followupMode: "queue",
            modelSelection: { providerId: "team", modelId: "release-model" },
          }
        : null,
    });
    return (
      <ZCodeIntlProvider>
        <ServiceProvider services={services}>
          <V4ConversationContext.Provider value={context}>
            <V4InteractionDialogs
              sessionId={SESSION}
              workspacePath={WORKSPACE}
              snapshot={snapshot}
              commandRegistry={commandRegistry}
              resolveRecentScope={resolveRecentScope}
            />
          </V4ConversationContext.Provider>
        </ServiceProvider>
      </ZCodeIntlProvider>
    );
  };
  const view = render(node(pending));
  return {
    ...view,
    project: (interactions: PendingInteraction[]) => view.rerender(node(interactions)),
    commands: transport.sentCommands,
    registry: commandRegistry,
  };
}

function button(root: ParentNode, selector: string) {
  const node = root.querySelector<HTMLButtonElement>(selector);
  if (!node) throw new Error(`找不到按钮 ${selector}`);
  return node;
}

function ack(command: CommandEnvelope, status: CommandAck["status"]): CommandAck {
  return { commandId: command.commandId, status, revisionAtDecision: 1 };
}

function confirm(root: ParentNode) {
  const node = [...root.querySelectorAll<HTMLButtonElement>("button")].find(
    (candidate) => candidate.textContent?.trim() === "确认",
  );
  if (!node) throw new Error("找不到确认按钮");
  return node;
}

function click(node: HTMLElement) {
  act(() => node.click());
}

function pendingDraft(id: string) {
  return getTaskUiState(getWorkspaceState(useZCodeSessionStore.getState(), WORKSPACE), SESSION)
    .elicitationFormDraftsByRequestId[id];
}

afterEach(() => {
  useZCodeSessionStore.getState().removeTaskState(WORKSPACE, SESSION);
});

it("连续工具审批：新请求在途时，前一条失败回执不能解锁按钮或污染错误提示", async () => {
  const first = Promise.withResolvers<CommandAck>();
  const second = Promise.withResolvers<CommandAck>();
  const view = mount(
    [permission("before")],
    vi
      .fn<V4ConversationContextValue["sendCommand"]>()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise),
  );
  click(confirm(view.container));
  view.project([permission("after", { origin, summary: "检查签收结果" })]);
  const source = view.container.querySelector('[data-interaction-origin-badge="subagent"]');
  expect(source?.textContent).toContain("发布清单验收");
  expect(source?.getAttribute("title")).toContain("验收员");
  const next = confirm(view.container);
  expect(next.disabled).toBe(false);
  click(next);
  expect(next.disabled).toBe(true);
  await act(async () => first.resolve(ack(view.commands[0]!, "rejected")));
  expect(next.disabled).toBe(true);
  expect(view.container.querySelector('[role="alert"]')).toBeNull();
  await act(async () => second.resolve(ack(view.commands[1]!, "rejected")));
  expect(next.disabled).toBe(false);
  expect(view.container.querySelector('[role="alert"]')?.textContent).toBe("审批未完成，请重试。");
  expect(view.commands.map((command) => command.payload)).toEqual([
    { interactionId: "before", answer: { optionId: "allow" } },
    { interactionId: "after", answer: { optionId: "allow" } },
  ]);
  expect(view.registry.list(SESSION)).toEqual([]);
});

it("工作流审批显示会话选定模型；改过的并发仅随批准发出，换请求后拒绝不携带调整内容", async () => {
  const workflow = (id: string) =>
    permission(id, {
      toolName: "CreateWorkflow",
      detail: {
        name: "发布检查",
        max_concurrency: 3,
        adjustable_settings: { subagent_model: true, concurrency_ceiling: 5 },
      },
    });
  const gate = Promise.withResolvers<CommandAck>();
  const view = mount(
    [workflow("approve-run")],
    vi
      .fn<V4ConversationContextValue["sendCommand"]>()
      .mockReturnValueOnce(gate.promise)
      .mockImplementation(async (command) => ack(command, "accepted")),
    true,
  );
  const increase = () =>
    button(view.container, '[data-testid="workflow-permission-settings-bound-increase"]');
  const value = () =>
    view.container.querySelector<HTMLInputElement>(
      '[data-testid="workflow-permission-settings-bound-value"]',
    )?.value;
  await act(async () => {});
  expect(view.container.textContent).toContain("运行此工作流？");
  const model = button(
    view.container,
    '[data-testid="workflow-permission-settings-model-trigger"]',
  );
  expect(model.textContent).toContain("release-model");
  expect(model.textContent).not.toContain("effective-model");
  expect(value()).toBe("3");
  click(increase());
  expect(value()).toBe("4");
  click(confirm(view.container));
  expect(increase().disabled).toBe(true);
  expect(view.commands[0]?.payload).toEqual({
    interactionId: "approve-run",
    answer: { optionId: "allow", content: { max_concurrency: 4 } },
  });
  expect(JSON.stringify(view.registry.list(SESSION))).not.toContain("max_concurrency");
  await act(async () => gate.resolve(ack(view.commands[0]!, "accepted")));
  await act(async () => view.project([workflow("deny-run")]));
  expect(value()).toBe("3");
  click(increase());
  click(button(view.container, '[role="option"][data-permission-option-kind="rejectOnce"]'));
  click(confirm(view.container));
  await act(async () => {});
  expect(view.commands[1]?.payload).toEqual({
    interactionId: "deny-run",
    answer: { optionId: "deny" },
  });
});

it("分题手动放弃不泄漏草稿；失败保持输入，重试成功后才清理本地草稿", async () => {
  const request = input("abandon-release", {
    prompt: "补充发布资料",
    freeText: true,
    questions: [
      { question: "补充发布备注？", header: "备注", options: [{ value: "none", label: "不填" }] },
    ],
  });
  const view = mount(
    [request],
    vi
      .fn<V4ConversationContextValue["sendCommand"]>()
      .mockImplementationOnce(async (command) => ack(command, "rejected"))
      .mockImplementation(async (command) => ack(command, "accepted")),
  );
  const field = view.container.querySelector<HTMLTextAreaElement>("textarea")!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(
      field,
      "未提交的发布备注",
    );
    field.dispatchEvent(new Event("input", { bubbles: true }));
    field.focus();
  });
  expect(pendingDraft(request.interactionId)?.drafts["0:补充发布备注？"]?.customAnswer).toBe(
    "未提交的发布备注",
  );
  const decline = () =>
    act(() =>
      field.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      ),
    );
  decline();
  await act(async () => {});
  expect(view.commands[0]?.payload).toEqual({
    interactionId: request.interactionId,
    answer: { action: "decline" },
  });
  expect(field.value).toBe("未提交的发布备注");
  expect(pendingDraft(request.interactionId)).toBeDefined();
  decline();
  await act(async () => {});
  expect(view.commands.map((command) => command.payload)).toEqual(
    Array.from({ length: 2 }, () => ({
      interactionId: request.interactionId,
      answer: { action: "decline" },
    })),
  );
  expect(pendingDraft(request.interactionId)).toBeUndefined();
});
