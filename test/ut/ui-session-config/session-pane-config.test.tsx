// @vitest-environment jsdom
import { act } from "react";
import { beforeEach, describe, expect, it, vi } from "bun:test";
import {
  createDefaultWebAppSettings,
  type ModelLevelsView,
} from "../../../packages/services/src/index.js";
import type { ModelSelectionViewInput } from "../../../packages/shared/src/model-selection-view.js";
import type {
  CommandAck,
  CommandEnvelope,
  ConversationSnapshot,
} from "../../../packages/shared/src/zcode-protocol-v4/index.js";
import type { ChatLevelPickerProps } from "../../../packages/ui/src/v4/ChatLevelPicker.js";
import type { ConversationComposerProps } from "../../../packages/ui/src/v4/ConversationComposer.js";
import { SessionPane, type SessionPaneProps } from "../../../packages/ui/src/v4/SessionPane.js";
import { render } from "../support/render.js";
import { FakeTransport, installDomStubs, makeSnapshot } from "../ui-session/fakeTransport.js";
import { flushAsync, makeFakeServices, SessionHarness, until } from "../ui-session/harness.js";

const ports = vi.hoisted(() => ({
  composer: undefined as ConversationComposerProps | undefined,
  picker: undefined as ChatLevelPickerProps | undefined,
  toast: vi.fn(),
}));
vi.mock("@/v4/ConversationComposer.js", () => ({
  ConversationComposer: (props: ConversationComposerProps) => {
    ports.composer = props;
    return props.boundModelPicker ?? null;
  },
}));
vi.mock("@/v4/ChatLevelPicker.js", () => ({
  ChatLevelPicker: (props: ChatLevelPickerProps) => {
    ports.picker = props;
    return null;
  },
}));
vi.mock("@/components/ui/toast.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  toast: ports.toast,
}));

installDomStubs();
beforeEach(() => {
  ports.composer = undefined;
  ports.picker = undefined;
  ports.toast.mockClear();
  localStorage.clear();
});

const currentModel = { provider: "provider-1", model: "model-1" };
const target = { providerId: "provider-1", modelId: "model-2" };
const levels: ModelLevelsView = {
  revision: "levels-a",
  roles: ["default", "task"],
  levels: {},
  models: [],
};
const switchFailed = "切换连接失败，请重新选择后重试。";
const selection = (modelId: string, reasoningLevel: string) => ({
  providerId: "provider-1",
  modelId,
  options: { reasoningLevel },
});

function viewFor(id: string, revision = 10, config: Partial<ConversationSnapshot["config"]> = {}) {
  const snapshot = makeSnapshot(id, [], { revision, seq: revision });
  return {
    ...snapshot,
    config: { ...snapshot.config, modelSelection: selection("model-1", "medium"), ...config },
  };
}

function setup(
  transport: FakeTransport,
  props: Partial<SessionPaneProps> = {},
  initialServices = servicesFor(),
) {
  let services = initialServices;
  let pane: SessionPaneProps = {
    paneId: "config",
    sessionId: "model-a",
    workspacePath: "/config-ws",
    ...props,
  };
  const node = () => (
    <SessionHarness transport={transport} services={services}>
      <SessionPane {...pane} />
    </SessionHarness>
  );
  const view = render(node());
  return {
    ...view,
    update(next: Partial<SessionPaneProps>, nextServices = services) {
      pane = { ...pane, ...next };
      services = nextServices;
      view.rerender(node());
    },
  };
}

function servicesFor(followupMode?: "guide" | "queue") {
  const services = makeFakeServices();
  const getView = services.modelSelectionService.getView;
  const getSessionModelLevels = vi.fn(async () => levels);
  return {
    ...services,
    settingService: followupMode
      ? {
          ...services.settingService,
          get: async () => ({
            ...createDefaultWebAppSettings(),
            zcodeInteractionBehavior: followupMode,
          }),
        }
      : services.settingService,
    modelSelectionService: {
      ...services.modelSelectionService,
      getSessionModelLevels,
      getView: async (input?: ModelSelectionViewInput) => {
        const view = await getView();
        return {
          ...view,
          effectiveSelection: input?.selection ?? view.effectiveSelection,
          providers: view.providers.map((provider) => ({
            ...provider,
            models: provider.models.flatMap((model) => [model, { ...model, modelId: "model-2" }]),
          })),
        };
      },
    },
  };
}

function composer() {
  if (!ports.composer) throw new Error("没有可用的会话输入栏");
  return ports.composer;
}

function picker() {
  if (!ports.picker) throw new Error("没有可用的会话模型选择器");
  return ports.picker;
}

async function ready(id: string, revision = 10) {
  await until(
    () =>
      ports.composer?.sessionId === id &&
      ports.composer.snapshot?.sessionId === id &&
      ports.composer.snapshot.revision === revision &&
      ports.composer.modelSelectionState?.status === "ready" &&
      ports.composer.disabled !== true,
    `${id} 的会话投影和模型目录就绪`,
  );
}

function ack(
  command: CommandEnvelope,
  status: CommandAck["status"],
  revisionAtDecision: number,
  reasonCode?: string,
): CommandAck {
  return { commandId: command.commandId, status, revisionAtDecision, reasonCode };
}

function configurationCommands(transport: FakeTransport) {
  return transport.sentCommands.map(({ type, sessionId, baseRevision, payload }) => ({
    type,
    sessionId,
    baseRevision,
    payload,
  }));
}

function chooseModel(provider = target.providerId, model = target.modelId, thought?: string) {
  return composer().onSelectModel(provider, model, currentModel, thought);
}

function expectDraftSelection(model: string, effort: string) {
  expect(composer().draftConfig?.modelSelection).toEqual(selection(model, effort));
}

describe("SessionPane 会话选模与配置 CAS", () => {
  it("选模自动取目标最高档；等候确认时不更新草稿，按 stale 裁决版本重试后才生效", async () => {
    const transport = new FakeTransport();
    transport.setSnapshot("model-a", viewFor("model-a"));
    const decision = Promise.withResolvers<CommandAck>();
    transport.sendCommandImpl = async (command) =>
      command.baseRevision === 10 ? ack(command, "stale", 17) : decision.promise;
    setup(transport);
    await ready("model-a");

    let choice: void | Promise<void>;
    await act(async () => {
      choice = chooseModel();
    });
    expect(composer().modelSelectionPending).toBe(true);
    expect(composer().submissionReady).toBe(false);
    expectDraftSelection("model-1", "medium");
    expect(ports.toast).not.toHaveBeenCalled();
    expect(configurationCommands(transport)).toEqual(
      [10, 17].map((baseRevision) => ({
        type: "switchModelConfig",
        sessionId: "model-a",
        baseRevision,
        payload: { provider: "provider-1", model: "model-2", thought: "high" },
      })),
    );
    const retry = transport.sentCommands.at(-1)!;
    expect(retry.commandId).not.toBe(transport.sentCommands[0]?.commandId);

    await act(async () => {
      decision.resolve(ack(retry, "accepted", 18));
      await choice;
    });
    expectDraftSelection("model-2", "high");
    expect(composer().submissionReady).toBe(true);
    expect(composer().modelSelectionPending).toBe(false);
    expect(ports.toast).toHaveBeenCalledExactlyOnceWith(
      expect.stringMatching(/已从 .*model-1.* 切换至 .*model-2/),
    );
  });

  it("三次版本冲突后放弃切换；下一次主动调整原模型档位仍能成功", async () => {
    const transport = new FakeTransport();
    transport.setSnapshot("model-a", viewFor("model-a"));
    transport.sendCommandImpl = async (command) =>
      ack(command, "stale", (command.baseRevision ?? 0) + 2);
    setup(transport);
    await ready("model-a");

    await act(async () => {
      await chooseModel();
    });
    expect(transport.sentCommands.map((command) => command.baseRevision)).toEqual([10, 12, 14]);
    expectDraftSelection("model-1", "medium");
    expect(composer().modelSelectionPending).toBe(false);
    expect(ports.toast).toHaveBeenCalledExactlyOnceWith(switchFailed);

    await act(async () => {
      transport.emitSnapshot("model-a", viewFor("model-a", 16));
    });
    await ready("model-a", 16);
    transport.sendCommandImpl = async (command) => ack(command, "noop", 16);
    await act(async () => {
      await composer().onSelectThought("low", currentModel);
    });
    expect(configurationCommands(transport).slice(3)).toEqual([
      {
        type: "switchModelConfig",
        sessionId: "model-a",
        baseRevision: 16,
        payload: { ...currentModel, thought: "low" },
      },
    ]);
    expectDraftSelection("model-1", "low");
    expect(ports.toast).toHaveBeenCalledTimes(1);
  });

  it.each(["rejected", "disconnect"] as const)(
    "%s 不提交草稿；未登记模型不请求 Host",
    async (failure) => {
      const transport = new FakeTransport();
      transport.setSnapshot("model-a", viewFor("model-a"));
      transport.sendCommandImpl = async (command) => {
        if (failure === "disconnect") throw new Error("ECONNRESET");
        return ack(command, "rejected", 10, "fault.command.capabilityUnsupported");
      };
      setup(transport);
      await ready("model-a");

      await act(async () => {
        await chooseModel("", "retired-model");
      });
      expect(transport.sentCommands).toEqual([]);
      expect(ports.toast).toHaveBeenCalledExactlyOnceWith(switchFailed);
      ports.toast.mockClear();

      await act(async () => {
        await chooseModel("", "model-2", "low");
      });
      expect(configurationCommands(transport)).toEqual([
        {
          type: "switchModelConfig",
          sessionId: "model-a",
          baseRevision: 10,
          payload: { provider: "provider-1", model: "model-2", thought: "low" },
        },
      ]);
      expectDraftSelection("model-1", "medium");
      expect(composer().modelSelectionPending).toBe(false);
      expect(composer().submissionReady).toBe(true);
      expect(ports.toast).toHaveBeenCalledExactlyOnceWith(switchFailed);
    },
  );

  it("切到另一会话不继承 pending；迟到的 ACK 不改写任一草稿，也不遗留 pending", async () => {
    const transport = new FakeTransport();
    transport.setSnapshot("model-a", viewFor("model-a"));
    transport.setSnapshot("model-b", viewFor("model-b", 20));
    const old = Promise.withResolvers<CommandAck>();
    transport.sendCommandImpl = async (command) =>
      command.sessionId === "model-a" ? old.promise : ack(command, "duplicate", 21);
    const view = setup(transport);
    await ready("model-a");

    let first: Promise<void> | void;
    await act(async () => {
      first = chooseModel();
    });
    const request = transport.sentCommands[0]!;
    expect(composer().modelSelectionPending).toBe(true);
    view.update({ sessionId: "model-b" });
    await ready("model-b", 20);
    expect(composer().modelSelectionPending).toBe(false);
    expect(composer().submissionReady).toBe(true);
    expectDraftSelection("model-1", "medium");

    await act(async () => {
      old.resolve(ack(request, "accepted", 11));
      await first;
    });
    expectDraftSelection("model-1", "medium");
    expect(ports.toast).not.toHaveBeenCalled();
    await act(async () => {
      await composer().onSelectThought("high", currentModel);
    });
    expectDraftSelection("model-1", "high");
    expect(
      transport.sentCommands.map(({ sessionId, baseRevision }) => [sessionId, baseRevision]),
    ).toEqual([
      ["model-a", 10],
      ["model-b", 20],
    ]);
    view.update({ sessionId: "model-a" });
    await ready("model-a");
    expect(composer().modelSelectionPending).toBe(false);
    expectDraftSelection("model-1", "medium");
  });
});

describe("SessionPane 会话角色档位", () => {
  const boundProps: Partial<SessionPaneProps> = {
    loadConversationCommands: () => Promise.resolve({ commands: [] }),
    conversationAgentView: {
      agent: null,
      target: { sessionId: "model-a", workspacePath: "/config-ws" },
    },
  };

  it("按当前工作区和会话读取档位；修改或移除单个角色时保留隐藏角色", async () => {
    const transport = new FakeTransport();
    const roleModels = {
      task: "provider-1/model-2",
      slow: "other/slow:high",
      hidden: "other/hidden",
    };
    const initial = viewFor("model-a", 10, {
      modelOverridden: true,
      roleModels,
      modelSelection: selection("model-1", "default"),
    });
    transport.setSnapshot("model-a", initial);
    const services = servicesFor();
    const { container } = setup(
      transport,
      { ...boundProps, workspaceIdentity: "local:config" },
      services,
    );
    await ready("model-a");
    await act(async () => {
      container.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]')!.click();
    });
    expect(picker().open).toBe(true);
    expect(picker().disabled).toBe(false);
    expect(await picker().load?.()).toBe(levels);
    expect(services.modelSelectionService.getSessionModelLevels).toHaveBeenCalledExactlyOnceWith({
      sessionId: "model-a",
      workspacePath: "/config-ws",
      workspaceIdentity: "local:config",
    });
    const defaultChoice = { ...target, modelId: "model-1", thought: "default" };
    expect(picker().overridden("default")).toBe(true);
    expect(picker().thoughtIsDefault?.("default", defaultChoice)).toBe(true);
    expect(picker().thoughtIsDefault?.("default", { ...target, thought: "default" })).toBe(false);
    expect(picker().thoughtIsDefault?.("task", { ...target, thought: "default" })).toBe(true);
    expect(
      picker().thoughtIsDefault?.("slow", {
        providerId: "other",
        modelId: "slow",
        thought: "default",
      }),
    ).toBe(false);
    expect(picker().overridden("smol")).toBe(false);

    const refreshBefore = picker().refreshKey;
    await act(async () => {
      await picker().apply("task", { ...target, thought: "high" });
    });
    const updated = { ...roleModels, task: "provider-1/model-2:high" };
    await act(async () => {
      transport.emitSnapshot(
        "model-a",
        viewFor("model-a", 11, { ...initial.config, roleModels: updated }),
      );
    });
    await ready("model-a", 11);
    expect(picker().refreshKey).not.toBe(refreshBefore);
    expect(picker().thoughtIsDefault?.("task", { ...target, thought: "default" })).toBe(false);
    await act(async () => {
      await picker().apply("task", null);
    });
    const retained = { slow: roleModels.slow, hidden: roleModels.hidden };
    await act(async () => {
      transport.emitSnapshot(
        "model-a",
        viewFor("model-a", 12, { ...initial.config, roleModels: retained }),
      );
    });
    await ready("model-a", 12);
    expect(picker().overridden("task")).toBe(false);
    await act(async () => {
      await picker().apply("smol", { ...target, thought: "default" });
    });
    expect(configurationCommands(transport)).toEqual([
      {
        type: "switchRoleModels",
        sessionId: "model-a",
        baseRevision: 10,
        payload: { roleModels: updated },
      },
      {
        type: "switchRoleModels",
        sessionId: "model-a",
        baseRevision: 11,
        payload: { roleModels: retained },
      },
      {
        type: "switchRoleModels",
        sessionId: "model-a",
        baseRevision: 12,
        payload: { roleModels: { ...retained, smol: "provider-1/model-2" } },
      },
    ]);
  });

  it("默认模型档位冲突要求重新读取而不自动重试，区分业务拒绝与恢复缺省", async () => {
    const transport = new FakeTransport();
    transport.setSnapshot("model-a", viewFor("model-a"));
    const statuses = ["stale", "rejected", "duplicate"] as const;
    let decisions = 0;
    transport.sendCommandImpl = async (command) =>
      ack(command, statuses[decisions++] ?? "failed", 23, "fault.command.capabilityUnsupported");
    setup(transport, boundProps);
    await ready("model-a");
    await act(async () => {
      await expect(picker().apply("default", { ...target, thought: "" })).rejects.toThrow(
        "会话已更新，请重新读取后再修改模型。",
      );
    });
    expect(transport.sentCommands).toHaveLength(1);
    expectDraftSelection("model-1", "medium");

    await act(async () => {
      transport.emitSnapshot("model-a", viewFor("model-a", 23));
    });
    await ready("model-a", 23);
    await act(async () => {
      await expect(picker().apply("default", { ...target, thought: "high" })).rejects.toThrow(
        "当前服务暂不支持此操作。",
      );
      await picker().apply("default", null);
    });
    expect(configurationCommands(transport)).toEqual([
      {
        type: "switchModelConfig",
        sessionId: "model-a",
        baseRevision: 10,
        payload: { provider: "provider-1", model: "model-2", thought: "default" },
      },
      {
        type: "switchModelConfig",
        sessionId: "model-a",
        baseRevision: 23,
        payload: { provider: "provider-1", model: "model-2", thought: "high" },
      },
      {
        type: "switchModelConfig",
        sessionId: "model-a",
        baseRevision: 23,
        payload: { ...currentModel, thought: "medium", restoreDefault: true },
      },
    ]);
  });
});

describe("SessionPane 权限、计划和追加模式", () => {
  it("草稿预热后用预热会话版本同步追加设置，不改写模型或协作模式", async () => {
    const transport = new FakeTransport();
    transport.setSnapshot("prewarm", viewFor("prewarm"));
    transport.sendCommandImpl = async (command) =>
      command.type === "createSession"
        ? {
            ...ack(command, "accepted", 0),
            result: { type: "createSession", sessionId: "prewarm" },
          }
        : ack(command, "accepted", 11);
    setup(transport, { sessionId: null }, servicesFor("guide"));
    await until(
      () =>
        ports.composer?.snapshot?.sessionId === "prewarm" &&
        ports.composer.submissionReady === true &&
        transport.sentCommands.some(({ type }) => type === "setFollowupMode"),
      "草稿预热及追加模式同步",
    );

    await act(async () => {
      transport.emitSnapshot("prewarm", viewFor("prewarm", 11, { followupMode: "guide" }));
    });
    expect(composer().draftMode).toBe(true);
    expect(composer().snapshot?.config.followupMode).toBe("guide");
    expect(composer().createSubmissionFromComposer?.()).toMatchObject({
      mode: "build",
      planEnabled: false,
      modelSelection: selection("model-1", "medium"),
    });
    expect(transport.sentCommands).toHaveLength(2);
    expect(configurationCommands(transport)[1]).toEqual({
      type: "setFollowupMode",
      sessionId: "prewarm",
      baseRevision: 10,
      payload: { mode: "guide" },
    });
  });

  it("手动切换只改下次提交，权限授权投影独立更新模式而不覆盖计划和草稿正文", async () => {
    const transport = new FakeTransport();
    transport.setSnapshot("model-a", viewFor("model-a"));
    setup(transport);
    await ready("model-a");
    await act(async () => {
      composer().updateComposerContent({ text: "正在编辑的需求" });
      composer().onSwitchMode("edit");
      composer().onSwitchMode("plan");
    });
    expect(composer().createSubmissionFromComposer?.()).toMatchObject({
      mode: "edit",
      planEnabled: true,
    });
    expect(composer().snapshot?.config.mode).toBe("build");
    expect(transport.sentCommands).toEqual([]);

    const grant = { interactionId: "grant-new" };
    await act(async () => {
      transport.emitSnapshot(
        "model-a",
        viewFor("model-a", 11, { mode: "guarded", permissionGrant: grant }),
      );
    });
    expect(composer().createSubmissionFromComposer?.()).toMatchObject({
      mode: "guarded",
      planEnabled: true,
    });
    expect(composer().composerDraft.text).toBe("正在编辑的需求");
    await act(async () => {
      composer().onSwitchMode("plan-off");
      composer().onSwitchMode("auto");
      transport.emitSnapshot(
        "model-a",
        viewFor("model-a", 12, { mode: "yolo", permissionGrant: grant }),
      );
    });
    expect(composer().createSubmissionFromComposer?.()).toMatchObject({
      mode: "guarded",
      planEnabled: false,
    });
    expect(composer().composerDraft.text).toBe("正在编辑的需求");
    expect(transport.sentCommands).toEqual([]);
  });

  it("应用追加设置只向匹配的会话同步一次，权威投影追上后不重复下发", async () => {
    const transport = new FakeTransport();
    transport.setSnapshot("model-a", viewFor("model-a"));
    transport.setSnapshot("model-b", viewFor("model-b", 20));
    const view = setup(transport, {}, servicesFor("queue"));
    await ready("model-a");
    expect(transport.sentCommands).toEqual([]);

    const guide = servicesFor("guide");
    view.update({}, guide);
    await until(() => transport.sentCommands.length === 1, "同步引导模式");
    await act(async () => {
      transport.emitSnapshot("model-a", viewFor("model-a", 11, { followupMode: "guide" }));
    });
    await ready("model-a", 11);
    view.update({ focused: false }, guide);
    await flushAsync(2);
    expect(configurationCommands(transport)).toEqual([
      {
        type: "setFollowupMode",
        sessionId: "model-a",
        baseRevision: 10,
        payload: { mode: "guide" },
      },
    ]);

    view.update(
      { sessionId: "model-b", loadConversationCommands: () => Promise.resolve({ commands: [] }) },
      guide,
    );
    await ready("model-b", 20);
    expect(composer().snapshot?.config.followupMode).toBe("queue");
    expect(transport.sentCommands).toHaveLength(1);
  });
});

describe("SessionPane 重连归属", () => {
  it("旧会话准备完成不能重试新目标；新会话可自行恢复订阅", async () => {
    const transport = new FakeTransport();
    transport.setSnapshot("model-b", viewFor("model-b", 20));
    transport.subscribeError = new Error("fault.subscription.boom");
    const prepare = Promise.withResolvers<void>();
    const guard = vi
      .fn<(isCurrent: () => boolean) => Promise<void>>()
      .mockImplementationOnce(() => prepare.promise)
      .mockResolvedValue(undefined);
    const view = setup(transport, { onBeforeReconnect: guard });
    const retry = () =>
      view.container.querySelector<HTMLButtonElement>('[data-testid="v4-retry-subscribe"]');
    await until(() => retry() !== null, "旧会话显示重连");
    await act(async () => {
      retry()!.click();
      retry()!.click();
    });
    expect(guard).toHaveBeenCalledTimes(1);
    const isOldTargetCurrent = guard.mock.calls[0]![0];
    expect(isOldTargetCurrent()).toBe(true);

    view.update({ sessionId: "model-b" });
    await until(() => transport.subscribeCalls.length === 2 && retry() !== null, "新会话显示重连");
    transport.subscribeError = null;
    await act(async () => {
      prepare.resolve();
    });
    expect(isOldTargetCurrent()).toBe(false);
    expect(transport.subscribeCalls.map(({ topic }) => topic)).toEqual([
      "conversation/model-a",
      "conversation/model-b",
    ]);
    expect(retry()).not.toBeNull();

    await act(async () => {
      retry()!.click();
    });
    await ready("model-b", 20);
    expect(transport.subscribeCalls.map(({ topic }) => topic)).toEqual([
      "conversation/model-a",
      "conversation/model-b",
      "conversation/model-b",
    ]);
    expect(retry()).toBeNull();
  });
});
