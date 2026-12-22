// @vitest-environment jsdom
import { act, useState } from "react";
import { expect, it, vi } from "bun:test";
import {
  commandPayloadSchemas,
  V4_WIRE_PROTOCOL_VERSION,
  type CommandEnvelope,
} from "../../../packages/shared/src/zcode-protocol-v4/index.js";
import { ServiceProvider } from "../../../packages/ui/src/hooks/useServices.js";
import type { ConversationV4AgentService } from "../../../packages/ui/src/v4/agentConversationTransport.js";
import { useRemoteConversationAvailable } from "../../../packages/ui/src/v4/RemoteConversationAvailability.js";
import {
  V4BaseConnectionContext,
  V4PaneConversationProvider,
  useV4Conversation,
} from "../../../packages/ui/src/v4/V4ConversationContext.js";
import { render } from "../support/render.js";
import { buttonByLabel, click } from "../ui-rows/helpers.js";
import { makeFakeAgent, makeFakeServices } from "../ui-session/harness.js";

type PaneScope = Parameters<typeof V4PaneConversationProvider>[0]["scope"];

const file = { sessionId: "file-review", ref: "reference-to-pdf" };
const command: CommandEnvelope = {
  commandId: "stop-terminal",
  clientId: "browser-client",
  sessionId: file.sessionId,
  issuedAt: 40,
  type: "cancelBackgroundWork",
  payload: { workId: "terminal-a" },
};

function Consumer() {
  const context = useV4Conversation();
  const available = useRemoteConversationAvailable();
  const [notes, setNotes] = useState("");
  const [output, setOutput] = useState("");
  const [originalLayer] = useState(() => context.layer);
  async function fullRead() {
    const result = await context.attachmentRead(file);
    if ("bytes" in result) setOutput(new TextDecoder().decode(result.bytes));
  }
  async function rangeRead() {
    const result = await context.attachmentReadRange({ ...file, offset: 3, limit: 3 });
    setOutput(`${new TextDecoder().decode(result.bytes)}; next ${result.nextOffset ?? "end"}`);
  }
  async function cancelUpload() {
    const controller = new AbortController();
    try {
      await context.attachmentPut(
        {
          sessionId: file.sessionId,
          fileName: "review.pdf",
          mime: "application/pdf",
          dataBase64: btoa("notes"),
        },
        {
          signal: controller.signal,
          onProgress: ({ phase, uploadedBytes }) => {
            if (phase === "uploading" && uploadedBytes > 0) controller.abort();
          },
        },
      );
    } catch (error) {
      if (error instanceof Error && error.name === "AbortError") setOutput("Upload cancelled");
      else throw error;
    }
  }
  return (
    <>
      <p>{notes || "No local notes"}</p>
      <p>{context.layer === originalLayer ? "History retained" : "History replaced"}</p>
      <button type="button" onClick={() => setNotes("Saved pane notes")}>
        Pin notes
      </button>
      <button type="button" disabled={!available} onClick={() => void fullRead()}>
        Read attachment
      </button>
      <button type="button" disabled={!available} onClick={() => void rangeRead()}>
        Read page range
      </button>
      <button type="button" disabled={!available} onClick={() => void cancelUpload()}>
        Cancel attachment upload
      </button>
      <button
        type="button"
        disabled={!available}
        onClick={() =>
          void context.sendCommand(command).then((ack) => setOutput(ack.message ?? ack.status))
        }
      >
        Stop terminal
      </button>
      <output>{output}</output>
    </>
  );
}

function servicesFor(content: string, workspaceIdentity: string) {
  const read = vi.fn<ConversationV4AgentService["attachmentReadV4"]>(async (params) => {
    if (
      params.workspaceIdentity !== workspaceIdentity ||
      params.sessionId !== file.sessionId ||
      params.ref !== file.ref
    ) {
      throw new Error("Attachment is not owned by the requested workspace and session");
    }
    const end = Math.min(content.length, params.offset + params.limit);
    return {
      mediaType: "application/pdf",
      totalBytes: content.length,
      dataBase64: btoa(content.slice(params.offset, end)),
      nextOffset: end < content.length ? end : null,
    };
  });
  const disposeFrame = vi.fn();
  const send = vi.fn<ConversationV4AgentService["sendConversationCommandV4"]>(
    async ({ envelope }) => {
      if (envelope.type !== "cancelBackgroundWork")
        throw new Error(`Unexpected command ${envelope.type}`);
      const { workId } = commandPayloadSchemas.cancelBackgroundWork.parse(envelope.payload);
      return {
        commandId: envelope.commandId,
        status: "noop",
        reasonCode: "proto.alreadyResolved",
        message: `Work ${workId} has ended`,
        revisionAtDecision: 4,
      };
    },
  );
  const begin = vi.fn<ConversationV4AgentService["attachmentBeginV4"]>(async () => ({
    state: "staging",
    nextChunkIndex: 0,
  }));
  const chunk = vi.fn<ConversationV4AgentService["attachmentChunkV4"]>(async ({ chunkIndex }) => ({
    nextChunkIndex: chunkIndex + 1,
  }));
  const abort = vi.fn<ConversationV4AgentService["attachmentAbortV4"]>(async () => {});
  const commit = vi.fn<ConversationV4AgentService["attachmentCommitV4"]>();
  return {
    services: makeFakeServices({
      agent: makeFakeAgent({
        helloConversationV4: async () => ({
          kind: "hello",
          protocolVersion: V4_WIRE_PROTOCOL_VERSION,
          capabilities: { historyFirst: true },
        }),
        initializeConversationV4: async () => {},
        onDynamicConversationFrame: () => () => ({ dispose: disposeFrame }),
        attachmentReadV4: read,
        sendConversationCommandV4: send,
        attachmentBeginV4: begin,
        attachmentChunkV4: chunk,
        attachmentCommitV4: commit,
        attachmentAbortV4: abort,
      }),
    }),
    read,
    disposeFrame,
    send,
    begin,
    chunk,
    abort,
    commit,
  };
}

it("retains a visible owner's state until the same base connection recovers, but never borrows it for another session", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const scope = { workspacePath: "/shared/path", workspaceIdentity: "review-workspace" };
    const old = servicesFor("old data", scope.workspaceIdentity);
    const replacement = servicesFor("PDFnewpage", scope.workspaceIdentity);
    const legacy = { ...scope, remoteSessionId: "obsolete-remote-target" };
    const pane = (target: PaneScope, sessionId?: string | null, next = old, available = true) => (
      <ServiceProvider services={next.services}>
        <V4BaseConnectionContext.Provider value={{ key: "review-browser-connection", available }}>
          <V4PaneConversationProvider
            scope={target}
            sessionId={sessionId}
            unavailableFallback={<p>Workspace unavailable</p>}
          >
            <Consumer />
          </V4PaneConversationProvider>
        </V4BaseConnectionContext.Provider>
      </ServiceProvider>
    );
    const view = render(pane(legacy, file.sessionId));
    expect(view.container.textContent).toBe("Workspace unavailable");
    expect(old.read).not.toHaveBeenCalled();
    view.rerender(pane(scope, file.sessionId));
    await click(buttonByLabel(view.container, "Pin notes"));
    await click(buttonByLabel(view.container, "Read attachment"));
    expect(view.container.querySelector("output")?.textContent).toBe("old data");

    view.rerender(pane(legacy, file.sessionId));
    expect(view.container.textContent).toContain("Saved pane notes");
    expect(buttonByLabel(view.container, "Read attachment").disabled).toBe(true);
    view.rerender(pane(scope, file.sessionId, replacement, false));
    expect(view.container.textContent).toContain("History retained");
    expect(buttonByLabel(view.container, "Read page range").disabled).toBe(true);
    view.rerender(pane(scope, file.sessionId, replacement));
    await click(buttonByLabel(view.container, "Read page range"));
    expect(view.container.querySelector("output")?.textContent).toBe("new; next 6");
    expect(old.read).toHaveBeenCalledTimes(1);
    await click(buttonByLabel(view.container, "Stop terminal"));
    expect(view.container.querySelector("output")?.textContent).toBe("Work terminal-a has ended");
    expect(replacement.send).toHaveBeenCalledExactlyOnceWith({ ...scope, envelope: command });

    await click(buttonByLabel(view.container, "Cancel attachment upload"));
    expect(view.container.querySelector("output")?.textContent).toBe("Upload cancelled");
    const initialUpload = replacement.begin.mock.calls[0]?.[0];
    expect(initialUpload).toMatchObject({
      ...scope,
      sessionId: file.sessionId,
      fileName: "review.pdf",
      totalBytes: 5,
    });
    expect(replacement.chunk).toHaveBeenCalledExactlyOnceWith({
      ...scope,
      sessionId: file.sessionId,
      uploadId: initialUpload?.uploadId,
      chunkIndex: 0,
      dataBase64: btoa("notes"),
    });
    expect(replacement.abort).toHaveBeenCalledExactlyOnceWith({
      ...scope,
      sessionId: file.sessionId,
      uploadId: initialUpload?.uploadId,
    });
    expect(replacement.commit).not.toHaveBeenCalled();

    view.rerender(pane(legacy, "different-session", replacement));
    expect(view.container.textContent).toBe("Workspace unavailable");
    view.rerender(pane(scope, undefined, replacement));
    expect(view.container.textContent).toContain("No local notes");
    view.rerender(pane(legacy, undefined, replacement));
    expect(view.container.textContent).toBe("Workspace unavailable");
    view.unmount();
    await act(async () => vi.runOnlyPendingTimersAsync());
    expect(old.disposeFrame).toHaveBeenCalledTimes(1);
    expect(replacement.disposeFrame).toHaveBeenCalledTimes(1);
  } finally {
    vi.useRealTimers();
  }
});
