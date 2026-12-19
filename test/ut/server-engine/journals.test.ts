import { access, mkdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "vitest";
import { TuiChatConflict } from "../../../packages/server/src/production/tui-chat-history.js";
import { engineHarness, parentKey } from "./harness.js";

it("discovers TUI history, renames the native journal, and advances both current projection stamps", async () => {
  const { engine, cwd, sessions, journal } = await engineHarness();
  const file = await journal(join(sessions, "planning.jsonl"), { id: "planning", cwd }, [
    {
      type: "message",
      id: "u1",
      message: { role: "user", content: "  项目\n 规划 ", timestamp: 1_800_000_000_000 },
    },
  ]);
  const history = engine.tuiChatHistory();
  const [entry] = await history.list(1, 2, cwd);
  if (!entry) throw new Error("Expected the journal to appear in history");
  expect(entry).toMatchObject({
    file,
    nativeId: "planning",
    title: "项目 规划",
    customTitle: false,
  });
  const opened = await history.open({ file }, cwd, entry.sessionId, false);
  const snapshot = opened?.snapshot;
  if (!snapshot) throw new Error("Expected the initial transcript");
  expect(snapshot.rows.filter((row) => row.kind === "userInput").map((row) => row.text)).toEqual([
    "  项目\n 规划 ",
  ]);
  const source = { ...snapshot.source, statusVersion: snapshot.source.version };
  const renamed = await engine.rename(parentKey("chat", entry.sessionId), "下一阶段", {
    source,
    directory: cwd,
    sessionId: entry.sessionId,
  });
  if (!renamed) throw new Error("Expected a renamed journal version");
  expect(renamed).toMatchObject({ file, nativeId: "planning", statusVersion: renamed.version });
  expect(renamed.version).not.toBe(source.version);
  expect(
    (await history.list(1, 2, cwd)).map(({ title, customTitle }) => [title, customTitle]),
  ).toEqual([["下一阶段", true]]);
  // A consumer with only the old checkpoint must get the renamed projection; a current one does not replay.
  await expect(history.open(source, cwd, entry.sessionId, false)).resolves.toMatchObject({
    snapshot: {
      title: "下一阶段",
      customTitle: true,
      source: { version: renamed.version },
      rows: snapshot.rows,
    },
  });
  await expect(
    history.open({ ...renamed, file }, cwd, entry.sessionId, false),
  ).resolves.toBeUndefined();
  await engine.deleteChat(entry.sessionId, cwd, renamed);
  await expect(history.list(1, 2, cwd)).resolves.toEqual([]);
  await expect(access(file)).rejects.toMatchObject({ code: "ENOENT" });
});

it("does not stamp a stale projection as current just because a native title was written", async () => {
  const { engine, cwd, sessions, journal, open } = await engineHarness();
  const file = await journal(join(sessions, "updated.jsonl"), { id: "updated", cwd }, [
    { type: "message", id: "u1", message: { role: "user", content: "旧投影" } },
  ]);
  const history = engine.tuiChatHistory();
  const [entry] = await history.list(1, 1);
  if (!entry) throw new Error("Expected a history entry");
  const source = (await history.open({ file }, cwd, entry.sessionId, false))?.snapshot?.source;
  if (!source) throw new Error("Expected a persisted transcript version");
  const tuiWriter = await open(file);
  try {
    await tuiWriter.setSessionName("终端刚刚写入的标题", "user");
  } finally {
    await tuiWriter.close();
  }
  const renamed = await engine.rename(parentKey("chat", entry.sessionId), "网页的新标题", {
    source,
    directory: cwd,
    sessionId: entry.sessionId,
  });
  expect(renamed).toBeUndefined();
  await expect(history.open(source, cwd, entry.sessionId, false)).resolves.toMatchObject({
    snapshot: { title: "网页的新标题", source: { nativeId: "updated" } },
  });
});

it("refuses shared mutations under a foreign native writer or mismatched worktree/identity", async () => {
  const { engine, cwd, root, sessions, journal, open } = await engineHarness();
  const other = join(root, "other-project");
  await mkdir(other);
  const file = await journal(join(sessions, "shared.jsonl"), { id: "native-shared", cwd });
  const source = { root: sessions, file, nativeId: "native-shared" };
  const key = parentKey("chat", "web-shared");
  const original = await readFile(file, "utf8");
  const writer = await open(file);
  try {
    expect(writer.isOwnedElsewhere()).toBe(false);
    await expect(
      engine.rename(key, "不可写", { source, directory: cwd, sessionId: "web-shared" }),
    ).rejects.toMatchObject({
      message: TuiChatConflict.busyMessage,
      publicMessage: true,
    });
    await expect(engine.deleteChat("web-shared", cwd, source)).rejects.toMatchObject({
      message: TuiChatConflict.busyMessage,
      publicMessage: true,
    });
  } finally {
    await writer.close();
  }
  const mismatchedId = { ...source, nativeId: "other-native" };
  await expect(
    engine.rename(key, "不可写", { source: mismatchedId, directory: cwd, sessionId: "web-shared" }),
  ).rejects.toThrow("会话已变更");
  await expect(engine.deleteChat("web-shared", cwd, mismatchedId)).rejects.toBeInstanceOf(
    TuiChatConflict,
  );
  await expect(
    engine.rename(key, "不可写", { source, directory: other, sessionId: "web-shared" }),
  ).rejects.toThrow("工作目录不可用");
  await expect(engine.deleteChat("web-shared", other, source)).rejects.toBeInstanceOf(
    TuiChatConflict,
  );
  expect(await readFile(file, "utf8")).toBe(original);
  // Conflicts must not leave an acquired native writer behind.
  await engine.deleteChat("web-shared", cwd, source);
  await expect(access(file)).rejects.toMatchObject({ code: "ENOENT" });
});

it("renames only the stored Web journal and clears its binding after external removal", async () => {
  const { engine, cwd, sessions, journal, store, open } = await engineHarness();
  const file = await journal(join(sessions, "bound.jsonl"), { id: "bound", cwd });
  const other = await journal(join(sessions, "neighbor.jsonl"), { id: "neighbor", cwd });
  const key = parentKey("chat", "same-id");
  store.set("omp-file:" + key, file);
  store.set("omp-file:" + parentKey("aireq", "same-id"), other);
  await engine.rename(key, "仅更改网页会话");
  expect(await readFile(file, "utf8")).toContain("仅更改网页会话");
  expect(await readFile(other, "utf8")).not.toContain("仅更改网页会话");
  const writer = await open(file);
  try {
    expect(writer.isOwnedElsewhere()).toBe(false);
    await expect(engine.deleteChat("same-id", cwd)).rejects.toMatchObject({
      message: "OMP 会话当前不可写。",
    });
    expect(store.get("omp-file:" + key)).toBe(file);
  } finally {
    await writer.close();
  }
  await rm(file);
  await engine.deleteChat("same-id", cwd);
  expect(store.get("omp-file:" + key)).toBeNull();
  await engine.rename(key, "不会创建日志");
  await expect(access(file)).rejects.toMatchObject({ code: "ENOENT" });
  expect(store.get("omp-file:" + parentKey("aireq", "same-id"))).toBe(other);
  await access(other);
});

it("maps legacy native lock errors to the same public conflict without masking other read failures", async () => {
  const { engine, cwd, sessions, journal, sdk, open } = await engineHarness();
  const file = await journal(join(sessions, "legacy-owner.jsonl"), { id: "legacy", cwd });
  const source = { root: sessions, file, nativeId: "legacy" };
  const sessionId = "web-legacy";
  const key = parentKey("chat", sessionId);
  sdk.SessionManager.open = async () => {
    throw new Error(`Cannot open ${file}: another live omp process owns this file`);
  };
  await expect(
    engine.rename(key, "不能改名", { source, directory: cwd, sessionId }),
  ).rejects.toMatchObject({ message: TuiChatConflict.busyMessage, publicMessage: true });
  await expect(engine.deleteChat(sessionId, cwd, source)).rejects.toMatchObject({
    message: TuiChatConflict.busyMessage,
    publicMessage: true,
  });
  const denied = Object.assign(new Error("fixture journal read denied"), { code: "EACCES" });
  sdk.SessionManager.open = async () => {
    throw denied;
  };
  await expect(engine.deleteChat(sessionId, cwd, source)).rejects.toBe(denied);
  await expect(engine.rename(key, "不能改名", { source, directory: cwd, sessionId })).rejects.toBe(
    denied,
  );
  await access(file);
  sdk.SessionManager.open = open;
  await engine.deleteChat(sessionId, cwd, source);
  await expect(access(file)).rejects.toMatchObject({ code: "ENOENT" });
});

it("can clean up a shared journal after its original project directory disappears", async () => {
  const { engine, cwd, sessions, journal } = await engineHarness();
  const file = await journal(join(sessions, "project-removed.jsonl"), {
    id: "removed-project",
    cwd,
  });
  await rm(cwd, { recursive: true });
  await engine.deleteChat("removed-project", cwd, {
    root: sessions,
    file,
    nativeId: "removed-project",
  });
  await expect(access(file)).rejects.toMatchObject({ code: "ENOENT" });
});

it("will not delete a journal outside the TUI history root even if a source supplies it", async () => {
  const { engine, cwd, root, journal } = await engineHarness();
  const file = await journal(join(root, "unmanaged.jsonl"), { id: "unmanaged", cwd });
  await expect(
    engine.deleteChat("unmanaged-web", cwd, {
      root,
      file,
      nativeId: "unmanaged",
    }),
  ).rejects.toThrow("会话不在当前会话目录内");
  await access(file);
});
