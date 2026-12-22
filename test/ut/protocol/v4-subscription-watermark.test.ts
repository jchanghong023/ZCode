import {
  conversationSnapshotSchema,
  conversationTopicFrameSchema,
  subscribeParamsSchema,
  webConversationSubscribeResultSchema,
} from "@zcode/shared/zcode-protocol-v4";
import { expect, it } from "bun:test";

it("有效订阅可从零水位恢复，拒绝没有代际或无效水位的恢复请求", () => {
  const request = { topic: "conversation/session-1", base: { logEpoch: "epoch-1", seq: 0 } };
  expect(subscribeParamsSchema.parse(request)).toEqual(request);
  for (const base of [{ logEpoch: "" }, { seq: -1 }, { seq: 0.5 }]) {
    expect(
      subscribeParamsSchema.safeParse({ ...request, base: { ...request.base, ...base } }).success,
    ).toBe(false);
  }
});

it("订阅确认、帧和快照只接纳可路由的标识与整数水位", () => {
  const ack = { subscriptionId: "sub-1", mode: "snapshot", logEpoch: "epoch-1" };
  for (const invalid of [{ subscriptionId: "" }, { logEpoch: "" }]) {
    expect(
      webConversationSubscribeResultSchema.safeParse({ ack: { ...ack, ...invalid } }).success,
    ).toBe(false);
  }

  const frame = {
    topic: "conversation/session-1",
    subscriptionId: ack.subscriptionId,
    fromSeq: 0,
    toSeq: 1,
    sentAt: 0,
    payload: { kind: "deltas", deltas: [{ op: "row.removed", fromRowId: 1 }] },
  };
  expect(conversationTopicFrameSchema.parse(frame)).toEqual<typeof frame>(frame);
  for (const invalid of [{ subscriptionId: "" }, { fromSeq: -1 }, { toSeq: 0.5 }]) {
    expect(conversationTopicFrameSchema.safeParse({ ...frame, ...invalid }).success).toBe(false);
  }

  const snapshotHeader = conversationSnapshotSchema.pick({
    sessionId: true,
    logEpoch: true,
    seq: true,
    revision: true,
  });
  const initial = { sessionId: "session-1", logEpoch: ack.logEpoch, seq: 0, revision: 0 };
  expect(snapshotHeader.parse(initial)).toEqual(initial);
  for (const invalid of [{ sessionId: "" }, { logEpoch: "" }, { seq: 0.5 }, { revision: -1 }]) {
    expect(snapshotHeader.safeParse({ ...initial, ...invalid }).success).toBe(false);
  }
});
