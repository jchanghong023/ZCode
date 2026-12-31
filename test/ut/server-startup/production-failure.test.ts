import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "bun:test";
import { startAIReqProduction } from "../../../packages/server/src/production/aireq-host.js";
import { withUnavailableInstance } from "../../../packages/server/src/production/managed-service/runtime.js";
import { instance } from "../../../packages/server/src/production/managed-service/shared.js";
import type { Deployment } from "../../../packages/server/src/production/options.js";
import type { SdkModules } from "../../../packages/server/src/production/omp-sdk.js";
import { ProductionStore } from "../../../packages/server/src/aireq/production-store.js";

let root: string;
let previousExitListeners: Set<(code: number) => void>;
const syntheticSecret = "test-only-token-not-for-output";

function deployment(): Deployment {
  const data = join(root, "data");
  return {
    product: "aireq",
    configPath: join(root, "unused.yaml"),
    zone: "yellow",
    host: "127.0.0.1",
    port: 0,
    webPort: 0,
    root: data,
    workspace: join(data, "work"),
    discussionDirectory: join(data, "discussion"),
    exchange: join(data, "outbox"),
    computer: false,
    cloud: "mock",
    profile: "test-profile",
    appendAdmins: [],
  };
}

function diagnosticPath() {
  return join(root, "diagnostics", process.platform === "win32" ? "AIReq" : "aireq", "startup.log");
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "aireq-production-failure-"));
  previousExitListeners = new Set(process.listeners("exit"));
  vi.stubEnv("LOCALAPPDATA", join(root, "diagnostics"));
  vi.stubEnv("XDG_STATE_HOME", join(root, "diagnostics"));
  vi.stubEnv("ZCODE_OMP_COMPUTER", "test-initial");
  vi.stubEnv("ZCODE_INTERNAL_WEB_PROXY_TOKEN", syntheticSecret);
  vi.stubEnv("OMP_PROFILE", "test-initial");
  vi.stubEnv("ZCODE_CLOUDDRAGON_MODE", "test-initial");
  vi.stubEnv("ZCODE_CLOUDDRAGON_MOCK_DB", "test-initial");
});

afterEach(async () => {
  // No process exits in the test; run just this startup's log finalizer before cleaning its root.
  try {
    for (const listener of process.listeners("exit")) {
      if (!previousExitListeners.has(listener)) {
        process.off("exit", listener);
        listener(0);
      }
    }
  } finally {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    await rm(root, { recursive: true, force: true });
  }
});

it.each([
  { singlePort: true, text: "aireq [--root", banner: "Service commands" },
  { singlePort: false, text: "prod [--root", banner: undefined },
])(
  "prints the requested mode's help without starting the SDK or touching the supplied config",
  async ({ singlePort, text, banner }) => {
    const stdout = vi.spyOn(process.stdout, "write");
    const sdk = vi.fn(async () => {
      throw new Error("help should not load the SDK");
    });
    await expect(
      startAIReqProduction({
        singlePort,
        serviceHelp: banner,
        sdk,
        args: ["--config", join(root, "absent.yaml"), "--help"],
      }),
    ).resolves.toBeUndefined();
    const output = stdout.mock.calls.map(([chunk]) => String(chunk)).join("");
    expect(output).toContain(text);
    if (banner) expect(output).toContain(`${banner}\n${text}`);
    else expect(output).not.toContain("Service commands");
    expect(sdk).not.toHaveBeenCalled();
    await expect(stat(diagnosticPath())).rejects.toMatchObject({ code: "ENOENT" });
  },
);

it("reports unreadable explicit offline configuration at config before calling the SDK", async () => {
  const yaml = join(root, "absent.yaml");
  const sdk = vi.fn(async () => {
    throw new Error("unreadable config should not load the SDK");
  });
  await expect(
    startAIReqProduction({ singlePort: true, sdk, args: ["--config", yaml] }),
  ).rejects.toThrow();
  expect(sdk).not.toHaveBeenCalled();
  const line = await readFile(diagnosticPath(), "utf8");
  expect(line.trimEnd().split("\n")).toHaveLength(1);
  expect(line.split(/\s+/)).toEqual(expect.arrayContaining([
    "origin=offline", "product=aireq", "operation=start", "stage=config",
  ]));
  expect(line).toContain("\treason=config-unreadable\tcode=ENOENT");
  expect(line).not.toContain(yaml);
});

it("refuses to start after an interrupted restore, leaving the original data and marker intact", async () => {
  const productRoot = join(root, "product");
  const config = { ...deployment(), productRoot };
  const original = join(productRoot, ".restore-fixture", "original");
  const marker = join(productRoot, ".restore-incomplete");
  await mkdir(original, { recursive: true });
  await writeFile(join(original, "aireq.yaml"), "preserved configuration");
  await writeFile(marker, ".restore-fixture/original\n");
  const sdk = vi.fn(async () => {
    throw new Error("interrupted restore should not load the SDK");
  });

  await expect(startAIReqProduction({ deployment: config, singlePort: true, sdk }))
    .rejects.toMatchObject({ reason: "restore-incomplete", commandExit: 3 });
  expect(sdk).not.toHaveBeenCalled();
  await expect(stat(config.root)).rejects.toMatchObject({ code: "ENOENT" });
  expect(await readFile(marker, "utf8")).toBe(".restore-fixture/original\n");
  expect(await readFile(join(original, "aireq.yaml"), "utf8")).toBe("preserved configuration");
  expect(await readFile(diagnosticPath(), "utf8")).toContain("\treason=restore-incomplete\t");
});

it("stops at the unavailable discussion directory before touching the workspace or log files", async () => {
  const config = deployment();
  await mkdir(config.root);
  await writeFile(config.discussionDirectory, "preserve-existing-file");
  const sdk = vi.fn(async () => {
    throw new Error("directory failure should not load the SDK");
  });
  await expect(startAIReqProduction({ deployment: config, singlePort: true, sdk })).rejects.toThrow(
    /自由讨论工作目录不可用/,
  );
  expect(sdk).not.toHaveBeenCalled();
  expect(await readFile(config.discussionDirectory, "utf8")).toBe("preserve-existing-file");
  await expect(stat(config.workspace)).rejects.toMatchObject({ code: "ENOENT" });
  await expect(stat(join(config.root, "logs"))).rejects.toMatchObject({ code: "ENOENT" });
  expect(await readFile(diagnosticPath(), "utf8")).toContain("\toperation=start\tstage=dirs\t");
});

it("源码生产实例先启动时，维护不能换入数据，启动失败后才可重新取得写权", async () => {
  const productRoot = join(root, "source");
  const target = instance({ product: "aireq", productRoot, zone: "yellow" });
  const failure = new Error("SDK preparation failed");
  const replacement = vi.fn(async () => "restored");
  const launch = startAIReqProduction({
    args: ["--root", productRoot, "--zone", "yellow", "--mode", "home"],
    singlePort: false,
    staticRoot: new Map(),
    sdk: async () => {
      await expect(withUnavailableInstance(target, replacement)).rejects.toMatchObject({
        code: "instance-busy",
      });
      throw failure;
    },
  });
  await expect(launch).rejects.toBe(failure);
  expect(replacement).not.toHaveBeenCalled();
  await expect(withUnavailableInstance(target, replacement)).resolves.toBe("restored");
});

it("makes offline settings and directories available to SDK setup, then propagates a preparation failure", async () => {
  const config = deployment();
  const sdkError = Object.assign(new Error(`archive loader stopped: ${syntheticSecret}`), {
    code: "ENOENT",
  });
  const stdout = vi.spyOn(process.stdout, "write");
  const sdk = vi.fn(async () => {
    expect((await stat(config.discussionDirectory)).isDirectory()).toBe(true);
    expect((await stat(config.workspace)).isDirectory()).toBe(true);
    expect((await stat(join(config.root, "logs", "error_aireq.log"))).isFile()).toBe(true);
    expect(process.env.ZCODE_OMP_COMPUTER).toBe("0");
    expect(process.env.OMP_PROFILE).toBe("test-profile");
    expect(process.env.ZCODE_CLOUDDRAGON_MODE).toBe("mock");
    expect(process.env.ZCODE_CLOUDDRAGON_MOCK_DB).toBe(join(config.root, "clouddragon.sqlite"));
    expect(process.env.ZCODE_INTERNAL_WEB_PROXY_TOKEN).toBeUndefined();
    throw sdkError;
  });
  await expect(startAIReqProduction({ deployment: config, singlePort: true, sdk })).rejects.toBe(
    sdkError,
  );
  expect(sdk).toHaveBeenCalledTimes(1);
  expect(stdout.mock.calls.map(([chunk]) => String(chunk)).join("")).toContain(
    "OMP 浏览器操作：关闭，计算机操作：关闭",
  );
  const line = await readFile(diagnosticPath(), "utf8");
  expect(line.trimEnd().split("\n")).toHaveLength(1);
  expect(line).toContain("\toperation=start\tstage=sdk\t");
  expect(line).toContain("\treason=not-found\tcode=ENOENT");
  expect(line).not.toContain(syntheticSecret);
});

it("reports a blocked log directory but still attempts SDK preparation once", async () => {
  const config = deployment();
  await mkdir(config.root);
  const blocked = join(config.root, "logs");
  await writeFile(blocked, "existing log-path occupant");
  const sdkError = new Error("fixture SDK is unavailable");
  const sdk = vi.fn(async () => {
    throw sdkError;
  });
  await expect(startAIReqProduction({ deployment: config, singlePort: true, sdk })).rejects.toBe(
    sdkError,
  );
  expect(sdk).toHaveBeenCalledTimes(1);
  expect(await readFile(blocked, "utf8")).toBe("existing log-path occupant");
  const lines = (await readFile(diagnosticPath(), "utf8")).trimEnd().split("\n");
  expect(lines).toEqual([
    expect.stringContaining("\toperation=write-log\tstage=log-init\t"),
    expect.stringContaining("\toperation=start\tstage=sdk\t"),
  ]);
});

it("rejects a data directory initialized for the other zone without changing its stored zone", async () => {
  const config = deployment();
  const existing = new ProductionStore("red", config.root, config.exchange);
  existing.db.close();
  // Startup must fail before discovering models or even accessing the loaded SDK.
  const sdk = async () =>
    new Proxy({} as SdkModules, {
      get(_target, field) {
        if (field === "then") return undefined;
        throw new Error(`SDK must not be accessed: ${String(field)}`);
      },
    });

  await expect(startAIReqProduction({ deployment: config, singlePort: true, sdk })).rejects.toThrow(
    "黄区和红区须使用独立的数据目录。",
  );
  expect(await readFile(diagnosticPath(), "utf8")).toContain("\toperation=start\tstage=db\t");
  const reopened = new ProductionStore("red", config.root, config.exchange);
  try {
    expect(reopened.get("zone")).toBe("red");
  } finally {
    reopened.db.close();
  }
});
