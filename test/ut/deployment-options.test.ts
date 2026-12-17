import { spawnSync } from "node:child_process";
import { mkdtemp, realpath, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import {
  deploymentOptions as resolveOptions,
  parseDeploymentArgs,
  prepareDiscussionDirectory,
} from "../../packages/server/src/production/options.js";

function deploymentOptions(
  args: string[],
  options: NonNullable<Parameters<typeof resolveOptions>[1]>,
) {
  return resolveOptions(parseDeploymentArgs(args, options.singlePort), options);
}

it("defaults an empty zone environment variable without accepting an empty CLI zone", () => {
  const options = { env: { ZCODE_ZONE: "" } };
  expect(deploymentOptions([], options).zone).toBe("yellow");
  expect(() => deploymentOptions(["--zone", ""], options)).toThrow("--zone");
});

it("shows startup usage even when the environment would prevent startup", () => {
  const launcher = fileURLToPath(new URL("../../scripts/start-production.ts", import.meta.url));
  const result = spawnSync(process.execPath, ["--no-env-file", launcher, "--help"], {
    encoding: "utf8",
    env: { ...process.env, PORT: "not-a-port" },
    // 真实冷启动 bun 并载入 concurrently 模块图可达 3 秒以上，超时会以 status=null 误报失败。
    timeout: 20000,
  });
  expect(result.status).toBe(0);
  expect(result.stdout).toMatch(/^prod .*--apiPort.*--webPort/m);
  expect(result.stdout).toContain("--computer");
  expect(result.stdout).toContain("--pwd <目录>");
});

it.each([
  { development: true },
  { development: false },
  { singlePort: true },
])("sets only the free-discussion directory from --pwd (%j)", (mode) => {
  const workspace = resolve("personal chat");
  const options = { ...mode, env: { ZCODE_SERVER_WORKSPACE: workspace } };
  expect(deploymentOptions([], options)).toMatchObject({
    workspace,
    discussionDirectory: process.cwd(),
  });
  expect(deploymentOptions(["--pwd", "Team Files/exports"], options)).toMatchObject({
    workspace,
    discussionDirectory: resolve("Team Files", "exports"),
  });
  expect(() => deploymentOptions(["--pwd", ""], options)).toThrow("--pwd");
});

it("creates a missing discussion directory and resolves its canonical path", async () => {
  const root = await mkdtemp(join(tmpdir(), "aireq-pwd-"));
  try {
    const target = join(root, "Team Files", "exports");
    const requested = deploymentOptions(["--pwd", target], { env: {} }).discussionDirectory;
    const directory = await prepareDiscussionDirectory(requested);
    expect((await stat(target)).isDirectory()).toBe(true);
    expect(directory).toBe(await realpath(target));

    const alias = join(root, "Alias");
    await symlink(target, alias, "junction");
    expect(await prepareDiscussionDirectory(alias)).toBe(directory);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("rejects an uncreatable discussion directory and reports its path and cause", async () => {
  const root = await mkdtemp(join(tmpdir(), "aireq-pwd-"));
  try {
    const path = join(root, "existing-file");
    await writeFile(path, "not a directory");
    const nested = join(path, "exports");
    await expect(prepareDiscussionDirectory(nested)).rejects.toMatchObject({
      message: expect.stringContaining(nested),
      cause: expect.objectContaining({ code: expect.any(String) }),
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("forwards --pwd as a single argument relative to the launch directory", async () => {
  const root = await mkdtemp(join(tmpdir(), "aireq-pwd-"));
  try {
    const launcher = fileURLToPath(new URL("../../scripts/start-production.ts", import.meta.url));
    const file = "Team %ZCODE_PWD_TEST% & Files";
    await writeFile(join(root, file), "not a directory");
    const listener = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
    const webPort = listener.port!;
    await listener.stop(true);
    const result = spawnSync(process.execPath, ["--no-env-file", launcher, "--pwd", file], {
      cwd: root,
      encoding: "utf8",
      env: {
        ...process.env,
        PORT: webPort === 9336 ? "9335" : "9336",
        ZCODE_WEB_PORT: String(webPort),
        ZCODE_SERVER_HOST: "127.0.0.1",
        ZCODE_ZONE: "yellow",
        ZCODE_PWD_TEST: "expanded",
        OMP_SDK_ZIP: join(root, "missing.zip"),
      },
      timeout: 20000,
    });
    expect(result.status).toBe(1);
    const output = result.stdout + result.stderr;
    expect(output).toContain("自由讨论工作目录不可用（--pwd）");
    expect(output).toContain(file);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it.each([
  { development: true, webPort: 9332, port: 9334 },
  { development: false, webPort: 9335, port: 9336 },
])(
  "selects the same default ports in both zones (development=$development)",
  ({ development, webPort, port }) => {
    const options = { env: {}, development };
    expect(deploymentOptions([], options)).toMatchObject({
      zone: "yellow",
      webPort,
      port,
      host: "0.0.0.0",
    });
    expect(deploymentOptions(["--zone", "red"], options)).toMatchObject({
      zone: "red",
      webPort,
      port,
      host: "0.0.0.0",
    });
  },
);

it("resolves each port independently from CLI, environment, then mode defaults", () => {
  const options = { env: { PORT: "8200", ZCODE_WEB_PORT: "8201" } };
  expect(deploymentOptions([], options)).toMatchObject({ port: 8200, webPort: 8201 });
  // 部署模板注入空端口变量时按未设置取默认，而不是 Number("")=0 拒绝启动。
  expect(deploymentOptions([], { env: { PORT: "", ZCODE_WEB_PORT: "" } })).toMatchObject({
    port: 9336,
    webPort: 9335,
  });
  expect(deploymentOptions(["--webPort", "8301"], options)).toMatchObject({
    port: 8200,
    webPort: 8301,
  });
  expect(deploymentOptions(["--apiPort", "8300"], options)).toMatchObject({
    port: 8300,
    webPort: 8201,
  });
  expect(deploymentOptions(["--apiPort", "65535", "--webPort", "1"], options)).toMatchObject({
    port: 65535,
    webPort: 1,
  });
});

it.each([
  { args: ["--webPort", "0"], env: { ZCODE_WEB_PORT: "8301" } },
  { args: ["--apiPort", "65536"], env: {} },
  { args: ["--webPort", "8301.5"], env: {} },
  { args: [], env: { PORT: "not-a-port" } },
  { args: ["--webPort", "8300"], env: { PORT: "8300" } },
])("rejects invalid or colliding ports from $args and $env", ({ args, env }) => {
  expect(() => deploymentOptions(args, { env })).toThrow("不同且有效的监听端口");
});

it.each([
  { args: ["--apiPort", "9337"], env: {} },
  { args: ["--webPort", "9337"], env: {} },
  { args: [], env: { PORT: "9337" } },
  { args: [], env: { ZCODE_WEB_PORT: "9337" } },
])("reserves the VidaiMock port with $args and $env", ({ args, env }) => {
  expect(() => deploymentOptions(args, { env })).toThrow(/9337.*VidaiMock/);
});

it("uses only the API port for offline deployment regardless of the Web environment", () => {
  const options = { singlePort: true, env: { PORT: "8200", ZCODE_WEB_PORT: "9337" } };
  expect(deploymentOptions([], { singlePort: true, env: {} })).toMatchObject({
    port: 9336,
    webPort: 9336,
  });
  expect(deploymentOptions([], options)).toMatchObject({ port: 8200, webPort: 8200 });
  expect(deploymentOptions(["--apiPort", "9335"], options)).toMatchObject({
    port: 9335,
    webPort: 9335,
  });
  expect(() => deploymentOptions(["--webPort", "8301"], options)).toThrow("--webPort");
  expect(() => deploymentOptions(["--apiPort", "9337"], options)).toThrow(/9337.*VidaiMock/);
  expect(() => deploymentOptions(["--apiPort", "65536"], options)).toThrow("--apiPort");
});

it.each(["--port", "--webport", "--apiport"])("rejects the unsupported %s flag", (flag) => {
  expect(() => deploymentOptions([flag, "8300"], { env: {} })).toThrow(flag);
});

it.each(["-P", "--profile"])("requires a value for %s", (flag) => {
  expect(() => deploymentOptions([flag], { env: {} })).toThrow(/argument/i);
  expect(() => deploymentOptions([flag, ""], { env: {} })).toThrow(/profile 名称/);
});

it("keeps the production profile option out of isolated development", () => {
  expect(() => deploymentOptions(["-P", "work"], { development: true, env: {} })).toThrow("-P");
});

it("shares TUI history with the default production command even on all interfaces", () => {
  const env = {};
  expect(deploymentOptions(["-P", "glm"], { env })).toMatchObject({
    host: "0.0.0.0",
    profile: "glm",
    localTuiHistory: true,
  });
  expect(deploymentOptions(["--zone", "red"], { env }).localTuiHistory).toBe(false);
});

it.each(["127.0.0.1", "127.0.0.2", "::1", "::", "192.168.1.2"])(
  "preserves yellow-zone TUI history with explicit bind address %s",
  (host) => {
    const env = { ZCODE_SERVER_HOST: host };
    expect(deploymentOptions([], { env }).localTuiHistory).toBe(true);
  },
);

it.each([
  { ZCODE_SERVER_HOST: "127.0.0.1", ZCODE_PUBLIC_ORIGIN: "https://example.invalid" },
  { ZCODE_SERVER_HOST: "::1", ZCODE_TRUSTED_PROXY_IPS: "127.0.0.1" },
])("does not use legacy proxy or public origin settings to limit TUI history: %j", (env) => {
  expect(deploymentOptions([], { env }).localTuiHistory).toBe(true);
  expect(deploymentOptions(["--zone", "red"], { env }).localTuiHistory).toBe(false);
});

it("accepts repeated startup administrators in both entry modes without environment grants", () => {
  for (const singlePort of [false, true]) {
    const options = { env: {}, singlePort };
    expect(
      deploymentOptions(
        [
          "--append-admin",
          " G12345678 ",
          "--append-admin",
          "g12345678",
          "--append-admin",
          "100001002",
          "--append-admin",
          "g00000000",
        ],
        options,
      ).appendAdmins,
    ).toEqual(["g12345678", "100001002", "g00000000"]);
    expect(deploymentOptions([], options).appendAdmins).toEqual([]);
  }
});

it.each(["", "   ", "12345678", "g123", "g12345678,g87654321", "g12345678;exit"])(
  "rejects an invalid startup administrator %j",
  (account) => {
    expect(() => deploymentOptions(["--append-admin", account], { env: {} })).toThrow(
      "--append-admin",
    );
  },
);
