import { describe, expect, it, vi } from "bun:test";
import {
  ChunkStream,
  Emitter,
  MessagePortProtocol,
  ProtocolMessage,
  ProtocolMessageType,
  SocketProtocol,
  VSBuffer,
  type IDisposable,
  type ISocket,
  type MessagePortLike,
  type MessagePortPayload,
} from "../../../packages/rpc/src/index.js";
import { writeProtocolMessage } from "../../../packages/rpc/src/protocol.js";

function buf(...bytes: number[]): VSBuffer {
  return VSBuffer.wrap(new Uint8Array(bytes));
}

/** 内存 ISocket：write 默认丢弃，peer 连通后投递给对端，可按片大小分片。 */
class TestSocket implements ISocket {
  private readonly dataEmitter = new Emitter<VSBuffer>();
  private readonly closeEmitter = new Emitter<void>();
  private readonly endEmitter = new Emitter<void>();
  readonly onData = this.dataEmitter.event;
  readonly onClose = this.closeEmitter.event;
  readonly onEnd = this.endEmitter.event;
  peer: TestSocket | undefined;
  chunkSize: number | undefined;
  disposeCalls = 0;
  wrote: VSBuffer[] = [];

  write(buffer: VSBuffer): void {
    this.wrote.push(buffer);
    if (!this.peer) return;
    if (!this.chunkSize) {
      this.peer.fireData(buffer);
      return;
    }
    for (let offset = 0; offset < buffer.byteLength; offset += this.chunkSize) {
      this.peer.fireData(buffer.slice(offset, offset + this.chunkSize));
    }
  }

  end(): void {
    this.fireEnd();
  }

  drain(): Promise<void> {
    return Promise.resolve();
  }

  dispose(): void {
    this.disposeCalls += 1;
  }

  fireData(data: VSBuffer): void {
    this.dataEmitter.fire(data);
  }

  fireClose(): void {
    this.closeEmitter.fire();
  }

  fireEnd(): void {
    this.endEmitter.fire();
  }

  disposeEmitters(): void {
    this.dataEmitter.dispose();
    this.closeEmitter.dispose();
    this.endEmitter.dispose();
  }
}

function linkedSockets(): {
  a: TestSocket;
  b: TestSocket;
  protocolA: SocketProtocol;
  protocolB: SocketProtocol;
} {
  const a = new TestSocket();
  const b = new TestSocket();
  a.peer = b;
  b.peer = a;
  return { a, b, protocolA: new SocketProtocol(a), protocolB: new SocketProtocol(b) };
}

describe("ChunkStream", () => {
  it("peek 不消费，read 后游标前进，剩余字节可再次读取", () => {
    const stream = new ChunkStream();
    stream.acceptChunk(buf(1, 2, 3));
    expect(stream.byteLength).toBe(3);
    expect([...(stream.peek(2)?.buffer ?? [])]).toEqual([1, 2]);
    expect(stream.byteLength).toBe(3);
    expect([...(stream.read(2)?.buffer ?? [])]).toEqual([1, 2]);
    expect([...(stream.peek(1)?.buffer ?? [])]).toEqual([3]);
    expect(stream.byteLength).toBe(1);
  });

  it("跨多个 chunk 拼接 peek 与 read，尾片保留余下字节", () => {
    const stream = new ChunkStream();
    stream.acceptChunk(buf(1, 2));
    stream.acceptChunk(buf(3, 4, 5));
    expect([...(stream.peek(4)?.buffer ?? [])]).toEqual([1, 2, 3, 4]);
    expect([...(stream.read(4)?.buffer ?? [])]).toEqual([1, 2, 3, 4]);
    expect([...(stream.read(1)?.buffer ?? [])]).toEqual([5]);
    expect(stream.byteLength).toBe(0);
    expect(stream.read(1)).toBeNull();
    expect(stream.peek(1)).toBeNull();
  });

  it("read 不足返回 null 且不消费；skip 越界抛错", () => {
    const stream = new ChunkStream();
    stream.acceptChunk(buf(1, 2));
    expect(stream.read(3)).toBeNull();
    expect(stream.byteLength).toBe(2);
    expect(() => stream.skip(3)).toThrow(/超出可读范围/);
    stream.skip(1);
    expect([...(stream.read(1)?.buffer ?? [])]).toEqual([2]);
  });

  it("恰好整块读取时直接交出原 chunk，随后 clear 清空并可复用", () => {
    const stream = new ChunkStream();
    const chunk = buf(7, 8);
    stream.acceptChunk(chunk);
    expect(stream.read(2)).toBe(chunk);
    stream.acceptChunk(buf(1));
    stream.clear();
    expect(stream.byteLength).toBe(0);
    expect(stream.read(1)).toBeNull();
    stream.acceptChunk(buf(9));
    expect([...(stream.read(1)?.buffer ?? [])]).toEqual([9]);
  });
});

describe("writeProtocolMessage 帧格式", () => {
  it("按 type|id|ack|length 大端头加负载编码", () => {
    const frame = writeProtocolMessage(
      new ProtocolMessage(ProtocolMessageType.Regular, 0x01020304, 0x05060708, buf(9, 10)),
    );
    expect([...frame.buffer]).toEqual([
      ProtocolMessageType.Regular,
      0x01,
      0x02,
      0x03,
      0x04,
      0x05,
      0x06,
      0x07,
      0x08,
      0,
      0,
      0,
      2,
      9,
      10,
    ]);
    const message = new ProtocolMessage(ProtocolMessageType.KeepAlive, 1, 2, buf(1));
    expect(message.byteLength).toBe(14);
  });
});

describe("SocketProtocol", () => {
  it("双向往返二进制与空负载，顺序不乱", () => {
    const { protocolA, protocolB } = linkedSockets();
    const receivedA: number[][] = [];
    const receivedB: number[][] = [];
    protocolA.onMessage((m) => receivedA.push([...m.buffer]));
    protocolB.onMessage((m) => receivedB.push([...m.buffer]));
    try {
      protocolA.send(buf(1, 2, 3));
      protocolB.send(buf());
      protocolA.send(VSBuffer.fromString("hello"));
      protocolB.send(buf(255));
      expect(receivedB).toEqual([[1, 2, 3], [...VSBuffer.fromString("hello").buffer]]);
      expect(receivedA).toEqual([[], [255]]);
    } finally {
      protocolA.dispose();
      protocolB.dispose();
    }
  });

  it("单次 write 粘连的两帧被依次拆出", () => {
    const { b, protocolA, protocolB } = linkedSockets();
    const received: number[][] = [];
    protocolB.onMessage((m) => received.push([...m.buffer]));
    try {
      const frame1 = writeProtocolMessage(
        new ProtocolMessage(ProtocolMessageType.Regular, 0, 0, buf(1)),
      );
      const frame2 = writeProtocolMessage(
        new ProtocolMessage(ProtocolMessageType.Regular, 0, 0, buf(2, 3)),
      );
      b.fireData(VSBuffer.concat([frame1, frame2]));
      expect(received).toEqual([[1], [2, 3]]);
    } finally {
      protocolA.dispose();
      protocolB.dispose();
    }
  });

  it("头与体被任意分片到达时先攒齐整帧才投递，不丢帧头", () => {
    const { a, protocolA, protocolB } = linkedSockets();
    a.chunkSize = 2;
    const received: number[][] = [];
    protocolB.onMessage((m) => received.push([...m.buffer]));
    try {
      protocolA.send(buf(10, 20, 30, 40, 50));
      expect(received).toEqual([[10, 20, 30, 40, 50]]);
    } finally {
      protocolA.dispose();
      protocolB.dispose();
    }
  });

  it("帧不完整时等待后续分片，补齐后一次性投递", () => {
    const { b, protocolA, protocolB } = linkedSockets();
    const received: number[][] = [];
    protocolB.onMessage((m) => received.push([...m.buffer]));
    try {
      const frame = writeProtocolMessage(
        new ProtocolMessage(ProtocolMessageType.Regular, 0, 0, buf(5, 6, 7, 8)),
      );
      b.fireData(frame.slice(0, 13 + 2));
      expect(received).toEqual([]);
      b.fireData(frame.slice(13 + 2));
      expect(received).toEqual([[5, 6, 7, 8]]);
    } finally {
      protocolA.dispose();
      protocolB.dispose();
    }
  });

  it("非 Regular 帧（Control/Ack/KeepAlive/Disconnect）被忽略且不关闭连接", () => {
    const { b, protocolA, protocolB } = linkedSockets();
    const received: number[][] = [];
    const closed = vi.fn();
    protocolB.onMessage((m) => received.push([...m.buffer]));
    protocolB.onClose(closed);
    try {
      for (const type of [
        ProtocolMessageType.Control,
        ProtocolMessageType.Ack,
        ProtocolMessageType.KeepAlive,
        ProtocolMessageType.Disconnect,
        ProtocolMessageType.Pause,
      ]) {
        b.fireData(writeProtocolMessage(new ProtocolMessage(type, 0, 0, buf(1, 2))));
      }
      b.fireData(
        writeProtocolMessage(new ProtocolMessage(ProtocolMessageType.Regular, 0, 0, buf(3))),
      );
      expect(received).toEqual([[3]]);
      expect(closed).not.toHaveBeenCalled();
    } finally {
      protocolA.dispose();
      protocolB.dispose();
    }
  });

  it("socket close 与 end 都至多触发一次 onClose，关闭后发送抛错、迟到数据被忽略", () => {
    const { b, protocolA, protocolB } = linkedSockets();
    const received: VSBuffer[] = [];
    const closed = vi.fn();
    protocolB.onMessage((m) => received.push(m));
    protocolB.onClose(closed);
    try {
      b.fireClose();
      b.fireEnd();
      b.fireClose();
      expect(closed).toHaveBeenCalledTimes(1);
      expect(() => protocolB.send(buf(1))).toThrow("SocketProtocol is closed");
      b.fireData(
        writeProtocolMessage(new ProtocolMessage(ProtocolMessageType.Regular, 0, 0, buf(9))),
      );
      expect(received).toEqual([]);
      protocolB.dispose();
      protocolB.dispose();
      expect(closed).toHaveBeenCalledTimes(1);
    } finally {
      protocolA.dispose();
    }
  });

  it("dispose 终结连接，disconnect 同时释放底层 socket", () => {
    const { a, b, protocolA, protocolB } = linkedSockets();
    const closedB = vi.fn();
    protocolB.onClose(closedB);
    protocolB.disconnect();
    expect(b.disposeCalls).toBe(1);
    expect(closedB).toHaveBeenCalledTimes(1);
    expect(() => protocolB.send(buf(1))).toThrow(/closed/);
    expect(a.disposeCalls).toBe(0);
    protocolA.dispose();
  });

  it("drain 委托给 socket 的 drain", async () => {
    const { a, protocolA, protocolB } = linkedSockets();
    const drained = vi.fn(() => Promise.resolve());
    a.drain = drained;
    try {
      await protocolA.drain();
      expect(drained).toHaveBeenCalledTimes(1);
    } finally {
      protocolA.dispose();
      protocolB.dispose();
    }
  });

  it("订阅 onMessage 的回调可同步发送回程帧（重入不丢帧）", () => {
    const { protocolA, protocolB } = linkedSockets();
    const echoed: number[][] = [];
    protocolB.onMessage((m) => {
      protocolB.send(buf(m.readUInt8(0) + 1));
    });
    protocolA.onMessage((m) => echoed.push([...m.buffer]));
    try {
      protocolA.send(buf(41));
      expect(echoed).toEqual([[42]]);
    } finally {
      protocolA.dispose();
      protocolB.dispose();
    }
  });
});

class TestMessagePort implements MessagePortLike {
  private readonly listeners = new Set<(e: { data: MessagePortPayload }) => void>();
  posted: MessagePortPayload[] = [];
  peer: TestMessagePort | undefined;
  started = false;
  closeCalls = 0;
  removedTypes: string[] = [];

  addEventListener(_type: "message", listener: (e: { data: MessagePortPayload }) => void): void {
    this.listeners.add(listener);
  }

  removeEventListener(type: "message", listener: (e: { data: MessagePortPayload }) => void): void {
    this.removedTypes.push(type);
    this.listeners.delete(listener);
  }

  postMessage(message: MessagePortPayload): void {
    this.posted.push(message);
    if (this.peer) this.peer.deliver(message);
  }

  start(): void {
    this.started = true;
  }

  close(): void {
    this.closeCalls += 1;
  }

  deliver(data: MessagePortPayload): void {
    for (const listener of this.listeners) listener({ data });
  }

  get listenerCount(): number {
    return this.listeners.size;
  }
}

function linkedPorts(): {
  a: TestMessagePort;
  b: TestMessagePort;
  protoA: MessagePortProtocol;
  protoB: MessagePortProtocol;
} {
  const a = new TestMessagePort();
  const b = new TestMessagePort();
  a.peer = b;
  b.peer = a;
  return { a, b, protoA: new MessagePortProtocol(a), protoB: new MessagePortProtocol(b) };
}

describe("MessagePortProtocol", () => {
  it("构造时 start 端口，二进制负载原样往返（含空负载）", () => {
    const { a, protoA, protoB } = linkedPorts();
    const received: number[][] = [];
    protoB.onMessage((m) => received.push([...m.buffer]));
    protoA.send(buf(1, 2));
    protoA.send(VSBuffer.alloc(0));
    expect(a.started).toBe(true);
    expect(received).toEqual([[1, 2], []]);
    protoA.disconnect();
    protoB.disconnect();
  });

  it("真实流控帧只进入 onFlowState，不进入消息通道", () => {
    const { protoA, protoB } = linkedPorts();
    const states: string[] = [];
    const messages = vi.fn();
    protoB.onFlowState((s) => states.push(s));
    protoB.onMessage(messages);
    protoA.sendFlowState("saturated");
    protoA.sendFlowState("drained");
    expect(states).toEqual(["saturated", "drained"]);
    expect(messages).not.toHaveBeenCalled();
    protoA.disconnect();
    protoB.disconnect();
  });

  it("伪造流控（多余字段、非法状态）与普通对象、数组负载一律丢弃", () => {
    const { b, protoA, protoB } = linkedPorts();
    const messages = vi.fn();
    const states = vi.fn();
    protoB.onMessage(messages);
    protoB.onFlowState(states);
    b.deliver({
      __zcodeRpcControl: "connection-flow-v1",
      state: "saturated",
      extra: 1,
    } as MessagePortPayload);
    b.deliver({
      __zcodeRpcControl: "connection-flow-v1",
      state: "paused",
    } as unknown as MessagePortPayload);
    b.deliver({ hello: "world" } as unknown as MessagePortPayload);
    b.deliver([1, 2, 3] as unknown as MessagePortPayload);
    expect(messages).not.toHaveBeenCalled();
    expect(states).not.toHaveBeenCalled();
    // 随后真实二进制仍可正常到达，丢弃不破坏通道。
    protoA.send(buf(7));
    expect(messages).toHaveBeenCalledTimes(1);
    protoA.disconnect();
    protoB.disconnect();
  });

  it("sendFlowState 发送带版本标记的控制对象", () => {
    const { a, protoA, protoB } = linkedPorts();
    protoA.sendFlowState("drained");
    expect(a.posted).toEqual([{ __zcodeRpcControl: "connection-flow-v1", state: "drained" }]);
    protoA.disconnect();
    protoB.disconnect();
  });

  it("disconnect 摘除监听并关闭端口，之后到达的消息被忽略", () => {
    const { a, protoA, protoB } = linkedPorts();
    const messages = vi.fn();
    protoB.onMessage(messages);
    protoB.disconnect();
    expect(a.listenerCount).toBe(1); // A 侧监听仍在
    protoA.send(buf(1));
    expect(messages).not.toHaveBeenCalled();
    protoA.disconnect();
  });

  it("订阅返回的 disposable 可取消投递且不影响其他订阅者", () => {
    const { protoA, protoB } = linkedPorts();
    const first = vi.fn();
    const second = vi.fn();
    const disposable: IDisposable = protoB.onMessage(first);
    protoB.onMessage(second);
    protoA.send(buf(1));
    disposable.dispose();
    protoA.send(buf(2));
    expect(first).toHaveBeenCalledTimes(1);
    expect(first.mock.calls[0]?.[0]).toBeInstanceOf(VSBuffer);
    expect(second).toHaveBeenCalledTimes(2);
    protoA.disconnect();
    protoB.disconnect();
  });
});
