// @vitest-environment jsdom
import { act, type MutableRefObject } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "bun:test";
import type { WebCommandAck } from "../../../packages/shared/src/zcode-protocol-v4/index.js";
import { COMMAND_QUERY_UNAVAILABLE_REASON } from "../../../packages/shared/src/zcode-protocol-v4/index.js";
import type { ConversationAgentDisplayItem } from "../../../packages/ui/src/v4/ConversationAgentStrip.js";

// Controllable stand-in for the heavy Lexical prompt editor. It implements only the
// surface ConversationAgentComposer consumes: a text field reporting onChange, a
// submit button honoring submitDisabled/submitLabel, and the imperative handle
// (setText/clear/focus). It returns false-prevents-clear semantics like the real editor.
interface StubHandle {
  setText: (t: string) => void;
  clear: () => void;
  focus: () => void;
}
vi.mock("@/prompt-editor/ChatPromptEditor.js", async () => {
  // vi.mock factories are hoisted above static imports, so React must be loaded here.
  const React = await import("react");
  function ChatPromptEditor(props: Record<string, unknown>) {
    const [value, setValue] = React.useState("");
    const valueRef = React.useRef("");
    const handleRef = props.inputApiRef as MutableRefObject<StubHandle | null>;
    React.useEffect(() => {
      handleRef.current = {
        setText: (t: string) => {
          valueRef.current = t;
          setValue(t);
        },
        clear: () => {
          valueRef.current = "";
          setValue("");
        },
        focus: () => {},
      };
    }, [handleRef]);
    return React.createElement(
      "div",
      null,
      props.leadingActions as React.ReactNode,
      React.createElement("textarea", {
        "aria-label": props.inputLabel as string,
        placeholder: props.placeholder as string,
        disabled: props.disabled as boolean,
        value,
        onChange: (e: React.ChangeEvent<HTMLTextAreaElement>) => {
          valueRef.current = e.target.value;
          setValue(e.target.value);
          (props.onChange as (t: string) => void)(e.target.value);
        },
      }),
      props.disabledReason
        ? React.createElement("p", { "data-disabled-reason": "" }, props.disabledReason as string)
        : null,
      React.createElement(
        "button",
        {
          type: "button",
          disabled: props.submitDisabled as boolean,
          onClick: () => {
            const result = (props.onSubmit as (t: string) => unknown)(valueRef.current);
            if (result !== false) {
              valueRef.current = "";
              setValue("");
            }
          },
        },
        props.submitLabel as string,
      ),
      props.submitControl as React.ReactNode,
    );
  }
  return { ChatPromptEditor };
});

import {
  ConversationAgentComposer,
  type ConversationAgentComposerProps,
} from "../../../packages/ui/src/v4/ConversationAgentComposer.js";
import { ZCodeIntlProvider } from "../../../packages/ui/src/i18n/IntlProvider.js";
import { TooltipProvider } from "../../../packages/ui/src/components/ui/tooltip.js";
import { render } from "../support/render.js";

type AgentItem = Pick<
  ConversationAgentDisplayItem,
  "id" | "label" | "displayLabel" | "canSend" | "sendDisabledReason"
>;

let seq = 0;
function agentItem(overrides: Partial<AgentItem> = {}): AgentItem {
  return {
    id: "agent-1",
    label: "Reviewer",
    displayLabel: "代码审查员",
    canSend: true,
    sendDisabledReason: undefined,
    ...overrides,
  };
}
function ack(commandId: string, overrides: Partial<WebCommandAck> = {}): WebCommandAck {
  return { commandId, status: "accepted", revisionAtDecision: 1, ...overrides };
}
type AgentPort = NonNullable<ConversationAgentComposerProps["agent"]>;
type MountProps = Partial<ConversationAgentComposerProps> &
  Pick<ConversationAgentComposerProps, "agent">;

function fakeAgent() {
  return {
    sendConversationSubagentTextV4: vi.fn<AgentPort["sendConversationSubagentTextV4"]>(
      async ({ commandId }) => ack(commandId),
    ),
    queryConversationCommandsV4: vi.fn<AgentPort["queryConversationCommandsV4"]>(
      async ({ commands }) => ({ results: commands.map((key) => ({ key, result: "unknown" })) }),
    ),
  };
}
function mount(props: MountProps) {
  seq += 1;
  return render(
    <ZCodeIntlProvider>
      <TooltipProvider>
        <ConversationAgentComposer
          target={{ workspacePath: "/ws", sessionId: "sess-1", workspaceIdentity: "ws-id" }}
          selectedAgent={agentItem()}
          draftNamespace={`ns-${seq}`}
          parentWritable
          afterAccepted={vi.fn()}
          {...props}
        />
      </TooltipProvider>
    </ZCodeIntlProvider>,
  );
}
function rerenderWith(
  rerender: (n: React.ReactNode) => void,
  props: MountProps & Pick<ConversationAgentComposerProps, "draftNamespace">,
) {
  rerender(
    <ZCodeIntlProvider>
      <TooltipProvider>
        <ConversationAgentComposer
          target={{ workspacePath: "/ws", sessionId: "sess-1", workspaceIdentity: "ws-id" }}
          selectedAgent={agentItem()}
          parentWritable
          afterAccepted={vi.fn()}
          {...props}
        />
      </TooltipProvider>
    </ZCodeIntlProvider>,
  );
}
function textarea(container: HTMLElement): HTMLTextAreaElement {
  const el = container.querySelector<HTMLTextAreaElement>("textarea");
  if (!el) throw new Error("textarea not found");
  return el;
}
function type(container: HTMLElement, text: string) {
  const el = textarea(container);
  act(() => {
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
    setter.call(el, text);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
function submitButton(container: HTMLElement): HTMLButtonElement {
  const btn = [...container.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
    b.textContent?.startsWith("发送给"),
  );
  if (!btn) throw new Error("submit button not found");
  return btn;
}
function click(el: HTMLElement) {
  act(() => {
    el.click();
  });
}
async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}
function buttonByText(container: HTMLElement, text: string): HTMLButtonElement {
  const btn = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
    (b) => b.textContent === text,
  );
  if (!btn) throw new Error(`button ${text} not found`);
  return btn;
}

beforeEach(() => {
  localStorage.clear();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("ConversationAgentComposer visibility", () => {
  it("renders nothing without a target or without a selected agent", () => {
    const a = mount({ agent: fakeAgent(), target: null });
    expect(a.container.textContent).toBe("");
    a.unmount();
    const b = mount({ agent: fakeAgent(), selectedAgent: null });
    expect(b.container.textContent).toBe("");
  });

  it("shows the recipient in the input label and submit button when showRecipient is on", () => {
    const { container } = mount({ agent: fakeAgent(), showRecipient: true });
    expect(textarea(container).getAttribute("aria-label")).toBe("发给：代码审查员");
    expect(submitButton(container).textContent).toBe("发送给代码审查员");
    expect(container.textContent).toContain("发给：代码审查员");
  });

  it("uses the short label when showRecipient is off", () => {
    const { container } = mount({ agent: fakeAgent() });
    expect(textarea(container).getAttribute("aria-label")).toBe("发给：Reviewer");
    expect(submitButton(container).textContent).toBe("发送给Reviewer");
    expect(container.textContent).not.toContain("代码审查员");
  });
});

describe("ConversationAgentComposer unavailable reasons", () => {
  it("reports disconnection when there is no agent", () => {
    const { container } = mount({ agent: null });
    expect(container.querySelector("[data-disabled-reason]")!.textContent).toBe(
      "连接已断开，暂时无法发送。",
    );
    expect(submitButton(container).disabled).toBe(true);
  });

  it("reports parent read-only ahead of a native reason", () => {
    const { container } = mount({
      agent: fakeAgent(),
      parentWritable: false,
      selectedAgent: agentItem({ canSend: false, sendDisabledReason: "nativeUnavailable" }),
    });
    expect(container.querySelector("[data-disabled-reason]")!.textContent).toBe(
      "当前父会话无发送权限。",
    );
    expect(textarea(container).disabled).toBe(true);
  });

  it("reports nativeUnavailable, then a generic not-accepting reason", () => {
    const native = mount({
      agent: fakeAgent(),
      selectedAgent: agentItem({ canSend: false, sendDisabledReason: "nativeUnavailable" }),
    });
    expect(native.container.querySelector("[data-disabled-reason]")!.textContent).toBe(
      "此子代理当前无法继续对话，仍可查看历史。",
    );
    native.unmount();
    const generic = mount({ agent: fakeAgent(), selectedAgent: agentItem({ canSend: false }) });
    expect(generic.container.querySelector("[data-disabled-reason]")!.textContent).toBe(
      "此子代理当前不接收消息，仍可查看对话。",
    );
  });

  it("blocks submission entirely while not writable even if the button is clicked", () => {
    const agent = fakeAgent();
    const { container } = mount({ agent, parentWritable: false });
    type(container, "你好");
    click(submitButton(container));
    expect(agent.sendConversationSubagentTextV4).not.toHaveBeenCalled();
  });
});

describe("ConversationAgentComposer submission", () => {
  it("sends the typed text with workspace/session/command ids and clears on accept", async () => {
    const agent = fakeAgent();
    const afterAccepted = vi.fn();
    const { container } = mount({ agent, afterAccepted });
    type(container, "请审查这段代码");
    click(submitButton(container));
    await flush();
    expect(agent.sendConversationSubagentTextV4).toHaveBeenCalledTimes(1);
    const params = agent.sendConversationSubagentTextV4.mock.calls[0]![0];
    expect(params.workspacePath).toBe("/ws");
    expect(params.workspaceIdentity).toBe("ws-id");
    expect(params.sessionId).toBe("sess-1");
    expect(params.agentId).toBe("agent-1");
    expect(params.text).toBe("请审查这段代码");
    expect(typeof params.commandId).toBe("string");
    expect(afterAccepted).toHaveBeenCalledWith("agent-1");
    expect(textarea(container).value).toBe("");
    expect(container.textContent).not.toContain("消息未发送");
  });

  it("keeps the draft and shows the rejected status when the ack is rejected", async () => {
    const agent = fakeAgent();
    agent.sendConversationSubagentTextV4.mockImplementation(async (p: { commandId: string }) =>
      ack(p.commandId, { status: "rejected", reasonCode: "fault.busy" }),
    );
    const afterAccepted = vi.fn();
    const { container } = mount({ agent, afterAccepted });
    type(container, "再次尝试");
    click(submitButton(container));
    await flush();
    expect(afterAccepted).not.toHaveBeenCalled();
    expect(container.textContent).toContain("消息未发送，草稿已保留。");
    expect(textarea(container).value).toBe("再次尝试");
    // a rejected receipt frees the composer: fixing the text and resubmitting works
    agent.sendConversationSubagentTextV4.mockImplementation(async (p: { commandId: string }) =>
      ack(p.commandId),
    );
    type(container, "再次尝试！");
    click(submitButton(container));
    await flush();
    expect(agent.sendConversationSubagentTextV4).toHaveBeenCalledTimes(2);
    expect(afterAccepted).toHaveBeenCalledWith("agent-1");
    expect(textarea(container).value).toBe("");
  });

  it("does not clear text typed after submission when the ack accepts an older version", async () => {
    const gate = Promise.withResolvers<WebCommandAck>();
    const agent = fakeAgent();
    agent.sendConversationSubagentTextV4.mockReturnValue(gate.promise);
    const afterAccepted = vi.fn();
    const { container } = mount({ agent, afterAccepted });
    type(container, "第一版");
    click(submitButton(container));
    type(container, "第一版，后续补充");
    await act(async () => {
      gate.resolve(ack(agent.sendConversationSubagentTextV4.mock.calls[0]![0].commandId));
      await gate.promise;
    });
    await flush();
    expect(afterAccepted).toHaveBeenCalledWith("agent-1");
    // newer edit survives the accept of the earlier version
    expect(textarea(container).value).toBe("第一版，后续补充");
  });

  it("treats a thrown send as unconfirmed, keeps the draft and offers a receipt check", async () => {
    const agent = fakeAgent();
    agent.sendConversationSubagentTextV4.mockRejectedValue(new Error("socket closed"));
    const { container } = mount({ agent });
    type(container, "重要的话");
    click(submitButton(container));
    await flush();
    expect(container.textContent).toContain("发送结果待确认，草稿已保留。");
    expect(textarea(container).value).toBe("重要的话");
    expect(submitButton(container).disabled).toBe(true);
    expect(buttonByText(container, "核对发送回执")).toBeTruthy();
    expect(buttonByText(container, "结束核对")).toBeTruthy();
  });

  it("treats duplicate and query-unavailable acks as unconfirmed too", async () => {
    for (const status of ["duplicate"] as const) {
      const agent = fakeAgent();
      agent.sendConversationSubagentTextV4.mockImplementation(async (p: { commandId: string }) =>
        ack(p.commandId, { status }),
      );
      const { container, unmount } = mount({ agent });
      type(container, "内容");
      click(submitButton(container));
      await flush();
      expect(container.textContent).toContain("发送结果待确认，草稿已保留。");
      unmount();
    }
    const agent = fakeAgent();
    agent.sendConversationSubagentTextV4.mockImplementation(async (p: { commandId: string }) =>
      ack(p.commandId, { status: "rejected", reasonCode: COMMAND_QUERY_UNAVAILABLE_REASON }),
    );
    const { container } = mount({ agent });
    type(container, "内容二");
    click(submitButton(container));
    await flush();
    expect(container.textContent).toContain("发送结果待确认，草稿已保留。");
    expect(container.textContent).not.toContain("消息未发送");
  });
});

describe("ConversationAgentComposer receipt check", () => {
  async function mountUnknown() {
    const agent = fakeAgent();
    agent.sendConversationSubagentTextV4.mockRejectedValue(new Error("offline"));
    const afterAccepted = vi.fn();
    const view = mount({ agent, afterAccepted });
    type(view.container, "待确认消息");
    click(submitButton(view.container));
    await flush();
    return { agent, afterAccepted, ...view };
  }

  it("checking the receipt resolves an accepted ack: draft clears and afterAccepted fires", async () => {
    const { agent, afterAccepted, container } = await mountUnknown();
    const commandId = agent.sendConversationSubagentTextV4.mock.calls[0]![0].commandId;
    agent.queryConversationCommandsV4.mockResolvedValue({
      results: [{ key: { sessionId: "sess-1", commandId }, result: ack(commandId) }],
    });
    click(buttonByText(container, "核对发送回执"));
    await flush();
    expect(agent.queryConversationCommandsV4).toHaveBeenCalledWith({
      workspacePath: "/ws",
      workspaceIdentity: "ws-id",
      commands: [{ sessionId: "sess-1", commandId }],
    });
    expect(afterAccepted).toHaveBeenCalledWith("agent-1");
    expect(textarea(container).value).toBe("");
    expect(container.textContent).not.toContain("发送结果待确认");
  });

  it("an unknown query result keeps the unconfirmed state", async () => {
    const { agent, container } = await mountUnknown();
    const commandId = agent.sendConversationSubagentTextV4.mock.calls[0]![0].commandId;
    agent.queryConversationCommandsV4.mockResolvedValue({
      results: [{ key: { sessionId: "sess-1", commandId }, result: "unknown" }],
    });
    click(buttonByText(container, "核对发送回执"));
    await flush();
    expect(container.textContent).toContain("发送结果待确认，草稿已保留。");
    expect(textarea(container).value).toBe("待确认消息");
    expect(buttonByText(container, "核对发送回执")).toBeTruthy();
  });

  it("a rejected query ack settles as rejected and frees resubmission", async () => {
    const { agent, container } = await mountUnknown();
    const commandId = agent.sendConversationSubagentTextV4.mock.calls[0]![0].commandId;
    agent.queryConversationCommandsV4.mockResolvedValue({
      results: [
        { key: { sessionId: "sess-1", commandId }, result: ack(commandId, { status: "failed" }) },
      ],
    });
    click(buttonByText(container, "核对发送回执"));
    await flush();
    expect(container.textContent).toContain("消息未发送，草稿已保留。");
    expect(submitButton(container).disabled).toBe(false);
  });

  it("a missing query entry keeps the unconfirmed state", async () => {
    const { agent, container } = await mountUnknown();
    agent.queryConversationCommandsV4.mockResolvedValue({
      results: [{ key: { sessionId: "other-session", commandId: "x" }, result: ack("x") }],
    });
    click(buttonByText(container, "核对发送回执"));
    await flush();
    expect(container.textContent).toContain("发送结果待确认，草稿已保留。");
  });

  it("ending the check through the confirm dialog keeps the draft and frees the composer without sending", async () => {
    const { agent, container } = await mountUnknown();
    click(buttonByText(container, "结束核对"));
    await flush();
    // the alert dialog renders through a portal at the document root
    expect(document.body.textContent).toContain("原消息可能已送达，再次发送可能造成重复。");
    click(buttonByText(document.body, "确认结束核对"));
    await flush();
    expect(agent.sendConversationSubagentTextV4).toHaveBeenCalledTimes(1);
    expect(container.textContent).not.toContain("发送结果待确认");
    expect(textarea(container).value).toBe("待确认消息");
    expect(submitButton(container).disabled).toBe(false);
    // resending now works and uses a fresh command id
    agent.sendConversationSubagentTextV4.mockImplementation(async (p: { commandId: string }) =>
      ack(p.commandId),
    );
    click(submitButton(container));
    await flush();
    expect(agent.sendConversationSubagentTextV4).toHaveBeenCalledTimes(2);
    const secondId = agent.sendConversationSubagentTextV4.mock.calls[1]![0].commandId;
    const firstId = agent.sendConversationSubagentTextV4.mock.calls[0]![0].commandId;
    expect(secondId).not.toBe(firstId);
  });

  it("cancelling the end-check dialog keeps the unconfirmed state", async () => {
    const { container } = await mountUnknown();
    click(buttonByText(container, "结束核对"));
    await flush();
    click(buttonByText(document.body, "取消"));
    await flush();
    expect(container.textContent).toContain("发送结果待确认，草稿已保留。");
    expect(document.body.textContent).not.toContain("结束发送回执核对？");
  });

  it("times out a hanging send into the unconfirmed state", async () => {
    vi.useFakeTimers();
    const agent = fakeAgent();
    agent.sendConversationSubagentTextV4.mockReturnValue(new Promise(() => {}));
    const { container } = mount({ agent });
    type(container, "悬挂消息");
    await act(async () => {
      submitButton(container).click();
    });
    expect(container.textContent).toContain("正在发送…");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(container.textContent).toContain("发送结果待确认，草稿已保留。");
    expect(textarea(container).value).toBe("悬挂消息");
  });
});

describe("ConversationAgentComposer drafts", () => {
  it("keeps separate drafts per agent and restores them on switch", async () => {
    const agent = fakeAgent();
    const ns = `switch-${Date.now()}`;
    const { container, rerender } = mount({ agent, draftNamespace: ns });
    type(container, "给一号的话");
    rerenderWith(rerender, {
      agent,
      draftNamespace: ns,
      selectedAgent: agentItem({ id: "agent-2", label: "Planner", displayLabel: "规划师" }),
    });
    expect(textarea(container).value).toBe("");
    expect(textarea(container).getAttribute("aria-label")).toBe("发给：Planner");
    type(container, "给二号的话");
    rerenderWith(rerender, { agent, draftNamespace: ns, selectedAgent: agentItem() });
    expect(textarea(container).value).toBe("给一号的话");
    rerenderWith(rerender, {
      agent,
      draftNamespace: ns,
      selectedAgent: agentItem({ id: "agent-2", label: "Planner", displayLabel: "规划师" }),
    });
    expect(textarea(container).value).toBe("给二号的话");
  });

  it("persists drafts to localStorage when persistDraft is on and restores after remount", async () => {
    const ns = `persist-${Date.now()}`;
    const first = mount({ agent: fakeAgent(), draftNamespace: ns, persistDraft: true });
    type(first.container, "存起来的草稿");
    await flush();
    const stored = Object.values(localStorage).join(" ");
    expect(stored).toContain("存起来的草稿");
    first.unmount();
    const second = mount({ agent: fakeAgent(), draftNamespace: ns, persistDraft: true });
    expect(textarea(second.container).value).toBe("存起来的草稿");
  });

  it("does not persist drafts when persistDraft is off", async () => {
    const ns = `nopersist-${Date.now()}`;
    const { container } = mount({ agent: fakeAgent(), draftNamespace: ns, persistDraft: false });
    type(container, "仅内存草稿");
    await flush();
    expect(Object.values(localStorage).join(" ")).not.toContain("仅内存草稿");
  });

  it("does not submit empty or whitespace-only text", async () => {
    const agent = fakeAgent();
    const { container } = mount({ agent });
    expect(submitButton(container).disabled).toBe(true);
    type(container, "   ");
    expect(submitButton(container).disabled).toBe(true);
    click(submitButton(container));
    expect(agent.sendConversationSubagentTextV4).not.toHaveBeenCalled();
  });

  it("shows the shell min-height style when shellMinHeight is provided", () => {
    const { container } = mount({ agent: fakeAgent(), shellMinHeight: 120 });
    const shell = container.firstElementChild as HTMLElement;
    expect(shell.style.getPropertyValue("--subagent-composer-min-height")).toBe("120px");
  });
});
