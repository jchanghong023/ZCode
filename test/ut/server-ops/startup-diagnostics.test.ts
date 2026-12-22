import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "bun:test";

// StartupDiagnostics 向 fd 2 同步写协议行；拦截 node:fs 的 writeSync 以便在进程内断言，
// 其余 fs 函数保持原实现（临时目录、落盘文件仍是真实文件系统行为）。
const stderrCapture = vi.hoisted(() => ({ lines: [] as string[] }));
vi.mock("node:fs", async (importOriginal) => {
  const original = (await importOriginal()) as {
    writeSync: (fd: number, data: string, ...rest: unknown[]) => number;
    [key: string]: unknown;
  };
  return {
    ...original,
    writeSync(fd: number, data: string, ...rest: unknown[]) {
      if (fd === 2) stderrCapture.lines.push(String(data));
      return original.writeSync(fd, data, ...rest);
    },
  };
});

import {
  StartupDiagnostics,
  StartupError,
} from "../../../packages/server/src/production/startup-diagnostics.js";

let root: string;

function startupLogPath(): string {
  return join(root, process.platform === "win32" ? "AIReq" : "aireq", "startup.log");
}

function persistedLines(): string[] {
  if (!existsSync(startupLogPath())) return [];
  return readFileSync(startupLogPath(), "utf8").split("\n").filter(Boolean);
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "aireq-diagnostics-"));
  stderrCapture.lines.length = 0;
  if (process.platform === "win32") vi.stubEnv("LOCALAPPDATA", root);
  else vi.stubEnv("XDG_STATE_HOME", root);
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

it("write() 输出受控字段的协议行，不泄漏错误消息原文", () => {
  const diagnostics = new StartupDiagnostics("offline", "aireq/9.9.9 test");
  diagnostics.stage = "config";
  diagnostics.operation = "install";
  diagnostics.write(
    "config",
    new StartupError(
      "invalid-configuration",
      "C:\\private\\secrets\\aireq.yaml: token=do-not-print-this",
    ),
  );
  const lines = persistedLines();
  expect(lines).toHaveLength(1);
  const fields = lines[0]!.split("\t");
  expect(fields[0]).toBe("AIReq-DIAGNOSTIC/1");
  expect(Number.isNaN(Date.parse(fields[1]!))).toBe(false);
  expect(fields).toContain("version=aireq/9.9.9 test");
  expect(fields).toContain("origin=offline");
  expect(fields).toContain("operation=install");
  expect(fields).toContain("stage=config");
  expect(fields).toContain(`pid=${process.pid}`);
  expect(fields).toContain("kind=StartupError");
  expect(fields).toContain("reason=invalid-configuration");
  expect(fields).toContain("code=INVALID_CONFIG");
  expect(lines[0]).not.toContain("do-not-print-this");
  expect(lines[0]).not.toContain("private");
  // stderr 出口与落盘行一致。
  expect(stderrCapture.lines).toEqual([`${lines[0]}\n`]);
});

it("log-init/log-flush 阶段把 operation 覆盖为 write-log，并映射全部受控 reason 码", () => {
  const diagnostics = new StartupDiagnostics("source-api", "v1");
  diagnostics.operation = "start";
  diagnostics.write("log-init", new StartupError("log-file-truncated", "x"));
  diagnostics.write("log-flush", new StartupError("duplicate-yaml-key", "x"));
  diagnostics.write("db", new StartupError("service-zone-mismatch", "x"));
  const lines = persistedLines();
  expect(lines).toHaveLength(3);
  expect(lines[0]).toContain("\toperation=write-log\tstage=log-init\t");
  expect(lines[0]).toContain("\treason=log-file-truncated\tcode=LOG_FILE_TRUNCATED");
  expect(lines[1]).toContain("\toperation=write-log\tstage=log-flush\t");
  expect(lines[1]).toContain("\treason=duplicate-yaml-key\tcode=DUPLICATE_YAML_KEY");
  expect(lines[2]).toContain("\toperation=start\tstage=db\t");
  expect(lines[2]).toContain("\treason=service-zone-mismatch\tcode=SERVICE_ZONE_MISMATCH");
});

it("cause 带 OS 错误码时优先使用 cause 码，并记录 causeReason", () => {
  const cause = Object.assign(new Error("no such file at /private/path"), { code: "ENOENT" });
  const error = new StartupError("config-unreadable", "wrapper", { cause });
  const diagnostics = new StartupDiagnostics("offline", "v1");
  diagnostics.write("config", error);
  const line = persistedLines()[0]!;
  expect(line).toContain("\treason=config-unreadable\tcode=ENOENT\t");
  expect(line).toContain("causeReason=not-found");
  expect(line).not.toContain("private/path");
});

it("普通 Error 走 diagnosticError 投影：只保留受控 code/reason，不含消息与路径", () => {
  const diagnostics = new StartupDiagnostics("offline", "v1");
  const cause = Object.assign(new Error("disk full on F:/private/work"), { code: "ENOSPC" });
  diagnostics.write("db", new Error("outer wrapper text", { cause }));
  const line = persistedLines()[0]!;
  expect(line).toContain("\tkind=Error\t");
  expect(line).toContain("\treason=unclassified\t");
  expect(line).not.toContain("\tcode=");
  expect(line).toContain("causeReason=no-space-left\tcauseCode=ENOSPC");
  expect(line).not.toContain("private");
  expect(line).not.toContain("outer wrapper");
});

it("cause 本身是 StartupError 时解包到内层原因", () => {
  const inner = new StartupError("service-conflict", "inner secret detail");
  const outer = new Error("wrapper", { cause: inner });
  const diagnostics = new StartupDiagnostics("offline", "v1");
  diagnostics.write("conflict", outer);
  const line = persistedLines()[0]!;
  expect(line).toContain("\tkind=StartupError\t");
  expect(line).toContain("\treason=service-conflict\tcode=SERVICE_CONFLICT");
  expect(line).not.toContain("inner secret");
});

it("子进程字段按存在性输出：exit=0 保留、pid=0 与空 signal 省略、commandExit 保留", () => {
  const diagnostics = new StartupDiagnostics("source-launcher", "v1");
  diagnostics.write(
    "web-exit",
    new StartupError("unexpected-child-exit", "x", { commandExit: 7 }),
    { pid: 4242, exit: 0, signal: null },
  );
  diagnostics.write("api-exit", new StartupError("unexpected-child-exit", "x"), {
    pid: 0,
    exit: null,
    signal: "SIGTERM",
  });
  const [first, second] = persistedLines();
  expect(first).toContain("\tcommandExit=7\t");
  expect(first).toContain("\tchildPid=4242\t");
  expect(first).toContain("\texit=0");
  expect(first).not.toContain("signal=");
  expect(second).not.toContain("childPid=");
  expect(second).not.toContain("\texit=");
  expect(second).toContain("\tsignal=SIGTERM");
});

it("failure() 只报告第一次失败，之后的失败被吞掉", () => {
  const diagnostics = new StartupDiagnostics("offline", "v1");
  diagnostics.stage = "listen";
  diagnostics.failure(new StartupError("service-not-ready", "first"));
  diagnostics.stage = "shutdown";
  diagnostics.failure(new StartupError("invalid-yaml", "second should be dropped"));
  const lines = persistedLines();
  expect(lines).toHaveLength(1);
  expect(lines[0]).toContain("\tstage=listen\t");
  expect(lines[0]).toContain("\treason=service-not-ready");
});

it("managed-worker 不落独立诊断文件，但仍写 stderr", () => {
  const diagnostics = new StartupDiagnostics("managed-worker", "v1");
  diagnostics.write("db", new StartupError("invalid-configuration", "x"));
  expect(existsSync(startupLogPath())).toBe(false);
  expect(stderrCapture.lines).toHaveLength(1);
  expect(stderrCapture.lines[0]).toContain("\torigin=managed-worker\t");
});

it("独立诊断落盘失败时 write() 不抛错，stderr 仍输出协议行", () => {
  // 让状态目录的父级是一个普通文件，mkdirSync 必然失败。
  const blocker = join(root, "blocker");
  writeFileSync(blocker, "not a directory");
  if (process.platform === "win32") vi.stubEnv("LOCALAPPDATA", blocker);
  else vi.stubEnv("XDG_STATE_HOME", blocker);
  const diagnostics = new StartupDiagnostics("offline", "v1");
  expect(() => diagnostics.write("config", new StartupError("invalid-yaml", "x"))).not.toThrow();
  expect(stderrCapture.lines).toHaveLength(1);
  expect(stderrCapture.lines[0]).toContain("\treason=invalid-yaml\t");
});

it("printCliError 仅在 config/dirs 阶段或 managed-cli 输出，且转义换行防伪造协议", () => {
  const diagnostics = new StartupDiagnostics("offline", "v1");
  const error = new Error("第一行 secret\n第二行伪造 AIReq-DIAGNOSTIC/1\ttabbed\r回车");

  diagnostics.stage = "entry";
  diagnostics.printCliError(error);
  expect(stderrCapture.lines).toEqual([]);

  diagnostics.stage = "config";
  diagnostics.printCliError(error);
  expect(stderrCapture.lines).toEqual([
    `第一行 secret\\n第二行伪造 AIReq-DIAGNOSTIC/1\ttabbed\\r回车\n`,
  ]);
  // CLI 文案不进入落盘诊断。
  expect(persistedLines()).toEqual([]);
});

it("printCliError 对 managed-cli 保留原始多行消息，对 managed-worker 与非 Error 静默", () => {
  const cli = new StartupDiagnostics("managed-cli", "v1");
  cli.stage = "entry";
  cli.printCliError(new Error("line one\nline two"));
  expect(stderrCapture.lines).toEqual(["line one\nline two\n"]);

  const worker = new StartupDiagnostics("managed-worker", "v1");
  worker.stage = "config";
  worker.printCliError(new Error("never printed"));
  worker.printCliError("not an error");
  expect(stderrCapture.lines).toEqual(["line one\nline two\n"]);
});
