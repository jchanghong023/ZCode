import { appendFile, cp, readFile, rm } from "node:fs/promises";
import type { Session } from "../../../packages/server/src/production/omp-sdk.js";
import { join } from "node:path";
import { expect, it } from "bun:test";
import { engineHarness, parentKey } from "./harness.js";

it("renames only the workbench journal without touching a free discussion with the same session ID", async () => {
  const { engine, cwd, journal, store } = await engineHarness();
  const file = await journal(join(store.root, "omp-sessions", "aireq", "bound.jsonl"), { id: "bound", cwd });
  const other = await journal(join(store.root, "omp-sessions", "discussion", "neighbor.jsonl"), { id: "neighbor", cwd });
  const key = parentKey("aireq", "same-id");
  store.set("omp-file:" + key, file);
  store.set("omp-file:" + parentKey("chat", "same-id"), "neighbor.jsonl");
  await engine.rename(key, "仅更改网页会话");
  expect(await readFile(file, "utf8")).toContain("仅更改网页会话");
  expect(await readFile(other, "utf8")).not.toContain("仅更改网页会话");
});

it.each(["legacy", "relative"])("reopens only the copied business journal and its verified children (%s)", async (format) => {
  const { engine, cwd, journal, store, root, makeTurn, settingsFailure } = await engineHarness();
  const old = join(root, "old", "omp-sessions", "aireq");
  const current = join(store.root, "omp-sessions", "aireq");
  const file = await journal(join(old, "parent.jsonl"), { id: "parent", cwd });
  await appendFile(file, JSON.stringify({
    type: "custom", customType: "vibe-session-lifecycle",
    data: {
      version: 1, id: "scout", ownerId: "owner", parentSessionId: "parent", action: "spawn",
      cli: "scout", agent: "scout", childSessionFile: "scout.jsonl",
    },
  }) + "\n");
  const agentId = `review-${"c".repeat(64)}`;
  for (const id of ["scout", agentId])
    await journal(join(old, "parent", `${id}.jsonl`), { id, cwd, parentSession: file }, [
      { type: "message", id: "u", message: { role: "user", content: "请核对材料" } },
      { type: "message", id: "m", message: { role: "assistant", content: "已核对材料" } },
    ]);
  await cp(old, current, { recursive: true });
  const turn = makeTurn("aireq", "discussion");
  const legacy = format === "legacy";
  const saved = legacy ? { file, nativeId: "parent" }
    : { file: "parent.jsonl", recordedPath: file, nativeId: "parent" };
  store.set("omp-file:" + turn.key, legacy ? file : saved);
  store.set("omp-turn-journal:" + JSON.stringify(["aireq", "discussion", "turn"]), saved);
  store.set("omp-review-journal:" + JSON.stringify(["discussion", "review"]), { agentId, journal: saved });
  await engine.rename(turn.key, "已迁移");
  const copied = join(current, "parent.jsonl");
  expect(await readFile(copied, "utf8")).toContain("已迁移");
  expect(await readFile(file, "utf8")).not.toContain("已迁移");
  await rm(old, { recursive: true });
  await expect(engine.run(turn)).rejects.toMatchObject({ cause: settingsFailure });
  const parent = engine.transcriptJournal("aireq", "discussion", "turn");
  if (!parent) throw new Error("Missing parent");
  const target = {
    scope: "aireq" as const, sessionId: "discussion", journal: parent, scout: true,
    agentId: "scout", parentToolCallId: "call", ambiguous: false,
  };
  const result = { rows: expect.arrayContaining([expect.objectContaining({ text: "已核对材料" })]) };
  await expect(engine.readSubagentTranscript(target)).resolves.toMatchObject(result);
  await expect(engine.readReviewChildTranscript("discussion", "review", agentId)).resolves.toMatchObject(result);
  await journal(copied, { id: "unrelated", cwd });
  await expect(engine.rename(turn.key, "拒绝覆盖")).rejects.toThrow();
  expect(await readFile(copied, "utf8")).not.toContain("拒绝覆盖");
  await expect(engine.readSubagentTranscript(target)).resolves.toBeNull();
  await expect(engine.readReviewChildTranscript("discussion", "review", agentId)).resolves.toBeNull();
});

it("keeps a woken Task readable after its native parent is released, without attributing later turns to it", async () => {
  const { engine, cwd, journal, store, open, makeTurn } = await engineHarness();
  const dir = join(store.root, "omp-sessions", "discussion");
  const file = await journal(join(dir, "parent.jsonl"), { id: "owner", cwd });
  await journal(join(dir, "parent", "task.jsonl"), { id: "child", cwd, parentSession: file }, [
    { type: "session_init", id: "init", parentToolCallId: "call" },
    { type: "message", id: "u", message: { role: "user", content: "后台检查" } },
    { type: "message", id: "m", message: { role: "assistant", content: "后台完成" } },
  ]);
  const turn = makeTurn("chat", "discussion", { managedDiscussion: true });
  store.set("omp-file:" + turn.key, "parent.jsonl");
  const manager = await open(file);
  const session = { sessionManager: manager, dispose: () => manager.close() } as unknown as Session;
  const subs = engine["subagents"];
  const owner = subs.trackOwner(turn, session, { on: () => () => {} }, file, "owner");
  if (!owner) throw new Error("Missing parent owner");
  owner.active = false;
  engine.bindBackgroundJournal("discussion", "wake");
  await subs.disposeOwner(turn.key, owner);
  engine.bindBackgroundJournal("discussion", "late");
  expect(engine.transcriptJournal("chat", "discussion", "late", true)).toBeUndefined();
  const parent = engine.transcriptJournal("chat", "discussion", "wake", true);
  if (!parent) throw new Error("Missing wake journal");
  await expect(engine.readSubagentTranscript({
    scope: "chat", sessionId: "discussion", journal: parent, managedDiscussion: true,
    agentId: "task", parentToolCallId: "call", ambiguous: true,
  })).resolves.toMatchObject({
    rows: expect.arrayContaining([expect.objectContaining({ text: "后台完成" })]),
  });
});
