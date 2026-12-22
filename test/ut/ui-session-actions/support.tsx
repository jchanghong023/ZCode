import "../ui-editor/env.js";
import { act } from "react";
import { beforeAll } from "bun:test";
import type {
  CommandAck,
  CommandEnvelope,
  ConversationSnapshot,
  QueueItem,
} from "../../../packages/shared/src/zcode-protocol-v4/index.js";
import type { IServiceAccessor } from "../../../packages/services/src/accessor.js";
import { SessionPane, type SessionPaneProps } from "../../../packages/ui/src/v4/SessionPane.js";
import { render } from "../support/render.js";
import {
  FakeTransport,
  headerRow,
  installDomStubs,
  makeSnapshot,
} from "../ui-session/fakeTransport.js";
import { SessionHarness, flushAsync, makeFakeServices, until } from "../ui-session/harness.js";
import { actCall } from "../web/harness.js";

installDomStubs();
beforeAll(async () => {
  // 加载时间线的 lazy chunk，避免把 React Suspense 的揭示延迟混入交互等待。
  await import("../../../packages/ui/src/v4/ConversationTurnGroup.js");
});

export const modelSelection = {
  providerId: "provider-1",
  modelId: "model-1",
  options: { reasoningLevel: "medium" },
} satisfies ConversationSnapshot["config"]["modelSelection"];

export function snapshot(sessionId: string): ConversationSnapshot {
  const initial = makeSnapshot(sessionId, [headerRow()]);
  return {
    ...initial,
    config: { ...initial.config, modelSelection },
    queue: { items: [], autoDrain: true },
  };
}

export function queued(id: string, text: string, order: number): QueueItem {
  return {
    sourceCommandId: `source-${id}`,
    queueItemId: id,
    clientId: "queue-author",
    kind: "sendText",
    text,
    attachments: [],
    delivery: { requested: "auto", admitted: "queue" },
    order: { admissionSeq: order },
    steer: { state: "notRequested" },
    dispatch: { state: "queued" },
    admittedAt: 100,
  };
}

export function running(base: ConversationSnapshot, executionId?: string): ConversationSnapshot {
  return {
    ...base,
    control: {
      ...base.control,
      phase: "running",
      sessionEnded: false,
      canStop: true,
      stopState: "stoppable",
      stopTargetKind: "assistant",
      activeWorks: [{ kind: "primaryTurn", foregroundExecutionId: executionId, startedAt: 100 }],
    },
    inputRouting: { mode: "enqueue" },
  };
}

export function ack(
  command: CommandEnvelope,
  result: Partial<Omit<CommandAck, "commandId">> = {},
): CommandAck {
  return { status: "accepted", revisionAtDecision: 1, ...result, commandId: command.commandId };
}

export function testId(root: ParentNode, id: string) {
  return root.querySelector(`[data-testid="${id}"]`);
}

export function button(root: ParentNode, id: string): HTMLButtonElement {
  const element = testId(root, id);
  if (!(element instanceof HTMLButtonElement)) throw new Error(`找不到按钮 ${id}`);
  return element;
}

export async function click(element: HTMLElement) {
  await act(async () => {
    element.click();
  });
}

export async function key(element: EventTarget, name: string, init?: KeyboardEventInit) {
  const event = new KeyboardEvent("keydown", {
    bubbles: true,
    cancelable: true,
    key: name,
    ...init,
  });
  await act(async () => {
    element.dispatchEvent(event);
  });
  return event;
}

export const emptyCatalog: NonNullable<
  SessionPaneProps["loadConversationCommands"]
> = async () => ({ commands: [] });

export async function mount(initial: ConversationSnapshot, props: Partial<SessionPaneProps> = {}) {
  const transport = new FakeTransport();
  transport.setSnapshot(initial.sessionId, initial);
  const services: IServiceAccessor = {
    ...makeFakeServices(),
    projectService: {
      readTree: async () => ({ projects: [], tasks: [] }),
      resolveSessionDirectories: async () => ({ projectId: "test-project" }),
    },
  };
  const node = (over: Partial<SessionPaneProps>) => (
    <SessionHarness transport={transport} services={services}>
      <SessionPane
        paneId={initial.sessionId}
        sessionId={initial.sessionId}
        workspacePath={`/ws/${initial.sessionId}`}
        autoFocusEnabled={false}
        {...props}
        {...over}
      />
    </SessionHarness>
  );
  const rendered = await actCall(() => render(node({})));
  await until(
    () =>
      rendered.container
        .querySelector(`[data-session-id="${initial.sessionId}"]`)
        ?.getAttribute("data-projection-seq") === String(initial.seq),
    "首帧展示",
  );
  await flushAsync();
  const rerender = (over: Partial<SessionPaneProps>) => rendered.rerender(node(over));
  return {
    ...rendered,
    transport,
    rerender,
    async frame(next: ConversationSnapshot) {
      await act(async () => {
        transport.emitSnapshot(next.sessionId, next);
      });
      await flushAsync();
    },
    async type(text: string, requestId = 1) {
      rerender({ externalTextInsertRequest: { text, requestId } });
      await until(
        () => rendered.container.querySelector("[contenteditable]")?.textContent === text,
        "草稿写入编辑器",
      );
    },
  };
}
