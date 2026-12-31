import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { access, lstat, mkdir, open, rm, stat } from "node:fs/promises";
import { arch, platform, release } from "node:os";
import { dirname, join, resolve } from "node:path";
import { diagnosticError } from "@zcode/services/logger";
import { companyTransferClient } from "../../aireq/greene-transfer.js";
import { productConfigPath } from "../product-config.js";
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
  "write-outbox", "submit", "submitted", "publish-inbox",
  "load-catalogue", "catalogue-superseded", "capture-snapshot", "publish",
  "locate-archive", "read-archive", "verify-checksum", "prepare-cache", "open-cache-lock",
  "acquire-cache-lock", "read-cache-record", "prepare-runtime", "write-archive-snapshot",
  "read-manifest", "check-manifest-compatibility", "check-native-modules", "list-archive",
  "validate-archive-entries", "extract-archive", "install-dependencies", "build-stats",
  "build-export-viewer", "remove-archive-snapshot",
  "write-cache-record", "commit-cache", "close-cache-lock", "import-module", "normalize-profile", "bind-export",
  "bind-session-preset", "read-registry", "read-settings", "reload-settings", "apply-model", "apply-roles",
  "open-journal", "load-role-settings", "close-session", "close-journal", "initialize-session", "wait-idle",
  "select-model", "persist-journal", "enter-document-mode", "prompt", "dispatch-skill", "model-response",
  "invoke", "decode", "schema", "domain-validation", "readback", "project-list", "project-requirements",
  "recovery-gate", "delete", "unchanged",
  "admission", "restore-conflict", "promote", "read-queue", "resolve-directory", "write-document",
  "verify-document", "persist-delivered-input", "prepare-native-input", "validate-directory",
  "validate-zone-directory", "prepare-directory", "authorize-commit", "commit-receipt",
] as const;
const operations = [
  "start", "install", "status", "stop", "uninstall", "write-log", "load-sdk", "send", "receive", "land",
  "catalogue", "transfer", "desktop-tool", "restart", "serve", "check", "prepare", "recover",
  "model-catalogue", "default-model", "active-model",
  "prepare-sdk-archive", "discover-models", "refresh-models", "model-levels", "session-model-levels",
  "validate-session-roles", "review-model-selection", "read-role-settings", "switch-model", "switch-roles",
  "execute-turn", "team-model-settings", "read", "update", "retention", "readCatalogue", "project.list", "ir.list", "ir.fields",
  "ir.show", "ir.update", "ir.create", "ir.delete", "comment.list", "comment.add", "comment.delete",
  "run-turn", "run-review", "steer", "admit-input", "projects.saveRepository", "open", "prepareDocumentWorkspace",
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
  "incompatible-sdk-export", "not-a-database", "incomplete-response", "spawn-failed", "invoke-failed",
  "termination-failed", "output-limit-exceeded", "process-signalled", "process-exited", "invalid-output-encoding",
  "unexpected-response-shape", "project-mismatch", "duplicate-domain", "domain-count-mismatch",
  "requirement-domain-mismatch", "duplicate-business-number", "field-metadata-target-mismatch",
  "requirement-target-mismatch", "update-receipt-target-mismatch", "prior-value-changed",
  "requested-value-not-observed", "readback-failed", "comment-id-unavailable",
  "directory-changed", "directory-occupied", "directory-creation-unresolved", "document-path-occupied",
  "invalid-requirement-path", "requirement-basis-missing", "requirement-basis-not-landed", "cross-zone-overlap",
] as const;
const startupCodes = [
  "INVALID_ARGUMENTS", "INVALID_YAML", "DUPLICATE_YAML_KEY", "INVALID_CONFIG", "CONFIG_UNREADABLE",
  "CONFIG_PERMISSIONS_INVALID", "SERVICE_ZONE_MISMATCH", "SERVICE_CONFLICT", "SERVICE_NOT_INSTALLED",
  "SERVICE_ALREADY_INSTALLED", "SERVICE_NOT_READY", "SERVICE_MANAGER_REQUIRED", "SERVICE_PROCESS_MISMATCH",
  "SERVICE_OWNERSHIP_MISMATCH", "SERVICE_MANAGER_COMMAND_FAILED", "UNEXPECTED_CHILD_EXIT",
  "FORCED_TASK_INTERRUPTION", "RESTORE_INCOMPLETE", "LOG_FILE_TRUNCATED",
] as const;
const origins = ["source-launcher", "source-api", "offline", "managed-cli", "managed-worker"] as const;
const stateNames = ["stopped", "starting", "running", "draining", "recovering", "failed"] as const;
const knownScope = /^(?:production|http|rpc|aireq(?:\.(?:exchange|workflow|project-settings|team-models))?|clouddragon|omp(?:-(?:sdk|session|task-results|model-levels|child-input|child-journal|composer-predictions|models|review|subagents))?|sdk-archive|published-files)$/;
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
const releaseVersion = new RegExp(`^(?:aireq/)?${releaseToken}(?: source| omp-sdk/${releaseToken})?$`);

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

function errorCode(code: unknown) {
  return code === undefined ? undefined : diagnosticError({ code }).code;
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
    code: errorCode(fields.get("code")) ?? oneOf(startupCodes, fields.get("code")),
    causeCode: errorCode(fields.get("causeCode")),
    exit: number(fields.get("commandExit") ?? fields.get("exit")),
  };
}

function serviceRecord(line: string, target: MaintenanceTarget) {
  const fields = /^\[([^\]]+)\] \[pid:(\d+)\] \[([^\]]+)\](?:\[version:([^\]]+)\])?(?:\[trace:[^\]]+\])? \[product:aireq\] \[zone:(yellow|red)\] (.*)$/.exec(line);
  if (!fields) return;
  const [, time = "", pid, scope = "", version, zone, message = ""] = fields;
  if (!timestampPattern.test(time) || !knownScope.test(scope) || zone !== target.zone) return;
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
    code: errorCode(details.code), causeCode: errorCode(details.causeCode),
    causeReason: oneOf(reasons, details.causeReason), exitCode: number(details.exitCode),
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

async function pathCheck(value: unknown, kind: "directory" | "file" | "executable", source: string) {
  const check = { source, checkedAt: new Date().toISOString() };
  if (typeof value !== "string" || !value) return { ...check, available: false, reason: "not-configured" };
  try {
    const entry = await stat(value);
    if (kind === "directory" ? !entry.isDirectory() : !entry.isFile())
      return { ...check, available: false, reason: kind === "directory" ? "not-a-directory" : "not-a-file" };
    await access(value, kind === "file" ? constants.R_OK : constants.R_OK | constants.X_OK);
    return { ...check, available: true };
  } catch (error) {
    const { code, reason } = diagnosticError(error);
    return { ...check, available: false, reason, code };
  }
}

async function cloudCheck(mode: unknown, root: string, modeSource: string) {
  // 只验证本地依赖；不能为诊断启动云龙、创建离线库或声称远端鉴权成功。
  if (mode === "mock")
    return { mode, modeSource, ...await pathCheck(join(root, "clouddragon.sqlite"), "file", "offline-database") };
  const checkedAt = new Date().toISOString();
  if (mode === "real") {
    const cli = Bun.which("clouddragon");
    return { mode, modeSource, ...(cli ? await pathCheck(cli, "executable", "doctor-path")
      : { source: "doctor-path", checkedAt, available: false, reason: "not-found" }) };
  }
  return { source: modeSource, checkedAt, reason: mode === "disabled" ? "disabled" : "mode-unavailable" };
}

async function defaultOutput(productRoot: string) {
  // 首次初始化要求空根；缺少配置时连 diagnostics 子目录也不能在产品根创建。
  const configured = await lstat(productConfigPath(productRoot)).then((info) => info.isFile(), () => false);
  const base = configured ? productRoot : dirname(startupLogPath());
  return join(base, "diagnostics", `diagnostics-${Date.now()}-${randomUUID().slice(0, 8)}.json`);
}

export async function exportDiagnostics(target: MaintenanceTarget, options: DiagnosticsOptions = {}) {
  const root = join(target.productRoot, target.zone);
  const rootId = startupRootId(target.productRoot);
  const [statusSource, configSource, startup, ...logs] = await Promise.all([
    readObject(options.readStatus), readObject(options.readConfig),
    readTail(startupLogPath(), (line) => startupRecord(line, target, rootId)),
    ...serviceLogLevels.map((level) => readTail(serviceLogPath(root, level), (line) => serviceRecord(line, target))),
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
  const running = status.running === true;
  // 保存配置可能尚未重启生效；运行字段缺失时也不以待生效值冒充。
  const effective = running ? statusRuntime : config;
  const source = running ? "running-host" : "saved-config";
  // 公司单向传输固定使用 GreeneTransClient 标准安装位置，诊断不读取也不导出路径配置。
  const transferClient = (running ? status.mode : config.mode) === "company" ? companyTransferClient() : null;
  const [workspace, exchange, transferTool, transferLog, cloud] = await Promise.all([
    pathCheck(effective.workspace, "directory", source), pathCheck(effective.exchange, "directory", source),
    pathCheck(transferClient?.executable, "executable", "standard-installation"),
    pathCheck(transferClient?.logPath, "file", "standard-installation"),
    cloudCheck(effective.cloud, root, source),
  ]);
  const latestStartup = startup.available ? startup.records.at(-1) : undefined;
  const foundStartup = latestStartup || !startup.available ? startup
    : { available: false, reason: "no-matching-records" };
  const checkedAt = new Date().toISOString();
  const unobserved = { source: "not-probed", reason: running ? "observation-unavailable"
    : status.running === false ? "host-stopped" : "status-unavailable" };
  const model = object(status.modelProbe);
  const models = running && typeof model.available === "boolean" &&
    typeof model.checkedAt === "string" && timestampPattern.test(model.checkedAt)
    ? { source: "host-sdk-default-model", checkedAt: model.checkedAt, available: model.available,
        reason: oneOf(reasons, model.reason), code: errorCode(model.code) }
    : unobserved;
  const sdk = running ? { available: true, source: "running-host", checkedAt } : {
    ...unobserved,
    lastEvidence: latestStartup?.stage === "sdk" && latestStartup.reason !== "unclassified" ? latestStartup
      : logs.flatMap((log) => log.available ? log.records : [])
        .filter((record) => record.scope === "omp-sdk" || record.scope === "sdk-archive")
        .sort((a, b) => b.time.localeCompare(a.time))[0],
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
      workspace, exchange, transferTool, transferLog, cloud, sdk, models,
    },
    logs: { startup: foundStartup, ...Object.fromEntries(serviceLogLevels.map((level, i) => [level, logs[i]])) },
  };
  const output = options.output ? resolve(options.output) : await defaultOutput(target.productRoot);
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
