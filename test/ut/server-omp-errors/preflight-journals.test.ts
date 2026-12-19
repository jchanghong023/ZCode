import { mkdirSync } from "node:fs";
import { access, appendFile, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { startServiceLogs } from "../../../packages/server/src/production/service-logs.js";
import {
  tuiChatFileVersion,
  type TuiChatSource,
} from "../../../packages/server/src/production/tui-chat-history.js";
import { engineHarness, parentKey } from "../server-engine/harness.js";

function serviceLogs(root: string) {
  const stop = startServiceLogs(root);
  if (!stop) throw new Error("Could not open the isolated service log");
  return {
    stop,
    warnings: async () =>
      (await readFile(join(root, "logs", "warn_aireq.log"), "utf8"))
        .trimEnd()
        .split("\n")
        .filter(Boolean),
  };
}

it("reports an obstructed discussion storage directory without clearing a neighboring Chat journal or reserving the discussion indefinitely", async () => {
  const { cwd, engine, journal, makeTurn, root, store } = await engineHarness();
  const nativeRoot = join(store.root, "omp-sessions");
  const blocked = join(nativeRoot, "aireq");
  const chat = await journal(join(nativeRoot, "chat", "same-session.jsonl"), {
    id: "personal-native",
    cwd,
  });
  const chatKey = parentKey("chat", "shared-name");
  store.set("omp-file:" + chatKey, chat);
  await writeFile(blocked, "an ordinary file obstructing directory creation");
  const logs = serviceLogs(root);
  try {
    await expect(engine.run(makeTurn("aireq", "shared-name"))).rejects.toMatchObject({
      code: expect.stringMatching(/^(EEXIST|ENOTDIR)$/),
    });
    expect(engine.transcriptJournal("aireq", "shared-name", "turn-1")).toBeUndefined();
    const release = engine.resetDiscussionJournal("shared-name");
    expect(release).toBeTypeOf("function");
    release?.();
    await engine.rename(chatKey, "Personal history is intact");
    expect(await readFile(chat, "utf8")).toContain("Personal history is intact");
    expect(await readFile(blocked, "utf8")).toBe("an ordinary file obstructing directory creation");
  } finally {
    logs.stop();
  }
  const warnings = await logs.warnings();
  expect(warnings).toEqual([
    expect.stringMatching(
      /operation: 'execute-turn'.*stage: 'open-journal'.*scope: 'aireq'.*sessionId: 'id-[a-f0-9]+'/,
    ),
  ]);
  expect(warnings[0]).not.toContain(blocked);
});

it("does not reopen a previous managed journal when the native root for a new shared Chat is obstructed", async () => {
  const { cwd, engine, journal, makeTurn, sdk, sessions, store } = await engineHarness();
  const key = parentKey("chat", "new-shared");
  const savedFile = await journal(
    join(store.root, "omp-sessions", "chat", "previous.jsonl"),
    { id: "previous", cwd },
    [
      {
        type: "message",
        id: "previous-user",
        message: { role: "user", content: "Previous non-shared conversation" },
      },
    ],
  );
  const previous = await readFile(savedFile, "utf8");
  store.set("omp-file:" + key, savedFile);
  await rm(sessions, { recursive: true });
  await writeFile(sessions, "native sessions root obstructed");
  // Use the actual filesystem precondition of SessionManager.create, without constructing an Agent.
  sdk.SessionManager.create = (_cwd, directory = sessions) => {
    mkdirSync(directory, { recursive: true });
    throw new Error("Expected directory provisioning to fail");
  };
  const onSharedFile = vi.fn();
  await expect(
    engine.run(makeTurn("chat", "new-shared", { tuiSource: { root: sessions }, onSharedFile })),
  ).rejects.toMatchObject({ code: expect.stringMatching(/^(EEXIST|ENOTDIR)$/), path: sessions });
  expect(onSharedFile).not.toHaveBeenCalled();
  expect(store.get("omp-file:" + key)).toBe(savedFile);
  expect(await readFile(savedFile, "utf8")).toBe(previous);
  expect(await readFile(sessions, "utf8")).toBe("native sessions root obstructed");
});

it("keeps a pending shared startup isolated, then releases its writer for rename without logging cancellation as a startup incident", async () => {
  const { cwd, engine, journal, makeTurn, root, sdk, sessions, store } = await engineHarness();
  const file = await journal(join(sessions, "pending.jsonl"), { id: "pending-native", cwd }, [
    { type: "message", id: "first", message: { role: "user", content: "Existing native input" } },
  ]);
  const other = await journal(join(sessions, "independent.jsonl"), {
    id: "independent-native",
    cwd,
  });
  const otherKey = parentKey("chat", "independent");
  store.set("omp-file:" + otherKey, other);
  const source = {
    root: sessions,
    file,
    nativeId: "pending-native",
    version: (await tuiChatFileVersion(file)).key,
  };
  const entered = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  sdk.loadSessionSettings = async () => {
    entered.resolve();
    await resume.promise;
    // A project settings file disappearing while the turn is being prepared.
    await readFile(join(cwd, ".omp", "config.yml"));
    throw new Error("Expected missing project settings");
  };
  const controller = new AbortController();
  const onSharedFile = vi.fn();
  const onReady = vi.fn();
  const turn = makeTurn("chat", "pending", {
    signal: controller.signal,
    tuiSource: source,
    onSharedFile,
    onReady,
  });
  const logs = serviceLogs(root);
  const pending = expect(engine.run(turn)).rejects.toMatchObject({
    cause: { code: "ENOENT" },
    publicMessage: true,
  });
  let queuedRename: Promise<TuiChatSource | undefined> | undefined;
  try {
    await Promise.race([
      entered.promise,
      pending.then(() => {
        throw new Error("Turn ended before settings load");
      }),
    ]);
    controller.abort();
    queuedRename = engine.rename(turn.key, "Renamed once startup settles", {
      source,
      directory: cwd,
      sessionId: "pending",
    });
    await engine.rename(otherKey, "Unrelated chat can still be renamed");
    expect(await readFile(other, "utf8")).toContain("Unrelated chat can still be renamed");
    expect(await readFile(file, "utf8")).not.toContain("Renamed once startup settles");
  } finally {
    resume.resolve();
    try {
      await Promise.all([pending, queuedRename]);
    } finally {
      logs.stop();
    }
  }
  expect(onReady).not.toHaveBeenCalled();
  expect(onSharedFile).not.toHaveBeenCalled();
  expect(engine.transcriptJournal("chat", "pending", "turn-1")).toBeUndefined();
  const opened = await engine
    .tuiChatHistory()
    .open({ file, nativeId: source.nativeId }, cwd, "pending", false);
  expect(opened?.snapshot?.title).toBe("Renamed once startup settles");
  expect(
    opened?.snapshot?.rows.flatMap((row) => (row.kind === "userInput" ? [row.text] : [])),
  ).toEqual(["Existing native input"]);
  expect(await logs.warnings()).toEqual([]);
});

it("preserves the team task startup error and journal even when releasing the writer also reports an error", async () => {
  const { cwd, engine, journal, makeTurn, open, root, sessions, settingsFailure } =
    await engineHarness();
  const file = await journal(join(sessions, "team-task.jsonl"), { id: "team-task-native", cwd });
  const source = { root: sessions, file, nativeId: "team-task-native" };
  const savedFile = join(sessions, "preserved.jsonl");
  const writer = await open(file);
  expect(writer.isOwnedElsewhere()).toBe(false);
  const close = writer.close.bind(writer);
  writer.close = async () => {
    await rename(file, savedFile);
    await mkdir(file);
    try {
      // A writer flushing a final record encounters a path replaced by an external process.
      await appendFile(file, '{"type":"session_end"}\n');
    } finally {
      await close();
    }
  };
  const delivered = vi.fn();
  const logs = serviceLogs(root);
  try {
    await expect(
      engine.run(
        makeTurn("chat", "team-task", {
          writer,
          tuiSource: source,
          personalChat: true,
          expectedTeamEnabled: true,
          onTeamTaskDelivered: delivered,
        }),
      ),
    ).rejects.toMatchObject({ publicMessage: true, cause: settingsFailure });
  } finally {
    logs.stop();
    await rm(file, { recursive: true });
    await rename(savedFile, file);
  }
  expect(delivered).not.toHaveBeenCalled();
  expect(await logs.warnings()).toEqual([
    expect.stringMatching(/operation: 'team-task'.*stage: 'load-role-settings'/),
    expect.stringMatching(/operation: 'team-task'.*stage: 'close-journal'/),
  ]);
  await engine.rename(parentKey("chat", "team-task"), "Native writer released", {
    source,
    directory: cwd,
    sessionId: "team-task",
  });
  expect(await readFile(file, "utf8")).toContain("Native writer released");
});

it("releases a shared rename writer when the journal path is replaced before the title can be written", async () => {
  const { cwd, engine, journal, open, sdk, sessions } = await engineHarness();
  const file = await journal(
    join(sessions, "rename-race.jsonl"),
    { id: "rename-race-native", cwd },
    [{ type: "message", id: "initial", message: { role: "user", content: "Original history" } }],
  );
  const original = await readFile(file, "utf8");
  const moved = join(sessions, "moved.jsonl");
  const source = {
    root: sessions,
    file,
    nativeId: "rename-race-native",
    version: (await tuiChatFileVersion(file)).key,
  };
  sdk.SessionManager.open = async (...args) => {
    const writer = await open(...args);
    const setName = writer.setSessionName.bind(writer);
    writer.setSessionName = async (...title) => {
      await rename(file, moved);
      await mkdir(file);
      return setName(...title);
    };
    return writer;
  };
  const sessionId = "rename-race";
  const key = parentKey("chat", sessionId);
  const shared = { source, directory: cwd, sessionId };
  try {
    await expect(
      engine.rename(key, "Title must not be acknowledged", shared),
    ).rejects.toMatchObject({
      code: expect.stringMatching(/^(EISDIR|EPERM|EACCES)$/),
    });
    expect(await readFile(moved, "utf8")).toBe(original);
  } finally {
    sdk.SessionManager.open = open;
    if (
      await access(moved).then(
        () => true,
        () => false,
      )
    ) {
      await rm(file, { recursive: true, force: true });
      await rename(moved, file);
    }
  }
  const restored = { ...source, version: (await tuiChatFileVersion(file)).key };
  await expect(
    engine.rename(key, "Title written after retry", { ...shared, source: restored }),
  ).resolves.toMatchObject({
    file,
    nativeId: source.nativeId,
  });
  expect(await readFile(file, "utf8")).toContain("Title written after retry");
});

it("does not toggle Team without the original working directory, and leaves its journal available when that directory returns", async () => {
  const { cwd, engine, journal, makeTurn, root, sessions, settingsFailure } = await engineHarness();
  const file = await journal(join(sessions, "team-control.jsonl"), {
    id: "team-control-native",
    cwd,
  });
  const source = { root: sessions, file, nativeId: "team-control-native" };
  const original = await readFile(file, "utf8");
  const onTeamState = vi.fn();
  const makeControl = () =>
    makeTurn("chat", "team-control", { tuiSource: source, personalChat: true, onTeamState });
  const logs = serviceLogs(root);
  try {
    await rm(cwd, { recursive: true });
    await expect(engine.toggleTeam(makeControl(), false)).rejects.toMatchObject({
      cause: { code: "ENOENT" },
    });
    await mkdir(cwd);
    await expect(engine.toggleTeam(makeControl(), false)).rejects.toMatchObject({
      publicMessage: true,
      cause: settingsFailure,
    });
    expect(onTeamState).not.toHaveBeenCalled();
    expect(await readFile(file, "utf8")).toBe(original);
    await engine.rename(parentKey("chat", "team-control"), "Can still edit original history", {
      source,
      directory: cwd,
      sessionId: "team-control",
    });
    expect(await readFile(file, "utf8")).toContain("Can still edit original history");
  } finally {
    logs.stop();
  }
  expect(
    (await logs.warnings()).filter((line) => line.includes("operation: 'toggle-team'")),
  ).toEqual([
    expect.stringMatching(/stage: 'open-journal'.*scope: 'chat'.*causeCode: 'ENOENT'/),
    expect.stringMatching(/stage: 'load-role-settings'.*scope: 'chat'/),
  ]);
});
