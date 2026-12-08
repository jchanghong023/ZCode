import type { Page } from "@playwright/test";
import { BufferReader, deserialize, ProtocolMessageType, VSBuffer } from "@zcode/rpc";
import { RequestType, ResponseType } from "../../packages/rpc/src/channels.shared.ts";
import { HEADER_SIZE } from "../../packages/rpc/src/protocol.ts";

function readFrame(message: string | Buffer) {
  if (
    typeof message === "string" ||
    message.length <= HEADER_SIZE ||
    message[0] !== ProtocolMessageType.Regular ||
    message.readUInt32BE(9) !== message.length - HEADER_SIZE
  )
    return;
  const body = new BufferReader(VSBuffer.wrap(message.subarray(HEADER_SIZE)));
  const header = deserialize(body) as [kind: number, id: number, channel?: string, method?: string];
  return { header, body };
}

// Delay exactly one genuine reply; all requests, notifications and other replies pass through as-is.
// This channel uses independent RPC IDs over SocketProtocol, not sequence-ordered receipts.
export async function holdAIReqReply(page: Page, operation: string) {
  const captured = Promise.withResolvers<ResponseType>();
  const resume = Promise.withResolvers<void>();
  let claimed = false;
  let requests = 0;
  await page.routeWebSocket(
    (url) => url.pathname === "/ws",
    (client) => {
      const server = client.connectToServer();
      let heldId: number | undefined;
      client.onMessage((message) => {
        const frame = readFrame(message);
        if (frame) {
          const [kind, id, channel, method] = frame.header;
          if (kind === RequestType.Promise && channel === "aireq" && method === "call") {
            const [, path] = deserialize(frame.body) as [unknown, string];
            if (path === operation) {
              requests++;
              if (!claimed) {
                claimed = true;
                heldId = id;
              }
            }
          }
        }
        server.send(message);
      });
      server.onMessage((message) => {
        const frame = readFrame(message);
        if (frame && heldId !== undefined && frame.header[1] === heldId) {
          const [kind] = frame.header;
          if (
            kind === ResponseType.PromiseSuccess ||
            kind === ResponseType.PromiseError ||
            kind === ResponseType.PromiseErrorObj
          ) {
            heldId = undefined;
            captured.resolve(kind);
            void resume.promise.then(() => client.send(message));
            return;
          }
        }
        client.send(message);
      });
    },
  );
  return { captured: captured.promise, release: () => resume.resolve(), requests: () => requests };
}

// Keep the upstream connection alive after the browser disconnects. The same original frame
// can then arrive after the reconnected browser has read the old state.
export async function delayAIReqRequestAcrossDisconnect(page: Page, operation: string) {
  const captured = Promise.withResolvers<() => void>();
  const resumed = Promise.withResolvers<ResponseType>();
  const checked = Promise.withResolvers<void>();
  let requests = 0;
  let reconnected = false;
  await page.routeWebSocket(
    (url) => url.pathname === "/ws",
    (client) => {
      const server = client.connectToServer();
      const isReconnect = requests > 0;
      let delayedId: number | undefined;
      let checkId: number | undefined;
      client.onClose(() => {
        if (delayedId === undefined) void server.close();
      });
      client.onMessage((message) => {
        const frame = readFrame(message);
        if (frame) {
          const [kind, id, channel, method] = frame.header;
          if (kind === RequestType.Promise && channel === "aireq" && method === "call") {
            const [, path] = deserialize(frame.body) as [unknown, string];
            if (isReconnect && path === "requirementComments.list") checkId = id;
            if (path === operation && ++requests === 1) {
              delayedId = id;
              captured.resolve(() => server.send(message));
              void client.close({ code: 1011, reason: "E2E disconnect before delivery" });
              return;
            }
          }
        }
        server.send(message);
      });
      server.onMessage((message) => {
        const frame = readFrame(message);
        const kind = frame?.header[0];
        const id = frame?.header[1];
        if (delayedId !== undefined) {
          if (id === delayedId && kind !== undefined) {
            resumed.resolve(kind);
            void server.close();
          }
          return;
        }
        client.send(message);
        if (
          !reconnected &&
          checkId !== undefined &&
          id === checkId &&
          kind === ResponseType.PromiseSuccess
        ) {
          reconnected = true;
          checked.resolve();
        }
      });
    },
  );
  return {
    captured: captured.promise,
    resumed: resumed.promise,
    checked: checked.promise,
    requests: () => requests,
  };
}
