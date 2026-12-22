import { describe, expect, it } from "bun:test";
import {
  ompBackgroundWork,
  ompBashOutput,
  ompFailureExcerpt,
  ompGeneralInput,
  ompGeneralOutput,
  ompToolText,
  ompToolTextExcerpt,
} from "../../../packages/server/src/production/omp-tool-excerpts.js";

const clipped = "\n…（内容已截断）…";

describe("ompToolText 脱敏", () => {
  it("非字符串返回 undefined，空字符串原样", () => {
    for (const value of [undefined, null, 42, true, {}, [], ["x"]]) {
      expect(ompToolText(value)).toBeUndefined();
    }
    expect(ompToolText("")).toBe("");
    expect(ompToolText("普通文本")).toBe("普通文本");
  });

  it("清除控制字符与 VT 转义序列", () => {
    expect(ompToolText("a\u0001b\u007fc")).toBe("abc");
    expect(ompToolText("\u001b[31mred\u001b[0m")).toBe("red");
    // 制表与换行保留
    expect(ompToolText("a\tb\nc")).toBe("a\tb\nc");
  });

  it("私钥块整体替换，未闭合的块也吞到结尾", () => {
    const key = "-----BEGIN RSA PRIVATE KEY-----\nMIIsecret\n-----END RSA PRIVATE KEY-----";
    expect(ompToolText(`前 ${key} 后`)).toBe("前 {redacted} 后");
    expect(ompToolText(`前 -----BEGIN OPENSSH PRIVATE KEY-----\nabc`)).toBe("前 {redacted}");
  });

  it("URL、内网地址、IPv4/IPv6、路径、邮箱分别替换为占位符", () => {
    expect(ompToolText("见 https://user:pw@example.com:8080/a?x=1")).toBe("见 {address}");
    expect(ompToolText("host 10.0.0.8:3000 与 db.internal")).toBe("host {address} 与 {address}");
    expect(ompToolText("addr [2001:db8::1]:443")).toBe("addr {address}");
    expect(ompToolText("open /etc/private/secret.txt 与 C:\\Users\\me\\file.txt")).toBe(
      "open {path} 与 {path}",
    );
    expect(ompToolText("mail worker@corp.example done")).toBe("mail {email} done");
  });

  it("Cookie/Authorization 行与凭据赋值被脱敏", () => {
    expect(ompToolText("Authorization: Bearer abc.def.ghi\nnext")).toBe(
      "Authorization: {redacted}\nnext",
    );
    expect(ompToolText("Set-Cookie: sid=xyz; Path=/")).toBe("Set-Cookie: {redacted}");
    expect(ompToolText('api_key = "sk-live-123456"')).toBe("api_key = {redacted}");
    expect(ompToolText("password=hunter2,next")).toBe("password={redacted},next");
    expect(ompToolText("token: abc")).toBe("token: {redacted}");
  });

  it("命令行凭据参数与 Bearer/Basic 前缀被脱敏", () => {
    expect(ompToolText("cmd --api-key SECRET1 --token=SECRET2 -H SECRET3")).not.toContain("SECRET");
    expect(ompToolText("Authorization Bearer abc123")).toBe("Authorization {redacted}");
    expect(ompToolText("Basic dXNlcjpwYXNz")).toBe("{redacted}");
  });

  it("已知密钥形态被替换为 {redacted}", () => {
    expect(ompToolText("k sk-1234567890abcdefghij")).toBe("k {redacted}");
    expect(ompToolText("ghp_1234567890abcdefghij")).toBe("{redacted}");
    expect(ompToolText("AKIAIOSFODNN7EXAMPLE")).toBe("{redacted}");
    expect(ompToolText("eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.signaturepart")).toBe("{redacted}");
  });
});

describe("ompToolText 截断", () => {
  it("超长单行截断到上限并追加标记，原凭据若跨界先脱敏后截断", () => {
    const text = "a".repeat(5000);
    expect(ompToolText(text)).toBe("a".repeat(4096) + clipped);
    const withSecret = "a".repeat(4090) + " token=supersecretvalue";
    const out = ompToolText(withSecret)!;
    expect(out).not.toContain("supersecretvalue");
    expect(out.endsWith(clipped)).toBe(true);
  });

  it("自定义上限生效，恰好等于上限不截断", () => {
    expect(ompToolText("a".repeat(10), 10)).toBe("a".repeat(10));
    expect(ompToolText("a".repeat(11), 10)).toBe("a".repeat(10) + clipped);
  });

  it("超 scan 时优先在最后一个完整行边界截断", () => {
    const long = "x".repeat(9000) + "\n尾巴行" + "y".repeat(2000);
    const out = ompToolText(long, 100)!;
    // scan=4196，首段无换行早于 max 处，故直接截到 100
    expect(out).toBe("x".repeat(100) + clipped);
    const multiline = "行内容\n".repeat(2000) + "z".repeat(9000);
    const out2 = ompToolText(multiline, 100)!;
    expect(out2.endsWith(clipped)).toBe(true);
    expect(out2.length).toBeLessThanOrEqual(100 + clipped.length);
    expect(out2).not.toContain("z");
  });

  it("截断点落在高代理字符上时不留下孤代理", () => {
    const text = "a".repeat(9) + "🚀" + "b".repeat(100);
    const out = ompToolText(text, 10)!;
    expect(out).toBe("a".repeat(9) + clipped);
  });
});

describe("ompToolTextExcerpt 内容块拼接", () => {
  it("字符串直接成文，非文本块忽略，文本块以换行连接", () => {
    expect(ompToolTextExcerpt("hello")).toEqual({ text: "hello" });
    expect(
      ompToolTextExcerpt([
        { type: "text", text: "一" },
        { type: "image", data: "x" },
        { type: "text", text: "二" },
        "裸字符串",
        { type: "text" },
      ]),
    ).toEqual({ text: "一\n二" });
  });

  it("空数组得到空文本，无文本块或非数组标量得到 undefined", () => {
    expect(ompToolTextExcerpt([])).toEqual({ text: "" });
    expect(ompToolTextExcerpt([{ type: "image" }])).toBeUndefined();
    expect(ompToolTextExcerpt(42)).toBeUndefined();
    expect(ompToolTextExcerpt(undefined)).toBeUndefined();
    expect(ompToolTextExcerpt(null)).toBeUndefined();
  });

  it("超过 128 个块时只保留前 128 块并追加截断标记", () => {
    const blocks = Array.from({ length: 200 }, (_, i) => ({ type: "text", text: `b${i}` }));
    const out = ompToolTextExcerpt(blocks)!;
    expect(out.text).toContain("b127");
    expect(out.text).not.toContain("b128");
    expect(out.text!.endsWith("…（内容已截断）…")).toBe(true);
  });
});

describe("ompBashOutput", () => {
  it("空内容为空文本，无内容为 undefined", () => {
    expect(ompBashOutput("")).toEqual({ text: "" });
    expect(ompBashOutput([])).toEqual({ text: "" });
    expect(ompBashOutput(undefined)).toBeUndefined();
    expect(ompBashOutput([{ type: "image" }])).toBeUndefined();
  });

  it("短输出脱敏后原样展示且标记未截断", () => {
    expect(ompBashOutput("token=abc123 https://internal.example/x")).toEqual({
      text: "",
      display: {
        kind: "bash_output",
        output: "token={redacted} {address}",
        truncated: false,
      },
    });
  });
});

describe("ompGeneralInput 字段白名单", () => {
  it("非对象参数无投影", () => {
    expect(ompGeneralInput("read", null, true)).toBeUndefined();
    expect(ompGeneralInput("read", "x", true)).toBeUndefined();
    expect(ompGeneralInput("read", {}, true)).toBeUndefined();
  });

  it("eval：个人模式含 code，非个人只保留标题等摘要字段并清除内部字段", () => {
    const args = {
      language: "js",
      title: "计算",
      code: "print(1)",
      timeout: 30,
      reset: true,
      env: { SECRET: "x" },
      cwd: "/private/dir",
    };
    expect(ompGeneralInput("eval", args, true)).toEqual({
      language: "js",
      title: "计算",
      code: "print(1)",
      timeout: 30,
      reset: true,
    });
    expect(ompGeneralInput("eval", args, false)).toEqual({
      language: "js",
      title: "计算",
      timeout: 30,
      reset: true,
    });
  });

  it("bash 与 publish_file 仅个人模式投影", () => {
    expect(ompGeneralInput("bash", { command: "ls", description: "列表", extra: 1 }, true)).toEqual(
      {
        command: "ls",
        description: "列表",
      },
    );
    expect(ompGeneralInput("bash", { command: "ls" }, false)).toBeUndefined();
    expect(ompGeneralInput("publish_file", { path: "a.txt", other: 1 }, true)).toEqual({
      path: "a.txt",
    });
    expect(ompGeneralInput("publish_file", { path: "a.txt" }, false)).toBeUndefined();
  });

  it("wait 永不投影，vibe_send 只留 session 不留正文", () => {
    expect(ompGeneralInput("wait", { timeout: 1 }, true)).toBeUndefined();
    expect(ompGeneralInput("vibe_send", { session: "s1", message: "内部正文" }, true)).toEqual({
      session: "s1",
    });
    expect(ompGeneralInput("vibe_kill", { session: "s1", force: true }, true)).toEqual({
      session: "s1",
    });
    expect(
      ompGeneralInput("vibe_spawn", { cli: "omp", name: "n", prompt: "p", cwd: "/x" }, true),
    ).toEqual({
      cli: "omp",
      name: "n",
      prompt: "p",
    });
  });

  it("task 批量参数：每项白名单、组级 context、上限 16 且超限标记 truncated", () => {
    const tasks = Array.from({ length: 20 }, (_, i) => ({
      name: `t${i}`,
      task: "做事",
      agent: "task",
      model: "m",
      secret: "drop",
    }));
    const out = ompGeneralInput("task", { tasks, context: "背景", ignored: 1 }, true) as {
      tasks: unknown[];
      truncated?: boolean;
      context?: string;
    };
    expect(out.tasks).toHaveLength(16);
    expect(out.truncated).toBe(true);
    expect(out.context).toBe("背景");
    expect(JSON.stringify(out)).not.toContain("drop");
    // tasks 非数组时退回单任务字段
    expect(ompGeneralInput("task", { name: "n", task: "t", agent: "a" }, true)).toEqual({
      name: "n",
      task: "t",
      agent: "a",
    });
    // tasks 全非法且无 context 时无投影
    expect(ompGeneralInput("task", { tasks: [42, null] }, true)).toBeUndefined();
  });

  it("openspec 保留动作类标量字段", () => {
    expect(
      ompGeneralInput(
        "openspec",
        { action: "list", kind: "changes", overview: true, strict: false, preview: "", junk: 1 },
        true,
      ),
    ).toEqual({ action: "list", kind: "changes", overview: true, strict: false, preview: "" });
  });

  it("搜索类工具用各自字段表，未知工具用默认摘要字段", () => {
    expect(
      ompGeneralInput("grep", { pattern: "p", path: "x", case: false, skip: 2, other: "y" }, true),
    ).toEqual({
      pattern: "p",
      path: "x",
      case: false,
      skip: 2,
    });
    expect(
      ompGeneralInput("web_search", { query: "q", queries: ["a", 1, "b"], debug: true }, true),
    ).toEqual({
      query: "q",
      queries: ["a", "b"],
    });
    expect(
      ompGeneralInput("something_new", { title: "t", query: "q", body: "secret-body" }, true),
    ).toEqual({
      title: "t",
      query: "q",
    });
    // 构造器名也不能通过原型命中字段表
    expect(ompGeneralInput("constructor", { title: "t" }, true)).toEqual({ title: "t" });
  });

  it("字段值规则：字符串截断、非有限数丢弃、数组截到 16 并标记", () => {
    const out = ompGeneralInput(
      "vibe_wait",
      { sessions: Array.from({ length: 18 }, (_, i) => `s${i}`), timeout: Number.NaN },
      true,
    ) as { sessions: string[]; timeout?: number };
    expect(out.sessions).toHaveLength(17);
    expect(out.sessions.at(-1)).toBe("…（内容已截断）…");
    expect(out.timeout).toBeUndefined();
    const longTitle = ompGeneralInput("read", { title: "t".repeat(600) }, true) as {
      title: string;
    };
    expect(longTitle.title.length).toBe(512 + clipped.length);
  });
});

describe("ompGeneralOutput", () => {
  it("非个人模式不下发原始输出，但空输出与 eval 无输出仍归一为空文本", () => {
    expect(ompGeneralOutput("read", "私有正文", undefined, false)).toBeUndefined();
    expect(ompGeneralOutput("read", "", undefined, false)).toEqual({ text: "" });
    expect(ompGeneralOutput("eval", "(no output)", undefined, false)).toEqual({ text: "" });
    expect(ompGeneralOutput("eval", "  (no output)  ", undefined, true)).toEqual({ text: "" });
  });

  it("个人模式下普通工具输出脱敏成文，数组块拼接", () => {
    expect(
      ompGeneralOutput(
        "read",
        [
          { type: "text", text: "行一" },
          { type: "text", text: "行二 https://x.example/a" },
        ],
        undefined,
        true,
      ),
    ).toEqual({
      text: "行一\n行二 {address}",
    });
  });

  it("bash 个人模式走 bash_output 展示，非个人模式无输出", () => {
    expect(ompGeneralOutput("bash", "ls 结果", undefined, false)).toBeUndefined();
    expect(ompGeneralOutput("bash", "ls 结果", undefined, true)).toEqual({
      text: "",
      display: { kind: "bash_output", output: "ls 结果", truncated: false },
    });
  });

  it("wait 从 details.jobs 生成状态行：运行显示阶段、失败显示原因、上限 24", () => {
    const details = {
      jobs: [
        { id: "a", status: "running", stage: "编译中" },
        { agentUrlId: "b", status: "failed", errorText: "崩溃" },
        { id: "c", status: "completed" },
        { id: "d", status: "mystery" },
        { status: "completed" },
      ],
    };
    expect(ompGeneralOutput("wait", "原始正文", details, true)).toEqual({
      text: "a: running — 编译中\nb: failed — 崩溃\nc: completed",
    });
    const many = {
      jobs: Array.from({ length: 30 }, (_, i) => ({ id: `j${i}`, status: "completed" })),
    };
    const out = ompGeneralOutput("wait", "", many, false)!;
    expect(out.text!.split("\n")).toHaveLength(25);
    expect(out.text).toContain("…（内容已截断）…");
    // 无有效 job 时回落到普通输出规则
    expect(ompGeneralOutput("wait", "正文", { jobs: "bad" }, true)).toEqual({ text: "正文" });
  });
});

describe("ompBackgroundWork", () => {
  it("仅 task/bash/eval 且 async 状态运行时标记后台，后台 id 需原样可展示", () => {
    expect(
      ompBackgroundWork("task", { async: { type: "task", state: "running", jobId: "job-1" } }),
    ).toEqual({
      backgrounded: true,
      workId: "job-1",
    });
    expect(
      ompBackgroundWork("task", { async: { type: "bash", state: "running", jobId: "j" } }),
    ).toBeUndefined();
    expect(
      ompBackgroundWork("task", { async: { type: "task", state: "done", jobId: "j" } }),
    ).toBeUndefined();
    expect(
      ompBackgroundWork("read", { async: { type: "read", state: "running", jobId: "j" } }),
    ).toBeUndefined();
    expect(ompBackgroundWork("eval", { async: { type: "eval", state: "running" } })).toEqual({
      backgrounded: true,
    });
    const longId = "j".repeat(200);
    expect(
      ompBackgroundWork("bash", { async: { type: "bash", state: "running", jobId: longId } }),
    ).toEqual({
      backgrounded: true,
    });
    expect(ompBackgroundWork("bash", null)).toBeUndefined();
  });
});

describe("ompFailureExcerpt", () => {
  it("只保留诊断首段，后续参数回显与堆栈不下发", () => {
    const content = [
      {
        type: "text",
        text: 'Error: 参数不合法\nReceived arguments: {"secret":"v"}\n at somewhere',
      },
    ];
    expect(ompFailureExcerpt(content)).toBe("Error: 参数不合法");
    expect(ompFailureExcerpt("失败原因\nTraceback (most recent call last):\n  File x")).toBe(
      "失败原因",
    );
    expect(ompFailureExcerpt("主因\nArguments: {...}")).toBe("主因");
  });

  it("空、纯空白与无文本内容得到 undefined，诊断内凭据仍被脱敏", () => {
    expect(ompFailureExcerpt("")).toBeUndefined();
    expect(ompFailureExcerpt("   \n  ")).toBeUndefined();
    expect(ompFailureExcerpt(undefined)).toBeUndefined();
    expect(ompFailureExcerpt([{ type: "image" }])).toBeUndefined();
    expect(ompFailureExcerpt("token=abc123 无法完成")).toBe("token={redacted} 无法完成");
  });
});
