import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished, vi } from "bun:test";
import type { InstanceStore } from "../../../packages/server/src/production/instance-store.js";
import {
  discussionJournalDirectory,
  OmpJournalBusy,
  renameStoredJournal,
  sessionFileWithin,
} from "../../../packages/server/src/production/omp-journal.js";
import type { OmpSessionManager, SdkModules } from "../../../packages/server/src/production/omp-sdk.js";
import type { OmpSubagents } from "../../../packages/server/src/production/omp-subagents.js";
import type { OmpParentOwner } from "../../../packages/server/src/production/omp-turn.js";

const key = JSON.stringify(["aireq", "discussion-1", null]);

async function journalFixture() {
  const temp = await mkdtemp(join(tmpdir(), "aireq-discussion-journal-"));
  onTestFinished(async () => rm(temp, { recursive: true, force: true }));
  const root = await realpath(temp);
  const bindings = new Map<string, unknown>();
  const store = { root, get: (name: string) => bindings.get(name) } as unknown as InstanceStore;
  const directory = discussionJournalDirectory(store);
  const name = "discussion.jsonl";
  const file = join(directory, name);
  await mkdir(directory, { recursive: true });
  await writeFile(file, '{"type":"session"}\n');
  const businessFile = join(root, "omp-sessions", "aireq", name);
  await mkdir(join(root, "omp-sessions", "aireq"), { recursive: true });
  await writeFile(businessFile, '{"type":"session","id":"native"}\n');
  const manager = {
    getHeader: () => ({ id: "native" }),
    setSessionName: vi.fn<OmpSessionManager["setSessionName"]>(async () => {}),
    close: vi.fn<OmpSessionManager["close"]>(async () => {}),
    flush: vi.fn(async () => {}),
    isOwnedElsewhere: vi.fn(() => false),
  };
  const open = vi.fn(async () => manager as unknown as OmpSessionManager);
  const sdk = { SessionManager: { open } } as unknown as SdkModules;
  let owner: OmpParentOwner | undefined;
  const subagents = { getOwner: () => owner } as unknown as OmpSubagents;
  return {
    root,
    directory,
    file,
    manager,
    open,
    setOwner: (next: OmpParentOwner) => {
      owner = next;
    },
    businessFile,
    bind: () => bindings.set("omp-file:" + key, { file: name, nativeId: "native" }),
    rename: (title: string) => renameStoredJournal(sdk, store, subagents, key, title),
  };
}

it("resolves a stored discussion journal inside its managed root, but excludes the root itself", async () => {
  const f = await journalFixture();
  await expect(sessionFileWithin(f.directory, f.file)).resolves.toBe(await realpath(f.file));
  await expect(sessionFileWithin(f.directory, f.directory)).rejects.toThrow("不在当前会话目录内");
  f.bind();
  await f.rename("修订后的需求讨论");
  expect(f.open).toHaveBeenCalledWith(f.businessFile, undefined, undefined, { throwIfMissing: true });
  expect(f.manager.setSessionName).toHaveBeenCalledWith("修订后的需求讨论", "user");
  expect(f.manager.close).toHaveBeenCalledTimes(1);
});

it("rejects bindings escaping the discussion journal root via parent path or directory link before SDK open", async () => {
  const f = await journalFixture();
  const outside = join(f.root, "external");
  await mkdir(outside);
  await writeFile(join(outside, "outside.jsonl"), "{}");
  await symlink(outside, join(f.directory, "linked"), "junction");
  for (const binding of [
    join("..", "..", "external", "outside.jsonl"),
    join("linked", "outside.jsonl"),
  ]) {
    await expect(sessionFileWithin(f.directory, join(f.directory, binding))).rejects.toThrow("不在当前会话目录内");
  }
});

it("renames and flushes through the current native owner and refuses a writer owned elsewhere", async () => {
  const f = await journalFixture();
  const setSessionName = vi.fn(async () => {});
  f.setOwner({
    session: { isDisposed: false, sessionManager: f.manager, setSessionName },
  } as unknown as OmpParentOwner);

  await f.rename("运行中的需求讨论");
  expect(setSessionName).toHaveBeenCalledWith("运行中的需求讨论", "user");
  expect(f.manager.flush).toHaveBeenCalledTimes(1);
  expect(f.open).not.toHaveBeenCalled();
  expect(f.manager.close).not.toHaveBeenCalled();

  f.manager.isOwnedElsewhere.mockReturnValue(true);
  await expect(f.rename("不可并发修改")).rejects.toBeInstanceOf(OmpJournalBusy);
  expect(setSessionName).toHaveBeenCalledTimes(1);
  expect(f.manager.flush).toHaveBeenCalledTimes(1);
  expect(f.open).not.toHaveBeenCalled();
});

it("releases the SDK manager even if rename fails", async () => {
  const f = await journalFixture();
  f.bind();
  const error = new Error("标题写入失败");
  f.manager.setSessionName.mockRejectedValueOnce(error);
  await expect(f.rename("写入失败的需求讨论")).rejects.toBe(error);
  expect(f.manager.close).toHaveBeenCalledTimes(1);
});
