import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { access, lstat, mkdir, open, rm } from "node:fs/promises";
import { arch, platform, release } from "node:os";
import { dirname, join, resolve } from "node:path";
import { diagnosticError } from "@zcode/services/logger";
import { serviceLogDiagnosticMarker, serviceLogLevels, serviceLogPath } from "../service-logs.js";
import { projectStartupFailure, startupLogPath, startupMarker, startupRootId } from "../startup-diagnostics.js";
import { MaintenanceError, type MaintenanceTarget } from "./types.js";

const stages = [
  "entry", "config", "dirs", "dev-setup", "log-init", "log-flush", "sdk", "db", "model",
  "services", "listen", "notify", "runtime-state", "conflict", "manager", "shutdown", "api-spawn",
  "api-config-pipe", "api-exit", "web-spawn", "web-exit", "resolve-runtime", "health", "probe", "spawn",
  "exit", "timeout", "allocate-sequence", "persist-sequence", "validate", "write", "rename", "cleanup",
  "published", "accepted", "landed", "load-watermark", "read", "scan", "parse", "write-pending",
  "rename-pending", "merge", "commit", "recovery-required", "write-packet", "dispatch", "receipt",
  "send", "confirmed", "failed", "unknown", "pending", "prepare", "send-paused", "watermark-check",
  "read-model-config", "load-settings", "open-credentials", "create-probe-session", "dispose-probe-session",
  "read-registry", "project-reports", "write-outbox", "submit", "submitted", "publish-inbox",
  "load-catalogue", "catalogue-superseded", "capture-snapshot", "publish",
  "locate-archive", "read-archive", "verify-checksum", "prepare-cache", "open-cache-lock",
  "acquire-cache-lock", "read-cache-record", "prepare-runtime", "write-archive-snapshot",
  "read-manifest", "check-manifest-compatibility", "check-native-modules", "list-archive",
  "validate-archive-entries", "extract-archive", "install-dependencies", "build-stats",
  "build-export-viewer", "remove-archive-snapshot",
] as const;
const operations = [
  "start", "install", "status", "stop", "uninstall", "write-log", "load-sdk", "send", "receive", "land",
  "catalogue", "transfer", "desktop-tool", "restart", "serve", "check", "prepare", "recover",
  "model-catalogue", "provider-usage", "default-model", "active-model",
  "prepare-sdk-archive",
] as const;
const reasons = [
  "invalid-cli-arguments", "invalid-yaml", "duplicate-yaml-key", "invalid-configuration", "config-unreadable",
  "config-permissions-invalid", "service-zone-mismatch", "service-conflict", "service-not-installed",
  "service-already-installed", "service-not-ready", "service-manager-required", "service-process-mismatch",
  "service-ownership-mismatch", "service-manager-command-failed", "unexpected-child-exit", "log-file-truncated",
  "forced-task-interruption", "restore-incomplete",
  "invalid-json", "invalid-envelope", "digest-mismatch", "sequence-conflict", "identity-mismatch",
  "invalid-confirmed-body", "duplicate-project-or-requirement", "permission-denied", "address-in-use",
  "address-unavailable", "resource-unavailable", "resource-busy", "connection-aborted", "connection-refused",
  "connection-reset", "already-exists", "host-unreachable", "invalid-argument", "io-failed", "not-a-file",
  "too-many-symlinks", "too-many-open-files", "path-too-long", "network-unreachable", "not-found",
  "no-space-left", "not-a-directory", "name-resolution-failed", "connection-closed", "read-only", "timed-out",
  "output-limit", "invalid-encoding", "module-not-found", "database-busy", "database-cannot-open",
  "database-constraint", "database-corrupt", "database-io-failed", "database-locked", "database-not-a-database",
  "business-rule-rejected", "invalid-identity", "model-unavailable", "cancelled", "authentication-failed",
  "connection-failed", "rate-limited", "dependency-failed", "invalid-syntax", "native-history-conflict",
  "invalid-format", "context-limit", "certificate-invalid", "native-session-unavailable", "input-not-delivered",
  "not-configured", "conflict", "input-limit", "dependency-unavailable", "dependency-rejected", "unclassified",
  "cancelled-before-submit", "checkpoint-save-failed", "filename-already-in-log", "tool-start-failed",
  "tool-process-error", "unrecognized-receipt", "process-timeout", "recovery-required", "log-rotated",
  "log-unavailable", "log-truncated", "receipt-missing", "receipt-timeout", "log-not-found", "tool-not-configured",
  "ambiguous-log-baseline", "log-baseline-unavailable", "log-baseline-moved", "log-discontinuity",
  "log-unreadable", "ambiguous-log-receipt", "cancelled-after-submit", "tool-exit-unconfirmed",
  "reconciliation-cancelled", "invalid-checkpoint",
  "not-a-zip-file", "checksum-mismatch", "incompatible-manifest", "native-module-missing",
  "unsupported-entry-type", "invalid-entry-path",
] as const;
const origins = ["source-launcher", "source-api", "offline", "managed-cli", "managed-worker"] as const;
const stateNames = ["stopped", "starting", "running", "draining", "recovering", "failed"] as const;
const knownScope = /^(?:production|http|rpc|aireq(?:\.(?:exchange|workflow|project-settings))?|clouddragon|chat-discovery|omp-(?:sdk|session|task-results|model-levels|child-input|child-journal|composer-predictions|models|provider-usage|review)|sdk-archive|published-files)$/;
const timestampPattern = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}\.\d{3}Z?$/;
const assetTail = 48 * 1024;

interface DiagnosticsOptions {
  output?: string;
  version?: string;
  readConfig?: () => unknown | Promise<unknown>;
  readStatus?: () => unknown | Promise<unknown>;
}

function boolean(value: unknown) {
  return typeof value === "boolean" ? value : undefined;
}

function number(value: unknown) {
  const numeric = typeof value === "string" && /^\d{1,16}$/.test(value) ? Number(value) : value;
  return typeof numeric === "number" && Number.isSafeInteger(numeric) && numeric >= 0 ? numeric : undefined;
}

const releaseToken = "v?\\d{1,6}\\.\\d{1,6}\\.\\d{1,6}(?:-(?:rc|beta|alpha)[.\\d]{0,8})?";
const releaseVersion = new RegExp(`^(?:(?:aireq|omp-chat)/)?${releaseToken}(?: source| omp-sdk/${releaseToken})?$`);

function safeVersion(value: unknown) {
  if (typeof value !== "string") return;
  if (releaseVersion.test(value)) return value;
  // The release version still identifies the product if the SDK uses a nonstandard version label.
  const sdk = value.indexOf(" omp-sdk/");
  if (sdk !== -1) {
    const product = value.slice(0, sdk);
    if (releaseVersion.test(product)) return product;
  }
}

function oneOf<T extends string>(options: readonly T[], value: unknown) {
  return typeof value === "string" ? options.find((option) => option === value) : undefined;
}

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

async function readTail<T>(path: string, project: (line: string) => T | undefined) {
  try {
    if (!(await lstat(dirname(path))).isDirectory() || !(await lstat(path)).isFile())
      return { available: false as const, reason: "not-a-file" };
    const file = await open(path, "r");
    try {
      const { size } = await file.stat();
      const start = Math.max(0, size - assetTail);
      const buffer = Buffer.allocUnsafe(size - start);
      const { bytesRead } = await file.read(buffer, 0, buffer.length, start);
      const lines = buffer.toString("utf8", 0, bytesRead).split("\n");
      if (start) lines.shift();
      const records = lines.flatMap((line) => {
        const record = project(line.trimEnd());
        return record === undefined ? [] : [record];
      }).slice(-60);
      return { available: true as const, records };
    } finally {
      await file.close();
    }
  } catch (error) {
    return { available: false as const, reason: diagnosticError(error).reason };
  }
}

function startupRecord(line: string, target: MaintenanceTarget, rootId: string) {
  const [marker, time = "", ...parts] = line.split("\t");
  if (marker !== startupMarker || !timestampPattern.test(time)) return;
  const fields = new Map(parts.map((part) => {
    const split = part.indexOf("=");
    return [part.slice(0, split), part.slice(split + 1)] as const;
  }));
  if (fields.get("product") !== target.product || fields.get("root") !== rootId ||
      (fields.has("zone") && fields.get("zone") !== target.zone)) return;
  const stage = oneOf(stages, fields.get("stage"));
  if (!stage) return;
  return {
    time, stage, version: safeVersion(fields.get("version")),
    origin: oneOf(origins, fields.get("origin")), operation: oneOf(operations, fields.get("operation")),
    reason: oneOf(reasons, fields.get("reason")), causeReason: oneOf(reasons, fields.get("causeReason")),
    exit: number(fields.get("commandExit") ?? fields.get("exit")),
  };
}

function serviceRecord(line: string, target: MaintenanceTarget) {
  const fields = /^\[([^\]]+)\] \[pid:(\d+)\] \[([^\]]+)\](?:\[version:([^\]]+)\])?(?:\[trace:[^\]]+\])? \[product:(aireq|omp-chat)\](?: \[zone:(yellow|red)\])? (.*)$/.exec(line);
  if (!fields) return;
  const [, time = "", pid, scope = "", version, product, zone, message = ""] = fields;
  if (!timestampPattern.test(time) || !knownScope.test(scope) || product !== target.product || zone !== target.zone) return;
  // Only the writer's structured suffix is read. Never parse fields out of message text.
  const suffix = message.indexOf(serviceLogDiagnosticMarker);
  let details: Record<string, unknown> = {};
  if (suffix >= 0) {
    try {
      details = object(JSON.parse(message.slice(suffix + serviceLogDiagnosticMarker.length)));
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
    }
  }
  const reportedReason = details.reason;
  return {
    time, pid: number(pid), scope, version: safeVersion(version),
    operation: oneOf(operations, details.operation),
    stage: oneOf(stages, details.stage),
    reason: typeof reportedReason === "string" && /^ftp-[45]\d{2}$/.test(reportedReason)
      ? reportedReason : oneOf(reasons, reportedReason),
    sequence: scope === "aireq.exchange" ? number(details.sequence) : undefined,
  };
}

async function readObject(read?: () => unknown | Promise<unknown>) {
  if (!read) return { available: false as const, error: { reason: "not-provided" } };
  try {
    return { available: true as const, value: object(await read()) };
  } catch (error) {
    return { available: false as const, error: projectStartupFailure(error) };
  }
}

async function pathCheck(value: unknown, executable = false) {
  if (typeof value !== "string" || !value) return { available: false, reason: "not-configured" };
  try {
    await access(value, executable ? constants.R_OK | constants.X_OK : constants.R_OK);
    return { available: true };
  } catch (error) {
    return { available: false, reason: diagnosticError(error).reason };
  }
}

export async function exportDiagnostics(target: MaintenanceTarget, options: DiagnosticsOptions = {}) {
  const root = target.zone ? join(target.productRoot, target.zone) : target.productRoot;
  const rootId = startupRootId(target.productRoot);
  const [statusSource, configSource, startup, ...logs] = await Promise.all([
    readObject(options.readStatus), readObject(options.readConfig),
    readTail(startupLogPath(target.product), (line) => startupRecord(line, target, rootId)),
    ...serviceLogLevels.map((level) => readTail(serviceLogPath(root, target.product, level), (line) => serviceRecord(line, target))),
  ]);
  const status = statusSource.available ? statusSource.value : {};
  const statusRuntime = object(status.runtime);
  const config = configSource.available ? configSource.value : {};
  const productConfig = {
    mode: oneOf(["home", "company"], config.mode),
    cloud: oneOf(["mock", "real", "disabled"], config.cloud),
    computer: boolean(config.computer),
    port: number(config.port),
    webPort: number(config.webPort),
    profileConfigured: typeof config.profile === "string" && config.profile.length !== 0,
    administratorCount: Array.isArray(config.appendAdmins) ? config.appendAdmins.length : undefined,
  };
  const [workspace, exchange, transferTool, transferLog] = await Promise.all([
    pathCheck(config.workspace), pathCheck(config.exchange), pathCheck(config.transferTool, true), pathCheck(config.transferLog),
  ]);
  const latestStartup = startup.available ? startup.records.at(-1) : undefined;
  const foundStartup = latestStartup || !startup.available ? startup
    : { available: false, reason: "no-matching-records" };
  const dependency = (...scopes: string[]) => {
    const latest = logs.flatMap((log) => log.available ? log.records : [])
      .filter((record) => scopes.includes(record.scope)).sort((a, b) => b.time.localeCompare(a.time))[0];
    return latest ?? { available: false, reason: "not-probed-by-export" };
  };
  const report = {
    format: 1,
    exportedAt: new Date().toISOString(), product: target.product, zone: target.zone,
    version: safeVersion(options.version ?? status.version) ?? latestStartup?.version,
    system: { platform: platform(), architecture: arch(), osRelease: release(), bun: Bun.version },
    status: statusSource.available ? {
      available: true, state: oneOf(stateNames, status.state), running: boolean(status.running),
      activeTasks: number(status.activeTasks), uptimeMs: number(status.uptimeMs), memoryBytes: number(status.memoryBytes),
      mode: oneOf(["company", "home"], status.mode), port: number(statusRuntime.port),
      lastFailure: status.lastFailure === undefined ? undefined
        : oneOf(reasons, status.lastFailure) ?? diagnosticError(status.lastFailure).reason,
    } : statusSource,
    config: configSource.available ? { available: true, ...productConfig } : configSource,
    dependencies: {
      workspace,
      ...(target.product === "aireq" ? { exchange, transferTool, transferLog, cloud: dependency("clouddragon") } : {}),
      sdk: status.running === true ? { available: true, source: "running-host" }
        : latestStartup?.stage === "sdk" && latestStartup.reason !== "unclassified" ? latestStartup
        : dependency("omp-sdk", "sdk-archive"),
      models: dependency("omp-models"),
    },
    logs: { startup: foundStartup, ...Object.fromEntries(serviceLogLevels.map((level, i) => [level, logs[i]])) },
  };
  const output = options.output ? resolve(options.output) : join(target.productRoot, "diagnostics", `diagnostics-${Date.now()}-${randomUUID().slice(0, 8)}.json`);
  if (!options.output) {
    const directory = dirname(output);
    await mkdir(directory, { mode: 0o700, recursive: true });
    if (!(await lstat(directory)).isDirectory()) throw new MaintenanceError("诊断目录不能是链接。", 2);
  }
  // wx prevents replacing either an existing user's file or a symlink target.
  const file = await open(output, "wx", 0o600);
  try {
    await file.writeFile(JSON.stringify(report, null, 2) + "\n");
    await file.sync();
  } catch (error) {
    await file.close();
    await rm(output, { force: true });
    throw error;
  }
  await file.close();
  return { path: output };
}
