import { createHash } from "node:crypto";
import { accessSync, constants, statfsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Deployment } from "../options.js";
import type { DefaultModelProbe } from "../omp-models.js";
import {
  projectStartupFailure,
  reportedStartupFailure,
  StartupError,
  type ProjectedStartupFailure,
  type StartupStage,
} from "../startup-diagnostics.js";

export type Zone = "yellow" | "red";
export type Mode = "company" | "home";
export type StopPolicy = "idle" | "wait" | "force";
export interface Target {
  product: "aireq";
  productRoot: string;
  zone?: Zone;
}
export interface Instance extends Target {
  key: string;
  directory: string;
  endpoint: string;
}
export interface Host {
  stop(): Promise<void>;
  activeTasks?(): number;
  beginDrain?(): void;
  addresses?: string[];
  handoff?(): unknown;
  modelProbe?(): DefaultModelProbe | undefined;
}
export type StartHost = (deployment: Deployment) => Promise<Host | undefined>;

export type RuntimeValues = Pick<Deployment, "host" | "port" | "root" | "workspace" | "discussionDirectory" |
  "exchange" | "profile" | "computer" | "cloud" | "appendAdmins">;

export interface Status {
  state: "stopped" | "starting" | "running" | "draining" | "recovering" | "failed";
  running: boolean;
  version?: string;
  generation?: string;
  workerGeneration?: string;
  supervisorPid?: number;
  pid?: number;
  startedAt?: string;
  uptimeMs?: number;
  addresses?: string[];
  activeTasks?: number;
  memoryBytes?: number | null;
  runtime?: RuntimeValues;
  modelProbe?: DefaultModelProbe;
  /** 保存配置中的云龙模式；与运行中实时值分开，停机时仍可核对。 */
  configuredCloud?: RuntimeValues["cloud"];
  lastFailure?: string;
  failureCode?: string;
  failureExit?: 1 | 2 | 3;
  failedAt?: number;
  failureStartup?: StartupFailureReport;
  handoff?: unknown;
  mode?: Mode;
}

export function runtimeValues(deployment: Deployment): RuntimeValues {
  const { host, port, root, workspace, discussionDirectory, exchange, profile, computer, cloud,
    appendAdmins } = deployment;
  return { host, port, root, workspace, discussionDirectory, exchange, profile, computer, cloud,
    appendAdmins };
}

export interface StartupFailureReport {
  stage: StartupStage;
  detail: ProjectedStartupFailure;
  reported: boolean;
}

export class CommandError extends Error {
  readonly startup?: StartupFailureReport;
  constructor(
    readonly commandExit: 1 | 2 | 3,
    readonly code: string,
    message: string,
    options?: ErrorOptions & { startup?: StartupFailureReport },
  ) {
    super(message, options);
    this.startup = options?.startup;
  }
}

export interface CommandFailure { exit: 1 | 2 | 3; code: string; message: string; startup?: StartupFailureReport }
export function commandFailure(error: unknown, stage?: StartupStage): CommandFailure {
  const explicit = error instanceof CommandError ? error.startup : undefined;
  const observed = reportedStartupFailure(error);
  const detail = explicit?.detail ?? observed?.detail ?? projectStartupFailure(error);
  const failureStage = explicit?.stage ?? observed?.stage ?? stage;
  const startup = failureStage ? {
    stage: failureStage,
    detail,
    reported: explicit?.reported ?? Boolean(observed),
  } satisfies StartupFailureReport : undefined;
  const commandExit = error && typeof error === "object" && "commandExit" in error
    && (error.commandExit === 2 || error.commandExit === 3) ? error.commandExit : 1;
  return {
    exit: commandExit,
    code: error instanceof CommandError ? error.code : error instanceof StartupError ? error.reason :
      commandExit === 3 ? "conflict" : commandExit === 2 ? "invalid-input" :
        detail.reason !== "unclassified" ? detail.reason : "operation-failed",
    message: error instanceof Error ? error.message : String(error),
    ...(startup ? { startup } : {}),
  };
}

let linuxRuntimeDirectory: string | undefined;
function localControlDirectory() {
  if (linuxRuntimeDirectory) return linuxRuntimeDirectory;
  for (const path of ["/tmp", "/var/tmp"]) {
    try {
      accessSync(path, constants.W_OK | constants.X_OK);
      // Unix sockets and process locks must not be placed on an NFS or SMB share.
      if ([0x6969, 0x517b, 0xff534d42, 0xfe534d42].includes(statfsSync(path).type >>> 0)) continue;
      return linuxRuntimeDirectory = join(path, `aireq-omp-${process.getuid!()}`);
    } catch { /* Try the other standard local temporary location. */ }
  }
  throw new Error("当前用户没有可写的本机临时目录，无法建立本机管理通信。");
}

export function instance<T extends Target>(target: T): Instance & T {
  const windows = process.platform === "win32";
  const directory = windows
    ? join(process.env.LOCALAPPDATA || join(homedir(), "AppData", "Local"), "AIReq-OMP-Control")
    : localControlDirectory();
  const key = createHash("sha256").update(JSON.stringify([
    windows ? homedir().toLowerCase() : directory, target.product,
    windows ? target.productRoot.toLowerCase() : target.productRoot, target.zone,
  ])).digest("hex").slice(0, 32);
  return { ...target, key, directory, endpoint: windows ? `\\\\.\\pipe\\aireq-omp-${key}` : join(directory, `${key}.sock`) };
}

export function errorCode(error: unknown) {
  return error && typeof error === "object" && "code" in error ? error.code : undefined;
}
