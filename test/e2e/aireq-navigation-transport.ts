import type { Page } from "@playwright/test";
import {
  BufferReader,
  BufferWriter,
  deserialize,
  ProtocolMessageType,
  serialize,
  VSBuffer,
} from "@zcode/rpc";

import { RequestType, ResponseType } from "../../packages/rpc/src/channels.shared.ts";
import { HEADER_SIZE } from "../../packages/rpc/src/protocol.ts";

// 帧头长度只认协议常量：硬编码会在协议变更后静默失配、hold 永不触发。
function regularFrame(frame: string | Buffer) {
  if (
    typeof frame === "string" ||
    frame.length <= HEADER_SIZE ||
    frame[0] !== ProtocolMessageType.Regular ||
    frame.readUInt32BE(9) !== frame.length - HEADER_SIZE
  )
    return;
  return new BufferReader(VSBuffer.wrap(frame.subarray(HEADER_SIZE)));
}

// 让两个浏览器都从空闲快照发送，等第一条开始运行再原样放行第二条。
export async function deferSend(page: Page, text: string, subprotocol?: string) {
  const deferred = Promise.withResolvers<() => void>();
  await page.routeWebSocket(
    (url) => url.pathname === (subprotocol ? "/ws" : "/ws/chat"),
    (browser) => {
      const server = browser.connectToServer();
      if (subprotocol && !browser.protocols().includes(subprotocol)) return;
      browser.onMessage((frame) => {
        const reader = regularFrame(frame);
        const header = reader && deserialize(reader);
        if (reader && header?.[0] === RequestType.Promise && header[3] === "sendConversationCommandV4") {
          const envelope = deserialize(reader)?.[0]?.envelope;
          if (envelope?.type === "sendText" && envelope.payload?.text === text) {
            deferred.resolve(() => server.send(frame));
            return;
          }
        }
        server.send(frame);
      });
    },
  );
  return deferred;
}

/** Hold exactly one reply on a real socket, with optional transport fault injection. */
export async function holdAIReqReply(page: Page, subprotocol?: string) {
  type Restore = () => void;
  type Held = {
    release: () => void;
    fail: () => void;
    disconnect: () => Promise<Restore>;
  };
  type Armed = {
    method: string;
    ready: (held: Held) => void;
    matchesArgs?: (args: unknown) => boolean;
  };
  let armed: Armed | undefined;
  let disconnected = false;
  let disconnectCurrent: Held["disconnect"] | undefined;
  let interruption:
    | { method: string; ready: (restore: Restore) => void; reject: (cause: unknown) => void }
    | undefined;
  const close = { code: 4001, reason: "E2E transport interrupted" };
  await page.routeWebSocket(
    (url) => url.pathname === "/ws",
    async (browser) => {
      if (subprotocol && !browser.protocols().includes(subprotocol)) {
        browser.connectToServer();
        return;
      }
      if (disconnected) {
        await browser.close(close);
        return;
      }
      const server = browser.connectToServer();
      const disconnect = async (): Promise<Restore> => {
        disconnected = true;
        const pageClosed = Promise.withResolvers<void>();
        const serverClosed = Promise.withResolvers<void>();
        // Setting close handlers disables Playwright's automatic cross-close for this fault.
        // The close() promises on their own only acknowledge dispatch, not the native handshake.
        browser.onClose(() => pageClosed.resolve());
        server.onClose(() => serverClosed.resolve());
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          await Promise.race([
            Promise.all([
              browser.close(close),
              server.close(close),
              pageClosed.promise,
              serverClosed.promise,
            ]),
            new Promise<never>((_, reject) => {
              timer = setTimeout(
                () => reject(new Error("Timed out closing the interrupted AIReq socket")),
                5_000,
              );
            }),
          ]);
        } finally {
          clearTimeout(timer);
        }
        return () => {
          disconnected = false;
        };
      };
      disconnectCurrent = disconnect;
      let pending: { id: number; ready: (held: Held) => void } | undefined;
      browser.onMessage((frame) => {
        const reader = (armed || interruption) && regularFrame(frame);
        if (reader) {
          const header = deserialize(reader);
          // 业务调用通过 call 转发操作名，原生会话服务直接发送成员名。
          if (header?.[0] === 100) {
            const body = header[3] === "call" ? deserialize(reader) : undefined;
            const method = Array.isArray(body) ? body[1] : header[3];
            if (interruption && method === interruption.method) {
              const { ready, reject } = interruption;
              interruption = undefined;
              void disconnect().then(ready, reject);
              return;
            }
            if (
              armed &&
              method === armed.method &&
              (!armed.matchesArgs || armed.matchesArgs(Array.isArray(body) ? body[2] : undefined))
            ) {
              pending = { id: header[1], ready: armed.ready };
              armed = undefined;
            }
          }
        }
        server.send(frame);
      });
      server.onMessage((frame) => {
        const reader = pending && regularFrame(frame);
        if (reader && pending) {
          const header = deserialize(reader);
          // Promise success/error/error-object, not fire-and-forget events with a coincident id.
          if (
            typeof frame !== "string" &&
            header?.[0] >= 201 &&
            header[0] <= 203 &&
            header[1] === pending.id
          ) {
            const { ready } = pending;
            pending = undefined;
            ready({
              release: () => browser.send(frame),
              fail: () => {
                const writer = new BufferWriter();
                serialize(writer, [ResponseType.PromiseErrorObj, header[1]]);
                serialize(writer, { message: "E2E transport read failed" });
                const payload = writer.buffer.buffer;
                const failed = Buffer.concat([frame.subarray(0, HEADER_SIZE), payload]);
                failed.writeUInt32BE(payload.byteLength, 9);
                browser.send(failed);
              },
              disconnect,
            });
            return;
          }
        }
        browser.send(frame);
      });
    },
  );
  const hold = (method: string, matchesArgs?: Armed["matchesArgs"]) =>
    new Promise<Held>((ready) => {
      if (armed) throw new Error(`Already waiting for the real ${armed.method} reply`);
      armed = { method, ready, matchesArgs };
    });
  const interruptBefore = (method: string) =>
    new Promise<Restore>((ready, reject) => {
      if (interruption) throw new Error(`Already waiting to interrupt ${interruption.method}`);
      interruption = { method, ready, reject };
    });
  const disconnect = () => {
    if (!disconnectCurrent) throw new Error("No real AIReq socket to disconnect");
    return disconnectCurrent();
  };
  return Object.assign(hold, { disconnect, interruptBefore });
}
