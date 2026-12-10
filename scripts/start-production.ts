import concurrently from "concurrently";
import { randomBytes } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  deploymentOptions,
  developmentHelp,
  productionHelp,
} from "../packages/server/src/production/options.js";
import { ensureVidaiMock, prepareVidaiMockOmpProfile } from "./vidaimock.ts";

type Deployment = ReturnType<typeof deploymentOptions>;
const root = fileURLToPath(new URL("../", import.meta.url));

export function developmentPaths(devRoot: string, zone: Deployment["zone"]) {
  const sandbox = resolve(devRoot, zone);
  return {
    sandbox,
    data: join(sandbox, "data"),
    home: join(sandbox, "home"),
    workspace: join(sandbox, "workspace"),
    configRoot: join(sandbox, "omp"),
    exchange: resolve(devRoot, "exchange"),
  };
}

if (import.meta.main) await launch(process.argv.slice(2));

async function launch(args: string[]) {
  const localDev = args[0] === "--vidaimock";
  if (localDev) args.shift();
  const options = deploymentOptions(args, { development: localDev });
  if (options.help) {
    process.stdout.write((localDev ? developmentHelp : productionHelp) + "\n");
    return;
  }

  const env: Record<string, string> = {
    PORT: String(options.port),
    ZCODE_WEB_PORT: String(options.webPort),
    ZCODE_WEB_HOST: options.host,
    ZCODE_SERVER_HOST: options.host,
    ZCODE_ZONE: options.zone,
    ZCODE_CLOUDDRAGON_MODE: options.cloud,
    ZCODE_INTERNAL_WEB_PROXY_TOKEN: randomBytes(32).toString("hex"),
  };
  if (localDev) await prepareDevelopment(env, options);
  const bun = localDev ? "bun --no-env-file" : "bun";
  const { result } = concurrently(
    [
      {
        command: `${bun} packages/server/src/production/entry.ts`,
        name: options.zone + "-server",
        env: options.profile === undefined ? env : { ...env, OMP_PROFILE: options.profile },
      },
      { command: `${bun} run --cwd packages/web dev`, name: options.zone + "-web", env },
    ],
    { cwd: root, killOthersOn: ["success", "failure"] },
  );
  await result.catch(() => {
    process.exitCode = 1;
  });
}

async function prepareDevelopment(env: Record<string, string>, options: Deployment) {
  const devRoot = process.env.ZCODE_DEV_ROOT || join(root, ".zcode-runtime", "dev");
  const { data, home, workspace, configRoot, exchange } = developmentPaths(devRoot, options.zone);
  const bunCache = process.env.BUN_INSTALL_CACHE_DIR || join(homedir(), ".bun", "install", "cache");
  await Promise.all([
    mkdir(home, { recursive: true }),
    prepareToolWorkspace(workspace),
    prepareVidaiMockOmpProfile(configRoot),
  ]);

  const forwarded = new Set([
    "PATH",
    "SYSTEMROOT",
    "SYSTEMDRIVE",
    "WINDIR",
    "COMSPEC",
    "PATHEXT",
    "TEMP",
    "TMP",
    "TMPDIR",
    "OMP_SDK_ZIP",
    "OMP_SDK_SHA256",
    "VIDAIMOCK_BIN",
    "ZCODE_PUBLIC_ORIGIN",
    "ZCODE_CLOUDDRAGON_IMAGE_ORIGIN",
    "VITE_AIREQ_EMPLOYEE_AVATAR_URL_TEMPLATE",
    "ZCODE_TRUSTED_PROXY_IPS",
  ]);
  // concurrently 会继承父进程环境；开发分支只保留平台变量和明确支持的启动输入。
  for (const key of Object.keys(process.env)) {
    if (!forwarded.has(key.toUpperCase())) delete process.env[key];
  }
  Object.assign(env, {
    HOME: home,
    USERPROFILE: home,
    BUN_INSTALL_CACHE_DIR: bunCache,
    APPDATA: join(home, "AppData", "Roaming"),
    LOCALAPPDATA: join(home, "AppData", "Local"),
    OMP_CONFIG_ROOT: configRoot,
    ZCODE_DATA_DIR: data,
    ZCODE_EXCHANGE_DIR: exchange,
    ZCODE_SERVER_WORKSPACE: workspace,
  });
  await ensureVidaiMock(root);
}

async function prepareToolWorkspace(workspace: string) {
  const backgroundTaskSettings = join("background-task", ".omp");
  await mkdir(join(workspace, backgroundTaskSettings), { recursive: true });
  await Promise.all(
    [
      ["parent-tool.txt", `E2E_PARENT_TOOL_PROOF_${randomBytes(16).toString("hex")}\n`],
      ["child-tool.txt", "E2E_CHILD_TOOL_PROOF\n"],
      ["child-second-tool.txt", "E2E_CHILD_SECOND_TOOL_PROOF\n"],
      [join(backgroundTaskSettings, "config.yml"), "async:\n  enabled: true\n"],
    ].map(([name, text]) =>
      writeFile(join(workspace, name), text, { flag: "wx" }).catch((error) => {
        if (error.code !== "EEXIST") throw error;
      }),
    ),
  );
}
