import { mkdtemp, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "bun:test";
import { withUnavailableInstance } from "../../../packages/server/src/production/managed-service/runtime.js";
import { instance } from "../../../packages/server/src/production/managed-service/shared.js";
import { prepareDirectories, resolveDeployment } from "../../../packages/server/src/production/options.js";

let sandbox: string;
beforeEach(async () => {
  sandbox = await realpath(await mkdtemp(join(tmpdir(), "aireq-source-")));
  vi.stubEnv("LOCALAPPDATA", sandbox);
  vi.stubEnv("XDG_STATE_HOME", sandbox);
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(sandbox, { recursive: true, force: true });
});

it.each(["packages/server/src/production/entry-aireq.ts", "scripts/start-production.ts"])(
  "%s 在维护占用分区时拒绝启动，不提前创建业务目录",
  async (entry) => {
    const productRoot = join(sandbox, "product");
    const target = instance({ product: "aireq", productRoot, zone: "red" });
    await withUnavailableInstance(target, async () => {
      const child = Bun.spawn([process.execPath, "--no-env-file", entry, "--root", productRoot, "--zone", "red"], {
        env: { ...process.env, OMP_SDK_ZIP: join(sandbox, "missing.zip") },
        stdout: "ignore", stderr: "ignore",
      });
      expect(await child.exited).toBe(1);
      const log = await readFile(join(sandbox, process.platform === "win32" ? "AIReq" : "aireq", "startup.log"), "utf8");
      expect(log).toMatch(/origin=source-api\toperation=start\tstage=conflict\t.*reason=service-conflict\t/);
      await expect(stat(join(productRoot, "red"))).rejects.toMatchObject({ code: "ENOENT" });
    });
  },
);

it("显式开发根指向正式家庭根时，两区仍只共用开发交接目录和开发配置", async () => {
  const base = join(sandbox, "program");
  const productRoot = join(sandbox, "family");
  const args = ["--root", productRoot, "--mode", "home"];
  const prod = await resolveDeployment(args, "prod", base);
  const original = await readFile(prod.configPath, "utf8");
  const yellow = await resolveDeployment(args, "dev", base);
  expect(yellow.configPath).not.toBe(prod.configPath);
  await writeFile(yellow.configPath, "product: aireq\nmode: home\nredApiPort: 17519\n");
  const red = await resolveDeployment([...args, "--zone", "red"], "dev", base);
  expect(red.port).toBe(17519);
  expect(red.exchange).toBe(yellow.exchange);
  expect(red.exchange).not.toBe(prod.exchange);
  for (const dev of [yellow, red]) {
    await prepareDirectories(dev);
    await expect(stat(join(productRoot, dev.zone, "workspace"))).rejects.toMatchObject({ code: "ENOENT" });
  }
  expect(await readFile(prod.configPath, "utf8")).toBe(original);
});
