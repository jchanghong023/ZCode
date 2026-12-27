import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "bun:test";

const root = join(import.meta.dir, "../../..");

for (const succeeds of [true, false]) {
  test(`low coverage preserves a ${succeeds ? "passing" : "failing"} test result and its reports`, async () => {
    // 在独立项目中运行真实命令，避免递归发现本用例或覆盖外层报告。
    const temp = join(root, ".tmp");
    await mkdir(temp, { recursive: true });
    const cwd = await mkdtemp(join(temp, "ut-runner-"));
    try {
      for (const path of ["scripts/run-ut.ts", "bunfig.toml", "test/ut/preload.ts"]) {
        await Bun.write(join(cwd, path), Bun.file(join(root, path)));
      }
      await Bun.write(join(cwd, "test/ut/tsconfig.json"), "{}");
      await Bun.write(join(cwd, "scripts/unused.ts"), "export function unused() { return 1; }");
      await Bun.write(join(cwd, "scripts/add.ts"), "export const add = (a, b) => a + b;");
      await Bun.write(
        join(cwd, "test/ut/sample.test.ts"),
        `import { test, expect } from "bun:test";
         import { add } from "../../scripts/add";
         test("sample", () => expect(add(1, 1)).toBe(${succeeds ? 2 : 3}));`,
      );

      const result = Bun.spawnSync([process.execPath, "--no-env-file", "scripts/run-ut.ts"], {
        cwd,
      });
      const report = await Bun.file(join(cwd, ".tmp/ut.xml")).text();
      expect(report).toContain(`tests="1"`);
      expect(report).toContain(`failures="${succeeds ? 0 : 1}"`);
      const summary = await Bun.file(join(cwd, ".tmp/ut-coverage/coverage-summary.json")).json();
      expect(summary["scripts/unused.ts"].functions).toMatchObject({ total: 1, covered: 0 });
      expect(summary["scripts/add.ts"].lines.covered).toBeGreaterThan(0);
      expect(summary.total.lines.pct).toBeLessThan(90);
      expect(summary.total.functions.pct).toBeLessThan(90);
      expect(result.exitCode, result.stderr.toString()).toBe(succeeds ? 0 : 1);
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  });
}
