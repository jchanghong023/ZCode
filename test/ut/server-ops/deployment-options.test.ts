import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, realpath, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, it } from "vitest";
import {
  developmentPaths,
  loadDeployment,
  parseDeploymentArgs,
  prepareDirectories,
  prepareWorkingDirectory,
  resolveConfigPath,
} from "../../../packages/server/src/production/options.js";

type Mode = Parameters<typeof loadDeployment>[1];
const launchers = {
  dev: fileURLToPath(new URL("../../../scripts/start-development.ts", import.meta.url)),
  prod: fileURLToPath(new URL("../../../scripts/start-production.ts", import.meta.url)),
};
let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "aireq-deployment-"));
});

afterEach(async () => {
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

it.each(["dev", "prod", "offline"] as const)(
  "resolves the zero-argument %s file from the supplied base, not the caller's directory",
  async (mode) => {
    const base = join(root, "program directory");
    const yaml =
      mode === "offline" ? "zone: red\nworkspace: ../work\ndataDir: ../data\n" : "zone: red\n";
    await writeConfig(yaml, base);
    const { config } = parseDeploymentArgs([]);
    const path = resolveConfigPath(config, base);
    expect(path).toBe(join(base, "aireq.yaml"));
    expect((await loadDeployment(path, mode, base)).zone).toBe("red");
  },
);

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
    computer: true,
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
  ["--zone", "zone"],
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

it("does not fall back to parent or example files when the default is missing", async () => {
  const base = join(root, "program");
  await writeConfig("{}\n");
  await writeConfig("{}\n", base, "aireq.example.yaml");
  const path = resolveConfigPath(undefined, base);
  const rejected = loadDeployment(path, "prod", base);
  await expect(rejected).rejects.toThrow(path);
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
    computer: mode === "prod",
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
  expect(await load(yaml, "offline")).toMatchObject({ port: 9336, webPort: 9336, computer: true });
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
  expect(await load("{}\n")).toMatchObject({ computer: true });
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
  "loads the shipped example in %s with computer enabled and no startup administrators",
  async (mode) => {
    const example = fileURLToPath(new URL("../../../aireq.example.yaml", import.meta.url));
    expect(await loadDeployment(example, mode, dirname(example))).toMatchObject({
      computer: true,
      appendAdmins: [],
    });
  },
);
