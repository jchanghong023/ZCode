import { unlink } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, vi } from "bun:test";
import { git, gitCommitAll, gitInit, inTemp, put } from "../engineering-policy/harness.js";

const policy = `version: 1
modules:
  - id: notes
    roots: [notes]
    managed: true
    owner: Workspace
    publicEntrypoints: [index.ts]
global:
  maxFileLines: 2
`;

async function seedWorkspace(cwd: string) {
  await Promise.all([
    put(cwd, "architecture-policy.yaml", policy),
    put(cwd, "notes/module.ts", "export const notes = { requires: [] };\n"),
    put(cwd, "notes/index.ts", "export const note = 1;\n"),
    put(cwd, "notes/CONTRACT.md", "# Notes\n\nDrafts remain private until published.\n"),
  ]);
}

class CliExit extends Error {
  constructor(readonly status: Parameters<typeof process.exit>[0]) {
    super(`Architecture CLI exited with ${status}`);
  }
}

// Import the real CLI in this fork so Istanbul sees it. Only intercept terminal I/O;
// arguments, working directory, policy, workspace discovery and Git are real.
async function runCli(cwd: string, ...args: string[]) {
  const originalDirectory = process.cwd();
  const originalArgv = process.argv;
  const script = fileURLToPath(
    new URL("../../../scripts/architecture/architecture-check.mjs", import.meta.url),
  );
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  const exit = vi.spyOn(process, "exit").mockImplementation((status) => {
    throw new CliExit(status);
  });
  try {
    process.chdir(cwd);
    process.argv = [process.execPath, script, ...args];
    vi.resetModules();
    try {
      // A static import would run the command before its isolated cwd and argv are installed.
      await import("../../../scripts/architecture/architecture-check.mjs");
    } catch (error) {
      if (!(error instanceof CliExit)) throw error;
      return { status: error.status, stdout: log.mock.calls.flat().join("\n") };
    }
    throw new Error("Architecture CLI did not exit");
  } finally {
    process.argv = originalArgv;
    process.chdir(originalDirectory);
    exit.mockRestore();
    log.mockRestore();
  }
}

test("default command checks the whole workspace and reports the failing policy rule", async () => {
  await inTemp(async (cwd) => {
    await seedWorkspace(cwd);
    expect(await runCli(cwd)).toEqual({ status: 0, stdout: "architecture: OK\nviolations: 0" });
    await put(
      cwd,
      "notes/index.ts",
      "export const note = 1;\nexport const draft = 2;\nexport const old = 3;\n",
    );
    expect(await runCli(cwd)).toEqual({
      status: 1,
      stdout:
        "architecture: FAILED\nviolations: 1\n- max-file-lines notes/index.ts: 文件 3 行，超过上限 2 行",
    });
  });
});

test("context --full prints contract contents while summary only lists its path", async () => {
  await inTemp(async (cwd) => {
    await seedWorkspace(cwd);
    const summary = await runCli(cwd, "context", "notes");
    expect(summary.status).toBe(0);
    expect(summary.stdout).toContain("# Architecture context: notes\nowner: Workspace");
    expect(summary.stdout).toContain("- notes/CONTRACT.md");
    expect(summary.stdout).not.toContain("Drafts remain private until published.");
    const full = await runCli(cwd, "context", "notes", "--full");
    expect(full.status).toBe(0);
    expect(full.stdout).toContain(
      "### notes/CONTRACT.md\n\n# Notes\n\nDrafts remain private until published.",
    );
  });
});

test("invalid commands fail with the usage or unknown-command diagnostic", async () => {
  await inTemp(async (cwd) => {
    await expect(runCli(cwd, "context")).rejects.toThrow(
      "用法: bun run architecture:context <module-id>",
    );
    await expect(runCli(cwd, "report")).rejects.toThrow("未知架构命令: report");
  });
});

test("浏览器禁止相对路径引用服务端纯叶子和类型，允许共享契约", async () => {
  await inTemp(async (cwd) => {
    await Promise.all([
      put(
        cwd,
        "architecture-policy.yaml",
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
      ),
      put(cwd, "secondary/leaf.ts", "export const value = 1;"),
      put(cwd, "secondary/type.ts", "export type Id = string;"),
      put(cwd, "primary/shared.ts", "export type Shared = number;"),
      put(
        cwd,
        "primary/index.ts",
        `export { value } from "../secondary/leaf.js";
import type { Id } from "../secondary/type.js";
export type { Shared } from "./shared.js";`,
      ),
    ]);
    const result = await runCli(cwd);
    expect(result.status).toBe(1);
    expect(result.stdout).toContain("browser-node-entrypoint secondary/leaf.ts:");
    expect(result.stdout).toContain("browser-node-contract primary/index.ts:");
    expect(result.stdout).not.toContain("shared.js");
  });
});

test("--changed reports deleted and renamed module artifacts in their original root", async () => {
  await inTemp(async (cwd) => {
    gitInit(cwd);
    git(cwd, "config", "--local", "diff.renames", "true");
    await Promise.all([
      put(
        cwd,
        "architecture-policy.yaml",
        "version: 1\nmodules:\n  - id: sample\n    roots: [primary, secondary]\n    managed: true\n",
      ),
      put(cwd, "primary/index.ts", "export const value = 1;\n"),
      put(cwd, "secondary/module.ts", "export const sample = { requires: [] };\n"),
      put(cwd, "secondary/CONTRACT.md", "# Sample contract\n"),
    ]);
    gitCommitAll(cwd);
    await unlink(join(cwd, "secondary", "module.ts"));
    git(cwd, "mv", "secondary/CONTRACT.md", "secondary/notes.md");

    const result = await runCli(cwd, "check", "--changed", "--base", "HEAD");
    expect(result.status).toBe(1);
    expect(result.stdout).toContain("missing-module-artifact secondary/module.ts:");
    expect(result.stdout).toContain("missing-module-artifact secondary/CONTRACT.md:");
  });
});

test("--changed resolves the base and omits violations in unchanged legacy files", async () => {
  await inTemp(async (cwd) => {
    gitInit(cwd);
    await seedWorkspace(cwd);
    const oldViolation = "export const a = 1;\nexport const b = 2;\nexport const c = 3;\n";
    await put(cwd, "notes/legacy.ts", oldViolation);
    const main = gitCommitAll(cwd);
    git(cwd, "checkout", "--quiet", "-b", "publish");
    await put(cwd, "notes/new.ts", oldViolation);
    gitCommitAll(cwd, "publish change");

    for (const key of [
      "ARCHITECTURE_BASE",
      "CI_MERGE_REQUEST_DIFF_BASE_SHA",
      "CI_MERGE_REQUEST_TARGET_BRANCH_SHA",
      "CI_COMMIT_BEFORE_SHA",
    ])
      vi.stubEnv(key, undefined);
    try {
      expect(await runCli(cwd, "check", "--changed")).toEqual({
        status: 1,
        stdout:
          "architecture: FAILED\nbase: merge-base main\nviolations: 1\n- max-file-lines notes/new.ts: 文件 3 行，超过上限 2 行",
      });
      expect(await runCli(cwd, "check", "--changed", "--base", "HEAD")).toEqual({
        status: 0,
        stdout: "architecture: OK\nbase: merge-base explicit HEAD\nviolations: 0",
      });
      await put(cwd, "notes/new.ts", "export const a = 1;\n");
      expect(await runCli(cwd, "check", "--changed", "--base", main)).toEqual({
        status: 0,
        stdout: `architecture: OK\nbase: merge-base explicit ${main}\nviolations: 0`,
      });
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
