import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, expect, it, vi } from "bun:test";
import { startLeaseDaemon } from "../../st/launcher/backend.js";

// 只替换子进程边界；真实 SDK 的启动与租约握手由 ST 验收。
const transport = vi.hoisted(() => ({ spawn: vi.fn(), execFile: vi.fn() }));
vi.mock(import("node:child_process"), async (load) => {
  const actual = await load();
  return {
    ...actual,
    spawn: transport.spawn,
    execFile: Object.assign(transport.execFile, { __promisify__: actual.execFile.__promisify__ }),
  };
});

class FixtureChild extends EventEmitter {
  readonly stdout = new PassThrough();
  readonly pid = 12345;
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;
  exit(code: number) {
    this.exitCode = code;
    this.emit("exit", code, null);
  }
}

let child: FixtureChild;
beforeEach(() => {
  vi.useFakeTimers();
  child = new FixtureChild();
  transport.spawn.mockReturnValue(child);
  transport.execFile.mockImplementation((_file, _args, _options, done) => {
    child.exit(1);
    done(null, "", "");
  });
  vi.spyOn(process, "kill").mockImplementation(() => {
    child.exit(1);
    return true;
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.resetAllMocks();
});

it("keeps the SDK setup outside the lease handshake deadline and reaps a ready daemon", async () => {
  const pending = startLeaseDaemon("fixture.ts", {});
  const resolved = expect(pending).resolves.toBeTypeOf("function");
  await vi.advanceTimersByTimeAsync(29_000);
  child.stdout.write("daemon-starting\n");
  await vi.advanceTimersByTimeAsync(19_000);
  child.stdout.write("daemon-ready\n");
  await resolved;
  const stop = await pending;
  await stop();
  expect(child.exitCode).toBe(1);
  expect(child.stdout.destroyed).toBe(true);
});

it("times out and reaps a daemon that does not finish its actual handshake", async () => {
  const pending = startLeaseDaemon("fixture.ts", {});
  const failure = expect(pending).rejects.toThrow("OMP 租约守护进程握手超时");
  child.stdout.write("daemon-starting\n");
  await vi.advanceTimersByTimeAsync(19_000);
  child.stdout.write("daemon-starting\n");
  await vi.advanceTimersByTimeAsync(1_000);
  await failure;
  expect(child.stdout.destroyed).toBe(true);
});

it("reports an SDK preparation failure even if it did not reach the daemon stage", async () => {
  const pending = startLeaseDaemon("fixture.ts", {});
  const failure = expect(pending).rejects.toThrow("OMP SDK 归档准备失败：子进程退出（7）");
  child.exit(7);
  await failure;
  expect(child.stdout.destroyed).toBe(true);
});

it.each([false, true])("reaps the daemon child on interruption (handshake started: %s)", async (started) => {
  const interrupt = new AbortController();
  const pending = startLeaseDaemon("fixture.ts", {}, interrupt.signal);
  const failure = expect(pending).rejects.toThrow("验收已中断");
  if (started) child.stdout.write("daemon-starting\n");
  interrupt.abort(new Error("验收已中断"));
  await failure;
  expect(child.exitCode).toBe(1);
  expect(child.stdout.destroyed).toBe(true);
});
