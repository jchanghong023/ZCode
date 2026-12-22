import { EventEmitter } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "bun:test";
import { ensureVidaiMock } from "../../../scripts/vidaimock.js";

// 仅替换进程、端口和 HTTP 边界；不接触开发机上的服务、可执行文件或已登录的配置。
const io = vi.hoisted(() => ({
  listen: vi.fn<() => "connect" | "error" | "timeout">(),
  version: vi.fn<() => Promise<{ stdout: string }>>(),
  spawn: vi.fn<(command: string, args: string[]) => EventEmitter>(),
}));
vi.mock("node:child_process", () => ({
  execFile: Object.assign(
    () => {
      throw new Error("unexpected execFile");
    },
    {
      [Symbol.for("nodejs.util.promisify.custom")]: io.version,
    },
  ),
  spawn: io.spawn,
}));
vi.mock("node:net", () => ({
  createConnection() {
    const result = io.listen();
    const socket = Object.assign(new EventEmitter(), {
      destroy() {
        socket.removeAllListeners();
      },
      setTimeout(_ms: number, timeout: () => void) {
        queueMicrotask(() => (result === "timeout" ? timeout() : socket.emit(result)));
      },
    });
    return socket;
  },
}));

const request = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();
const headers = { "Content-Type": "text/event-stream; charset=utf-8" };
const model = "zcode-chat";
const expected = "Chat controls selected model: zcode-chat.";
const done = "data: [DONE]\r\n";
const data = (value: unknown) => `data: ${JSON.stringify(value)}\r\n`;
const part = (content: string, index = 0) =>
  data({ model, choices: [{ index, delta: { content } }] });
const valid = part(expected) + done;
const sse = (body: string) => new Response(body, { headers });
let root: string;
const binary = "isolated-probe.bin";

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "aireq-probe-"));
  vi.stubEnv("VIDAIMOCK_BIN", binary);
  request.mockReset().mockRejectedValue(new Error("ECONNREFUSED"));
  vi.stubGlobal("fetch", request);
  io.listen.mockReset().mockReturnValue("error");
  io.version.mockReset().mockResolvedValue({ stdout: "vidaimock 0.4.0\r\n" });
  io.spawn.mockReset().mockImplementation(() => {
    const child = Object.assign(new EventEmitter(), { unref: vi.fn() });
    queueMicrotask(() => {
      child.emit("spawn");
      child.emit("exit", 0, null);
    });
    return child;
  });
});
afterEach(async () => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  await rm(root, { recursive: true, force: true });
});

function expireAfterOneProbe() {
  let now = 0;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  vi.spyOn(Bun, "sleep").mockImplementation(async () => {
    now += 5001;
  });
}

test("识别分块 SSE、注释和仅包含角色的帧；只复用本地指定模型且不跟随重定向", async () => {
  const body =
    ": 探活\r\n" +
    data({ model, choices: [{ index: 0, delta: { role: "assistant" } }] }) +
    part(expected.slice(0, 17)) +
    part(expected.slice(17)) +
    done;
  const bytes = new TextEncoder().encode(body);
  request.mockResolvedValueOnce(
    new Response(
      new ReadableStream({
        start(controller) {
          for (let i = 0; i < bytes.length; i += 4) controller.enqueue(bytes.slice(i, i + 4));
          controller.close();
        },
      }),
      { headers },
    ),
  );
  await ensureVidaiMock(root);
  expect(request).toHaveBeenCalledExactlyOnceWith(
    "http://127.0.0.1:9337/v1/chat/completions",
    expect.objectContaining({ redirect: "manual", method: "POST" }),
  );
  expect(JSON.parse(String(request.mock.calls[0]![1].body))).toMatchObject({ model, stream: true });
  expect(io.listen).not.toHaveBeenCalled();
  expect(io.spawn).not.toHaveBeenCalled();
});

test.each([
  [
    "重定向",
    () => new Response(null, { status: 302, headers: { location: "https://example.invalid" } }),
  ],
  ["非事件流", () => new Response(valid)],
  ["空响应", () => new Response(null, { headers, status: 204 })],
  ["帧破损", () => sse("data: {\n" + valid)],
  ["模型不符", () => sse(valid.replace(model, "another-model"))],
  ["错误的候选结构", () => sse(data({ model, choices: {} }) + valid)],
  ["非主候选", () => sse(part(expected, 1) + done)],
  ["结束后又有输出", () => sse(valid + part(""))],
  ["未结束", () => sse(part(expected))],
  ["正文不同", () => sse(part("generic success") + done)],
  ["超过 8192 字符", () => sse(":".padEnd(8192 - valid.length) + "\n" + valid)],
] as const)("端口已占用：%s 时不能误复用，也不能抢占端口", async (_label, response) => {
  request.mockResolvedValueOnce(response());
  await expect(ensureVidaiMock(root)).rejects.toThrow(/127\.0\.0\.1:9337 已被占用/);
  expect(io.spawn).not.toHaveBeenCalled();
  expect(request).toHaveBeenCalledTimes(1);
});

test("已监听的服务流中断后重新探测，恰好 8192 字符的有效响应不被截断", async () => {
  io.listen.mockReturnValue("connect");
  const stream = new ReadableStream({
    start(controller) {
      controller.error(new Error("socket closed"));
    },
  });
  request
    .mockResolvedValueOnce(new Response(stream, { headers }))
    .mockResolvedValueOnce(sse(":".padEnd(8191 - valid.length) + "\n" + valid));
  await ensureVidaiMock(root);
  expect(request).toHaveBeenCalledTimes(2);
  expect(io.version).not.toHaveBeenCalled();
  expect(io.spawn).not.toHaveBeenCalled();
});

test("启动前先校验二进制版本，隔离启动后仍须确认响应属于对应服务", async () => {
  await writeFile(join(root, binary), "");
  request.mockRejectedValueOnce(new Error("not started")).mockResolvedValueOnce(sse(valid));
  await ensureVidaiMock(root);
  expect(io.version).toHaveBeenCalledWith(
    join(root, binary),
    ["--version"],
    expect.objectContaining({ cwd: root }),
  );
  const [command, args] = io.spawn.mock.calls[0]!;
  if (process.platform === "win32") {
    expect(command).toBe(process.execPath);
    expect(args).toEqual([
      "--no-env-file",
      expect.stringContaining("vidaimock.ts"),
      "--launch-detached",
      join(root, binary),
    ]);
  } else {
    expect(command).toBe(join(root, binary));
    expect(args).toContain("--isolated");
  }
  expect(request).toHaveBeenCalledTimes(2);
});

test("另一个进程先就绪时，以复查结果为准，不暴露过期的缺少可执行文件错误", async () => {
  request.mockRejectedValueOnce(new Error("unavailable")).mockResolvedValueOnce(sse(valid));
  await ensureVidaiMock(root);
  expect(request).toHaveBeenCalledTimes(2);
  expect(io.spawn).not.toHaveBeenCalled();
});

test("监听进程响应错误或持续无响应，报告端口占用而不是二进制缺失", async () => {
  expireAfterOneProbe();
  io.listen.mockReturnValue("connect");
  await expect(ensureVidaiMock(root)).rejects.toThrow(/9337 已被占用/);
  request.mockRejectedValueOnce(new Error("busy")).mockResolvedValueOnce(new Response("unrelated"));
  await expect(ensureVidaiMock(root)).rejects.toThrow(/9337 已被占用/);
  expect(io.spawn).not.toHaveBeenCalled();
});

test("端口持续空闲，区分缺包、版本不兼容和程序无法执行，不启动错误版本", async () => {
  expireAfterOneProbe();
  io.listen.mockReturnValue("timeout");
  await expect(ensureVidaiMock(root)).rejects.toThrow(
    /未找到 VidaiMock.*isolated-probe.bin.*v0.4.0/,
  );
  await writeFile(join(root, binary), "");
  io.version
    .mockResolvedValueOnce({ stdout: "vidaimock 0.4.1" })
    .mockRejectedValueOnce(new Error("ENOEXEC"));
  await expect(ensureVidaiMock(root)).rejects.toThrow(/无法确认 VidaiMock 版本.*v0.4.0/);
  await expect(ensureVidaiMock(root)).rejects.toThrow(/无法确认 VidaiMock 版本.*v0.4.0/);
  expect(io.spawn).not.toHaveBeenCalled();
});

test("启动失败保留操作系统错误和日志路径；启动返回但服务未就绪须单独报告", async () => {
  expireAfterOneProbe();
  await writeFile(join(root, binary), "");
  io.spawn.mockImplementationOnce(() => {
    const child = new EventEmitter();
    queueMicrotask(() => child.emit("error", new Error("EACCES")));
    return child;
  });
  await expect(ensureVidaiMock(root)).rejects.toThrow(/无法启动 VidaiMock.*EACCES.*vidaimock.log/);
  await expect(ensureVidaiMock(root)).rejects.toThrow(/未在 127\.0\.0\.1:9337 就绪.*vidaimock.log/);
});
