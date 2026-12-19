import { execFileSync, spawnSync } from "node:child_process";
import { mkdtemp, mkdir, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";

const checker = fileURLToPath(
  new URL("../../../scripts/architecture/architecture-check.mjs", import.meta.url),
);

async function fixture() {
  const cwd = await mkdtemp(join(tmpdir(), "zcode-architecture-"));
  const git = (...args: string[]) => execFileSync("git", args, { cwd, stdio: "pipe" });
  try {
    await Promise.all([mkdir(join(cwd, "primary")), mkdir(join(cwd, "secondary"))]);
    await Promise.all([
      writeFile(
        join(cwd, "architecture-policy.yaml"),
        "version: 1\nmodules:\n  - id: sample\n    roots: [primary, secondary]\n    managed: true\n",
      ),
      writeFile(join(cwd, "primary", "index.ts"), "export const value = 1;\n"),
      writeFile(join(cwd, "secondary", "module.ts"), "export const sample = { requires: [] };\n"),
      writeFile(join(cwd, "secondary", "CONTRACT.md"), "# Sample contract\n"),
    ]);
    git("init", "--quiet", "--template=");
    git("config", "--local", "diff.renames", "true");
    git("add", ".");
    git(
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=fixture@example.invalid",
      "-c",
      "core.hooksPath=.git/no-hooks",
      "commit",
      "--quiet",
      "--no-gpg-sign",
      "-m",
      "fixture",
    );
    return { cwd, git };
  } catch (error) {
    await rm(cwd, { recursive: true, force: true });
    throw error;
  }
}

function check(cwd: string) {
  const result = spawnSync(process.execPath, [checker, "check", "--changed", "--base", "HEAD"], {
    cwd,
    encoding: "utf8",
  });
  if (result.error) throw result.error;
  return result;
}

test("浏览器禁止相对路径引用服务端纯叶子和类型，允许共享契约", async () => {
  const { cwd } = await fixture();
  try {
    await writeFile(
      join(cwd, "architecture-policy.yaml"),
      `version: 1
modules:
  - id: browser
    roots: [primary]
  - id: server
    roots: &server [secondary]
global:
  browserScopes: [primary]
  nodeScopes: *server
`,
    );
    await writeFile(join(cwd, "secondary", "leaf.ts"), "export const value = 1;");
    await writeFile(join(cwd, "secondary", "type.ts"), "export type Id = string;");
    await writeFile(join(cwd, "primary", "shared.ts"), "export type Shared = number;");
    await writeFile(
      join(cwd, "primary", "index.ts"),
      `export { value } from "../secondary/leaf.js";
import type { Id } from "../secondary/type.js";
export type { Shared } from "./shared.js";`,
    );
    const result = check(cwd);
    expect(result.status, result.stderr).toBe(1);
    expect(result.stdout).toContain("browser-node-entrypoint secondary/leaf.ts:");
    expect(result.stdout).toContain("browser-node-contract primary/index.ts:");
    expect(result.stdout).not.toContain("shared.js");
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});

test("incremental architecture check reports the deleted module definition in its original root", async () => {
  const { cwd } = await fixture();
  try {
    await unlink(join(cwd, "secondary", "module.ts"));
    const result = check(cwd);
    expect(result.status, result.stderr).toBe(1);
    expect(result.stdout).toContain("missing-module-artifact secondary/module.ts:");
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});

test("incremental architecture check reports a renamed contract at the old path", async () => {
  const { cwd, git } = await fixture();
  try {
    git("mv", "secondary/CONTRACT.md", "secondary/notes.md");
    const result = check(cwd);
    expect(result.status, result.stderr).toBe(1);
    expect(result.stdout).toContain("missing-module-artifact secondary/CONTRACT.md:");
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});
