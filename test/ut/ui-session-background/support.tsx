import "../ui-editor/env.js";
import { act } from "react";
// Preload the lazy timeline chunk so polling observes transcript changes, not Suspense delay.
import "../../../packages/ui/src/v4/ConversationTurnGroup.js";
import type { ConversationSnapshot } from "../../../packages/shared/src/zcode-protocol-v4/index.js";
import { RemoteConversationAvailability } from "../../../packages/ui/src/v4/RemoteConversationAvailability.js";
import { SessionPane, type SessionPaneProps } from "../../../packages/ui/src/v4/SessionPane.js";
import { render } from "../support/render.js";
import {
  FakeTransport,
  headerRow,
  installDomStubs,
  makeSnapshot,
  textRow,
} from "../ui-session/fakeTransport.js";
import { SessionHarness, makeFakeServices, until } from "../ui-session/harness.js";
import { actCall } from "../web/harness.js";

installDomStubs();

export const workspacePath = "/ws/background-lifecycle";
export const workspaceIdentity = "project:background-lifecycle";

export function snapshot(
  sessionId: string,
  changes: Partial<ConversationSnapshot> = {},
): ConversationSnapshot {
  const base = makeSnapshot(sessionId, [
    headerRow(),
    textRow({ rowId: 2, text: `父会话正文 ${sessionId}` }),
  ]);
  return {
    ...base,
    config: { ...base.config, modelSelection: { providerId: "provider-1", modelId: "model-1" } },
    subagents: { revision: 0, running: [], childSessionIds: [], endedTotal: 0 },
    ...changes,
  };
}

export async function mount(initial: ConversationSnapshot, props: Partial<SessionPaneProps> = {}) {
  const transport = new FakeTransport();
  transport.setSnapshot(initial.sessionId, initial);
  const services = makeFakeServices();
  const node = (over: Partial<SessionPaneProps>, available: boolean) => (
    <SessionHarness transport={transport} services={services}>
      <RemoteConversationAvailability available={available}>
        <SessionPane
          paneId="background"
          sessionId={initial.sessionId}
          workspacePath={workspacePath}
          workspaceIdentity={workspaceIdentity}
          autoFocusEnabled={false}
          {...props}
          {...over}
        />
      </RemoteConversationAvailability>
    </SessionHarness>
  );
  const view = await actCall(() => render(node({}, true)));
  await until(() => hasText(view.container, `父会话正文 ${initial.sessionId}`), "父会话正文已加载");
  return {
    ...view,
    transport,
    rerender(over: Partial<SessionPaneProps>, available = true) {
      view.rerender(node(over, available));
    },
    async frame(next: ConversationSnapshot) {
      await act(async () => {
        transport.emitSnapshot(next.sessionId, next);
      });
    },
  };
}

export function hasText(root: ParentNode, text: string) {
  return root.textContent?.includes(text) ?? false;
}

export function button(root: ParentNode, selector: string) {
  const element = root.querySelector(selector);
  if (!(element instanceof HTMLButtonElement)) throw new Error(`找不到按钮：${selector}`);
  return element;
}

export async function click(element: HTMLButtonElement) {
  await act(async () => {
    element.click();
  });
}
