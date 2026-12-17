import { defineConfig, devices } from "@playwright/test";
import { employeeAvatarOrigin } from "./test/e2e/employee-avatar-fixture.ts";
import {
  appendedAdministrator,
  e2eOriginalImageOrigin,
  e2ePorts,
  e2eRoot,
  e2eWebOrigin,
  freeDiscussionDirectory,
  type E2EZone,
} from "./test/e2e/runtime.ts";

export function zoneServer(zone: E2EZone) {
  const { host, backend, web } = e2ePorts(zone);
  return {
    name: `bun run dev（${zone === "yellow" ? "黄区" : "红区"}）`,
    command: `bun --no-env-file run dev --zone ${zone} --webPort ${web} --apiPort ${backend} --pwd "${freeDiscussionDirectory(zone)}"${zone === "yellow" ? ` --append-admin ${appendedAdministrator}` : ""}`,
    // Check the API through the same Vite origin used by the browser, not a static page.
    url: `${e2eWebOrigin(zone)}/api/v1/client/configs`,
    reuseExistingServer: false,
    timeout: 120_000,
    env: {
      ZCODE_SERVER_HOST: host,
      ZCODE_DEV_ROOT: e2eRoot(),
      ZCODE_CLOUDDRAGON_IMAGE_ORIGIN: e2eOriginalImageOrigin(),
      VITE_AIREQ_EMPLOYEE_AVATAR_URL_TEMPLATE: `${employeeAvatarOrigin}/{工号}/120`,
    },
  };
}

export default defineConfig({
  testDir: "./test/e2e",
  outputDir: ".zcode-runtime/playwright",
  timeout: 30_000,
  maxFailures: 0,
  reporter: [
    [process.env.CI ? "dot" : "list"],
    ["json", { outputFile: ".tmp/e2e.json" }],
    ["./test/e2e/timings-reporter.ts"],
  ],
  workers: 1,
  use: {
    baseURL: e2eWebOrigin("yellow"),
    browserName: "chromium",
    headless: true,
    locale: "zh-CN",
    screenshot: "only-on-failure",
    trace: "retain-on-failure",
  },
  projects: [
    {
      name: "desktop",
      testMatch: "**/*.spec.ts",
      grepInvert: /@android-chat-layout/,
      use: { viewport: { width: 1440, height: 900 }, isMobile: false, hasTouch: false },
    },
    {
      name: "galaxy-s9-plus",
      testMatch: "**/chat*.spec.ts",
      grepInvert: /@desktop-chat-layout/,
      use: { ...devices["Galaxy S9+"] },
    },
  ],
  webServer: [zoneServer("yellow"), zoneServer("red")],
});
