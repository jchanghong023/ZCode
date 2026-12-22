import { describe, expect, it } from "bun:test";
import { projectTranscript } from "../../../packages/server/src/production/omp-transcript.js";
import type { OmpTranscriptMessage } from "../../../packages/server/src/production/omp-transcript-tools.js";

const user = (
  content: OmpTranscriptMessage["content"],
  timestamp?: number,
): OmpTranscriptMessage => ({
  role: "user",
  content,
  ...(timestamp !== undefined ? { timestamp } : {}),
});
const assistant = (message: Partial<OmpTranscriptMessage>): OmpTranscriptMessage => ({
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
    const users = rows.filter((row) => row.kind === "userInput");
    expect(users.map((row) => row.text)).toEqual(["第一问", "第二\n问"]);
    expect(rows.map((r) => r.rowId)).toEqual([0, 1, 2, 3, 4, 5]);
    const turns = rows.filter((r) => r.kind === "turnHeader");
    expect(turns.map((t) => [t.origin, t.state, t.startedAt, t.endedAt])).toEqual([
      ["userInput", "completedSuccess", 10, 20],
      ["userInput", "completedSuccess", 30, 40],
    ]);
    expect(turns[0]!.turnId).not.toBe(turns[1]!.turnId);
    expect(users.map((row) => row.turnId)).toEqual(turns.map((turn) => turn.turnId));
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

  it("从已完成的 todo 工具回执恢复任务计划", () => {
    const { rows } = projectTranscript(
      [
        user("首问", 10),
        assistant({
          content: [{ type: "toolCall", id: "todo-1", name: "todo" }],
          timestamp: 11,
        }),
        {
          role: "toolResult",
          toolCallId: "todo-1",
          toolName: "todo",
          isError: false,
          timestamp: 12,
          details: { phases: [{ tasks: [{ content: "第一步", status: "in_progress" }] }] },
        },
        assistant({ content: "好", stopReason: "stop", timestamp: 13 }),
      ],
      10,
    );
    const tool = rows.find((row) => row.kind === "toolCall");
    expect(tool).toMatchObject({ toolCallId: "todo-1", status: "success", endedAt: 12 });
    expect(JSON.parse(tool?.output?.text ?? "null")).toEqual({
      todos: [{ id: "0:0", content: "第一步", status: "in_progress" }],
    });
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
    const liveMsg: OmpTranscriptMessage = {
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
    const liveMsg: OmpTranscriptMessage = {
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
  const delivery = (timestamp: number): OmpTranscriptMessage => ({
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
  const localCommand: OmpTranscriptMessage = {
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
    const withPrompt: OmpTranscriptMessage = {
      role: "custom",
      customType: "skill-prompt",
      attribution: "user",
      details: { prompt: "技能展开的提问" },
      timestamp: 12,
    };
    const withName: OmpTranscriptMessage = {
      role: "custom",
      customType: "skill-prompt",
      attribution: "user",
      details: { name: "review", args: "范围" },
      timestamp: 13,
    };
    const noDraft: OmpTranscriptMessage = {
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

