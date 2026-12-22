import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import type { WireConversationRow } from "@zcode/shared/zcode-protocol-v4";
import { createHarness, makeActiveTurn, makeSession, userRow } from "../server-native/helpers.js";
import { createDiscussionHarness, discussionTarget, type DiscussionHarness } from "./harness.js";

let harness: DiscussionHarness;

beforeEach(() => {
  harness = createDiscussionHarness();
});

afterEach(() => {
  harness.cleanup();
});

function injectDiscussion(
  sessionId: string,
  options: {
    lastActivityAt?: number;
    rows?: WireConversationRow[];
    activeTurn?: {
      controller: AbortController;
      work: {
        kind: "primaryTurn";
        foregroundExecutionId: string;
        sourceCommandId: string;
        startedAt: number;
      };
    } | null;
    documentReview?: boolean;
    target?: boolean;
  } = {},
) {
  const activeTurn =
    options.activeTurn === undefined
      ? null
      : options.activeTurn === null
        ? null
        : options.documentReview
          ? { ...options.activeTurn, documentReview: true }
          : options.activeTurn;
  const session = makeSession(harness.workspace, {
    sessionId,
    lastActivityAt: options.lastActivityAt ?? 1_000,
    rows: options.rows ?? [],
    activeTurn,
  });
  harness.runtime.sessions.set(sessionId, session);
  if (options.target !== false) harness.setTarget(sessionId, discussionTarget(sessionId));
  return session;
}

describe("listRecentAIReqDiscussions", () => {
  it("sorts running first, then participated, then latest activity, and hides unbound or empty sessions", async () => {
    // Participated: a real input row whose command receipt is an accepted input.
    const participatedSession = injectDiscussion("sess-part", {
      lastActivityAt: 100,
      activeTurn: makeActiveTurn("turn-part"),
    });
    const admitted = await harness.send(
      harness.envelope({
        type: "sendText",
        sessionId: "sess-part",
        commandId: "cmd-part-send",
        payload: { text: "参与过的输入", streamingBehavior: "followUp" },
      }),
    );
    expect(admitted).toMatchObject({
      status: "accepted",
      result: { type: "inputAccepted" },
    });
    participatedSession.activeTurn = null;
    participatedSession.rows.push(
      userRow(1, "参与过的输入", { sourceCommandId: "cmd-part-send", clientId: "client1" }),
    );

    injectDiscussion("sess-new", {
      lastActivityAt: 999,
      rows: [userRow(1, "没回执的输入", { sourceCommandId: "cmd-other", clientId: "client1" })],
    });
    injectDiscussion("sess-run", {
      lastActivityAt: 1,
      activeTurn: makeActiveTurn("turn-run"),
      rows: [userRow(1, "运行中", { sourceCommandId: "cmd-run", clientId: "client1" })],
    });
    injectDiscussion("sess-doc", {
      lastActivityAt: 500,
      activeTurn: makeActiveTurn("turn-doc"),
      documentReview: true,
      rows: [userRow(1, "评审占用", { sourceCommandId: "cmd-doc", clientId: "client1" })],
    });
    injectDiscussion("sess-unbound", {
      lastActivityAt: 2_000,
      target: false,
      rows: [userRow(1, "无绑定", { sourceCommandId: "cmd-unbound", clientId: "client1" })],
    });
    injectDiscussion("sess-empty", { lastActivityAt: 3_000, rows: [] });

    const entries = await harness.service.listRecentAIReqDiscussions?.();
    expect(entries?.map((entry) => entry.irId)).toEqual([
      "ir-sess-run",
      "ir-sess-part",
      "ir-sess-new",
      "ir-sess-doc",
    ]);
    expect(entries?.[0]).toMatchObject({ irId: "ir-sess-run", running: true, participated: false });
    expect(entries?.[1]).toMatchObject({
      irId: "ir-sess-part",
      running: false,
      participated: true,
      title: "讨论-sess-part",
      projectName: "项目一",
      lastActivityAt: 100,
    });
    expect(entries?.[3]).toMatchObject({ irId: "ir-sess-doc", running: false });
    expect(harness.engine.run).not.toHaveBeenCalled();
  });

  it("an input row from another client is not counted as participated", async () => {
    const session = injectDiscussion("sess-other-client", { lastActivityAt: 100 });
    session.activeTurn = makeActiveTurn("turn-other-client");
    const admitted = await harness.send(
      harness.envelope({
        type: "sendText",
        sessionId: "sess-other-client",
        commandId: "cmd-other-send",
        payload: { text: "本机输入", streamingBehavior: "followUp" },
      }),
    );
    expect(admitted.status).toBe("accepted");
    session.activeTurn = null;
    // Same command id, but the row attributes it to a different client.
    session.rows.push(
      userRow(1, "本机输入", { sourceCommandId: "cmd-other-send", clientId: "someone-else" }),
    );

    const entries = await harness.service.listRecentAIReqDiscussions?.();
    expect(entries).toMatchObject([{ irId: "ir-sess-other-client", participated: false }]);
  });

  it("chat mode rejects the aireq discussion list and extra arguments are invalid", async () => {
    const chat = createHarness("chat");
    try {
      await expect(chat.service.listRecentAIReqDiscussions?.()).rejects.toThrow(/不支持/);
    } finally {
      chat.cleanup();
    }

    await expect(
      (harness.service.listRecentAIReqDiscussions as (arg: string) => Promise<unknown>)("extra"),
    ).rejects.toThrow();
  });
});
