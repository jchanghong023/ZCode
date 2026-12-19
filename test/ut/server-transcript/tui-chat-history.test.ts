import { createHash } from "node:crypto";
import { appendFileSync } from "node:fs";
import { mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  compareRecentChats,
  projectTranscript,
  sessionFileWithin,
  TuiChatConflict,
  TuiChatHistory,
  tuiChatFileVersion,
  type OmpTuiMessage,
} from "../../../packages/server/src/production/tui-chat-history.js";
import type { SdkModules } from "../../../packages/server/src/production/omp-sdk.js";

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  vi.restoreAllMocks();
  while (cleanups.length) await cleanups.pop()?.();
});

async function tempDir(prefix = "omp-tui-history-") {
  const dir = await realpath(await mkdtemp(join(tmpdir(), prefix)));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

describe("compareRecentChats", () => {
  it("活动时间优先，创建时间次之，会话 id 字典序兜底", () => {
    const base = { sessionId: "b", createdAt: 10, lastActivityAt: 100 };
    expect(
      compareRecentChats(base, { sessionId: "a", createdAt: 999, lastActivityAt: 50 }),
    ).toBeLessThan(0);
    expect(
      compareRecentChats(base, { sessionId: "a", createdAt: 20, lastActivityAt: 100 }),
    ).toBeGreaterThan(0);
    expect(
      compareRecentChats(base, { sessionId: "a", createdAt: 10, lastActivityAt: 100 }),
    ).toBeGreaterThan(0);
    expect(compareRecentChats(base, { ...base })).toBe(0);
    const sorted = [
      { sessionId: "2", createdAt: 1, lastActivityAt: 5 },
      { sessionId: "1", createdAt: 1, lastActivityAt: 5 },
      { sessionId: "3", createdAt: 9, lastActivityAt: 1 },
    ].sort(compareRecentChats);
    expect(sorted.map((s) => s.sessionId)).toEqual(["1", "2", "3"]);
  });
});

const user = (content: OmpTuiMessage["content"], timestamp?: number): OmpTuiMessage => ({
  role: "user",
  content,
  ...(timestamp !== undefined ? { timestamp } : {}),
});
const assistant = (message: Partial<OmpTuiMessage>): OmpTuiMessage => ({
  role: "assistant",
  ...message,
});

describe("projectTranscript 基本形状", () => {
  it("空消息与只有 assistant 的消息都不产生行，phase 为 interrupted", () => {
    expect(projectTranscript([], 100)).toEqual({ rows: [], phase: "completedInterrupted" });
    const only = projectTranscript([assistant({ content: "无主回复" })], 100);
    expect(only.rows).toEqual([]);
    expect(only.phase).toBe("completedInterrupted");
  });

  it("user 字符串与数组块分别成行，数组仅取 text 块并以换行连接", () => {
    const { rows } = projectTranscript(
      [
        user("第一问", 10),
        assistant({ content: "答一", stopReason: "stop", timestamp: 20 }),
        user(
          [
            { type: "text", text: "第二" },
            { type: "image" },
            { type: "text", text: "问" },
            { type: "thinking", thinking: "勿" },
          ],
          30,
        ),
        assistant({ content: [{ type: "text", text: "答二" }], stopReason: "stop", timestamp: 40 }),
      ],
      0,
    );
    expect(rows.map((r) => r.kind)).toEqual([
      "turnHeader",
      "userInput",
      "assistantText",
      "turnHeader",
      "userInput",
      "assistantText",
    ]);
    expect(rows.filter((r) => r.kind === "userInput").map((r) => r.text)).toEqual([
      "第一问",
      "第二\n问",
    ]);
    expect(rows.map((r) => r.rowId)).toEqual([0, 1, 2, 3, 4, 5]);
    const turns = rows.filter((r) => r.kind === "turnHeader");
    expect(turns.map((t) => [t.turnId, t.origin, t.state, t.startedAt, t.endedAt])).toEqual([
      ["tui-turn-0", "userInput", "completedSuccess", 10, 20],
      ["tui-turn-3", "userInput", "completedSuccess", 30, 40],
    ]);
  });

  it("user 缺失内容得到空文本行；onUserRow 回调收到即将落行下标", () => {
    const seen: Array<[string, number]> = [];
    const { rows } = projectTranscript([{ role: "user" }, assistant({ content: "答" })], 7, {
      onUserRow: (message, index) => seen.push([message.role, index]),
    });
    expect(seen).toEqual([["user", 1]]);
    expect(rows.find((r) => r.kind === "userInput")).toMatchObject({ text: "", createdAt: 7 });
  });

  it("无关角色消息（toolResult/custom 非交付）不产生行也不开启轮次", () => {
    const { rows } = projectTranscript(
      [
        { role: "toolResult", toolCallId: "x", toolName: "read", isError: false },
        { role: "custom", customType: "other", content: "杂" },
        assistant({ content: "无用户轮次" }),
      ],
      1,
    );
    expect(rows).toEqual([]);
  });
});

describe("projectTranscript assistant 内容拼装", () => {
  it("字符串正文直接成行并带模型与响应 id", () => {
    const { rows } = projectTranscript(
      [
        user("问"),
        assistant({
          content: "整段回答",
          model: "prov/m1",
          responseId: "resp-9",
          stopReason: "stop",
        }),
      ],
      3,
    );
    expect(rows.find((r) => r.kind === "assistantText")).toMatchObject({
      text: "整段回答",
      model: "prov/m1",
      assistantResponseId: "resp-9",
      state: "complete",
    });
  });

  it("text 与 narration thinking 合并，中间 thinking 与工具调用打断文本段", () => {
    const { rows } = projectTranscript(
      [
        user("问"),
        assistant({
          stopReason: "toolUse",
          content: [
            { type: "text", text: "先说" },
            { type: "thinking", thinking: "旁白", narration: true },
            { type: "thinking", thinking: "推理", duration: 42 },
            { type: "text", text: "再说" },
            { type: "toolCall", id: "c1", name: "read", arguments: { path: "a.txt" } },
            { type: "text", text: "最后" },
          ],
        }),
        { role: "toolResult", toolCallId: "c1", toolName: "read", isError: false, content: "内容" },
      ],
      1,
    );
    expect(
      rows
        .filter((r) => r.kind === "assistantText" || r.kind === "reasoning")
        .map((r) => [r.kind, r.text]),
    ).toEqual([
      ["assistantText", "先说\n旁白"],
      ["reasoning", "推理"],
      ["assistantText", "再说"],
      ["assistantText", "最后"],
    ]);
    expect(rows.find((r) => r.kind === "reasoning")).toMatchObject({ durationMs: 42 });
  });

  it("空 thinking、空文本与 redactedThinking 不落行", () => {
    const { rows } = projectTranscript(
      [
        user("问"),
        assistant({
          stopReason: "stop",
          content: [
            { type: "thinking", thinking: "" },
            { type: "redactedThinking", thinking: "隐藏" },
            { type: "text", text: "" },
            { type: "text", text: "可见" },
          ],
        }),
      ],
      1,
    );
    expect(rows.filter((r) => r.kind === "assistantText" || r.kind === "reasoning")).toMatchObject([
      { kind: "assistantText", text: "可见" },
    ]);
  });

  it("thinking 的 duration 为 0 时也保留 durationMs", () => {
    const { rows } = projectTranscript(
      [
        user("问"),
        assistant({
          stopReason: "stop",
          content: [{ type: "thinking", thinking: "想", duration: 0 }],
        }),
      ],
      1,
    );
    expect(rows.find((r) => r.kind === "reasoning")).toMatchObject({ durationMs: 0 });
  });

  it("无 id 或无 name 的 toolCall 块被跳过且不打断文本合并", () => {
    const { rows } = projectTranscript(
      [
        user("问"),
        assistant({
          stopReason: "stop",
          content: [
            { type: "text", text: "前" },
            { type: "toolCall", name: "read" },
            { type: "toolCall", id: "x" },
            { type: "text", text: "后" },
          ],
        }),
      ],
      1,
    );
    expect(rows.filter((r) => r.kind === "assistantText")).toMatchObject([{ text: "前\n后" }]);
    expect(rows.some((r) => r.kind === "toolCall")).toBe(false);
  });

  it("完全无 toolResult 消息的调用以 cancelled 恢复，不冒充成功", () => {
    const { rows } = projectTranscript(
      [
        user("问"),
        assistant({
          stopReason: "toolUse",
          content: [{ type: "toolCall", id: "gone", name: "eval", arguments: { code: "1" } }],
        }),
      ],
      1,
    );
    const tool = rows.find((r) => r.kind === "toolCall");
    expect(tool).toMatchObject({ toolCallId: "gone", status: "cancelled" });
    expect(tool?.endedAt).toBeUndefined();
  });
});

describe("projectTranscript 轮次状态与时间", () => {
  const turnState = (stopReason: string) =>
    projectTranscript([user("问", 10), assistant({ content: "答", stopReason, timestamp: 25 })], 0)
      .rows[0];

  it("stop→成功、error→失败、aborted/length/toolUse→中断截断态", () => {
    expect(turnState("stop")).toMatchObject({ state: "completedSuccess", endedAt: 25 });
    expect(turnState("error")).toMatchObject({ state: "failed" });
    expect(turnState("aborted")).toMatchObject({ state: "completedInterrupted" });
    expect(turnState("length")).toMatchObject({ state: "completedInterrupted" });
    expect(turnState("toolUse")).toMatchObject({ state: "completedInterrupted" });
  });

  it("error 时文本行 failed、reasoning 行降为 interrupted；aborted 文本行 interrupted", () => {
    const failed = projectTranscript(
      [
        user("问"),
        assistant({
          stopReason: "error",
          content: [
            { type: "text", text: "错前" },
            { type: "thinking", thinking: "想" },
          ],
        }),
      ],
      1,
    ).rows;
    expect(failed.find((r) => r.kind === "assistantText")).toMatchObject({ state: "failed" });
    expect(failed.find((r) => r.kind === "reasoning")).toMatchObject({ state: "interrupted" });
    const aborted = projectTranscript(
      [user("问"), assistant({ stopReason: "aborted", content: "半截" })],
      1,
    ).rows;
    expect(aborted.find((r) => r.kind === "assistantText")).toMatchObject({ state: "interrupted" });
  });

  it("时间戳缺失或非法时沿用上一时刻，回退的更早时间被轮次开始钳制", () => {
    const { rows } = projectTranscript(
      [
        user("问", 100),
        assistant({ content: "一", stopReason: "stop", timestamp: 150 }),
        assistant({ content: "二", stopReason: "stop", timestamp: -5 }),
        assistant({ content: "三", stopReason: "stop", timestamp: 120 }),
      ],
      1,
    );
    const texts = rows.filter((r) => r.kind === "assistantText");
    expect(texts.map((r) => r.createdAt)).toEqual([150, 150, 120]);
    // endedAt 取最后一条 assistant 的时刻（经开始时刻钳制），不会保留更早的最大值
    expect(rows[0]).toMatchObject({ startedAt: 100, endedAt: 120 });
  });

  it("phase 只认最后一轮：最后一轮成功才 completedSuccess", () => {
    const ok = projectTranscript([user("问"), assistant({ content: "答", stopReason: "stop" })], 1);
    expect(ok.phase).toBe("completedSuccess");
    const bad = projectTranscript(
      [
        user("问"),
        assistant({ content: "答", stopReason: "stop" }),
        user("再问"),
        assistant({ content: "错", stopReason: "error" }),
      ],
      1,
    );
    expect(bad.phase).toBe("completedInterrupted");
  });
});

describe("projectTranscript live 流式", () => {
  it("live 消息追加在历史之后并使轮次 running 且删除 endedAt", () => {
    const liveMsg: OmpTuiMessage = {
      role: "assistant",
      content: [
        { type: "thinking", thinking: "进行中" },
        { type: "text", text: "草稿" },
      ],
    };
    const { rows, phase } = projectTranscript(
      [user("问", 10), assistant({ content: "旧答", stopReason: "stop", timestamp: 20 })],
      1,
      { live: { message: liveMsg } },
    );
    expect(phase).toBe("completedInterrupted");
    const header = rows[0]!;
    expect(header).toMatchObject({ state: "running", startedAt: 10 });
    expect(header).not.toHaveProperty("endedAt");
    expect(rows.find((r) => r.kind === "reasoning")).toMatchObject({
      text: "进行中",
      state: "streaming",
    });
    expect(rows.at(-1)).toMatchObject({ kind: "assistantText", text: "草稿", state: "streaming" });
  });

  it("live pendingToolCalls 使无结果的调用行恢复 running", () => {
    const { rows } = projectTranscript(
      [
        user("问"),
        assistant({
          stopReason: "toolUse",
          content: [{ type: "toolCall", id: "p1", name: "read", arguments: { path: "a" } }],
        }),
      ],
      1,
      { live: { pendingToolCalls: new Set(["p1"]) } },
    );
    expect(rows.find((r) => r.kind === "toolCall")).toMatchObject({
      status: "running",
      toolCallId: "p1",
    });
    expect(rows[0]).toMatchObject({ state: "running" });
    expect(rows[0]).not.toHaveProperty("endedAt");
  });

  it("live 调用本身的 toolCall 为 inputStreaming 且不下发可疑参数预览", () => {
    const liveMsg: OmpTuiMessage = {
      role: "assistant",
      content: [
        { type: "toolCall", id: "s1", name: "bash", arguments: { command: "echo token=secret" } },
      ],
    };
    const { rows } = projectTranscript([user("问")], 1, { live: { message: liveMsg } });
    const tool = rows.find((r) => r.kind === "toolCall");
    expect(tool).toMatchObject({ status: "inputStreaming", toolCallId: "s1" });
    expect(tool).not.toHaveProperty("input");
    expect(JSON.stringify(rows)).not.toContain("secret");
  });

  it("无 live 时 toolUse 收尾轮次保持 completedInterrupted 并保留 endedAt", () => {
    const { rows } = projectTranscript(
      [
        user("问", 5),
        assistant({
          stopReason: "toolUse",
          content: [{ type: "toolCall", id: "t", name: "read" }],
          timestamp: 9,
        }),
      ],
      1,
    );
    expect(rows[0]).toMatchObject({ state: "completedInterrupted", endedAt: 9 });
  });
});

describe("projectTranscript 后台交付轮次", () => {
  const delivery = (timestamp: number): OmpTuiMessage => ({
    role: "custom",
    customType: "async-result",
    timestamp,
    details: { jobs: [{ type: "task", jobId: "ghost", agentId: "ghost", status: "completed" }] },
  });

  it("已收尾轮次后的交付开启独立 backgroundResult 轮次承载后续 assistant", () => {
    const { rows } = projectTranscript(
      [
        user("派任务", 10),
        assistant({
          content: [{ type: "thinking", thinking: "想" }],
          stopReason: "toolUse",
          timestamp: 11,
        }),
        assistant({
          content: [{ type: "text", text: "已派发" }],
          stopReason: "stop",
          timestamp: 12,
        }),
        delivery(50),
        assistant({
          content: [{ type: "text", text: "结果回来了" }],
          stopReason: "stop",
          timestamp: 60,
        }),
      ],
      1,
    );
    const headers = rows.filter((r) => r.kind === "turnHeader");
    expect(headers).toHaveLength(2);
    expect(headers[1]).toMatchObject({
      origin: "backgroundResult",
      createdAt: 50,
      startedAt: 50,
      endedAt: 60,
      state: "completedSuccess",
    });
    expect(rows.find((r) => r.kind === "assistantText" && r.text === "结果回来了")).toMatchObject({
      turnId: headers[1]!.turnId,
    });
  });

  it("交付后跟 user 时交付被丢弃，不生成 backgroundResult 轮次", () => {
    const { rows } = projectTranscript(
      [
        user("一问", 10),
        assistant({ content: "答", stopReason: "stop", timestamp: 11 }),
        delivery(20),
        user("二问", 30),
        assistant({ content: "答二", stopReason: "stop", timestamp: 31 }),
      ],
      1,
    );
    const headers = rows.filter((r) => r.kind === "turnHeader");
    expect(headers).toHaveLength(2);
    expect(headers.every((h) => h.origin === "userInput")).toBe(true);
  });

  it("等待工具回执期间的交付不新开轮次，下一段回复留在原轮次", () => {
    const { rows } = projectTranscript(
      [
        user("派任务", 10),
        assistant({
          stopReason: "toolUse",
          content: [{ type: "toolCall", id: "task-1", name: "task" }],
          timestamp: 11,
        }),
        delivery(30),
        assistant({ content: [{ type: "text", text: "继续" }], stopReason: "stop", timestamp: 40 }),
      ],
      1,
    );
    const headers = rows.filter((r) => r.kind === "turnHeader");
    expect(headers).toHaveLength(1);
    expect(rows.find((r) => r.kind === "assistantText" && r.text === "继续")).toMatchObject({
      turnId: headers[0]!.turnId,
    });
  });
});

describe("projectTranscript workers 注入", () => {
  it("worker 在不晚于其后消息时落入当前轮次，尾部 worker 在历史末尾收口", () => {
    const workers = [
      { agentId: "w-early", subagentType: "task", status: "unknown" as const, createdAt: 15 },
      { agentId: "w-late", subagentType: "task", status: "unknown" as const, createdAt: 999 },
    ];
    const { rows } = projectTranscript(
      [
        user("问", 10),
        assistant({ content: "一", stopReason: "stop", timestamp: 20 }),
        assistant({ content: "二", stopReason: "stop", timestamp: 30 }),
      ],
      1,
      { workers },
    );
    expect(rows.map((r) => r.kind)).toEqual([
      "turnHeader",
      "userInput",
      "subagent",
      "assistantText",
      "assistantText",
      "subagent",
    ]);
    const [early, late] = rows.filter((r) => r.kind === "subagent");
    expect(early).toMatchObject({
      agentId: "w-early",
      startedAt: 15,
      summaryText: "",
      createdAt: 15,
    });
    expect(late).toMatchObject({ agentId: "w-late", startedAt: 999 });
  });

  it("无任何轮次时 worker 不落行", () => {
    const { rows } = projectTranscript([assistant({ content: "无主" })], 1, {
      workers: [{ agentId: "w", subagentType: "task", status: "unknown", createdAt: 1 }],
    });
    expect(rows).toEqual([]);
  });
});

describe("projectTranscript 子对话本地命令与 skill", () => {
  const sessionInfo = [
    "Session: /private/path/session.jsonl",
    "Title: 私有标题",
    "CWD: /private/project",
    "Fast tier: off",
    "Computer use: disabled",
    "内部其他行不应出现",
  ].join("\n");
  const localCommand: OmpTuiMessage = {
    role: "custom",
    customType: "slash-command-output",
    display: true,
    excludeFromContext: true,
    timestamp: 33,
    content: sessionInfo,
  };

  it("子对话中 /session 信息只保留公开模式字段并形成独立控制轮次", () => {
    const { rows } = projectTranscript([user("问", 10), localCommand], 1, {
      childTranscript: true,
    });
    const header = rows.find((r) => r.kind === "turnHeader" && r.executionKind === "controlOnly");
    expect(header).toMatchObject({
      origin: "userInput",
      state: "completedSuccess",
      startedAt: 33,
      endedAt: 33,
    });
    const text = rows
      .filter((r) => r.kind === "assistantText")
      .find((r) => r.state === "complete" && r.text.includes("Fast tier"));
    expect(text?.text).toBe("Fast tier: off\nComputer use: disabled");
    expect(JSON.stringify(rows)).not.toContain("private/path");
    expect(JSON.stringify(rows)).not.toContain("私有标题");
  });

  it("非子对话中同一本地命令不产生控制轮次；公开字段为空时子对话也不落行", () => {
    const main = projectTranscript([user("问"), localCommand], 1);
    expect(
      main.rows.some((r) => r.kind === "turnHeader" && r.executionKind === "controlOnly"),
    ).toBe(false);
    const empty = projectTranscript([user("问"), { ...localCommand, content: "普通输出" }], 1, {
      childTranscript: true,
    });
    expect(empty.rows.filter((r) => r.kind === "assistantText")).toHaveLength(0);
  });

  it("skill-prompt 以 prompt 或 name/args 成为用户行，无可用草稿时整条跳过", () => {
    const withPrompt: OmpTuiMessage = {
      role: "custom",
      customType: "skill-prompt",
      attribution: "user",
      details: { prompt: "技能展开的提问" },
      timestamp: 12,
    };
    const withName: OmpTuiMessage = {
      role: "custom",
      customType: "skill-prompt",
      attribution: "user",
      details: { name: "review", args: "范围" },
      timestamp: 13,
    };
    const noDraft: OmpTuiMessage = {
      role: "custom",
      customType: "skill-prompt",
      attribution: "user",
      details: {},
      timestamp: 14,
    };
    const { rows } = projectTranscript(
      [
        withPrompt,
        assistant({ content: "一", stopReason: "stop", timestamp: 15 }),
        withName,
        noDraft,
        assistant({ content: "二", stopReason: "stop", timestamp: 16 }),
      ],
      1,
    );
    expect(rows.filter((r) => r.kind === "userInput").map((r) => r.text)).toEqual([
      "技能展开的提问",
      "/skill:review 范围",
    ]);
    // 子对话不认 skill 草稿
    const child = projectTranscript([withPrompt], 1, { childTranscript: true });
    expect(child.rows).toEqual([]);
  });
});

describe("sessionFileWithin / tuiChatFileVersion", () => {
  it("根内文件通过，根目录本身与根外文件被拒", async () => {
    const root = await tempDir();
    const inside = join(root, "session.jsonl");
    await writeFile(inside, "x");
    await expect(sessionFileWithin(root, inside)).resolves.toBe(await realpath(inside));
    await expect(sessionFileWithin(root, root)).rejects.toMatchObject({
      message: expect.stringContaining("不在当前会话目录内"),
    });
    const outside = await tempDir("omp-tui-outside-");
    const outsideFile = join(outside, "session.jsonl");
    await writeFile(outsideFile, "x");
    await expect(sessionFileWithin(root, outsideFile)).rejects.toBeTruthy();
  });

  it("目录链接不能把根外的会话伪装成当前历史", async () => {
    const root = await tempDir();
    const outside = await tempDir("omp-tui-linktarget-");
    const target = join(outside, "secret.jsonl");
    await writeFile(target, "x");
    const linkDir = join(root, "linked");
    await symlink(outside, linkDir, "junction");
    await expect(sessionFileWithin(root, join(linkDir, "secret.jsonl"))).rejects.toThrow(
      "OMP 会话不在当前会话目录内。",
    );
  });

  it("版本键随内容与大小变化，modifiedAt 为数值毫秒", async () => {
    const root = await tempDir();
    const file = join(root, "session.jsonl");
    await writeFile(file, "第一行\n");
    const v1 = await tuiChatFileVersion(file);
    expect(v1.key.startsWith("v14:")).toBe(true);
    expect(typeof v1.modifiedAt).toBe("number");
    await writeFile(file, "第一行\n第二行更长\n");
    const v2 = await tuiChatFileVersion(file);
    expect(v2.key).not.toBe(v1.key);
    await expect(tuiChatFileVersion(join(root, "缺失.jsonl"))).rejects.toBeTruthy();
  });
});

describe("TuiChatHistory.list", () => {
  function historyWith(sessions: unknown, root: string) {
    const sdk = {
      getSessionsDir: () => root,
      SessionManager: { listAll: async () => sessions },
    } as unknown as SdkModules;
    return new TuiChatHistory(sdk);
  }
  const info = (over: Record<string, unknown>) => ({
    id: "s1",
    path: "unset",
    cwd: "unset",
    firstMessage: "首问",
    created: new Date(1000),
    modified: new Date(2000),
    ...over,
  });

  it("根目录不存在时为空历史", async () => {
    const root = join(tmpdir(), `omp-missing-root-${Date.now()}`);
    const history = historyWith([], root);
    await expect(history.list(5, 5)).resolves.toEqual([]);
  });

  it("过滤空消息、无消息占位与根外文件，标题折叠空白并截断 120，自定义标题优先", async () => {
    const root = await tempDir("omp-tui-root-");
    const project = await tempDir("omp-tui-proj-");
    const fileA = join(root, "a.jsonl");
    const fileB = join(root, "b.jsonl");
    await writeFile(fileA, "");
    await writeFile(fileB, "");
    const sessions = [
      info({ id: "empty", path: fileA, cwd: project, firstMessage: "   " }),
      info({ id: "placeholder", path: fileA, cwd: project, firstMessage: "(no messages)" }),
      info({
        id: "outside",
        path: join(root, "..", "outside.jsonl"),
        cwd: project,
        firstMessage: "根外",
      }),
      info({
        id: "gone-proj",
        path: fileA,
        cwd: join(project, "不存在子目录"),
        firstMessage: "项目已删",
      }),
      info({
        id: "a",
        path: fileA,
        cwd: project,
        title: "  我的   自定义  标题 ",
        firstMessage: "首问",
        created: new Date(1000),
        modified: new Date(3000),
      }),
      info({
        id: "b",
        path: fileB,
        cwd: project,
        firstMessage: "很长首问" + "字".repeat(200),
        created: new Date(1000),
        modified: new Date(2000),
      }),
    ];
    const history = historyWith(sessions, root);
    const list = await history.list(5, 5);
    expect(list.map((s) => s.nativeId)).toEqual(["a", "b"]);
    expect(list[0]).toMatchObject({
      title: "我的 自定义 标题",
      customTitle: true,
      createdAt: 1000,
      lastActivityAt: 3000,
      directory: project,
    });
    expect(list[1]).toMatchObject({ customTitle: false });
    expect(list[1]!.title).toHaveLength(120);
    expect(list[1]!.file).toBe(await realpath(fileB));
  });

  it("按项目数与每项目会话数截断，onlyDirectory 只保留指定真实目录，同 id 去重", async () => {
    const root = await tempDir("omp-tui-root2-");
    const projA = await tempDir("omp-tui-proja-");
    const projB = await tempDir("omp-tui-projb-");
    const files = ["1", "2", "3", "4"].map((n) => join(root, `${n}.jsonl`));
    for (const f of files) await writeFile(f, "");
    const sessions = [
      info({
        id: "same",
        path: files[0]!,
        cwd: projA,
        modified: new Date(4000),
        created: new Date(0),
      }),
      info({
        id: "same",
        path: files[1]!,
        cwd: projA,
        modified: new Date(3900),
        created: new Date(0),
      }),
      info({
        id: "a2",
        path: files[2]!,
        cwd: projA,
        modified: new Date(3000),
        created: new Date(0),
      }),
      info({
        id: "b1",
        path: files[3]!,
        cwd: projB,
        modified: new Date(2000),
        created: new Date(0),
      }),
    ];
    const history = historyWith(sessions, root);
    expect((await history.list(1, 1)).map((s) => s.nativeId)).toEqual(["same"]);
    expect((await history.list(5, 5)).map((s) => s.nativeId)).toEqual(["same", "a2", "b1"]);
    expect((await history.list(5, 5, projB)).map((s) => s.nativeId)).toEqual(["b1"]);
  });

  it("会话枚举失败向上抛出", async () => {
    const root = await tempDir("omp-tui-root3-");
    const sdk = {
      getSessionsDir: () => root,
      SessionManager: {
        listAll: async () => {
          throw new Error("枚举失败");
        },
      },
    } as unknown as SdkModules;
    await expect(new TuiChatHistory(sdk).list(1, 1)).rejects.toThrow("枚举失败");
  });
});
describe("TuiChatHistory.open", () => {
  interface StubManager {
    header?: Record<string, unknown> | null;
    messages?: OmpTuiMessage[];
    models?: Record<string, string>;
    thinkingLevel?: string;
    configuredThinkingLevel?: string;
    branch?: unknown[];
    ownedElsewhere?: boolean;
    sessionName?: string;
    cwd?: string;
    onHeader?: () => void;
    closeError?: Error;
  }
  function managerStub(over: StubManager = {}) {
    const close = vi.fn(async () => {
      if (over.closeError) throw over.closeError;
    });
    const manager = {
      getHeader: () => {
        over.onHeader?.();
        return over.header ?? { id: "native-1", cwd: over.cwd };
      },
      getBranchView: () => over.branch ?? [],
      getCwd: () => over.cwd ?? "",
      getSessionName: () => over.sessionName,
      buildSessionContext: () => ({
        messages: over.messages,
        models: over.models ?? {},
        thinkingLevel: over.thinkingLevel,
        configuredThinkingLevel: over.configuredThinkingLevel,
      }),
      getUsageStatistics: () => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }),
      isOwnedElsewhere: () => over.ownedElsewhere ?? false,
      close,
    };
    return { manager, close };
  }
  async function openFixture(over: StubManager & { openError?: Error } = {}) {
    const root = await tempDir("omp-tui-open-root-");
    const project = await tempDir("omp-tui-open-proj-");
    const file = join(root, "session.jsonl");
    await writeFile(file, "原生日志\n");
    const { messages: overMessages, ...restOver } = over;
    const { manager, close } = managerStub({
      cwd: project,
      messages: overMessages ?? [
        { role: "user", content: "你好", timestamp: 10 },
        {
          role: "assistant",
          content: [{ type: "text", text: "答复" }],
          stopReason: "stop",
          timestamp: 20,
        },
      ],
      ...restOver,
    });
    const open = vi.fn(async () => {
      if (over.openError) throw over.openError;
      return manager;
    });
    const sdk = {
      getSessionsDir: () => root,
      SessionManager: { open },
    } as unknown as SdkModules;
    const history = new TuiChatHistory(sdk);
    const version = (await tuiChatFileVersion(file)).key;
    return { root, project, file, history, open, manager, close, version };
  }
  const webIdFor = (root: string, id: string) =>
    "tui-" + createHash("sha256").update(root).update("\0").update(id).digest("hex");

  it("只读且版本未变时直接返回 undefined，不打开会话", async () => {
    const f = await openFixture();
    await expect(
      f.history.open(
        { file: f.file, nativeId: "native-1", version: f.version },
        f.project,
        "任意",
        false,
      ),
    ).resolves.toBeUndefined();
    expect(f.open).not.toHaveBeenCalled();
  });

  it("只读版本变化时返回快照并关闭 manager，打开选项为只读模式", async () => {
    const f = await openFixture({ models: { default: "prov/model-x" }, thinkingLevel: "high" });
    const opened = await f.history.open(
      { file: f.file, nativeId: "native-1", version: "v14:旧版本" },
      f.project,
      "任意",
      false,
    );
    expect(f.open).toHaveBeenCalledWith(await realpath(f.file), undefined, undefined, {
      readOnly: true,
      throwIfMissing: true,
      runtimeOwnership: false,
      suppressBreadcrumb: true,
    });
    expect(opened?.manager).toBeUndefined();
    expect(f.close).toHaveBeenCalledTimes(1);
    expect(opened?.snapshot).toMatchObject({
      source: { file: await realpath(f.file), nativeId: "native-1", version: f.version },
      title: "你好",
      customTitle: false,
      selection: { providerId: "prov", modelId: "model-x", options: { reasoningLevel: "high" } },
      teamEnabled: false,
      usage: {
        cumulative: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
      },
    });
    expect(opened?.snapshot?.rows.map((r) => r.kind)).toEqual([
      "turnHeader",
      "userInput",
      "assistantText",
    ]);
    expect(opened?.snapshot?.lastActivityAt).toBeGreaterThan(0);
  });

  it("无 nativeId 时按根目录哈希的 webId 校验表头身份", async () => {
    const f = await openFixture();
    const source = { file: f.file, version: "v14:旧版本" };
    await expect(
      f.history.open(source, f.project, webIdFor(f.history.root, "native-1"), false),
    ).resolves.toBeTruthy();
    const g = await openFixture();
    await expect(
      g.history.open({ file: g.file, version: "v14:旧版本" }, g.project, "tui-错误", false),
    ).rejects.toThrow("OMP 会话已变更");
    expect(g.close).toHaveBeenCalledTimes(1);
  });

  it("写模式即使版本不变也打开且不关闭 manager，返回的 manager 归调用方", async () => {
    const f = await openFixture();
    const opened = await f.history.open(
      { file: f.file, nativeId: "native-1", version: f.version },
      f.project,
      "任意",
      true,
    );
    expect(opened?.manager).toBe(f.manager);
    expect(opened?.snapshot).toBeUndefined();
    expect(f.close).not.toHaveBeenCalled();
    expect(f.open).toHaveBeenCalledWith(
      expect.anything(),
      undefined,
      undefined,
      expect.objectContaining({ readOnly: false, runtimeOwnership: true }),
    );
  });

  it("写模式被其他进程占用时抛 TuiChatConflict(busy) 并关闭 manager", async () => {
    const f = await openFixture({ ownedElsewhere: true });
    await expect(
      f.history.open(
        { file: f.file, nativeId: "native-1", version: "v14:旧" },
        f.project,
        "任意",
        true,
      ),
    ).rejects.toMatchObject({ message: TuiChatConflict.busyMessage, publicMessage: true });
    expect(f.close).toHaveBeenCalledTimes(1);
  });

  it("校验后文件被改动时抛版本冲突", async () => {
    const root = await tempDir("omp-tui-open-race-");
    const project = await tempDir("omp-tui-open-raceproj-");
    const file = join(root, "session.jsonl");
    await writeFile(file, "初始内容\n");
    const { manager } = managerStub({
      cwd: project,
      messages: [{ role: "user", content: "问" }],
      onHeader: () => appendFileSync(file, "校验期间追加的日志\n"),
    });
    const sdk = {
      getSessionsDir: () => root,
      SessionManager: { open: async () => manager },
    } as unknown as SdkModules;
    const history = new TuiChatHistory(sdk);
    await expect(
      history.open({ file, nativeId: "native-1", version: "v14:旧" }, project, "任意", false),
    ).rejects.toThrow("OMP 会话刚刚更新");
  });

  it("只读空转录抛没有可读取历史", async () => {
    const f = await openFixture({ messages: [] });
    await expect(
      f.history.open(
        { file: f.file, nativeId: "native-1", version: "v14:旧版本" },
        f.project,
        "任意",
        false,
      ),
    ).rejects.toThrow("OMP 会话没有可读取的对话历史。");
    expect(f.close).toHaveBeenCalledTimes(1);
  });

  it("写模式打开时 SDK 报 another live omp owner 转为 busy 冲突，只读不转换", async () => {
    const busy = new Error("another live omp process owns this session");
    const w = await openFixture({ openError: busy });
    await expect(
      w.history.open(
        { file: w.file, nativeId: "native-1", version: w.version },
        w.project,
        "任意",
        true,
      ),
    ).rejects.toMatchObject({ message: TuiChatConflict.busyMessage });
    const r = await openFixture({ openError: busy });
    await expect(
      r.history.open(
        { file: r.file, nativeId: "native-1", version: "v14:旧" },
        r.project,
        "任意",
        false,
      ),
    ).rejects.toBe(busy);
  });

  it("根外文件直接拒绝且不打开会话", async () => {
    const f = await openFixture();
    const outside = await tempDir("omp-tui-open-outside-");
    const outsideFile = join(outside, "外部.jsonl");
    await writeFile(outsideFile, "日志\n");
    await expect(
      f.history.open({ file: outsideFile, nativeId: "native-1" }, f.project, "任意", false),
    ).rejects.toThrow("不在当前会话目录内");
    expect(f.open).not.toHaveBeenCalled();
  });

  it("快照收录 todo 计划、团队标记、自定义标题与配置思考等级", async () => {
    const f = await openFixture({
      sessionName: "  我的   会话 ",
      models: { default: "prov/m" },
      thinkingLevel: "low",
      configuredThinkingLevel: "max",
      branch: [
        { id: "entry-team", type: "mode_change", mode: "vibe", data: { workModeId: "team" } },
      ],
      messages: [
        { role: "user", content: "首问", timestamp: 10 },
        {
          role: "assistant",
          content: [{ type: "toolCall", id: "todo-1", name: "todo" }],
          timestamp: 11,
        },
        {
          role: "toolResult",
          toolCallId: "todo-1",
          toolName: "todo",
          isError: false,
          timestamp: 12,
          details: { phases: [{ tasks: [{ content: "第一步", status: "in_progress" }] }] },
        },
        {
          role: "assistant",
          content: [{ type: "text", text: "好" }],
          stopReason: "stop",
          timestamp: 13,
        },
      ],
    });
    const opened = await f.history.open(
      { file: f.file, nativeId: "native-1", version: "v14:旧版本" },
      f.project,
      "任意",
      false,
    );
    expect(opened?.snapshot).toMatchObject({
      title: "我的 会话",
      customTitle: true,
      teamEnabled: true,
      teamEntryId: "entry-team",
      selection: { providerId: "prov", modelId: "m", options: { reasoningLevel: "max" } },
      plan: { items: [{ id: "0:0", content: "第一步", status: "inProgress" }], updatedAt: 12 },
    });
  });

  it("manager 关闭失败时关闭错误上抛", async () => {
    const closeError = new Error("关闭失败");
    const f = await openFixture({ closeError });
    await expect(
      f.history.open(
        { file: f.file, nativeId: "native-1", version: "v14:旧版本" },
        f.project,
        "任意",
        false,
      ),
    ).rejects.toBe(closeError);
  });
});
