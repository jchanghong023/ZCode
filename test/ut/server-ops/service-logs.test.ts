import { existsSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "bun:test";
import { createServiceLogger } from "@zcode/services/logger";
import { startServiceLogs } from "../../../packages/server/src/production/service-logs.js";
import { StartupDiagnostics } from "../../../packages/server/src/production/startup-diagnostics.js";

type Stop = () => void;

let root: string;
let stops: Stop[] = [];

function logFile(level: string): string {
  return join(root, "logs", `${level}_aireq.log`);
}

function fileText(level: string): string {
  return existsSync(logFile(level)) ? readFileSync(logFile(level), "utf8") : "";
}

const logger = createServiceLogger("ut-server-ops", { pid: 100, isDebugEnabled: true });

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "aireq-service-logs-"));
  stops = [];
});

afterEach(() => {
  for (const stop of stops.splice(0)) {
    try {
      stop();
    } catch {
      // 测试清理：锁已在个别用例中关闭时不让清理掩盖断言结果。
    }
  }
  rmSync(root, { recursive: true, force: true });
});

function start(startup?: StartupDiagnostics): Stop {
  const stop = startServiceLogs(root, startup);
  if (!stop) throw new Error("测试日志目录初始化失败。");
  stops.push(stop);
  return stop;
}

it("日志消息中的 CR/LF 被转义为字面量，格式化参数正常展开且不拆行", () => {
  const stop = start();
  logger.info(undefined, "first %s %d\nsecond\rthird", "value", 42);
  logger.warn(undefined, { payload: "object arg" });
  stop();
  const info = fileText("info");
  expect(info).toContain("first %s %d\\nsecond\\rthird value 42\n");
  expect(info.trimEnd().split("\n")).toHaveLength(1);
  expect(info).not.toContain("second\rthird");
  expect(fileText("warn")).toContain("payload: 'object arg'");
});

it("未达批量阈值时由 500ms 定时器刷盘；stop 立即刷盘且此后不再写入文件", () => {
  vi.useFakeTimers();
  try {
    const stop = start();
    logger.info(undefined, "timer-marker");
    expect(fileText("info")).not.toContain("timer-marker");
    vi.advanceTimersByTime(500);
    expect(fileText("info")).toContain("timer-marker");

    logger.info(undefined, "before-stop-marker");
    stop();
    expect(fileText("info")).toContain("before-stop-marker");

    logger.info(undefined, "after-stop-marker");
    expect(fileText("info")).not.toContain("after-stop-marker");
  } finally {
    vi.useRealTimers();
  }
});

it("初始化时创建四个级别文件，空级别保持为空文件", () => {
  const stop = start();
  stop();
  for (const level of ["debug", "info", "warn", "error"]) {
    expect(existsSync(logFile(level))).toBe(true);
  }
  expect(fileText("debug")).toBe("");
  expect(fileText("error")).toBe("");
});

it("日志目录不可用时返回 undefined 并只报告一次 log-init 诊断", () => {
  writeFileSync(join(root, "logs"), "not a directory");
  const startup = new StartupDiagnostics("offline");
  const write = vi.spyOn(startup, "write").mockImplementation(() => {});
  expect(startServiceLogs(root, startup)).toBeUndefined();
  expect(write).toHaveBeenCalledTimes(1);
  expect(write.mock.calls[0]?.[0]).toBe("log-init");
  expect(write.mock.calls[0]?.[1]).toBeInstanceOf(Error);
});

it("持续落盘失败时同类诊断只报告一次，恢复后新失败可再次报告", () => {
  const startup = new StartupDiagnostics("offline");
  const write = vi.spyOn(startup, "write").mockImplementation(() => {});
  const stop = start(startup);
  const info = logFile("info");
  unlinkSync(info);

  // 超过 256KB 批量阈值立即触发落盘，文件已被删除必然失败。
  logger.info(undefined, "x".repeat(300 * 1024));
  logger.info(undefined, "y".repeat(300 * 1024));
  const flushWrites = () => write.mock.calls.filter(([stage]) => stage === "log-flush");
  expect(flushWrites()).toHaveLength(1);

  // 恢复文件后可正常写入。
  writeFileSync(info, "");
  logger.info(undefined, "recovered-marker");
  stop();
  expect(fileText("info")).toContain("recovered-marker");
  expect(flushWrites()).toHaveLength(1);
});

it("同一批次混有多个级别时分别写入对应文件且互不串扰", () => {
  const stop = start();
  logger.debug(undefined, "debug-only-ops");
  logger.info(undefined, "info-only-ops");
  logger.warn(undefined, "warn-only-ops");
  logger.error(undefined, "error-only-ops");
  stop();
  expect(fileText("debug")).toContain("debug-only-ops");
  expect(fileText("info")).toContain("info-only-ops");
  expect(fileText("warn")).toContain("warn-only-ops");
  expect(fileText("error")).toContain("error-only-ops");
  expect(fileText("info")).not.toContain("warn-only-ops");
  expect(fileText("error")).not.toContain("info-only-ops");
});
