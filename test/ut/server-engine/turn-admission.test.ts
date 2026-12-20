import { access, readFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { TuiChatConflict } from "../../../packages/server/src/production/tui-chat-history.js";
import { engineHarness, parentKey } from "./harness.js";

it("keeps queued turns reserved until their cancelled writers have closed, then permits rename and delete", async () => {
  const { cwd, engine, journal, makeTurn, open, sessions, store } = await engineHarness();
  const file = await journal(join(sessions, "queued.jsonl"), { id: "queued-native", cwd });
  const firstWriter = await open(file);
  const secondWriter = await open(file);
  const controlFile = await journal(join(sessions, "team-control.jsonl"), {
    id: "team-control",
    cwd,
  });
  const teamWriter = await open(controlFile);
  const key = parentKey("chat", "queued");
  store.set("omp-file:" + key, file);
  const firstClosed = Promise.withResolvers<void>();
  const secondStartedClosing = Promise.withResolvers<void>();
  const secondClosed = Promise.withResolvers<void>();
  const first = new AbortController();
  const second = new AbortController();
  const firstReason = new Error("首个输入已取消");
  const secondReason = new Error("排队输入已取消");
  expect(firstWriter.isOwnedElsewhere()).toBe(false);
  const releaseFirst = firstWriter.close;
  firstWriter.close = async () => {
    await firstClosed.promise;
    await releaseFirst();
  };
  first.abort(firstReason);
  const turn = engine.run(
    makeTurn("chat", "queued", {
      signal: first.signal,
      writer: firstWriter,
    }),
  );
  const firstResult = expect(turn).rejects.toBe(firstReason);
  const releaseSecond = secondWriter.close;
  const queuedClose = vi.spyOn(secondWriter, "close").mockImplementation(async () => {
    secondStartedClosing.resolve();
    await secondClosed.promise;
    await releaseSecond();
  });
  const queued = engine.run(
    makeTurn("chat", "queued", {
      signal: second.signal,
      writer: secondWriter,
    }),
  );
  const secondResult = expect(queued).rejects.toBe(secondReason);
  second.abort(secondReason);
  const rename = engine.rename(key, "取消后才能改名");
  try {
    expect(engine.getActiveTaskCount([key, key])).toBe(1);
    await expect(engine.deleteChat("queued", cwd)).rejects.toMatchObject({
      message: "会话仍有任务在运行。",
    });
    expect(queuedClose).not.toHaveBeenCalled();
    expect(teamWriter.isOwnedElsewhere()).toBe(false);
    await expect(
      engine.toggleTeam(
        makeTurn("chat", "queued", {
          personalChat: true,
          writer: teamWriter,
        }),
        false,
      ),
    ).rejects.toMatchObject({ message: "当前回复尚未结束，请稍后再切换团队模式。" });
    const successor = await open(controlFile);
    try {
      expect(successor.isOwnedElsewhere()).toBe(false);
    } finally {
      await successor.close();
    }
    firstClosed.resolve();
    await Promise.all([firstResult, secondStartedClosing.promise]);
    await expect(engine.deleteChat("queued", cwd)).rejects.toBeInstanceOf(TuiChatConflict);
    expect(await readFile(file, "utf8")).not.toContain("取消后才能改名");
  } finally {
    firstClosed.resolve();
    secondClosed.resolve();
    await Promise.allSettled([firstResult, secondResult, rename, teamWriter.close()]);
  }
  await Promise.all([secondResult, rename]);
  expect(engine.getActiveTaskCount()).toBe(0);
  expect(await readFile(file, "utf8")).toContain("取消后才能改名");
  await engine.deleteChat("queued", cwd);
  await expect(access(file)).rejects.toMatchObject({ code: "ENOENT" });
});

it("blocks discussion reset only while that AIReq session has a turn reserved", async () => {
  const { cwd, engine, journal, makeTurn, open, sessions, store } = await engineHarness();
  const record = "omp-file:" + parentKey("aireq", "one");
  const other = "omp-file:" + parentKey("aireq", "two");
  const file = await journal(join(sessions, "first-history.jsonl"), { id: "first", cwd });
  store.set(record, file);
  store.set(other, "second-history.jsonl");
  const hold = Promise.withResolvers<void>();
  const writer = await open(file);
  const releaseWriter = writer.close;
  writer.close = async () => {
    await hold.promise;
    await releaseWriter();
  };
  const reason = new Error("取消后关闭日志");
  const pending = engine.run(
    makeTurn("aireq", "one", {
      signal: AbortSignal.abort(reason),
      writer,
    }),
  );
  const settled = expect(pending).rejects.toBe(reason);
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

it("rejects Team mode for AIReq and non-personal Chat without retaining their writers", async () => {
  const { cwd, engine, journal, makeTurn, open, sessions } = await engineHarness();
  const file = await journal(join(sessions, "team.jsonl"), { id: "team-native", cwd });
  let writer = await open(file);
  try {
    expect(writer.isOwnedElsewhere()).toBe(false);
    for (const [scope, personalChat] of [
      ["aireq", true],
      ["chat", false],
    ] as const) {
      const rejectedWriter = writer;
      try {
        await expect(
          engine.toggleTeam(makeTurn(scope, "team", { personalChat, writer }), true),
        ).rejects.toMatchObject({ message: "此会话不支持团队模式。", publicMessage: true });
        writer = await open(file);
        expect(writer.isOwnedElsewhere()).toBe(false);
      } finally {
        await rejectedWriter.close();
      }
    }
  } finally {
    await writer.close();
  }
});

it("classifies settings failure as a public startup error, preserving its cause and releasing the journal", async () => {
  const { cwd, engine, journal, makeTurn, open, sessions, store, settingsFailure } =
    await engineHarness();
  const file = await journal(join(sessions, "settings.jsonl"), { id: "settings-native", cwd });
  const writer = await open(file);
  expect(writer.isOwnedElsewhere()).toBe(false);
  const onReady = vi.fn();
  const turn = makeTurn("chat", "settings", { writer, onReady });
  try {
    await expect(engine.run(turn)).rejects.toMatchObject({
      message: "OMP 会话启动失败，请联系管理员查看服务端日志。",
      publicMessage: true,
      cause: settingsFailure,
    });
    expect(onReady).not.toHaveBeenCalled();
    expect(engine.transcriptJournal("chat", "settings", "turn-1")).toBeUndefined();
    expect(store.get("omp-file:" + turn.key)).toBeUndefined();
    await engine.deleteChat("settings", cwd, { root: sessions, file, nativeId: "settings-native" });
    await expect(access(file)).rejects.toMatchObject({ code: "ENOENT" });
  } finally {
    await writer.close();
  }
});

it("cannot resume a replaced TUI journal, but releases a valid TUI writer when turn startup fails", async () => {
  const { cwd, engine, journal, makeTurn, open, sessions, settingsFailure } = await engineHarness();
  const file = await journal(join(sessions, "replaced.jsonl"), { id: "current-id", cwd });
  const source = { root: sessions, file, nativeId: "old-id" };
  const onSharedFile = vi.fn();
  await expect(
    engine.run(makeTurn("chat", "tui-resume", { tuiSource: source, onSharedFile })),
  ).rejects.toThrow("会话已变更");
  const actual = { ...source, nativeId: "current-id" };
  const foreign = await open(file);
  try {
    expect(foreign.isOwnedElsewhere()).toBe(false);
    await expect(
      engine.run(makeTurn("chat", "tui-resume", { tuiSource: actual, onSharedFile })),
    ).rejects.toMatchObject({ message: TuiChatConflict.busyMessage });
  } finally {
    await foreign.close();
  }
  await expect(
    engine.run(makeTurn("chat", "tui-resume", { tuiSource: actual, onSharedFile })),
  ).rejects.toMatchObject({ publicMessage: true, cause: settingsFailure });
  expect(onSharedFile).not.toHaveBeenCalled();
  await engine.deleteChat("tui-resume", cwd, actual);
  await expect(access(file)).rejects.toMatchObject({ code: "ENOENT" });
});

it("reports a missing saved turn journal instead of replacing it with an unrelated empty history", async () => {
  const { engine, makeTurn, sessions, store } = await engineHarness();
  const missing = join(sessions, "removed-by-tui.jsonl");
  const turn = makeTurn("chat", "missing-journal");
  const binding = "omp-file:" + turn.key;
  store.set(binding, missing);
  await expect(engine.run(turn)).rejects.toMatchObject({ code: "ENOENT" });
  expect(store.get(binding)).toBe(missing);
  expect(engine.transcriptJournal("chat", "missing-journal", "turn-1")).toBeUndefined();
  await engine.deleteChat("missing-journal", turn.cwd);
  expect(store.get(binding)).toBeNull();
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
