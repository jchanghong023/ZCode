import { defineConfig } from "@playwright/test";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { e2eRoot, e2eWebOrigin } from "../../test/e2e/runtime.ts";

export default defineConfig({
  testDir: ".",
  outputDir: "../../.zcode-runtime/playwright-android",
  reporter: [["list"], ["json", { outputFile: "../../.tmp/e2e-android.json" }]],
  workers: 1,
  // 整机流程包含多轮生成、息屏唤醒、断网重连和深度休眠，各步仍独立限时。
  timeout: 240_000,
  webServer: {
    name: "OMP Chat",
    command: `bun --no-env-file run dev:chat --config "${join(e2eRoot(), "chat.yaml")}"`,
    url: `${e2eWebOrigin("chat")}/api/v1/client/configs`,
    cwd: fileURLToPath(new URL("../..", import.meta.url)),
    reuseExistingServer: false,
    timeout: 120_000,
  },
});
