import { execFile } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, expect, it } from "vitest";

const limit = 50 * 1024 * 1024;
const retain = 40 * 1024 * 1024;
let root: string;
let logs: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "aireq-logs-"));
  logs = join(root, "logs");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

async function run(body: string) {
  await promisify(execFile)(
    process.execPath,
    [
      "-e",
      `import { startServiceLogs } from './packages/server/src/production/service-logs.ts';
     import { createServiceLogger } from '@zcode/services/logger';
     const logger = createServiceLogger('ut', { pid: 100, isDebugEnabled: true });
     const stop = startServiceLogs(${JSON.stringify(root)});
     ${body}`,
    ],
    {
      maxBuffer: limit + 1024,
      env: { ...process.env, LOCALAPPDATA: root, XDG_STATE_HOME: root },
    },
  );
}

function startupLog() {
  return join(root, process.platform === "win32" ? "AIReq" : "aireq", "startup.log");
}

it("文件日志初始化失败时，独立的默认诊断在进程继续服务前即可读取", async () => {
  writeFileSync(logs, "not a directory");
  await run(`
     import { readFileSync } from "node:fs";
     const log = readFileSync(${JSON.stringify(startupLog())}, "utf8");
     if (!log.includes("stage=log-init")) throw new Error("未立即写入启动诊断");
     logger.info(undefined, "服务仍可继续执行");
  `);
  const log = readFileSync(startupLog(), "utf8");
  expect(log).toContain("\torigin=offline\toperation=write-log\tstage=log-init\t");
  expect(log).toMatch(/\tcode=(?:EEXIST|ENOTDIR)\b/);
  expect(log).not.toContain(root);
});

it("运行中日志批次落盘失败时，独立诊断即时记录且后续批次仍可落盘", async () => {
  const info = join(logs, "info_aireq.log");
  await run(`
     import { readFileSync, rmSync, writeFileSync } from "node:fs";
     const info = ${JSON.stringify(info)};
     const failed = ${JSON.stringify(startupLog())};
     rmSync(info);
     logger.info(undefined, "private-payload-marker".repeat(12000));
     if (!readFileSync(failed, "utf8").includes("stage=log-flush")) {
       throw new Error("未立即写入独立诊断");
     }
     writeFileSync(info, "");
     logger.info(undefined, "重建日志后的第一条");
     stop();
  `);
  const log = readFileSync(startupLog(), "utf8");
  expect(log).toContain("\torigin=offline\toperation=write-log\tstage=log-flush\t");
  expect(log).toContain("\treason=not-found\tcode=ENOENT");
  expect(log).not.toContain(root);
  expect(log).not.toContain("private-payload-marker");
  expect(readFileSync(info, "utf8")).toContain("重建日志后的第一条");
});

it("并发进程与重启共享四个文件，记录只写入对应级别", async () => {
  const levels = ["debug", "error", "info", "warn"];
  const write = (id: number) =>
    run(`for (const level of ${JSON.stringify(levels)}) {
    logger[level](undefined, level + '-${id}');
  }`);
  await Promise.all([write(1), write(2), write(3)]);
  await write(4);
  expect(readdirSync(logs).sort()).toEqual(levels.map((level) => `${level}_aireq.log`));
  for (const level of levels) {
    const text = readFileSync(join(logs, `${level}_aireq.log`), "utf8");
    const messages = text
      .trimEnd()
      .split("\n")
      .map((line) => line.split(" ").at(-1));
    expect(messages.sort()).toEqual([1, 2, 3, 4].map((id) => `${level}-${id}`));
  }
});

it("追加恰好达到 50 MB 时保留最新 40 MB，随后直接追加", async () => {
  await run(`logger.info(undefined, '最新'); stop();`);
  const path = join(logs, "info_aireq.log");
  const bytes = readFileSync(path).length;
  const retained = "保留" + "x".repeat(retain - bytes - 7) + "\n";
  writeFileSync(path, "a".repeat(limit - retain - 1) + "\n" + retained);
  await run(`logger.info(undefined, '最新'); stop();`);
  const result = readFileSync(path);
  expect(result.length).toBe(retain);
  expect(result.subarray(0, 6).toString()).toBe("保留");
  expect(result.subarray(-7).toString()).toBe("最新\n");
  await run(`logger.info(undefined, '追加'); stop();`);
  expect(statSync(path).size).toBe(retain + bytes);
  expect(readdirSync(logs)).toHaveLength(4);
});

it("单条超长中文保留有效 UTF-8 尾部，换行不拆分成多条日志", async () => {
  mkdirSync(logs);
  const path = join(logs, "info_aireq.log");
  writeFileSync(path, "old\n");
  await run(`logger.info(undefined, '汉'.repeat(${Math.ceil(limit / 3)}) + '\\n末尾'); stop();`);
  const result = readFileSync(path);
  expect(result.length).toBeLessThanOrEqual(retain);
  expect(result.length).toBeGreaterThan(retain - 3);
  const text = new TextDecoder("utf-8", { fatal: true }).decode(result);
  expect(text.endsWith("\\n末尾\n")).toBe(true);
});
