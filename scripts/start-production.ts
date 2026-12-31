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
  resolveProductRoot,
} from "../packages/server/src/production/options.js";
import {
  StartupDiagnostics,
  StartupError,
} from "../packages/server/src/production/startup-diagnostics.js";
import { ensureVidaiMock, prepareVidaiMockOmpProfile } from "./vidaimock.js";

export { developmentPaths };

const root = fileURLToPath(new URL("../", import.meta.url));
const shutdownSignals = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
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
  const { help, zone, config, root: selectedRoot } = parseDeploymentArgs(args);
  // 查看用法不需要配置文件，也不启动任何依赖。
  if (help) {
    process.stdout.write((mode === "dev" ? developmentHelp : productionHelp) + "\n");
    return;
  }
  startup.setContext({ product: "aireq", zone });
  // 正式根只在 API 进程持维护锁后读取和初始化；启动器不能提前写入分区工作目录。
  const productRoot = mode === "prod" && !config ? await resolveProductRoot(selectedRoot, root) : undefined;
  const deployment = productRoot ? undefined : await resolveDeployment(args, mode, root, (context) =>
    startup.setContext(context),
  );
  if (deployment) {
    startup.setContext({ zone: deployment.zone, productRoot: deployment.productRoot });
    startup.stage = "dirs";
    await prepareDirectories(deployment);
  } else startup.setContext({ productRoot });

  const dev = mode === "dev" && deployment;
  const webMode = process.env.AIREQ_WEB_MODE;
  startup.stage = "dev-setup";
  const homeEnv = dev ? await prepareDevelopment(dev) : {};
  const launcherToken = randomBytes(32).toString("hex");
  const serverEnv = { ...homeEnv, ZCODE_INTERNAL_WEB_PROXY_TOKEN: launcherToken };
  const launchConfig = {
    deployment,
    args: productRoot && selectedRoot ? args.with(args.indexOf("--root") + 1, productRoot) : productRoot ? args : undefined,
    // 源码生产启动与成品一样由后端直接提供本产品网页，不依赖网页开发服务或额外监听端口。
    ...(dev ? {} : { staticRoot: join(root, "packages", "web", "dist", "aireq") }),
  };
  // 部署字段只从本次解析结果传入，不能由父进程环境覆盖。
  const parentEnv: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) {
    const name = key.toUpperCase();
    if (
      name !== "PORT" &&
      !Object.hasOwn(homeEnv, name) &&
      (!name.startsWith("ZCODE_") || productionControls.includes(name))
    ) {
      parentEnv[key] = value;
    }
  }

  const children = new Set<Bun.Subprocess>();
  const exits: Promise<void>[] = [];
  let stopping = false;
  let shutdownSignal: NodeJS.Signals | undefined;
  const stop = (signal: NodeJS.Signals = "SIGTERM") => {
    stopping = true;
    for (const child of children) child.kill(signal);
  };
  const onSignal = (signal: NodeJS.Signals) => {
    shutdownSignal = signal;
    stop(signal);
  };
  const fail = (
    stage: "api-spawn" | "api-config-pipe" | "web-spawn",
    error: unknown,
    pid?: number,
  ) => {
    if (stopping) return;
    startup.write(stage, error, { pid });
    process.exitCode = 1;
    stop();
  };
  const spawnChild = <Input extends "pipe" | "ignore">(
    kind: "api" | "web",
    args: string[],
    cwd: string,
    env: NodeJS.ProcessEnv,
    stdin: Input,
  ) => {
    try {
      const child = Bun.spawn([process.execPath, "--no-env-file", ...args], {
        cwd,
        env,
        stdin,
        stdout: "inherit",
        stderr: "inherit",
      });
      children.add(child);
      exits.push(
        child.exited.then(
          (code) => {
            children.delete(child);
            if (shutdownSignal !== "SIGINT" && (code !== 0 || child.signalCode))
              process.exitCode = 1;
            if (stopping) return;
            startup.write(
              `${kind}-exit`,
              new StartupError("unexpected-child-exit", "启动的子进程退出"),
              {
                pid: child.pid,
                exit: child.exitCode,
                signal: child.signalCode,
              },
            );
            stop();
          },
          (error) => {
            children.delete(child);
            fail(`${kind}-spawn`, error, child.pid);
          },
        ),
      );
      return child;
    } catch (error) {
      fail(`${kind}-spawn`, error);
    }
  };

  startup.stage = "entry";
  for (const signal of shutdownSignals) process.on(signal, onSignal);
  try {
    const api = spawnChild(
      "api",
      ["packages/server/src/production/entry-aireq.ts", "--from-launcher"],
      root,
      { ...parentEnv, ...serverEnv },
      "pipe",
    );
    if (!api) return;
    try {
      // 只传一次启动输入，开发两进程共用同一份已解析配置。
      api.stdin.write(JSON.stringify(launchConfig));
      await api.stdin.end();
    } catch (error) {
      fail("api-config-pipe", error, api.pid);
    }
    if (dev && !stopping) {
      spawnChild(
        "web",
        ["dev.ts", ...(webMode ? ["--mode", webMode] : [])],
        join(root, "packages", "web"),
        {
          ...parentEnv,
          ...serverEnv,
          ZCODE_INTERNAL_WEB_HOST: dev.host,
          ZCODE_INTERNAL_WEB_PORT: String(dev.webPort),
          ZCODE_INTERNAL_WEB_API_PORT: String(dev.port),
        },
        "ignore",
      );
    }
    await Promise.all(exits);
  } finally {
    for (const signal of shutdownSignals) process.off(signal, onSignal);
  }
}

async function prepareDevelopment(deployment: Deployment) {
  const { home, configRoot } = developmentPaths(deployment.developmentRoot!, deployment.zone);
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
  await mkdir(workspace, { recursive: true });
  const files = [
    ["parent-tool.txt", `E2E_PARENT_TOOL_PROOF_${randomBytes(16).toString("hex")}\n`],
    ["child-tool.txt", "E2E_CHILD_TOOL_PROOF\n"],
    ["child-second-tool.txt", "E2E_CHILD_SECOND_TOOL_PROOF\n"],
  ] as const;
  await Promise.all(
    files.map(([name, text]) =>
      writeFile(join(workspace, name), text, { flag: "wx" }).catch((error) => {
        if (error.code !== "EEXIST") throw error;
      }),
    ),
  );
}
