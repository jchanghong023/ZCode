import { describe, expect, it } from "bun:test";

import { runCommand, runCommandAndReadStdout } from "../../../scripts/spawn-command.mjs";

describe("checked child processes", () => {
  it("runCommand returns normally for a zero exit and throws with command context on failure", () => {
    expect(runCommand(process.execPath, ["-e", "process.exit(0)"]).status).toBe(0);
    expect(() => runCommand(process.execPath, ["-e", "process.exit(3)"])).toThrowError(
      /process\.exit\(3\).*failed \(3\)$/,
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
