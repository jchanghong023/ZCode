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
    readonly args: string[],
    readonly env: NodeJS.ProcessEnv,
  ) {
    super();
  }
}
type Children = { api: Child; web?: Child };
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
  boundary.spawn.mockImplementation((_file, args, { env }) => new Child(++pid, args, env));
});
afterEach(async () => {
  vi.resetAllMocks();
  vi.unstubAllEnvs();
  // dev 启动器会主动移除未列入白名单的环境变量。
  Object.assign(process.env, originalEnv);
  process.exitCode = originalExit;
  await rm(root, { recursive: true, force: true });
});

async function start(
  mode: "dev" | "prod",
  onStart?: (children: Children) => void,
  product?: "aireq" | "omp-chat",
) {
  const pair = Promise.withResolvers<Children>();
  boundary.start.mockImplementation((commands: { command: string }[], opts: RunOptions) => {
    const env = {
      PORT: "wrong",
      ZCODE_SERVER_HOST: "wrong",
      ZCODE_INTERNAL_WEB_PROXY_TOKEN: "stale",
      ZCODE_INTERNAL_PRODUCT: "stale",
      ZCODE_DEBUG: "1",
      LANG: "C",
    };
    const children = {
      api: opts.spawn(commands[0]!.command, { env }),
      web: commands[1] ? opts.spawn(commands[1].command, { env }) : undefined,
    };
    pair.resolve(children);
    return { result: Promise.resolve().then(() => onStart?.(children)) };
  });
  await launch(mode, ["--config", config, ...(product ? ["--product", product] : [])]);
  expect(boundary.start).toHaveBeenCalledOnce();
  return pair.promise;
}

it.each(["aireq", "omp-chat"] as const)(
  "生产 %s 在一个端口提供本产品网页，独立入口仅接收一次已解析配置",
  async (product) => {
    const { api, web } = await start("prod", undefined, product === "aireq" ? undefined : product);
    expect(web).toBeUndefined();
    expect(api.args).toEqual([
      "--no-env-file",
      `packages/server/src/production/entry-${product}.ts`,
      "--from-launcher",
    ]);
    expect(api.env).toMatchObject({ ZCODE_DEBUG: "1", LANG: "C" });
    expect(api.env.PORT).toBeUndefined();
    expect(api.env.ZCODE_SERVER_HOST).toBeUndefined();
    expect(api.env.ZCODE_INTERNAL_WEB_PROXY_TOKEN).toMatch(/^[a-f0-9]{64}$/);
    expect(api.env.ZCODE_INTERNAL_WEB_PORT).toBeUndefined();
    expect(api.stdin.end).not.toHaveBeenCalled();

    await writeFile(config, "zone: red\n");
    api.emit("spawn");
    api.emit("spawn");
    expect(api.stdin.end).toHaveBeenCalledOnce();
    const launchConfig = JSON.parse(api.stdin.end.mock.calls[0]![0]);
    expect(launchConfig.deployment).toMatchObject({
      product,
      host: "0.0.0.0",
      zone: "yellow",
      profile: "glm",
      port: 18642,
      root: join(root, "data"),
    });
    expect(launchConfig.staticRoot).toMatch(
      new RegExp(`[\\\\/]packages[\\\\/]web[\\\\/]dist[\\\\/]${product}$`, "u"),
    );
    expect(boundary.ensure).not.toHaveBeenCalled();
  },
);

it.each([
  ["aireq", "yellow"],
  ["aireq", "red"],
  ["omp-chat", "chat"],
] as const)(
  "开发 %s/%s 使用隔离模型与数据目录，重启不覆盖工作区",
  async (product, instance) => {
    const zone = instance === "chat" ? "" : `zone: ${instance}\n`;
    await writeFile(config, `product: ${product}\n${zone}apiPort: 18642\nwebPort: 18643\n`);
    vi.stubEnv("OMP_CONFIG_ROOT", join(root, "must-not-reuse"));
    const { api, web } = await start("dev", undefined, product);
    const sandbox = join(root, ".zcode-runtime", "dev", instance);
    expect(api.env.OMP_CONFIG_ROOT).toBe(join(sandbox, "omp"));
    expect(web?.env.HOME).toBe(join(sandbox, "home"));
    expect(web?.env).toMatchObject({
      ZCODE_INTERNAL_PRODUCT: product,
      ZCODE_INTERNAL_WEB_HOST: "0.0.0.0",
      ZCODE_INTERNAL_WEB_PORT: "18643",
      ZCODE_INTERNAL_WEB_API_PORT: "18642",
      ZCODE_INTERNAL_WEB_PROXY_TOKEN: api.env.ZCODE_INTERNAL_WEB_PROXY_TOKEN,
    });
    expect(api.env.ZCODE_INTERNAL_WEB_PORT).toBeUndefined();
    expect(api.env.ZCODE_INTERNAL_WEB_PROXY_TOKEN).toMatch(/^[a-f0-9]{64}$/);
    api.emit("spawn");
    web?.emit("spawn");
    expect(web?.stdin.end).not.toHaveBeenCalled();
    expect(JSON.parse(api.stdin.end.mock.calls[0]![0])).toMatchObject({
      deployment: { product, root: join(sandbox, "data") },
    });
    expect(JSON.parse(api.stdin.end.mock.calls[0]![0]).staticRoot).toBeUndefined();
    const models = JSON.parse(await readFile(join(sandbox, "omp", "agent", "models.yml"), "utf8"));
    const endpoints = Object.values<{ baseUrl: string }>(models.providers).map(
      ({ baseUrl }) => baseUrl,
    );
    expect(new Set(endpoints)).toEqual(new Set(["http://127.0.0.1:9337/v1"]));
    const workspaceFile = join(sandbox, "workspace", "parent-tool.txt");
    await writeFile(workspaceFile, "existing content");
    boundary.start.mockClear();
    await start("dev", undefined, product);
    await expect(readFile(workspaceFile, "utf8")).resolves.toBe("existing content");
  },
);

it("同一开发根下个人与黄区使用不同的原生历史目录，个人配置传给个人进程", async () => {
  const yellow = await start("dev");
  boundary.start.mockClear();
  await writeFile(config, "product: omp-chat\napiPort: 18644\nwebPort: 18645\n");
  const { api, web } = await start("dev", undefined, "omp-chat");
  const sandbox = join(root, ".zcode-runtime", "dev", "chat");
  expect(api.env.OMP_CONFIG_ROOT).toBe(join(sandbox, "omp"));
  expect(api.env.OMP_CONFIG_ROOT).not.toBe(yellow.api.env.OMP_CONFIG_ROOT);
  expect(web?.env).toMatchObject({
    ZCODE_INTERNAL_PRODUCT: "omp-chat",
    ZCODE_INTERNAL_WEB_PORT: "18645",
    ZCODE_INTERNAL_WEB_API_PORT: "18644",
  });
  api.emit("spawn");
  expect(JSON.parse(api.stdin.end.mock.calls[0]![0]).deployment).toMatchObject({
    product: "omp-chat",
    port: 18644,
    workspace: join(sandbox, "workspace"),
  });
});

it.each(["api-config-pipe", "web-spawn", "api-spawn", "web-exit", "api-exit"])(
  "%s 只记录首个故障，不用连带退出覆盖原因或泄漏配置",
  async (stage) => {
    const { api, web } = await start(stage.startsWith("web") ? "dev" : "prod", (children) => {
      const first = stage.startsWith("api") ? children.api : children.web!;
      const error = Object.assign(new Error("private config text"), { code: "EPIPE" });
      if (stage === "api-config-pipe") first.stdin.emit("error", error);
      else if (stage.endsWith("-spawn")) first.emit("error", error);
      else first.emit("exit", 17, null);
      (first === children.api ? children.web : children.api)?.emit("exit", 1, null);
      throw new Error("secondary failure");
    });
    const report = await readFile(
      join(root, process.platform === "win32" ? "AIReq" : "aireq", "startup.log"),
      "utf8",
    );
    expect(report.trim().split("\n")).toHaveLength(1);
    expect(report).toContain(`stage=${stage}\t`);
    expect(report).toContain(`childPid=${stage.startsWith("api") ? api.pid : web!.pid}`);
    expect(report).toContain(stage.endsWith("-exit") ? "exit=17" : "code=EPIPE");
    expect(report).not.toContain("private config text");
    expect(report).not.toContain(api.env.ZCODE_INTERNAL_WEB_PROXY_TOKEN!);
    expect(process.exitCode).toBe(1);
  },
);
