import { access, rename, symlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import { expect, it, vi } from "bun:test";
import { workspaceRefOf } from "../../../packages/server/src/native/runtime.js";
import {
  OmpSubagentUnavailable,
  type OmpSubagentTarget,
} from "../../../packages/server/src/production/omp.js";
import type { OmpReviewRequest } from "../../../packages/server/src/production/omp-review.js";
import { engineHarness, parentKey } from "./harness.js";

it("replays a verified offline free-discussion child without granting a live writer", async () => {
  const { engine, cwd, journal, store } = await engineHarness();
  const directory = join(store.root, "omp-sessions", "discussion");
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
    managedDiscussion: true,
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
  expect(engine.hasBackgroundWork("chat", "web-parent")).toBe(false);
  await expect(engine.readSubagentTranscript({ ...target, managedDiscussion: undefined })).resolves.toBeNull();
  await engine.releaseUnusedParent("chat", "web-parent");
  await access(file);
});

it.each(["legacy namespace", "recorded journal path"] as const)(
  "opens relocated child history using %s without trusting a same-name foreign parent",
  async (source) => {
    const { engine, cwd, journal, store } = await engineHarness();
    const parentName = "parent.jsonl";
    const directory = join(store.root, "omp-sessions", "discussion");
    await journal(join(directory, parentName), { id: "native-parent", cwd });
    const oldRoot = join(store.root, "nonexistent-old-root");
    const originalPath = join(oldRoot, "omp-sessions", "discussion", parentName);
    store.set("native:discussion:workspace", workspaceRefOf({
      workspacePath: join(store.root, source === "legacy namespace" ? "nonexistent-old-root" : "first-root", "discussion"),
    }));
    const child = join(directory, "parent", "worker.jsonl");
    const childJournal = (parentSession: string) => journal(
      child,
      { id: "native-child", cwd, parentSession },
      [
        { type: "session_init", id: "init", parentToolCallId: "call-1" },
        { type: "message", id: "u", message: { role: "user", content: "还有进展吗？" } },
        { type: "message", id: "a", message: { role: "assistant", content: "已恢复记录" } },
      ],
    );
    const key = "omp-turn-journal:" + JSON.stringify(["chat", "discussion", "turn"]);
    store.set(key, {
      file: parentName,
      nativeId: "native-parent",
      ...(source === "recorded journal path" && { recordedPath: originalPath }),
    });
    const parent = engine.transcriptJournal("chat", "discussion", "turn", true);
    if (!parent) throw new Error("Missing persisted parent");
    const target: OmpSubagentTarget = {
      scope: "chat",
      sessionId: "discussion",
      managedDiscussion: true,
      agentId: "worker",
      parentToolCallId: "call-1",
      ambiguous: true,
      journal: parent,
    };
    await childJournal(originalPath);
    await expect(engine.readSubagentTranscript(target)).resolves.toMatchObject({
      nativeId: "native-child",
      live: false,
      rows: expect.arrayContaining([expect.objectContaining({ kind: "assistantText", text: "已恢复记录" })]),
    });
    await expect(engine.readSubagentTranscript({ ...target, parentToolCallId: "other-call" })).resolves.toBeNull();
    await expect(engine.readSubagentTranscript({
      ...target, journal: { ...parent, nativeId: "another-native-parent" },
    })).resolves.toBeNull();
    await expect(engine.readSubagentTranscript({
      ...target, journal: { ...parent, nativeId: undefined },
    })).resolves.toBeNull();
    await childJournal(join(store.root, "another-old-root", "omp-sessions", "discussion", parentName));
    await expect(engine.readSubagentTranscript(target)).resolves.toBeNull();
    await childJournal(originalPath);
    const linkedDirectory = join(store.root, "external-child-directory");
    await rename(dirname(child), linkedDirectory);
    await symlink(linkedDirectory, dirname(child), "junction");
    await expect(engine.readSubagentTranscript(target)).resolves.toBeNull();
  },
);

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
  expect(engine.scoutAssignment("discussion", "turn", "settled")).toEqual<typeof completed>(completed);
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
