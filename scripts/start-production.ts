import {
  createConcurrently,
  KillOnSignal,
  KillOthers,
  LogError,
  LogExit,
  LogOutput,
  Logger,
} from "concurrently";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  type Deployment,
  developmentHelp,
  developmentPaths,
  parseDeploymentArgs,
  prepareDirectories,
  productionHelp,
  resolveDeployment,
} from "../packages/server/src/production/options.js";
import {
  StartupDiagnostics,
  StartupError,
} from "../packages/server/src/production/startup-diagnostics.js";
import { ensureVidaiMock, prepareVidaiMockOmpProfile, vidaiMockTaskAgent } from "./vidaimock.js";

export { developmentPaths };

const root = fileURLToPath(new URL("../", import.meta.url));
const productionControls = [
  "ZCODE_CLOUDDRAGON_IMAGE_ORIGIN",
  "ZCODE_COMMIT",
  "ZCODE_DEBUG",
  "ZCODE_ENV",
];

if (import.meta.main) await launch("prod");

export async function launch(mode: "dev" | "prod", args = process.argv.slice(2)) {
  const startup = new StartupDiagnostics("source-launcher");
  try {
    await launchChildren(mode, args, startup);
  } catch (error) {
    startup.failure(error);
    startup.printCliError(error);
    process.exitCode = 1;
  }
}

async function launchChildren(mode: "dev" | "prod", args: string[], startup: StartupDiagnostics) {
  startup.stage = "config";
  const { help, product: selectedProduct, zone } = parseDeploymentArgs(args);
  // 查看用法不需要配置文件，也不启动任何依赖。
  if (help) {
    process.stdout.write((mode === "dev" ? developmentHelp : productionHelp) + "\n");
    return;
  }
  startup.setContext({ product: selectedProduct ?? "aireq", zone });
  const deployment = await resolveDeployment(args, mode, root, undefined, (context) =>
    startup.setContext(context),
  );
  const product = deployment.product ?? "aireq";
  const chat = product === "omp-chat";
  const instance = chat ? "chat" : deployment.zone;
  startup.setContext({
    product,
    zone: chat ? undefined : deployment.zone,
    productRoot: deployment.productRoot,
  });
  const dev = mode === "dev";
  startup.stage = "dirs";
  await prepareDirectories(deployment);

  startup.stage = "dev-setup";
  const homeEnv = dev ? await prepareDevelopment(deployment, instance) : {};
  const launcherToken = randomBytes(32).toString("hex");
  const serverEnv = { ...homeEnv, ZCODE_INTERNAL_WEB_PROXY_TOKEN: launcherToken };
  const webEnv = {
    ...serverEnv,
    ZCODE_INTERNAL_PRODUCT: product,
    ZCODE_INTERNAL_WEB_HOST: deployment.host,
    ZCODE_INTERNAL_WEB_PORT: String(deployment.webPort),
    ZCODE_INTERNAL_WEB_API_PORT: String(deployment.port),
  };
  const launchConfig = {
    deployment,
    // 源码生产启动与成品一样由后端直接提供本产品网页，不依赖 Vite 或额外监听端口。
    ...(dev ? {} : { staticRoot: join(root, "packages", "web", "dist", product) }),
  };
  const commands = {
    server: [
      "--no-env-file",
      `packages/server/src/production/entry-${product}.ts`,
      "--from-launcher",
    ],
    web: ["--no-env-file", "--bun", "run", "vite"],
  };
  const logger = new Logger({});
  const abortController = new AbortController();
  let firstChildFailure = false;
  const reportChild = (
    stage: "api-spawn" | "api-config-pipe" | "api-exit" | "web-spawn" | "web-exit",
    error: unknown,
    child: { pid?: number; exit?: number | null; signal?: NodeJS.Signals | null },
  ) => {
    if (firstChildFailure || abortController.signal.aborted) return;
    firstChildFailure = true;
    startup.write(stage, error, child);
  };
  startup.stage = "entry";
  const { result } = createConcurrently(
    [
      { command: "server", name: `${instance}-server` },
      ...(dev
        ? [{ command: "web", name: `${instance}-web`, cwd: join(root, "packages", "web") }]
        : []),
    ],
    {
      cwd: root,
      logger,
      outputStream: process.stdout,
      abortSignal: abortController.signal,
      spawn: (command, spawnOptions) => {
        const isServer = command === "server";
        // concurrently 默认继承父进程环境；部署字段只从本次解析结果传入。
        const env: NodeJS.ProcessEnv = isServer ? { ...serverEnv } : { ...webEnv };
        for (const [key, value] of Object.entries(spawnOptions.env ?? {})) {
          const name = key.toUpperCase();
          if (
            name !== "PORT" &&
            !Object.hasOwn(homeEnv, name) &&
            (!name.startsWith("ZCODE_") || productionControls.includes(name))
          ) {
            env[key] = value;
          }
        }
        const child = spawn(process.execPath, commands[isServer ? "server" : "web"], {
          ...spawnOptions,
          env,
        });
        child.once("error", (error) => reportChild(isServer ? "api-spawn" : "web-spawn", error, child));
        child.once("exit", (exit, signal) => {
          reportChild(
            isServer ? "api-exit" : "web-exit",
            new StartupError("unexpected-child-exit", "启动的子进程退出"),
            { pid: child.pid, exit, signal },
          );
        });
        if (isServer) {
          // 通过管道传递完整配置一次，后端不再读取可能已修改的文件。
          const stdin = child.stdin!;
          stdin.once("error", (error) => {
            reportChild("api-config-pipe", error, child);
            process.exitCode = 1;
          });
          child.once("spawn", () => stdin.end(JSON.stringify(launchConfig)));
        }
        return child;
      },
      controllers: [
        new LogError({ logger }),
        new LogOutput({ logger }),
        new LogExit({ logger }),
        new KillOnSignal({ process, abortController }),
        new KillOthers({
          logger,
          abortController,
          conditions: ["success", "failure"],
          killSignal: undefined,
        }),
      ],
    },
  );
  await result.catch(() => {
    process.exitCode = 1;
  });
}

async function prepareDevelopment(
  deployment: Deployment,
  instance: Deployment["zone"] | "chat",
) {
  const { home, configRoot } = developmentPaths(deployment.developmentRoot!, instance);
  const bunCache = process.env.BUN_INSTALL_CACHE_DIR || join(homedir(), ".bun", "install", "cache");
  await Promise.all([
    mkdir(home, { recursive: true }),
    prepareToolWorkspace(deployment.workspace),
    prepareVidaiMockOmpProfile(configRoot),
  ]);

  const forwarded = [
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
    "LOCALAPPDATA",
    "XDG_STATE_HOME",
    "ZCODE_CLOUDDRAGON_IMAGE_ORIGIN",
    "VITE_AIREQ_EMPLOYEE_AVATAR_URL_TEMPLATE",
  ];
  // VidaiMock 也会继承父进程环境；开发只保留平台变量和明确支持的启动输入。
  for (const key of Object.keys(process.env)) {
    if (!forwarded.includes(key.toUpperCase())) delete process.env[key];
  }
  await ensureVidaiMock(root);
  return {
    OMP_CONFIG_ROOT: configRoot,
    HOME: home,
    USERPROFILE: home,
    BUN_INSTALL_CACHE_DIR: bunCache,
    APPDATA: join(home, "AppData", "Roaming"),
    LOCALAPPDATA: join(home, "AppData", "Local"),
    XDG_STATE_HOME: join(home, ".local", "state"),
  };
}

async function prepareToolWorkspace(workspace: string) {
  const backgroundAgents = join("background-task", ".omp", "agents");
  await mkdir(join(workspace, backgroundAgents), { recursive: true });
  const files = [
    ["parent-tool.txt", `E2E_PARENT_TOOL_PROOF_${randomBytes(16).toString("hex")}\n`],
    ["child-tool.txt", "E2E_CHILD_TOOL_PROOF\n"],
    ["child-second-tool.txt", "E2E_CHILD_SECOND_TOOL_PROOF\n"],
    [join(backgroundAgents, "task.md"), vidaiMockTaskAgent(false)],
  ] as const;
  await Promise.all(
    files.map(([name, text]) =>
      writeFile(join(workspace, name), text, { flag: "wx" }).catch((error) => {
        if (error.code !== "EEXIST") throw error;
      }),
    ),
  );
}
