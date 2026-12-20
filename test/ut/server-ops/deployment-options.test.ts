import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, realpath, rename, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  developmentPaths,
  loadDeployment,
  parseDeploymentArgs,
  prepareDirectories,
  prepareWorkingDirectory,
  readDeploymentConfig,
  resolveConfigPath,
  resolveDeployment,
  resolveProductRoot,
  validateDeploymentConfig,
} from "../../../packages/server/src/production/options.js";

type Mode = Parameters<typeof loadDeployment>[1];
const launchers = {
  dev: fileURLToPath(new URL("../../../scripts/start-development.ts", import.meta.url)),
  prod: fileURLToPath(new URL("../../../scripts/start-production.ts", import.meta.url)),
};
let root: string;

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "aireq-deployment-")));
  vi.stubEnv("AIREQ_CONFIG_ROOT", undefined);
  vi.stubEnv("OMP_CHAT_CONFIG_ROOT", undefined);
  vi.stubEnv("OMP_CONFIG_ROOT", undefined);
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true });
});

async function writeConfig(yaml: string, directory = root, name = "aireq.yaml") {
  await mkdir(directory, { recursive: true });
  const path = join(directory, name);
  await writeFile(path, yaml, "utf8");
  return path;
}

async function load(yaml: string, mode: Mode = "prod") {
  return loadDeployment(await writeConfig(yaml), mode, root);
}

function launchLog() {
  return readFile(
    join(root, process.platform === "win32" ? "AIReq" : "aireq", "startup.log"),
    "utf8",
  );
}

function launch(mode: "dev" | "prod", cwd: string, args: string[], env: NodeJS.ProcessEnv = {}) {
  const bunFlags = mode === "dev" ? ["--no-env-file"] : [];
  const result = spawnSync(process.execPath, [...bunFlags, launchers[mode], ...args], {
    cwd,
    encoding: "utf8",
    env: { ...process.env, LOCALAPPDATA: root, XDG_STATE_HOME: root, ...env },
    timeout: 20_000,
  });
  if (result.error) throw result.error;
  return { status: result.status, output: result.stdout + result.stderr };
}

it("chooses explicit, product environment, then current user's roots independently of OMP", async () => {
  const program = join(root, "program directory");
  const cli = join(root, "explicit root");
  const aireq = join(root, "AIReq environment");
  const chat = join(root, "Chat environment");
  const native = join(root, "existing OMP");
  vi.stubEnv("AIREQ_CONFIG_ROOT", aireq);
  vi.stubEnv("OMP_CHAT_CONFIG_ROOT", chat);
  vi.stubEnv("OMP_CONFIG_ROOT", native);
  await writeConfig("native OMP configuration", native, "config.yml");

  expect(await resolveDeployment(["--root", cli], "prod", program)).toMatchObject({
    product: "aireq", productRoot: cli, configPath: join(cli, "aireq.yaml"), port: 9336, webPort: 9336,
  });
  expect(await resolveDeployment([], "prod", program)).toMatchObject({
    productRoot: aireq, configPath: join(aireq, "aireq.yaml"),
  });
  expect(await resolveDeployment([], "prod", program, "omp-chat")).toMatchObject({
    productRoot: chat, configPath: join(chat, "omp-chat.yaml"), port: 9335, webPort: 9335,
  });
  expect(await readFile(join(native, "config.yml"), "utf8")).toBe("native OMP configuration");
  await expect(stat(join(native, "aireq.yaml"))).rejects.toMatchObject({ code: "ENOENT" });

  vi.stubEnv("AIREQ_CONFIG_ROOT", undefined);
  vi.stubEnv("OMP_CHAT_CONFIG_ROOT", undefined);
  vi.stubEnv(process.platform === "win32" ? "USERPROFILE" : "HOME", root);
  expect(await resolveProductRoot(undefined, "aireq", program)).toBe(join(root, ".aireq"));
  expect(await resolveProductRoot(undefined, "omp-chat", program)).toBe(join(root, ".omp-chat"));
});

it("reads the same environment-selected configuration from different working directories", async () => {
  const configDir = join(root, "configuration with spaces");
  const path = await writeConfig("zone: yellow\nzone: red\n", configDir);
  const first = join(root, "caller A");
  const second = join(root, "caller B");
  await writeConfig("apiPort: 8391\n", first);
  await writeConfig("apiPort: 8392\n", second);
  for (const cwd of [first, second]) {
    const result = launch("prod", cwd, [], { AIREQ_CONFIG_ROOT: configDir });
    expect(result.status).toBe(1);
    expect(result.output).toContain(path);
    expect(result.output).not.toContain(join(cwd, "aireq.yaml"));
  }
});

it("keeps invalid explicit or conflicting roots from falling back to valid configuration", async () => {
  const program = join(root, "program");
  const good = join(root, "environment root");
  const invalid = join(root, "not a directory");
  vi.stubEnv("AIREQ_CONFIG_ROOT", good);
  await writeConfig("apiPort: 8200\n", good);
  await writeFile(invalid, "existing file");
  await expect(resolveDeployment(["--root", invalid], "prod", program)).rejects.toThrow(invalid);
  await expect(resolveDeployment(["--root", join(program, "data")], "prod", program)).rejects.toThrow("重叠");
  const native = join(root, "native");
  await mkdir(native);
  const alias = join(root, "native alias");
  await symlink(native, alias, "junction");
  vi.stubEnv("OMP_CONFIG_ROOT", native);
  await expect(resolveDeployment(["--root", join(alias, "data")], "prod", program)).rejects.toThrow("重叠");

  const occupied = join(root, "personal");
  await writeConfig("product: omp-chat\n", occupied, "omp-chat.yaml");
  await expect(resolveDeployment(["--root", occupied], "prod", program)).rejects.toThrow("其他产品");
  await expect(stat(join(occupied, "aireq.yaml"))).rejects.toMatchObject({ code: "ENOENT" });

  const lostConfig = join(root, "existing installation");
  await writeConfig("unrelated", lostConfig, "old-data");
  await expect(resolveDeployment(["--root", lostConfig], "prod", program)).rejects.toThrow("现有产品根非空");
  await expect(stat(join(lostConfig, "aireq.yaml"))).rejects.toMatchObject({ code: "ENOENT" });
  expect((await resolveDeployment([], "prod", program)).port).toBe(8200);
});

it("starts two home zones from one relocatable configuration and never shares zone data", async () => {
  const oldRoot = join(root, "old location");
  const program = join(root, "program");
  const args = ["--root", oldRoot, "--mode", "home"];
  const [yellow, red] = await Promise.all([
    resolveDeployment([...args, "--zone", "yellow"], "prod", program),
    resolveDeployment([...args, "--zone", "red"], "prod", program),
  ]);
  expect(yellow).toMatchObject({ port: 9336, root: join(oldRoot, "yellow"), cloud: "mock" });
  expect(red).toMatchObject({ port: 9436, root: join(oldRoot, "red"), cloud: "disabled" });
  expect(yellow.configPath).toBe(red.configPath);
  expect(yellow.exchange).toBe(join(oldRoot, "exchange"));
  expect(red.exchange).toBe(yellow.exchange);

  await writeConfig("product: aireq\nmode: home\nworkspace: yellow/work area\nredWorkspace: red/work area\nexchange: family handoff\n", oldRoot);
  await prepareDirectories(await resolveDeployment(args, "prod", program));
  const newRoot = join(root, "copied location");
  await rename(oldRoot, newRoot);
  const movedArgs = ["--root", newRoot];
  expect(await resolveDeployment(movedArgs, "prod", program)).toMatchObject({
    mode: "home", workspace: join(newRoot, "yellow", "work area"), exchange: join(newRoot, "family handoff"),
  });
  expect(await resolveDeployment([...movedArgs, "--zone", "red"], "prod", program)).toMatchObject({
    root: join(newRoot, "red"), workspace: join(newRoot, "red", "work area"), exchange: join(newRoot, "family handoff"),
  });
  await expect(stat(oldRoot)).rejects.toMatchObject({ code: "ENOENT" });
});

it("allows only one product to initialize an explicitly shared empty root", async () => {
  const data = join(root, "shared by mistake");
  const program = join(root, "program");
  const args = ["--root", data];
  const results = await Promise.allSettled([
    resolveDeployment(args, "prod", program, "aireq"),
    resolveDeployment(args, "prod", program, "omp-chat"),
  ]);
  const winner = results.find((result) => result.status === "fulfilled");
  expect(winner).toBeDefined();
  const loser = winner?.value.product === "aireq" ? "omp-chat" : "aireq";
  expect(results.filter((result) => result.status === "rejected")).toHaveLength(1);
  await expect(stat(join(data, `${loser}.yaml`))).rejects.toMatchObject({ code: "ENOENT" });
});

it("does not touch the formal product roots in default development", async () => {
  const program = join(root, "program");
  const formal = join(root, "formal product");
  vi.stubEnv("AIREQ_CONFIG_ROOT", formal);
  vi.stubEnv("OMP_CHAT_CONFIG_ROOT", join(root, "formal Chat"));
  const [yellow, red, chat] = await Promise.all([
    resolveDeployment([], "dev", program),
    resolveDeployment(["--zone", "red"], "dev", program),
    resolveDeployment([], "dev", program, "omp-chat"),
  ]);
  expect([yellow.port, red.port, chat.port]).toEqual([9334, 9434, 9534]);
  expect([yellow.webPort, red.webPort, chat.webPort]).toEqual([9332, 9432, 9532]);
  expect(yellow.exchange).toBe(red.exchange);
  expect(chat).toMatchObject({
    root: developmentPaths(chat.developmentRoot!, "chat").data,
    cloud: "disabled",
  });
  await expect(stat(formal)).rejects.toMatchObject({ code: "ENOENT" });
  await expect(stat(join(root, "formal Chat"))).rejects.toMatchObject({ code: "ENOENT" });
});

it("identifies the canonical product root for diagnostics before reading malformed configuration", async () => {
  const configDir = join(root, "selected configuration");
  await writeConfig("product: aireq\nzone: yellow\nzone: red\n", configDir);
  const alias = join(root, "alias");
  await symlink(configDir, alias, "junction");
  const context = vi.fn();
  const failed = resolveDeployment(
    ["--root", alias, "--zone", "red"], "prod", join(root, "program"), "aireq", context,
  );
  await expect(failed).rejects.toMatchObject({ reason: "duplicate-yaml-key" });
  expect(context).toHaveBeenCalledWith({ product: "aireq", productRoot: configDir, zone: "red" });
});

it("leaves a new root untouched on a read-only request", async () => {
  const selected = join(root, "no configuration yet");
  await expect(readDeploymentConfig(["--root", selected], "prod", join(root, "program")))
    .rejects.toMatchObject({ reason: "config-unreadable" });
  await expect(stat(selected)).rejects.toMatchObject({ code: "ENOENT" });
});

it("uses the explicit file without merging, and resolves paths relative to the selected file", async () => {
  const base = join(root, "repo");
  await writeConfig("zone: red\napiPort: 8200\ncomputer: true\n", base);
  const directory = join(root, "部署 配置");
  const path = await writeConfig(
    ['workspace: "./Team Files/work"', 'dataDir: "../App Data"', "profile: glm", "webPort: 1"].join(
      "\n",
    ),
    directory,
    "custom config.yaml",
  );
  const { config } = parseDeploymentArgs(["--config", path]);
  expect(await loadDeployment(resolveConfigPath(config, base), "prod", base)).toMatchObject({
    configPath: path,
    zone: "yellow",
    port: 9336,
    webPort: 1,
    computer: process.platform === "win32",
    profile: "glm",
    workspace: join(directory, "Team Files", "work"),
    discussionDirectory: join(root, "App Data", "discussion"),
    root: join(root, "App Data"),
    exchange: join(root, "App Data", "outbox"),
  });
  expect(resolveConfigPath("Config Files/another.yaml", base)).toBe(
    resolve("Config Files", "another.yaml"),
  );
});

it.runIf(process.platform === "win32")(
  "accepts absolute Windows drive paths with spaces",
  async () => {
    const workspace = join(root, "Work Folder");
    const path = await writeConfig(
      `workspace: ${JSON.stringify(workspace)}\n`,
      root,
      "my config.yaml",
    );
    expect(path).toMatch(/^[a-z]:\\.* /i);
    const args = parseDeploymentArgs(["--config", path]);
    const selected = resolveConfigPath(args.config, join(root, "other"));
    expect(await loadDeployment(selected, "prod", root)).toMatchObject({
      configPath: path,
      workspace,
      discussionDirectory: join(root, ".zcode-runtime", "yellow", "discussion"),
    });
  },
);

it.each([
  { args: ["--config"] },
  { args: ["--config", ""] },
  { args: ["--config", "  "] },
  { args: ["--config", "a.yaml", "--config", "b.yaml"] },
  { args: ["--config", "a.yaml", "extra"] },
])("rejects invalid --config invocations: $args", ({ args }) => {
  expect(() => parseDeploymentArgs(args)).toThrow("--config");
});

it.each([
  ["-P", "profile"],
  ["--profile", "profile"],
  ["--host", "host"],
  ["--apiPort", "apiPort"],
  ["--webPort", "webPort"],
  ["--data-dir", "dataDir"],
  ["--workspace", "workspace"],
  ["--computer", "computer"],
  ["--use-clouddragon", "useClouddragon"],
  ["--append-admin", "appendAdmins"],
])("rejects legacy %s and names the replacement field %s", (flag, field) => {
  expect(() => parseDeploymentArgs([flag])).toThrow(field);
});

it("rejects a positional filename in place of --config", () => {
  expect(() => parseDeploymentArgs(["custom.yaml"])).toThrow("--config");
});

it.each(["dev", "prod"] as const)(
  "shows %s help without a configuration or valid deployment environment",
  (mode) => {
    const { status, output } = launch(mode, root, ["--help"], { PORT: "invalid-port" });
    expect(status).toBe(0);
    expect(output).toMatch(new RegExp(`^${mode} .*--config`, "m"));
  },
);

it("exits unsuccessfully for an old launch flag before reading the file", () => {
  const { status, output } = launch("prod", root, [
    "--config",
    "missing.yaml",
    "--append-admin",
    "g12345678",
  ]);
  expect(status).toBeGreaterThan(0);
  expect(output).toContain("appendAdmins");
  expect(output).not.toMatch(/Web 服务已启动|Listening/);
});

it("ignores inherited deployment settings and .env, and keeps relative dataDir beside --config", async () => {
  const configDir = join(root, "Team 配置");
  const discussion = "Team %PWD_TEST% & Files";
  await writeConfig(`dataDir: ${JSON.stringify(discussion)}\n`, configDir, "team config.yaml");
  await writeFile(join(configDir, discussion), "not a directory");
  const caller = join(root, "caller");
  await mkdir(caller);
  await writeFile(
    join(caller, ".env"),
    "PORT=invalid-port\nZCODE_WEB_PORT=9337\nZCODE_ZONE=invalid-zone\n",
  );

  const { status, output } = launch(
    "prod",
    caller,
    ["--config", join("..", "Team 配置", "team config.yaml")],
    {
      ZCODE_SERVER_WORKSPACE: join(root, "environment workspace"),
      ZCODE_SERVER_HOST: "invalid bind host",
      PWD_TEST: "expanded",
      OMP_SDK_ZIP: join(root, "missing-sdk.zip"),
    },
  );
  expect(status).toBeGreaterThan(0);
  expect(output).toContain("自由讨论工作目录");
  expect(output).toContain(join(configDir, discussion));
  expect(output).not.toMatch(/Web 服务已启动|Listening/);
  await expect(stat(join(caller, discussion))).rejects.toMatchObject({ code: "ENOENT" });
  const log = await launchLog();
  expect(log).toContain("\torigin=source-launcher\toperation=start\tstage=dirs\t");
  expect(log).toMatch(/\tproduct=aireq\b/);
  expect(log).toMatch(/\tzone=yellow\b/);
  expect(log).toMatch(/\tcauseCode=(?:ENOENT|ENOTDIR|EEXIST)\b/);
  expect(log).not.toContain(discussion);
});

it("rejects invalid YAML at startup without preparing directories or listening", async () => {
  const path = await writeConfig(
    "zone: yellow\nzone: red\ndataDir: ./should-not-exist\nprofile: private-profile-marker\n",
  );
  const { status, output } = launch("dev", root, ["--config", path]);
  expect(status).toBeGreaterThan(0);
  expect(output).toContain(path);
  expect(output).not.toMatch(/Web 服务已启动|Listening/);
  await expect(stat(join(root, "should-not-exist"))).rejects.toMatchObject({ code: "ENOENT" });
  const log = await launchLog();
  expect(log).toMatch(
    /^AIReq-DIAGNOSTIC\/1\t[^\t]+\tversion=aireq\/[\w.+-]+ source\torigin=source-launcher\toperation=start\tstage=config\t/,
  );
  expect(log).toMatch(/\tproduct=aireq\b/);
  expect(log).toContain("\treason=duplicate-yaml-key\tcode=DUPLICATE_YAML_KEY");
  expect(log).not.toContain(path);
  expect(log).not.toContain("private-profile-marker");
});

it("keeps the CLI message and records the OS error code when a selected config is missing", async () => {
  const path = join(root, "not-present.yaml");
  const { status, output } = launch("prod", root, ["--config", path]);
  expect(status).toBe(1);
  expect(output).toContain(`${path}：无法读取 UTF-8 配置。`);
  const log = await launchLog();
  expect(log).toContain("\tstage=config\t");
  expect(log).toContain("\treason=config-unreadable\tcode=ENOENT\tcauseReason=not-found");
  expect(log).not.toContain(path);
});

it("does not substitute program or example files for an empty product root", async () => {
  const base = join(root, "program");
  const data = join(root, "fresh product root");
  await writeConfig("apiPort: 8200\n", base);
  await writeConfig("apiPort: 8201\n", base, "aireq.example.yaml");
  const deployment = await resolveDeployment(["--root", data], "prod", base);
  expect(deployment.configPath).toBe(join(data, "aireq.yaml"));
  expect(deployment.port).toBe(9336);
});

it("reports the selected path when it cannot be read as a file", async () => {
  const path = join(root, "directory.yaml");
  await mkdir(path);
  await expect(loadDeployment(path, "prod", root)).rejects.toThrow(path);
});

it.each(["", "# comment only\n", "null\n", "[]\n", "just a string\n", "---\n{}\n---\n{}\n"])(
  "requires one non-empty YAML document containing a mapping: %j",
  async (yaml) => {
    const path = await writeConfig(yaml);
    await expect(loadDeployment(path, "prod", root)).rejects.toThrow(path);
  },
);

it("locates a duplicate YAML key without disclosing the rest of the configuration", async () => {
  const path = await writeConfig("zone: yellow\nzone: red\nprofile: do-not-print-this-value\n");
  const rejected = loadDeployment(path, "prod", root);
  await expect(rejected).rejects.toThrow(path);
  await expect(rejected).rejects.toThrow(/:2:\d+|line\s+2\b|第\s*2\s*行/i);
  await expect(rejected).rejects.not.toThrow("do-not-print-this-value");
});

it.each(["zone: !custom red\n", "appendAdmins: [g12345678\n"])(
  "locates malformed or unsupported YAML: %j",
  async (yaml) => {
    const path = await writeConfig(yaml);
    const rejected = loadDeployment(path, "prod", root);
    await expect(rejected).rejects.toThrow(path);
    await expect(rejected).rejects.toThrow(/:\d+:\d+|line\s+\d+\b|第\s*\d+\s*行/i);
  },
);

it.each([
  ["profile", "null"],
  ["profile", '""'],
  ["zone", "blue"],
  ["zone", '""'],
  ["host", "true"],
  ["workspace", "[]"],
  ["自由讨论工作目录", '"  "'],
  ["dataDir", "17"],
  ["computer", '"false"'],
  ["useClouddragon", '"true"'],
  ["appendAdmins", "g12345678"],
  ["appendAdmins", "[g12345678, 100001002]"],
  ["appendAdmins", '[" "]'],
  ["appendAdmins", "[g12345678, g123]"],
  ["password", "example"],
  ["modelApiKey", "example"],
  ["token", "example"],
  ["typo", "true"],
])("rejects unknown or invalid %s: %s with a field diagnostic", async (field, value) => {
  const path = await writeConfig(`${field}: ${value}\n`);
  const rejected = loadDeployment(path, "prod", root);
  await expect(rejected).rejects.toThrow(path);
  await expect(rejected).rejects.toThrow(field);
});

it.each([
  ["dev", 9332, 9334],
  ["prod", 9335, 9336],
] as const)("uses the same default ports in both %s zones", async (mode, webPort, port) => {
  const options = await load("{}\n", mode);
  expect(options).toMatchObject({
    zone: "yellow",
    host: "0.0.0.0",
    webPort,
    port,
    computer: mode === "prod" && process.platform === "win32",
    appendAdmins: [],
  });
  if (mode === "dev") {
    const developmentRoot = join(root, ".zcode-runtime", "dev");
    expect(options).toMatchObject({
      developmentRoot,
      root: join(developmentRoot, "yellow", "data"),
    });
  }
  expect(await load("zone: red\n", mode)).toMatchObject({ zone: "red", webPort, port });
});

it("accepts the limiting valid port numbers", async () => {
  expect(await load("apiPort: 65535\nwebPort: 1\n")).toMatchObject({ port: 65535, webPort: 1 });
});

it.each([
  ["apiPort: 65536", "apiPort"],
  ['apiPort: "8200"', "apiPort"],
  ["apiPort: 9337", "apiPort"],
  ["webPort: 9337", "webPort"],
  ["webPort: 8201.5", "webPort"],
  ["webPort: 0", "webPort"],
  ["apiPort: 8200\nwebPort: 8200", /apiPort.*webPort|webPort.*apiPort/s],
  ["apiPort: 9335", /apiPort.*webPort|webPort.*apiPort/s],
])("rejects invalid or conflicting ports: %s", async (yaml, field) => {
  await expect(load(yaml)).rejects.toThrow(field);
});

it("uses only apiPort for offline deployment", async () => {
  const yaml = "workspace: ./work\ndataDir: ../persistent\n";
  expect(await load(yaml, "offline")).toMatchObject({
    port: 9336, webPort: 9336, computer: process.platform === "win32",
  });
  expect(await load(`${yaml}apiPort: 8200\ncomputer: true\n`, "offline")).toMatchObject({
    port: 8200,
    webPort: 8200,
    computer: true,
  });
  expect(await load(`${yaml}computer: false\n`, "offline")).toMatchObject({ computer: false });
  await expect(load(`${yaml}webPort: 8300\n`, "offline")).rejects.toThrow("webPort");
  await expect(load(`${yaml}apiPort: 9337\n`, "offline")).rejects.toThrow("apiPort");
});

it("requires only an explicit dataDir outside the program directory", async () => {
  const base = join(root, "program");
  const check = async (yaml: string) =>
    loadDeployment(await writeConfig(yaml, base), "offline", base);
  expect(await check("dataDir: ../data\n")).toMatchObject({
    workspace: join(root, "data", "workspace"),
  });
  await expect(check("workspace: ./work\n")).rejects.toThrow("dataDir");
  await expect(check("workspace: ./work\ndataDir: .\n")).rejects.toThrow("dataDir");
  await expect(check("workspace: ./work\ndataDir: ./data\n")).rejects.toThrow("dataDir");
  const alias = join(root, "program alias");
  await symlink(base, alias, "junction");
  await expect(check("workspace: ./work\ndataDir: '../program alias/data'\n")).rejects.toThrow(
    "dataDir",
  );
  expect(await check("workspace: ./work\ndataDir: ../program-data\n")).toMatchObject({
    workspace: join(base, "work"),
    discussionDirectory: join(root, "program-data", "discussion"),
    root: join(root, "program-data"),
  });
});

it.each(["yellow", "red"] as const)(
  "resolves %s production defaults independently of the config directory",
  async (zone) => {
    const path = await writeConfig(`zone: ${zone}\n`, join(root, "configs"));
    const data = join(root, ".zcode-runtime", zone);
    expect(await loadDeployment(path, "prod", root)).toMatchObject({
      workspace: join(data, "workspace"),
      discussionDirectory: join(data, "discussion"),
      root: data,
      exchange: join(data, zone === "yellow" ? "outbox" : "inbox"),
    });
  },
);

it("creates separate workspace and discussion directories under dataDir", async () => {
  const config = await load("dataDir: './Team Files'");
  const target = join(root, "Team Files", "discussion");
  const workspace = join(root, "Team Files", "workspace");
  expect(config).toMatchObject({ workspace, discussionDirectory: target });
  await prepareDirectories(config);
  expect((await stat(target)).isDirectory()).toBe(true);
  expect((await stat(workspace)).isDirectory()).toBe(true);
  const directory = await realpath(target);
  const alias = join(root, "Alias");
  await symlink(target, alias, "junction");
  expect(await prepareWorkingDirectory(alias, "自由讨论工作目录")).toBe(directory);
});

it("reports the discussion path and filesystem cause when it cannot be prepared", async () => {
  const path = join(root, "existing-file");
  await writeFile(path, "not a directory");
  const nested = join(path, "exports");
  const rejected = prepareWorkingDirectory(nested, "自由讨论工作目录");
  await expect(rejected).rejects.toThrow("自由讨论工作目录");
  await expect(rejected).rejects.toMatchObject({
    message: expect.stringContaining(nested),
    cause: expect.objectContaining({ code: expect.any(String) }),
  });
});

it("isolates development work, data, homes and OMP setup by zone while sharing exchange", async () => {
  const configDir = join(root, "configs");
  const developmentRoot = join(configDir, ".zcode-runtime/dev");
  for (const zone of ["yellow", "red"] as const) {
    const path = await writeConfig(`zone: ${zone}\n`, configDir, `${zone}.yaml`);
    const options = await loadDeployment(path, "dev", root);
    const paths = developmentPaths(developmentRoot, zone);
    expect(paths).toMatchObject({
      data: join(developmentRoot, zone, "data"),
      home: join(developmentRoot, zone, "home"),
      workspace: join(developmentRoot, zone, "workspace"),
      configRoot: join(developmentRoot, zone, "omp"),
      exchange: join(developmentRoot, "exchange"),
    });
    expect(options).toMatchObject({
      developmentRoot,
      root: paths.data,
      workspace: paths.workspace,
      discussionDirectory: join(paths.data, "discussion"),
      exchange: paths.exchange,
      computer: false,
    });
    expect(options.profile).toBeUndefined();
  }
  await expect(stat(developmentRoot)).rejects.toMatchObject({ code: "ENOENT" });
});

it("reports ignored production settings in dev before preparing dependencies", async () => {
  const path = await writeConfig(
    [
      "profile: production-only",
      "computer: true",
      "dataDir: ./production-data",
      "workspace: ./production-work",
    ].join("\n"),
  );
  await mkdir(join(root, ".zcode-runtime/dev/yellow/data"), { recursive: true });
  await writeFile(join(root, ".zcode-runtime/dev/yellow/data/discussion"), "not a directory");
  const { status, output } = launch("dev", root, ["--config", path]);
  expect(status).toBeGreaterThan(0);
  for (const field of ["profile", "computer", "dataDir", "workspace"]) {
    expect(output).toContain(field);
  }
  expect(output).toContain("自由讨论工作目录");
  expect(output).not.toContain("production-only");
  await expect(stat(join(root, "production-work"))).rejects.toMatchObject({ code: "ENOENT" });
});

it("selects the requested production profile and supports disabling computer", async () => {
  expect(await load("{}\n")).toMatchObject({ computer: process.platform === "win32" });
  expect(await load("computer: false\n")).toMatchObject({ computer: false });
  expect(await load("profile: glm\ncomputer: true\n")).toMatchObject({
    profile: "glm",
    computer: true,
    root: join(root, ".zcode-runtime", "yellow"),
    workspace: join(root, ".zcode-runtime", "yellow", "workspace"),
  });
});

it.each(["127.0.0.1", "::1", "192.168.1.2"])("honors explicit host %s", async (host) => {
  expect(await load(`host: ${JSON.stringify(host)}\n`)).toMatchObject({
    host,
  });
});

it("defaults to offline CloudDragon in yellow, and only allows file imports in red", async () => {
  expect((await load("{}\n")).cloud).toBe("mock");
  expect((await load("useClouddragon: true\n")).cloud).toBe("real");
  expect((await load("zone: red\nuseClouddragon: false\n")).cloud).toBe("disabled");
  await expect(load("zone: red\nuseClouddragon: true\n")).rejects.toThrow("useClouddragon");
});

it("normalizes and deduplicates configured administrator accounts without retaining removed entries", async () => {
  const path = await writeConfig('appendAdmins: [" G12345678 ", g12345678, "100001002"]\n');
  expect((await loadDeployment(path, "prod", root)).appendAdmins).toEqual([
    "g12345678",
    "100001002",
  ]);
  await writeFile(path, "{}\n");
  expect((await loadDeployment(path, "prod", root)).appendAdmins).toEqual([]);
});

it.each(["prod", "offline"] as const)(
  "validates the example as a product-root configuration in %s",
  async (mode) => {
    const example = fileURLToPath(new URL("../../../aireq.example.yaml", import.meta.url));
    const source = await readFile(example, "utf8");
    expect(await validateDeploymentConfig(
      ["--root", join(root, "data")], mode, join(root, "program"), source, "aireq",
    )).toMatchObject({
      product: "aireq",
      mode: "company",
      port: 9336,
      computer: process.platform === "win32",
      appendAdmins: [],
    });
  },
);
