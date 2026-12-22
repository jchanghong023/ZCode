import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";

import { generateThirdPartyNotices } from "../../../scripts/generate-third-party-notices.mjs";

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "zcode-gen-"));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const app = { name: "example", dependencies: { required: "1.0.0" } };
const lock = JSON.stringify({
  lockfileVersion: 2,
  workspaces: { "": app },
  packages: { required: ["required@1.0.0", "", {}, ""] },
});

async function seedPreGraphInputs(): Promise<void> {
  await mkdir(join(root, "third-party"), { recursive: true });
  await writeFile(join(root, "third-party/npm-overrides.json"), "[]\n");
  await writeFile(join(root, "third-party/copied-components.json"), "[]\n");
  await writeFile(join(root, "package.json"), JSON.stringify(app));
  await writeFile(join(root, "bun.lock"), lock);
  await writeFile(join(root, "bunfig.toml"), '[install]\nlinker = "hoisted"\n');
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

  it("fails when a locked production dependency is not installed", async () => {
    await seedPreGraphInputs();
    await expect(generateThirdPartyNotices(root)).rejects.toThrowError(
      "Missing installed dependency: required@1.0.0",
    );
    expect(existsSync(join(root, "THIRD-PARTY-NOTICES.md"))).toBe(false);
  });

  it("fails when manifest dependencies diverge from the lockfile", async () => {
    await seedPreGraphInputs();
    await writeFile(join(root, "package.json"), JSON.stringify({ ...app, dependencies: {} }));
    await expect(generateThirdPartyNotices(root)).rejects.toThrowError(
      "Workspace dependencies differ from bun.lock: ./package.json",
    );
  });

  it("fails when the Bun lockfile or install configuration is absent", async () => {
    await seedPreGraphInputs();
    await rm(join(root, "bun.lock"));
    await expect(generateThirdPartyNotices(root)).rejects.toThrowError(/bun\.lock/);
    await writeFile(join(root, "bun.lock"), lock);
    await rm(join(root, "bunfig.toml"));
    await expect(generateThirdPartyNotices(root)).rejects.toThrowError(/bunfig\.toml/);
    expect(existsSync(join(root, "THIRD-PARTY-NOTICES.md"))).toBe(false);
  });
});
