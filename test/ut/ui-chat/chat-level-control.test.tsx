// @vitest-environment jsdom
import { act } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ModelLevelsView } from "@zcode/client/agent";
import { ChatLevelControl } from "../../../packages/web/src/chat/ChatLevelControl.js";
import type { AgentConnection } from "../../../packages/web/src/chat/useAgentConnection.js";
import type { useChatInput } from "../../../packages/web/src/chat/useChatInput.js";
import type { useConversation } from "../../../packages/web/src/chat/useConversation.js";
import { render } from "../support/render.js";
import {
  ackFor,
  deferred,
  flush,
  levelPickerProps,
  resetStubs,
  type SendRequestLike,
} from "./support.js";

vi.mock("@/v4/ChatLevelPicker.js", async (importOriginal) => {
  const stubs = await import("./support.js");
  return stubs.withOverrides(await importOriginal(), {
    ChatLevelPicker: stubs.StubChatLevelPicker,
  });
});

const VIEW: ModelLevelsView = {
  revision: "rev-1",
  roles: ["default", "smol"],
  levels: {
    default: { providerId: "omp", modelId: "gpt-5", thought: "high" },
    smol: null,
  },
  unavailable: { smol: "unconfigured" },
  models: [
    {
      roles: ["default", "smol"],
      providerId: "omp",
      modelId: "gpt-5",
      thoughts: ["high"],
      defaultThought: "high",
    },
    {
      roles: ["default", "smol"],
      providerId: "zai",
      modelId: "glm-5",
      thoughts: ["default", "low"],
      defaultThought: "default",
    },
  ],
};

const target = {
  workspacePath: "/proj",
  workspaceIdentity: "proj:1",
  sessionId: "sess-1",
};

interface FakeInputOverrides {
  target?: typeof target | null;
  draftModel?: {
    providerId: string;
    modelId: string;
    options?: { reasoningLevel?: string };
  } | null;
  draftRoleModels?: Record<string, string>;
  directory?: string;
  historyProjectSessionId?: string;
}

function fakeInput(overrides: FakeInputOverrides = {}) {
  return {
    target: overrides.target === undefined ? null : overrides.target,
    draftModel: overrides.draftModel ?? null,
    draftRoleModels: overrides.draftRoleModels,
    directory: overrides.directory ?? "/proj",
    historyProjectSessionId: overrides.historyProjectSessionId,
    setDraftModel: vi.fn(),
    setDraftRoleModels: vi.fn(),
  } as unknown as ReturnType<typeof useChatInput>;
}

function fakeConversation(snapshot?: Record<string, unknown>) {
  return (snapshot === undefined
    ? { statusSnapshot: undefined }
    : { statusSnapshot: snapshot }) as unknown as ReturnType<typeof useConversation>;
}

function sessionSnapshot(overrides: Record<string, unknown> = {}) {
  return {
    revision: 41,
    config: {
      provider: "zai",
      model: "glm-5",
      thought: "low",
      modelOverridden: true,
      modelSelection: { providerId: "zai", modelId: "glm-5", options: { reasoningLevel: "low" } },
      roleModels: { smol: "omp/gpt-5" },
      ...overrides,
    },
  };
}

function fakeConnection(
  options: {
    send?: (request: SendRequestLike) => Promise<unknown>;
    getModelLevels?: () => Promise<ModelLevelsView>;
    getSessionModelLevels?: () => Promise<ModelLevelsView>;
  } = {},
) {
  const send = vi.fn(options.send ?? (async (request: SendRequestLike) => ackFor(request)));
  const models = {
    getModelLevels: vi.fn(options.getModelLevels ?? (async () => VIEW)),
    getSessionModelLevels: vi.fn(options.getSessionModelLevels ?? (async () => VIEW)),
  };
  const connection = {
    clientId: "client-1",
    agent: { sendConversationCommandV4: send },
    models,
  } as unknown as AgentConnection;
  return { connection, send, models };
}

interface HarnessProps {
  input?: ReturnType<typeof useChatInput>;
  connection?: AgentConnection | null;
  conversation?: ReturnType<typeof useConversation>;
  disabled?: boolean;
  setPending?: (pending: boolean) => void;
  showDefaults?: boolean;
}

function mount(props: HarnessProps = {}) {
  const pendingCalls: boolean[] = [];
  const setPending =
    props.setPending ??
    ((value: boolean) => {
      pendingCalls.push(value);
    });
  const view = render(
    <ChatLevelControl
      input={props.input ?? fakeInput()}
      connection={props.connection === undefined ? fakeConnection().connection : props.connection}
      conversation={props.conversation ?? fakeConversation()}
      disabled={props.disabled ?? false}
      setPending={setPending}
      compact={false}
      showDefaults={props.showDefaults ?? false}
    />,
  );
  return { view, pendingCalls };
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
    throw new Error(`button "${text}" missing; body=${document.body.textContent?.slice(0, 300)}`);
  return el;
}

function trigger(): HTMLElement {
  const el = document.querySelector<HTMLElement>('button[aria-label="模型"]');
  if (!el) throw new Error("model trigger missing");
  return el;
}

async function openPicker() {
  click(trigger());
  await flush(4);
}

function pickerError(): string {
  return document.querySelector("[data-level-error]")?.textContent ?? "";
}

beforeEach(() => {
  resetStubs();
  localStorage.clear();
});

describe("ChatLevelControl draft mode", () => {
  it("previews the draft model from getModelLevels with trimmed directory and history scope", async () => {
    const { connection, models } = fakeConnection();
    mount({
      connection,
      input: fakeInput({ directory: "  /work/x  ", historyProjectSessionId: "sess-hist" }),
    });
    await flush();
    expect(models.getModelLevels).toHaveBeenCalledWith({
      workspacePath: "/work/x",
      historyProjectSessionId: "sess-hist",
    });
    expect(trigger().textContent).toContain("gpt-5");
    expect(trigger().textContent).toContain("高");
  });

  it("blank directory skips the preview load and disables loading in the picker", async () => {
    const { connection, models } = fakeConnection();
    mount({ connection, input: fakeInput({ directory: "   " }) });
    await flush();
    expect(models.getModelLevels).not.toHaveBeenCalled();
    expect(trigger().textContent?.trim()).toBe("模型");

    await openPicker();
    expect(levelPickerProps.current?.load).toBeUndefined();
    expect(levelPickerProps.current?.disabled).toBe(true);
  });

  it("applying draft choices only mutates draft state and never sends a command", async () => {
    const input = fakeInput({ draftRoleModels: { slow: "zai/glm:medium" } });
    const { connection, send } = fakeConnection();
    mount({ connection, input });
    await flush();
    await openPicker();

    click(byText("应用默认模型"));
    await flush();
    expect(
      (input as unknown as { setDraftModel: ReturnType<typeof vi.fn> }).setDraftModel,
    ).toHaveBeenCalledWith({
      providerId: "omp",
      modelId: "gpt-5",
      options: { reasoningLevel: "high" },
    });

    click(byText("恢复默认模型"));
    await flush();
    expect(
      (input as unknown as { setDraftModel: ReturnType<typeof vi.fn> }).setDraftModel,
    ).toHaveBeenLastCalledWith(null);

    click(byText("应用角色模型"));
    await flush();
    expect(
      (input as unknown as { setDraftRoleModels: ReturnType<typeof vi.fn> }).setDraftRoleModels,
    ).toHaveBeenCalledWith({ slow: "zai/glm:medium", smol: "omp/gpt-5:high" });

    click(byText("清除角色模型"));
    await flush();
    expect(
      (input as unknown as { setDraftRoleModels: ReturnType<typeof vi.fn> }).setDraftRoleModels,
    ).toHaveBeenLastCalledWith({ slow: "zai/glm:medium" });
    expect(send).not.toHaveBeenCalled();
  });

  it("draft load overlays draft main/role selections onto the resolved view", async () => {
    const input = fakeInput({
      draftModel: { providerId: "zai", modelId: "glm-5", options: { reasoningLevel: "low" } },
      draftRoleModels: { smol: "zai/glm-5" },
    });
    const { connection } = fakeConnection();
    mount({ connection, input });
    await flush();
    await openPicker();

    click(byText("加载模型视图"));
    await flush();
    const output = document.querySelector("[data-level-load]")?.textContent ?? "";
    const view = JSON.parse(output) as ModelLevelsView;
    expect(view.levels.default).toEqual({ providerId: "zai", modelId: "glm-5", thought: "low" });
    expect(view.levels.smol).toEqual({ providerId: "zai", modelId: "glm-5", thought: "default" });
    expect(view.unavailable?.smol).toBeUndefined();
    // No server-provided inherited map: the pristine levels are reported as inherited.
    expect(view.inherited?.default).toEqual(VIEW.levels.default);
  });

  it("preview loads stop while the picker is open or defaults are shown, and resume on close", async () => {
    const { connection, models } = fakeConnection();
    mount({ connection });
    await flush();
    expect(models.getModelLevels).toHaveBeenCalledTimes(1);

    await openPicker();
    await flush();
    expect(models.getModelLevels).toHaveBeenCalledTimes(1);

    click(byText("关闭模型选择"));
    await flush();
    expect(models.getModelLevels).toHaveBeenCalledTimes(2);
  });

  it("a late response for the old project cannot replace the new project's preview", async () => {
    const oldPreview = deferred<ModelLevelsView>();
    const newChoice = { providerId: "zai", modelId: "glm-5", thought: "low" };
    const getModelLevels = vi
      .fn()
      .mockReturnValueOnce(oldPreview.promise)
      .mockResolvedValueOnce({ ...VIEW, levels: { ...VIEW.levels, default: newChoice } });
    const { connection } = fakeConnection({ getModelLevels });
    const setPending = vi.fn();
    const conversation = fakeConversation();
    const control = (directory: string) => (
      <ChatLevelControl
        input={fakeInput({ directory })}
        conversation={conversation}
        connection={connection}
        disabled={false}
        setPending={setPending}
        compact={false}
        showDefaults={false}
      />
    );
    const view = render(control("/first"));
    await flush();
    view.rerender(control("/second"));
    await flush();
    expect(getModelLevels).toHaveBeenLastCalledWith({
      workspacePath: "/second",
      historyProjectSessionId: undefined,
    });
    expect(trigger().textContent).toContain("glm-5 · 低");

    await act(async () => {
      oldPreview.resolve(VIEW);
    });
    expect(trigger().textContent).toContain("glm-5 · 低");
    expect(trigger().textContent).not.toContain("gpt-5");
  });

  it("showDefaults suppresses the draft preview load entirely", async () => {
    const { connection, models } = fakeConnection();
    mount({ connection, showDefaults: true });
    await flush();
    expect(models.getModelLevels).not.toHaveBeenCalled();
    expect(trigger().textContent?.trim()).toBe("模型");
  });
});

describe("ChatLevelControl session mode", () => {
  it("label comes from the snapshot config; picker scope carries the session identity", async () => {
    const { connection, models } = fakeConnection();
    mount({
      connection,
      input: fakeInput({ target }),
      conversation: fakeConversation(sessionSnapshot()),
    });
    await flush();
    expect(trigger().textContent).toContain("glm-5");
    expect(trigger().textContent).toContain("低");
    expect(models.getSessionModelLevels).not.toHaveBeenCalled();

    await openPicker();
    expect(levelPickerProps.current?.scopeKey).toBe(
      JSON.stringify(["/proj", "proj:1", "sess-1", undefined]),
    );
  });

  it("applying the default sends switchModelConfig at the snapshot revision and toggles pending", async () => {
    const { connection, send } = fakeConnection();
    const { pendingCalls } = mount({
      connection,
      input: fakeInput({ target }),
      conversation: fakeConversation(sessionSnapshot()),
    });
    await flush();
    await openPicker();
    click(byText("应用默认模型"));
    await flush();

    const request = send.mock.calls[0]?.[0] as unknown as SendRequestLike;
    expect(request.envelope.type).toBe("switchModelConfig");
    expect(request.envelope.sessionId).toBe("sess-1");
    expect(request.envelope.baseRevision).toBe(41);
    expect(request.envelope.payload).toEqual({
      provider: "omp",
      model: "gpt-5",
      thought: "high",
    });
    expect(pendingCalls).toEqual([true, false]);
    expect(pickerError()).toBe("");
  });

  it("restoring the default sends the snapshot config identity with restoreDefault", async () => {
    const { connection, send } = fakeConnection();
    mount({
      connection,
      input: fakeInput({ target }),
      conversation: fakeConversation(sessionSnapshot()),
    });
    await flush();
    await openPicker();
    click(byText("恢复默认模型"));
    await flush();
    const request = send.mock.calls[0]?.[0] as unknown as SendRequestLike;
    expect(request.envelope.payload).toEqual({
      provider: "zai",
      model: "glm-5",
      thought: "low",
      restoreDefault: true,
    });
  });

  it("role apply sends switchRoleModels with merged map; clearing removes the role", async () => {
    const { connection, send } = fakeConnection();
    mount({
      connection,
      input: fakeInput({ target }),
      conversation: fakeConversation(sessionSnapshot()),
    });
    await flush();
    await openPicker();

    click(byText("应用角色模型"));
    await flush();
    let request = send.mock.calls[0]?.[0] as unknown as SendRequestLike;
    expect(request.envelope.type).toBe("switchRoleModels");
    expect(request.envelope.payload).toEqual({
      roleModels: { smol: "omp/gpt-5:high" },
    });

    click(byText("清除角色模型"));
    await flush();
    request = send.mock.calls[1]?.[0] as unknown as SendRequestLike;
    expect(request.envelope.payload).toEqual({ roleModels: {} });
  });

  it("rejected acknowledgement surfaces its message in the picker and settles pending", async () => {
    const { connection } = fakeConnection({
      send: async (request) =>
        ackFor(request, { status: "rejected", message: "会话已变更，请重新读取" }),
    });
    const { pendingCalls } = mount({
      connection,
      input: fakeInput({ target }),
      conversation: fakeConversation(sessionSnapshot()),
    });
    await flush();
    await openPicker();
    click(byText("应用默认模型"));
    await flush();
    expect(pickerError()).toBe("会话已变更，请重新读取");
    expect(pendingCalls).toEqual([true, false]);
  });

  it("disabled control and missing connection reject applies before any command", async () => {
    const { connection, send } = fakeConnection();
    mount({
      connection,
      input: fakeInput({ target }),
      conversation: fakeConversation(sessionSnapshot()),
      disabled: true,
    });
    await flush();
    await openPicker();
    click(byText("应用默认模型"));
    await flush();
    expect(pickerError()).toBe("当前会话暂时不能更改模型。");
    expect(send).not.toHaveBeenCalled();
  });

  it("session apply before the snapshot arrives reports 会话仍在载入", async () => {
    const { connection, send } = fakeConnection();
    mount({
      connection,
      input: fakeInput({ target }),
      conversation: fakeConversation(),
    });
    await flush();
    await openPicker();
    click(byText("应用默认模型"));
    await flush();
    expect(pickerError()).toBe("会话仍在载入。");
    expect(send).not.toHaveBeenCalled();
  });

  it("offline picker exposes no model loader and refuses to apply a choice", async () => {
    mount({ connection: null, input: fakeInput({ target }) });
    await openPicker();
    expect(levelPickerProps.current?.load).toBeUndefined();
    click(byText("应用默认模型"));
    await flush();
    expect(pickerError()).toBe("当前会话暂时不能更改模型。");
  });

  it("session load calls getSessionModelLevels with workspace identity and session id", async () => {
    const { connection, models } = fakeConnection();
    mount({
      connection,
      input: fakeInput({ target }),
      conversation: fakeConversation(sessionSnapshot()),
    });
    await flush();
    await openPicker();
    click(byText("加载模型视图"));
    await flush();
    expect(models.getSessionModelLevels).toHaveBeenCalledWith({
      workspacePath: "/proj",
      workspaceIdentity: "proj:1",
      sessionId: "sess-1",
    });
    const output = document.querySelector("[data-level-load]")?.textContent ?? "";
    expect(JSON.parse(output).levels.default.modelId).toBe("gpt-5");
  });

  it("overridden and thoughtIsDefault callbacks reflect session and draft intent", async () => {
    const { connection } = fakeConnection();
    mount({
      connection,
      input: fakeInput({ target }),
      conversation: fakeConversation(
        sessionSnapshot({ roleModels: { smol: "omp/gpt-5", fast: "omp/gpt-5:high" } }),
      ),
    });
    await flush();
    await openPicker();
    const props = levelPickerProps.current as unknown as {
      overridden: (role: string) => boolean;
      thoughtIsDefault: (role: string, choice: unknown) => boolean;
    };
    expect(props.overridden("default")).toBe(true);
    expect(props.overridden("smol")).toBe(true);
    expect(props.overridden("slow")).toBe(false);
    expect(
      props.thoughtIsDefault("default", { providerId: "zai", modelId: "glm-5", thought: "low" }),
    ).toBe(false);
    expect(
      props.thoughtIsDefault("smol", { providerId: "omp", modelId: "gpt-5", thought: "default" }),
    ).toBe(true);
    expect(
      props.thoughtIsDefault("fast", { providerId: "omp", modelId: "gpt-5", thought: "high" }),
    ).toBe(false);
  });

  it("draft thoughtIsDefault follows the draft reasoningLevel intent", async () => {
    const { connection } = fakeConnection();
    mount({
      connection,
      input: fakeInput({
        draftModel: { providerId: "omp", modelId: "gpt-5", options: { reasoningLevel: "default" } },
      }),
    });
    await flush();
    await openPicker();
    const props = levelPickerProps.current as unknown as {
      overridden: (role: string) => boolean;
      thoughtIsDefault: (role: string, choice: unknown) => boolean;
    };
    expect(props.overridden("default")).toBe(true);
    expect(
      props.thoughtIsDefault("default", { providerId: "omp", modelId: "gpt-5", thought: "high" }),
    ).toBe(true);
  });
});
