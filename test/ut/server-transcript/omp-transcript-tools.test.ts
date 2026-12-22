import { describe, expect, it } from "bun:test";
import type { WireConversationRow } from "@zcode/shared/zcode-protocol-v4";
import {
  appendTool,
  knownAssignments,
  toolResultsByCall,
  type OmpTranscriptMessage,
} from "../../../packages/server/src/production/omp-transcript-tools.js";
import { assignedTaskChildren } from "../../../packages/server/src/production/omp-task-history.js";
import {
  taskFailureReason,
  deliveredTaskErrorLine,
  deliveredTaskFailure,
} from "../../../packages/server/src/production/omp-task-failure.js";

const call = (id: string, name: string, args?: unknown): OmpTranscriptMessage => ({
  role: "assistant",
  content: [{ type: "toolCall", id, name, arguments: args }],
});
const result = (over: Partial<OmpTranscriptMessage> & { toolCallId: string }): OmpTranscriptMessage => ({
  role: "toolResult",
  toolName: "read",
  isError: false,
  ...over,
});

describe("toolResultsByCall", () => {
  it("按 id 与工具名配对结果，名字不符不消费该调用，后续正确结果仍可配对", () => {
    const message = call("c1", "read");
    const block = (message.content as unknown[])[0];
    const wrong = result({ toolCallId: "c1", toolName: "eval", content: "错位" });
    const right = result({ toolCallId: "c1", toolName: "read", content: "正位" });
    const map = toolResultsByCall([message, wrong, right]);
    expect(map.get(block as never)).toBe(right);
  });

  it("结果先于调用出现时被忽略，调用保留无结果状态", () => {
    const message = call("c1", "read");
    const block = (message.content as unknown[])[0];
    const early = result({ toolCallId: "c1", toolName: "read", content: "早到" });
    const map = toolResultsByCall([early, message]);
    expect(map.has(block as never)).toBe(false);
  });

  it("isError 缺失或 synthetic 结果归一为 null 且消费调用", () => {
    const m1 = call("a", "eval");
    const m2 = call("b", "eval");
    const m3 = call("c", "eval");
    const b1 = (m1.content as unknown[])[0];
    const b2 = (m2.content as unknown[])[0];
    const b3 = (m3.content as unknown[])[0];
    const map = toolResultsByCall([
      m1,
      m2,
      m3,
      result({ toolCallId: "a", toolName: "eval", isError: undefined }),
      result({ toolCallId: "b", toolName: "eval", details: { __synthetic: true } }),
      result({ toolCallId: "c", toolName: "eval", cancelled: true, isError: true }),
    ]);
    expect(map.get(b1 as never)).toBeNull();
    expect(map.get(b2 as never)).toBeNull();
    expect(map.get(b3 as never)).toMatchObject({ cancelled: true });
  });

  it("同 id 重复调用时后登记覆盖先登记，先调用不得被结果误配", () => {
    const first = call("dup", "read");
    const second = call("dup", "read");
    const fb = (first.content as unknown[])[0];
    const sb = (second.content as unknown[])[0];
    const hit = result({ toolCallId: "dup", toolName: "read", content: "x" });
    const map = toolResultsByCall([first, second, hit]);
    expect(map.has(fb as never)).toBe(false);
    expect(map.get(sb as never)).toBe(hit);
  });

  it("字符串正文 assistant 与无 toolCallId 的结果被忽略", () => {
    const map = toolResultsByCall([
      { role: "assistant", content: "纯文本" },
      result({ toolName: "read" } as never),
    ]);
    expect(map.size).toBe(0);
  });
});

const toolRow = (over: Record<string, unknown>): WireConversationRow =>
  ({
    kind: "toolCall",
    rowId: 0,
    turnId: "turn-1",
    createdAt: 1,
    createdAtSeq: 0,
    toolCallId: "task-1",
    toolName: "Task",
    inputText: "",
    status: "success",
    ...over,
  }) as WireConversationRow;
const childRow = (over: Record<string, unknown>): WireConversationRow =>
  ({
    kind: "subagent",
    rowId: 1,
    turnId: "turn-1",
    createdAt: 2,
    createdAtSeq: 0,
    parentToolCallId: "task-1",
    agentId: "c1",
    subagentType: "task",
    summaryText: "",
    status: "success",
    ...over,
  }) as WireConversationRow;

describe("knownAssignments", () => {
  it("只收集 Task/vibe_spawn 并按同轮次挂接子行", () => {
    const rows = [
      toolRow({ toolName: "read", toolCallId: "r1" }),
      toolRow({}),
      childRow({}),
      childRow({ agentId: "c2", turnId: "别的轮次" }),
      childRow({ parentToolCallId: "missing", agentId: "c3" }),
    ];
    const map = knownAssignments(rows);
    expect([...map.keys()]).toEqual(["task-1"]);
    expect([...map.get("task-1")!.children.keys()]).toEqual(["c1"]);
  });

  it("同 id 重复分配进入歧义集后不再保留，先于工具出现的子行不挂接", () => {
    const rows = [
      childRow({ agentId: "early" }),
      toolRow({}),
      toolRow({ rowId: 5 }),
      childRow({ agentId: "late" }),
      toolRow({ toolCallId: "v1", toolName: "vibe_spawn" }),
    ];
    const map = knownAssignments(rows);
    expect(map.has("task-1")).toBe(false);
    expect(map.has("v1")).toBe(true);
    expect(knownAssignments(undefined).size).toBe(0);
    expect(knownAssignments([]).size).toBe(0);
  });
});

describe("appendTool 状态推导", () => {
  const base = { turnId: "t", createdAt: 100, createdAtSeq: 0 };
  function run(extra: {
    res?: OmpTranscriptMessage;
    knownStatus?: string;
    liveStatus?: "inputStreaming" | "running";
    name?: string;
  }) {
    const rows: WireConversationRow[] = [];
    const known = extra.knownStatus
      ? knownAssignments([
          toolRow({
            toolCallId: "x1",
            toolName: extra.name === "task" ? "Task" : "read",
            status: extra.knownStatus,
            endedAt: 55,
          }),
        ]).get("x1")
      : undefined;
    // knownAssignments 只收 Task/vibe_spawn；直接构造等价 known 供 read 用例
    const knownArg =
      known ??
      (extra.knownStatus
        ? {
            tool: toolRow({ toolCallId: "x1", status: extra.knownStatus, endedAt: 55 }),
            children: new Map(),
          }
        : undefined);
    appendTool(
      rows,
      base,
      "x1",
      extra.name ?? "read",
      extra.res,
      knownArg as never,
      new Map(),
      { path: "a.txt" },
      { personal: true },
      extra.liveStatus,
    );
    return rows[0]!;
  }

  it("有结果时按 isError/cancelled/__interrupted 推导，endedAt 取结果时间戳", () => {
    expect(
      run({ res: result({ toolCallId: "x1", isError: false, timestamp: 300 }) }),
    ).toMatchObject({ status: "success", endedAt: 300 });
    expect(run({ res: result({ toolCallId: "x1", isError: true }) })).toMatchObject({
      status: "error",
    });
    expect(
      run({ res: result({ toolCallId: "x1", isError: true, cancelled: true }) }),
    ).toMatchObject({ status: "cancelled" });
    expect(
      run({ res: result({ toolCallId: "x1", isError: false, details: { __interrupted: true } }) }),
    ).toMatchObject({ status: "cancelled" });
    // 非法时间戳回退到 known.endedAt
    expect(
      run({
        res: result({ toolCallId: "x1", isError: false, timestamp: -1 }),
        knownStatus: "success",
      }),
    ).toMatchObject({ endedAt: 55 });
  });

  it("无结果时沿用 known 的 success/error，否则 liveStatus，否则 cancelled", () => {
    expect(run({ knownStatus: "success" })).toMatchObject({ status: "success", endedAt: 55 });
    expect(run({ knownStatus: "error" })).toMatchObject({ status: "error" });
    expect(run({ knownStatus: "running" })).toMatchObject({ status: "cancelled" });
    expect(run({ liveStatus: "running" })).toMatchObject({ status: "running" });
    expect(run({ liveStatus: "inputStreaming" })).toMatchObject({ status: "inputStreaming" });
    expect(run({})).toMatchObject({ status: "cancelled" });
  });

  it("inputStreaming 时不下发 input（未完成参数可能含凭据）", () => {
    const row = run({ liveStatus: "inputStreaming" });
    expect(row).not.toHaveProperty("input");
    const done = run({ liveStatus: "running" });
    expect(done).toHaveProperty("input");
  });
});

describe("appendTool 子代理合并", () => {
  const base = { turnId: "t", createdAt: 100, createdAtSeq: 0 };

  it("task 结果子行与 prior 合并：已确认模型只来自 prior，running 归一为 unknown", () => {
    const rows: WireConversationRow[] = [];
    const known = knownAssignments([
      toolRow({}),
      childRow({ status: "running", actualModel: "flash", startedAt: 90 }),
    ]).get("task-1");
    appendTool(
      rows,
      base,
      "task-1",
      "task",
      result({
        toolCallId: "task-1",
        toolName: "task",
        timestamp: 200,
        details: {
          results: [
            { id: "c1", agent: "task", exitCode: 0, output: "新摘要", model: "configured" },
            { id: "c2", agent: "review", exitCode: 1, error: "Model not found: x" },
          ],
        },
      }),
      known,
      new Map(),
      {},
      { personal: true },
    );
    const children = rows.filter((r) => r.kind === "subagent");
    expect(children).toHaveLength(2);
    expect(children[0]).toMatchObject({
      agentId: "c1",
      status: "success",
      summaryText: "新摘要",
      actualModel: "flash",
      startedAt: 90,
      endedAt: 200,
    });
    expect(children[1]).toMatchObject({
      agentId: "c2",
      status: "failed",
      failureReason: "modelUnavailable",
    });
    expect(JSON.stringify(children)).not.toContain("configured");
  });

  it("prior 子行在新结果中缺失时继续保留原状态与摘要", () => {
    const rows: WireConversationRow[] = [];
    const known = knownAssignments([
      toolRow({}),
      childRow({ status: "success", summaryText: "旧摘要", endedAt: 80 }),
    ]).get("task-1");
    appendTool(
      rows,
      base,
      "task-1",
      "task",
      result({ toolCallId: "task-1", toolName: "task", details: {} }),
      known,
      new Map(),
      {},
      { personal: true },
    );
    expect(rows.filter((r) => r.kind === "subagent")).toMatchObject([
      { agentId: "c1", status: "success", summaryText: "旧摘要" },
    ]);
  });

  it("vibe_spawn 成功时从 prior 恢复已登记 worker 并把 running 转 unknown", () => {
    const rows: WireConversationRow[] = [];
    const prior = childRow({
      parentToolCallId: "v1",
      agentId: "w1",
      status: "running",
      turnId: "旧轮次",
    });
    const knownRows = [
      toolRow({ toolCallId: "v1", toolName: "vibe_spawn" }),
      childRow({ parentToolCallId: "v1", agentId: "w1", status: "running" }),
    ];
    void prior;
    appendTool(
      rows,
      base,
      "v1",
      "vibe_spawn",
      result({
        toolCallId: "v1",
        toolName: "vibe_spawn",
        details: { spawned: { id: "w1" } } as never,
        content: "已启动",
      }),
      knownAssignments(knownRows).get("v1"),
      new Map(),
      {},
      { personal: true },
    );
    expect(rows.filter((r) => r.kind === "subagent")).toMatchObject([
      { agentId: "w1", status: "unknown", turnId: "t" },
    ]);
  });

  it("延迟 task 在 backgroundTasks 登记子行下标，已结算子任务登记 null", () => {
    const rows: WireConversationRow[] = [];
    const pending = new Map<string, number | null>();
    appendTool(
      rows,
      base,
      "task-1",
      "task",
      result({
        toolCallId: "task-1",
        toolName: "task",
        details: {
          async: { type: "task", jobId: "c1" },
          progress: [
            { id: "c1", agent: "task", status: "running" },
            { id: "c2", agent: "task", status: "pending" },
          ],
          results: [{ id: "c2", agent: "task", exitCode: 0, output: "成" }],
        },
      }),
      undefined,
      pending,
      {},
      { personal: true },
    );
    // c1 仍在后台：登记为其子行 rowId；c2 已结算：null
    const c1Row = rows.find((r) => r.kind === "subagent" && r.agentId === "c1")!;
    expect(pending.get("c1")).toBe(c1Row.rowId);
    expect(pending.get("c2")).toBeNull();
    expect(rows.filter((r) => r.kind === "subagent").map((r) => r.status)).toEqual([
      "unknown",
      "success",
    ]);
  });
});

describe("assignedTaskChildren", () => {
  it("progress 的 index 决定排序，results 同 id 只认第一次且覆盖进度态", () => {
    const children = assignedTaskChildren({
      progress: [
        { id: "b", agent: "task", status: "running", index: 5 },
        { id: "a", agent: "task", status: "running", index: 1, description: "甲描述" },
        { id: "b", agent: "task", status: "completed", description: "乙完成" },
      ],
      results: [
        { id: "a", agent: "task", exitCode: 0, output: "甲结果" },
        { id: "a", agent: "task", exitCode: 1, error: "不应覆盖" },
        { id: "z", agent: "task", exitCode: 0, output: "末" },
      ],
    });
    expect(children.map((c) => c.id)).toEqual(["a", "b", "z"]);
    expect(children[0]).toMatchObject({ status: "success", summaryText: "甲结果" });
    expect(children[1]).toMatchObject({ status: "success", summaryText: "乙完成" });
  });

  it("无 details 或非法子项得到空数组", () => {
    expect(assignedTaskChildren(undefined)).toEqual([]);
    expect(assignedTaskChildren({ progress: "x", results: [42, { id: 1 }] })).toEqual([]);
  });
});

describe("taskFailureReason / deliveredTaskErrorLine", () => {
  it("识别三类公开失败：名称冲突、输出模式错误、模型不可用（大小写不敏感）", () => {
    expect(
      taskFailureReason("w", 'Agent "w" is already owned by another session generation.'),
    ).toBe("nameConflict");
    expect(taskFailureReason("w", "Error: invalid output schema: 缺字段")).toBe("invalidResult");
    expect(taskFailureReason("w", "Output schema validation failed: x")).toBe("invalidResult");
    expect(taskFailureReason("w", "No available model configured")).toBe("modelUnavailable");
    expect(taskFailureReason("w", "model unavailable: x")).toBe("modelUnavailable");
    expect(
      taskFailureReason("w", "Could not restore model provider/private-model: unavailable"),
    ).toBe("modelUnavailable");
  });

  it("只看第一行且剥离 Error: 前缀，非字符串与未知异常无映射", () => {
    expect(taskFailureReason("w", "普通首行\nModel not found: x")).toBeUndefined();
    expect(taskFailureReason("w", 42)).toBeUndefined();
    expect(taskFailureReason("w", "")).toBeUndefined();
    expect(taskFailureReason("w", "  \nModel not found: x")).toBeUndefined();
  });

  it("deliveredTaskErrorLine 只提取同 id 失败块首行，文本块与字符串一致", () => {
    const content = [
      {
        type: "text",
        text: '<task-result id="a" status="failed">\n<output>\nError: 甲\n堆栈行\n</output>',
      },
      {
        type: "text",
        text: '<task-result id="b" status="failed (exit 2)">\n<output>\nModel not found: 乙\n</output>',
      },
      { type: "image", text: "忽略" },
    ];
    expect(deliveredTaskErrorLine("a", content)).toBe("Error: 甲");
    expect(deliveredTaskErrorLine("b", content)).toBe("Model not found: 乙");
    expect(deliveredTaskErrorLine("c", content)).toBeUndefined();
    expect(deliveredTaskFailure("b", content)).toBe("modelUnavailable");
    expect(deliveredTaskErrorLine("a", "纯文本无块")).toBeUndefined();
    expect(deliveredTaskErrorLine("a", undefined)).toBeUndefined();
  });

  it("deliveredTaskErrorLine 支持 meta、error 与 preview 模板，并优先使用 error 首行", () => {
    const metaAndError = [
      '<task-result id="a" agent="reviewer" status="failed (exit 1)" duration="1ms">',
      '<meta lines="3" size="10B" />',
      "<error>schema_violation: missing required fields: x</error>",
      '<preview full-output="agent://a">',
      "partial output",
      "</preview>",
      "</task-result>",
    ].join("\n");
    expect(deliveredTaskErrorLine("a", metaAndError)).toBe(
      "schema_violation: missing required fields: x",
    );
    expect(deliveredTaskFailure("a", metaAndError)).toBe("invalidResult");

    const previewOnly = [
      '<task-result id="b" agent="reviewer" status="failed (exit 2)">',
      '<meta lines="5" size="1KB" />',
      '<preview full-output="agent://b">',
      "Model not found: z",
      "stack",
      "</preview>",
      "</task-result>",
    ].join("\n");
    expect(deliveredTaskErrorLine("b", previewOnly)).toBe("Model not found: z");
    expect(deliveredTaskFailure("b", previewOnly)).toBe("modelUnavailable");
  });
});
