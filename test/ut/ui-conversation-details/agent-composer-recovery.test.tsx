// @vitest-environment jsdom
import "../ui-editor/env.js";
import { act } from "react";
import { expect, it, vi } from "bun:test";
import type {
  CommandsQueryResult,
  WebCommandAck,
} from "../../../packages/shared/src/zcode-protocol-v4/index.js";
import {
  ConversationAgentComposer,
  type ConversationAgentComposerProps,
} from "../../../packages/ui/src/v4/ConversationAgentComposer.js";
import { render } from "../support/render.js";
import {
  clipboardEvent,
  EditorProviders,
  flushFrame,
  keyDown,
  makeEditorServices,
} from "../ui-editor/harness.js";
import {
  buttonByLabel,
  click,
  stubMatchMedia,
  stubResizeObserver,
  until,
} from "../ui-rows/helpers.js";

type AgentPort = NonNullable<ConversationAgentComposerProps["agent"]>;
const selectedAgent = {
  id: "reviewer-child",
  label: "审阅员",
  displayLabel: "审阅员",
  canSend: true,
};
const label = "发送给审阅员";

function composer(
  namespace: string,
  agent: ConversationAgentComposerProps["agent"],
  Prompt = ConversationAgentComposer,
  Providers = EditorProviders,
  services = makeEditorServices(),
) {
  return (
    <Providers services={services}>
      <Prompt
        agent={agent}
        target={{ workspacePath: "/review-surface", sessionId: "review-parent" }}
        selectedAgent={selectedAgent}
        draftNamespace={namespace}
        parentWritable
        persistDraft
        afterAccepted={() => {}}
      />
    </Providers>
  );
}

function editor(container: HTMLElement) {
  const element = container.querySelector<HTMLElement>(
    '[role="textbox"][aria-label="发给：审阅员"]',
  );
  if (!element) throw new Error("Missing reviewer editor");
  return element;
}

async function paste(element: HTMLElement, text: string) {
  await act(async () => {
    element.focus();
    const paragraph = element.querySelector("p") ?? element;
    window.getSelection()?.setBaseAndExtent(paragraph, 0, paragraph, 0);
    document.dispatchEvent(new Event("selectionchange"));
    element.dispatchEvent(
      clipboardEvent("paste", {
        types: ["text/plain"],
        files: [],
        items: [],
        getData: (type: string) => (type === "text/plain" ? text : ""),
      }),
    );
  });
}

it("ignores a late pre-disconnect send acknowledgement until an explicit receipt check confirms delivery", async () => {
  stubMatchMedia();
  stubResizeObserver();
  const send = Promise.withResolvers<WebCommandAck>();
  const lookup = Promise.withResolvers<CommandsQueryResult>();
  const agent = {
    sendConversationSubagentTextV4: vi.fn<AgentPort["sendConversationSubagentTextV4"]>(
      () => send.promise,
    ),
    queryConversationCommandsV4: vi.fn<AgentPort["queryConversationCommandsV4"]>(
      () => lookup.promise,
    ),
  };
  const namespace = "composer-recovery-original-receipt";
  const { container, rerender } = render(composer(namespace, agent));
  const draft = "请核对发票金额";
  await paste(editor(container), draft);
  await click(buttonByLabel(container, label));
  expect(container.querySelector('[role="status"]')?.textContent).toContain("正在发送…");
  const submission = agent.sendConversationSubagentTextV4.mock.calls[0]?.[0];
  if (!submission) throw new Error("No child send was submitted");
  expect(submission).toMatchObject({
    workspacePath: "/review-surface",
    sessionId: "review-parent",
    agentId: "reviewer-child",
    text: draft,
  });
  const ack = {
    commandId: submission.commandId,
    status: "accepted",
    revisionAtDecision: 5,
  } satisfies WebCommandAck;

  rerender(composer(namespace, null));
  expect(container.querySelector('[role="status"]')?.textContent).toContain("连接已断开");
  expect(buttonByLabel(container, "核对发送回执").disabled).toBe(true);
  await act(async () => send.resolve(ack));
  expect(editor(container).textContent).toBe(draft);
  expect(container.querySelector('[role="status"]')?.textContent).toContain(
    "发送结果待确认，草稿已保留。",
  );

  rerender(composer(namespace, agent));
  await click(buttonByLabel(container, "核对发送回执"));
  expect(container.querySelector('[role="status"]')?.textContent).toContain("正在核对发送回执…");
  expect(buttonByLabel(container, "核对发送回执").disabled).toBe(true);
  expect(agent.queryConversationCommandsV4).toHaveBeenCalledExactlyOnceWith({
    workspacePath: "/review-surface",
    workspaceIdentity: undefined,
    commands: [{ sessionId: "review-parent", commandId: submission.commandId }],
  });
  await act(async () =>
    lookup.resolve({
      results: [
        { key: { sessionId: "review-parent", commandId: submission.commandId }, result: ack },
      ],
    }),
  );
  await until(() => expect(editor(container).textContent).toBe(""));
  expect(container.querySelector('[role="status"]')).toBeNull();
  expect(buttonByLabel(container, label).disabled).toBe(true);
  expect(agent.sendConversationSubagentTextV4).toHaveBeenCalledTimes(1);
  expect(Object.values(localStorage)).not.toContainEqual(
    expect.stringContaining(submission.commandId),
  );
});

it("keeps the composer draft during an IME composition and only allows sending after it ends", async () => {
  stubMatchMedia();
  stubResizeObserver();
  const agent = {
    sendConversationSubagentTextV4: vi.fn<AgentPort["sendConversationSubagentTextV4"]>(async () => {
      throw new Error("transport disconnected");
    }),
    queryConversationCommandsV4: vi.fn<AgentPort["queryConversationCommandsV4"]>(),
  };
  const { container } = render(composer("composer-ime-guard", agent));
  const draft = "请查阅第四页";
  const input = editor(container);
  await paste(input, draft);
  expect(buttonByLabel(container, label).disabled).toBe(false);
  await act(async () =>
    input.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true })),
  );
  expect(buttonByLabel(container, label).disabled).toBe(true);
  keyDown(container, { key: "Enter", isComposing: true });
  expect(agent.sendConversationSubagentTextV4).not.toHaveBeenCalled();
  expect(input.textContent).toContain(draft);
  await act(async () =>
    input.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true })),
  );
  await flushFrame();
  expect(buttonByLabel(container, label).disabled).toBe(false);
  await click(buttonByLabel(container, label));
  expect(agent.sendConversationSubagentTextV4).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ text: draft, agentId: selectedAgent.id }),
  );
  expect(input.textContent).toBe(draft);
  expect(container.querySelector('[role="status"]')?.textContent).toContain(
    "发送结果待确认，草稿已保留。",
  );
});

it("loads a persisted uncertain receipt in a new page module and recovers the draft without sending again", async () => {
  stubMatchMedia();
  stubResizeObserver();
  const agent = {
    sendConversationSubagentTextV4: vi.fn<AgentPort["sendConversationSubagentTextV4"]>(async () => {
      throw new Error("connection lost after send");
    }),
    queryConversationCommandsV4: vi.fn<AgentPort["queryConversationCommandsV4"]>(async () => {
      throw new Error("receipt service offline");
    }),
  };
  const namespace = "composer-cold-reload";
  const before = render(composer(namespace, agent));
  const draft = "保留这段离线草稿";
  await paste(editor(before.container), draft);
  await click(buttonByLabel(before.container, label));
  expect(before.container.querySelector('[role="status"]')?.textContent).toContain(
    "发送结果待确认",
  );
  const originalId = agent.sendConversationSubagentTextV4.mock.calls[0]?.[0].commandId;
  expect(originalId).toBeTruthy();
  before.unmount();

  // Reload the page modules, not their localStorage: the restored receipt must not depend on the old draft cache.
  vi.resetModules();
  const [{ ConversationAgentComposer: NewPrompt }, newHarness] = await Promise.all([
    import("../../../packages/ui/src/v4/ConversationAgentComposer.js"),
    import("../ui-editor/harness.js"),
  ]);
  const after = render(
    composer(
      namespace,
      agent,
      NewPrompt,
      newHarness.EditorProviders,
      newHarness.makeEditorServices(),
    ),
  );
  await until(() => expect(editor(after.container).textContent).toBe(draft));
  await click(buttonByLabel(after.container, "核对发送回执"));
  expect(agent.queryConversationCommandsV4).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      commands: [{ sessionId: "review-parent", commandId: originalId }],
    }),
  );
  expect(after.container.querySelector('[role="status"]')?.textContent).toContain("发送结果待确认");
  expect(editor(after.container).textContent).toBe(draft);
  await click(buttonByLabel(after.container, "结束核对"));
  await click(buttonByLabel(document.body, "确认结束核对"));
  expect(buttonByLabel(after.container, label).disabled).toBe(false);
  expect(editor(after.container).textContent).toBe(draft);
  expect(agent.sendConversationSubagentTextV4).toHaveBeenCalledTimes(1);
});
