import { writeFileSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "bun:test";
import { launch } from "../../../scripts/start-production.js";

// 截止在创建进程处，仍运行真实的 YAML 解析、目录准备和启动诊断。绝不启动外部服务。
const ensure = vi.hoisted(() => vi.fn());
vi.mock(import("../../../scripts/vidaimock.js"), async (load) => ({
  ...(await load()),
  ensureVidaiMock: ensure,
}));

type SpawnOptions = { cwd: string; env: NodeJS.ProcessEnv; stdin: "pipe" | "ignore" };

class Child {
  readonly stdin = { write: vi.fn<(data: string) => void>(), end: vi.fn<() => void>() };
  private readonly done = Promise.withResolvers<number>();
  readonly exited = this.done.promise;
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;
  readonly kill = vi.fn((signal: NodeJS.Signals) => {
    if (this.exitCode !== null || this.signalCode) return;
    this.signalCode = signal;
    this.done.resolve(1);
  });

  constructor(
    readonly pid: number,
    readonly args: string[],
    readonly options: SpawnOptions,
  ) {}

  get env() {
    return this.options.env;
  }

  exit(code: number) {
    this.exitCode = code;
    this.done.resolve(code);
  }
}
type Children = { api?: Child; web?: Child };
let root: string;
let config: string;
const originalExit = process.exitCode;
const originalEnv = { ...process.env };

beforeEach(async () => {
  process.exitCode = 0;
  root = await mkdtemp(join(tmpdir(), "aireq-launch-"));
  config = join(root, "custom.yaml");
  await writeFile(config, "profile: glm\ndataDir: ./data\napiPort: 18642\nwebPort: 18643\n");
  vi.stubEnv("LOCALAPPDATA", root);
  vi.stubEnv("XDG_STATE_HOME", root);
  vi.stubEnv("PORT", "wrong");
  vi.stubEnv("ZCODE_SERVER_HOST", "wrong");
  vi.stubEnv("ZCODE_INTERNAL_WEB_PROXY_TOKEN", "stale");
  vi.stubEnv("ZCODE_DEBUG", "1");
  vi.stubEnv("LANG", "C");
});
afterEach(async () => {
  vi.restoreAllMocks();
  ensure.mockClear();
  vi.unstubAllEnvs();
  // dev 启动器会主动移除未列入白名单的环境变量。
  Object.assign(process.env, originalEnv);
  process.exitCode = originalExit ?? 0;
  await rm(root, { recursive: true, force: true });
});

async function start(
  mode: "dev" | "prod",
  { stage, beforeSpawn, signal }: {
    stage?: string;
    beforeSpawn?: () => void;
    signal?: NodeJS.Signals;
  } = {},
) {
  const children: Children = {};
  const error = Object.assign(new Error("private config text"), { code: "EPIPE" });
  const boundary = vi.spyOn(Bun, "spawn");
  boundary.mockImplementation(((args: string[], options: SpawnOptions) => {
    const kind = options.stdin === "pipe" ? "api" : "web";
    beforeSpawn?.();
    if (stage === `${kind}-spawn`) throw error;
    const child = new Child(kind === "api" ? 101 : 102, args, options);
    children[kind] = child;
    if (stage === "api-config-pipe") child.stdin.end.mockImplementationOnce(() => { throw error; });
    if (kind === "web" || mode === "prod") {
      queueMicrotask(() => {
        if (signal) process.emit(signal, signal);
        else if (stage === `${kind}-exit`) child.exit(17);
        else if (!stage) {
          children.api!.exit(0);
          children.web?.exit(0);
        }
      });
    }
    return child;
  }) as unknown as typeof Bun.spawn);
  try {
    await launch(mode, ["--config", config]);
    return children;
  } finally {
    boundary.mockRestore();
  }
}

it("生产在一个端口提供 AIReq 网页，后端只接收一次已解析配置", async () => {
  const { api: child, web } = await start("prod", {
    beforeSpawn: () => writeFileSync(config, "zone: red\n"),
  });
  const api = child!;
  expect(web).toBeUndefined();
  expect(api.args).toEqual([
    process.execPath,
    "--no-env-file",
    "packages/server/src/production/entry-aireq.ts",
    "--from-launcher",
  ]);
  expect(api.env).toMatchObject({ ZCODE_DEBUG: "1", LANG: "C" });
  expect(api.env.PORT).toBeUndefined();
  expect(api.env.ZCODE_SERVER_HOST).toBeUndefined();
  expect(api.env.ZCODE_INTERNAL_WEB_PROXY_TOKEN).toMatch(/^[a-f0-9]{64}$/);
  expect(api.env.ZCODE_INTERNAL_WEB_PORT).toBeUndefined();
  expect(api.stdin.write).toHaveBeenCalledOnce();
  expect(api.stdin.end).toHaveBeenCalledOnce();
  const launchConfig = JSON.parse(api.stdin.write.mock.calls[0]![0]);
  expect(launchConfig.deployment).toMatchObject({
    host: "0.0.0.0",
    zone: "yellow",
    profile: "glm",
    port: 18642,
    root: join(root, "data"),
  });
  expect(launchConfig.staticRoot).toMatch(/[\\/]packages[\\/]web[\\/]dist[\\/]aireq$/u);
  expect(ensure).not.toHaveBeenCalled();
  expect(process.exitCode).toBe(0);
});

it.each(["yellow", "red"] as const)(
  "开发 %s 使用隔离模型与数据目录，重启不覆盖工作区",
  async (zone) => {
    await writeFile(config, `zone: ${zone}\napiPort: 18642\nwebPort: 18643\n`);
    vi.stubEnv("OMP_CONFIG_ROOT", join(root, "must-not-reuse"));
    const { api: child, web } = await start("dev");
    const api = child!;
    const sandbox = join(root, ".zcode-runtime", "dev", zone);
    expect(web?.args).toEqual([process.execPath, "--no-env-file", "dev.ts"]);
    expect(web?.options.cwd).toMatch(/[\\/]packages[\\/]web[\\/]?$/u);
    expect(api.env.OMP_CONFIG_ROOT).toBe(join(sandbox, "omp"));
    expect(web?.env.HOME).toBe(join(sandbox, "home"));
    expect(web?.env).toMatchObject({
      ZCODE_INTERNAL_WEB_HOST: "0.0.0.0",
      ZCODE_INTERNAL_WEB_PORT: "18643",
      ZCODE_INTERNAL_WEB_API_PORT: "18642",
      ZCODE_INTERNAL_WEB_PROXY_TOKEN: api.env.ZCODE_INTERNAL_WEB_PROXY_TOKEN,
    });
    expect(api.env.ZCODE_INTERNAL_WEB_PORT).toBeUndefined();
    expect(api.env.ZCODE_INTERNAL_WEB_PROXY_TOKEN).toMatch(/^[a-f0-9]{64}$/);
    expect(web?.options.stdin).toBe("ignore");
    const launchConfig = JSON.parse(api.stdin.write.mock.calls[0]![0]);
    expect(launchConfig).toMatchObject({ deployment: { zone, root: join(sandbox, "data") } });
    expect(launchConfig.staticRoot).toBeUndefined();
    const models = JSON.parse(await readFile(join(sandbox, "omp", "agent", "models.yml"), "utf8"));
    const endpoints = Object.values<{ baseUrl: string }>(models.providers).map(
      ({ baseUrl }) => baseUrl,
    );
    expect(new Set(endpoints)).toEqual(new Set(["http://127.0.0.1:9337/v1"]));
    const workspaceFile = join(sandbox, "workspace", "parent-tool.txt");
    await writeFile(workspaceFile, "existing content");
    await start("dev");
    await expect(readFile(workspaceFile, "utf8")).resolves.toBe("existing content");
  },
);

it.each(["api-config-pipe", "web-spawn", "api-spawn", "web-exit", "api-exit"])(
  "%s 只记录首个故障，不用连带退出覆盖原因或泄漏配置",
  async (stage) => {
    const { api, web } = await start(stage.startsWith("web") ? "dev" : "prod", { stage });
    const report = await readFile(
      join(root, process.platform === "win32" ? "AIReq" : "aireq", "startup.log"),
      "utf8",
    );
    expect(report.trim().split("\n")).toHaveLength(1);
    expect(report).toContain(`stage=${stage}\t`);
    if (stage.endsWith("-spawn")) expect(report).not.toContain("childPid=");
    else expect(report).toContain(`childPid=${stage.startsWith("api") ? api!.pid : web!.pid}`);
    if (stage.startsWith("web")) expect(api?.kill).toHaveBeenCalledWith("SIGTERM");
    expect(report).toContain(stage.endsWith("-exit") ? "exit=17" : "code=EPIPE");
    expect(report).not.toContain("private config text");
    if (api) expect(report).not.toContain(api.env.ZCODE_INTERNAL_WEB_PROXY_TOKEN!);
    expect(process.exitCode).toBe(1);
  },
);

it.each([
  ["SIGINT", 0],
  ["SIGTERM", 1],
  ["SIGHUP", 1],
] as const)("开发启动器转发 %s 并保留退出状态 %i", async (signal, exitCode) => {
  const { api, web } = await start("dev", { signal });
  expect(api?.kill).toHaveBeenCalledWith(signal);
  expect(web?.kill).toHaveBeenCalledWith(signal);
  expect(process.exitCode).toBe(exitCode);
  await expect(readFile(
    join(root, process.platform === "win32" ? "AIReq" : "aireq", "startup.log"),
    "utf8",
  )).rejects.toMatchObject({ code: "ENOENT" });
});
