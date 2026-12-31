import { afterEach, beforeEach, expect, it, vi } from "bun:test";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServiceLogger, diagnosticError } from "@zcode/services/logger";
import { exportDiagnostics } from "../../../packages/server/src/production/maintenance/diagnostics.js";
import { initializeConfig } from "../../../packages/server/src/production/product-config.js";
import { startServiceLogs } from "../../../packages/server/src/production/service-logs.js";
import { StartupDiagnostics, StartupError } from "../../../packages/server/src/production/startup-diagnostics.js";
import { isolatedManagement } from "./managed-process.js";

let sandbox: string;
const target = { product: "aireq", zone: "yellow" } as const;
beforeEach(async () => {
  sandbox = await mkdtemp(join(tmpdir(), "aireq-doctor-"));
  vi.stubEnv(process.platform === "win32" ? "LOCALAPPDATA" : "XDG_STATE_HOME", join(sandbox, "state"));
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(sandbox, { recursive: true, force: true });
});

it("默认导出不占用空根，首次配置成功后再写入产品诊断目录", async () => {
  const productRoot = join(sandbox, "product");
  await mkdir(productRoot);
  const before = await exportDiagnostics({ ...target, productRoot });
  expect(JSON.parse(await readFile(before.path, "utf8")).zone).toBe("yellow");
  expect(await readdir(productRoot)).toEqual([]);
  expect(await initializeConfig(join(productRoot, "aireq.yaml"), "product: aireq\n")).toBe(true);
  const after = await exportDiagnostics({ ...target, productRoot });
  expect(after.path.startsWith(join(productRoot, "diagnostics"))).toBe(true);
});

it("运行依赖只检查生效路径、离线库和实际 SDK 观测；停机不沿用观测", async () => {
  const productRoot = join(sandbox, "product");
  const root = join(productRoot, "yellow");
  await mkdir(root, { recursive: true });
  const file = join(root, "clouddragon.sqlite");
  await writeFile(file, "PRIVATE");
  const checkedAt = "2026-01-01T01:00:00.000Z";
  const readConfig = () => ({ workspace: file, exchange: root, cloud: "disabled" });
  const modelProbe = { available: true, checkedAt, modelId: "PRIVATE" };
  const running = await exportDiagnostics({ ...target, productRoot }, {
    readConfig, readStatus: () => ({ running: true, runtime: { workspace: root, exchange: file, cloud: "mock" }, modelProbe }),
  });
  const text = await readFile(running.path, "utf8");
  expect(text).not.toContain("PRIVATE");
  expect(JSON.parse(text).dependencies).toMatchObject({
    workspace: { available: true, source: "running-host" },
    exchange: { available: false, reason: "not-a-directory" },
    cloud: { mode: "mock", source: "offline-database", available: true, checkedAt: expect.any(String) },
    models: { source: "host-sdk-default-model", checkedAt, available: true },
  });
  const stopped = await exportDiagnostics({ ...target, productRoot }, {
    readConfig, readStatus: () => ({ running: false, modelProbe }),
  });
  expect(JSON.parse(await readFile(stopped.path, "utf8")).dependencies).toMatchObject({
    workspace: { source: "saved-config", available: false }, exchange: { available: true },
    cloud: { reason: "disabled" }, models: { source: "not-probed", reason: "host-stopped" },
  });
});

it("运行中导出诊断区分未生效的配置与工作进程实际观察，停机后不沿用旧结果", async () => {
  const host = await isolatedManagement();
  try {
    expect((await host.run("doctor")).exit).toBe(0);
    expect((await host.run("start")).exit).toBe(0);
    // 不重启，仅把配置指向一个尚未创建的工作目录。
    await writeFile(join(host.root, "aireq.yaml"), "workspace: pending-workspace\n");
    const exportReport = async (name: string) => {
      const path = join(host.directory, name);
      expect((await host.run("doctor", "--output", path)).exit).toBe(0);
      return JSON.parse(await readFile(path, "utf8")).dependencies;
    };
    expect(await exportReport("running.json")).toMatchObject({
      workspace: { available: true, source: "running-host" },
      models: { available: false, checkedAt: "2026-02-01T12:00:00.000Z", reason: "not-configured" },
    });
    expect((await host.run("stop")).exit).toBe(0);
    expect(await exportReport("stopped.json")).toMatchObject({
      workspace: { available: false, source: "saved-config" },
      models: { source: "not-probed", reason: "host-stopped" },
    });
  } finally {
    await host.cleanup();
  }
});

it("导出保留交接接收、落地、排空拒绝和输入失败的阶段、编号及受控原因", async () => {
  const instance = { ...target, zone: "red" as const, productRoot: join(sandbox, "product") };
  const root = join(instance.productRoot, instance.zone);
  await mkdir(root, { recursive: true });
  const startup = new StartupDiagnostics("offline", "aireq/1.2.3", instance);
  const stop = startServiceLogs(root, startup, instance)!;
  try {
    const exchange = createServiceLogger("aireq.exchange");
    exchange.warn(undefined, "Transfer receive step failed", {
      operation: "receive", stage: "promote", sequence: 6, error: diagnosticError({ code: "EPERM" }),
    });
    exchange.warn(undefined, "Transfer document awaiting retry", {
      operation: "land", stage: "write-document", sequence: 1,
      error: { code: "BUSINESS_RULE_VIOLATION", reason: "document-path-occupied" },
    });
    exchange.warn(undefined, "Transfer admission failed", {
      operation: "send", stage: "admission", error: diagnosticError({ code: "BUSINESS_RULE_VIOLATION" }),
    });
    const session = createServiceLogger("omp-session");
    session.warn(undefined, "OMP input admission failed", {
      operation: "admit-input", stage: "prepare-native-input", error: { reason: "requirement-basis-not-landed" },
    });
    session.warn(undefined, "OMP delivered input projection failed", {
      operation: "steer", stage: "persist-delivered-input", error: diagnosticError({ code: "SQLITE_IOERR" }),
    });
    createServiceLogger("aireq.project-settings").warn(undefined, "Project directory rejected", {
      operation: "projects.saveRepository", stage: "validate-zone-directory", reason: "cross-zone-overlap",
    });
  } finally { stop(); }
  const { path } = await exportDiagnostics(instance);
  expect(JSON.parse(await readFile(path, "utf8")).logs.warn.records).toMatchObject([
    { operation: "receive", stage: "promote", sequence: 6, code: "EPERM", reason: "permission-denied" },
    { operation: "land", stage: "write-document", sequence: 1, reason: "document-path-occupied" },
    { operation: "send", stage: "admission", reason: "business-rule-rejected" },
    { operation: "admit-input", stage: "prepare-native-input", reason: "requirement-basis-not-landed" },
    { operation: "steer", stage: "persist-delivered-input", code: "SQLITE_IOERR" },
    { operation: "projects.saveRepository", stage: "validate-zone-directory", reason: "cross-zone-overlap" },
  ]);
});

it("只探测本地云龙，不创建缺失的库，不将历史错误冒充当前探测，保留受控错误链", async () => {
  const productRoot = join(sandbox, "product");
  const instance = { ...target, productRoot };
  const root = join(productRoot, "yellow");
  await mkdir(root, { recursive: true });
  const startup = new StartupDiagnostics("offline", "aireq/1.2.3", instance);
  startup.write("config", new StartupError("invalid-yaml", "PRIVATE"));
  const stop = startServiceLogs(root, startup, instance)!;
  try {
    createServiceLogger("clouddragon").warn(undefined, "PRIVATE", {
      operation: "ir.update", stage: "exit", reason: "process-exited", exitCode: 2, cliError: diagnosticError({ status: 403 }),
    });
    createServiceLogger("omp-models").warn(undefined, "PRIVATE", {
      operation: "discover-models", stage: "bind-session-preset", error: diagnosticError({ code: "EIO", cause: { code: "EACCES" } }),
    });
  } finally { stop(); }
  vi.stubEnv("PATH", sandbox);
  const real = await exportDiagnostics(instance, { readConfig: () => ({ cloud: "real" }) });
  const text = await readFile(real.path, "utf8");
  expect(text).not.toContain("PRIVATE");
  expect(JSON.parse(text)).toMatchObject({
    dependencies: { cloud: { source: "doctor-path", reason: "not-found" }, models: { source: "not-probed" } },
    logs: {
      startup: { records: [{ stage: "config", code: "INVALID_YAML" }] },
      warn: { records: [
        { operation: "ir.update", stage: "exit", reason: "process-exited", exitCode: 2, code: "403" },
        { operation: "discover-models", stage: "bind-session-preset", code: "EIO", causeCode: "EACCES", causeReason: "permission-denied" },
      ] },
    },
  });
  const mock = await exportDiagnostics(instance, { readConfig: () => ({ cloud: "mock" }) });
  expect(JSON.parse(await readFile(mock.path, "utf8")).dependencies.cloud).toMatchObject({ available: false, reason: "not-found" });
  expect(await readdir(root)).not.toContain("clouddragon.sqlite");
});
