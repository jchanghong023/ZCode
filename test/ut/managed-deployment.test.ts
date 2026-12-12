import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { runServiceCommand } from "../../packages/server/src/production/managed-service/cli.js";

it("refuses to install a service without an explicit account, data directory, workspace, and profile", async () => {
  await expect(runServiceCommand(["install"], process.execPath)).rejects.toThrow(
    /--account.*--data-dir.*--workspace.*-P/,
  );
});

it("rejects an unknown zone instead of controlling the default installed service", async () => {
  await expect(runServiceCommand(["stop", "--zone", "blue"], process.execPath)).rejects.toThrow(
    /--zone.*yellow.*red/,
  );
});

it("does not let start override the data directory registered at installation", async () => {
  await expect(
    runServiceCommand(["start", "--data-dir", tmpdir()], process.execPath),
  ).rejects.toThrow(/--data-dir.*install/);
});

it("rejects relative data directories before contacting the system service manager", async () => {
  await expect(
    runServiceCommand(
      [
        "install",
        "--account",
        "aireqsvc",
        "--data-dir",
        "relative-data",
        "--workspace",
        tmpdir(),
        "-P",
        "default",
      ],
      process.execPath,
    ),
  ).rejects.toThrow(/dataDir.*绝对路径/);
});

it("prevents an installation directory from becoming a writable data directory", async () => {
  const root = await mkdtemp(join(tmpdir(), "aireq-install-test-"));
  try {
    const executable = join(root, process.platform === "win32" ? "aireq.exe" : "aireq");
    const data = join(root, "data");
    await mkdir(data);
    await writeFile(executable, "");
    await expect(
      runServiceCommand(
        [
          "install",
          "--account",
          "aireqsvc",
          "--data-dir",
          data,
          "--workspace",
          root,
          "-P",
          "default",
        ],
        executable,
      ),
    ).rejects.toThrow(/不能放在程序目录下/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
