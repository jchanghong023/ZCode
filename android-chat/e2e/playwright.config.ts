import { defineConfig } from "@playwright/test";
import { fileURLToPath } from "node:url";
import { zoneServer } from "../../playwright.config.ts";

export default defineConfig({
  testDir: ".",
  outputDir: "../../.zcode-runtime/playwright-android",
  reporter: [["list"], ["json", { outputFile: "../../.tmp/e2e-android.json" }]],
  workers: 1,
  // 整机流程包含多轮生成、息屏唤醒、断网重连和深度休眠，各步仍独立限时。
  timeout: 240_000,
  webServer: (["yellow", "red"] as const).map((zone) => ({
    ...zoneServer(zone),
    cwd: fileURLToPath(new URL("../..", import.meta.url)),
  })),
});
