import { spawn } from "node:child_process";
import { once } from "node:events";
import { appendFile, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "bun:test";
import {
  companyTransferClient,
  reconcileGreeneTransfer,
  submitGreeneTransfer,
  type GreeneTransferCheckpoint,
} from "../../../packages/server/src/aireq/greene-transfer.js";

vi.mock("node:child_process", async (original) => {
  const real = await original<typeof import("node:child_process")>();
  return { ...real, spawn: vi.fn(real.spawn) };
});

const childProcess = await vi.importActual<typeof import("node:child_process")>("node:child_process");
// 现场日志每条记录前有“日期 时间 进程号 会话号”前缀。
const sessionPrefix = "2026-12-21 12:01:19 7904 1 ";
const receipt = `${sessionPrefix}响应: 226 Transfer complete.\r\n`;
let root: string;
let options: Parameters<typeof submitGreeneTransfer>[0];
let fixtureExit: Promise<unknown> | undefined;
let fixtureEnded: PromiseWithResolvers<unknown>;

it("公司传输固定使用 GreeneTransClient 标准安装位置", () => {
  const client = companyTransferClient();
  if (process.platform !== "win32") {
    expect(client).toBeNull();
    return;
  }
  expect(client?.executable).toBe("C:\\Program Files (x86)\\GreeneTransClient\\GreeneTransClientTool.exe");
  expect(client?.logPath.endsWith(join("GreeneTrans", "log.txt"))).toBe(true);
});

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "aireq-transfer-"));
  options = {
    executable: join(root, "isolated transfer tool.exe"),
    logPath: join(root, "transfer.log"),
    file: join(root, "handoff & isolated 31d0a6e8.json"),
  };
  fixtureExit = undefined;
  fixtureEnded = Promise.withResolvers();
  await writeFile(options.file, "NON-BUSINESS FIXTURE");
  await writeFile(options.logPath, "");
});

afterEach(async () => {
  await fixtureExit;
  vi.mocked(spawn).mockReset();
  vi.restoreAllMocks();
  await rm(root, { recursive: true, force: true });
});

function stor(file = basename(options.file)) {
  return `${sessionPrefix}命令: STOR ${file}\r\n`;
}

function startFixture(body: string, extra: Pick<typeof options, "signal" | "onCheckpoint"> = {}) {
  vi.mocked<(...args: Parameters<typeof spawn>) => ReturnType<typeof spawn>>(spawn).mockImplementation((executable, args, spawnOptions) => {
    if (executable !== options.executable) throw new Error("Unexpected executable; no real tool may run");
    const child = childProcess.spawn(process.execPath, ["--no-env-file", "-e", `
      import { basename } from "node:path";
      import { appendFileSync, readFileSync, renameSync, writeFileSync } from "node:fs";
      const log = ${JSON.stringify(options.logPath)};
      const [mode, file, hide, ...rest] = ${JSON.stringify(args)};
      if (mode !== "-r" || hide !== "-h" || rest.length || readFileSync(file, "utf8") !== "NON-BUSINESS FIXTURE") {
        process.exit(2);
      }
      const target = ${JSON.stringify(sessionPrefix)} + "命令: STOR " + basename(file) + "\\r\\n";
      const receipt = ${JSON.stringify(receipt)};
      ${body}
    `], spawnOptions ?? {});
    fixtureExit = once(child, "exit").then(fixtureEnded.resolve);
    return child;
  });
  return submitGreeneTransfer({ ...options, ...extra });
}

it("文件参数逐字交给独立进程，只确认提交后唯一匹配的完整序列", async () => {
  await writeFile(options.logPath, stor("older.json") + receipt);
  await expect(startFixture(`
    appendFileSync(log, "2026-12-21 12:01:19 7904 1 命令: STOR another.json\\r\\n" + receipt + target);
    appendFileSync(log, "2026-12-21 12:01:19 7904 1 响应: 150 Opening data connection.\\r\\n" + receipt);
  `)).resolves.toEqual({ status: "confirmed" });
});

it("多行响应续行与追踪记录不污染日志基线", async () => {
  const multiline = ["211-Extensions supported", " SIZE", " MDTM", "211 End"]
    .map((message) => `${sessionPrefix}响应: ${message}\r\n`)
    .join("");
  await writeFile(options.logPath,
    `${sessionPrefix}命令: FEAT\r\n${multiline}`
    + `${sessionPrefix}追踪: upload VERSION_INFO IFA File: /x/VERSION_INFO.log. Result=false.\r\n`);
  await expect(startFixture("appendFileSync(log, target + receipt);"))
    .resolves.toEqual({ status: "confirmed" });
});

it("其他会话在提交前未结束且提交后发生交错，不影响目标回执", async () => {
  await writeFile(options.logPath, "2026-12-21 12:01:19 7904 3 命令: STOR other.json\r\n");
  await expect(startFixture(`
    appendFileSync(log, target + "2026-12-21 12:01:19 7904 3 状态: busy\\r\\n" + receipt);
  `)).resolves.toEqual({ status: "confirmed" });
});

it("并发会话的无关记录不归因到本次传输", async () => {
  await expect(startFixture(`
    appendFileSync(log, "2026-12-21 12:01:19 7904 3 命令: STOR other.json\\r\\n");
    appendFileSync(log, target);
    appendFileSync(log, "2026-12-21 12:01:19 7904 3 响应: 226 Transfer complete.\\r\\n");
    appendFileSync(log, receipt);
  `)).resolves.toEqual({ status: "confirmed" });
});

it("历史同名包不会确认，也不重复提交有旧记录的不可变文件", async () => {
  await writeFile(options.logPath, stor() + receipt);
  const sideEffect = join(root, "submitted");
  await expect(startFixture(`writeFileSync(${JSON.stringify(sideEffect)}, "submitted");`))
    .resolves.toEqual({ status: "unknown", reason: "filename-already-in-log" });
  await expect(Bun.file(sideEffect).exists()).resolves.toBe(false);
});

it("提交前尚未配对的其他传输不能贡献本次的 226", async () => {
  await writeFile(options.logPath, stor("unfinished.json"));
  await expect(startFixture("appendFileSync(log, target + receipt);"))
    .resolves.toEqual({ status: "unknown", reason: "ambiguous-log-baseline" });
});

it.each([
  ["目标在前", `target + "2026-12-21 12:01:19 7904 1 命令: STOR other.json\\r\\n" + receipt + receipt`],
  ["目标在后", `"2026-12-21 12:01:19 7904 1 命令: STOR other.json\\r\\n" + target + receipt + receipt`],
  ["其他传输中止后的 226", `"2026-12-21 12:01:19 7904 1 命令: STOR other.json\\r\\n响应: 426 Transfer aborted.\\r\\n" + target + receipt`],
  ["同名重复", "target + receipt + target + receipt"],
])("%s时不能借用同一会话未归属的 226", async (_case, log) => {
  await expect(startFixture(`appendFileSync(log, ${log});`))
    .resolves.toEqual({ status: "unknown", reason: "ambiguous-log-receipt" });
});

it("以同路径轮转出的新日志不能借用旧区间，即使含匹配记录", async () => {
  await writeFile(options.logPath, stor("older.json") + receipt);
  await expect(startFixture(`
    renameSync(log, log + ".old");
    writeFileSync(log, target + receipt);
  `)).resolves.toEqual({ status: "unknown", reason: "log-discontinuity" });
});

it("同一文件截断并增长超过旧游标时仍拒绝配对", async () => {
  await writeFile(options.logPath, stor("older.json") + receipt);
  await expect(startFixture(`
    writeFileSync(log, "changed history\\r\\n".repeat(20) + target + receipt);
  `)).resolves.toEqual({ status: "unknown", reason: "log-discontinuity" });
});

it("提交前半条记录不会跨越证据起点", async () => {
  await writeFile(options.logPath, stor().trimEnd());
  await expect(startFixture(`appendFileSync(log, "\\r\\n" + receipt);`))
    .resolves.toEqual({ status: "unknown", reason: "incomplete-log-baseline" });
});

it("启动器退出后才写入的响应，必须补全到换行才可确认", async () => {
  const result = startFixture("appendFileSync(log, target + receipt.slice(0, -1));");
  await fixtureEnded.promise;
  await appendFile(options.logPath, "\n");
  await expect(result).resolves.toEqual({ status: "confirmed" });
});

it.each([
  ["无回执", "target"],
  ["半条 226", "target + receipt.trimEnd()"],
  ["只有 226", "receipt"],
  ["另一个文件的 226", `"2026-12-21 12:01:19 7904 1 命令: STOR other.json\\r\\n" + receipt`],
  ["另一会话的 226", `target + "2026-12-21 12:01:19 7904 3 响应: 226 Transfer complete.\\r\\n"`],
])("启动器退出 0 但%s只返回未知", async (_case, log) => {
  let exited = false;
  vi.spyOn(performance, "now").mockImplementation(() => exited ? 31_000 : 0);
  const result = startFixture(`appendFileSync(log, ${log});`);
  await fixtureEnded.promise;
  exited = true;
  await expect(result).resolves.toEqual({ status: "unknown", reason: "receipt-timeout" });
});

it("日志不可用时不凭新建日志宣称成功", async () => {
  await rm(options.logPath);
  await expect(startFixture("writeFileSync(log, target + receipt);"))
    .resolves.toEqual({ status: "unknown", reason: "log-baseline-unavailable" });
});

it("准确对应文件的明确传输失败返回失败，不被独立的 226 覆盖", async () => {
  await expect(startFixture(`
    appendFileSync(log, target + "2026-12-21 12:01:19 7904 1 响应: 550 File refused.\\r\\n" + receipt);
  `)).resolves.toEqual({ status: "failed", reason: "ftp-550" });
});

it("启动失败与已启动后异常退出不同", async () => {
  await expect(submitGreeneTransfer(options)).resolves.toEqual({ status: "failed", reason: "tool-start-failed" });
  await expect(startFixture("process.exit(7);"))
    .resolves.toEqual({ status: "unknown", reason: "tool-exit-unconfirmed" });
});

it("取消已提交的命令不伪造失败或成功", async () => {
  const abort = new AbortController();
  const result = startFixture("appendFileSync(log, target);", { signal: abort.signal });
  await fixtureEnded.promise;
  abort.abort();
  await expect(result).resolves.toEqual({ status: "unknown", reason: "cancelled-after-submit" });
});

it("持久化检查点先于启动；迟到的回执可跨调用确认而不再次启动工具", async () => {
  const abort = new AbortController();
  const saved = join(root, "checkpoint.json");
  const submissions = join(root, "submissions");
  const baseline = "old data outside the witness\r\n".repeat(200) + stor("old.json") + receipt;
  await writeFile(options.logPath, baseline);
  const result = startFixture(`
    if (JSON.parse(readFileSync(${JSON.stringify(saved)}, "utf8")).filename !== basename(file)) process.exit(3);
    appendFileSync(${JSON.stringify(submissions)}, "one submission\\n");
    appendFileSync(log, target);
  `, {
    signal: abort.signal,
    onCheckpoint: (checkpoint) => writeFile(saved, JSON.stringify(checkpoint)),
  });
  await fixtureEnded.promise;
  abort.abort();
  await expect(result).resolves.toEqual({ status: "unknown", reason: "cancelled-after-submit" });

  const checkpoint: GreeneTransferCheckpoint = JSON.parse(await readFile(saved, "utf8"));
  const original = { logPath: options.logPath, file: options.file, checkpoint };
  await expect(reconcileGreeneTransfer(original)).resolves.toEqual({ status: "unknown", reason: "receipt-missing" });
  await appendFile(options.logPath, receipt);
  await expect(reconcileGreeneTransfer({ ...original, file: join(root, "another.json") }))
    .resolves.toEqual({ status: "unknown", reason: "invalid-checkpoint" });
  await expect(reconcileGreeneTransfer(original)).resolves.toEqual({ status: "confirmed" });
  expect(await readFile(submissions, "utf8")).toBe("one submission\n");

  await writeFile(options.logPath, "Old" + baseline.slice(3) + stor() + receipt);
  await expect(reconcileGreeneTransfer(original)).resolves.toEqual({ status: "unknown", reason: "log-discontinuity" });
  await writeFile(options.logPath, baseline + stor() + receipt);
  await rename(options.logPath, options.logPath + ".old");
  await writeFile(options.logPath, baseline + stor() + receipt);
  await expect(reconcileGreeneTransfer(original)).resolves.toEqual({ status: "unknown", reason: "log-discontinuity" });
});

it("无法持久登记时不允许启动工具", async () => {
  const sideEffect = join(root, "submitted");
  await expect(startFixture(`writeFileSync(${JSON.stringify(sideEffect)}, "submitted");`, {
    onCheckpoint: (checkpoint) => writeFile(join(root, "missing", "checkpoint.json"), JSON.stringify(checkpoint)),
  })).resolves.toEqual({ status: "failed", reason: "checkpoint-save-failed" });
  await expect(Bun.file(sideEffect).exists()).resolves.toBe(false);
});

it("持久化期间日志在提交前增长，不以旧检查点启动工具", async () => {
  const sideEffect = join(root, "submitted-after-drift");
  await expect(startFixture(`writeFileSync(${JSON.stringify(sideEffect)}, "submitted");`, {
    onCheckpoint: () => appendFile(options.logPath, stor("before-launch.json") + receipt),
  })).resolves.toEqual({ status: "failed", reason: "log-baseline-moved" });
  await expect(Bun.file(sideEffect).exists()).resolves.toBe(false);
});
