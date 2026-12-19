import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

/**
 * Exercise only the argument/output validation that release scripts perform
 * before any extraction, install or build step. Valid-hash happy paths are
 * intentionally never driven to completion here: a correct invocation would
 * unpack an SDK and compile a release binary.
 */
const scriptsDir = fileURLToPath(new URL("../../../scripts/", import.meta.url));
const run = (script: string, args: string[]) =>
  spawnSync(process.execPath, [join(scriptsDir, script), ...args], {
    encoding: "utf8",
    timeout: 60_000,
  });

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

  it("requires an archive argument and a 64-hex expected hash", () => {
    for (const args of [
      [],
      ["only-archive.zip"],
      ["archive.zip", "g".repeat(64)],
      ["archive.zip", "a".repeat(63)],
      ["archive.zip", "a".repeat(65)],
      ["a.zip", wrongHash, "out.zip", "extra-positional"],
    ]) {
      const result = run("build-production.ts", args);
      expect(result.status).not.toBe(0);
      expect(`${result.stdout}\n${result.stderr}`).toContain("Usage on Windows/Linux x64");
    }
  });

  it("rejects a valid hash of different archive bytes without writing the output", async () => {
    const archive = join(root, "fake-sdk.zip");
    const output = join(root, "release.zip");
    await writeFile(archive, "bytes A");
    const hashOfB = createHash("sha256").update("bytes B").digest("hex");
    const result = run("build-production.ts", [archive, hashOfB, output]);
    expect(result.status).not.toBe(0);
    expect(`${result.stdout}\n${result.stderr}`).toContain("OMP SDK ZIP SHA-256 mismatch");
    expect(existsSync(output)).toBe(false);
  });

  it("requires a .zip output path before hashing", async () => {
    const archive = join(root, "fake-sdk.zip");
    await writeFile(archive, "whatever");
    const result = run("build-production.ts", [archive, wrongHash, join(root, "release.tar")]);
    expect(result.status).not.toBe(0);
    expect(`${result.stdout}\n${result.stderr}`).toContain("must end in .zip");
  });

  it("refuses to overwrite the input archive itself as the output path", async () => {
    const archive = join(root, "sdk.zip");
    const original = "do not clobber me";
    await writeFile(archive, original);
    const result = run("build-production.ts", [archive, wrongHash, archive]);
    expect(result.status).not.toBe(0);
    expect(`${result.stdout}\n${result.stderr}`).toContain(
      "The output path must differ from the SDK ZIP",
    );
    expect(readFileSync(archive, "utf8")).toBe(original);
  });
});
