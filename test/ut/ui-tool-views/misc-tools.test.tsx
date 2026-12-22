// @vitest-environment jsdom
import { describe, expect, it } from "bun:test";
import {
  buttonByLabel,
  click,
  expand,
  makeNode,
  makePlatform,
  renderToolNode,
  textOf,
} from "./fixtures.js";

describe("TodoToolCallBlock rendering", () => {
  const todos = [
    { id: "1", content: "调研接口", status: "completed" },
    { id: "2", content: "编写实现", status: "in_progress" },
    { id: "3", content: "跑测试", status: "pending" },
  ];

  it("summary shows active step and progress; expand lists every step with statuses", async () => {
    const { container } = renderToolNode(
      makeNode({
        toolName: "TodoWrite",
        kind: "todo",
        title: "TodoWrite",
        input: { todos },
      }),
    );
    expect(textOf(container)).toContain("待办");
    expect(textOf(container)).toContain("编写实现");
    expect(textOf(container)).toContain("已完成 1/3");
    await expand(container);
    expect(textOf(container)).toContain("调研接口");
    expect(textOf(container)).toContain("跑测试");
    const completedText = [...container.querySelectorAll("span")].find(
      (span) => span.textContent === "调研接口",
    );
    expect(completedText?.classList.contains("line-through")).toBe(true);
  });

  it("output plan takes precedence over input plan in summary", () => {
    const { container } = renderToolNode(
      makeNode({
        toolName: "TodoWrite",
        kind: "todo",
        title: "TodoWrite",
        input: { todos: [{ id: "a", content: "输入里的任务", status: "in_progress" }] },
        output: {
          todos: [
            { id: "b", content: "输出里的当前任务", status: "in_progress" },
            { id: "c", content: "输出里的已完成", status: "completed" },
          ],
        },
      }),
    );
    expect(textOf(container)).toContain("输出里的当前任务");
    expect(textOf(container)).toContain("已完成 1/2");
    expect(textOf(container)).not.toContain("输入里的任务");
  });

  it("failed todo hides progress secondary and shows failure disclosure", async () => {
    const platform = makePlatform();
    const { container } = renderToolNode(
      makeNode({
        toolName: "TodoWrite",
        kind: "todo",
        title: "TodoWrite",
        status: "failed",
        error: "todo write rejected",
        input: { todos },
      }),
      { platform: platform.service },
    );
    expect(textOf(container)).toContain("执行失败");
    expect(textOf(container)).not.toContain("已完成 1/3");
    await click(buttonByLabel(container, "查看失败原因"));
    expect(textOf(container)).toContain("todo write rejected");
  });

  it("all-completed plan summary falls back to last step title", () => {
    const { container } = renderToolNode(
      makeNode({
        toolName: "TodoWrite",
        kind: "todo",
        title: "TodoWrite",
        input: {
          todos: [
            { id: "1", content: "第一步", status: "completed" },
            { id: "2", content: "最后一步", status: "completed" },
          ],
        },
      }),
    );
    expect(textOf(container)).toContain("最后一步");
    expect(textOf(container)).toContain("已完成 2/2");
  });
});

describe("GoalToolCallBlock rendering", () => {
  it("expand shows result payload with status and parsed output", async () => {
    const { container } = renderToolNode(
      makeNode({
        toolName: "GoalRead",
        kind: "goal",
        title: "当前目标",
        output: JSON.stringify({ goal: "上线 v2", progress: 3 }),
      }),
    );
    expect(textOf(container)).toContain("Goal");
    await expand(container);
    expect(textOf(container)).toContain("结果");
    expect(textOf(container)).toContain("上线 v2");
    expect(textOf(container)).toContain('"status": "completed"');
  });

  it("failed goal payload includes error text and failure disclosure copy works", async () => {
    const platform = makePlatform();
    const { container } = renderToolNode(
      makeNode({
        toolName: "GoalUpdate",
        kind: "goal",
        status: "failed",
        error: "goal store unavailable",
        title: "目标",
        output: undefined,
      }),
      { platform: platform.service },
    );
    await expand(container);
    expect(textOf(container)).toContain("goal store unavailable");
    await click(buttonByLabel(container, "查看失败原因"));
    await click(buttonByLabel(container, "复制"));
    expect(platform.clipboard).toContain("goal store unavailable");
  });

  it("distinct thought is included in expanded payload once", async () => {
    const { container } = renderToolNode(
      makeNode({
        toolName: "GoalRead",
        kind: "goal",
        title: "目标",
        output: "main-result",
        thought: "独立思考内容",
      }),
    );
    await expand(container);
    expect(textOf(container)).toContain("独立思考内容");
    expect(textOf(container)).toContain("main-result");
  });
});

describe("SkillToolCallBlock rendering", () => {
  it("shows skill name and args in summary; expand shows name/args/output sections", async () => {
    const { container } = renderToolNode(
      makeNode({
        toolName: "Skill",
        kind: "skill",
        input: { skill: "pdf-extract", args: "--pages 1-3" },
        output: "extracted pdf text",
      }),
    );
    expect(textOf(container)).toContain("pdf-extract");
    expect(textOf(container)).toContain("--pages 1-3");
    await expand(container);
    expect(textOf(container)).toContain("技能");
    expect(textOf(container)).toContain("参数");
    expect(textOf(container)).toContain("extracted pdf text");
  });

  it("completed without output shows no-output placeholder when expanded", async () => {
    const { container } = renderToolNode(
      makeNode({
        toolName: "Skill",
        kind: "skill",
        input: { skill: "noop-skill" },
        output: undefined,
      }),
    );
    await expand(container);
    expect(textOf(container)).toContain("没有输出。");
  });

  it("running skill does not show no-output placeholder", async () => {
    const { container } = renderToolNode(
      makeNode({
        toolName: "Skill",
        kind: "skill",
        status: "in_progress",
        input: { skill: "slow-skill" },
        output: undefined,
      }),
    );
    expect(textOf(container)).toContain("正在运行技能");
    await expand(container);
    expect(textOf(container)).not.toContain("没有输出。");
  });

  it("failed skill surfaces error as detail text and failure disclosure", async () => {
    const { container } = renderToolNode(
      makeNode({
        toolName: "Skill",
        kind: "skill",
        status: "failed",
        error: "skill script exploded",
        input: { skill: "bad-skill" },
        output: undefined,
      }),
    );
    expect(textOf(container)).toContain("执行失败");
    await expand(container);
    expect(textOf(container)).toContain("skill script exploded");
  });

  it("string input skill uses title fallback name", () => {
    const { container } = renderToolNode(
      makeNode({
        toolName: "Skill",
        kind: "skill",
        title: "summarize-skill",
        input: "some args text",
        output: "done",
      }),
    );
    expect(textOf(container)).toContain("summarize-skill");
    expect(textOf(container)).toContain("some args text");
  });
});

describe("WebFetchToolCallBlock rendering", () => {
  it("primary text is the URL (prompt never substitutes it) and card is not expandable", () => {
    const { container } = renderToolNode(
      makeNode({
        toolName: "WebFetch",
        kind: "web-fetch",
        input: { url: "https://example.com/spec", prompt: "summarize the spec" },
        output: "fetched body",
      }),
    );
    expect(textOf(container)).toContain("https://example.com/spec");
    expect(textOf(container)).not.toContain("summarize the spec");
    expect(container.querySelector("[aria-label='展开工具详情']")).toBeNull();
  });

  it("running fetch shows fetching label; failed shows failure disclosure", async () => {
    const running = renderToolNode(
      makeNode({
        toolName: "WebFetch",
        kind: "web-fetch",
        status: "in_progress",
        input: { url: "https://example.com/slow" },
      }),
    );
    expect(textOf(running.container)).toContain("正在抓取");

    const platform = makePlatform();
    const failed = renderToolNode(
      makeNode({
        toolName: "WebFetch",
        kind: "web-fetch",
        status: "failed",
        error: "HTTP 500 from origin",
        input: { url: "https://example.com/broken" },
      }),
      { platform: platform.service },
    );
    expect(textOf(failed.container)).toContain("执行失败");
    await click(buttonByLabel(failed.container, "查看失败原因"));
    expect(textOf(failed.container)).toContain("HTTP 500 from origin");
  });
});

describe("PlanGuidance / SwitchMode rendering", () => {
  it("plan guidance expands markdown response", async () => {
    const { container } = renderToolNode(
      makeNode({
        toolName: "EnterPlanMode",
        title: "EnterPlanMode",
        kind: "",
        output: "## 进入计划模式\n先调研再实现",
      }),
    );
    expect(textOf(container)).toContain("已开启 Plan Mode");
    await expand(container);
    expect(textOf(container)).toContain("进入计划模式");
    expect(textOf(container)).toContain("先调研再实现");
  });

  it("plan guidance failed without markdown shows error output block", async () => {
    const { container } = renderToolNode(
      makeNode({
        toolName: "EnterPlanMode",
        title: "EnterPlanMode",
        kind: "",
        status: "failed",
        error: "cannot enter plan mode",
        input: {},
        output: undefined,
      }),
    );
    await expand(container);
    expect(textOf(container)).toContain("cannot enter plan mode");
  });

  it("switch-mode success renders plan card with file label and copy-to-clipboard", async () => {
    const platform = makePlatform();
    const markdown = "# 实施计划\n第一步：搭建脚手架";
    const { container } = renderToolNode(
      makeNode({
        toolName: "ExitPlanMode",
        kind: "switch-mode",
        input: { plan: markdown, planFilePath: "plans/release.md" },
        output: undefined,
      }),
      { platform: platform.service },
    );
    expect(textOf(container)).toContain("计划");
    expect(textOf(container)).toContain("release.md");
    expect(textOf(container)).toContain("实施计划");
    const copy = buttonByLabel(container, "复制计划");
    await click(copy);
    expect(platform.clipboard).toContain(markdown);
    expect(buttonByLabel(container, "计划已复制")).toBeTruthy();
  });

  it("switch-mode copy failure keeps copy label and writes nothing", async () => {
    const platform = makePlatform();
    platform.failClipboard();
    const { container } = renderToolNode(
      makeNode({
        toolName: "ExitPlanMode",
        kind: "switch-mode",
        input: { plan: "# 计划X\n内容X" },
        output: undefined,
      }),
      { platform: platform.service },
    );
    // handleCopy 的 rejection 分支被吞：等待一拍后断言状态未变
    await click(buttonByLabel(container, "复制计划"));
    expect(platform.clipboard).toEqual([]);
    expect(buttonByLabel(container, "复制计划")).toBeTruthy();
  });

  it("switch-mode failed overrides markdown in input and shows error instead", () => {
    const { container } = renderToolNode(
      makeNode({
        toolName: "ExitPlanMode",
        kind: "switch-mode",
        status: "failed",
        error: "mode switch rejected",
        input: { plan: "# 不应出现的计划\n秘密正文" },
        output: undefined,
      }),
    );
    expect(textOf(container)).toContain("mode switch rejected");
    expect(textOf(container)).not.toContain("秘密正文");
    expect(textOf(container)).not.toContain("复制计划");
  });

  it("switch-mode without markdown falls back to output block", () => {
    const { container } = renderToolNode(
      makeNode({
        toolName: "ExitPlanMode",
        kind: "switch-mode",
        input: {},
        output: "已切换到执行模式的说明",
      }),
    );
    expect(textOf(container)).toContain("已切换到执行模式的说明");
  });
});

describe("AskQuestionToolCallBlock rendering", () => {
  const question = {
    question: "选择数据库？",
    header: "数据库",
    options: [{ label: "Postgres" }, { label: "SQLite" }],
  };

  it("completed with answers: secondary counts questions, expand shows Q&A pairs", async () => {
    const { container } = renderToolNode(
      makeNode({
        toolName: "AskUserQuestion",
        kind: "ask-user-question",
        input: { questions: [question], answers: { "选择数据库？": "Postgres" } },
        output: { answers: { "选择数据库？": "Postgres" } },
      }),
    );
    expect(textOf(container)).toContain("已询问");
    expect(textOf(container)).toContain("1 个问题");
    await expand(container);
    expect(textOf(container)).toContain("选择数据库？");
    expect(textOf(container)).toContain("Postgres");
  });

  it("completed with empty answers is reported as auto-continued", async () => {
    const { container } = renderToolNode(
      makeNode({
        toolName: "AskUserQuestion",
        kind: "ask-user-question",
        input: { questions: [question], answers: {} },
        output: { answers: {} },
      }),
    );
    expect(textOf(container)).toContain("未回答，已自动继续");
    await expand(container);
    expect(textOf(container)).toContain("未回答，已自动继续");
  });

  it("running ask shows asking label and is not expandable", () => {
    const { container } = renderToolNode(
      makeNode({
        toolName: "AskUserQuestion",
        kind: "ask-user-question",
        status: "in_progress",
        input: { questions: [question] },
      }),
    );
    expect(textOf(container)).toContain("正在询问");
    expect(container.querySelector("[aria-label='展开工具详情']")).toBeNull();
  });

  it("no questions at all expands to no-answer text", async () => {
    const { container } = renderToolNode(
      makeNode({
        toolName: "AskUserQuestion",
        kind: "ask-user-question",
        input: { questions: [] },
        output: undefined,
      }),
    );
    await expand(container);
    expect(textOf(container)).toContain("未提供回答");
  });
});

describe("SendMessage / RespondToCoordinator rendering", () => {
  it("send message summary shows target; expand shows target/summary/message fields", async () => {
    const { container } = renderToolNode(
      makeNode({
        toolName: "SendMessage",
        kind: "message",
        input: { to: "worker-1", summary: "同步进度", message: "第一行正文\n第二行正文" },
        output: { status: "success" },
      }),
    );
    expect(textOf(container)).toContain("给");
    expect(textOf(container)).toContain("worker-1");
    expect(textOf(container)).toContain("同步进度");
    await expand(container);
    expect(textOf(container)).toContain("目标子代理");
    expect(textOf(container)).toContain("摘要");
    expect(textOf(container)).toContain("消息");
    expect(textOf(container)).toContain("第二行正文");
  });

  it("send message without summary previews first non-empty message line", () => {
    const { container } = renderToolNode(
      makeNode({
        toolName: "SendMessage",
        kind: "message",
        input: { to: "w2", message: "\n  首行预览\n次行" },
        output: { status: "success" },
      }),
    );
    expect(textOf(container)).toContain("首行预览");
  });

  it("send message failed via output status surfaces output error in failure disclosure", async () => {
    const platform = makePlatform();
    const { container } = renderToolNode(
      makeNode({
        toolName: "SendMessage",
        kind: "message",
        input: { to: "w3", summary: "通知", message: "hi" },
        output: { status: "failed", error: "undeliverable: no such agent" },
      }),
      { platform: platform.service },
    );
    expect(textOf(container)).toContain("执行失败");
    await click(buttonByLabel(container, "查看失败原因"));
    expect(textOf(container)).toContain("undeliverable: no such agent");
  });

  it("send message denied shows denied status without failure disclosure", () => {
    const { container } = renderToolNode(
      makeNode({
        toolName: "SendMessage",
        kind: "message",
        status: "denied",
        input: { to: "w4", summary: "通知", message: "hi" },
      }),
    );
    expect(textOf(container)).toContain("已拒绝");
    expect(textOf(container)).not.toContain("查看失败原因");
  });

  it("respond-to-coordinator success display shows queued status and no toggle", () => {
    const { container } = renderToolNode(
      makeNode({
        toolName: "RespondToCoordinator",
        kind: "message",
        input: { summary: "调研已完成，结论如下" },
        raw: { display: { kind: "respond_to_coordinator", status: "success" } },
      }),
    );
    expect(textOf(container)).toContain("调研已完成，结论如下");
    expect(textOf(container)).toContain("回复已排队");
    expect(container.querySelector("[aria-label='展开工具详情']")).toBeNull();
  });

  it("respond-to-coordinator stop overrides a stale queued acknowledgment", () => {
    const { container } = renderToolNode(
      makeNode({
        toolName: "RespondToCoordinator",
        status: "stopped",
        input: '{"summary":"计划复核完毕"}',
        raw: { display: { kind: "respond_to_coordinator", status: "success" } },
      }),
    );
    expect(textOf(container)).toContain("计划复核完毕");
    expect(textOf(container)).toContain("已停止");
    expect(textOf(container)).not.toContain("回复已排队");
  });

  it("respond-to-coordinator execution failure shows failure disclosure", async () => {
    const { container } = renderToolNode(
      makeNode({
        toolName: "RespondToCoordinator",
        kind: "message",
        status: "failed",
        error: "coordinator unreachable",
        input: { summary: "回复" },
      }),
    );
    expect(textOf(container)).toContain("执行失败");
    await click(buttonByLabel(container, "查看失败原因"));
    expect(textOf(container)).toContain("coordinator unreachable");
  });
});

describe("TaskOutput / TaskStop rendering", () => {
  it("task output success display expands output and shows truncation note", async () => {
    const { container } = renderToolNode(
      makeNode({
        toolName: "TaskOutput",
        kind: "task-control",
        input: { task_id: "bg-123" },
        raw: {
          display: {
            kind: "task_output",
            retrievalStatus: "success",
            taskStatus: "completed",
            output: "task log line one",
            truncated: true,
          },
        },
      }),
    );
    expect(textOf(container)).toContain("bg-123");
    expect(textOf(container)).toContain("已获取");
    await expand(container);
    expect(textOf(container)).toContain("task log line one");
    expect(textOf(container)).toContain("后续内容已省略。");
  });

  it("task output not_ready shows running outcome and no toggle without output", () => {
    const { container } = renderToolNode(
      makeNode({
        toolName: "TaskOutput",
        kind: "task-control",
        input: { task_id: "bg-9" },
        raw: {
          display: { kind: "task_output", retrievalStatus: "not_ready", taskStatus: "running" },
        },
      }),
    );
    expect(textOf(container)).toContain("任务运行中");
    expect(container.querySelector("[aria-label='展开工具详情']")).toBeNull();
  });

  it("task output timeout and task-failed outcomes map to their status words", () => {
    const timeout = renderToolNode(
      makeNode({
        toolName: "TaskOutput",
        kind: "task-control",
        input: { task_id: "bg-t" },
        raw: { display: { kind: "task_output", retrievalStatus: "timeout" } },
      }),
    );
    expect(textOf(timeout.container)).toContain("等待超时");

    const failed = renderToolNode(
      makeNode({
        toolName: "TaskOutput",
        kind: "task-control",
        input: { task_id: "bg-f" },
        raw: { display: { kind: "task_output", retrievalStatus: "success", taskStatus: "failed" } },
      }),
    );
    expect(textOf(failed.container)).toContain("任务失败");
  });

  it("task stop display expands type/description/result fields with truncation note", async () => {
    const { container } = renderToolNode(
      makeNode({
        toolName: "TaskStop",
        kind: "task-control",
        input: { task_id: "t-9" },
        raw: {
          display: {
            kind: "task_stop",
            taskId: "t-9",
            taskType: "local_agent",
            command: "短描述",
            message: "Successfully stopped task: t-9",
            truncated: true,
          },
        },
      }),
    );
    expect(textOf(container)).toContain("t-9");
    await expand(container);
    expect(textOf(container)).toContain("任务类型");
    expect(textOf(container)).toContain("local_agent");
    expect(textOf(container)).toContain("任务描述");
    expect(textOf(container)).toContain("短描述");
    expect(textOf(container)).toContain("Successfully stopped task: t-9");
    expect(textOf(container)).toContain("部分任务详情已截断。");
  });

  it("legacy task stop compacts standard success message (command not duplicated in result)", async () => {
    const { container } = renderToolNode(
      makeNode({
        toolName: "TaskStop",
        kind: "task-control",
        input: { task_id: "shell-1" },
        output: {
          task_id: "shell-1",
          task_type: "shell",
          command: "sleep 5",
          message: "Successfully stopped task: shell-1 (sleep 5)",
        },
      }),
    );
    await expand(container);
    expect(textOf(container)).toContain("命令");
    expect(textOf(container)).toContain("sleep 5");
    expect(textOf(container)).toContain("Successfully stopped task: shell-1");
    expect(textOf(container)).not.toContain("Successfully stopped task: shell-1 (sleep 5)");
  });

  it("task stop execution failure shows error as result and failure disclosure", async () => {
    const platform = makePlatform();
    const { container } = renderToolNode(
      makeNode({
        toolName: "TaskStop",
        kind: "task-control",
        status: "failed",
        error: "stop command timed out",
        input: { task_id: "shell-2" },
        output: { task_id: "shell-2", task_type: "shell", message: "from output" },
      }),
      { platform: platform.service },
    );
    expect(textOf(container)).toContain("执行失败");
    await expand(container);
    expect(textOf(container)).toContain("stop command timed out");
    await click(buttonByLabel(container, "查看失败原因"));
    expect(textOf(container)).toContain("stop command timed out");
    await click(buttonByLabel(container, "复制"));
    expect(platform.clipboard).toContain("stop command timed out");
  });
});

describe("ReadSessionContext rendering", () => {
  it("summary shows query and session id; expand shows query and result", async () => {
    const { container } = renderToolNode(
      makeNode({
        toolName: "ReadSessionContext",
        kind: "session-context",
        input: { query: "上次结论是什么？", sessionId: "sess-42" },
        output: "上下文结论在此处",
      }),
    );
    expect(textOf(container)).toContain("上次结论是什么？");
    expect(textOf(container)).toContain("sess-42");
    await expand(container);
    expect(textOf(container)).toContain("查询");
    expect(textOf(container)).toContain("上下文结论在此处");
  });

  it("completed without result shows no-result placeholder in expanded content", async () => {
    const { container } = renderToolNode(
      makeNode({
        toolName: "ReadSessionContext",
        kind: "session-context",
        input: { query: "查一下" },
        output: undefined,
      }),
    );
    await expand(container);
    expect(textOf(container)).toContain("没有返回上下文。");
  });

  it("failed session-context expand shows error instead of result", async () => {
    const { container } = renderToolNode(
      makeNode({
        toolName: "ReadSessionContext",
        kind: "session-context",
        status: "failed",
        error: "session lookup failed",
        input: { query: "查一下", sessionId: "sess-x" },
        output: "stale result",
      }),
    );
    await expand(container);
    expect(textOf(container)).toContain("session lookup failed");
    expect(textOf(container)).not.toContain("stale result");
  });
});
