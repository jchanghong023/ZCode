import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import {
  pinnedPnpmVersion,
  pnpmArgs,
  runCommand,
  runCommandAndReadStdout,
} from "../../../scripts/spawn-command.mjs";

const rootPackageJson = JSON.parse(
  readFileSync(fileURLToPath(new URL("../../../package.json", import.meta.url)), "utf8"),
) as { packageManager?: string };

describe("pinned pnpm invocation", () => {
  it("pins exactly the version declared in the root packageManager field", () => {
    expect(rootPackageJson.packageManager).toMatch(/^pnpm@\d+\.\d+\.\d+$/);
    expect(pinnedPnpmVersion).toBe(rootPackageJson.packageManager?.slice("pnpm@".length));
    expect(pinnedPnpmVersion).toMatch(/^\d+\.\d+\.\d+$/);
  });

  it("builds a bun x invocation that never falls back to a system pnpm shim", () => {
    const args = ["install", "--frozen-lockfile"];
    expect(pnpmArgs(args)).toEqual([
      "x",
      "--bun",
      "--package",
      `pnpm@${pinnedPnpmVersion}`,
      "pnpm",
      "install",
      "--frozen-lockfile",
    ]);
    // The caller's array is not mutated or aliased.
    expect(args).toEqual(["install", "--frozen-lockfile"]);
    expect(pnpmArgs([])).toEqual(["x", "--bun", "--package", `pnpm@${pinnedPnpmVersion}`, "pnpm"]);
  });
});

describe("checked child processes", () => {
  it("runCommand returns normally for a zero exit and throws with command context on failure", () => {
    expect(runCommand(process.execPath, ["-e", "process.exit(0)"]).status).toBe(0);
    expect(() => runCommand(process.execPath, ["-e", "process.exit(3)"])).toThrowError(
      new RegExp(`failed \\(3\\)$`),
    );
    expect(() => runCommand(process.execPath, ["-e", "process.exit(3)"])).toThrowError(
      /process\.exit\(3\)/,
    );
  });

  it("runCommandAndReadStdout captures stdout verbatim, including trailing newline", () => {
    const out = runCommandAndReadStdout(process.execPath, [
      "-e",
      "process.stdout.write('alpha\\nbeta\\n')",
    ]);
    expect(out).toBe("alpha\nbeta\n");
    const empty = runCommandAndReadStdout(process.execPath, ["-e", "process.exit(0)"]);
    expect(empty).toBe("");
  });

  it("runCommandAndReadStdout propagates non-zero exits instead of swallowing output", () => {
    expect(() => runCommandAndReadStdout(process.execPath, ["-e", "process.exit(7)"])).toThrowError(
      /failed \(7\)/,
    );
  });

  it("a nonexistent command surfaces the spawn error rather than a generic failure", () => {
    expect(() => runCommand("zcode-definitely-not-a-real-command-xyz", [])).toThrowError(
      /ENOENT|Executable not found in \$PATH/,
    );
  });
});
