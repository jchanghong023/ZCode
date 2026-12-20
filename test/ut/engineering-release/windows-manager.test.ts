import { spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildWindowsManager } from "../../../scripts/windows/manager.js";

describe.skipIf(process.platform !== "win32" || process.arch !== "x64")("Windows management executable", () => {
  let directory: string;
  beforeAll(async () => {
    directory = await mkdtemp(join(tmpdir(), "windows-manager-test-"));
    await Promise.all((["aireq", "omp-chat"] as const).map((product) => buildWindowsManager({
      product,
      version: "0.0.0-test",
      output: join(directory, `${product}-manager.exe`),
    })));
  });
  afterAll(async () => {
    if (directory) await rm(directory, { recursive: true, force: true });
  });

  function run(product: "aireq" | "omp-chat", ...args: string[]) {
    const result = spawnSync(join(directory, `${product}-manager.exe`), [...args, "--json"], {
      windowsHide: true, encoding: "utf8", timeout: 4000,
    });
    if (result.error) throw result.error;
    return { status: result.status, body: JSON.parse(result.stdout) };
  }

  it("reports an invalid explicit root through redirected UTF-8 output without opening a window", () => {
    const result = run("aireq", "status", "--root", "relative data");
    expect(result).toMatchObject({ status: 2, body: { ok: false, error: { code: "invalid-arguments", message: expect.stringContaining("绝对路径") } } });
  });

  it("rejects team-only targeting for personal deployments", () => {
    const result = run("omp-chat", "status", "--root", join(directory, "personal data"), "--zone", "yellow");
    expect(result).toMatchObject({ status: 2, body: { ok: false, error: { code: "invalid-arguments", message: expect.stringContaining("AIReq") } } });
  });

  it("does not report that either family server is ready when the business executable is missing", () => {
    const result = run("aireq", "status", "--root", join(directory, "family data"), "--mode", "home");
    expect(result).toMatchObject({ status: 1, body: { ok: false, running: false, instances: [
      { zone: "yellow", running: false, error: { code: "backend-unavailable" } },
      { zone: "red", running: false, error: { code: "backend-unavailable" } },
    ] } });
  });

  it("reports unavailable memory rather than zero when no process owns the supplied PID", () => {
    const result = run("omp-chat", "memory", "--root", join(directory, "personal data"), "--pids", "2147483647");
    expect(result).toEqual({ status: 0, body: { ok: true, memoryBytes: null } });
  });
});
