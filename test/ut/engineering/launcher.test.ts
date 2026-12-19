import { EventEmitter } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { launch } from "../../../scripts/start-production.js";

// 截止在创建进程处，仍运行真实的 YAML 解析、目录准备和启动诊断。绝不启动外部服务。
const boundary = vi.hoisted(() => ({
  start: vi.fn(),
  spawn: vi.fn(),
  ensure: vi.fn(),
}));
vi.mock(import("concurrently"), async (load) => ({
  ...(await load()),
  createConcurrently: boundary.start,
}));
vi.mock(import("node:child_process"), async (load) => ({
  ...(await load()),
  spawn: boundary.spawn,
}));
vi.mock(import("../../../scripts/vidaimock.js"), async (load) => ({
  ...(await load()),
  ensureVidaiMock: boundary.ensure,
}));

class Child extends EventEmitter {
  readonly stdin = Object.assign(new EventEmitter(), { end: vi.fn<(data: string) => void>() });
  constructor(
    readonly pid: number,
    readonly env: NodeJS.ProcessEnv,
  ) {
    super();
  }
}
type Pair = { api: Child; web: Child };
type RunOptions = {
  spawn: (command: string, opts: { env: NodeJS.ProcessEnv }) => Child;
  abortSignal: AbortSignal;
};
let root: string;
let config: string;
const originalExit = process.exitCode;
const originalEnv = { ...process.env };

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "aireq-launch-"));
  config = join(root, "custom.yaml");
  await writeFile(config, "profile: glm\ndataDir: ./data\napiPort: 18642\nwebPort: 18643\n");
  vi.stubEnv("LOCALAPPDATA", root);
  vi.stubEnv("XDG_STATE_HOME", root);
  let pid = 100;
  boundary.spawn.mockImplementation((_file, _argv, { env }) => new Child(++pid, env));
});
afterEach(async () => {
  vi.resetAllMocks();
  vi.unstubAllEnvs();
  // dev 启动器会主动移除未列入白名单的环境变量。
  Object.assign(process.env, originalEnv);
  process.exitCode = originalExit;
  await rm(root, { recursive: true, force: true });
});

async function start(mode: "dev" | "prod", onStart?: (pair: Pair) => void) {
  const pair = Promise.withResolvers<Pair>();
  boundary.start.mockImplementation((_commands, opts: RunOptions) => {
    const env = {
      PORT: "wrong",
      ZCODE_SERVER_HOST: "wrong",
      ZCODE_INTERNAL_WEB_PROXY_TOKEN: "stale",
      ZCODE_DEBUG: "1",
      LANG: "C",
    };
    const children = { api: opts.spawn("server", { env }), web: opts.spawn("web", { env }) };
    pair.resolve(children);
    return { result: Promise.resolve().then(() => onStart?.(children)) };
  });
  await launch(mode, ["--config", config]);
  expect(boundary.start).toHaveBeenCalledOnce();
  return pair.promise;
}

it("黄区 glm 在所有网卡上提供服务；旧环境不能覆盖端口或代理凭证，配置只交给 API 一次", async () => {
  const { api, web } = await start("prod");
  for (const child of [api, web]) {
    expect(child.env).toMatchObject({ ZCODE_DEBUG: "1", LANG: "C" });
    expect(child.env.PORT).toBeUndefined();
    expect(child.env.ZCODE_SERVER_HOST).toBeUndefined();
    expect(child.env.ZCODE_INTERNAL_WEB_PROXY_TOKEN).toMatch(/^[a-f0-9]{64}$/);
    expect(child.stdin.end).not.toHaveBeenCalled();
  }
  expect(api.env.ZCODE_INTERNAL_WEB_PROXY_TOKEN).toBe(web.env.ZCODE_INTERNAL_WEB_PROXY_TOKEN);
  expect(api.env.ZCODE_INTERNAL_WEB_PORT).toBeUndefined();
  expect(web.env).toMatchObject({
    ZCODE_INTERNAL_WEB_HOST: "0.0.0.0",
    ZCODE_INTERNAL_WEB_PORT: "18643",
    ZCODE_INTERNAL_WEB_API_PORT: "18642",
  });
  await writeFile(config, "zone: red\n");
  api.emit("spawn");
  api.emit("spawn");
  web.emit("spawn");
  expect(web.stdin.end).not.toHaveBeenCalled();
  expect(api.stdin.end).toHaveBeenCalledOnce();
  expect(JSON.parse(api.stdin.end.mock.calls[0]![0])).toMatchObject({
    host: "0.0.0.0",
    zone: "yellow",
    profile: "glm",
    port: 18642,
    root: join(root, "data"),
  });
  expect(boundary.ensure).not.toHaveBeenCalled();
});

it("开发配置只使用隔离的模型目录，重复启动不覆盖工作区已有内容", async () => {
  await writeFile(config, "zone: red\n");
  vi.stubEnv("OMP_CONFIG_ROOT", join(root, "must-not-reuse"));
  const { api, web } = await start("dev");
  const sandbox = join(root, ".zcode-runtime", "dev", "red");
  expect(api.env.OMP_CONFIG_ROOT).toBe(join(sandbox, "omp"));
  expect(web.env.HOME).toBe(join(sandbox, "home"));
  const models = JSON.parse(await readFile(join(sandbox, "omp", "agent", "models.yml"), "utf8"));
  const endpoints = Object.values<{ baseUrl: string }>(models.providers).map(
    ({ baseUrl }) => baseUrl,
  );
  expect(new Set(endpoints)).toEqual(new Set(["http://127.0.0.1:9337/v1"]));
  const workspaceFile = join(sandbox, "workspace", "parent-tool.txt");
  await writeFile(workspaceFile, "existing content");
  boundary.start.mockClear();
  await start("dev");
  await expect(readFile(workspaceFile, "utf8")).resolves.toBe("existing content");
});

it.each(["api-config-pipe", "web-spawn", "api-spawn", "web-exit", "api-exit"])(
  "%s 只记录首个故障，不用连带退出覆盖原因或泄漏配置",
  async (stage) => {
    const { api, web } = await start("prod", (children) => {
      const first = stage.startsWith("api") ? children.api : children.web;
      const error = Object.assign(new Error("private config text"), { code: "EPIPE" });
      if (stage === "api-config-pipe") first.stdin.emit("error", error);
      else if (stage.endsWith("-spawn")) first.emit("error", error);
      else first.emit("exit", 17, null);
      (first === children.api ? children.web : children.api).emit("exit", 1, null);
      throw new Error("secondary failure");
    });
    const report = await readFile(
      join(root, process.platform === "win32" ? "AIReq" : "aireq", "startup.log"),
      "utf8",
    );
    expect(report.trim().split("\n")).toHaveLength(1);
    expect(report).toContain(`stage=${stage}\t`);
    expect(report).toContain(`childPid=${stage.startsWith("api") ? api.pid : web.pid}`);
    expect(report).toContain(stage.endsWith("-exit") ? "exit=17" : "code=EPIPE");
    expect(report).not.toContain("private config text");
    expect(report).not.toContain(api.env.ZCODE_INTERNAL_WEB_PROXY_TOKEN!);
    expect(process.exitCode).toBe(1);
  },
);
