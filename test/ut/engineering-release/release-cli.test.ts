import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readWebAssets } from "../../../scripts/build-production-entry.js";

/**
 * Exercise only the argument/output validation that release scripts perform
 * before any extraction, install or build step. Valid-hash happy paths are
 * intentionally never driven to completion here: a correct invocation would
 * unpack an SDK and compile a release binary.
 */
const scriptsDir = fileURLToPath(new URL("../../../scripts/", import.meta.url));
const run = (script: string, args: string[], env = process.env) =>
  spawnSync(process.execPath, ["--no-env-file", join(scriptsDir, script), ...args], {
    encoding: "utf8",
    timeout: 60_000,
    env,
  });
const releaseExtension = process.platform === "win32" ? ".exe" : ".zip";

it("licenses.mjs rejects extra arguments with usage and exit 2 before doing any work", () => {
  const result = run("licenses.mjs", ["notices", "extra"]);
  expect(result.status).toBe(2);
  expect(result.stderr).toContain("bun scripts/licenses.mjs [notices|check]");
});

describe("bootstrap.mjs argument validation", () => {
  it("rejects any argument before installing or building", () => {
    const result = run("bootstrap.mjs", ["--whatever"]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("不支持的参数");
    expect(result.stderr).toContain("--whatever");
  });
});

describe("build-production.ts pre-build validation", () => {
  const wrongHash = "0".repeat(64);
  let root: string;
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "zcode-release-cli-"));
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it("requires a product, an archive and a 64-hex expected hash", () => {
    const product = ["--product", "aireq"];
    for (const args of [
      ["archive.zip", wrongHash],
      ["archive.zip", wrongHash, "--product", "chat"],
      ["archive.zip", wrongHash, "--product", "aireq", "--product", "omp-chat"],
      product,
      ["only-archive.zip", ...product],
      ["archive.zip", "g".repeat(64), ...product],
      ["archive.zip", "a".repeat(63), ...product],
      ["archive.zip", "a".repeat(65), ...product],
      ["a.zip", wrongHash, "out.zip", "extra-positional", ...product],
    ]) {
      const result = run("build-production.ts", args);
      expect(result.status).not.toBe(0);
      expect(`${result.stdout}\n${result.stderr}`).toContain("Usage on Windows/Linux x64");
    }
  });

  it.skipIf(process.platform !== "linux")("does not release OMP Chat on Linux", () => {
    const result = run("build-production.ts", ["archive.zip", wrongHash, "--product", "omp-chat"]);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("OMP Chat is only released on Windows x64");
  });

  it("rejects a valid hash of different archive bytes without writing the output", async () => {
    const archive = join(root, "fake-sdk.zip");
    const output = join(root, `release${releaseExtension}`);
    await writeFile(archive, "bytes A");
    const hashOfB = createHash("sha256").update("bytes B").digest("hex");
    const result = run("build-production.ts", [archive, hashOfB, output, "--product", "aireq"]);
    expect(result.status).not.toBe(0);
    expect(`${result.stdout}\n${result.stderr}`).toContain("OMP SDK ZIP SHA-256 mismatch");
    expect(existsSync(output)).toBe(false);
  });

  it("rejects the other platform's artifact extension before hashing", async () => {
    const archive = join(root, "fake-sdk.zip");
    const incompatibleExtension = releaseExtension === ".zip" ? ".exe" : ".zip";
    const result = run("build-production.ts", [
      archive, wrongHash, join(root, `release${incompatibleExtension}`), "--product", "aireq",
    ]);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain(`must end in ${releaseExtension}`);
  });

  it("refuses to overwrite the input archive itself as the output path", async () => {
    const archive = join(root, "sdk.zip");
    const original = "do not clobber me";
    await writeFile(archive, original);
    const result = run("build-production.ts", [archive, wrongHash, archive, "--product", "aireq"]);
    expect(result.status).not.toBe(0);
    expect(`${result.stdout}\n${result.stderr}`).toContain(
      "The output path must differ from the SDK ZIP",
    );
    expect(readFileSync(archive, "utf8")).toBe(original);
  });
});

describe.skipIf(process.platform !== "win32")("packaged offline CloudDragon", () => {
  let directory: string;
  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), "release-cloud-"));
  });
  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  it.each(["company", "home"] as const)("uses persisted %s mode and not the inherited database", async (mode) => {
    await writeFile(join(directory, "aireq.yaml"), `product: aireq\nmode: ${mode}\nzone: yellow\n`);
    const unrelated = join(directory, "unrelated.sqlite");
    const result = run("build-production-cloud.ts", [
      "clouddragon", "--root", directory, "--zone", "yellow", "--mode", "home", "project", "list",
    ], {
      ...process.env,
      ZCODE_CLOUDDRAGON_MODE: "mock",
      ZCODE_CLOUDDRAGON_MOCK_DB: unrelated,
    });

    if (mode === "company") {
      expect(result.status).toBe(2);
      expect(result.stderr).toContain("离线云龙仅可用于家庭测试黄区");
      expect(existsSync(join(directory, "yellow", "clouddragon.sqlite"))).toBe(false);
    } else {
      expect(result.status).toBe(0);
      expect(JSON.parse(result.stdout).ok).toBe(true);
      expect(existsSync(join(directory, "yellow", "clouddragon.sqlite"))).toBe(true);
    }
    expect(existsSync(unrelated)).toBe(false);
  });

  it("does not let the embedded worker run public maintenance commands", () => {
    const database = join(directory, "clouddragon.sqlite");
    const result = run("build-production-cloud.ts", ["__clouddragon", "demo", "reset", "--confirm"], {
      ...process.env,
      ZCODE_CLOUDDRAGON_MODE: "mock",
      ZCODE_CLOUDDRAGON_MOCK_DB: database,
    });
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("离线云龙内部入口不支持该命令");
    expect(existsSync(database)).toBe(false);
  });
});

describe("release web asset digest", () => {
  let directory: string;
  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), "release-web-"));
    await mkdir(join(directory, "assets"));
    await writeFile(join(directory, "index.html"), "<h1>product</h1>");
    await writeFile(join(directory, "assets/main.js"), "setup();");
  });
  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  it("tracks packaged bytes and URLs but not omitted source maps", async () => {
    const original = await readWebAssets(directory);
    await writeFile(join(directory, "assets/main.js.map"), "debug map");
    expect(await readWebAssets(directory)).toEqual(original);

    await rename(join(directory, "assets/main.js"), join(directory, "assets/new.js"));
    const renamed = await readWebAssets(directory);
    expect(renamed.sha256).not.toBe(original.sha256);

    await writeFile(join(directory, "assets/new.js"), "update();");
    expect((await readWebAssets(directory)).sha256).not.toBe(renamed.sha256);
  });

  it("rejects a stale combined web output instead of publishing /chat", async () => {
    await mkdir(join(directory, "chat"));
    await writeFile(join(directory, "chat/index.html"), "<h1>other product</h1>");
    await expect(readWebAssets(directory)).rejects.toThrow("Unexpected legacy /chat entry");
  });
});
