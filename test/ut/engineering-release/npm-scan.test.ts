import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  assertInstalledProductionPackages,
  hashBytes,
  scanInstalledPackages,
} from "../../../scripts/third-party-npm.mjs";

type Pkg = { name: string; version: string; [key: string]: unknown };
type InstalledEntry = { pkg: Pkg; directory: string };
type ScanResult = Map<string, InstalledEntry>;

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "zcode-scan-"));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

async function writePackage(dir: string, pkg: Record<string, unknown>): Promise<void> {
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "package.json"), JSON.stringify(pkg));
}

describe("hashBytes", () => {
  it("matches the published SHA-256 vectors for empty, abc and pangram inputs", () => {
    expect(hashBytes(Buffer.alloc(0))).toBe(
      "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    );
    expect(hashBytes(Buffer.from("abc", "utf8"))).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
    expect(hashBytes(Buffer.from("The quick brown fox jumps over the lazy dog", "utf8"))).toBe(
      "d7a8fbb307d7809469ca9abcb0082e4f8d5651e46d3cdb762d02d0bf37c9e592",
    );
  });

  it("hashes raw bytes verbatim (CRLF differs from LF) and is deterministic", () => {
    const lf = hashBytes(Buffer.from("a\nb\n", "utf8"));
    expect(hashBytes(Buffer.from("a\r\nb\r\n", "utf8"))).not.toBe(lf);
    expect(hashBytes(Buffer.from("a\nb\n", "utf8"))).toBe(lf);
    expect(hashBytes(Buffer.from([0, 1, 2, 255]))).toMatch(/^[0-9a-f]{64}$/);
    expect(hashBytes(Buffer.from([0, 1, 2, 255]))).not.toBe(hashBytes(Buffer.from([0, 1, 2, 254])));
  });
});

describe("assertInstalledProductionPackages", () => {
  const entry = (name: string, version: string): InstalledEntry => ({
    pkg: { name, version },
    directory: join(root, "node_modules", name),
  });

  it("passes when every required exact version is installed, and for an empty requirement", () => {
    const installed: ScanResult = new Map([
      ["alpha@1.0.0", entry("alpha", "1.0.0")],
      ["@scope/beta@2.0.0", entry("@scope/beta", "2.0.0")],
    ]);
    const required = new Map([
      ["alpha@1.0.0", { name: "alpha", version: "1.0.0" }],
      ["@scope/beta@2.0.0", { name: "@scope/beta", version: "2.0.0" }],
    ]);
    expect(() => assertInstalledProductionPackages(required, installed)).not.toThrow();
    expect(() => assertInstalledProductionPackages(new Map(), installed)).not.toThrow();
  });

  it("reports the first missing package by its exact name@version", () => {
    const installed: ScanResult = new Map([["alpha@1.0.0", entry("alpha", "1.0.0")]]);
    const required = new Map([
      ["alpha@1.0.0", { name: "alpha", version: "1.0.0" }],
      ["gamma@3.1.4", { name: "gamma", version: "3.1.4" }],
      ["delta@9.9.9", { name: "delta", version: "9.9.9" }],
    ]);
    expect(() => assertInstalledProductionPackages(required, installed)).toThrowError(
      "Missing installed dependency: gamma@3.1.4",
    );
  });

  it("does not accept a different installed version as satisfying the requirement", () => {
    const installed: ScanResult = new Map([["alpha@1.0.1", entry("alpha", "1.0.1")]]);
    const required = new Map([["alpha@1.0.0", { name: "alpha", version: "1.0.0" }]]);
    expect(() => assertInstalledProductionPackages(required, installed)).toThrowError(
      "Missing installed dependency: alpha@1.0.0",
    );
  });
});

describe("scanInstalledPackages", () => {
  it("collects unscoped, scoped and nested packages from root and project node_modules", async () => {
    await writePackage(join(root, "node_modules/alpha"), {
      name: "alpha",
      version: "1.0.0",
      license: "MIT",
    });
    await writePackage(join(root, "node_modules/@scope/beta"), {
      name: "@scope/beta",
      version: "2.0.0",
    });
    await writePackage(join(root, "node_modules/alpha/node_modules/nested"), {
      name: "nested",
      version: "3.0.0",
    });
    const projectPath = join(root, "packages/app");
    await writePackage(join(projectPath, "node_modules/local-dep"), {
      name: "local-dep",
      version: "4.0.0",
    });

    const scanned = (await scanInstalledPackages(root, [{ path: projectPath }])) as ScanResult;
    expect(new Set(scanned.keys())).toEqual(
      new Set(["alpha@1.0.0", "@scope/beta@2.0.0", "nested@3.0.0", "local-dep@4.0.0"]),
    );
    expect(scanned.get("alpha@1.0.0")?.pkg.license).toBe("MIT");
    expect(scanned.get("nested@3.0.0")?.directory).toContain(
      join("alpha", "node_modules", "nested"),
    );
  });

  it("returns an empty map when no node_modules exist anywhere", async () => {
    const scanned = (await scanInstalledPackages(root, [
      { path: join(root, "packages/absent") },
    ])) as ScanResult;
    expect(scanned.size).toBe(0);
  });

  it("skips dot-directories and scan recurses past packages without name/version", async () => {
    await writePackage(join(root, "node_modules/.hidden"), { name: "hidden", version: "0.0.1" });
    await writePackage(join(root, "node_modules/.pnpm/store-pkg"), {
      name: "store-pkg",
      version: "0.0.2",
    });
    // Intermediate folder with an unusable manifest: not registered, but its
    // nested real package is still discovered.
    await writePackage(join(root, "node_modules/box/node_modules/inner"), {
      name: "inner",
      version: "5.0.0",
    });
    await writePackage(join(root, "node_modules/box"), { private: true });

    const scanned = (await scanInstalledPackages(root, [])) as ScanResult;
    expect([...scanned.keys()]).toEqual(["inner@5.0.0"]);
  });

  it("scans the same tree once when the root is also listed as a project", async () => {
    await writePackage(join(root, "node_modules/alpha"), { name: "alpha", version: "1.0.0" });
    const scanned = (await scanInstalledPackages(root, [
      { path: root },
      { path: root },
    ])) as ScanResult;
    expect([...scanned.keys()]).toEqual(["alpha@1.0.0"]);
  });

  it("fails loudly on a malformed package.json instead of silently skipping the package", async () => {
    await mkdir(join(root, "node_modules/broken"), { recursive: true });
    await writeFile(join(root, "node_modules/broken/package.json"), "{not json");
    await expect(scanInstalledPackages(root, [])).rejects.toThrow();
  });

  it("distinguishes two installed versions of the same package by exact version key", async () => {
    await writePackage(join(root, "node_modules/alpha"), { name: "alpha", version: "1.0.0" });
    await writePackage(join(root, "node_modules/consumer/node_modules/alpha"), {
      name: "alpha",
      version: "2.0.0",
    });
    await writePackage(join(root, "node_modules/consumer"), { name: "consumer", version: "0.1.0" });
    const scanned = (await scanInstalledPackages(root, [])) as ScanResult;
    expect(scanned.has("alpha@1.0.0")).toBe(true);
    expect(scanned.has("alpha@2.0.0")).toBe(true);
    // And the production assertion accepts exactly these keys.
    expect(() =>
      assertInstalledProductionPackages(
        new Map([["alpha@2.0.0", { name: "alpha", version: "2.0.0" }]]),
        scanned,
      ),
    ).not.toThrow();
  });
});
