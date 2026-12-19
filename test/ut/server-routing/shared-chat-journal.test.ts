import { mkdtemp, realpath, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi, type Mock } from "vitest";
import {
  deleteChatJournal,
  dropChatJournalFile,
  renameSharedJournal,
  trackSharedProjection,
} from "../../../packages/server/src/production/shared-chat-journal.js";
import {
  TuiChatConflict,
  tuiChatFileVersion,
} from "../../../packages/server/src/production/tui-chat-history.js";
import type {
  OmpSessionManager,
  SdkModules,
} from "../../../packages/server/src/production/omp-sdk.js";

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  vi.restoreAllMocks();
  while (cleanups.length) await cleanups.pop()?.();
});
async function tempDir(prefix = "shared-journal-") {
  const dir = await realpath(await mkdtemp(join(tmpdir(), prefix)));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  return dir;
}
async function journalFile(dir: string, name = "chat.jsonl") {
  const file = join(dir, name);
  await writeFile(file, '{"type":"session"}\n');
  return file;
}

/** 可变状态的 manager 替身：leaf/header/file 都可随时切换以模拟原生续写与退出。 */
function fakeManager(
  over: {
    file?: string;
    headerId?: string | null;
    leafId?: string | null;
    leafEntry?: { type: string; customType?: string; parentId: string | null } | undefined;
    flushImpl?: () => Promise<void>;
    closeImpl?: () => Promise<void>;
  } = {},
) {
  const state = {
    file: over.file as string | undefined,
    headerId: over.headerId === undefined ? "native-1" : over.headerId,
    leafId: over.leafId === undefined ? "leaf-1" : over.leafId,
    leafEntry: over.leafEntry as
      | { type: string; customType?: string; parentId: string | null }
      | undefined,
    flushCalls: 0,
    closeCalls: 0,
  };
  const manager = {
    getSessionFile: () => state.file,
    getHeader: () => (state.headerId === null ? null : { id: state.headerId, cwd: state.file }),
    getLeafId: () => state.leafId,
    getLeafEntry: () => state.leafEntry,
    flush: async () => {
      state.flushCalls++;
      if (over.flushImpl) await over.flushImpl();
    },
    close: async () => {
      state.closeCalls++;
      if (over.closeImpl) await over.closeImpl();
    },
    setSessionName: vi.fn(async (_title: string, _source: string) => {}),
  } as unknown as OmpSessionManager & { setSessionName: Mock };
  return { manager, state };
}

function fakeWriter(over: { file: string; watch?: boolean } = { file: "x" }) {
  const published: unknown[] = [];
  const publishedStatus: unknown[] = [];
  let capture: ((usage: never) => Promise<void>) | undefined;
  const unwatch = vi.fn();
  const writer = {
    root: "/root",
    file: over.file,
    nativeId: "native-1",
    publish: (source: unknown) => published.push(source),
    publishStatus: (source: unknown, usage: unknown) => publishedStatus.push([source, usage]),
    watchStatus: over.watch
      ? (cb: (usage: never) => Promise<void>) => {
          capture = cb;
          return unwatch;
        }
      : undefined,
  };
  return {
    writer: writer as never,
    published,
    publishedStatus,
    unwatch,
    capture: (usage: unknown) => capture?.(usage as never),
    hasCapture: () => capture !== undefined,
  };
}

describe("trackSharedProjection.publish", () => {
  it("leaf 匹配时 flush 后以文件版本发布 source", async () => {
    const dir = await tempDir();
    const file = await journalFile(dir);
    const { manager, state } = fakeManager({ file, leafId: "leaf-1" });
    const w = fakeWriter({ file });
    const proj = trackSharedProjection(manager, w.writer, "leaf-1");
    await proj.publish();
    const { key } = await tuiChatFileVersion(file);
    expect(state.flushCalls).toBe(1);
    expect(w.published).toEqual([{ root: "/root", file, nativeId: "native-1", version: key }]);
    expect(key.startsWith("v14:")).toBe(true);
  });

  it("leaf 不匹配且无 status 检查点时不 flush、不发布", async () => {
    const dir = await tempDir();
    const file = await journalFile(dir);
    const { manager, state } = fakeManager({ file, leafId: "别的叶" });
    const w = fakeWriter({ file });
    const proj = trackSharedProjection(manager, w.writer, "leaf-1");
    await proj.publish();
    expect(state.flushCalls).toBe(0);
    expect(w.published).toEqual([]);
  });

  it("session_exit 自定义叶以父叶 id 匹配（SDK 退出面包屑）", async () => {
    const dir = await tempDir();
    const file = await journalFile(dir);
    const { manager } = fakeManager({
      file,
      leafId: "exit-1",
      leafEntry: { type: "custom", customType: "session_exit", parentId: "leaf-1" },
    });
    const w = fakeWriter({ file });
    const proj = trackSharedProjection(manager, w.writer, "leaf-1");
    await proj.publish();
    expect(w.published).toHaveLength(1);
  });

  it("session 文件或 header 已切换到别的会话时拒绝发布", async () => {
    const dir = await tempDir();
    const file = await journalFile(dir);
    const other = await journalFile(dir, "other.jsonl");
    const w1 = fakeWriter({ file });
    const a = fakeManager({ file, headerId: "别人" });
    await trackSharedProjection(a.manager, w1.writer, "leaf-1").publish();
    expect(w1.published).toEqual([]);

    const w2 = fakeWriter({ file });
    const b = fakeManager({ file: other });
    await trackSharedProjection(b.manager, w2.writer, "leaf-1").publish();
    expect(w2.published).toEqual([]);
  });

  it("文件尚不存在（ENOENT，如空草稿）时静默不发布，但已 flush", async () => {
    const dir = await tempDir();
    const file = join(dir, "missing.jsonl");
    const { manager, state } = fakeManager({ file });
    const w = fakeWriter({ file });
    await trackSharedProjection(manager, w.writer, "leaf-1").publish();
    expect(state.flushCalls).toBe(1);
    expect(w.published).toEqual([]);
  });

  it("flush 失败向上传播且不发布", async () => {
    const dir = await tempDir();
    const file = await journalFile(dir);
    const { manager } = fakeManager({
      file,
      flushImpl: async () => {
        throw new Error("flush boom");
      },
    });
    const w = fakeWriter({ file });
    const proj = trackSharedProjection(manager, w.writer, "leaf-1");
    await expect(proj.publish()).rejects.toThrow("flush boom");
    expect(w.published).toEqual([]);
  });

  it("stop 后普通 publish 失效并调用 unwatch；closing 发布仍可用", async () => {
    const dir = await tempDir();
    const file = await journalFile(dir);
    const { manager } = fakeManager({ file });
    const w = fakeWriter({ file, watch: true });
    const proj = trackSharedProjection(manager, w.writer, "leaf-1");
    proj.stop();
    expect(w.unwatch).toHaveBeenCalledTimes(1);
    await proj.publish();
    expect(w.published).toEqual([]);
    await proj.publish(true);
    expect(w.published).toHaveLength(1);
  });

  it("同一 manager 的新投影取代旧投影：旧投影 publish 失效", async () => {
    const dir = await tempDir();
    const file = await journalFile(dir);
    const { manager } = fakeManager({ file });
    const w1 = fakeWriter({ file });
    const w2 = fakeWriter({ file });
    const first = trackSharedProjection(manager, w1.writer, "leaf-1");
    trackSharedProjection(manager, w2.writer, "leaf-1");
    await first.publish();
    expect(w1.published).toEqual([]);
    await first.publish(true);
    expect(w1.published).toEqual([]);
  });

  it("manager.close 被包装：先停投影、closing 发布、再调用原 close 并恢复原函数", async () => {
    const dir = await tempDir();
    const file = await journalFile(dir);
    const { manager, state } = fakeManager({ file });
    const originalClose = manager.close;
    const w = fakeWriter({ file, watch: true });
    trackSharedProjection(manager, w.writer, "leaf-1");
    expect(manager.close).not.toBe(originalClose);
    await manager.close();
    expect(w.published).toHaveLength(1);
    expect(w.unwatch).toHaveBeenCalled();
    expect(state.closeCalls).toBe(1);
    expect(manager.close).toBe(originalClose);
    // 再次 close 只是原函数，不重复发布
    await manager.close();
    expect(state.closeCalls).toBe(2);
    expect(w.published).toHaveLength(1);
  });

  it("close 时 publish 失败仍调用原 close 并传播失败", async () => {
    const dir = await tempDir();
    const file = await journalFile(dir);
    const { manager, state } = fakeManager({
      file,
      flushImpl: async () => {
        throw new Error("flush at close");
      },
    });
    const w = fakeWriter({ file });
    trackSharedProjection(manager, w.writer, "leaf-1");
    await expect(manager.close()).rejects.toThrow("flush at close");
    expect(state.closeCalls).toBe(1);
    expect(w.published).toEqual([]);
  });

  it("watchStatus 捕获新叶用量后发布 status；同叶/已停止时忽略", async () => {
    const dir = await tempDir();
    const file = await journalFile(dir);
    const { manager, state } = fakeManager({ file, leafId: "leaf-1" });
    const w = fakeWriter({ file, watch: true });
    const proj = trackSharedProjection(manager, w.writer, "leaf-1");
    expect(w.hasCapture()).toBe(true);
    // 当前叶与投影叶相同 → 忽略
    await w.capture({ tokens: 1 });
    expect(w.publishedStatus).toEqual([]);
    // 原生推进到新叶 → 检查点保存并经 publishStatus 发布
    state.leafId = "leaf-2";
    const usage = { contextWindow: null, cumulative: { inputTokens: 1 } };
    await w.capture(usage);
    expect(w.publishedStatus).toHaveLength(1);
    expect(w.publishedStatus[0]).toMatchObject([{ file, nativeId: "native-1" }, usage]);
    expect(w.published).toEqual([]);
    // 再次以同一检查点叶捕获 → 忽略（leaf === status.leaf）
    await w.capture(usage);
    expect(w.publishedStatus).toHaveLength(1);
    // stop 后捕获忽略
    proj.stop();
    state.leafId = "leaf-3";
    await w.capture(usage);
    expect(w.publishedStatus).toHaveLength(1);
  });

  it("投影叶与 status 检查点叶不能同时匹配当前叶之外时不发布 status", async () => {
    const dir = await tempDir();
    const file = await journalFile(dir);
    const { manager, state } = fakeManager({ file, leafId: "leaf-1" });
    const w = fakeWriter({ file, watch: true });
    const proj = trackSharedProjection(manager, w.writer, "leaf-1");
    state.leafId = "leaf-2";
    await w.capture({ a: 1 });
    expect(w.publishedStatus).toHaveLength(1);
    // consult: 当前叶漂移开两个检查点后 publish 不再发布
    state.leafId = "leaf-9";
    await proj.publish();
    expect(w.publishedStatus).toHaveLength(1);
    expect(w.published).toEqual([]);
  });
});

describe("renameSharedJournal", () => {
  async function setup(
    over: {
      leafSeq?: Array<string | null>;
      entry?: { type: string; parentId: string | null } | undefined;
      mutateOnFlush?: (file: string) => Promise<void>;
      open?: "ok" | "missing";
    } = {},
  ) {
    const dir = await tempDir();
    const file = over.open === "missing" ? join(dir, "missing.jsonl") : await journalFile(dir);
    if (over.open !== "missing") await writeFile(file, "x".repeat(10));
    const seq = [...(over.leafSeq ?? ["leaf-1", "leaf-2", "leaf-2"])];
    let leafCalls = 0;
    const manager = {
      getLeafId: () => seq[Math.min(leafCalls++, seq.length - 1)] ?? null,
      setSessionName: vi.fn(async (_t: string, _src: string) => {}),
      flush: vi.fn(async () => {
        if (over.mutateOnFlush) await over.mutateOnFlush(file);
      }),
      getLeafEntry: () =>
        Object.hasOwn(over, "entry") ? over.entry : { type: "title_change", parentId: "leaf-1" },
      getSessionFile: () => file,
      getHeader: () => ({ id: "native-1" }),
      close: async () => {},
    } as unknown as OmpSessionManager & { setSessionName: Mock; flush: Mock };
    const before = over.open === "missing" ? null : (await tuiChatFileVersion(file)).key;
    return { dir, file, manager, before, leafCalls: () => leafCalls };
  }

  it("成功：以 setSessionName(user) 改名、返回新版本，statusVersion 同步当其等于旧版本", async () => {
    const { file, manager, before } = await setup({
      mutateOnFlush: async (f) => {
        await writeFile(f, "y".repeat(50));
      },
    });
    const source = {
      root: "/root",
      file,
      nativeId: "native-1",
      version: before!,
      statusVersion: before!,
    };
    const result = await renameSharedJournal(manager, source, "新标题");
    expect(manager.setSessionName).toHaveBeenCalledWith("新标题", "user");
    expect(result).toBeDefined();
    expect(result!.version).not.toBe(before);
    expect(result!.statusVersion).toBe(result!.version);
    expect(result!.nativeId).toBe("native-1");
    expect(result!.file).toBe(file);
  });

  it("成功但 statusVersion 不是旧版本时保留原值", async () => {
    const { file, manager, before } = await setup({
      mutateOnFlush: async (f) => {
        await writeFile(f, "z".repeat(42));
      },
    });
    const source = {
      root: "/root",
      file,
      nativeId: "native-1",
      version: before!,
      statusVersion: "v14:old",
    };
    const result = await renameSharedJournal(manager, source, "标题");
    expect(result!.statusVersion).toBe("v14:old");
    expect(result!.version).not.toBe(before);
  });

  it("源版本与当前文件不符时返回 undefined（仍已调用改名）", async () => {
    const { file, manager } = await setup({});
    const result = await renameSharedJournal(
      manager,
      { root: "/r", file, nativeId: "n", version: "v14:stale" },
      "t",
    );
    expect(result).toBeUndefined();
    expect(manager.setSessionName).toHaveBeenCalledTimes(1);
  });

  it("叶子不是 title_change 或父叶不同时返回 undefined", async () => {
    const a = await setup({ entry: { type: "message", parentId: "leaf-1" } });
    expect(
      await renameSharedJournal(a.manager, { root: "/r", file: a.file, version: a.before! }, "t"),
    ).toBeUndefined();
    const b = await setup({ entry: { type: "title_change", parentId: "别的父叶" } });
    expect(
      await renameSharedJournal(b.manager, { root: "/r", file: b.file, version: b.before! }, "t"),
    ).toBeUndefined();
    const c = await setup({ entry: undefined });
    expect(
      await renameSharedJournal(c.manager, { root: "/r", file: c.file, version: c.before! }, "t"),
    ).toBeUndefined();
  });

  it("改名后叶再次变化（并发写入）时放弃返回", async () => {
    const { file, manager, before } = await setup({ leafSeq: ["leaf-1", "leaf-2", "leaf-3"] });
    expect(
      await renameSharedJournal(manager, { root: "/r", file, version: before! }, "t"),
    ).toBeUndefined();
  });

  it("同步已跟踪投影的 leaf（及 status 检查点叶）到新叶", async () => {
    const dir = await tempDir();
    const file = await journalFile(dir);
    const { manager, state } = fakeManager({ file, leafId: "leaf-1" });
    manager.getLeafEntry = () => ({ type: "title_change", parentId: "leaf-1" }) as never;
    const w = fakeWriter({ file, watch: true });
    const proj = trackSharedProjection(manager, w.writer, "leaf-1");
    // status 检查点先落到 leaf-2
    state.leafId = "leaf-1"; // 与投影叶相同会被捕获忽略；改名链条用 leaf-1 父叶
    const renameImpl: Mock = vi.fn(async () => {
      state.leafId = "leaf-2";
      await writeFile(file, "changed-content-for-version");
    });
    manager.setSessionName = renameImpl;
    const before = (await tuiChatFileVersion(file)).key;
    const result = await renameSharedJournal(
      manager,
      { root: "/root", file, nativeId: "native-1", version: before },
      "t2",
    );
    // rename 成功说明投影叶比对通过；投影 leaf 现应指向 rename 后的当前叶
    expect(result).toBeDefined();
    expect(proj.leaf).toBe(state.leafId);
  });

  it("文件不存在时以 ENOENT 拒绝（调用方处理）", async () => {
    const { manager, file } = await setup({ open: "missing" });
    await expect(
      renameSharedJournal(manager, { root: "/r", file, version: "v14:x" }, "t"),
    ).rejects.toMatchObject({ code: "ENOENT" });
    expect(manager.setSessionName).not.toHaveBeenCalled();
  });
});

describe("dropChatJournalFile", () => {
  interface FakeDropManager {
    header: { id: string; cwd?: string } | null;
    ownedElsewhere: boolean;
    dropped: string[];
    closed: number;
    dropError?: Error;
  }
  function fakeSdk(mgr: FakeDropManager, openImpl?: (path: string) => Promise<unknown>) {
    const open = vi.fn(async (path: string, s?: unknown, st?: unknown, opts?: unknown) => {
      void s;
      void st;
      void opts;
      if (openImpl) return openImpl(path);
      return {
        getHeader: () => mgr.header,
        isOwnedElsewhere: () => mgr.ownedElsewhere,
        dropSession: async (p: string) => {
          if (mgr.dropError) throw mgr.dropError;
          mgr.dropped.push(p);
        },
        close: async () => {
          mgr.closed++;
        },
      };
    });
    const sdk = {
      getSessionsDir: () => "",
      SessionManager: { open },
    } as unknown as SdkModules;
    return { sdk, open };
  }
  const baseMgr = (over: Partial<FakeDropManager> = {}): FakeDropManager => ({
    header: { id: "native-1", cwd: "/somewhere" },
    ownedElsewhere: false,
    dropped: [],
    closed: 0,
    ...over,
  });

  it("成功删除：以写选项打开、dropSession(真实路径) 并关闭", async () => {
    const root = await tempDir("drop-root-");
    const file = await journalFile(root);
    const mgr = baseMgr();
    const { sdk, open } = fakeSdk(mgr);
    await dropChatJournalFile(sdk, root, file);
    expect(open).toHaveBeenCalledWith(await realpath(file), undefined, undefined, {
      readOnly: false,
      throwIfMissing: true,
      runtimeOwnership: true,
      suppressBreadcrumb: true,
    });
    expect(mgr.dropped).toEqual([await realpath(file)]);
    expect(mgr.closed).toBe(1);
  });

  it("文件被外部移除（ENOENT 于根校验）时静默返回，不打开", async () => {
    const root = await tempDir();
    const mgr = baseMgr();
    const { sdk, open } = fakeSdk(mgr);
    await expect(dropChatJournalFile(sdk, root, join(root, "gone.jsonl"))).resolves.toBeUndefined();
    expect(open).not.toHaveBeenCalled();
  });

  it("open 报 ENOENT 时同样静默返回", async () => {
    const root = await tempDir();
    const file = await journalFile(root);
    const err = Object.assign(new Error("no such"), { code: "ENOENT" });
    const { sdk } = fakeSdk(baseMgr(), async () => {
      throw err;
    });
    await expect(dropChatJournalFile(sdk, root, file)).resolves.toBeUndefined();
  });

  it("open 报另一进程占用 → TuiChatConflict busyMessage；其他错误原样传播", async () => {
    const root = await tempDir();
    const file = await journalFile(root);
    const busy = fakeSdk(baseMgr(), async () => {
      throw new Error("another live omp owner holds it");
    });
    await expect(dropChatJournalFile(busy.sdk, root, file)).rejects.toBeInstanceOf(TuiChatConflict);
    await expect(dropChatJournalFile(busy.sdk, root, file)).rejects.toThrow(
      TuiChatConflict.busyMessage,
    );
    const other = fakeSdk(baseMgr(), async () => {
      throw new Error("disk on fire");
    });
    await expect(dropChatJournalFile(other.sdk, root, file)).rejects.toThrow("disk on fire");
  });

  it("绑定 nativeId 与 header 不符 → 变更冲突，关闭 manager 且不删除", async () => {
    const root = await tempDir();
    const file = await journalFile(root);
    const mgr = baseMgr({ header: { id: "别人", cwd: root } });
    const { sdk } = fakeSdk(mgr);
    await expect(
      dropChatJournalFile(sdk, root, file, { directory: root, nativeId: "native-1" }),
    ).rejects.toThrow("OMP 会话已变更，请刷新后重试。");
    expect(mgr.dropped).toEqual([]);
    expect(mgr.closed).toBe(1);
  });

  it("绑定目录与 header.cwd 的真实路径不符 → 变更冲突", async () => {
    const root = await tempDir();
    const otherDir = await tempDir("drop-other-");
    const file = await journalFile(root);
    const mgr = baseMgr({ header: { id: "native-1", cwd: otherDir } });
    const { sdk } = fakeSdk(mgr);
    await expect(
      dropChatJournalFile(sdk, root, file, { directory: root, nativeId: "native-1" }),
    ).rejects.toThrow("OMP 会话已变更，请刷新后重试。");
    expect(mgr.dropped).toEqual([]);
  });

  it("绑定目录已被外部删除（cwd realpath ENOENT）时放行删除", async () => {
    const root = await tempDir();
    const file = await journalFile(root);
    const mgr = baseMgr({ header: { id: "native-1", cwd: join(root, "deleted-project") } });
    const { sdk } = fakeSdk(mgr);
    await dropChatJournalFile(sdk, root, file, { directory: root, nativeId: "native-1" });
    expect(mgr.dropped).toHaveLength(1);
  });

  it("无绑定时跳过身份/目录校验；占用中以不可写冲突拒绝并关闭", async () => {
    const root = await tempDir();
    const file = await journalFile(root);
    const mgr = baseMgr({ header: { id: "任意", cwd: "/whatever" }, ownedElsewhere: true });
    const { sdk } = fakeSdk(mgr);
    await expect(dropChatJournalFile(sdk, root, file)).rejects.toThrow("OMP 会话当前不可写。");
    expect(mgr.closed).toBe(1);
    const mgr2 = baseMgr({ header: { id: "native-1", cwd: root }, ownedElsewhere: true });
    const s2 = fakeSdk(mgr2).sdk;
    await expect(
      dropChatJournalFile(s2, root, file, { directory: root, nativeId: "native-1" }),
    ).rejects.toThrow(TuiChatConflict.busyMessage);
  });

  it("根目录不存在同样按已删除静默；dropSession 失败时仍关闭并传播", async () => {
    const root = await tempDir();
    const mgr = baseMgr({ dropError: new Error("drop failed") });
    const file = await journalFile(root);
    const { sdk } = fakeSdk(mgr);
    await expect(dropChatJournalFile(sdk, root, file)).rejects.toThrow("drop failed");
    expect(mgr.closed).toBe(1);
    // 根与文件一并被移除时 realpath(file) 为 ENOENT，按已删除静默
    await expect(
      dropChatJournalFile(sdk, join(root, "no-root"), join(root, "no-root", "chat.jsonl")),
    ).resolves.toBeUndefined();
  });

  it("会话根目录被删后目标文件也不存在：ENOENT 静默（绑定下 header.cwd 为空亦放行至 open 的 ENOENT）", async () => {
    const root = await tempDir();
    const file = await journalFile(root);
    const mgr = baseMgr({ header: null });
    const { sdk } = fakeSdk(mgr);
    // 无 nativeId 绑定 + header 为 null + cwd 缺失：realpath("") ENOENT 被吞，放行删除
    await dropChatJournalFile(sdk, root, file, { directory: root });
    expect(mgr.dropped).toHaveLength(1);
  });
});

describe("deleteChatJournal", () => {
  const sessionId = "sess-del";
  const key = JSON.stringify(["chat", sessionId, null]);

  function harness(
    over: {
      owner?: Record<string, unknown> | undefined;
      storedFile?: string | undefined;
      root?: string;
      mgr?: {
        header: { id: string; cwd?: string } | null;
        ownedElsewhere: boolean;
        dropped: string[];
        closed: number;
      };
    } = {},
  ) {
    const disposeOwner = vi.fn(async () => {});
    const getOwner = vi.fn((_k: string) => over.owner);
    const subagents = { getOwner, disposeOwner } as never;
    const storeMap = new Map<string, unknown>(
      over.storedFile === undefined ? [] : [["omp-file:" + key, over.storedFile]],
    );
    const store = {
      get: (n: string) => storeMap.get(n),
      set: vi.fn((n: string, v: unknown) => void storeMap.set(n, v)),
    } as never;
    const mgr = over.mgr ?? {
      header: { id: "native-1", cwd: over.root },
      ownedElsewhere: false,
      dropped: [] as string[],
      closed: 0,
    };
    const open = vi.fn(async (_p: string) => ({
      getHeader: () => mgr.header,
      isOwnedElsewhere: () => mgr.ownedElsewhere,
      dropSession: async (p: string) => {
        mgr.dropped.push(p);
      },
      close: async () => {
        mgr.closed++;
      },
    }));
    const sdk = {
      getSessionsDir: () => over.root ?? "/nonexistent-root",
      SessionManager: { open },
    } as unknown as SdkModules;
    return { sdk, store, storeMap, subagents, disposeOwner, getOwner, mgr, open };
  }
  const idleOwner = (over: Record<string, unknown> = {}) => ({
    active: false,
    pendingChildren: new Map(),
    session: {},
    hasTeamWork: () => false,
    ...over,
  });

  it("无 owner 且无绑定文件 → 仅查 owner 后返回", async () => {
    const h = harness({ owner: undefined, storedFile: undefined });
    await expect(
      deleteChatJournal(h.sdk, h.store, h.subagents, sessionId, "/proj"),
    ).resolves.toBeUndefined();
    expect(h.getOwner).toHaveBeenCalledWith(key);
    expect(h.open).not.toHaveBeenCalled();
  });

  it.each([
    ["active", idleOwner({ active: true })],
    ["pendingChildren", idleOwner({ pendingChildren: new Map([["c", () => {}]]) })],
    ["pendingWork", idleOwner({ session: { hasPendingWake: true } })],
    ["teamWork", idleOwner({ hasTeamWork: () => true })],
  ])("owner 仍忙碌（%s）时拒绝删除", async (_label, owner) => {
    const h = harness({ owner });
    await expect(
      deleteChatJournal(h.sdk, h.store, h.subagents, sessionId, "/proj"),
    ).rejects.toThrow("会话仍有任务在运行。");
    expect(h.disposeOwner).not.toHaveBeenCalled();
  });

  it("空闲 owner 先 dispose 再删日志；无 source 时把 store 绑定置 null", async () => {
    const root = await tempDir("del-root-");
    const file = await journalFile(root);
    const h = harness({
      owner: idleOwner(),
      storedFile: file,
      root,
      mgr: { header: { id: "native-1", cwd: root }, ownedElsewhere: false, dropped: [], closed: 0 },
    });
    await deleteChatJournal(h.sdk, h.store, h.subagents, sessionId, root);
    expect(h.disposeOwner).toHaveBeenCalledWith(key, expect.objectContaining({ active: false }));
    expect(h.mgr.dropped).toEqual([await realpath(file)]);
    expect(h.storeMap.get("omp-file:" + key)).toBeNull();
  });

  it("无 owner 有 store 绑定时仍删日志并置 null", async () => {
    const root = await tempDir("del-root2-");
    const file = await journalFile(root);
    const h = harness({
      owner: undefined,
      storedFile: file,
      root,
      mgr: { header: { id: "native-1", cwd: root }, ownedElsewhere: false, dropped: [], closed: 0 },
    });
    await deleteChatJournal(h.sdk, h.store, h.subagents, sessionId, root);
    expect(h.mgr.dropped).toHaveLength(1);
    expect(h.storeMap.get("omp-file:" + key)).toBeNull();
  });

  it("有 source 时以 source.file 删除并带绑定校验，不清 store", async () => {
    const root = await tempDir("del-root3-");
    const file = await journalFile(root);
    const h = harness({
      root,
      mgr: { header: { id: "native-9", cwd: root }, ownedElsewhere: false, dropped: [], closed: 0 },
      storedFile: "不该读到的路径",
    });
    await deleteChatJournal(h.sdk, h.store, h.subagents, sessionId, root, {
      root,
      file,
      nativeId: "native-9",
    });
    expect(h.mgr.dropped).toEqual([await realpath(file)]);
    expect(h.storeMap.get("omp-file:" + key)).toBe("不该读到的路径");
  });

  it("source 绑定与原生 header 不符时拒绝且不清 store", async () => {
    const root = await tempDir("del-root4-");
    const file = await journalFile(root);
    const h = harness({
      root,
      mgr: { header: { id: "别的", cwd: root }, ownedElsewhere: false, dropped: [], closed: 0 },
    });
    await expect(
      deleteChatJournal(h.sdk, h.store, h.subagents, sessionId, root, {
        root,
        file,
        nativeId: "native-9",
      }),
    ).rejects.toThrow("OMP 会话已变更，请刷新后重试。");
    expect(h.mgr.dropped).toEqual([]);
  });

  it("日志文件已被外部移除时删除仍完成（无 source 置 null）", async () => {
    const root = await tempDir("del-root5-");
    const h = harness({ owner: idleOwner(), storedFile: join(root, "gone.jsonl"), root });
    await expect(
      deleteChatJournal(h.sdk, h.store, h.subagents, sessionId, root),
    ).resolves.toBeUndefined();
    expect(h.storeMap.get("omp-file:" + key)).toBeNull();
    await unlink(join(root, "gone.jsonl")).catch(() => {});
  });

  it("hasPendingWake 通过 hasUnsettledAsyncJobTree 同样视为忙碌", async () => {
    const h = harness({ owner: idleOwner({ session: { hasUnsettledAsyncJobTree: () => true } }) });
    await expect(deleteChatJournal(h.sdk, h.store, h.subagents, sessionId, "/p")).rejects.toThrow(
      "会话仍有任务在运行。",
    );
  });
});
