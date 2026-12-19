import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import JSZip from "jszip";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setServiceLogWriter } from "@zcode/services/logger";
import { prepareOmpSdkArchive } from "../../../packages/server/src/production/sdk-archive.js";

const originalDirectory = process.cwd();
const native = "packages/natives/native/fixture.node";
const manifest = {
  format: 1,
  platform: process.platform,
  arch: process.arch,
  bun: Bun.version,
  version: "1.2.3",
  addons: ["fixture.node"],
};
let root: string;
const failures: unknown[] = [];

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "aireq-archive-validation-"));
  process.chdir(root);
  vi.stubEnv("OMP_SDK_ZIP", join(root, "SDK.ZIP"));
  vi.stubEnv("OMP_SDK_SHA256", undefined);
  vi.stubEnv("BUN_INSTALL_CACHE_DIR", join(root, "package-cache"));
  vi.stubEnv("BUN_INSTALL", join(root, "bun-home"));
  failures.length = 0;
  setServiceLogWriter((level, _, [message, details]) => {
    if (level === "error" && message === "OMP SDK archive preparation failed")
      failures.push(details);
  });
});

afterEach(async () => {
  setServiceLogWriter(undefined);
  vi.unstubAllEnvs();
  process.chdir(originalDirectory);
  await rm(root, { recursive: true, force: true });
});

async function save(bytes: Uint8Array) {
  await writeFile(join(root, "SDK.ZIP"), bytes);
  const digest = createHash("sha256").update(bytes).digest("hex");
  return { digest, cache: join(root, ".zcode-runtime", "sdk", "cache", digest) };
}

async function saveZip(zip: JSZip) {
  return save(await zip.generateAsync({ type: "uint8array", platform: "UNIX" }));
}

it("rejects a non-ZIP payload after checksum verification, with no lingering input snapshot", async () => {
  const { cache, digest } = await save(Buffer.from("not an archive"));
  vi.stubEnv("OMP_SDK_SHA256", ` ${digest.toUpperCase()} `);
  await expect(prepareOmpSdkArchive()).rejects.toThrow();
  expect(failures).toEqual([
    expect.objectContaining({ stage: "list-archive", exitCode: expect.any(Number) }),
  ]);
  await expect(stat(join(cache, "input.zip"))).rejects.toMatchObject({ code: "ENOENT" });
});

it.each(["NUL.txt", "trailing."])(
  "rejects the nonportable archive entry %s before extraction",
  async (name) => {
    const { cache } = await saveZip(
      new JSZip().file("regular.txt", "ordinary content").file(name, "ordinary content"),
    );
    await expect(prepareOmpSdkArchive()).rejects.toThrow(/包含无效的文件路径/);
    expect(failures).toEqual([
      expect.objectContaining({ stage: "validate-archive-entries", reason: "invalid-entry-path" }),
    ]);
    await expect(stat(join(cache, "runtime", "regular.txt"))).rejects.toMatchObject({
      code: "ENOENT",
    });
    await expect(stat(join(cache, "input.zip"))).rejects.toMatchObject({ code: "ENOENT" });
  },
);

it("rejects symbolic links even when their target is another ordinary archive file", async () => {
  const { cache } = await saveZip(
    new JSZip()
      .file("target.txt", "fixture contents")
      .file("link.txt", "target.txt", { unixPermissions: 0o120777 }),
  );
  await expect(prepareOmpSdkArchive()).rejects.toThrow(/只能包含文件及目录/);
  expect(failures).toEqual([
    expect.objectContaining({
      stage: "validate-archive-entries",
      reason: "unsupported-entry-type",
    }),
  ]);
  await expect(stat(join(cache, "runtime", "target.txt"))).rejects.toMatchObject({
    code: "ENOENT",
  });
});

it.each([undefined, "{not a JSON object"])(
  "rejects a missing or malformed manifest before dependency preparation (%s)",
  async (content) => {
    const zip = new JSZip().file("ordinary.txt", "fixture contents");
    if (content !== undefined) zip.file("omp-sdk.json", content);
    const { cache } = await saveZip(zip);
    await expect(prepareOmpSdkArchive()).rejects.toThrow();
    expect(failures).toEqual([expect.objectContaining({ stage: "read-manifest" })]);
    await expect(stat(join(cache, "input.zip"))).rejects.toMatchObject({ code: "ENOENT" });
  },
);

it.each([
  { format: 2 },
  { platform: "other" },
  { arch: "other" },
  { bun: "0.0.1" },
  { version: 2 },
  { addons: "fixture.node" },
  { addons: [] },
])("rejects incompatibility rather than installing a mismatched SDK (%j)", async (mismatch) => {
  await saveZip(
    new JSZip()
      .file("omp-sdk.json", JSON.stringify({ ...manifest, ...mismatch }))
      .file(native, "fixture"),
  );
  await expect(prepareOmpSdkArchive()).rejects.toThrow(
    `需要 ${process.platform}-${process.arch}、Bun ${Bun.version} 的格式 1 归档`,
  );
  expect(failures).toEqual([
    expect.objectContaining({
      stage: "check-manifest-compatibility",
      reason: "incompatible-manifest",
    }),
  ]);
});

it.each(["not-a-node.txt", 7])("rejects an invalid addon name (%s)", async (addon) => {
  await saveZip(
    new JSZip()
      .file("omp-sdk.json", JSON.stringify({ ...manifest, addons: [addon] }))
      .file(native, "fixture"),
  );
  await expect(prepareOmpSdkArchive()).rejects.toThrow(/缺少清单指定的原生模块/);
  expect(failures).toEqual([
    expect.objectContaining({ stage: "check-native-modules", reason: "native-module-missing" }),
  ]);
});

it("rejects a manifest-listed native file that is missing after extraction", async () => {
  const { cache } = await saveZip(new JSZip().file("omp-sdk.json", JSON.stringify(manifest)));
  await expect(prepareOmpSdkArchive()).rejects.toThrow();
  expect(failures).toEqual([
    expect.objectContaining({
      stage: "check-native-modules",
      error: expect.objectContaining({ code: "ENOENT" }),
    }),
  ]);
  await expect(stat(join(cache, "input.zip"))).rejects.toMatchObject({ code: "ENOENT" });
});

it("rejects a directory posing as a native addon", async () => {
  const zip = new JSZip().file("omp-sdk.json", JSON.stringify(manifest));
  zip.file(`${native}/ordinary.txt`, "fixture contents");
  await saveZip(zip);
  await expect(prepareOmpSdkArchive()).rejects.toThrow(/缺少清单指定的原生模块/);
  expect(failures).toEqual([
    expect.objectContaining({ stage: "check-native-modules", reason: "native-module-missing" }),
  ]);
});

it("removes the input snapshot and retries from a clean runtime after the package manager fails", async () => {
  const { cache } = await saveZip(
    new JSZip()
      .file("omp-sdk.json", JSON.stringify(manifest))
      .file(native, "fixture")
      .file("package.json", "{ invalid package metadata"),
  );
  const runtime = join(cache, "runtime");
  const firstFailure = /bun install --frozen-lockfile --ignore-scripts/;
  await expect(prepareOmpSdkArchive()).rejects.toThrow(firstFailure);
  expect(failures).toEqual([
    expect.objectContaining({ stage: "install-dependencies", exitCode: expect.any(Number) }),
  ]);
  const stale = join(runtime, "stale-build-file");
  await writeFile(stale, "artifact from a failed preparation");
  await expect(prepareOmpSdkArchive()).rejects.toThrow(firstFailure);
  await expect(stat(stale)).rejects.toMatchObject({ code: "ENOENT" });
  await expect(stat(join(cache, "input.zip"))).rejects.toMatchObject({ code: "ENOENT" });
});

async function buildableZip() {
  const template = join(root, "lock-template");
  const zip = new JSZip().file("omp-sdk.json", JSON.stringify(manifest)).file(native, "fixture");
  const packageJson = JSON.stringify({ name: "archive-fixture", workspaces: ["packages/*"] });
  await mkdir(template);
  await writeFile(join(template, "package.json"), packageJson);
  zip.file("package.json", packageJson);
  for (const [pkg, script] of [
    ["stats", "gen:stats"],
    ["collab-web", "gen:export-viewer"],
  ] as const) {
    const directory = join(template, "packages", pkg);
    const definition = JSON.stringify({ name: pkg, scripts: { [script]: "bun generated.ts" } });
    await mkdir(directory, { recursive: true });
    await writeFile(join(directory, "package.json"), definition);
    zip.file(`packages/${pkg}/package.json`, definition);
    zip.file(
      `packages/${pkg}/generated.ts`,
      `await Bun.write("generated.txt", ${JSON.stringify(pkg)});`,
    );
  }
  // All packages are local. Generate the fixture lock with the same Bun that will consume it.
  const child = Bun.spawn(
    [process.execPath, "--no-env-file", "install", "--lockfile-only", "--ignore-scripts"],
    {
      cwd: template,
      stdout: "ignore",
      stderr: "pipe",
    },
  );
  const stderr = await new Response(child.stderr).text();
  expect(await child.exited, stderr).toBe(0);
  zip.file("bun.lock", await readFile(join(template, "bun.lock")));
  return zip;
}

it.each([
  { pkg: "stats", script: "gen:stats", stage: "build-stats", statsBuilt: false },
  {
    pkg: "collab-web",
    script: "gen:export-viewer",
    stage: "build-export-viewer",
    statsBuilt: true,
  },
])(
  "reports $stage failure without the archive snapshot or a finished runtime",
  async ({ pkg, script, stage, statsBuilt }) => {
    const zip = await buildableZip();
    zip.file(`packages/${pkg}/generated.ts`, "process.exit(7);");
    const { cache } = await saveZip(zip);
    await expect(prepareOmpSdkArchive()).rejects.toThrow(`bun --cwd=packages/${pkg} run ${script}`);
    expect(failures).toEqual([expect.objectContaining({ stage, exitCode: expect.any(Number) })]);
    const runtime = join(cache, "runtime");
    const firstOutput = readFile(join(runtime, "packages", "stats", "generated.txt"), "utf8");
    if (statsBuilt) await expect(firstOutput).resolves.toBe("stats");
    else await expect(firstOutput).rejects.toMatchObject({ code: "ENOENT" });
    await expect(
      stat(join(runtime, "packages", "collab-web", "generated.txt")),
    ).rejects.toMatchObject({ code: "ENOENT" });
    await expect(stat(join(cache, "input.zip"))).rejects.toMatchObject({ code: "ENOENT" });
  },
);

it("continues preparation when another connection releases the digest cache lock", async () => {
  const { cache } = await saveZip(await buildableZip());
  await mkdir(cache, { recursive: true });
  const other = new Database(join(cache, "preparation.sqlite"), { create: true });
  other.exec("BEGIN IMMEDIATE");
  let waiting = 0;
  // Real SQLite contention; release the competing transaction during the retry pause.
  const sleep = vi.spyOn(Bun, "sleep").mockImplementationOnce(async () => {
    other.exec("COMMIT");
  });
  setServiceLogWriter((level, _, [message]) => {
    if (level === "info" && message === "正在等待另一实例准备 OMP SDK") waiting++;
  });
  try {
    const runtime = await prepareOmpSdkArchive();
    expect(await readFile(join(runtime, "packages", "stats", "generated.txt"), "utf8")).toBe(
      "stats",
    );
    expect(waiting).toBe(1);
  } finally {
    sleep.mockRestore();
    other.close();
  }
});

it("builds both generated outputs, reuses the digest cache and validates native modules on cache hits", async () => {
  const { cache } = await saveZip(await buildableZip());
  const runtime = await prepareOmpSdkArchive();
  expect(runtime).toBe(join(cache, "runtime"));
  const stats = join(runtime, "packages", "stats", "generated.txt");
  expect(await readFile(stats, "utf8")).toBe("stats");
  expect(await readFile(join(runtime, "packages", "collab-web", "generated.txt"), "utf8")).toBe(
    "collab-web",
  );
  const retained = join(runtime, "retained");
  await writeFile(retained, "cache hit preserves runtime");
  await expect(prepareOmpSdkArchive()).resolves.toBe(runtime);
  expect(await readFile(retained, "utf8")).toBe("cache hit preserves runtime");
  const nativePath = join(runtime, native);
  await rm(nativePath);
  await mkdir(nativePath);
  await expect(prepareOmpSdkArchive()).rejects.toThrow(/缺少清单指定的原生模块/);
  expect(failures).toEqual([
    expect.objectContaining({ stage: "check-native-modules", reason: "native-module-missing" }),
  ]);
  await expect(stat(join(cache, "input.zip"))).rejects.toMatchObject({ code: "ENOENT" });
});
