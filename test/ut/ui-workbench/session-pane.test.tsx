// @vitest-environment jsdom
import { act, createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "bun:test";
import type { IZCodeAgentService } from "../../../packages/services/src/zcode-agent/zcodeAgent.js";
import type { SessionPaneProps } from "../../../packages/ui/src/v4/SessionPane.js";
import { AIReqSessionPane } from "../../../packages/ui/src/aireq/conversation/AIReqSessionPane.js";
import { makeSnapshot, userRow } from "../ui-session/fakeTransport.js";
import { render } from "../support/render.js";
import {
  Providers,
  buttonByLabel,
  click,
  flush,
  initEmployee,
  makeSource,
  polyfillDom,
  withAIReq,
} from "./helpers.js";
import { useAIReq, type AIReqContextValue } from "../../../packages/ui/src/aireq/AIReqContext.js";
import { AIReqWorkspaceActiveContext } from "../../../packages/ui/src/aireq/shell/AIReqWorkspaceActiveContext.js";

polyfillDom();

type CommandCatalog = NonNullable<IZCodeAgentService["getConversationCommandCatalog"]>;

const sessionBox = vi.hoisted(() => ({
  props: null as SessionPaneProps | null,
  rpcReady: false,
  catalog: vi.fn<CommandCatalog>(),
}));

vi.mock("../../../packages/ui/src/hooks/useWorkspaceServices.js", () => ({
  useWorkspaceServicesResolution: () => ({
    services: { zcodeAgentService: { getConversationCommandCatalog: sessionBox.catalog } },
    rpcReady: sessionBox.rpcReady,
  }),
}));

vi.mock("../../../packages/ui/src/v4/SessionPane.js", () => ({
  SessionPane(props: SessionPaneProps) {
    sessionBox.props = props;
    return null;
  },
}));

beforeEach(() => {
  initEmployee();
  window.history.replaceState(null, "", "/");
  sessionBox.props = null;
  sessionBox.rpcReady = false;
  sessionBox.catalog.mockClear();
  sessionBox.catalog.mockResolvedValue({ commands: [] });
});

afterEach(() => {
  vi.restoreAllMocks();
});

function sessionSource() {
  const source = makeSource();
  vi.mocked(source.resolveSession).mockImplementation((_view, target) =>
    target.projectId && target.irId
      ? {
          projectId: target.projectId,
          irId: target.irId,
          sessionId: "sess-1",
          phase: target.discussionPhase ?? "requirements",
        }
      : undefined,
  );
  return source;
}

async function setup(
  options: {
    sessionId?: string | null;
    workspaceActive?: boolean;
    showConversationAgents?: boolean;
    rpcReady?: boolean;
    callerBeforeReconnect?: (isCurrent: () => boolean) => Promise<void>;
    workspaceIdentity?: string;
  } = {},
) {
  sessionBox.rpcReady = options.rpcReady ?? false;
  const source = sessionSource();
  const box: { ai: AIReqContextValue | null } = { ai: null };
  function Probe() {
    box.ai = useAIReq();
    return null;
  }
  const tree = (
    sessionId: string | null = options.sessionId ?? "sess-1",
    rpcReady = options.rpcReady ?? false,
  ) => {
    sessionBox.rpcReady = rpcReady;
    return withAIReq(
      source,
      createElement(
        AIReqWorkspaceActiveContext.Provider,
        { value: options.workspaceActive ?? true },
        createElement(Probe),
        createElement(AIReqSessionPane, {
          paneId: "pane-1",
          sessionId,
          workspacePath: "/ws",
          workspaceIdentity: options.workspaceIdentity,
          showConversationAgents: options.showConversationAgents ?? true,
          onBeforeReconnect: options.callerBeforeReconnect,
        }),
      ),
    );
  };
  const view = render(tree());
  await flush(3);
  // Enter the business discussion so selectionReady + session match.
  act(() => {
    box.ai!.select({ projectId: "project-a", irId: "IR001", discussionPhase: "requirements" });
  });
  await flush(4);
  return { ...view, box, source, tree };
}

function props(): SessionPaneProps {
  if (!sessionBox.props) throw new Error("mock SessionPane did not render");
  return sessionBox.props;
}

describe("AIReqSessionPane", () => {
  it("business session wires native v4 flags, sketch slot and the clear-discussion slot", async () => {
    await setup();
    const p = props();
    expect(p.enableSlashAndAtPanels).toBe(false);
    expect(p.predictionAcceptOnTab).toBe(false);
    expect(p.showTurnWork).toBe(true);
    expect(p.showToolFileSummary).toBe(true);
    expect(p.showOmpSessionStatus).toBe(true);
    expect(p.retainReadOnlyComposer).toBe(true);
    expect(typeof p.composerSketch).toBe("function");
    expect(typeof p.renderBeforeOmpSessionStatus).toBe("function");
    expect(p.composerTrailingTools).toBeUndefined();
    expect(p.focused).toBe(true);
    expect(p.interactionEnabled).toBe(true);
    expect(p.autoFocusEnabled).toBe(true);
  });

  it("non-business session falls back to plain native behaviour with trailing sketch tool", async () => {
    const caller = vi.fn(async () => undefined);
    await setup({ sessionId: "other-session", callerBeforeReconnect: caller });
    const p = props();
    expect(p.predictionAcceptOnTab).toBe(true);
    expect(p.showToolFileSummary).toBe(false);
    expect(p.showOmpSessionStatus).toBe(false);
    expect(p.composerSketch).toBeUndefined();
    expect(typeof p.composerTrailingTools).toBe("function");
    expect(p.renderBeforeOmpSessionStatus).toBeUndefined();
    expect(p.conversationAgentView).toBeUndefined();
    expect(p.onBeforeReconnect).toBe(caller);
  });

  it("inactive workspace disables interaction, focus and omp status for the business session", async () => {
    await setup({ workspaceActive: false });
    const p = props();
    expect(p.interactionEnabled).toBe(false);
    expect(p.focused).toBe(false);
    expect(p.autoFocusEnabled).toBe(false);
    expect(p.showOmpSessionStatus).toBe(false);
  });

  it("conversationAgentView is gated by the flag and rpc readiness", async () => {
    const { rerender, tree } = await setup({ rpcReady: false });
    let view = props().conversationAgentView;
    expect(view?.agent).toBeNull();
    expect(view?.target).toMatchObject({ sessionId: "sess-1", workspacePath: "/ws" });

    rerender(tree("sess-1", true));
    await flush(3);
    view = props().conversationAgentView;
    expect(view?.agent).toEqual<unknown>({ getConversationCommandCatalog: sessionBox.catalog });

    // Without the opt-in flag there is no agent view even for the business session.
    await setup({ showConversationAgents: false, rpcReady: true });
    expect(props().conversationAgentView).toBeUndefined();
    expect(props().renderBeforeOmpSessionStatus).toBeUndefined();
  });

  it("loadConversationCommands stays undefined until rpc is ready, then asks the agent with the session scope", async () => {
    const { rerender, tree } = await setup({ rpcReady: false, workspaceIdentity: "ws-id" });
    expect(props().loadConversationCommands?.()).toBeUndefined();
    expect(sessionBox.catalog).not.toHaveBeenCalled();

    rerender(tree("sess-1", true));
    await flush(3);
    const command = { name: "skill:review", description: "评审改动", source: "skill" } as const;
    sessionBox.catalog.mockResolvedValueOnce({ commands: [command] });
    await expect(props().loadConversationCommands?.()).resolves.toEqual({ commands: [command] });
    expect(sessionBox.catalog).toHaveBeenCalledWith({
      workspacePath: "/ws",
      workspaceIdentity: "ws-id",
      sessionId: "sess-1",
    });
  });

  it("reconnect runs the caller first and retries only while the pane is still current", async () => {
    const order: string[] = [];
    const caller = vi.fn(async () => {
      order.push("caller");
    });
    const { source } = await setup({ callerBeforeReconnect: caller });
    vi.mocked(source.retrySession).mockImplementation(async () => {
      order.push("retry");
    });
    await act(async () => {
      await props().onBeforeReconnect!(() => true);
    });
    expect(order).toEqual(["caller", "retry"]);
    expect(source.retrySession).toHaveBeenCalledWith(
      expect.objectContaining({ irId: "IR001" }),
      "sess-1",
    );

    // Pane replaced mid-reconnect: caller runs, retry is skipped silently.
    vi.mocked(source.retrySession).mockClear();
    await act(async () => {
      await props().onBeforeReconnect!(() => false);
    });
    expect(source.retrySession).not.toHaveBeenCalled();
  });

  it("模型恢复后先绑定预留的讨论；重读期间切换会话不恢复旧订阅", async () => {
    const { source, box } = await setup();
    const view = box.ai!.view!;
    let bound = false;
    vi.mocked(source.readWorkflow).mockImplementationOnce(async (target) => {
      bound = target.irId === "IR001";
      return view;
    });
    vi.mocked(source.retrySession).mockImplementation(async () => {
      if (!bound) throw new Error("会话不存在或当前无法访问，请返回需求重新打开。");
    });
    await act(async () => {
      await props().onBeforeReconnect!(() => true);
    });
    expect(source.retrySession).toHaveBeenCalledTimes(1);

    let current = true;
    vi.mocked(source.readWorkflow).mockImplementationOnce(async () => {
      current = false;
      return view;
    });
    await act(async () => {
      await expect(props().onBeforeReconnect!(() => current)).rejects.toThrow("会话已切换");
    });
    expect(source.retrySession).toHaveBeenCalledTimes(1);
  });

  it("a failing caller reconnect hook prevents the business retry", async () => {
    const caller = vi.fn(async () => {
      throw new Error("lease failed");
    });
    const { source } = await setup({ callerBeforeReconnect: caller });
    await expect(
      act(async () => {
        await props().onBeforeReconnect!(() => true);
      }),
    ).rejects.toThrow("lease failed");
    expect(source.retrySession).not.toHaveBeenCalled();
  });

  it("clear-discussion slot submits through the AIReq context for this session", async () => {
    const { source } = await setup();
    const node = props().renderBeforeOmpSessionStatus!({
      snapshot: makeSnapshot("sess-1", [userRow()], { logEpoch: "epoch-7", seq: 3 }),
      disabled: false,
    });
    render(<Providers source={source}>{node}</Providers>);
    await flush(2);
    await click(buttonByLabel(document.body, "清空聊天记录"));
    await flush(2);
    const dialog = document.querySelector<HTMLElement>("[role='alertdialog']")!;
    await click(buttonByLabel(dialog, "清空聊天记录"));
    await flush(3);
    expect(source.clearDiscussionHistory).toHaveBeenCalledWith(
      expect.objectContaining({ irId: "IR001" }),
      "sess-1",
      "epoch-7",
      3,
    );
  });

  it("sketch slot renders the sketch button bound to the composer port", async () => {
    const { source } = await setup();
    const port = {
      disabled: true,
      appendText: vi.fn(() => true),
      addFiles: vi.fn(() => []),
      focusInput: vi.fn(),
    };
    const node = props().composerSketch!(port, { open: true, onOpenChange: vi.fn() });
    render(<Providers source={source}>{node}</Providers>);
    await flush(2);
    const frame = document.querySelector<HTMLIFrameElement>("iframe[title='Sketch 画图']");
    const frameWindow = frame?.contentWindow;
    if (!frameWindow) throw new Error("sketch canvas did not open");
    const reply = vi.spyOn(frameWindow, "postMessage").mockImplementation(() => {});
    const event = new MessageEvent("message", {
      origin: window.location.origin,
      data: {
        type: "aireq-sketch",
        action: "submit",
        dataBase64: "iVBORw0KGgo=",
      },
    });
    Object.defineProperty(event, "source", { value: frameWindow });
    act(() => {
      window.dispatchEvent(event);
    });
    expect(reply).toHaveBeenCalledWith(
      expect.objectContaining({ type: "aireq-sketch-error" }),
      window.location.origin,
    );
    expect(port.addFiles).not.toHaveBeenCalled();
  });
});
