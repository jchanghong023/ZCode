// @vitest-environment jsdom
import { act } from "react";
import { expect, it } from "bun:test";
import {
  TID_V4_COMPOSER_INPUT,
  TID_V4_COMPOSER_SEND,
  TID_V4_QUEUE,
  TID_V4_TIMELINE,
} from "../../../packages/shared/src/test-ids.js";
import {
  commandPayloadSchemas,
  type CommandAck,
  type ConversationSnapshot,
} from "../../../packages/shared/src/zcode-protocol-v4/index.js";
import "../../../packages/ui/src/v4/ConversationTurnGroup.js";
import { RemoteConversationAvailability } from "../../../packages/ui/src/v4/RemoteConversationAvailability.js";
import { SessionPane, type SessionPaneProps } from "../../../packages/ui/src/v4/SessionPane.js";
import { render } from "../support/render.js";
import { FakeTransport, installDomStubs, makeSnapshot } from "../ui-session/fakeTransport.js";
import { flushAsync, SessionHarness, until } from "../ui-session/harness.js";

installDomStubs();

const CHECK = "核对发送结果";
const RESEND = "重新发送";
const DISCARD = "放弃";
const selection = { providerId: "provider-1", modelId: "model-1" };
const loadCommands = async () => ({ commands: [] });
const discarded = (commandId: string): CommandAck => ({
  commandId,
  status: "failed",
  reasonCode: "fault.command.inputDiscardedOnRestart",
  revisionAtDecision: 2,
  result: { type: "inputDisposition", delivery: "startNow" },
});

function snapshot(sessionId: string) {
  const base = makeSnapshot(sessionId, []);
  return {
    ...base,
    config: { ...base.config, modelSelection: selection },
    queue: { ...base.queue, autoDrain: true },
  };
}

function mount(sessionId: string, initial: ConversationSnapshot = snapshot(sessionId)) {
  const transport = new FakeTransport();
  transport.setSnapshot(sessionId, initial);
  let input = "";
  const composerTrailingTools: SessionPaneProps["composerTrailingTools"] = (port) => (
    <button disabled={port.disabled} onClick={() => port.appendText(input)}>
      Insert fixture text
    </button>
  );
  const node = (id: string, interactionEnabled: boolean, available: boolean) => (
    <SessionHarness transport={transport}>
      <RemoteConversationAvailability available={available}>
        <SessionPane
          paneId="reconcile"
          sessionId={id}
          workspacePath="/session-reconciliation"
          interactionEnabled={interactionEnabled}
          loadConversationCommands={loadCommands}
          composerTrailingTools={composerTrailingTools}
          pageOnlyInput
          autoFocusEnabled={false}
          enableSlashAndAtPanels={false}
        />
      </RemoteConversationAvailability>
    </SessionHarness>
  );
  const view = render(node(sessionId, true, true));
  const testId = (id: string) => view.container.querySelector<HTMLElement>(`[data-testid="${id}"]`);
  const button = (name: string) =>
    [...view.container.querySelectorAll("button")].find(
      (element) =>
        element.textContent?.trim() === name || element.getAttribute("aria-label") === name,
    );
  async function click(name: string) {
    const element = button(name);
    if (!element) throw new Error(`Missing button: ${name}`);
    await act(async () => element.click());
  }
  return {
    ...view,
    transport,
    button,
    click,
    testId,
    text: () => testId(TID_V4_COMPOSER_INPUT)?.textContent,
    waitFor: (name: string) => until(() => Boolean(button(name)), name),
    update: (id = sessionId, interactionEnabled = true, available = true) =>
      view.rerender(node(id, interactionEnabled, available)),
    async insert(text: string) {
      input = text;
      await until(() => button("Insert fixture text")?.disabled === false, "composer is editable");
      await click("Insert fixture text");
    },
    async submit() {
      const send = testId(TID_V4_COMPOSER_SEND);
      if (!(send instanceof HTMLButtonElement)) throw new Error("Missing send control");
      expect(send.disabled).toBe(false);
      await act(async () => send.click());
    },
  };
}

it("checks an unconfirmed receipt, requires explicit replay, and retries a rejected replay with a new id", async () => {
  const sessionId = "resend-after-restart";
  const view = mount(sessionId);
  const { transport } = view;
  transport.sendCommandImpl = async () => {
    throw new Error("receipt lost");
  };
  await view.insert("请保留这条输入");
  await view.submit();
  await view.waitFor(CHECK);
  const original = transport.sentCommands[0];
  if (!original) throw new Error("Missing original request");
  const expectedRequest = { sessionId, type: "sendText", payload: { text: "请保留这条输入" } };
  expect(original).toMatchObject(expectedRequest);
  expect(view.text()).toBe("请保留这条输入");

  const key = { sessionId, commandId: original.commandId };
  transport.queryResults = { results: [{ key, result: "unknown" }] };
  await view.click(CHECK);
  expect(transport.queryCalls).toEqual([{ commands: [key] }]);
  expect(view.button(RESEND)).toBeUndefined();
  expect(view.button(CHECK)).toBeDefined();
  expect(transport.sentCommands).toHaveLength(1);

  transport.queryResults = { results: [{ key, result: discarded(original.commandId) }] };
  await view.click(CHECK);
  await view.waitFor(RESEND);
  expect(view.button(CHECK)).toBeUndefined();
  expect(transport.sentCommands).toHaveLength(1);

  view.update(sessionId, false);
  await view.click(RESEND);
  expect(transport.sentCommands).toHaveLength(1);
  expect(view.button(RESEND)).toBeDefined();
  view.update();

  transport.sendCommandImpl = async ({ commandId }) => ({
    commandId,
    status: "rejected",
    reasonCode: "guard.sessionBusy",
    revisionAtDecision: 3,
  });
  await view.click(RESEND);
  await view.waitFor(RESEND);
  const rejectedReplay = transport.sentCommands[1];
  if (!rejectedReplay) throw new Error("Missing replay request");
  expect(rejectedReplay).toMatchObject(expectedRequest);
  expect(rejectedReplay.commandId).not.toBe(original.commandId);

  transport.sendCommandImpl = async () => {
    throw new Error("replay receipt lost");
  };
  await view.click(RESEND);
  await view.waitFor(CHECK);
  expect(view.button(RESEND)).toBeUndefined();
  const unconfirmedReplay = transport.sentCommands[2];
  if (!unconfirmedReplay) throw new Error("Missing unconfirmed replay request");
  expect(unconfirmedReplay).toMatchObject(expectedRequest);
  const replayKey = { sessionId, commandId: unconfirmedReplay.commandId };
  transport.queryResults = {
    results: [{ key: replayKey, result: discarded(replayKey.commandId) }],
  };
  await view.click(CHECK);
  expect(transport.queryCalls.at(-1)).toEqual({ commands: [replayKey] });
  await view.waitFor(RESEND);

  transport.sendCommandImpl = async ({ commandId }) => ({
    commandId,
    status: "accepted",
    revisionAtDecision: 4,
    result: { type: "inputAccepted", delivery: "startNow", inputId: "replayed-input" },
  });
  await view.click(RESEND);
  expect(transport.sentCommands).toHaveLength(4);
  expect(transport.sentCommands[3]).toMatchObject(expectedRequest);
  expect(new Set(transport.sentCommands.map(({ commandId }) => commandId)).size).toBe(4);
  expect(view.button(RESEND)).toBeUndefined();
  expect(view.button(CHECK)).toBeUndefined();
});

it("dismisses an explicitly discarded input without sending it or removing the restored draft", async () => {
  const sessionId = "dismiss-replay";
  const view = mount(sessionId);
  view.transport.sendCommandImpl = async ({ commandId }) => discarded(commandId);
  await view.insert("不再重发，稍后改写");
  await view.submit();
  await view.waitFor(RESEND);
  await view.click(DISCARD);
  expect(view.button(RESEND)).toBeUndefined();
  expect(view.button(CHECK)).toBeUndefined();
  expect(view.text()).toBe("不再重发，稍后改写");
  expect(view.transport.sentCommands.map(({ type, payload }) => ({ type, payload }))).toEqual([
    { type: "sendText", payload: expect.objectContaining({ text: "不再重发，稍后改写" }) },
  ]);
});

it("retries only the confirmation after reconnect, without duplicating returned content in the edited draft", async () => {
  const sessionId = "returned-input-confirmation";
  const initial = snapshot(sessionId);
  const returned: ConversationSnapshot = {
    ...initial,
    seq: initial.seq + 1,
    revision: initial.revision + 1,
    queue: {
      ...initial.queue,
      returnedInputs: [
        { sourceCommandId: "return-first", text: "先前正文", attachments: [] },
        { sourceCommandId: "return-second", text: "后续补充", attachments: [] },
      ],
    },
  };
  const view = mount(sessionId, initial);
  const { transport } = view;
  const firstConfirmation = Promise.withResolvers<CommandAck>();
  transport.sendCommandImpl = () => firstConfirmation.promise;
  await view.insert("保留正在编辑的内容");
  expect(view.text()).toBe("保留正在编辑的内容");
  view.update(sessionId, true, false);
  await act(async () => transport.emitSnapshot(sessionId, returned));
  expect(view.text()).toBe("保留正在编辑的内容");
  expect(transport.sentCommands).toEqual([]);

  view.update();
  await until(() => transport.sentCommands.length === 1, "returned input confirmation sent");
  const confirmed = {
    sessionId,
    type: "acknowledgeReturnedInputs",
    payload: { commandIds: ["return-first", "return-second"] },
  };
  expect(transport.sentCommands[0]).toMatchObject(confirmed);
  const merged = "先前正文后续补充保留正在编辑的内容";
  expect(view.text()?.replace(/\s/g, "")).toBe(merged);
  await act(async () => transport.emitSnapshot(sessionId, { ...returned, seq: returned.seq + 1 }));
  expect(transport.sentCommands).toHaveLength(1);

  view.update(sessionId, true, false);
  await act(async () => firstConfirmation.reject(new Error("confirmation disconnected")));
  expect(view.text()?.replace(/\s/g, "")).toBe(merged);
  transport.sendCommandImpl = null;
  view.update();
  await until(() => transport.sentCommands.length === 2, "confirmation retried");
  expect(transport.sentCommands[1]).toMatchObject(confirmed);
  expect(view.text()?.replace(/\s/g, "")).toBe(merged);

  await act(async () =>
    transport.emitSnapshot(sessionId, {
      ...initial,
      seq: returned.seq + 2,
      revision: returned.revision + 1,
    }),
  );
  await flushAsync(2);
  expect(transport.sentCommands).toHaveLength(2);
  expect(view.text()?.replace(/\s/g, "")).toBe(merged);
});
