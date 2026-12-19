import { link, mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { StartupDiagnostics } from "../../../packages/server/src/production/startup-diagnostics.js";
import {
  getUnitDefinition,
  notifyLinuxReady,
} from "../../../packages/server/src/production/managed-service/linux.js";
import {
  assertNoConflict,
  readRuntime,
  serviceDeployment,
} from "../../../packages/server/src/production/managed-service/runtime.js";
import {
  decodeConfig,
  encodeConfig,
  hasControlCharacters,
  parseManagedConfig,
  registeredConfig,
  samePath,
  type ServiceBinding,
  type ServiceRegistration,
} from "../../../packages/server/src/production/managed-service/shared.js";
import { runManagedService } from "../../../packages/server/src/production/managed-service/worker.js";

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "aireq-managed-shared-"));
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true });
});

function binding(overrides: Partial<ServiceBinding> = {}): ServiceBinding {
  return {
    zone: "yellow",
    runAs: "aireqsvc",
    configPath: join(root, "aireq.yaml"),
    ...overrides,
  };
}

describeBindingTests();

function describeBindingTests() {
  it("hasControlCharacters 检出 C0 控制字符与 DEL，放行普通文本", () => {
    expect(hasControlCharacters("ordinary user-1_中文")).toBe(false);
    expect(hasControlCharacters("bad\nname")).toBe(true);
    expect(hasControlCharacters("bad\tname")).toBe(true);
    expect(hasControlCharacters("bad\x7fname")).toBe(true);
    expect(hasControlCharacters("")).toBe(false);
  });

  it("parseManagedConfig 接受绝对路径并 normalize，拒绝相对路径与未知字段", () => {
    const raw = binding({ configPath: join(root, "sub", "..", "aireq.yaml") });
    expect(parseManagedConfig(raw)).toEqual(binding());

    expect(() => parseManagedConfig(binding({ configPath: "relative/aireq.yaml" }))).toThrow(
      expect.objectContaining({ reason: "invalid-configuration" }),
    );
    expect(() => parseManagedConfig({ ...binding(), extra: true })).toThrow(
      expect.objectContaining({ reason: "invalid-configuration" }),
    );
    expect(() => parseManagedConfig(binding({ runAs: "" }))).toThrow(
      expect.objectContaining({ reason: "invalid-configuration" }),
    );
    expect(() => parseManagedConfig(binding({ runAs: "bad\nuser" }))).toThrow(/控制字符/);
    expect(() => parseManagedConfig(binding({ zone: "blue" as never }))).toThrow(
      expect.objectContaining({ reason: "invalid-configuration" }),
    );
    expect(() => parseManagedConfig(null)).toThrow(
      expect.objectContaining({ reason: "invalid-configuration" }),
    );
  });

  it("encodeConfig/decodeConfig 往返且只输出 base64url 字符", () => {
    const config = binding({ zone: "red", runAs: "svc.user-1" });
    const encoded = encodeConfig(config);
    expect(encoded).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(decodeConfig(encoded)).toEqual(config);
  });

  it("decodeConfig 拒绝非法字符集与不兼容的 JSON 内容", () => {
    expect(() => decodeConfig("abc+/==")).toThrow(
      expect.objectContaining({ reason: "invalid-configuration" }),
    );
    expect(() => decodeConfig("")).toThrow(
      expect.objectContaining({ reason: "invalid-configuration" }),
    );
    const notJson = Buffer.from("hello", "utf8").toString("base64url");
    expect(() => decodeConfig(notJson)).toThrow(SyntaxError);
    const wrongShape = Buffer.from(JSON.stringify({ zone: "blue" }), "utf8").toString("base64url");
    expect(() => decodeConfig(wrongShape)).toThrow(
      expect.objectContaining({ reason: "invalid-configuration" }),
    );
  });

  it("registeredConfig 从 systemd 命令行提取登记，区不符或无标记时拒绝管理", () => {
    const config = binding();
    const payload = encodeConfig(config);
    expect(
      registeredConfig(
        `/usr/bin/env -- /opt/aireq --managed-run ${payload} ; ignore_errors=no`,
        "yellow",
      ),
    ).toEqual(config);
    expect(registeredConfig(`--managed-run ${payload}}`, "yellow")).toEqual(config);
    expect(() => registeredConfig(`/usr/bin/env -- /opt/aireq`, "yellow")).toThrow(
      /不属于此 AIReq 区/,
    );
    expect(() => registeredConfig(`x--managed-run ${payload}`, "yellow")).toThrow(
      /不属于此 AIReq 区/,
    );
    expect(() => registeredConfig(`--managed-run ${payload}`, "red")).toThrow(/不属于此 AIReq 区/);
  });

  it("samePath 在 Windows 大小写与尾随分隔符不敏感，在 POSIX 敏感", () => {
    if (process.platform === "win32") {
      expect(samePath("C:\\App\\Aireq.YAML", "c:\\app\\aireq.yaml\\")).toBe(true);
      expect(samePath("C:\\app\\a.yaml", "C:\\app\\b.yaml")).toBe(false);
    } else {
      expect(samePath("/opt/App/a.yaml", "/opt/App/a.yaml/")).toBe(true);
      expect(samePath("/opt/App/a.yaml", "/opt/app/a.yaml")).toBe(false);
    }
  });

  it("getUnitDefinition 生成 notify 型单元并转义引号、百分号与反斜杠", () => {
    const config = binding({ zone: "red" });
    const executable = '/opt/svc 100%/ai"req\\bin';
    const unit = getUnitDefinition(config, executable);
    expect(unit).toContain("[Service]\nUser=aireqsvc\n");
    expect(unit).toContain("RuntimeDirectory=aireq-red\n");
    expect(unit).toContain("Type=notify\n");
    expect(unit).toContain(
      `ExecStart=:/usr/bin/env -- "/opt/svc 100%%/ai\\"req\\\\bin" --managed-run ${encodeConfig(config)}\n`,
    );
    expect(unit).toContain("[Install]\nWantedBy=multi-user.target\n");
    expect(registeredConfig(unit, "red")).toEqual(config);
  });

  it("notifyLinuxReady 在 NOTIFY_SOCKET 缺失或不可信时拒绝，不调用 systemd", async () => {
    const saved = process.env.NOTIFY_SOCKET;
    delete process.env.NOTIFY_SOCKET;
    try {
      await expect(notifyLinuxReady("yellow")).rejects.toMatchObject({
        reason: "service-manager-required",
      });
    } finally {
      if (saved !== undefined) process.env.NOTIFY_SOCKET = saved;
    }
    vi.stubEnv("NOTIFY_SOCKET", "relative.sock");
    await expect(notifyLinuxReady("red")).rejects.toMatchObject({
      reason: "service-manager-required",
    });
  });
}

async function writeDeploymentConfig(directory: string, yaml: string): Promise<string> {
  await mkdir(directory, { recursive: true });
  const path = join(directory, "aireq.yaml");
  await writeFile(path, yaml, "utf8");
  return path;
}

function stoppedPeer(
  config: ServiceBinding,
  state: ServiceRegistration["state"] = "stopped",
): ServiceRegistration {
  return { config, state, enabled: true };
}

it("serviceDeployment 区与登记不符时以 service-zone-mismatch 拒绝", async () => {
  const path = await writeDeploymentConfig(
    root,
    "zone: yellow\ndataDir: ../cfg-data\nworkspace: ../cfg-work\n",
  );
  await expect(
    serviceDeployment(binding({ zone: "red", configPath: path }), root),
  ).rejects.toMatchObject({
    reason: "service-zone-mismatch",
  });
  const deployment = await serviceDeployment(binding({ configPath: path }), root);
  expect(deployment.zone).toBe("yellow");
  expect(deployment.port).toBe(9336);
});

it("assertNoConflict 无对端时直接通过", async () => {
  const own = binding();
  await expect(
    assertNoConflict(
      own,
      {
        host: "127.0.0.1",
        port: 19336,
        root: join(root, "own-data"),
        workspace: join(root, "work"),
        discussionDirectory: join(root, "own-data", "discussion"),
      },
      undefined,
      root,
    ),
  ).resolves.toBeUndefined();
});

it("assertNoConflict 拒绝与对端登记同一配置文件（同路径与硬链接同 inode）", async () => {
  const program = join(root, "program");
  await mkdir(program, { recursive: true });
  const yellowDir = join(root, "yellow");
  const redDir = join(root, "red");
  const yellowPath = await writeDeploymentConfig(
    yellowDir,
    "zone: yellow\ndataDir: ../y-data\nworkspace: ../work\napiPort: 19335\n",
  );
  const redPath = await writeDeploymentConfig(
    redDir,
    "zone: red\ndataDir: ../r-data\nworkspace: ../work\napiPort: 19336\n",
  );
  const own: ServiceBinding = { zone: "red", runAs: "svc", configPath: redPath };
  const ownDeployment = await serviceDeployment(own, program);
  const values = {
    host: ownDeployment.host,
    port: ownDeployment.port,
    root: ownDeployment.root,
    workspace: ownDeployment.workspace,
    discussionDirectory: ownDeployment.discussionDirectory,
  };

  await expect(
    assertNoConflict(
      own,
      values,
      stoppedPeer({ zone: "yellow", runAs: "svc", configPath: redPath }),
      program,
    ),
  ).rejects.toMatchObject({ reason: "service-conflict" });

  const linkedPath = join(yellowDir, "linked.yaml");
  await link(yellowPath, linkedPath);
  await expect(
    assertNoConflict(
      { ...own, configPath: linkedPath },
      values,
      stoppedPeer({ zone: "yellow", runAs: "svc", configPath: yellowPath }),
      program,
    ),
  ).rejects.toMatchObject({ reason: "service-conflict" });
});

it("assertNoConflict 对运行中但无运行态报告的对端拒绝，对已损坏的对端文件则放行", async () => {
  const program = join(root, "program");
  await mkdir(program, { recursive: true });
  const yellowPath = await writeDeploymentConfig(
    join(root, "y"),
    "zone: yellow\ndataDir: ../y-data\nworkspace: ../work\n",
  );
  const redPath = await writeDeploymentConfig(
    join(root, "r"),
    "zone: red\ndataDir: ../r-data\nworkspace: ../work\napiPort: 19336\n",
  );
  const ownDeployment = await serviceDeployment(
    { zone: "red", runAs: "svc", configPath: redPath },
    program,
  );
  const values = {
    host: ownDeployment.host,
    port: ownDeployment.port,
    root: ownDeployment.root,
    workspace: ownDeployment.workspace,
    discussionDirectory: ownDeployment.discussionDirectory,
  };

  await expect(
    assertNoConflict(
      { zone: "red", runAs: "svc", configPath: redPath },
      values,
      stoppedPeer(binding({ configPath: yellowPath }), "running"),
      program,
    ),
  ).rejects.toMatchObject({ reason: "service-conflict" });

  await writeFile(yellowPath, "zone: [broken\n", "utf8");
  await expect(
    assertNoConflict(
      { zone: "red", runAs: "svc", configPath: redPath },
      values,
      stoppedPeer(binding({ configPath: yellowPath })),
      program,
    ),
  ).resolves.toBeUndefined();
});

it("assertNoConflict 拒绝与对端相同的已登记端口与数据目录", async () => {
  const program = join(root, "program");
  await mkdir(program, { recursive: true });
  const yellowPath = await writeDeploymentConfig(
    join(root, "yellow-zone"),
    "zone: yellow\ndataDir: ../shared-data\nworkspace: ../work\napiPort: 19335\n",
  );
  const redPath = await writeDeploymentConfig(
    join(root, "red-zone"),
    "zone: red\ndataDir: ../own-data\nworkspace: ../work\napiPort: 19336\n",
  );
  const own: ServiceBinding = { zone: "red", runAs: "svc", configPath: redPath };
  const ownDeployment = await serviceDeployment(own, program);
  const peer = stoppedPeer({ zone: "yellow", runAs: "svc", configPath: yellowPath });

  await expect(
    assertNoConflict(own, { ...ownDeployment, port: 19335 }, peer, program),
  ).rejects.toThrow(/监听端口/);

  await expect(
    assertNoConflict(own, { ...ownDeployment, root: join(root, "shared-data") }, peer, program),
  ).rejects.toThrow(/数据目录/);

  await expect(assertNoConflict(own, { ...ownDeployment }, peer, program)).resolves.toBeUndefined();
});

it("readRuntime 无运行态文件时返回 undefined 而非抛错", async () => {
  await expect(readRuntime(binding(), 12345)).resolves.toBeUndefined();
});

it("托管 worker 在缺少 NOTIFY_SOCKET 时拒绝启动且不调用 start，stage 停在 notify", async () => {
  const saved = process.env.NOTIFY_SOCKET;
  delete process.env.NOTIFY_SOCKET;
  const start = vi.fn(async () => ({ stop: async () => {} }));
  const startup = new StartupDiagnostics("managed-worker", "v1");
  try {
    await expect(runManagedService(encodeConfig(binding()), start, startup)).rejects.toMatchObject({
      reason: "service-manager-required",
    });
    expect(startup.stage).toBe("notify");
    expect(start).not.toHaveBeenCalled();
  } finally {
    if (saved !== undefined) process.env.NOTIFY_SOCKET = saved;
  }
});

it("托管 worker 拒绝不可解码的登记载荷", async () => {
  const start = vi.fn(async () => ({ stop: async () => {} }));
  const startup = new StartupDiagnostics("managed-worker", "v1");
  await expect(runManagedService("not-valid!!", start, startup)).rejects.toMatchObject({
    reason: "invalid-configuration",
  });
  const notJson = Buffer.from("hello", "utf8").toString("base64url");
  await expect(runManagedService(notJson, start, startup)).rejects.toThrow(SyntaxError);
  expect(start).not.toHaveBeenCalled();
});
