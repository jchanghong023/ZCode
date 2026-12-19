import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { WireConversationRow } from "@zcode/shared/zcode-protocol-v4";
import {
  applyBackgroundTaskResults,
  readOmpWorkers,
  teamJournalWorkers,
} from "../../../packages/server/src/production/omp-worker-history.js";
import type {
  OmpSessionManager,
  SdkModules,
} from "../../../packages/server/src/production/omp-sdk.js";
import type { OmpTuiMessage } from "../../../packages/server/src/production/tui-chat-history.js";

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  vi.restoreAllMocks();
  while (cleanups.length) await cleanups.pop()?.();
});
async function tempDir(prefix = "omp-workers-") {
  const dir = await realpath(await mkdtemp(join(tmpdir(), prefix)));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

const subagent = (over: Record<string, unknown>): WireConversationRow =>
  ({
    kind: "subagent",
    rowId: 0,
    turnId: "t",
    createdAt: 10,
    createdAtSeq: 0,
    agentId: "c1",
    subagentType: "task",
    summaryText: "",
    status: "unknown",
    ...over,
  }) as WireConversationRow;

describe("applyBackgroundTaskResults", () => {
  it("非数组 jobs 与非 task 作业不改行", () => {
    const rows = [subagent({})];
    const before = JSON.stringify(rows);
    applyBackgroundTaskResults(rows, new Map([["c1", 0]]), undefined, "nope", "", 100);
    applyBackgroundTaskResults(
      rows,
      new Map([["c1", 0]]),
      undefined,
      [{ type: "bash", jobId: "c1", agentId: "c1", status: "completed" }],
      "",
      100,
    );
    applyBackgroundTaskResults(
      rows,
      new Map([["c1", 0]]),
      undefined,
      [{ type: "task", jobId: "c1", agentId: "c1", status: "running" }],
      "",
      100,
    );
    applyBackgroundTaskResults(
      rows,
      new Map([["c1", 0]]),
      undefined,
      [null, { type: "task" }],
      "",
      100,
    );
    expect(JSON.stringify(rows)).toBe(before);
  });

  it("pending 子行按精确 jobId 结算：取消、失败原因与登记清除", () => {
    const rows = [subagent({})];
    const pending = new Map<string, number | null>([["c1", 0]]);
    applyBackgroundTaskResults(
      rows,
      pending,
      undefined,
      [{ type: "task", jobId: "c1", agentId: "c1", status: "failed" }],
      '<task-result id="c1" status="failed">\n<output>\nModel not found: x\n</output>',
      500,
    );
    expect(rows[0]).toMatchObject({
      status: "failed",
      endedAt: 500,
      failureReason: "modelUnavailable",
    });
    expect(pending.get("c1")).toBeNull();
    // 已结算行不再被后续成功覆盖
    applyBackgroundTaskResults(
      rows,
      pending,
      undefined,
      [{ type: "task", jobId: "c1", agentId: "c1", status: "completed" }],
      "",
      600,
    );
    expect(rows[0]).toMatchObject({ status: "failed" });
    // 失败行改失败可补原因，但不降级为成功（pending 已 null 时直接跳过）
    expect(pending.get("c1")).toBeNull();
  });

  it("未登记的 agentId 与 jobId 不匹配的作业不结算", () => {
    const rows = [subagent({})];
    const pending = new Map<string, number | null>([["c1", 0]]);
    applyBackgroundTaskResults(
      rows,
      pending,
      undefined,
      [
        { type: "task", jobId: "other", agentId: "c1", status: "completed" },
        { type: "task", jobId: "ghost", agentId: "ghost", status: "completed" },
      ],
      "",
      100,
    );
    expect(rows[0]).toMatchObject({ status: "unknown" });
    expect(pending.get("c1")).toBe(0);
  });

  it("workerRows 路径：批次号需为 -bN/-tN，时间不早于创建且不重复结算同一时刻", () => {
    const rows = [subagent({ agentId: "pool-1", createdAt: 10, status: "unknown" })];
    const workerRows = new Map([["pool-1", 0]]);
    const job = (jobId: string, endedAt: number, status = "completed") =>
      applyBackgroundTaskResults(
        rows,
        new Map(),
        workerRows,
        [{ type: "task", jobId, agentId: "pool-1", status }],
        "",
        endedAt,
      );
    job("pool-1-x1", 100);
    expect(rows[0]).toMatchObject({ status: "unknown" });
    job("pool-1-b0", 100);
    expect(rows[0]).toMatchObject({ status: "unknown" });
    job("pool-1-b1", 5);
    expect(rows[0]).toMatchObject({ status: "unknown" });
    job("pool-1-b1", 100);
    expect(rows[0]).toMatchObject({ status: "success", endedAt: 100 });
    // 同一时刻重复交付被守卫挡住（endedAt 不得超过已记录 endedAt）
    job("pool-1-b2", 100, "cancelled");
    expect(rows[0]).toMatchObject({ status: "success" });
    job("pool-1-t2", 200, "cancelled");
    expect(rows[0]).toMatchObject({ status: "cancelled", endedAt: 200 });
  });

  it("取消状态直接映射，worker 行下标失效时不改行", () => {
    const rows = [subagent({ agentId: "c1" })];
    const pending = new Map<string, number | null>([["c1", 0]]);
    applyBackgroundTaskResults(
      rows,
      pending,
      undefined,
      [{ type: "task", jobId: "c1", agentId: "c1", status: "cancelled" }],
      "",
      42,
    );
    expect(rows[0]).toMatchObject({ status: "cancelled", endedAt: 42 });
    const rows2 = [subagent({ agentId: "pool", createdAt: 1 })];
    applyBackgroundTaskResults(
      rows2,
      new Map(),
      new Map([["pool", 9]]),
      [{ type: "task", jobId: "pool", agentId: "pool", status: "completed" }],
      "",
      10,
    );
    expect(rows2[0]).toMatchObject({ status: "unknown" });
  });
});

// ---------- teamJournalWorkers ----------

const modeTeam = { type: "mode_change", mode: "vibe", data: { workModeId: "team" } };
const spawnEntry = (
  over: Record<string, unknown> = {},
  dataOver: Record<string, unknown> = {},
) => ({
  type: "custom",
  customType: "vibe-session-lifecycle",
  timestamp: "2026-01-01T00:00:00.000Z",
  data: {
    version: 1,
    id: "w1",
    parentSessionId: "parent-1",
    ownerId: "owner-1",
    action: "spawn",
    agent: "task",
    childSessionFile: "w1.jsonl",
    createdAt: 1234,
    ...dataOver,
  },
  ...over,
});
const managerWith = (entries: unknown[]) =>
  ({ getBranchView: () => entries }) as unknown as OmpSessionManager;

describe("teamJournalWorkers", () => {
  it("仅团队模式下的合法 spawn 登记 worker，非团队模式不登记", () => {
    expect(teamJournalWorkers(managerWith([spawnEntry()]), "parent-1").size).toBe(0);
    const workers = teamJournalWorkers(managerWith([modeTeam, spawnEntry()]), "parent-1");
    expect(workers.get("w1")).toMatchObject({
      ownerId: "owner-1",
      running: false,
      row: { agentId: "w1", createdAt: 1234, subagentType: "task", status: "unknown" },
    });
    // 离开团队模式后新 spawn 不再登记
    const exited = teamJournalWorkers(
      managerWith([modeTeam, { type: "mode_change", mode: "chat", data: {} }, spawnEntry()]),
      "parent-1",
    );
    expect(exited.size).toBe(0);
  });

  it("spawn 字段契约：父会话、文件约定、时间与 id 形态缺一不可", () => {
    const bad: Array<Record<string, unknown>> = [
      { parentSessionId: "别人" },
      { childSessionFile: "别的.jsonl" },
      { createdAt: "1234" },
      { id: "坏.id" },
      { version: 2 },
      { ownerId: 42 },
    ];
    for (const dataOver of bad) {
      expect(
        teamJournalWorkers(managerWith([modeTeam, spawnEntry({}, dataOver)]), "parent-1").size,
      ).toBe(0);
    }
  });

  it("turn-started/settled 切换 running，owner 不符的后续事件被忽略", () => {
    const lifecycle = (action: string, dataOver: Record<string, unknown> = {}) =>
      spawnEntry({}, { action, ...dataOver });
    const workers = teamJournalWorkers(
      managerWith([
        modeTeam,
        spawnEntry(),
        lifecycle("turn-started", { ownerId: "别人" }),
        lifecycle("turn-started"),
      ]),
      "parent-1",
    );
    expect(workers.get("w1")?.running).toBe(true);
    const settled = teamJournalWorkers(
      managerWith([modeTeam, spawnEntry(), lifecycle("turn-started"), lifecycle("turn-settled")]),
      "parent-1",
    );
    expect(settled.get("w1")?.running).toBe(false);
    expect(settled.get("w1")?.row.status).toBe("unknown");
  });

  it("tombstone：spawn-failed/unrecoverable→failed，explicit-kill→cancelled，mode-exit 闲置不改", () => {
    const tomb = (reason: string, ts = "2026-01-02T00:00:00.000Z") =>
      spawnEntry({ timestamp: ts }, { action: "tombstone", reason });
    const failed = teamJournalWorkers(
      managerWith([modeTeam, spawnEntry(), tomb("spawn-failed")]),
      "parent-1",
    );
    expect(failed.get("w1")?.row).toMatchObject({
      status: "failed",
      endedAt: Date.parse("2026-01-02T00:00:00.000Z"),
    });
    const killed = teamJournalWorkers(
      managerWith([modeTeam, spawnEntry(), tomb("explicit-kill")]),
      "parent-1",
    );
    expect(killed.get("w1")?.row.status).toBe("cancelled");
    const exited = teamJournalWorkers(
      managerWith([modeTeam, spawnEntry(), tomb("mode-exit")]),
      "parent-1",
    );
    expect(exited.get("w1")?.row.status).toBe("unknown");
    expect(exited.get("w1")?.row.endedAt).toBeUndefined();
    // 运行中被 kill 记 cancelled；运行中收到 mode-exit 不改状态但停止标记（不覆盖已交付结果需 settled）
    const runningKill = teamJournalWorkers(
      managerWith([
        modeTeam,
        spawnEntry(),
        spawnEntry({}, { action: "turn-started" }),
        tomb("mode-exit"),
      ]),
      "parent-1",
    );
    expect(runningKill.get("w1")?.row.status).toBe("cancelled");
    expect(runningKill.get("w1")?.running).toBe(false);
  });

  it("tombstone-revoked mode-exit 复位状态与结束时间", () => {
    const workers = teamJournalWorkers(
      managerWith([
        modeTeam,
        spawnEntry(),
        spawnEntry({}, { action: "tombstone", reason: "explicit-kill" }),
        spawnEntry({}, { action: "tombstone-revoked", reason: "mode-exit" }),
      ]),
      "parent-1",
    );
    expect(workers.get("w1")?.row.status).toBe("unknown");
    expect(workers.get("w1")?.row.endedAt).toBeUndefined();
  });
});

// ---------- readOmpWorkers ----------

interface FakeChild {
  header: Record<string, unknown> | null;
  entries: unknown[];
  messages: OmpTuiMessage[];
  closed?: number;
}
function sdkFor(children: Map<string, FakeChild>) {
  const opened: string[] = [];
  const sdk = {
    getSessionsDir: () => "/unused",
    SessionManager: {
      open: async (file: string) => {
        opened.push(file);
        const child = children.get(file);
        if (!child) throw new Error("ENOENT");
        return {
          getHeader: () => child.header,
          getEntries: () => child.entries,
          buildSessionContext: () => ({ messages: child.messages }),
          close: async () => {
            child.closed = (child.closed ?? 0) + 1;
          },
        };
      },
    },
  } as unknown as SdkModules;
  return { sdk, opened };
}
const initEntry = (over: Record<string, unknown> = {}) => ({
  type: "session_init",
  agent: "task",
  timestamp: "2026-01-01T00:00:10.000Z",
  workPoolYieldItems: [],
  ...over,
});

describe("readOmpWorkers", () => {
  it("无 prior、无 team 且无 eval 调用时直接返回空且不打开任何日志", async () => {
    const root = await tempDir();
    const file = join(root, "parent.jsonl");
    await writeFile(file, "");
    const { sdk, opened } = sdkFor(new Map());
    const workers = await readOmpWorkers(
      sdk,
      file,
      "parent-1",
      [{ role: "user", content: "问" }],
      new Map(),
    );
    expect(workers).toEqual([]);
    expect(opened).toEqual([]);
  });

  it("从同名子目录读取工作池子日志：校验父会话、初始化条目与实际模型并按创建时间排序", async () => {
    const root = await tempDir();
    const file = join(root, "parent.jsonl");
    await writeFile(file, "");
    const dir = join(root, "parent");
    await mkdir(dir);
    for (const name of [
      "w-late.jsonl",
      "w-early.jsonl",
      "w-task.jsonl",
      "bad.name.jsonl",
      "notes.txt",
    ]) {
      await writeFile(join(dir, name), "");
    }
    const child = (id: string, over: Partial<FakeChild> = {}): FakeChild => ({
      header: { id, parentSession: "parent-1" },
      entries: [initEntry()],
      messages: [{ role: "assistant", model: "child-model-v2", content: [] }],
      ...over,
    });
    const late = child("w-late", {
      entries: [initEntry({ timestamp: "2026-01-01T00:00:30.000Z" })],
    });
    const early = child("w-early", {
      entries: [initEntry({ timestamp: "2026-01-01T00:00:05.000Z" })],
    });
    const taskChild = child("w-task", {
      header: { id: "w-task", parentSession: "parent-1" },
      entries: [initEntry({ parentToolCallId: "call-1" })],
    });
    const children = new Map<string, FakeChild>([
      [join(dir, "w-late.jsonl"), late],
      [join(dir, "w-early.jsonl"), early],
      [join(dir, "w-task.jsonl"), taskChild],
    ]);
    const { sdk } = sdkFor(children);
    const workers = await readOmpWorkers(
      sdk,
      file,
      "parent-1",
      [
        { role: "user", content: "问" },
        { role: "assistant", content: [{ type: "toolCall", id: "e1", name: "eval" }] },
      ],
      new Map(),
    );
    expect(workers.map((w) => w.agentId)).toEqual(["w-early", "w-late"]);
    expect(workers[0]).toMatchObject({
      subagentType: "task",
      actualModel: "child-model-v2",
      status: "unknown",
    });
    expect(taskChild.closed ?? 0).toBeGreaterThanOrEqual(1);
    expect(late.closed).toBe(1);
  });

  it("跳过父会话不符、无 session_init 与同 id 根会话的子日志", async () => {
    const root = await tempDir();
    const file = join(root, "parent.jsonl");
    await writeFile(file, "");
    const dir = join(root, "parent");
    await mkdir(dir);
    for (const name of ["w1.jsonl", "w2.jsonl", "w3.jsonl"]) await writeFile(join(dir, name), "");
    const mk = (header: unknown, entries: unknown[]): FakeChild => ({
      header: header as never,
      entries,
      messages: [],
    });
    const children = new Map<string, FakeChild>([
      [join(dir, "w1.jsonl"), mk({ id: "w1", parentSession: "别的父会话" }, [initEntry()])],
      [join(dir, "w2.jsonl"), mk({ id: "parent-1", parentSession: "parent-1" }, [initEntry()])],
      [join(dir, "w3.jsonl"), mk({ id: "w3", parentSession: "parent-1" }, [{ type: "message" }])],
    ]);
    const { sdk } = sdkFor(children);
    const workers = await readOmpWorkers(
      sdk,
      file,
      "parent-1",
      [{ role: "assistant", content: [{ type: "toolCall", id: "e", name: "eval" }] }],
      new Map(),
    );
    expect(workers).toEqual([]);
  });

  it("prior 行提供创建时间与模型回退，running 转 unknown，team 类型不符时跳过", async () => {
    const root = await tempDir();
    const file = join(root, "parent.jsonl");
    await writeFile(file, "");
    const dir = join(root, "parent");
    await mkdir(dir);
    await writeFile(join(dir, "w1.jsonl"), "");
    await writeFile(join(dir, "w2.jsonl"), "");
    const mk = (): FakeChild => ({
      header: { id: "x", parentSession: "parent-1" },
      entries: [initEntry()],
      messages: [],
    });
    const c1 = mk();
    const c2 = mk();
    const children = new Map<string, FakeChild>([
      [join(dir, "w1.jsonl"), c1],
      [join(dir, "w2.jsonl"), c2],
    ]);
    const { sdk } = sdkFor(children);
    const prior = [
      subagent({ agentId: "w1", createdAt: 42, status: "running", actualModel: "prior-model" }),
      subagent({ agentId: "w2", parentToolCallId: "task-9", createdAt: 1, status: "success" }),
    ];
    const workers = await readOmpWorkers(sdk, file, "parent-1", [], new Map(), prior);
    // w2 的 prior 带 parentToolCallId 不作 worker 先验，且初始化条目无 team 命中需 workPoolYieldItems——
    // init 含该字段故 w2 亦可由日志建立，回退时间用 init 时间；重点在 w1 回退。
    const w1 = workers.find((w) => w.agentId === "w1")!;
    expect(w1).toMatchObject({ createdAt: 42, actualModel: "prior-model", status: "unknown" });
    // team 类型不符：init.agent 与 team.subagentType 不一致则跳过
    const team = new Map([
      [
        "w1",
        {
          ownerId: "o",
          running: false,
          row: {
            agentId: "w1",
            createdAt: 7,
            subagentType: "别的类型",
            status: "unknown" as const,
          },
        },
      ],
    ]);
    const teamWorkers = await readOmpWorkers(sdk, file, "parent-1", [], team as never);
    expect(teamWorkers.find((w) => w.agentId === "w1")).toBeUndefined();
  });

  it("子目录不可达时返回空", async () => {
    const root = await tempDir();
    const file = join(root, "parent.jsonl");
    await writeFile(file, "");
    const { sdk } = sdkFor(new Map());
    const prior = [subagent({ agentId: "w1" })];
    await expect(readOmpWorkers(sdk, file, "parent-1", [], new Map(), prior)).resolves.toEqual([]);
  });
});
