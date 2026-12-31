import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, symlink, writeFile } from "node:fs/promises";
import type * as FsPromises from "node:fs/promises";
import { dirname, join, sep } from "node:path";
import { createServiceLogger } from "@zcode/services/logger";
import { afterEach, beforeEach, expect, it, vi } from "bun:test";
import { assertStartupSafe, backupInstance, exportDiagnostics, restoreInstance } from "../../../packages/server/src/production/maintenance/index.js";
import { confirmRestoredHandoff, markRestoredYellow } from "../../../packages/server/src/production/maintenance/handoff.js";
import { startServiceLogs } from "../../../packages/server/src/production/service-logs.js";
import { StartupDiagnostics } from "../../../packages/server/src/production/startup-diagnostics.js";
import { loadOmpSdk } from "../../../packages/server/src/production/load-sdk.js";
import { readDeploymentConfig } from "../../../packages/server/src/production/options.js";
import { readNewTransfer } from "../../../packages/server/src/aireq/file-exchange.js";
import { fileTransfer } from "../../../packages/server/src/aireq/handoff-sender.js";
import { ProductionStore } from "../../../packages/server/src/aireq/production-store.js";

const renameFaults = vi.hoisted(() => [] as { from: string; to: string }[]);
vi.mock("node:fs/promises", async (actual) => {
  const fs = await actual<typeof FsPromises>();
  return { ...fs, rename: async (source: string, destination: string) => {
    if (renameFaults.some(({ from, to }) => source.includes(from) && destination === to))
      throw Object.assign(new Error("isolated rename failure"), { code: "EIO" });
    await fs.rename(source, destination);
  } };
});

let sandbox: string;
beforeEach(async () => {
  sandbox = await mkdtemp(join(tmpdir(), "zcode-maintenance-"));
  vi.stubEnv(process.platform === "win32" ? "LOCALAPPDATA" : "XDG_STATE_HOME", join(sandbox, "user-state"));
});
afterEach(async () => {
  renameFaults.length = 0;
  vi.unstubAllEnvs();
  await rm(sandbox, { force: true, recursive: true });
});

async function put(path: string, value: string) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, value);
}

function records(path: string, seed?: Record<string, unknown>) {
  const db = new Database(path, { create: seed !== undefined });
  try {
    if (seed) {
      db.run("CREATE TABLE IF NOT EXISTS records (name TEXT PRIMARY KEY, value TEXT NOT NULL)");
      for (const [key, value] of Object.entries(seed)) db.run("INSERT OR REPLACE INTO records VALUES (?, ?)", [key, JSON.stringify(value)]);
    }
    return Object.fromEntries(db.query<{ name: string; value: string }, []>("SELECT name, value FROM records").all()
      .map(({ name, value }) => [name, JSON.parse(value)]));
  } finally {
    db.close();
  }
}

it("restores paired red data after a root move without importing external links or old transport", async () => {
  const source = join(sandbox, "source");
  const live = join(sandbox, "moved");
  const external = join(sandbox, "external");
  const target = { product: "aireq", zone: "red", productRoot: source } as const;
  await put(join(source, "aireq.yaml"), "product: aireq\nmode: home\n");
  await put(join(source, "red", "aireq-transfer-accepted.json"), "pending-landing-body");
  await put(join(source, "red", "omp-sessions", "conversation.jsonl"), "team history");
  await put(join(source, "red", "files", "attach.txt"), "attachment");
  await put(join(source, "red", "published-files", "article"), "published payload");
  await put(join(source, "red", "logs", "error_aireq.log"), "not backed up");
  await put(join(source, "red", "cache", "local"), "not backed up");
  await put(join(source, "exchange", "old.json"), "not replayed");
  await put(join(source, "backups", "earlier", "junk"), "not nested");
  await put(join(source, "yellow", "untouched"), "other zone");
  await put(join(external, "private.txt"), "external");
  await mkdir(join(source, "red", "workspace"));
  await symlink(external, join(source, "red", "workspace", "project"), "junction");
  const dbName = join("red", "aireq.sqlite");
  records(join(source, dbName), { "received-catalogue": { sequence: 9 }, "published:article": { file: "published-files/article" } });

  const snapshot = await backupInstance(target);
  const manifest = JSON.parse(await readFile(join(snapshot.path, "manifest.json"), "utf8"));
  expect(manifest.files.map((file: { path: string }) => file.path)).toEqual([
    "aireq.yaml", "red/aireq-transfer-accepted.json", "red/aireq.sqlite", "red/files/attach.txt",
    "red/omp-sessions/conversation.jsonl", "red/published-files/article",
  ]);
  expect(snapshot.skippedLinks).toEqual(["red/workspace/project"]);
  const wrongZone = restoreInstance({ ...target, productRoot: live, zone: "yellow" }, {
    input: snapshot.path, confirm: true, prepareYellow: markRestoredYellow,
  });
  await expect(wrongZone).rejects.toMatchObject({ commandExit: 2 });
  await expect(wrongZone).rejects.toThrow(/产品或区域/);

  const movedSnapshot = join(live, "backups", "snapshot");
  await mkdir(dirname(movedSnapshot), { recursive: true });
  await rename(snapshot.path, movedSnapshot);
  await put(join(live, "aireq.yaml"), "product: aireq\nmode: home\n");
  await put(join(live, "red", "workspace", "current.txt"), "obsolete managed workspace data");
  await put(join(live, "red", "logs", "error_aireq.log"), "current logs stay");
  await symlink(external, join(live, "red", "workspace", "project"), "junction");
  await restoreInstance({ ...target, productRoot: live }, { input: movedSnapshot, confirm: true });

  expect(records(join(live, dbName))).toMatchObject({ "received-catalogue": { sequence: 9 } });
  expect(await readFile(join(live, "red", "published-files", "article"), "utf8")).toBe("published payload");
  expect(await readFile(join(live, "red", "aireq-transfer-accepted.json"), "utf8")).toBe("pending-landing-body");
  expect(await readFile(join(live, "red", "logs", "error_aireq.log"), "utf8")).toBe("current logs stay");
  expect(await readFile(join(live, "red", "workspace", "project", "private.txt"), "utf8")).toBe("external");
  await expect(lstat(join(live, "exchange"))).rejects.toMatchObject({ code: "ENOENT" });
});

it.each([
  {
    name: "default workspace",
    config: "product: aireq\nmode: company\n",
    directory: join("red", "workspace"),
    ignored: [] as string[],
  },
  {
    name: "relative workspace",
    config: "product: aireq\nmode: company\nworkspace: ./custom/red-work\n",
    directory: join("custom", "red-work"),
    ignored: [join("red", "workspace")],
  },
  {
    name: "home redWorkspace",
    config: "product: aireq\nmode: home\nworkspace: ./ignored-workspace\nredWorkspace: ./red-work\n",
    directory: "red-work",
    ignored: [join("ignored-workspace"), join("red", "workspace")],
  },
])("backs up and restores $name inside the product root", async ({ config, directory, ignored }) => {
  const source = join(sandbox, "source");
  const destination = join(sandbox, "destination");
  const target = { product: "aireq", zone: "red", productRoot: source } as const;
  await put(join(source, "aireq.yaml"), config);
  await put(join(source, directory, "project", "note.txt"), "workspace payload");
  for (const path of ignored) await put(join(source, path, "decoy.txt"), "not the configured workspace");
  await put(join(source, "red", "logs", "info_aireq.log"), "not backed up");
  await put(join(source, "red", "cache", "local"), "not backed up");
  await put(join(source, "backups", "older", "file"), "not nested");
  await put(join(source, "exchange", "packet.json"), "not backed up");

  const snapshot = await backupInstance(target);
  const manifest = JSON.parse(await readFile(join(snapshot.path, "manifest.json"), "utf8")) as {
    files: { path: string }[];
  };
  const archived = manifest.files.map(({ path }) => path);
  const relativeDirectory = directory.split(sep).join("/");
  expect(archived).toContain(`${relativeDirectory}/project/note.txt`);
  expect(await readFile(join(snapshot.path, "data", directory, "project", "note.txt"), "utf8"))
    .toBe("workspace payload");
  expect(archived).not.toContainEqual(expect.stringMatching(/^(?:backups|exchange|red\/(?:logs|cache))\//));
  for (const path of ignored)
    expect(archived).not.toContain(`${path.split(sep).join("/")}/decoy.txt`);

  await restoreInstance({ ...target, productRoot: destination }, { input: snapshot.path, confirm: false });
  expect(await readFile(join(destination, "aireq.yaml"), "utf8")).toBe(config);
  expect(await readFile(join(destination, directory, "project", "note.txt"), "utf8")).toBe("workspace payload");
  for (const path of ignored)
    await expect(lstat(join(destination, path))).rejects.toMatchObject({ code: "ENOENT" });
  for (const path of [join("red", "logs"), join("red", "cache"), "backups", "exchange"])
    await expect(lstat(join(destination, path))).rejects.toMatchObject({ code: "ENOENT" });
});

it("excludes an out-of-root workspace from backup and restore", async () => {
  const source = join(sandbox, "source");
  const external = join(sandbox, "external-workspace");
  const destination = join(sandbox, "destination");
  const target = { product: "aireq", zone: "red", productRoot: source } as const;
  await put(join(source, "aireq.yaml"), `product: aireq\nmode: company\nworkspace: ${JSON.stringify(external)}\n`);
  await put(join(external, "private.txt"), "external workspace");
  await put(join(source, "red", "workspace", "stale.txt"), "default path is not configured");

  const snapshot = await backupInstance(target);
  const manifest = JSON.parse(await readFile(join(snapshot.path, "manifest.json"), "utf8")) as {
    files: { path: string }[];
  };
  const archived = manifest.files.map(({ path }) => path);
  expect(archived).toEqual(["aireq.yaml"]);
  await restoreInstance({ ...target, productRoot: destination }, { input: snapshot.path, confirm: false });
  expect(await readFile(join(destination, "aireq.yaml"), "utf8")).toContain("external-workspace");
  expect(await readFile(join(external, "private.txt"), "utf8")).toBe("external workspace");
  await expect(lstat(join(destination, "red", "workspace"))).rejects.toMatchObject({ code: "ENOENT" });
});

it.each([
  { name: "existing backups", config: "product: aireq\nmode: company\nworkspace: ./backups\n", reason: /已有备份目录/ },
  { name: "another zone", config: "product: aireq\nmode: company\nworkspace: ./yellow\n", reason: /另一区数据目录/ },
  { name: "logs", config: "product: aireq\nmode: company\nworkspace: ./red/logs\n", reason: /日志目录/ },
  { name: "cache", config: "product: aireq\nmode: company\nworkspace: ./red/cache\n", reason: /缓存目录/ },
  { name: "home exchange", config: "product: aireq\nmode: home\nredWorkspace: ./exchange\n", reason: /交接交换目录/ },
  {
    name: "configured exchange",
    config: "product: aireq\nmode: company\nexchange: ./custom-exchange\nworkspace: ./custom-exchange\n",
    reason: /交接交换目录/,
  },
])("rejects a workspace overlapping $name before backup", async ({ config, reason }) => {
  const target = { product: "aireq", zone: "red", productRoot: join(sandbox, "source") } as const;
  await put(join(target.productRoot, "aireq.yaml"), config);
  await expect(backupInstance(target)).rejects.toThrow(reason);
});

it("rejects a backup whose workspace overlaps protected directories without changing live data", async () => {
  const source = join(sandbox, "source");
  const live = join(sandbox, "live");
  const target = { product: "aireq", zone: "red", productRoot: source } as const;
  const liveConfig = "product: aireq\nmode: company\n";
  await put(join(source, "aireq.yaml"), liveConfig);
  const snapshot = await backupInstance(target);
  await put(join(live, "aireq.yaml"), liveConfig);
  await put(join(live, "yellow", "keep.txt"), "other zone stays");
  await put(join(live, "red", "logs", "keep.log"), "logs stay");
  for (const [config, reason] of [
    ["product: aireq\nmode: company\nworkspace: ./yellow\n", /另一区数据目录/],
    ["product: aireq\nmode: company\nworkspace: ./backups\n", /已有备份目录/],
    ["product: aireq\nmode: company\nexchange: ./custom-exchange\nworkspace: ./custom-exchange\n", /交接交换目录/],
  ] as const) {
    await put(join(snapshot.path, "data", "aireq.yaml"), config);
    await expect(restoreInstance({ ...target, productRoot: live }, { input: snapshot.path, confirm: true }))
      .rejects.toThrow(reason);
    expect(await readFile(join(live, "yellow", "keep.txt"), "utf8")).toBe("other zone stays");
    expect(await readFile(join(live, "red", "logs", "keep.log"), "utf8")).toBe("logs stay");
    expect(await readFile(join(live, "aireq.yaml"), "utf8")).toBe(liveConfig);
  }
});

it.each([
  "workspace: ./new-yellow\nredWorkspace: ./previous",
  "workspace: ./new-yellow\nredWorkspace: ./previous/nested",
  "workspace: ./new-yellow\nredApiPort: 24432",
  "workspace: ./new-yellow\nprofile: another",
])("refuses to change the live red zone through a historical yellow backup: %s", async (settings) => {
  const productRoot = join(sandbox, "home");
  const target = { product: "aireq", zone: "yellow", productRoot } as const;
  const config = join(productRoot, "aireq.yaml");
  const file = join(productRoot, "previous", "nested", "document");
  await put(config, "mode: home\nworkspace: ./previous\n");
  await put(file, "yellow snapshot");
  const { path: input } = await backupInstance(target);
  const live = `mode: home\n${settings}\n`;
  await put(config, live);
  await put(file, "current red data");
  await expect(restoreInstance(target, { input, confirm: true, prepareYellow: markRestoredYellow }))
    .rejects.toThrow(/另一区/);
  expect(await readFile(file, "utf8")).toBe("current red data");
  expect(await readFile(config, "utf8")).toBe(live);
  await expect(lstat(join(productRoot, "yellow"))).rejects.toMatchObject({ code: "ENOENT" });
});

it.each(["previous", "previous/nested", "red/files", "alias", "corrupt", "invalid record"])(
  "protects a yellow project independent of deployment settings during red recovery: %s", async (claim) => {
    const productRoot = join(sandbox, "projects");
    const target = { product: "aireq", zone: "red", productRoot } as const;
    const config = join(productRoot, "aireq.yaml");
    const draft = join(productRoot, "previous", "nested", "draft");
    const attachment = join(productRoot, "red", "files", "text");
    await put(config, "mode: home\nredWorkspace: ./previous\n");
    await put(draft, "snapshot");
    await put(attachment, "snapshot");
    const { path: input } = await backupInstance(target);
    const live = "mode: home\nredWorkspace: ./new-red\n";
    await put(config, live);
    await put(draft, "current draft");
    await put(attachment, "current attachment");
    const database = join(productRoot, "yellow", "aireq.sqlite");
    await mkdir(dirname(database));
    if (claim === "alias") await symlink(dirname(draft), join(productRoot, claim), "junction");
    if (claim === "corrupt") await put(database, "broken database");
    else records(database, {
      repositories: [["project", { storageDirectory: claim === "invalid record" ? 42 : join(productRoot, claim) }]],
    });
    await expect(restoreInstance(target, { input, confirm: true })).rejects.toThrow(/另一区项目工作目录/);
    expect(await readFile(config, "utf8")).toBe(live);
    expect(await readFile(draft, "utf8")).toBe("current draft");
    expect(await readFile(attachment, "utf8")).toBe("current attachment");
    if (claim === "previous") {
      records(database, { repositories: [["project", { storageDirectory: join(productRoot, "independent") }]] });
      await restoreInstance(target, { input, confirm: true });
      expect(await readFile(draft, "utf8")).toBe("snapshot");
      expect(records(database).repositories).toEqual([["project", { storageDirectory: join(productRoot, "independent") }]]);
    }
  },
);

it("detects an exchange alias pointing inside a historical workspace before restoring", async () => {
  const productRoot = join(sandbox, "company");
  const target = { product: "aireq", zone: "red", productRoot } as const;
  const config = join(productRoot, "aireq.yaml");
  const file = join(productRoot, "previous", "nested", "packet");
  await put(config, "workspace: ./previous\n");
  await put(file, "old");
  const { path: input } = await backupInstance(target);
  await symlink(dirname(file), join(sandbox, "alias"), "junction");
  await put(config, "exchange: ../alias\n");
  await put(file, "pending");
  await expect(restoreInstance(target, { input, confirm: true })).rejects.toThrow(/交换目录|exchange/);
  expect(await readFile(file, "utf8")).toBe("pending");
});

it.each([undefined, "mode: [", "mode: home\napiPort: 9444\nredApiPort: 9444\n", "dataDir: ./old\n"])(
  "requires a usable configuration for both backup and restore: %s", async (invalid) => {
    const productRoot = join(sandbox, "bad-config");
    const target = { product: "aireq", zone: "red", productRoot } as const;
    const config = join(productRoot, "aireq.yaml");
    const file = join(productRoot, "red", "workspace", "note");
    const valid = "mode: company\nzone: red\n";
    await put(config, valid);
    await put(file, "old");
    const { path: input } = await backupInstance(target);
    await put(file, "current");
    if (invalid === undefined) await rm(config);
    else await put(config, invalid);
    const output = join(sandbox, "invalid-backup");
    await expect(backupInstance(target, { output })).rejects.toThrow(/aireq\.yaml/);
    await expect(lstat(output)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(restoreInstance(target, { input, confirm: true })).rejects.toThrow(/aireq\.yaml/);
    await put(config, valid);
    const manifestPath = join(input, "manifest.json");
    const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
    const archived = join(input, "data", "aireq.yaml");
    if (invalid === undefined) {
      await rm(archived);
      manifest.files = manifest.files.filter((entry: { path: string }) => entry.path !== "aireq.yaml");
    } else {
      await put(archived, invalid);
      Object.assign(manifest.files.find((entry: { path: string }) => entry.path === "aireq.yaml"), {
        bytes: Buffer.byteLength(invalid), sha256: createHash("sha256").update(invalid).digest("hex"),
      });
    }
    await put(manifestPath, JSON.stringify(manifest));
    await expect(restoreInstance(target, { input, confirm: true })).rejects.toThrow(/aireq\.yaml/);
    expect(await readFile(config, "utf8")).toBe(valid);
    expect(await readFile(file, "utf8")).toBe("current");
  },
);

it("recovers a damaged live yellow database without skipping handoff verification", async () => {
  const productRoot = join(sandbox, "damaged-db");
  const target = { product: "aireq", zone: "yellow", productRoot } as const;
  await put(join(productRoot, "aireq.yaml"), "mode: home\n");
  const database = join(productRoot, "yellow", "aireq.sqlite");
  await mkdir(dirname(database));
  records(database, { "outgoing-sequence": 5 });
  const { path: input } = await backupInstance(target);
  await put(database, "corrupt database");
  await restoreInstance(target, { input, confirm: true, prepareYellow: markRestoredYellow });
  expect(records(database)).toMatchObject({ "outgoing-sequence": 5, "outgoing-recovery": { minimumSent: 5 } });
});

const previousConfig = "mode: company\nprofile: previous\n";
const currentConfig = "mode: company\nprofile: current\n";

it("rejects unconfirmed or modified backups and restores live files and links after an install failure", async () => {
  const productRoot = join(sandbox, "rollback");
  const target = { product: "aireq", zone: "red", productRoot } as const;
  const config = join(productRoot, "aireq.yaml");
  const payload = join(productRoot, "red", "files", "attachment");
  await put(config, previousConfig);
  await put(payload, "backup attachment");
  const { path: input } = await backupInstance(target);
  await put(config, currentConfig);
  await put(payload, "current attachment");
  const external = join(sandbox, "external project");
  const linkedProject = join(dirname(payload), "project");
  await put(join(external, "notes.txt"), "external project data");
  await symlink(external, linkedProject, "junction");

  await expect(restoreInstance(target, { input, confirm: false })).rejects.toMatchObject({ commandExit: 3 });
  const manifestPath = join(input, "manifest.json");
  const manifestText = await readFile(manifestPath, "utf8");
  await put(manifestPath, JSON.stringify({ ...JSON.parse(manifestText), product: "unrecognized" }));
  await expect(restoreInstance(target, { input, confirm: true })).rejects.toMatchObject({ commandExit: 2 });
  await put(manifestPath, manifestText);
  renameFaults.push({ from: join("staged", "red", "files"), to: dirname(payload) });
  await expect(restoreInstance(target, { input, confirm: true })).rejects.toThrow("isolated rename failure");
  expect(await readFile(config, "utf8")).toBe(currentConfig);
  expect(await readFile(payload, "utf8")).toBe("current attachment");
  expect(await readdir(dirname(payload))).toContain("project");
  expect((await lstat(linkedProject)).isSymbolicLink()).toBe(true);
  expect(await readFile(join(linkedProject, "notes.txt"), "utf8")).toBe("external project data");
  expect(await readdir(productRoot)).not.toEqual(expect.arrayContaining([expect.stringMatching(/^\.restore-/)]));
  await put(join(input, "data", "red", "files", "attachment"), "tampered");
  await expect(restoreInstance(target, { input, confirm: true })).rejects.toThrow(/校验失败/);
  expect(await readFile(payload, "utf8")).toBe("current attachment");
});

it("rejects control characters and traversal in backup paths before changing live data", async () => {
  const productRoot = join(sandbox, "path-validation");
  const target = { product: "aireq", zone: "red", productRoot } as const;
  const config = join(productRoot, "aireq.yaml");
  await put(config, previousConfig);
  const { path: input } = await backupInstance(target);
  await put(config, currentConfig);
  const inventory = join(input, "manifest.json");
  const manifest = JSON.parse(await readFile(inventory, "utf8"));
  for (const path of ["red/files/control\u0001name", "red/files/../../../outside.txt"]) {
    await put(inventory, JSON.stringify({ ...manifest, files: [{ ...manifest.files[0], path }] }));
    await expect(restoreInstance(target, { input, confirm: true })).rejects.toThrow(/备份清单/);
  }
  expect(await readFile(config, "utf8")).toBe(currentConfig);
});

it("retains the original and refuses startup if restoration and rollback both fail", async () => {
  const productRoot = join(sandbox, "interrupted");
  const target = { product: "aireq", zone: "red", productRoot } as const;
  const config = join(productRoot, "aireq.yaml");
  await put(config, previousConfig);
  const { path: input } = await backupInstance(target);
  await put(config, currentConfig);
  renameFaults.push(
    { from: join("staged", "aireq.yaml"), to: config },
    { from: join("original", "aireq.yaml"), to: config },
  );
  await expect(restoreInstance(target, { input, confirm: true })).rejects.toThrow(/恢复和撤回均失败/);
  await expect(assertStartupSafe(target)).rejects.toMatchObject({ reason: "restore-incomplete" });
  const original = (await readFile(join(productRoot, ".restore-incomplete"), "utf8")).trim();
  expect(await readFile(join(productRoot, original, "aireq.yaml"), "utf8")).toBe(currentConfig);
});

it("a yellow rollback keeps the highest local send watermark and requires explicit red-side verification", async () => {
  const productRoot = join(sandbox, "team");
  const target = { product: "aireq", zone: "yellow", productRoot } as const;
  const path = join(productRoot, "yellow", "aireq.sqlite");
  await put(join(productRoot, "aireq.yaml"), "mode: home\n");
  await mkdir(dirname(path), { recursive: true });
  records(path, {
    "outgoing-sequence": 4,
    "outgoing-unresolved:4": { file: "old-packet.json", generation: 1 },
  });
  const { path: input } = await backupInstance(target);
  records(path, { "outgoing-sequence": 9 });
  const restoration = await restoreInstance(target, { input, confirm: true, prepareYellow: markRestoredYellow });
  expect(restoration.handoffRecovery).toEqual({ minimumSent: 9, restoredSent: 4 });
  expect(records(path)).toMatchObject({ "outgoing-sequence": 4, "outgoing-recovery": { minimumSent: 9 } });
  const exchange = join(productRoot, "exchange");
  {
    const reopened = new ProductionStore("yellow", dirname(path), exchange);
    try {
      await expect(fileTransfer(reopened).publish({ projects: [] })).rejects.toThrow(/请先核对/);
      expect(await readdir(exchange)).toEqual([]);
    } finally {
      reopened.db.close();
    }
  }
  await expect(confirmRestoredHandoff(target, { sent: 8, received: 12, next: 13 })).rejects.toMatchObject({ commandExit: 2 });
  await expect(confirmRestoredHandoff(target, { sent: 9, received: 12, next: 12 })).rejects.toMatchObject({ commandExit: 2 });
  expect(records(path)["outgoing-recovery"]).toBeDefined();
  await confirmRestoredHandoff(target, { sent: 9, received: 12, next: 13 });
  const verified = records(path);
  expect(verified).toMatchObject({ "outgoing-sequence": 12, "outgoing-recovery-floor": 12 });
  expect(verified["outgoing-recovery"]).toBeUndefined();
  const reopened = new ProductionStore("yellow", dirname(path), exchange);
  try {
    await expect(fileTransfer(reopened).publish({ projects: [] })).resolves.toMatchObject({ status: "confirmed", sequence: 13 });
    expect(await readdir(exchange)).toEqual([expect.stringMatching(/^aireq-transfer-13-/)]);
    expect(reopened.get("outgoing-unresolved:4")).toBeUndefined();
  } finally {
    reopened.db.close();
  }
});

it("keeps four AIReq logs and records a blocked log directory independently", async () => {
  const target = { product: "aireq", zone: "red", productRoot: join(sandbox, "log-product") } as const;
  const startup = new StartupDiagnostics("offline", "aireq/1.2.3", target);
  const root = join(target.productRoot, target.zone);
  await put(join(root, "logs"), "log path occupied");
  expect(startServiceLogs(root, startup, target)).toBeUndefined();
  const blocked = await exportDiagnostics(target, { output: join(sandbox, "blocked.json") });
  expect(JSON.parse(await readFile(blocked.path, "utf8")).logs.startup.records).toMatchObject([
    { stage: "log-init", operation: "write-log", version: "aireq/1.2.3" },
  ]);
  await rm(join(root, "logs"));
  const stop = startServiceLogs(root, startup)!;
  stop();
  expect((await readdir(join(root, "logs"))).sort()).toEqual([
    "debug_aireq.log", "error_aireq.log", "info_aireq.log", "warn_aireq.log",
  ]);
});

it("the source entry records actual YAML and SDK startup failures without a running backend", async () => {
  const productRoot = join(sandbox, "managed");
  const target = { product: "aireq", zone: "red", productRoot } as const;
  const config = join(productRoot, "aireq.yaml");
  const web = join(sandbox, "web");
  await put(join(web, "index.html"), "<!doctype html><title>Maintenance</title>");
  const missing = join(sandbox, "PRIVATE-missing-sdk.zip");
  const env = {
    PATH: process.env.PATH,
    SystemRoot: process.env.SystemRoot,
    TEMP: sandbox, TMP: sandbox, TMPDIR: sandbox, HOME: sandbox, USERPROFILE: sandbox,
    LOCALAPPDATA: join(sandbox, "user-state"), XDG_STATE_HOME: join(sandbox, "user-state"),
    OMP_CONFIG_ROOT: join(sandbox, "omp"), OMP_SDK_ZIP: missing,
  };
  await put(config, "product: aireq\nbad: [PRIVATE-invalid-YAML\n");
  const invalidConfig = Bun.spawn([process.execPath, "--no-env-file",
    "packages/server/src/production/entry-aireq.ts", "--root", productRoot, "--zone", "red",
  ], { env, stdout: "ignore", stderr: "ignore" });
  expect(await invalidConfig.exited).toBe(1);
  const mode = process.platform === "win32" ? "home" : "company";
  await put(config, `product: aireq\nmode: ${mode}\nhost: 127.0.0.1\n`);
  const missingSdk = Bun.spawn([process.execPath, "--no-env-file", "-e", `
    import { startAIReqProduction } from "./packages/server/src/production/aireq-host.ts";
    import { loadOmpSdk } from "./packages/server/src/production/load-sdk.ts";
    try {
      await startAIReqProduction({ args: ["--root", ${JSON.stringify(productRoot)}, "--zone", "red"],
        sdk: loadOmpSdk, singlePort: true, staticRoot: ${JSON.stringify(web)} });
      process.exitCode = 0;
    } catch { process.exitCode = 1; }
  `], { env, stdout: "ignore", stderr: "ignore" });
  expect(await missingSdk.exited).toBe(1);
  const serviceLog = await readFile(join(productRoot, "red", "logs", "error_aireq.log"), "utf8");
  expect(serviceLog).toMatch(/\[product:aireq\] \[zone:red\].*locate-archive.*not-found/);
  expect(serviceLog).not.toContain(missing);
  const { path } = await exportDiagnostics(target, { output: join(sandbox, "startup-report.json") });
  const report = await readFile(path, "utf8");
  expect(JSON.parse(report)).toMatchObject({
    dependencies: { sdk: { source: "not-probed", lastEvidence: { stage: "locate-archive", reason: "not-found" } } },
    logs: { startup: { records: [
      { stage: "config", reason: "invalid-yaml", origin: "source-api" },
      { stage: "sdk", origin: "offline" },
    ] } },
  });
  expect(report).not.toContain("PRIVATE");
});

it("exports stopped diagnostics with matching startup and transfer evidence, not configuration or payload text", async () => {
  const productRoot = join(sandbox, "red-product");
  const target = { product: "aireq", zone: "red", productRoot } as const;
  const unrelated = new StartupDiagnostics("offline", "aireq/9.9.9", { ...target, productRoot: join(sandbox, "other") });
  unrelated.write("sdk", new Error("provider has PRIVATE_TOKEN"));
  const diagnostic = new StartupDiagnostics("offline", "aireq/1.2.3 omp-sdk/4.5.6", target);
  const busy = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
  try {
    try {
      Bun.serve({ hostname: "127.0.0.1", port: busy.port, fetch: () => new Response() });
    } catch (error) {
      diagnostic.write("listen", error);
    }
  } finally {
    await busy.stop(true);
  }
  await put(join(productRoot, "aireq.yaml"), "product: aireq\nbad: [PRIVATE_TOKEN\n");
  const root = join(productRoot, "red");
  await mkdir(root, { recursive: true });
  const stop = startServiceLogs(root, diagnostic, target)!;
  try {
    vi.stubEnv("OMP_SDK_ZIP", join(sandbox, "PRIVATE_TOKEN-missing-sdk.zip"));
    await expect(loadOmpSdk()).rejects.toThrow(/SDK ZIP/);
    const exchange = join(productRoot, "exchange");
    const store = new ProductionStore("red", root, exchange);
    try {
      const digest = "0".repeat(64);
      await put(join(exchange, `aireq-transfer-39-${digest}.json`), JSON.stringify({
        digest, data: { format: 2, sequence: 39, projects: [] },
      }));
      expect(() => readNewTransfer(store, undefined, "manual")).toThrow(/完整性校验失败/);
    } finally {
      store.db.close();
    }
    createServiceLogger("aireq.exchange").warn(undefined,
      "BUSINESS_DOCUMENT_NO_EXPORT\t@diagnostic={\"sequence\":456789} PRIVATE_TOKEN");
  } finally { stop(); }
  const { path } = await exportDiagnostics(target, {
    output: join(sandbox, "doctor.json"),
    readStatus: () => ({ running: false, state: "stopped", handoff: { body: "BUSINESS_DOCUMENT_NO_EXPORT" } }),
    readConfig: () => readDeploymentConfig(["--root", productRoot, "--zone", "red"], "offline", process.cwd()),
  });
  const text = await readFile(path, "utf8");
  expect(JSON.parse(text)).toMatchObject({
    product: "aireq", zone: "red", version: "aireq/1.2.3 omp-sdk/4.5.6", status: { running: false },
    config: { available: false, error: { reason: "invalid-yaml" } },
    dependencies: { sdk: { source: "not-probed", lastEvidence: { scope: "sdk-archive", stage: "locate-archive", reason: "not-found" } } },
    logs: {
      startup: { records: [{ stage: "listen", reason: "address-in-use" }] },
      warn: { records: [
        { operation: "receive", stage: "validate", sequence: 39, reason: "digest-mismatch" },
        { scope: "aireq.exchange" },
      ] },
    },
  });
  expect(text).not.toMatch(/PRIVATE_TOKEN|BUSINESS_DOCUMENT_NO_EXPORT|456789|9\.9\.9|red-product/);
});
