import { access } from "node:fs/promises";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import {
  OmpSubagentUnavailable,
  type OmpSubagentTarget,
} from "../../../packages/server/src/production/omp.js";
import type { OmpReviewRequest } from "../../../packages/server/src/production/omp-review.js";
import { engineHarness, parentKey } from "./harness.js";

const sources = ["personal TUI", "managed team discussion"] as const;
it.each(sources)("replays a verified offline child in %s without granting a live writer", async (source) => {
  const { engine, cwd, sessions, journal, store } = await engineHarness();
  const managed = source === "managed team discussion";
  const directory = managed ? join(store.root, "omp-sessions", "discussion") : sessions;
  const file = await journal(join(directory, "root.jsonl"), { id: "parent-native", cwd });
  await journal(
    join(directory, "root", "worker-1.jsonl"),
    {
      id: "child-native",
      cwd,
      parentSession: "parent-native",
    },
    [
      { type: "session_init", id: "init", parentToolCallId: "call-3" },
      { type: "message", id: "u1", message: { role: "user", content: "检查历史" } },
      {
        type: "message",
        id: "a1",
        message: { role: "assistant", model: "local-fixture", content: "已检查" },
      },
    ],
  );
  const target: OmpSubagentTarget = {
    scope: "chat",
    sessionId: "web-parent",
    journal: { file, nativeId: "parent-native" },
    tui: !managed,
    ...(managed && { managedDiscussion: true }),
    ambiguous: true,
    agentId: "worker-1",
    parentToolCallId: "call-3",
  };
  await expect(engine.readSubagentTranscript(target)).resolves.toMatchObject({
    nativeId: "child-native",
    live: false,
    rows: expect.arrayContaining([
      expect.objectContaining({ kind: "assistantText", text: "已检查" }),
    ]),
  });
  await expect(engine.subagentCapability(target)).resolves.toEqual({
    canSend: false,
    actualModel: "local-fixture",
  });
  const callbacks = { onAdmitted: vi.fn(), onUndelivered: vi.fn(), onChanged: vi.fn() };
  await expect(engine.sendSubagentText(target, "新消息", callbacks)).rejects.toBeInstanceOf(
    OmpSubagentUnavailable,
  );
  expect(callbacks.onAdmitted).not.toHaveBeenCalled();
  expect(callbacks.onUndelivered).not.toHaveBeenCalled();
  expect(callbacks.onChanged).not.toHaveBeenCalled();
  await expect(
    engine.readSubagentTranscript({ ...target, parentToolCallId: "call-4" }),
  ).resolves.toBeNull();
  await expect(
    engine.readSubagentTranscript({ ...target, journal: { file, nativeId: "replaced" } }),
  ).resolves.toBeNull();
  await expect(
    engine.subagentCapability({ ...target, parentToolCallId: "call-4" }),
  ).resolves.toEqual({ canSend: false });
  expect(
    engine.ownsParentWriter("chat", "web-parent", {
      root: sessions,
      file,
      nativeId: "parent-native",
    }),
  ).toBe(false);
  expect(engine.hasBackgroundWork("chat", "web-parent")).toBe(false);
  const otherSource = managed
    ? { ...target, managedDiscussion: undefined, tui: true }
    : { ...target, managedDiscussion: true as const, tui: false };
  await expect(engine.readSubagentTranscript(otherSource)).resolves.toBeNull();
  await engine.releaseUnusedParent("chat", "web-parent");
  await access(file);
});

it("drops the current AIReq parent binding transactionally while old transcript and review history remain readable", async () => {
  const { engine, cwd, journal, store } = await engineHarness();
  const parent = await journal(join(store.root, "omp-sessions", "aireq", "review-parent.jsonl"), {
    id: "old-parent",
    cwd,
  });
  const agentId = "review-" + "a".repeat(64);
  const child = await journal(
    join(store.root, "omp-sessions", "aireq", "review-parent", `${agentId}.jsonl`),
    {
      id: "old-review",
      cwd,
      parentSession: parent,
    },
    [
      { type: "message", id: "u1", message: { role: "user", content: "评审设计" } },
      {
        type: "message",
        id: "a1",
        message: { role: "assistant", content: "仍能查看的评审", model: "archived-review" },
      },
    ],
  );
  const binding = { file: parent, nativeId: "old-parent" };
  const key = parentKey("aireq", "session");
  const assignment = { agentId, journal: binding };
  store.set("omp-file:" + key, parent);
  store.set("omp-review-parent:" + key, binding);
  store.set("omp-turn-journal:" + JSON.stringify(["aireq", "session", "review-turn"]), binding);
  store.set("omp-review-journal:" + JSON.stringify(["session", "review-turn"]), assignment);
  const clearDiscussion = store.db.transaction(() => engine.resetDiscussionJournal("session"));
  const release = clearDiscussion();
  expect(release).toBeTypeOf("function");
  release?.();
  expect(store.get("omp-file:" + key)).toBeNull();
  expect(store.get("omp-review-parent:" + key)).toBeNull();
  expect(engine.transcriptJournal("aireq", "session", "review-turn")).toEqual(binding);
  expect(engine.transcriptJournal("chat", "session", "review-turn")).toBeUndefined();
  expect(engine.transcriptJournal("aireq", "session", "unknown-turn")).toBeUndefined();
  expect(engine.reviewChild("session", "review-turn")).toEqual(assignment);
  await expect(
    engine.readReviewChildTranscript("session", "review-turn", agentId),
  ).resolves.toMatchObject({
    actualModel: "archived-review",
    nativeId: "old-review",
    rows: expect.arrayContaining([
      expect.objectContaining({ kind: "assistantText", text: "仍能查看的评审" }),
    ]),
  });
  await expect(
    engine.readReviewChildTranscript("session", "other-turn", agentId),
  ).resolves.toBeNull();
  await expect(
    engine.readReviewChildTranscript("session", "review-turn", "review-" + "b".repeat(64)),
  ).resolves.toBeNull();
  await access(child);
});

it("returns a harmless unknown status for a persisted running scout without an active parent", async () => {
  const { engine, store } = await engineHarness();
  const base = { turnId: "turn", agentId: "worker", nativeId: "historical-parent" };
  const running = { ...base, parentToolCallId: "active", status: "running" };
  const completed = { ...base, parentToolCallId: "settled", status: "completed" };
  store.set("omp-scout:" + JSON.stringify(["discussion", "turn", "active"]), running);
  store.set("omp-scout:" + JSON.stringify(["discussion", "turn", "settled"]), completed);
  expect(engine.scoutAssignment("discussion", "turn", "active")).toEqual({
    ...running,
    status: "unknown",
  });
  expect(engine.scoutAssignment("discussion", "turn", "settled")).toEqual(completed);
  expect(engine.scoutAssignment("someone-else", "turn", "active")).toBeUndefined();
  expect(engine.hasBackgroundWork("aireq", "discussion")).toBe(false);
});

it("rejects cancelled and mismatched review requests without starting a worker or writing a child assignment", async () => {
  const { engine, cwd, store, journal } = await engineHarness();
  const parent = await journal(join(store.root, "omp-sessions", "aireq", "verified.jsonl"), {
    id: "verified-native",
    cwd,
  });
  store.set("omp-file:" + parentKey("aireq", "review"), parent);
  const request: OmpReviewRequest = {
    cwd,
    sessionId: "review",
    turnId: "turn",
    prompt: "评审",
    instructions: "检查设计",
    parentJournal: { file: parent, nativeId: "stale-native" },
    selection: { providerId: "fixture", modelId: "unused" },
    signal: new AbortController().signal,
    onChild: vi.fn(),
  };
  const cancelled = new Error("评审取消");
  await expect(engine.runReview({ ...request, signal: AbortSignal.abort(cancelled) })).rejects.toBe(
    cancelled,
  );
  await expect(engine.runReview(request)).rejects.toMatchObject({
    message: "OMP 评审会话不可恢复。",
    publicMessage: true,
  });
  expect(request.onChild).not.toHaveBeenCalled();
  expect(engine.reviewChild("review", "turn")).toBeUndefined();
  await access(parent);
});

it("does not dispatch a review cancelled while its verified parent journal is closing", async () => {
  const { engine, cwd, store, journal, sdk, open } = await engineHarness();
  const parent = await journal(join(store.root, "omp-sessions", "aireq", "closing.jsonl"), {
    id: "closing-native",
    cwd,
  });
  const key = "omp-file:" + parentKey("aireq", "closing");
  store.set(key, parent);
  const closing = Promise.withResolvers<void>();
  const allowClose = Promise.withResolvers<void>();
  const original = await open(parent);
  sdk.SessionManager.open = async () => ({
    ...original,
    async close() {
      closing.resolve();
      await allowClose.promise;
      await original.close();
    },
  });
  const controller = new AbortController();
  const onChild = vi.fn();
  const review = engine.runReview({
    cwd,
    sessionId: "closing",
    turnId: "turn",
    prompt: "检查",
    instructions: "检查配置",
    parentJournal: { file: parent, nativeId: "closing-native" },
    selection: { providerId: "fixture", modelId: "unused" },
    signal: controller.signal,
    onChild,
  });
  const reason = new Error("关闭日志时撤销评审");
  const rejected = expect(review).rejects.toBe(reason);
  await Promise.race([closing.promise, review]);
  controller.abort(reason);
  allowClose.resolve();
  await rejected;
  expect(onChild).not.toHaveBeenCalled();
  expect(engine.reviewChild("closing", "turn")).toBeUndefined();
  expect(store.get(key)).toBe(parent);
});
