import type { FullConfig, FullResult, Reporter, Suite } from "@playwright/test/reporter";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, relative, resolve } from "node:path";

const root = resolve(import.meta.dir, "../..");
const outputFile = resolve(root, ".tmp/e2e-timings.json");

export default class TimingsReporter implements Reporter {
  private suite?: Suite;

  onBegin(_config: FullConfig, suite: Suite) {
    this.suite = suite;
  }

  async onEnd({ status, startTime, duration }: FullResult) {
    const selected = this.suite?.allTests() ?? [];
    // 列表模式没有尝试，未运行的 Playwright 占位结果也没有 worker；两者都不覆盖旧报告。
    if (!selected.some((test) => test.results.some(({ workerIndex }) => workerIndex !== -1))) {
      return;
    }

    const tests = selected.map((test) => {
      const [, project, , ...title] = test.titlePath();
      const attempts = test.results.map(({ retry, status, duration, workerIndex }) => ({
        retry,
        status,
        durationMs: workerIndex === -1 ? null : duration,
      }));
      const durationMs = attempts.some((attempt) => attempt.durationMs !== null)
        ? attempts.reduce((total, attempt) => total + (attempt.durationMs ?? 0), 0)
        : null;
      return {
        project,
        file: relative(root, test.location.file),
        line: test.location.line,
        title,
        outcome: test.outcome(),
        durationMs,
        attempts,
      };
    });
    tests.sort((a, b) => (b.durationMs ?? -1) - (a.durationMs ?? -1));

    await mkdir(dirname(outputFile), { recursive: true });
    await writeFile(
      outputFile,
      JSON.stringify({ status, startTime, durationMs: duration, tests }, null, 2) + "\n",
    );
  }
}
