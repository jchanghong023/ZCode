// @vitest-environment jsdom
import { describe, expect, it, vi } from "bun:test";
import {
  buttonByLabel,
  click,
  expand,
  makeNode,
  makePlatform,
  renderToolNode,
  textOf,
  toggleButton,
} from "../ui-tool-views/fixtures.js";

const expandSelector = "[aria-label='展开工具详情']";
const failureSelector = "[aria-label='查看失败原因']";

describe("message delivery transcript", () => {
  it("has no empty detail panel on the sending frame and unfolds a later message without inventing target or summary", async () => {
    const node = makeNode({ toolName: "SendMessage", status: "in_progress", input: "{" });
    const { container, update } = renderToolNode(node);
    expect(textOf(container)).toMatch(/正在发送消息.*SendMessage/);
    expect(container.querySelector(expandSelector)).toBeNull();
    const message = "\n 第一行要点\n第二行全文";
    update({ ...node, toolCall: { ...node.toolCall, input: { summary: " ", message } } });
    expect(toggleButton(container).textContent).toContain("第一行要点");
    expect(textOf(container)).not.toContain("第二行全文");
    await expand(container);
    expect([...container.querySelectorAll("dd")].map((field) => field.textContent)).toEqual([
      message,
    ]);
    expect(textOf(container)).not.toMatch(/目标子代理|摘要/);
  });

  it.each([
    [{ error: "目标已经离线", message: "送达失败" }, "目标已经离线"],
    [{ message: "目标不接收消息" }, "目标不接收消息"],
  ] as const)(
    "surfaces the projected delivery reason even when the call is completed (%j)",
    async (display, reason) => {
      const platform = makePlatform();
      const { container } = renderToolNode(
        makeNode({
          toolName: "SendMessage",
          input: { to: "worker-3" },
          raw: { display: { kind: "local_agent_message", status: "failed", ...display } },
        }),
        { platform: platform.service },
      );
      await expand(container);
      expect([...container.querySelectorAll("dd")].map((field) => field.textContent)).toEqual([
        "worker-3",
      ]);
      await click(buttonByLabel(container, "查看失败原因"));
      await click(buttonByLabel(container, "复制"));
      expect(platform.clipboard).toEqual([reason]);
    },
  );

  it("copies historical plain-text failure when the message inputs were not retained", async () => {
    const platform = makePlatform();
    const { container } = renderToolNode(
      makeNode({
        toolName: "SendMessage",
        title: "交接通知",
        status: "failed",
        input: "[]",
        raw: { result: { content: "Recipient no longer accepts messages" } },
        output: " ",
      }),
      { platform: platform.service },
    );
    expect(textOf(container)).toContain("交接通知");
    expect(container.querySelector(expandSelector)).toBeNull();
    await click(buttonByLabel(container, "查看失败原因"));
    await click(buttonByLabel(container, "复制"));
    expect(platform.clipboard).toEqual(["Recipient no longer accepts messages"]);
  });

  it("prioritizes a stopped call over a stale failed delivery, retaining only recorded summary details", async () => {
    const { container } = renderToolNode(
      makeNode({
        toolName: "SendMessage",
        status: "stopped",
        input: JSON.stringify({ summary: "同步验收进度" }),
        raw: { display: { kind: "local_agent_message", status: "failed", error: "目标离线" } },
      }),
    );
    expect(textOf(container)).toContain("已停止");
    expect(container.querySelector(failureSelector)).toBeNull();
    await expand(container);
    expect([...container.querySelectorAll("dd")].map((field) => field.textContent)).toEqual([
      "同步验收进度",
    ]);
    expect(textOf(container)).not.toContain("目标离线");
  });

  it("uses the message's own id when replacing a partial message from its snapshot", async () => {
    const node = makeNode({
      toolName: "SendMessage",
      input: { to: "reviewer", message: "第一行" },
      snapshotRefs: [
        {
          field: "input",
          refId: "message-input",
          hash: "revision-a",
          fullBytes: 2048,
          previewBytes: 64,
        },
      ],
    });
    const load = vi.fn<(id: string) => void>();
    const { container, update } = renderToolNode(node, { onLoadFullToolCallFields: load });
    await expand(container);
    await click(buttonByLabel(container, "加载完整工具数据"));
    expect(load.mock.calls).toEqual([[node.toolCall.toolId]]);
    update({
      ...node,
      toolCall: {
        ...node.toolCall,
        input: { to: "reviewer", message: "第一行\n恢复的消息" },
        snapshotRefs: [],
      },
    });
    expect([...container.querySelectorAll("dd")].map((field) => field.textContent)).toEqual([
      "reviewer",
      "第一行\n恢复的消息",
    ]);
  });
});

describe("session context transcript", () => {
  it("reads a direct string query while running and renders recovered markdown after empty preview data", async () => {
    const node = makeNode({
      toolName: "ReadSessionContext",
      status: "in_progress",
      input: "上次复核的门槛是什么？",
    });
    const { container, update } = renderToolNode(node);
    expect(toggleButton(container).textContent).toMatch(/正在读取上下文.*上次复核的门槛是什么/);
    await expand(container);
    update({
      ...node,
      toolCall: {
        ...node.toolCall,
        status: "completed",
        output: { rawOutput: { content: [null, " "] }, content: [] },
        raw: { output: { content: [false, { text: "**保留回滚门槛**" }] } },
      },
    });
    expect(container.querySelector("strong")?.textContent).toBe("保留回滚门槛");
    expect(textOf(container)).toContain("false");
    expect(textOf(container)).not.toContain("没有返回上下文。");
  });

  it("recovers the query and session identifier from old input/output field names", async () => {
    const { container } = renderToolNode(
      makeNode({
        toolName: "ReadSessionContext",
        input: { query: " " },
        output: { query: " " },
        raw: {
          input: { session_id: "session-old" },
          output: { prompt: "保留了哪些决议？", result: "只保留验收决议" },
        },
      }),
    );
    expect(toggleButton(container).textContent).toMatch(/保留了哪些决议？.*session-old/);
    await expand(container);
    expect(textOf(container)).toContain("只保留验收决议");
    expect(textOf(container)).not.toContain("session-old");
    await click(toggleButton(container, true));
    expect(toggleButton(container).textContent).toContain("session-old");
    expect(textOf(container)).not.toContain("只保留验收决议");
  });

  it("shows result content without a query section for blank archived queries", async () => {
    const { container } = renderToolNode(
      makeNode({
        toolName: "ReadSessionContext",
        title: "查阅历史",
        input: " \n ",
        output: { content: [" ", null] },
        raw: { output: { content: "归档中的验收记录" } },
      }),
    );
    expect(toggleButton(container).textContent).toContain("查阅历史");
    await expand(container);
    expect(textOf(container)).toContain("归档中的验收记录");
    expect([...container.querySelectorAll("h4")].map((heading) => heading.textContent)).toEqual([
      "结果",
    ]);
  });

  it("uses a generic title and result placeholder if an archived response contains only metadata", async () => {
    const { container } = renderToolNode(
      makeNode({
        toolName: "ReadSessionContext",
        output: { source: "archived", rawOutput: [null] },
      }),
    );
    expect(toggleButton(container).textContent).toContain("读取会话上下文");
    await expand(container);
    expect(textOf(container)).toContain("没有返回上下文。");
    expect(textOf(container)).not.toContain("archived");
  });
});

describe("task output transcript", () => {
  it.each([
    [" Killed ", "任务已停止"],
    ["pending", "任务运行中"],
    ["paused", "paused"],
  ] as const)(
    "shows lifecycle outcome %s ahead of a successful retrieval and expands the logs",
    async (taskStatus, outcome) => {
      const { container } = renderToolNode(
        makeNode({
          toolName: "TaskOutput",
          input: '{"task_id":"job-log"}',
          raw: {
            display: {
              kind: "task_output",
              retrievalStatus: "success",
              taskStatus,
              output: "observed task log",
            },
          },
        }),
      );
      expect(toggleButton(container).textContent).toContain("job-log");
      expect(toggleButton(container).textContent).toContain(outcome);
      expect(textOf(container)).not.toContain("已获取");
      await expand(container);
      expect(container.querySelector("pre")?.textContent).toBe("observed task log");
      expect(textOf(container)).not.toContain("后续内容已省略。");
    },
  );

  it("shows fetching before result metadata arrives, not a false successful retrieval", () => {
    const { container } = renderToolNode(
      makeNode({
        toolName: "TaskOutput",
        status: "in_progress",
        title: "索引任务日志",
        input: '{"task_id":" "}',
      }),
    );
    expect(textOf(container)).toMatch(/正在获取任务输出.*索引任务日志/);
    expect(textOf(container)).not.toContain("已获取");
    expect(container.querySelector(expandSelector)).toBeNull();
  });

  it("does not promote unprojected historical stdout to confirmed task output", () => {
    const { container } = renderToolNode(
      makeNode({ toolName: "TaskOutput", input: "null", output: "previous stdout" }),
    );
    expect(textOf(container)).toContain("TaskOutput");
    expect(textOf(container)).not.toMatch(/previous stdout|已获取/);
    expect(container.querySelector(expandSelector)).toBeNull();
  });

  it.each([
    ["failed", "执行失败"],
    ["stopped", "已停止"],
  ] as const)(
    "prioritizes the %s retrieval call over stale successful task metadata",
    async (status, label) => {
      const platform = makePlatform();
      const { container } = renderToolNode(
        makeNode({
          toolName: "TaskOutput",
          status,
          input: { task_id: "job-index" },
          error: "无法读取日志文件",
          raw: {
            display: {
              kind: "task_output",
              retrievalStatus: "success",
              taskStatus: "completed",
              output: "last complete line",
            },
          },
        }),
        { platform: platform.service },
      );
      expect(toggleButton(container).textContent).toContain(label);
      expect(textOf(container)).not.toContain("已获取");
      await expand(container);
      expect(container.querySelector("pre")?.textContent).toBe("last complete line");
      if (status === "failed") {
        await click(buttonByLabel(container, "查看失败原因"));
        await click(buttonByLabel(container, "复制"));
        expect(platform.clipboard).toEqual(["无法读取日志文件"]);
      } else {
        expect(container.querySelector(failureSelector)).toBeNull();
      }
    },
  );
});

describe("task stop transcript", () => {
  it("keeps the explanation in a custom historical stop message instead of trimming it as standard success", async () => {
    const command = "printf ready";
    const message = `Successfully stopped task: job-12 (${command}) after its pending write finished`;
    const { container } = renderToolNode(
      makeNode({
        toolName: "TaskStop",
        output: {
          task_id: "job-12",
          task_type: "shell",
          command,
          message,
        },
      }),
    );
    await expand(container);
    expect([...container.querySelectorAll("dd")].map((field) => field.textContent)).toEqual([
      "shell",
      command,
      message,
    ]);
  });

  it("does not offer empty stop details until an outcome is received", async () => {
    const node = makeNode({
      toolName: "TaskStop",
      status: "in_progress",
      input: "[]",
      title: "停止索引",
    });
    const { container, update } = renderToolNode(node);
    expect(textOf(container)).toMatch(/正在停止任务.*停止索引/);
    expect(container.querySelector(expandSelector)).toBeNull();
    update({
      ...node,
      toolCall: {
        ...node.toolCall,
        status: "completed",
        raw: { output: '{"task_id":"job-4","message":"任务已从等待队列移除"}' },
      },
    });
    expect(toggleButton(container).textContent).toContain("job-4");
    await expand(container);
    expect([...container.querySelectorAll("dd")].map((field) => field.textContent)).toEqual([
      "任务已从等待队列移除",
    ]);
    expect(textOf(container)).not.toMatch(/任务类型|命令|正在停止任务/);
  });

  it.each([
    ["denied", "已拒绝"],
    ["stopped", "已停止"],
  ] as const)(
    "preserves the tool's outcome when %s and no separate error was recorded",
    async (status, label) => {
      const { container } = renderToolNode(
        makeNode({
          toolName: "TaskStop",
          status,
          input: { shell_id: "job-3" },
          output: '{"message":"任务仍在清理队列中"}',
        }),
      );
      expect(toggleButton(container).textContent).toContain("job-3");
      expect(toggleButton(container).textContent).toContain(label);
      await expand(container);
      expect([...container.querySelectorAll("dd")].map((field) => field.textContent)).toEqual([
        "任务仍在清理队列中",
      ]);
      expect(container.querySelector(failureSelector)).toBeNull();
    },
  );

  it("shows task metadata without inventing a result and can load its full snapshot", async () => {
    const node = makeNode({
      toolName: "TaskStop",
      output: { task_type: "shell" },
      snapshotRefs: [
        {
          field: "output",
          refId: "stop-output",
          hash: "revision-a",
          fullBytes: 2048,
          previewBytes: 64,
        },
      ],
    });
    const load = vi.fn<(id: string) => void>();
    const { container, update } = renderToolNode(node, { onLoadFullToolCallFields: load });
    expect(toggleButton(container).textContent).toContain("TaskStop");
    await expand(container);
    expect([...container.querySelectorAll("dt")].map((field) => field.textContent)).toEqual([
      "任务类型",
    ]);
    await click(buttonByLabel(container, "加载完整工具数据"));
    expect(load.mock.calls).toEqual([[node.toolCall.toolId]]);
    update({
      ...node,
      toolCall: {
        ...node.toolCall,
        output: { task_type: "shell", task_id: "job-92", message: "已清理后台任务" },
        snapshotRefs: [],
      },
    });
    expect(toggleButton(container, true).textContent).toContain("job-92");
    expect([...container.querySelectorAll("dd")].map((field) => field.textContent)).toEqual([
      "shell",
      "已清理后台任务",
    ]);
  });
});
