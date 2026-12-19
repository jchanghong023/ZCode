import { resolve } from "node:path";
import { randomUUID } from "node:crypto";
process.env.ST_RUN_ID = randomUUID();
import { defineConfig } from "vitest/config";

if (!process.versions.bun) throw new Error("Vitest must run under Bun");

export default defineConfig({
  // 为测试固定遥测端点。
  define: {
    __ZCODE_TELEMETRY_REPORT_ENDPOINT__: JSON.stringify("https://zcode.z.ai/api/v1/event/report"),
  },
  resolve: {
    alias: [
      ...Object.entries({
        "@zcode/client": "packages/client/src/index.ts",
        "@zcode/services/aireq": "packages/services/src/aireq/index.ts",
        "@zcode/shared/zcode-protocol-v4": "packages/shared/src/zcode-protocol-v4/index.ts",
        "@zcode/services": "packages/services/src/index.ts",
        "@zcode/shared": "packages/shared/src/index.ts",
        "@zcode/rpc": "packages/rpc/src/index.ts",
        "@zcode/ui": "packages/ui/src/index.ts",
        "@zcode/web/chat": "packages/web/src/chat/index.tsx",
      }).map(([name, path]) => ({
        find: new RegExp(`^${name}$`),
        replacement: resolve(__dirname, path),
      })),
      { find: "@", replacement: resolve(__dirname, "packages/ui/src") },
    ],
  },
  test: {
    // Bun 原生 Zod namespace 含 __esModule；Vitest 将其误当 CJS 展平后会丢失命名导出 z。
    // 仅让 Zod 经 Vite 的 ESM 转换，保留其他依赖既有的 CJS interop 与测试语义。
    server: {
      deps: { inline: ["zod"] },
    },
    // 隐藏通过用例的日志，保留失败诊断。
    silent: "passed-only",
    // Bun 使用 JavaScriptCore。Istanbul 在转换时插桩，不依赖 Node/V8 的探查器。
    coverage: {
      provider: "istanbul",
      include: [
        "packages/*/src/**/*.{ts,tsx,js,jsx,mts,cts,mjs,cjs}",
        "android-chat/web/src/**/*.{ts,tsx,js,jsx,mts,cts,mjs,cjs}",
        "scripts/**/*.{ts,tsx,js,jsx,mts,cts,mjs,cjs}",
      ],
      exclude: ["**/*.d.{ts,mts,cts}"],
      // 即使按文件筛选测试，也不能把从未加载的产品代码移出分母。
      cleanOnRerun: false,
      reportOnFailure: true,
      reportsDirectory: ".tmp/ut-coverage",
      reporter: ["text-summary", "json-summary", "html"],
      thresholds: { lines: 90, statements: 90, functions: 90, branches: 90 },
      watermarks: {
        lines: [50, 90],
        statements: [50, 90],
        functions: [50, 90],
        branches: [50, 90],
      },
    },
    hookTimeout: 30_000,
    testTimeout: 30_000,
    projects: [
      {
        extends: true,
        test: {
          name: "st",
          include: ["test/st/*.test.ts"],
          pool: "forks",
          execArgv: process.execArgv,
          fileParallelism: false,
          maxWorkers: 1,
          testTimeout: Number(process.env.ST_TIMEOUT_MS) || 120_000,
          hookTimeout: Number(process.env.ST_TIMEOUT_MS) || 120_000,
        },
      },
      {
        extends: true,
        // Vite 的模块运行器提供标准的 dirname/filename，而启动脚本使用 Bun 的别名。
        oxc: {
          define: {
            "import.meta.dir": "import.meta.dirname",
            "import.meta.path": "import.meta.filename",
          },
        },
        test: {
          name: "engineering",
          include: ["test/ut/**/*.test.{ts,tsx}"],
          expect: { requireAssertions: true },
          pool: "forks",
          // 每个文件独立 Bun 进程，限制同时加载大型组件树和覆盖率映射的进程数。
          execArgv: process.execArgv,
          maxWorkers: 4,
        },
      },
    ],
  },
});
