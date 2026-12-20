import { createHash } from "node:crypto";
import { appendFileSync, mkdirSync, readFileSync, writeSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { diagnosticError, setServiceLogVersion } from "@zcode/services/logger";

export const startupMarker = "AIReq-DIAGNOSTIC/1";

export interface DiagnosticContext {
  product?: "aireq" | "omp-chat";
  zone?: "yellow" | "red";
  productRoot?: string;
}

function sourceVersion(product: NonNullable<DiagnosticContext["product"]>): string {
  // Bun 的后端 bundle 位于 dist/，比源码 production/ 入口少一级目录。
  const manifest = new URL(
    new URL(".", import.meta.url).pathname.endsWith("/dist/")
      ? "../../../package.json"
      : "../../../../package.json",
    import.meta.url,
  );
  const { productVersions } = JSON.parse(readFileSync(manifest, "utf8")) as {
    productVersions: Record<NonNullable<DiagnosticContext["product"]>, string>;
  };
  return `${product}/${productVersions[product]} source`;
}

type Origin = "source-launcher" | "source-api" | "offline" | "managed-cli" | "managed-worker";
export type StartupStage =
  | "entry"
  | "config"
  | "dirs"
  | "dev-setup"
  | "log-init"
  | "log-flush"
  | "sdk"
  | "db"
  | "model"
  | "services"
  | "listen"
  | "notify"
  | "runtime-state"
  | "conflict"
  | "manager"
  | "shutdown"
  | "api-spawn"
  | "api-config-pipe"
  | "api-exit"
  | "web-spawn"
  | "web-exit";

const startupReasons = {
  "invalid-cli-arguments": "INVALID_ARGUMENTS",
  "invalid-yaml": "INVALID_YAML",
  "duplicate-yaml-key": "DUPLICATE_YAML_KEY",
  "invalid-configuration": "INVALID_CONFIG",
  "config-unreadable": "CONFIG_UNREADABLE",
  "config-permissions-invalid": "CONFIG_PERMISSIONS_INVALID",
  "service-zone-mismatch": "SERVICE_ZONE_MISMATCH",
  "service-conflict": "SERVICE_CONFLICT",
  "service-not-installed": "SERVICE_NOT_INSTALLED",
  "service-already-installed": "SERVICE_ALREADY_INSTALLED",
  "service-not-ready": "SERVICE_NOT_READY",
  "service-manager-required": "SERVICE_MANAGER_REQUIRED",
  "service-process-mismatch": "SERVICE_PROCESS_MISMATCH",
  "service-ownership-mismatch": "SERVICE_OWNERSHIP_MISMATCH",
  "service-manager-command-failed": "SERVICE_MANAGER_COMMAND_FAILED",
  "unexpected-child-exit": "UNEXPECTED_CHILD_EXIT",
  "forced-task-interruption": "FORCED_TASK_INTERRUPTION",
  "restore-incomplete": "RESTORE_INCOMPLETE",
  "log-file-truncated": "LOG_FILE_TRUNCATED",
} as const;

type StartupReason = keyof typeof startupReasons;

export class StartupError extends Error {
  readonly commandExit?: number;

  constructor(
    readonly reason: StartupReason,
    message: string,
    options?: ErrorOptions & { commandExit?: number },
  ) {
    super(message, options);
    this.commandExit = options?.commandExit;
  }
}

export interface ProjectedStartupFailure {
  kind: string;
  code?: string;
  reason: string;
  cause?: { code?: string; reason?: string };
  commandExit?: number;
}

function errorObject(error: unknown): object | undefined {
  return (typeof error === "object" && error !== null) || typeof error === "function"
    ? error as object
    : undefined;
}

const reportedFailures = new WeakMap<object, { stage: StartupStage; detail: ProjectedStartupFailure }>();

/** The in-process host already emitted the controlled diagnostic for this exact error. */
export function reportedStartupFailure(error: unknown) {
  const object = errorObject(error);
  return object ? reportedFailures.get(object) : undefined;
}

export function projectStartupFailure(error: unknown): ProjectedStartupFailure {
  if (error instanceof StartupError) {
    const cause = error.cause === undefined ? undefined : diagnosticError(error.cause);
    return {
      kind: "StartupError",
      code: cause?.code ?? startupReasons[error.reason],
      reason: error.reason,
      cause: cause && { reason: cause.reason },
      commandExit: error.commandExit,
    };
  }
  if (error instanceof Error && error.cause instanceof StartupError)
    return projectStartupFailure(error.cause);
  const { causeCode, causeReason, ...detail } = diagnosticError(error);
  return { ...detail, cause: { code: causeCode, reason: causeReason } };
}

export function startupLogPath(product: NonNullable<DiagnosticContext["product"]>) {
  const windows = process.platform === "win32";
  const state = windows ? process.env.LOCALAPPDATA : process.env.XDG_STATE_HOME;
  const directory = join(
    state && isAbsolute(state)
      ? state
      : windows
        ? join(homedir(), "AppData", "Local")
        : join(homedir(), ".local", "state"),
    product === "omp-chat" ? "omp-chat" : windows ? "AIReq" : "aireq",
  );
  return join(directory, "startup.log");
}

export function startupRootId(root: string) {
  return createHash("sha256").update(process.platform === "win32" ? root.toLowerCase() : root).digest("hex");
}

export class StartupDiagnostics {
  stage: StartupStage = "entry";
  operation: "start" | "install" | "status" | "stop" | "uninstall" = "start";
  private reported = false;
  private context: DiagnosticContext;
  private version: string;
  private readonly explicitVersion?: string;

  constructor(public origin: Origin, version?: string, context: DiagnosticContext = {}) {
    this.context = context;
    this.explicitVersion = version;
    this.version = version ?? sourceVersion(context.product ?? "aireq");
    setServiceLogVersion(this.version);
  }

  setContext(context: DiagnosticContext): DiagnosticContext {
    const previous = this.context.product ?? "aireq";
    this.context = { ...this.context, ...context };
    const product = this.context.product ?? "aireq";
    if (!this.explicitVersion && product !== previous) this.version = sourceVersion(product);
    setServiceLogVersion(this.version);
    return this.context;
  }

  failure(error: unknown): void {
    if (this.reported) return;
    this.reported = true;
    const detail = projectStartupFailure(error);
    const object = errorObject(error);
    if (object) reportedFailures.set(object, { stage: this.stage, detail });
    this.writeProjected(this.stage, detail);
  }

  write(
    stage: StartupStage,
    error: unknown,
    child?: { pid?: number; exit?: number | null; signal?: NodeJS.Signals | null },
  ): void {
    this.writeProjected(stage, projectStartupFailure(error), child);
  }

  writeProjected(
    stage: StartupStage,
    detail: ProjectedStartupFailure,
    child?: { pid?: number; exit?: number | null; signal?: NodeJS.Signals | null },
  ): void {
    const { product = "aireq", zone, productRoot } = this.context;
    // 固定字段和受控枚举。Windows 桌面启动器只收集符合该行协议的诊断，不收集普通 stderr。
    const line = `${[
      startupMarker,
      new Date().toISOString(),
      `version=${this.version}`,
      `origin=${this.origin}`,
      `operation=${stage === "log-init" || stage === "log-flush" ? "write-log" : this.operation}`,
      `stage=${stage}`,
      `pid=${process.pid}`,
      `kind=${detail.kind}`,
      `reason=${detail.reason}`,
      ...(detail.code ? [`code=${detail.code}`] : []),
      ...(detail.cause?.reason ? [`causeReason=${detail.cause.reason}`] : []),
      ...(detail.cause?.code ? [`causeCode=${detail.cause.code}`] : []),
      ...(detail.commandExit !== undefined ? [`commandExit=${detail.commandExit}`] : []),
      ...(child?.pid ? [`childPid=${child.pid}`] : []),
      ...(child?.exit != null ? [`exit=${child.exit}`] : []),
      ...(child?.signal ? [`signal=${child.signal}`] : []),
      `product=${product}`,
      ...(zone ? [`zone=${zone}`] : []),
      ...(productRoot ? [`root=${startupRootId(productRoot)}`] : []),
    ].join("\t")}\n`;
    // 同步写，退出前也可落盘；独立文件坏掉时仍交给桌面启动器或终端采集。
    if (this.origin !== "managed-worker" || productRoot) {
      try {
        const path = startupLogPath(product);
        mkdirSync(dirname(path), { mode: 0o700, recursive: true });
        appendFileSync(path, line, { mode: 0o600 });
      } catch {
        // stderr 是独立出口。
      }
    }
    this.stderr(line);
  }

  // 配置 CLI 的详细提示仍然给操作者，但不进入独立诊断或 systemd journal。
  printCliError(error: unknown): void {
    if (
      this.origin !== "managed-worker" &&
      (this.stage === "config" || this.stage === "dirs" || this.origin === "managed-cli") &&
      error instanceof Error
    ) {
      // 配置中的换行不能伪造另一条启动器协议记录；保留普通 CLI 文案。
      const message =
        this.origin === "managed-cli"
          ? error.message
          : error.message.replaceAll("\r", "\\r").replaceAll("\n", "\\n");
      this.stderr(`${message}\n`);
    }
  }

  private stderr(line: string): void {
    try {
      writeSync(2, line);
    } catch {
      // 诊断出口不能改变启动/运行结果。
    }
  }
}
