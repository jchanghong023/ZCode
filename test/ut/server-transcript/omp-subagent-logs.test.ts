import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  appendedLocalCommandOutput,
  nativeLocalCommandOutput,
  publicChildCommandOutput,
} from "../../../packages/server/src/production/omp-child-command.js";
import {
  openSubagentTranscript,
  type OmpSubagentIdentity,
} from "../../../packages/server/src/production/omp-child-journal.js";
import type { SdkModules } from "../../../packages/server/src/production/omp-sdk.js";

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  vi.restoreAllMocks();
  while (cleanups.length) await cleanups.pop()?.();
});
async function tempDir(prefix = "omp-child-journal-") {
  const dir = await realpath(await mkdtemp(join(tmpdir(), prefix)));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

describe("nativeLocalCommandOutput / publicChildCommandOutput", () => {
  const entry = (over: Record<string, unknown> = {}) => ({
    role: "custom",
    customType: "slash-command-output",
    display: true,
    excludeFromContext: true,
    content: "输出",
    ...over,
  });

  it("仅 display 且排除上下文的 slash 输出被认作本地命令输出", () => {
    expect(nativeLocalCommandOutput(entry())).toBe("输出");
    expect(nativeLocalCommandOutput(entry({ display: false }))).toBeUndefined();
    expect(nativeLocalCommandOutput(entry({ excludeFromContext: false }))).toBeUndefined();
    expect(nativeLocalCommandOutput(entry({ customType: "其它" }))).toBeUndefined();
    expect(
      nativeLocalCommandOutput({
        type: "custom_message",
        customType: "slash-command-output",
        display: true,
        excludeFromContext: true,
        content: [
          { type: "text", text: "块一" },
          { type: "text", text: "块二" },
        ],
      }),
    ).toBe("块一块二");
    expect(nativeLocalCommandOutput(null)).toBeUndefined();
    expect(nativeLocalCommandOutput("字符串")).toBeUndefined();
  });

  it("/session 信息只保留公开模式行，首三行不符时整体为空", () => {
    const output = [
      "Session: /private/x.jsonl",
      "Title: 私有标题",
      "CWD: /private/proj",
      "Fast tier: Fast (priority)",
      "Slow mode: flex tier",
      "Computer use: enabled",
      "Computer prelude: inactive",
      "其余内部行",
      "Fast tier: off",
    ].join("\n");
    expect(publicChildCommandOutput(output)).toBe(
      "Fast tier: Fast (priority)\nSlow mode: flex tier\nComputer use: enabled\nComputer prelude: inactive\nFast tier: off",
    );
    expect(publicChildCommandOutput("Session: 少了标题")).toBe("");
    expect(publicChildCommandOutput("")).toBe("");
    expect(publicChildCommandOutput("Session: a\nTitle: b\nCWD: c\nFast tier: 未知档位")).toBe("");
  });

  it("appendedLocalCommandOutput 找 previousLeaf 之后第一条本地命令输出", () => {
    const entries: unknown[] = [
      entry({ id: "a", content: "第一条" }),
      { id: "leaf-1" },
      entry({ id: "b", content: "第二条" }),
    ];
    expect(appendedLocalCommandOutput(entries, "leaf-1")).toBe("第二条");
    expect(appendedLocalCommandOutput(entries, null)).toBe("第一条");
    expect(appendedLocalCommandOutput(entries, "不存在")).toBeUndefined();
    expect(appendedLocalCommandOutput([{ id: "x" }], null)).toBeUndefined();
    expect(appendedLocalCommandOutput([], null)).toBeUndefined();
  });
});

// ---------- openSubagentTranscript ----------

interface FakeManager {
  header: Record<string, unknown> | null;
  entries: unknown[];
  leaf?: string | null;
  closed: number;
}
function fakeSdk(managers: Map<string, FakeManager>, sessionsDir: string) {
  const sdk = {
    getSessionsDir: () => sessionsDir,
    SessionManager: {
      open: async (file: string) => {
        const m = managers.get(file);
        if (!m) throw new Error("ENOENT");
        return {
          getHeader: () => m.header,
          getEntries: () => m.entries,
          getLeafId: () => m.leaf ?? "leaf-1",
          close: async () => {
            m.closed++;
          },
        };
      },
    },
  } as unknown as SdkModules;
  return sdk;
}

async function journalFixture() {
  const root = await tempDir();
  const parentFile = join(root, "parent.jsonl");
  await writeFile(parentFile, "");
  const childDir = join(root, "parent");
  await mkdir(childDir);
  const childFile = join(childDir, "w1.jsonl");
  await writeFile(childFile, "");
  return { root, parentFile, childFile };
}
const assignment = (over: Record<string, unknown> = {}) => ({
  agentId: "w1",
  parentToolCallId: "call-1",
  journal: { file: "unset", nativeId: "parent-1" },
  scope: "chat",
  tui: true,
  scout: false,
  ambiguous: false,
  sessionId: "sess-1",
  ...over,
});
const parentMgr = (over: Partial<FakeManager> = {}): FakeManager => ({
  header: { id: "parent-1" },
  entries: [],
  closed: 0,
  ...over,
});
const childMgr = (
  over: Partial<FakeManager> = {},
  initOver: Record<string, unknown> = {},
): FakeManager => ({
  header: { id: "child-session-1", parentSession: "parent-1" },
  entries: [{ type: "session_init", parentToolCallId: "call-1", ...initOver }],
  closed: 0,
  ...over,
});

describe("openSubagentTranscript", () => {
  it("合法父子日志返回 manager 与身份，父 manager 用后关闭", async () => {
    const { root, parentFile, childFile } = await journalFixture();
    const parent = parentMgr();
    const child = childMgr();
    const sdk = fakeSdk(
      new Map([
        [parentFile, parent],
        [childFile, child],
      ]),
      root,
    );
    const opened = await openSubagentTranscript(
      sdk,
      root,
      assignment({ journal: { file: parentFile, nativeId: "parent-1" } }) as never,
    );
    expect(opened?.identity).toEqual({
      agentId: "w1",
      rootSessionId: "parent-1",
      rootSessionFile: await realpath(parentFile),
      sessionId: "child-session-1",
      sessionFile: await realpath(childFile),
      leaf: "leaf-1",
    } satisfies OmpSubagentIdentity);
    expect(parent.closed).toBe(1);
    expect(child.closed).toBe(0);
  });

  it("agentId 形态非法（路径分隔/点首）直接拒绝，不打开日志", async () => {
    const { root, parentFile } = await journalFixture();
    const sdk = fakeSdk(new Map([[parentFile, parentMgr()]]), root);
    for (const agentId of ["../w1", "w1/evil", ".w1", "w1.", "", "w 1"]) {
      const opened = await openSubagentTranscript(
        sdk,
        root,
        assignment({ agentId, journal: { file: parentFile, nativeId: "parent-1" } }) as never,
      );
      expect(opened).toBeNull();
    }
  });

  it("父日志不在会话根内时拒绝", async () => {
    const { root } = await journalFixture();
    const outside = await tempDir("omp-child-outside-");
    const outsideFile = join(outside, "parent.jsonl");
    await writeFile(outsideFile, "");
    const sdk = fakeSdk(new Map([[outsideFile, parentMgr()]]), root);
    const opened = await openSubagentTranscript(
      sdk,
      root,
      assignment({ journal: { file: outsideFile, nativeId: "parent-1" } }) as never,
    );
    expect(opened).toBeNull();
  });

  it("父 header 与期望 nativeId 不符、或子 header 指向别的父会话时拒绝并关闭子 manager", async () => {
    const { root, parentFile, childFile } = await journalFixture();
    const wrongParent = parentMgr({ header: { id: "别人" } });
    const sdk1 = fakeSdk(
      new Map([
        [parentFile, wrongParent],
        [childFile, childMgr()],
      ]),
      root,
    );
    expect(
      await openSubagentTranscript(
        sdk1,
        root,
        assignment({ journal: { file: parentFile, nativeId: "parent-1" } }) as never,
      ),
    ).toBeNull();

    // 子 header 的 parentSession 写成真实父文件路径亦可通过身份比较
    const child = childMgr({
      header: { id: "child-session-1", parentSession: await realpath(parentFile) },
    });
    const sdk2 = fakeSdk(
      new Map([
        [parentFile, parentMgr()],
        [childFile, child],
      ]),
      root,
    );
    const ok = await openSubagentTranscript(
      sdk2,
      root,
      assignment({ journal: { file: parentFile, nativeId: "parent-1" } }) as never,
    );
    expect(ok?.identity.sessionId).toBe("child-session-1");

    const stray = childMgr({ header: { id: "child-session-1", parentSession: "别的会话" } });
    const sdk3 = fakeSdk(
      new Map([
        [parentFile, parentMgr()],
        [childFile, stray],
      ]),
      root,
    );
    expect(
      await openSubagentTranscript(
        sdk3,
        root,
        assignment({ journal: { file: parentFile, nativeId: "parent-1" } }) as never,
      ),
    ).toBeNull();
    expect(stray.closed).toBe(1);
  });

  it("session_init 的 parentToolCallId 与分配不符时拒绝；无绑定且歧义时拒绝，非歧义无绑定可放行", async () => {
    const { root, parentFile, childFile } = await journalFixture();
    const journal = { file: parentFile, nativeId: "parent-1" };
    const wrongCall = childMgr({}, { parentToolCallId: "别的调用" });
    const sdk1 = fakeSdk(
      new Map([
        [parentFile, parentMgr()],
        [childFile, wrongCall],
      ]),
      root,
    );
    expect(await openSubagentTranscript(sdk1, root, assignment({ journal }) as never)).toBeNull();

    const unlinked = childMgr({ entries: [{ type: "session_init", agent: "task" }] });
    const sdk2 = fakeSdk(
      new Map([
        [parentFile, parentMgr()],
        [childFile, unlinked],
      ]),
      root,
    );
    expect(
      await openSubagentTranscript(sdk2, root, assignment({ journal, ambiguous: true }) as never),
    ).toBeNull();
    expect(unlinked.closed).toBe(1);

    const unlinked2 = childMgr({ entries: [{ type: "session_init", agent: "task" }] });
    const sdk3 = fakeSdk(
      new Map([
        [parentFile, parentMgr()],
        [childFile, unlinked2],
      ]),
      root,
    );
    const ok = await openSubagentTranscript(sdk3, root, assignment({ journal }) as never);
    expect(ok?.identity.agentId).toBe("w1");
  });

  it("scout 分配需 journal 中存在 spawn 记录且无歧义", async () => {
    const { root, parentFile, childFile } = await journalFixture();
    const journal = { file: parentFile, nativeId: "parent-1" };
    const parentWithSpawn = parentMgr({
      entries: [
        {
          type: "custom",
          customType: "vibe-session-lifecycle",
          data: {
            version: 1,
            id: "w1",
            parentSessionId: "parent-1",
            ownerId: "owner-1",
            action: "spawn",
            cli: "scout",
            agent: "scout",
            childSessionFile: "w1.jsonl",
          },
        },
      ],
    });
    const sdk = fakeSdk(
      new Map([
        [parentFile, parentWithSpawn],
        [childFile, childMgr()],
      ]),
      root,
    );
    const ok = await openSubagentTranscript(
      sdk,
      root,
      assignment({ journal, scout: true }) as never,
    );
    expect(ok).not.toBeNull();

    const plain = parentMgr();
    const sdk2 = fakeSdk(
      new Map([
        [parentFile, plain],
        [childFile, childMgr()],
      ]),
      root,
    );
    expect(
      await openSubagentTranscript(sdk2, root, assignment({ journal, scout: true }) as never),
    ).toBeNull();
    expect(
      await openSubagentTranscript(
        sdk,
        root,
        assignment({ journal, scout: true, ambiguous: true }) as never,
      ),
    ).toBeNull();
  });

  it("子日志不存在时返回 null 而非抛出", async () => {
    const { root, parentFile } = await journalFixture();
    const sdk = fakeSdk(new Map([[parentFile, parentMgr()]]), root);
    const opened = await openSubagentTranscript(
      sdk,
      root,
      assignment({
        agentId: "missing",
        journal: { file: parentFile, nativeId: "parent-1" },
      }) as never,
    );
    expect(opened).toBeNull();
  });
});
