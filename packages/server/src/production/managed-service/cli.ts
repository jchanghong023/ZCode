import { execFile } from "node:child_process";
import { readFile, readdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { parse as parseYaml } from "yaml";
import { backupInstance, exportDiagnostics, restoreInstance } from "../maintenance/index.js";
import { productConfigPath, readDeploymentConfig, resolveDeployment, resolveProductRoot, validateDeploymentConfig } from "../options.js";
import { StartupDiagnostics, StartupError } from "../startup-diagnostics.js";
import { readConfig, readConfigSource } from "../product-config.js";
import { configRevision, saveSettings } from "./configuration.js";
import { readStatus, stopInstance, withConfiguration, withUnavailableInstance } from "./runtime.js";
import { CommandError, commandFailure, errorCode, instance, runtimeValues, type Instance, type Mode, type StartHost, type Status, type StopPolicy, type Target, type Zone } from "./shared.js";
import { startBackground, supervise } from "./supervisor.js";
import { runWorker } from "./worker.js";

const help = `run | start | status | stop | restart | version | logs
config show | config validate [--file <YAML>] | config save --file <YAML> [--expected-revision <版本>] [--restart [--wait|--force]]
stop [--if-generation <代次>]
backup [--output <目录>] | restore --input <目录> --confirm | doctor [--output <文件>]
restore --sent-watermark <N> --received-watermark <N> --next-sequence <N>
通用选择: [--root <数据根>] [--zone yellow|red] [--mode company|home] [--json]
AIReq Windows 家庭模式不选区时管理双区；Linux 固定公司红区。
stop/restart/backup/restore 支持 --wait（等待在途任务）或 --force（明确中断）。
退出码: 0 已完成，1 执行失败，2 输入错误，3 忙或冲突。`;
const valueFlags = ["root", "zone", "mode", "file", "output", "input", "sent-watermark", "received-watermark", "next-sequence", "expected-revision", "if-generation"];
const boolFlags = ["json", "wait", "force", "confirm", "help", "restart"];
const operations = ["run", "start", "status", "stop", "restart", "version", "logs", "config", "backup", "restore", "doctor", "__supervise"];
const windows = process.platform === "win32";
const exec = promisify(execFile);

interface Watermarks { sent: number; received: number; next: number }
interface YellowMaintenance {
  prepareYellow(staging: string, liveRoot: string): Promise<{ minimumSent: number; restoredSent: number }>;
  confirmHandoff(target: Target & { zone: Zone }, watermarks: Watermarks): Promise<Watermarks>;
}
export interface ProductCliOptions {
  args: string[];
  version: string;
  start: StartHost;
  yellowMaintenance?: YellowMaintenance;
}
interface Command {
  verb: string;
  root?: string;
  mode?: Mode;
  zone?: Zone;
  action?: string;
  policy: StopPolicy;
  flags: Map<string, string>;
}

function invalid(message: string): never {
  throw new CommandError(2, "invalid-input", message);
}

function parse(args: string[]): Command {
  const words: string[] = [];
  const flags = new Map<string, string>();
  for (let index = 0; index < args.length; index++) {
    const word = args[index]!;
    if (!word.startsWith("--")) { words.push(word); continue; }
    const key = word.slice(2);
    if (flags.has(key)) invalid(`重复参数 ${word}。`);
    if (boolFlags.includes(key)) flags.set(key, "");
    else if (valueFlags.includes(key)) {
      const value = args[++index];
      if (!value || value.startsWith("--")) invalid(`${word} 缺少值。`);
      flags.set(key, value);
    } else invalid(`未知参数 ${word}。`);
  }
  const [verb = flags.has("help") ? "help" : "run", action, extra] = words;
  if (verb === "help" || flags.has("help")) return { verb: "help", policy: "idle", flags };
  if (!operations.includes(verb) || extra || (verb !== "config" && action)) invalid(`未知命令 ${words.join(" ")}。`);
  if (verb === "config" && !["show", "validate", "save"].includes(action ?? "")) invalid("config 需要 show、validate 或 save。");
  const applicable = new Set(["json", "root", "zone", "mode"]);
  if (["stop", "restart", "backup", "restore"].includes(verb)) { applicable.add("wait"); applicable.add("force"); }
  if (verb === "config" && action !== "show") applicable.add("file");
  if (verb === "config" && action === "save") {
    applicable.add("restart");
    applicable.add("expected-revision");
    if (flags.has("restart")) { applicable.add("wait"); applicable.add("force"); }
  }
  if (verb === "stop") applicable.add("if-generation");
  if (["backup", "doctor"].includes(verb)) applicable.add("output");
  if (verb === "restore") for (const key of ["input", "confirm", "sent-watermark", "received-watermark", "next-sequence"]) applicable.add(key);
  for (const key of flags.keys()) if (!applicable.has(key)) invalid(`${verb} 不接受 --${key}。`);
  if (flags.has("wait") && flags.has("force")) invalid("--wait 和 --force 不能同时使用。");
  if (verb === "config" && action === "save" && !flags.has("file")) invalid("config save 需要 --file。");
  const zone = flags.get("zone");
  const mode = flags.get("mode");
  if (zone !== undefined && zone !== "yellow" && zone !== "red") invalid("--zone 必须是 yellow 或 red。");
  if (mode !== undefined && mode !== "company" && mode !== "home") invalid("--mode 必须是 company 或 home。");
  if (windows ? zone === "red" && mode === "company" && !["status", "stop", "config"].includes(verb) : zone === "yellow" || mode === "home") {
    invalid(windows ? "Windows 公司环境仅支持黄区。" : "Linux 部署固定为公司红区。");
  }
  return { verb, action, flags, zone, mode, root: flags.get("root"), policy: flags.has("wait") ? "wait" : flags.has("force") ? "force" : "idle" };
}

type ZonedInstance = Instance & { zone: Zone };

function options(target: ZonedInstance, mode: Mode) {
  return ["--root", target.productRoot, "--zone", target.zone, "--mode", mode];
}

function logs(target: ZonedInstance) {
  return join(target.productRoot, target.zone, "logs");
}

async function windowsMemory(target: Instance, status: Status, base: string) {
  if (!windows || !status.supervisorPid || !status.pid) return status;
  try {
    const { stdout } = await exec(join(base, `${target.product}-manager.exe`), [
      "memory", "--pids", `${status.supervisorPid},${status.pid}`, "--root", target.productRoot, "--json",
    ], { timeout: 2000, windowsHide: true });
    const result = JSON.parse(stdout) as { ok?: boolean; memoryBytes?: number };
    return { ...status, memoryBytes: result.ok && result.memoryBytes && Number.isSafeInteger(result.memoryBytes) ? result.memoryBytes : null };
  } catch { return { ...status, memoryBytes: null }; }
}

function watermark(flag: string, flags: Map<string, string>) {
  const text = flags.get(flag);
  const value = Number(text);
  if (!text || !/^\d+$/.test(text) || !Number.isSafeInteger(value)) invalid(`--${flag} 需要非负整数。`);
  return value;
}

async function execute(command: Command, target: ZonedInstance, mode: Mode, version: string, base: string, multiple: boolean, yellow?: YellowMaintenance) {
  const { verb, flags, action, policy } = command;
  const args = options(target, mode);
  const { product } = target;
  switch (verb) {
    case "stop": return { status: await stopInstance(target, policy, flags.get("if-generation")) };
    case "start":
    case "restart": {
      if (verb === "restart") await stopInstance(target, policy);
      const { status, started } = await startBackground(target, args, mode);
      return { status: { ...status, started } };
    }
    case "config": {
      const configPath = productConfigPath(target.productRoot);
      const file = flags.get("file");
      let source: string | undefined;
      if (file) source = await readFile(file, "utf8");
      else {
        try {
          // 版本、原文和有效值必须来自同一次读取，否则陈旧表单可能拿到新版写入凭据。
          source = await readConfigSource(configPath, true);
        } catch (error) {
          if (!(error instanceof StartupError && error.reason === "config-unreadable" && errorCode(error.cause) === "ENOENT")) throw error;
          const entries = await readdir(target.productRoot).catch((cause: unknown) => {
            if (errorCode(cause) === "ENOENT") return [];
            throw cause;
          });
          if (entries.length) throw error;
        }
      }
      const text = source ?? "{}";
      // 先按完整文件自身校验；只有家庭配置可按目标区投影，避免拿黄区参数与运行中的红区比较。
      const projection = source === undefined ? args : ["--root", target.productRoot];
      let configured = action === "save"
        ? await saveSettings({ target, base, source: text, restart: flags.has("restart"), policy, expectedRevision: flags.get("expected-revision") })
        : await validateDeploymentConfig(projection, "offline", base, text);
      if (action !== "save" && configured.mode === "home" && configured.zone !== target.zone) {
        configured = await validateDeploymentConfig([...projection, "--zone", target.zone], "offline", base, text);
      }
      const status = await readStatus(target);
      const effective = runtimeValues(configured);
      const pendingRestart = Boolean(status.runtime)
        && (configured.mode !== status.mode || JSON.stringify(effective) !== JSON.stringify(status.runtime));
      return { status, data: {
        configured: parseYaml(text), effective, valid: true, pendingRestart, configuredMode: configured.mode,
        mode: status.mode ?? configured.mode, ...(action === "show" ? { configRevision: configRevision(source) } : {}),
      } };
    }
    case "backup":
    case "restore": {
      const input = flags.get("input");
      const confirmation = ["sent-watermark", "received-watermark", "next-sequence"].some((key) => flags.has(key));
      if (multiple) invalid(`${verb} 在家庭模式必须显式指定 --zone。`);
      if (verb === "restore" && (!confirmation ? !input || !flags.has("confirm") : Boolean(input))) {
        invalid("恢复需要 --input 与 --confirm，或三个交接水位参数（不带 --input）。");
      }
      const watermarks = confirmation ? {
        sent: watermark("sent-watermark", flags), received: watermark("received-watermark", flags), next: watermark("next-sequence", flags),
      } : undefined;
      if (confirmation && target.zone !== "yellow") invalid("仅黄区恢复支持校对交接水位。");
      if (verb === "restore" && target.zone === "yellow" && !yellow) throw new Error("此构建未提供黄区恢复能力。");
      const peer = instance({ product, productRoot: target.productRoot, zone: target.zone === "yellow" ? "red" : "yellow" });
      const maintain = async () => {
        if (policy !== "idle") await stopInstance(target, policy);
        return withUnavailableInstance(target, async () => {
          if (verb === "backup") return backupInstance(target, { output: flags.get("output"), offline: true });
          return watermarks ? yellow!.confirmHandoff(target, watermarks)
            : restoreInstance(target, { input: input!, confirm: true, prepareYellow: yellow?.prepareYellow, offline: true });
        });
      };
      const maintenance = await withConfiguration(instance({ product, productRoot: target.productRoot }),
        () => withUnavailableInstance(peer, maintain));
      return { status: await readStatus(target), data: { maintenance } };
    }
    case "doctor": {
      const output = flags.get("output");
      if (multiple && output) invalid("指定导出路径时请同时指定 --zone。");
      const diagnostic = await exportDiagnostics(target, {
        output, version, readStatus: () => readStatus(target),
        readConfig: () => readDeploymentConfig(args, "offline", base),
      });
      return { status: await readStatus(target).catch((): Status => ({ state: "failed", running: false })), data: { diagnostic } };
    }
    default: return { status: await readStatus(target) };
  }
}

async function stopGroup(targets: ZonedInstance[], policy: StopPolicy) {
  const states = await Promise.all(targets.map(readStatus));
  const busy = policy === "idle" && states.some((status) => (status.activeTasks ?? 0) > 0);
  return Promise.allSettled(targets.map(async (target, index) => {
    if (busy) throw new CommandError(3, "tasks-active", "仍有任务运行，请使用 --wait 或 --force。");
    return stopInstance(target, policy, states[index]!.generation);
  }));
}

function print(data: Record<string, unknown>, json: boolean) {
  if (json) process.stdout.write(`${JSON.stringify(data)}\n`);
  else if (data.help) process.stdout.write(`${data.help}\n`);
  else if (data.command === "version") process.stdout.write(`${data.product} ${data.version}\n`);
  else if (data.command === "logs" && data.ok && typeof data.logs === "string") process.stdout.write(`${data.logs}\n`);
  else process.stdout.write(`${JSON.stringify(data, null, 2)}\n`);
}

function inputFailure(error: unknown) {
  return error instanceof StartupError && (error.reason === "invalid-configuration" || error.reason === "invalid-yaml")
    ? new CommandError(2, error.reason, error.message, { cause: error }) : error;
}

export async function runProductCli({ args, version, start, yellowMaintenance }: ProductCliOptions): Promise<void> {
  const product = "aireq";
  const json = args.includes("--json");
  const internal = args[0] === "__worker" || args[0] === "__supervise";
  const base = dirname(process.execPath);
  try {
    if (args[0] === "__worker") { await runWorker(start); return; }
    const command = parse(args);
    const { verb } = command;
    if (verb === "help" || verb === "version") {
      print({ ok: true, command: verb, product, version, running: false, ...(verb === "help" ? { help: `${product} ${help}` } : {}) }, json);
      return;
    }
    let productRoot: string;
    try { productRoot = await resolveProductRoot(command.root, base); }
    catch (error) {
      const startup = new StartupDiagnostics("managed-cli", version, { product });
      startup.operation = verb === "status" || verb === "logs" ? "status" : verb === "stop" ? "stop" : "start";
      startup.stage = "config";
      startup.failure(error);
      throw error;
    }
    const configPath = productConfigPath(productRoot);
    const raw = windows ? await readConfig(configPath, true).catch(() => undefined) : undefined;
    const configuredMode = raw?.mode ?? "company";
    const mode = command.mode ?? configuredMode;
    const zones: Zone[] = command.zone ? [command.zone] : mode === "home" ? ["yellow", "red"] : [windows ? "yellow" : "red"];
    // 仅保存公司配置不会停止家庭红区，管理范围不能只从待生效配置推断。
    if (windows && !command.zone && mode === "company" && ["status", "stop", "restart"].includes(verb)) {
      const red = instance({ product, productRoot, zone: "red" });
      if (configuredMode === "home" || (await readStatus(red)).supervisorPid) zones.push("red");
    }
    const targets = (verb === "config" && !command.zone ? zones.slice(0, 1) : zones)
      .map((zone) => instance({ product, productRoot, zone }));
    if (windows && mode === "company" && command.zone === "red" && !["status", "stop", "config"].includes(verb)) {
      invalid("Windows 公司环境仅支持黄区；请选择 --mode home。");
    }
    if (targets.length > 1 && command.flags.has("if-generation")) invalid("--if-generation 需要通过 --zone 选择单个实例。");
    if (verb === "run" || verb === "__supervise") {
      if (targets.length !== 1) invalid("前台运行需要使用 --zone 选择一个家庭区域。");
      const first = targets[0]!;
      await supervise(first, version, async () => {
        try { return await resolveDeployment(options(first, mode), "offline", base); }
        catch (error) { throw inputFailure(error); }
      }, verb === "run", verb === "run" ? (status) => print({
        ...status, ok: true, command: verb, product, root: productRoot, zone: first.zone, mode, configPath, logs: logs(first),
      }, json) : undefined);
      return;
    }
    // 整组操作先检查两区，全部停妥后才能重新启动；退役红区只停不启。
    const group = targets.length > 1 && (verb === "stop" || verb === "restart");
    const stopped = group ? await stopGroup(targets, command.policy) : undefined;
    const result = await Promise.all(targets.map(async (target, index) => {
      const baseResult = { command: verb, product, root: productRoot, zone: target.zone, mode, configuredMode, version, configPath, logs: logs(target) };
      try {
        const outcome = stopped?.[index];
        if (outcome?.status === "rejected") throw outcome.reason;
        const restart = stopped && verb === "restart" && (mode === "home" || target.zone !== "red");
        if (restart && stopped.some((one) => one.status === "rejected")) {
          throw new CommandError(3, "group-stop-failed", "尚未全部停止，未重新启动。");
        }
        const { status, data } = outcome && !restart ? { status: outcome.value, data: undefined }
          : await execute(restart ? { ...command, verb: "start" } : command, target, mode, version, base, targets.length > 1, yellowMaintenance);
        return { exit: 0, value: { ...baseResult, ...await windowsMemory(target, status, base), ...data, ok: true } };
      } catch (error) {
        const failure = commandFailure(inputFailure(error));
        const launch = verb === "start" || verb === "restart";
        if ((launch || verb === "config") && !failure.startup?.reported) {
          const startup = new StartupDiagnostics("managed-cli", version, target);
          startup.stage = verb === "config" ? "config" : failure.startup?.stage ?? "manager";
          if (failure.startup) startup.writeProjected(failure.startup.stage, failure.startup.detail);
          else startup.failure(error);
        }
        const status = await readStatus(target).catch((): Status => ({ state: "failed", running: false }));
        process.stderr.write(`${product}/${target.zone}: ${failure.message}\n`);
        return { exit: failure.exit, value: { ...baseResult, ...status, ok: false, error: { code: failure.code, message: failure.message } } };
      }
    }));
    const exit = result.find((one) => one.exit === 1)?.exit ?? result.find((one) => one.exit !== 0)?.exit ?? 0;
    process.exitCode = exit;
    const values = result.map(({ value }) => value);
    const running = values.every((value) => value.running || (verb === "restart" && mode === "company" && windows && value.zone === "red"));
    print(values.length === 1 ? values[0]! : { command: verb, ok: exit === 0, running, product, root: productRoot, mode, configuredMode, version, instances: values }, json);
  } catch (error) {
    const failure = commandFailure(inputFailure(error));
    process.exitCode = failure.exit;
    process.stderr.write(`${product}: ${failure.message}\n`);
    if (!internal) print({ ok: false, running: false, product, version, error: { code: failure.code, message: failure.message } }, json);
  }
}
