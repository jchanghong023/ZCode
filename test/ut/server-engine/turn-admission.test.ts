import { access, readFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it, vi } from "bun:test";
import { engineHarness, parentKey } from "./harness.js";

it("keeps queued turns reserved until their journals close before renaming a discussion", async () => {
  const { cwd, engine, journal, makeTurn, sdk, store, settingsFailure } = await engineHarness();
  const file = await journal(join(store.root, "omp-sessions", "discussion", "queued.jsonl"), { id: "queued-native", cwd });
  const key = parentKey("chat", "queued");
  store.set("omp-file:" + key, "queued.jsonl");
  const first = Promise.withResolvers<void>();
  const second = Promise.withResolvers<void>();
  const firstEntered = Promise.withResolvers<void>();
  const secondEntered = Promise.withResolvers<void>();
  vi.spyOn(sdk, "loadSessionSettings")
    .mockImplementationOnce(async () => {
      firstEntered.resolve();
      await first.promise;
      throw settingsFailure;
    })
    .mockImplementationOnce(async () => {
      secondEntered.resolve();
      await second.promise;
      throw settingsFailure;
    });
  const turn = () => makeTurn("chat", "queued", { managedDiscussion: true });
  const firstResult = expect(engine.run(turn())).rejects.toMatchObject({ cause: settingsFailure });
  await firstEntered.promise;
  const secondResult = expect(engine.run(turn())).rejects.toMatchObject({ cause: settingsFailure });
  const rename = engine.rename(key, "结算后才能改名", true);
  try {
    expect(engine.getActiveTaskCount([key, key])).toBe(1);
    first.resolve();
    await Promise.all([firstResult, secondEntered.promise]);
    expect(await readFile(file, "utf8")).not.toContain("结算后才能改名");
  } finally {
    first.resolve();
    second.resolve();
    await Promise.allSettled([firstResult, secondResult, rename]);
  }
  await Promise.all([secondResult, rename]);
  expect(engine.getActiveTaskCount()).toBe(0);
  expect(await readFile(file, "utf8")).toContain("结算后才能改名");
});

it("blocks discussion reset only while that AIReq session has a turn reserved", async () => {
  const { cwd, engine, journal, makeTurn, sdk, sessions, store, settingsFailure } = await engineHarness();
  const record = "omp-file:" + parentKey("aireq", "one");
  const other = "omp-file:" + parentKey("aireq", "two");
  const file = await journal(join(sessions, "first-history.jsonl"), { id: "first", cwd });
  store.set(record, file);
  store.set(other, "second-history.jsonl");
  const hold = Promise.withResolvers<void>();
  vi.spyOn(sdk, "loadSessionSettings").mockImplementationOnce(async () => {
    await hold.promise;
    throw settingsFailure;
  });
  const settled = expect(engine.run(makeTurn("aireq", "one"))).rejects.toMatchObject({ cause: settingsFailure });
  try {
    expect(engine.resetDiscussionJournal("one")).toBeUndefined();
    expect(store.get(record)).toBe(file);
    const release = engine.resetDiscussionJournal("two");
    expect(release).toBeTypeOf("function");
    release?.();
    expect(store.get(other)).toBeNull();
  } finally {
    hold.resolve();
    await settled;
  }
  const release = engine.resetDiscussionJournal("one");
  expect(release).toBeTypeOf("function");
  release?.();
  expect(store.get(record)).toBeNull();
});

it("classifies settings failure as a public startup error, preserving its cause and releasing the journal", async () => {
  const { cwd, engine, journal, makeTurn, open, store, settingsFailure } =
    await engineHarness();
  const file = await journal(join(store.root, "omp-sessions", "discussion", "settings.jsonl"), { id: "settings-native", cwd });
  const onReady = vi.fn();
  const turn = makeTurn("chat", "settings", { managedDiscussion: true, onReady });
  store.set("omp-file:" + turn.key, "settings.jsonl");
  try {
    await expect(engine.run(turn)).rejects.toMatchObject({
      message: "OMP 会话启动失败，请联系管理员查看服务端日志。",
      publicMessage: true,
      cause: settingsFailure,
    });
    expect(onReady).not.toHaveBeenCalled();
    expect(engine.transcriptJournal("chat", "settings", "turn-1")).toBeUndefined();
    expect(store.get("omp-file:" + turn.key)).toBe("settings.jsonl");
    await access(file);
  } finally {
    const reopened = await open(file);
    try { expect(reopened.isOwnedElsewhere()).toBe(false); } finally { await reopened.close(); }
  }
});

it("reports a missing saved turn journal instead of replacing it with an unrelated empty history", async () => {
  const { engine, makeTurn, store } = await engineHarness();
  const missing = "removed-journal.jsonl";
  const turn = makeTurn("chat", "missing-journal", { managedDiscussion: true });
  const binding = "omp-file:" + turn.key;
  store.set(binding, missing);
  await expect(engine.run(turn)).rejects.toMatchObject({ code: "ENOENT" });
  expect(store.get(binding)).toBe(missing);
  expect(engine.transcriptJournal("chat", "missing-journal", "turn-1")).toBeUndefined();
});

it("distinguishes unreadable skill configuration from unavailable models and refuses to steer inactive sessions", async () => {
  const { engine, cwd, settingsFailure } = await engineHarness();
  await expect(engine.skills(cwd)).rejects.toMatchObject({
    code: "fault.omp.skillCatalogueUnavailable",
    publicMessage: true,
    message: "无法读取 OMP 技能目录，请稍后重试。",
    cause: settingsFailure,
  });
  await expect(engine.reviewSelection(cwd)).rejects.toBe(settingsFailure);
  const delivered = vi.fn();
  await expect(
    engine.steer(parentKey("chat", "idle"), { prompt: "追问" }, delivered),
  ).rejects.toThrow("OMP 会话尚未进入可引导状态");
  expect(delivered).not.toHaveBeenCalled();
  const modelSelection = { providerId: "fixture", modelId: "unconfigured" };
  await expect(
    engine.switchLiveSessionModel(
      "chat",
      "idle",
      {
        provider: modelSelection.providerId,
        model: modelSelection.modelId,
        thought: "default",
        thoughtLevels: ["default"],
        modelSelection,
      },
      true,
    ),
  ).resolves.toBe(false);
  await expect(
    engine.switchLiveSessionRoles("chat", "idle", { slow: "fixture/unconfigured" }),
  ).resolves.toBe(false);
});
