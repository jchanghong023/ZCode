import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { generateThirdPartyNotices } from "../../../scripts/generate-third-party-notices.mjs";

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "zcode-gen-"));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

/**
 * Seed every input generateThirdPartyNotices reads before it consults the
 * pnpm production graph, so each failure below happens before any package
 * manager, install or build step can run. Real generation over a workspace
 * is deliberately out of scope for unit tests.
 */
async function seedPreGraphInputs(): Promise<void> {
  await mkdir(join(root, "third-party"), { recursive: true });
  await writeFile(join(root, "third-party/npm-overrides.json"), "[]\n");
  await writeFile(join(root, "third-party/copied-components.json"), "[]\n");
  await writeFile(join(root, "package.json"), "{}\n");
  await writeFile(join(root, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n");
  await writeFile(join(root, "pnpm-workspace.yaml"), "packages: []\n");
}

describe("generateThirdPartyNotices pre-graph input validation", () => {
  it("fails when the npm overrides registry is missing, without writing output", async () => {
    await seedPreGraphInputs();
    await rm(join(root, "third-party/npm-overrides.json"));
    await expect(generateThirdPartyNotices(root)).rejects.toThrowError(/npm-overrides\.json/);
    expect(existsSync(join(root, "THIRD-PARTY-NOTICES.md"))).toBe(false);
    expect(existsSync(join(root, "third-party/inventory.json"))).toBe(false);
  });

  it("fails when the copied-components registry is missing", async () => {
    await seedPreGraphInputs();
    await rm(join(root, "third-party/copied-components.json"));
    await expect(generateThirdPartyNotices(root)).rejects.toThrowError(/copied-components\.json/);
  });

  it("fails on malformed JSON in either registry instead of guessing entries", async () => {
    await seedPreGraphInputs();
    await writeFile(join(root, "third-party/npm-overrides.json"), "[{broken");
    await expect(generateThirdPartyNotices(root)).rejects.toThrow();
    await writeFile(join(root, "third-party/npm-overrides.json"), "[]\n");
    await writeFile(join(root, "third-party/copied-components.json"), "not json at all");
    await expect(generateThirdPartyNotices(root)).rejects.toThrow();
  });

  it("fails when the root package.json is missing or malformed", async () => {
    await seedPreGraphInputs();
    await rm(join(root, "package.json"));
    await expect(generateThirdPartyNotices(root)).rejects.toThrowError(/package\.json/);
    await writeFile(join(root, "package.json"), "{oops");
    await expect(generateThirdPartyNotices(root)).rejects.toThrow();
  });

  it("fails when the installed snapshot is missing, before any package-manager command runs", async () => {
    await seedPreGraphInputs();
    await expect(generateThirdPartyNotices(root)).rejects.toThrowError(
      "Installed dependency snapshot is missing. Run pnpm install --frozen-lockfile.",
    );
    expect(existsSync(join(root, "THIRD-PARTY-NOTICES.md"))).toBe(false);
  });

  it("fails when the installed snapshot diverged from the root lockfile", async () => {
    await seedPreGraphInputs();
    await mkdir(join(root, "node_modules/.pnpm"), { recursive: true });
    await writeFile(
      join(root, "node_modules/.pnpm/lock.yaml"),
      "lockfileVersion: '9.0'\n# drifted\n",
    );
    await expect(generateThirdPartyNotices(root)).rejects.toThrowError(
      "Installed dependency snapshot differs from pnpm-lock.yaml. Run pnpm install --frozen-lockfile.",
    );
  });

  it("fails when the lockfile or workspace file is absent (freshness inputs)", async () => {
    await seedPreGraphInputs();
    await rm(join(root, "pnpm-lock.yaml"));
    await expect(generateThirdPartyNotices(root)).rejects.toThrowError(/pnpm-lock\.yaml/);
    await writeFile(join(root, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n");
    await rm(join(root, "pnpm-workspace.yaml"));
    await expect(generateThirdPartyNotices(root)).rejects.toThrowError(/pnpm-workspace\.yaml/);
    expect(existsSync(join(root, "THIRD-PARTY-NOTICES.md"))).toBe(false);
  });
});
