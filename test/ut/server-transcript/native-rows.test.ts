import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "bun:test";
import type { WireConversationRow } from "@zcode/shared/zcode-protocol-v4";
import {
  isSettledTaskChild,
  NativeRows,
  ompTodoPlan,
  ompToolInput,
  ompToolResultFields,
  ompToolStatus,
  projectTaskChild,
} from "../../../packages/server/src/production/native-rows.js";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("ompToolStatus / isSettledTaskChild", () => {
  it("取消优先于错误，错误优先于成功", () => {
    expect(ompToolStatus(true, true)).toBe("cancelled");
    expect(ompToolStatus(true, false)).toBe("error");
    expect(ompToolStatus(false, true)).toBe("cancelled");
    expect(ompToolStatus()).toBe("success");
    expect(ompToolStatus(false, false)).toBe("success");
  });

  it("只有 success/failed/cancelled 视为子代理终态", () => {
    expect(isSettledTaskChild("success")).toBe(true);
    expect(isSettledTaskChild("failed")).toBe(true);
    expect(isSettledTaskChild("cancelled")).toBe(true);
    expect(isSettledTaskChild("running")).toBe(false);
    expect(isSettledTaskChild("unknown")).toBe(false);
  });
});

describe("ompTodoPlan", () => {
  it("分阶段任务映射状态、保留原始索引、跳过 abandoned", () => {
    const plan = ompTodoPlan(
      [
        {
          tasks: [
            { content: "一", status: "completed" },
            { content: "二", status: "in_progress" },
            { content: 42, status: "abandoned" },
          ],
        },
        { tasks: [{ content: "三", status: "pending" }] },
      ],
      777,
    );
    expect(plan).toEqual({
      items: [
        { id: "0:0", content: "一", status: "completed" },
        { id: "0:1", content: "二", status: "inProgress" },
        { id: "1:0", content: "三", status: "pending" },
      ],
      updatedAt: 777,
    });
  });

  it("空数组得到空计划，非数组与结构错误整表拒绝", () => {
    expect(ompTodoPlan([], 5)).toEqual({ items: [], updatedAt: 5 });
    expect(ompTodoPlan("x")).toBeUndefined();
    expect(ompTodoPlan([{ noTasks: [] }])).toBeUndefined();
    expect(ompTodoPlan([{ tasks: [{ content: "x", status: "blocked" }] }])).toBeUndefined();
    expect(ompTodoPlan([{ tasks: [{ content: 1, status: "pending" }] }])).toBeUndefined();
    expect(ompTodoPlan([null])).toBeUndefined();
  });

  it("上限：最多 64 个阶段、每阶段 128 项、总计 128 项", () => {
    const phases = Array.from({ length: 100 }, (_, p) => ({
      tasks: Array.from({ length: 10 }, (_, t) => ({ content: `p${p}t${t}`, status: "pending" })),
    }));
    const plan = ompTodoPlan(phases, 1)!;
    expect(plan.items).toHaveLength(128);
    expect(plan.items.at(-1)?.id).toBe("12:7");
    const onePhase = ompTodoPlan(
      [{ tasks: Array.from({ length: 200 }, (_, t) => ({ content: `t${t}`, status: "pending" })) }],
      1,
    )!;
    expect(onePhase.items).toHaveLength(128);
    expect(onePhase.items.at(-1)?.id).toBe("0:127");
  });
});

describe("ompToolInput 文件工具", () => {
  it("read/write/edit 相对路径可展示，write 仅成功预览时含正文", () => {
    expect(ompToolInput("read", { path: "src/a.ts" }, { personal: true })).toEqual({
      path: "src/a.ts",
    });
    expect(
      ompToolInput(
        "write",
        { path: "a.txt", content: "正文" },
        { personal: true },
        undefined,
        true,
      ),
    ).toEqual({ path: "a.txt", content: "正文" });
    expect(ompToolInput("write", { path: "a.txt", content: "正文" }, { personal: true })).toEqual({
      path: "a.txt",
    });
  });

  it("无个人权限且无预览根时不投影文件路径；有预览根时绝对路径相对化", () => {
    expect(ompToolInput("read", { path: "src/a.ts" }, {})).toBeUndefined();
    expect(
      ompToolInput("read", { path: resolve("proj/src/a.ts") }, { filePreviewRoot: resolve("proj") }),
    ).toEqual({ path: "src/a.ts" });
  });

  it("路径穿越与绝对路径在个人模式替换为 {path}，非个人模式直接不投影", () => {
    expect(ompToolInput("read", { path: "../outside.txt" }, { personal: true })).toEqual({
      path: "{path}",
    });
    expect(
      ompToolInput("read", { path: "../outside.txt" }, { filePreviewRoot: "C:\\proj" }),
    ).toBeUndefined();
    expect(ompToolInput("read", { path: "/etc/passwd" }, { personal: true })).toEqual({
      path: "{path}",
    });
  });

  it("敏感文件预览被抑制：.env、.git、id_rsa、credentials/secrets 路径", () => {
    const expectedPath: Record<string, string> = {
      ".env": ".env",
      // .local 后缀先被域名脱敏命中为内部地址，但正文仍被敏感路径守卫抑制
      ".env.local": ".{address}",
      ".git/config": ".git/config",
      id_rsa: "id_rsa",
      "keys/db-credentials.txt": "keys/db-credentials.txt",
      "a/secrets-token/x": "a/secrets-token/x",
    };
    for (const [path, shown] of Object.entries(expectedPath)) {
      expect(
        ompToolInput("write", { path, content: "机密正文" }, { personal: true }, undefined, true),
      ).toEqual({ path: shown });
    }
  });

  it("edit 结果的 perFileResults 形成 changes 预览，受 24 文件与字节预算限制", () => {
    const details = {
      perFileResults: [
        { path: "a.txt", oldText: "旧", newText: "新" },
        { path: "b.txt", isError: true, oldText: "x", newText: "y" },
        { path: "", oldText: "x", newText: "y" },
      ],
    };
    expect(ompToolInput("edit", {}, { personal: true }, details, true)).toEqual({
      changes: { "a.txt": { oldText: "旧", newText: "新" } },
    });
    // 无预览时只给路径表
    expect(ompToolInput("edit", {}, { personal: true }, details, false)).toEqual({
      changes: { "a.txt": {} },
    });
    const many = {
      perFileResults: Array.from({ length: 30 }, (_, i) => ({
        path: `f${i}.txt`,
        oldText: "a",
        newText: "b",
      })),
    };
    const out = ompToolInput("edit", {}, { personal: true }, many, false) as {
      changes: Record<string, unknown>;
      truncated?: boolean;
    };
    expect(Object.keys(out.changes)).toHaveLength(24);
    expect(out.truncated).toBe(true);
  });

  it("edit 保留 4096 字符后的差异，脱敏掩盖差异或超预算时只投影路径", () => {
    const prefix = "line\n".repeat(900);
    const perFileResults = [
      { path: "a.txt", oldText: `${prefix}old`, newText: `${prefix}new` },
      { path: "b.txt", oldText: "token=one", newText: "token=two" },
      { path: "c.txt", oldText: "旧".repeat(9000), newText: "新" },
    ];
    expect(ompToolInput("edit", {}, { personal: true }, { perFileResults }, true)).toEqual({
      changes: {
        "a.txt": { oldText: `${prefix}old`, newText: `${prefix}new` },
        "b.txt": {},
        "c.txt": {},
      },
    });
  });

  it("read 目录结果标记 entryType，非个人模式下行外 resolvedPath 不投影", () => {
    expect(
      ompToolInput(
        "read",
        { path: "dir" },
        { personal: true },
        { isDirectory: true, resolvedPath: "C:\\proj\\dir" },
      ),
    ).toEqual({ path: "dir", entryType: "directory" });
    expect(
      ompToolInput(
        "read",
        { path: "dir" },
        { filePreviewRoot: "C:\\proj" },
        { resolvedPath: "C:\\elsewhere\\x" },
      ),
    ).toBeUndefined();
  });

  it("非文件工具走通用字段表：个人 bash 含命令，非个人不含", () => {
    expect(
      ompToolInput("bash", { command: "ls -la", cwd: "/private" }, { personal: true }),
    ).toEqual({
      command: "ls -la",
    });
    expect(ompToolInput("bash", { command: "ls" }, {})).toBeUndefined();
  });
});

describe("ompToolResultFields", () => {
  it("错误状态给出通用失败码与脱敏原因，无原因时用默认提示", () => {
    expect(
      ompToolResultFields("read", "error", { content: "读失败 token=abc123" }, { personal: true }),
    ).toEqual({
      error: { code: "fault.omp.toolFailed", message: "读失败 token={redacted}" },
    });
    expect(ompToolResultFields("read", "error", { content: "" }, { personal: true })).toEqual({
      error: { code: "fault.omp.toolFailed", message: "未提供具体失败原因" },
    });
    // 非个人模式错误不下发原文原因
    expect(ompToolResultFields("read", "error", { content: "内部错误细节" }, {})).toEqual({
      error: { code: "fault.omp.toolFailed", message: "未提供具体失败原因" },
    });
  });

  it("vibe_spawn 启动失败使用专用错误且不下发 SDK 校验正文", () => {
    const fields = ompToolResultFields(
      "vibe_spawn",
      "error",
      { content: "schema 校验失败 {内部参数}" },
      { personal: true },
    );
    expect(fields.error?.code).toBe("fault.omp.subagentStartFailed");
    expect(fields.output).toBeUndefined();
    expect(JSON.stringify(fields)).not.toContain("内部参数");
  });

  it("成功时 todo 计划输出优先，序列化为 todos JSON 并还原 in_progress", () => {
    const plan = ompTodoPlan([{ tasks: [{ content: "干活", status: "in_progress" }] }], 9)!;
    const fields = ompToolResultFields(
      "todo",
      "success",
      { content: "原始文本" },
      { personal: true },
      undefined,
      undefined,
      plan,
    );
    expect(fields.output?.text).toBe(
      JSON.stringify({ todos: [{ id: "0:0", content: "干活", status: "in_progress" }] }),
    );
  });

  it("mcp 工具附服务器与工具名展示（仅白名单字段）", () => {
    const fields = ompToolResultFields(
      "mcp__docs__fetch",
      "running",
      { content: "进行中", details: { serverName: "docs", mcpToolName: "fetch", raw: "内部" } },
      { personal: true },
    );
    expect(fields.display).toEqual({ kind: "mcp_tool", serverName: "docs", toolName: "fetch" });
    expect(JSON.stringify(fields)).not.toContain("内部");
    // 非 mcp 前缀工具不取该元数据
    const plain = ompToolResultFields(
      "read",
      "running",
      { content: "x", details: { serverName: "docs", mcpToolName: "fetch" } },
      { personal: true },
    );
    expect(plain.display).toBeUndefined();
  });

  it("publish_file 成功走发布展示，失败原因只认公开错误集", () => {
    const ok = ompToolResultFields(
      "publish_file",
      "success",
      {
        content: "已发布",
        details: {
          kind: "published_file",
          id: "123e4567-e89b-42d3-a456-426614174000",
          name: "a.txt",
          size: 3,
        },
      },
      { personal: true },
    );
    expect(ok.output?.display).toMatchObject({ kind: "published_file" });
    const image = ompToolResultFields(
      "publish_file",
      "success",
      {
        content: "已发布",
        details: {
          kind: "published_file",
          id: "123e4567-e89b-42d3-a456-426614174000",
          name: "chart.png",
          size: 3,
          mediaType: "image/png",
        },
      },
      { personal: true },
    );
    expect(image.output?.display).toEqual({
      kind: "published_file",
      id: "123e4567-e89b-42d3-a456-426614174000",
      name: "chart.png",
      size: 3,
      mediaType: "image/png",
    });
    const bad = ompToolResultFields(
      "publish_file",
      "error",
      { content: [{ type: "text", text: "文件不存在。" }] },
      { personal: true },
    );
    expect(bad.error?.message).toBe("文件不存在。");
    const unknown = ompToolResultFields(
      "publish_file",
      "error",
      { content: [{ type: "text", text: "含内部路径的失败 /private/x" }] },
      { personal: true },
    );
    expect(unknown.error?.message).toBe("未提供具体失败原因");
  });

  it("后台任务字段透传：task 的 async running 详情", () => {
    const fields = ompToolResultFields(
      "task",
      "success",
      { content: "已派发", details: { async: { type: "task", state: "running", jobId: "job-9" } } },
      { personal: true },
    );
    expect(fields.backgrounded).toBe(true);
    expect(fields.workId).toBe("job-9");
  });

  it("read 成功输出仅在个人或有预览根且路径安全时下发摘录", () => {
    const result = { content: [{ type: "text", text: "文件正文 https://x.example/a" }] };
    expect(
      ompToolResultFields("read", "success", result, { personal: true }, { path: "a.txt" }).output,
    ).toEqual({ text: "文件正文 {address}" });
    expect(
      ompToolResultFields("read", "success", result, {}, { path: "a.txt" }).output,
    ).toBeUndefined();
    expect(
      ompToolResultFields("read", "success", result, { personal: true }, { path: ".env" }).output,
    ).toBeUndefined();
  });
});

describe("ompToolResultFields 的 vibe 与 knowledge 展示", () => {
  it("vibe_wait 只投影 settled 的 id/status、stillRunning 与 timedOut，超限截断", () => {
    const fields = ompToolResultFields(
      "vibe_wait",
      "success",
      {
        content: "等待完成",
        details: {
          wait: {
            settled: [
              { id: "w1", status: "completed", extra: "内部字段" },
              ...Array.from({ length: 40 }, (_, i) => ({ id: `w${i + 2}`, status: "failed" })),
            ],
            stillRunning: ["w9"],
            timedOut: false,
          },
        },
      },
      { personal: true },
    );
    expect(fields.output?.display).toMatchObject({
      kind: "vibe",
      result: {
        op: "wait",
        stillRunning: ["w9"],
        timedOut: false,
      },
    });
    const settled = (fields.output!.display as { result: { settled: unknown[] } }).result.settled;
    expect(settled).toHaveLength(32);
    expect(settled[0]).toEqual({ id: "w1", status: "completed" });
    expect(JSON.stringify(fields)).not.toContain("内部字段");
  });

  it("vibe_wait 的 stillRunning 含非字符串时整卡回落摘录文本", () => {
    const fields = ompToolResultFields(
      "vibe_wait",
      "success",
      {
        content: "仍在运行",
        details: { wait: { settled: [], stillRunning: [{ id: "w1" }], timedOut: true } },
      },
      { personal: true },
    );
    expect(fields.output).toEqual({ text: "仍在运行" });
  });

  it("vibe_list 只投影 id/state/queued，vibe_kill 投影 id 与 cancelledTurn", () => {
    const list = ompToolResultFields(
      "vibe_list",
      "success",
      {
        content: "列表",
        details: { screens: [{ id: "w1", state: "running", queued: 2, prompt: "内部提示词" }] },
      },
      { personal: true },
    );
    expect(list.output?.display).toMatchObject({
      kind: "vibe",
      result: { op: "list", workers: [{ id: "w1", state: "running", queued: 2 }] },
    });
    expect(JSON.stringify(list)).not.toContain("内部提示词");
    const kill = ompToolResultFields(
      "vibe_kill",
      "success",
      { content: "已终止", details: { killed: { id: "w1", cancelledTurn: true } } },
      { personal: true },
    );
    expect(kill.output?.display).toMatchObject({
      kind: "vibe",
      result: { op: "kill", id: "w1", cancelledTurn: true },
    });
  });

  it("vibe_send 显示投递模式与正文（取自启动参数），无 details 时只给摘录", () => {
    const fields = ompToolResultFields(
      "vibe_send",
      "success",
      { content: "已送达", details: { send: { id: "w1", mode: "steered" } } },
      { personal: true },
      undefined,
      "发送的正文",
    );
    expect(fields.output?.display).toMatchObject({
      kind: "vibe",
      result: { op: "send", id: "w1", mode: "steered", message: "发送的正文" },
    });
    expect(fields.output?.text).toBe("已送达");
    const bare = ompToolResultFields(
      "vibe_send",
      "success",
      { content: "已送达" },
      { personal: true },
    );
    expect(bare.output).toEqual({ text: "已送达" });
  });

  it("knowledge search 从结构化结果投影摘录并脱敏，fetch 从 JSON 文本解析", () => {
    const excerpt = {
      library: "lib",
      path: "doc.md",
      line_start: 1,
      line_end: 2,
      text: "含 token=abc123 的行",
      truncated: false,
    };
    const search = ompToolResultFields(
      "mcp__docs_knowledge_search",
      "success",
      {
        content: "原始",
        details: { structuredContent: { status: "ok", matches: [excerpt], next_cursor: "c2" } },
      },
      { personal: true },
    );
    expect(search.output?.display).toMatchObject({
      kind: "knowledge_search",
      status: "ok",
      hasNext: true,
      matches: [
        {
          library: "lib",
          path: "doc.md",
          lineStart: 1,
          lineEnd: 2,
          text: "含 token={redacted} 的行",
        },
      ],
    });
    const fetchPayload = {
      library: "lib",
      path: "doc.md",
      line_start: 3,
      line_end: 4,
      text: "正文",
      truncated: false,
      next_ref: "n1",
      previous_ref: null,
    };
    const fetched = ompToolResultFields(
      "mcp__knowledge_fetch",
      "success",
      { content: [{ type: "text", text: "```json\n" + JSON.stringify(fetchPayload) + "\n```" }] },
      { personal: true },
    );
    expect(fetched.output?.display).toMatchObject({
      kind: "knowledge_fetch",
      hasNext: true,
      hasPrevious: false,
      excerpt: { lineStart: 3, lineEnd: 4, text: "正文" },
    });
    // 非成功状态下 knowledge 不投影展示
    const failed = ompToolResultFields(
      "mcp__docs_knowledge_search",
      "error",
      { content: "查询失败", details: { structuredContent: { status: "ok", matches: [excerpt] } } },
      { personal: true },
    );
    expect(failed.output).toBeUndefined();
    expect(failed.error?.code).toBe("fault.omp.toolFailed");
  });
});

describe("projectTaskChild", () => {
  it("progress 状态映射与摘要/任务文本提取", () => {
    expect(
      projectTaskChild({ id: "c1", agent: "task", status: "started", task: "  做事  " }, false),
    ).toEqual({
      id: "c1",
      subagentType: "task",
      taskText: "做事",
      failureReason: undefined,
      summaryText: undefined,
      status: "running",
    });
    expect(projectTaskChild({ id: "c1", agent: "task", status: "pending" }, false)?.status).toBe(
      "unknown",
    );
    expect(
      projectTaskChild(
        { id: "c1", agent: "task", status: "completed", description: "概述" },
        false,
      ),
    ).toMatchObject({
      status: "success",
      summaryText: "概述",
    });
  });

  it("result 以 exitCode/aborted 结算，失败映射已知失败原因，摘要取 output", () => {
    expect(
      projectTaskChild(
        { id: "c1", agent: "task", exitCode: 0, output: "  做好了 ", assignment: "指派" },
        true,
      ),
    ).toMatchObject({ status: "success", summaryText: "做好了", taskText: "指派" });
    expect(
      projectTaskChild({ id: "c1", agent: "task", exitCode: 2, error: "Model not found: x" }, true),
    ).toMatchObject({
      status: "failed",
      failureReason: "modelUnavailable",
      summaryText: undefined,
    });
    expect(
      projectTaskChild({ id: "c1", agent: "task", aborted: true, exitCode: 0 }, true)?.status,
    ).toBe("cancelled");
    // result 阶段无 exitCode 与 aborted 时不可结算
    expect(projectTaskChild({ id: "c1", agent: "task", output: "x" }, true)).toBeUndefined();
  });

  it("非法 id/agent/状态被拒绝", () => {
    expect(projectTaskChild({ id: "", agent: "task", status: "completed" }, false)).toBeUndefined();
    expect(
      projectTaskChild({ id: "x".repeat(200), agent: "task", status: "completed" }, false),
    ).toBeUndefined();
    expect(projectTaskChild({ id: "c1", agent: 1, status: "completed" }, false)).toBeUndefined();
    expect(projectTaskChild({ id: "c1", agent: "task", status: "weird" }, false)).toBeUndefined();
    expect(projectTaskChild("nope", false)).toBeUndefined();
    expect(
      projectTaskChild({ id: "c/../1", agent: "task", status: "completed" }, false),
    ).toBeDefined();
  });

  it("任务文本仅取 task/assignment 的任务摘要，超长按 2048 截断", () => {
    const child = projectTaskChild(
      { id: "c1", agent: "地".repeat(200), status: "completed", task: "t".repeat(3000) },
      false,
    )!;
    expect(child.subagentType).toHaveLength(128 + "\n…（内容已截断）…".length);
    expect(child.taskText).toBe("t".repeat(2048) + "\n…（内容已截断）…");
  });
});

// ---------- NativeRows 流式投影 ----------

function makeLive(options?: {
  personal?: boolean;
  filePreviewRoot?: string;
  withAppendText?: boolean;
  model?: string;
  now?: number;
}) {
  const rows: WireConversationRow[] = [];
  const calls = { append: 0, upsert: 0, appendText: 0, plans: [] as unknown[] };
  let seq = 0;
  const live = new NativeRows({
    turnId: "turn-1",
    model: options?.model,
    showChatToolDetails: options?.personal ?? true,
    filePreviewRoot: options?.filePreviewRoot,
    base: () => ({ rowId: rows.length, createdAt: options?.now ?? 1000, createdAtSeq: seq++ }),
    append: (row) => {
      calls.append++;
      rows[row.rowId] = row;
    },
    upsert: (row) => {
      calls.upsert++;
      rows[row.rowId] = row;
    },
    ...(options?.withAppendText
      ? {
          appendText: (row: WireConversationRow, delta: string) => {
            calls.appendText++;
            rows[row.rowId] = row;
            void delta;
          },
        }
      : {}),
    setPlan: (plan) => {
      calls.plans.push(plan);
    },
  });
  return { live, rows, calls };
}

const asst = (content: unknown, extra: Record<string, unknown> = {}) => ({
  type: "",
  message: { role: "assistant", content, ...extra },
});

describe("NativeRows 文本流", () => {
  it("增量追加走 appendText 通道，重复增量不重复落行，最终 _end 校正为完整正文", () => {
    const { live, rows, calls } = makeLive({
      withAppendText: true,
      model: "prov/model-x",
      now: 100,
    });
    live.event({ type: "message_start", message: { role: "assistant", responseId: "resp-1" } });
    const upd = (delta: string, contentIndex = 0, type = "text_delta") =>
      live.event({
        type: "message_update",
        assistantMessageEvent: { type, contentIndex, delta },
        message: {
          role: "assistant",
          content: [{ type: type.startsWith("thinking") ? "thinking" : "text", text: delta }],
        },
      });
    upd("你");
    upd("好");
    expect(calls.appendText).toBe(1);
    expect(rows[0]).toMatchObject({
      kind: "assistantText",
      text: "你好",
      state: "streaming",
      model: "prov/model-x",
      assistantResponseId: "resp-1",
    });
    // 再次送相同增量内容已变化故继续追加；空增量不产生调用
    upd("");
    expect(calls.appendText).toBe(1);
    live.event({
      type: "message_update",
      assistantMessageEvent: { type: "text_end", contentIndex: 0, content: "你好，世界" },
      message: { role: "assistant", content: [{ type: "text", text: "你好，世界" }] },
    });
    expect(rows[0]).toMatchObject({ text: "你好，世界", state: "complete" });
  });

  it("无 appendText 增量通道时增量走 upsert", () => {
    const { live, rows, calls } = makeLive();
    live.event(
      asst([]) && {
        type: "message_update",
        assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "a" },
        message: { role: "assistant", content: [{ type: "text" }] },
      },
    );
    live.event({
      type: "message_update",
      assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "b" },
      message: { role: "assistant", content: [{ type: "text" }] },
    });
    expect(calls.append).toBe(1);
    expect(calls.upsert).toBeGreaterThanOrEqual(1);
    expect(rows[0]).toMatchObject({ text: "ab", state: "streaming" });
  });

  it("thinking 增量成为 reasoning 行，redactedThinking 被忽略，非增量事件类型被忽略", () => {
    const { live, rows } = makeLive();
    live.event({
      type: "message_update",
      assistantMessageEvent: { type: "thinking_delta", contentIndex: 0, delta: "思考中" },
      message: { role: "assistant", content: [{ type: "thinking" }] },
    });
    live.event({
      type: "message_update",
      assistantMessageEvent: { type: "thinking_delta", contentIndex: 1, delta: "隐藏" },
      message: { role: "assistant", content: [null, { type: "redactedThinking" }] },
    });
    live.event({
      type: "message_update",
      assistantMessageEvent: { type: "toolCall_delta", contentIndex: 0, delta: "忽略" },
      message: { role: "assistant", content: [{ type: "thinking" }] },
    });
    live.event({
      type: "message_update",
      assistantMessageEvent: { type: "text_delta" },
      message: { role: "assistant", content: [] },
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: "reasoning", text: "思考中", state: "streaming" });
  });

  it("narration thinking 在增量与结束时都归为 assistantText", () => {
    const { live, rows } = makeLive({ model: "p/m" });
    live.event({
      type: "message_update",
      assistantMessageEvent: { type: "thinking_delta", contentIndex: 0, delta: "正在处理" },
      message: { role: "assistant", content: [{ type: "thinking", narration: true }] },
    });
    live.event({
      type: "message_end",
      message: {
        role: "assistant",
        stopReason: "stop",
        content: [
          { type: "thinking", narration: true, thinking: "正在处理。" },
          { type: "text", text: "完成" },
        ],
      },
    });
    expect(rows[0]).toMatchObject({ kind: "assistantText", text: "正在处理。", state: "complete" });
    expect(rows[1]).toMatchObject({ kind: "assistantText", text: "完成", state: "complete" });
  });

  it("message_start 关闭上一块为 interrupted 并计算 reasoning 时长", () => {
    const now = vi.spyOn(Date, "now").mockReturnValue(5000);
    const { live, rows } = makeLive({ now: 1000 });
    live.event({
      type: "message_update",
      assistantMessageEvent: { type: "thinking_delta", contentIndex: 0, delta: "想" },
      message: { role: "assistant", content: [{ type: "thinking" }] },
    });
    now.mockReturnValue(6500);
    live.event({ type: "message_start", message: { role: "assistant" } });
    expect(rows[0]).toMatchObject({ kind: "reasoning", state: "interrupted", durationMs: 5500 });
  });

  it("message_end 按 stopReason 收口：error 时文本 failed、reasoning interrupted；aborted 均 interrupted", () => {
    const a = makeLive({ now: 100 });
    a.live.event({
      type: "message_end",
      message: {
        role: "assistant",
        stopReason: "error",
        content: [
          { type: "text", text: "半截" },
          { type: "thinking", thinking: "想" },
        ],
      },
    });
    expect(a.rows[0]).toMatchObject({ kind: "assistantText", state: "failed" });
    expect(a.rows[1]).toMatchObject({ kind: "reasoning", state: "interrupted" });
    const b = makeLive({ now: 100 });
    b.live.event({
      type: "message_end",
      message: { role: "assistant", stopReason: "aborted", content: [{ type: "text", text: "x" }] },
    });
    expect(b.rows[0]).toMatchObject({ state: "interrupted" });
  });

  it("非 assistant 消息与未知事件不落行；message 上的 model 刷新后续文本行", () => {
    const { live, rows } = makeLive({ model: "p/old" });
    live.event({ type: "message_end", message: { role: "user", content: "hi" } });
    live.event({
      type: "agent_end",
      message: { role: "assistant", content: [{ type: "text", text: "勿" }] },
    });
    live.event({
      type: "message_end",
      message: { role: "assistant", model: "p/new", content: [{ type: "text", text: "文" }] },
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ text: "文", model: "p/new" });
  });
});

describe("NativeRows 工具流", () => {
  it("start 建行、end 结算，状态与输出字段齐全；重复 start 不重建，名称变化被拒", () => {
    vi.spyOn(Date, "now").mockReturnValue(2000);
    const { live, rows, calls } = makeLive();
    live.event({
      type: "tool_execution_start",
      toolCallId: "t1",
      toolName: "eval",
      args: { language: "js", title: "算", code: "1+1" },
    });
    live.event({
      type: "tool_execution_start",
      toolCallId: "t1",
      toolName: "eval",
      args: { language: "js" },
    });
    live.event({ type: "tool_execution_start", toolCallId: "t1", toolName: "read", args: {} });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      kind: "toolCall",
      toolName: "eval",
      status: "running",
      input: { title: "算" },
    });
    live.event({
      type: "tool_execution_end",
      toolCallId: "t1",
      toolName: "eval",
      isError: true,
      result: { content: [{ type: "text", text: "ReferenceError: x" }] },
    });
    expect(rows[0]).toMatchObject({
      status: "error",
      endedAt: 2000,
      error: { code: "fault.omp.toolFailed" },
    });
    expect(calls.append).toBe(1);
  });

  it("无 start 的普通工具 end 被忽略，vibe 工具无 start 也建行并结算", () => {
    const { live, rows } = makeLive();
    live.event({
      type: "tool_execution_end",
      toolCallId: "e1",
      toolName: "eval",
      result: { content: "x" },
    });
    expect(rows).toHaveLength(0);
    live.event({
      type: "tool_execution_end",
      toolCallId: "v1",
      toolName: "vibe_spawn",
      result: { content: "已启动", details: { spawned: { id: "w1" } } },
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      toolName: "vibe_spawn",
      status: "success",
      output: { display: { kind: "vibe", result: { op: "spawn", id: "w1" } } },
    });
  });

  it("缺 toolCallId/toolName 的工具事件不落行", () => {
    const { live, rows } = makeLive();
    live.event({ type: "tool_execution_start", toolName: "eval" });
    live.event({ type: "tool_execution_start", toolCallId: "x" });
    expect(rows).toHaveLength(0);
  });

  it("todo 成功结算计划并回调 setPlan，失败不设计划", () => {
    const { live, rows, calls } = makeLive();
    live.event({ type: "tool_execution_start", toolCallId: "td", toolName: "todo", args: {} });
    live.event({
      type: "tool_execution_end",
      toolCallId: "td",
      toolName: "todo",
      result: {
        content: "ok",
        details: { phases: [{ tasks: [{ content: "甲", status: "pending" }] }] },
      },
    });
    expect(calls.plans).toEqual([
      { items: [{ id: "0:0", content: "甲", status: "pending" }], updatedAt: expect.any(Number) },
    ]);
    expect(rows[0]).toMatchObject({ toolName: "TodoWrite", status: "success" });
    live.event({ type: "tool_execution_start", toolCallId: "td2", toolName: "todo", args: {} });
    live.event({
      type: "tool_execution_end",
      toolCallId: "td2",
      toolName: "todo",
      isError: true,
      result: { content: "坏" },
    });
    expect(calls.plans).toHaveLength(1);
  });

  it("todo_auto_clear 清空计划", () => {
    const { live, calls } = makeLive();
    live.event({ type: "todo_auto_clear" });
    expect(calls.plans).toEqual([null]);
  });

  it("tool_execution_update 仅刷新运行中 wait/eval 且文本变化时", () => {
    const { live, rows, calls } = makeLive({ personal: true });
    live.event({ type: "tool_execution_start", toolCallId: "w", toolName: "wait", args: {} });
    live.event({
      type: "tool_execution_update",
      toolCallId: "w",
      toolName: "wait",
      partialResult: {
        content: "等",
        details: { jobs: [{ id: "j1", status: "running", stage: "第1步" }] },
      },
    });
    const afterFirst = calls.upsert;
    expect(rows.find((r) => r.kind === "toolCall")).toMatchObject({
      output: { text: "j1: running — 第1步" },
    });
    live.event({
      type: "tool_execution_update",
      toolCallId: "w",
      toolName: "wait",
      partialResult: {
        content: "等",
        details: { jobs: [{ id: "j1", status: "running", stage: "第1步" }] },
      },
    });
    expect(calls.upsert).toBe(afterFirst);
    // read 工具的 update 不处理；非个人 eval update 不处理
    const other = makeLive({ personal: false });
    other.live.event({ type: "tool_execution_start", toolCallId: "e", toolName: "eval", args: {} });
    const upserts = other.calls.upsert;
    other.live.event({
      type: "tool_execution_update",
      toolCallId: "e",
      toolName: "eval",
      partialResult: { content: "中间" },
    });
    expect(other.calls.upsert).toBe(upserts);
  });

  it("write 预览在成功时保留、失败时丢弃正文预览", () => {
    const ok = makeLive();
    ok.live.event({
      type: "tool_execution_start",
      toolCallId: "wr",
      toolName: "write",
      args: { path: "a.txt", content: "正文" },
    });
    expect(ok.rows[0]).toMatchObject({ status: "running" });
    ok.live.event({
      type: "tool_execution_end",
      toolCallId: "wr",
      toolName: "write",
      result: { content: "done" },
    });
    expect(ok.rows[0]).toMatchObject({ input: { path: "a.txt", content: "正文" } });
    const bad = makeLive();
    bad.live.event({
      type: "tool_execution_start",
      toolCallId: "wr",
      toolName: "write",
      args: { path: "a.txt", content: "正文" },
    });
    bad.live.event({
      type: "tool_execution_end",
      toolCallId: "wr",
      toolName: "write",
      isError: true,
      result: { content: "失败" },
    });
    expect(bad.rows[0]).toMatchObject({ input: { path: "a.txt" } });
    expect(JSON.stringify(bad.rows[0])).not.toContain("正文");
  });
});

describe("NativeRows 子代理行", () => {
  function liveWithTask() {
    const ctx = makeLive();
    ctx.live.event({
      type: "tool_execution_start",
      toolCallId: "task-1",
      toolName: "task",
      args: {},
    });
    return ctx;
  }

  it("task progress 建子行、results 结算，迟到的低信息 progress 不覆盖已结算结果", () => {
    const { live, rows } = liveWithTask();
    live.event({
      type: "tool_execution_end",
      toolCallId: "task-1",
      toolName: "task",
      result: {
        content: "done",
        details: {
          progress: [{ id: "c1", agent: "task", status: "running", task: "查一下" }],
          results: [{ id: "c1", agent: "task", exitCode: 0, output: "查清了" }],
        },
      },
    });
    const child = rows.find((r) => r.kind === "subagent");
    expect(child).toMatchObject({
      agentId: "c1",
      status: "success",
      summaryText: "查清了",
      taskText: "查一下",
    });
    // 结算后再来 progress 不应改状态（childResults 锁定且终态守卫）
    live.event({
      type: "tool_execution_update",
      toolCallId: "task-1",
      toolName: "task",
      partialResult: { details: { progress: [{ id: "c1", agent: "task", status: "failed" }] } },
    });
    // update 不走 progress（只有 end 的 details 触发），再用 subagent 事件验证守卫
    live.subagent({ parentToolCallId: "task-1", id: "c1", agent: "task", status: "failed" });
    expect(rows.find((r) => r.kind === "subagent")).toMatchObject({ status: "success" });
  });

  it("subagent 总线事件只接受已登记 Task 父调用，未知父调用忽略", () => {
    const { live, rows } = liveWithTask();
    live.subagent({ parentToolCallId: "unknown", id: "c9", agent: "task", status: "running" });
    live.subagent({
      parentToolCallId: "task-1",
      id: "c9",
      agent: "task",
      status: "running",
      task: "跑",
    });
    const children = rows.filter((r) => r.kind === "subagent");
    expect(children).toHaveLength(1);
    expect(children[0]).toMatchObject({ agentId: "c9", status: "running", taskText: "跑" });
  });

  it("pending 子行不因后续 unknown 降级，相同子行不重复落行，失败保留已知原因", () => {
    const { live, rows, calls } = liveWithTask();
    live.subagent({ parentToolCallId: "task-1", id: "c1", agent: "task", status: "running" });
    const after = calls.append + calls.upsert;
    live.subagent({ parentToolCallId: "task-1", id: "c1", agent: "task", status: "running" });
    expect(calls.append + calls.upsert).toBe(after);
    live.subagent({ parentToolCallId: "task-1", id: "c1", agent: "task", status: "pending" });
    expect(rows.find((r) => r.kind === "subagent")).toMatchObject({ status: "running" });
    live.subagent({
      parentToolCallId: "task-1",
      id: "c1",
      agent: "task",
      status: "failed",
      error: 'Agent "c1" is already owned by another session generation.',
    });
    expect(rows.find((r) => r.kind === "subagent")).toMatchObject({
      status: "failed",
      failureReason: "nameConflict",
    });
  });

  it("async-result 失败作业按精确 agentId 回填失败原因，同名他人块不串扰", () => {
    const { live, rows } = liveWithTask();
    live.subagent({ parentToolCallId: "task-1", id: "c1", agent: "task", status: "running" });
    live.subagent({ parentToolCallId: "task-1", id: "c2", agent: "task", status: "running" });
    const block = (id: string, msg: string) =>
      `<task-result id="${id}" agent="task" status="failed (exit 1)">\n<output>\n${msg}\n</output>\n</task-result>`;
    live.event({
      type: "message_end",
      message: {
        role: "custom",
        customType: "async-result",
        content:
          block("c2", "Model not found: z") +
          "\n" +
          block("c1", 'Agent "c1" is already owned by another session generation.'),
        details: { jobs: [{ type: "task", jobId: "c1", agentId: "c1", status: "failed" }] },
      },
    });
    expect(rows.find((r) => r.kind === "subagent" && r.agentId === "c1")).toMatchObject({
      status: "failed",
      failureReason: "nameConflict",
    });
    expect(rows.find((r) => r.kind === "subagent" && r.agentId === "c2")).toMatchObject({
      status: "running",
    });
  });

  it("async-result 取消和未分类失败也收敛子行状态", () => {
    const { live, rows } = liveWithTask();
    live.subagent({ parentToolCallId: "task-1", id: "c1", agent: "task", status: "running" });
    live.subagent({ parentToolCallId: "task-1", id: "c2", agent: "task", status: "running" });
    live.event({
      type: "message_end",
      message: {
        role: "custom",
        customType: "async-result",
        content: "",
        details: {
          jobs: [
            { type: "task", jobId: "c1", agentId: "c1", status: "cancelled" },
            { type: "task", jobId: "c2", agentId: "c2", status: "failed" },
          ],
        },
      },
    });
    expect(rows.find((row) => row.kind === "subagent" && row.agentId === "c1")).toMatchObject({
      status: "cancelled",
    });
    const failed = rows.find((row) => row.kind === "subagent" && row.agentId === "c2");
    expect(failed).toMatchObject({ status: "failed" });
    expect(failed).toMatchObject({ failureReason: undefined });
  });

  it("async-result 对已成功子行与无唯一匹配的作业不改行", () => {
    const { live, rows } = liveWithTask();
    live.event({
      type: "tool_execution_end",
      toolCallId: "task-1",
      toolName: "task",
      result: {
        content: "x",
        details: { results: [{ id: "dup", agent: "task", exitCode: 0, output: "成" }] },
      },
    });
    const before = JSON.stringify(rows);
    live.event({
      type: "message_end",
      message: {
        role: "custom",
        customType: "async-result",
        content: "",
        details: { jobs: [{ type: "task", jobId: "dup", agentId: "dup", status: "failed" }] },
      },
    });
    expect(JSON.stringify(rows)).toBe(before);
  });
});

describe("NativeRows.finish", () => {
  it("无文本块时用 reply 补位，complete 收口文本但不臆测工具/子行终态", () => {
    const { live, rows } = makeLive();
    live.event({ type: "tool_execution_start", toolCallId: "t1", toolName: "eval", args: {} });
    live.finish("complete", "最终回复");
    expect(rows.find((r) => r.kind === "assistantText")).toMatchObject({
      text: "最终回复",
      state: "complete",
    });
    expect(rows.find((r) => r.kind === "toolCall")).toMatchObject({ status: "running" });
  });

  it("已有文本块时 reply 不补位", () => {
    const { live, rows, calls } = makeLive();
    live.event({
      type: "message_end",
      message: { role: "assistant", content: [{ type: "text", text: "真实正文" }] },
    });
    const appends = calls.append;
    live.finish("complete", "不应追加");
    expect(calls.append).toBe(appends);
    expect(rows.filter((r) => r.kind === "assistantText")).toHaveLength(1);
  });

  it("interrupted 把运行中工具取消、子行转 unknown；failed 给工具通用失败错误", () => {
    const a = makeLive();
    a.live.event({
      type: "tool_execution_start",
      toolCallId: "task-1",
      toolName: "task",
      args: {},
    });
    a.live.subagent({ parentToolCallId: "task-1", id: "c1", agent: "task", status: "running" });
    a.live.finish("interrupted");
    expect(a.rows.find((r) => r.kind === "toolCall")).toMatchObject({ status: "cancelled" });
    expect(a.rows.find((r) => r.kind === "subagent")).toMatchObject({ status: "unknown" });
    const b = makeLive();
    b.live.event({ type: "tool_execution_start", toolCallId: "e1", toolName: "eval", args: {} });
    b.live.finish("failed");
    expect(b.rows.find((r) => r.kind === "toolCall")).toMatchObject({
      status: "error",
      error: { code: "fault.omp.executionFailed", message: "未提供具体失败原因" },
    });
  });

  it("finish 后忽略一切事件且重复 finish 不再落行", () => {
    const { live, rows, calls } = makeLive();
    live.finish("complete", "结束");
    const snapshot = JSON.stringify(rows);
    const counts = { ...calls };
    live.event({
      type: "message_end",
      message: { role: "assistant", content: [{ type: "text", text: "迟到" }] },
    });
    live.event({ type: "tool_execution_start", toolCallId: "x", toolName: "eval", args: {} });
    live.subagent({ parentToolCallId: "x", id: "c", agent: "task", status: "running" });
    live.finish("failed", "再次结束");
    expect(JSON.stringify(rows)).toBe(snapshot);
    expect(calls.append).toBe(counts.append);
    expect(calls.upsert).toBe(counts.upsert);
  });
});
describe("NativeRows reasoning 收口", () => {
  it("thinking_end 以完整内容校正并标记 complete 与时长；已 complete 的块再增量仍留在 complete", () => {
    const now = vi.spyOn(Date, "now").mockReturnValue(1000);
    const { live, rows } = makeLive({ now: 1000 });
    live.event({
      type: "message_update",
      assistantMessageEvent: { type: "thinking_delta", contentIndex: 0, delta: "想" },
      message: { role: "assistant", content: [{ type: "thinking" }] },
    });
    now.mockReturnValue(1750);
    live.event({
      type: "message_update",
      assistantMessageEvent: { type: "thinking_end", contentIndex: 0, content: "想清楚" },
      message: { role: "assistant", content: [{ type: "thinking", thinking: "想清楚" }] },
    });
    expect(rows[0]).toMatchObject({
      kind: "reasoning",
      text: "想清楚",
      state: "complete",
      durationMs: 750,
    });
    live.event({
      type: "message_update",
      assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "！" },
      message: { role: "assistant", content: [{ type: "thinking", thinking: "想清楚" }] },
    });
    // 迟到增量不会把已完成块改回 streaming
    expect(rows[0]).toMatchObject({ state: "complete" });
  });

  it("reasoning 收口优先采用原生块 recording 时长，缺失时才回退本地耗时", () => {
    const now = vi.spyOn(Date, "now").mockReturnValue(5000);
    const { live, rows } = makeLive({ now: 1000 });
    live.event({
      type: "message_update",
      assistantMessageEvent: { type: "thinking_delta", contentIndex: 0, delta: "想" },
      message: { role: "assistant", content: [{ type: "thinking" }] },
    });
    live.event({
      type: "message_update",
      assistantMessageEvent: {
        type: "thinking_end",
        contentIndex: 0,
        content: "想",
        partial: { content: [{ type: "thinking", thinking: "想", duration: 1800 }] },
      },
      message: { role: "assistant", content: [{ type: "thinking", thinking: "想" }] },
    });
    expect(rows[0]).toMatchObject({ kind: "reasoning", state: "complete", durationMs: 1800 });

    const second = makeLive({ now: 1000 });
    second.live.event({
      type: "message_update",
      assistantMessageEvent: { type: "thinking_delta", contentIndex: 0, delta: "想" },
      message: { role: "assistant", content: [{ type: "thinking" }] },
    });
    now.mockReturnValue(9000);
    second.live.event({
      type: "message_end",
      message: {
        role: "assistant",
        content: [{ type: "thinking", thinking: "想", duration: 1200 }],
      },
    });
    expect(second.rows[0]).toMatchObject({ state: "complete", durationMs: 1200 });
  });

  it("message_end 完整正文修正已流出文本且相同内容不再重复落行", () => {
    const { live, rows, calls } = makeLive();
    live.event({
      type: "message_update",
      assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "草稿" },
      message: { role: "assistant", content: [{ type: "text" }] },
    });
    live.event({
      type: "message_end",
      message: { role: "assistant", stopReason: "stop", content: [{ type: "text", text: "定稿" }] },
    });
    expect(rows[0]).toMatchObject({ text: "定稿", state: "complete" });
    const upserts = calls.upsert;
    live.event({
      type: "message_end",
      message: { role: "assistant", stopReason: "stop", content: [{ type: "text", text: "定稿" }] },
    });
    expect(calls.upsert).toBe(upserts);
  });
});
