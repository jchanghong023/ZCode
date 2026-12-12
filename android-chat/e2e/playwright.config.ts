import { defineConfig } from "@playwright/test";
import { fileURLToPath } from "node:url";
import { zoneServer } from "../../playwright.config.ts";

export default defineConfig({
  testDir: ".",
  outputDir: "../../.zcode-runtime/playwright-android",
  reporter: [["list"], ["json", { outputFile: "../../.tmp/e2e-android.json" }]],
  workers: 1,
  timeout: 120_000,
  webServer: { ...zoneServer("yellow"), cwd: fileURLToPath(new URL("../..", import.meta.url)) },
});
