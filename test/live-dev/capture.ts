import { networkInterfaces } from "node:os";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";
import { chromium, devices } from "@playwright/test";

const { values } = parseArgs({
  options: {
    origin: { type: "string" },
    zone: { type: "string" },
    project: { type: "string" },
    "run-id": { type: "string" },
    "confirm-fixture-only": { type: "boolean" },
  },
});
const { origin, zone, project, "run-id": runId } = values;
const slug = /^[a-z0-9][a-z0-9-]{0,59}$/;
if (
  !origin ||
  !runId ||
  !slug.test(runId) ||
  !values["confirm-fixture-only"] ||
  (zone !== "yellow" && zone !== "red") ||
  (project !== "desktop" && !(zone === "yellow" && project === "galaxy-s9-plus")) ||
  !process.stdin.isTTY
) {
  throw new Error(
    "须使用交互终端并显式提供 --origin、--zone、--project、--run-id 和 --confirm-fixture-only；" +
      "红区只取证 desktop。请先读 docs/testing/live-dev-acceptance.md。",
  );
}

const url = new URL(origin);
const localHosts = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);
for (const addresses of Object.values(networkInterfaces()))
  for (const address of addresses ?? []) {
    localHosts.add(address.address.toLowerCase());
    if (address.family === "IPv6") localHosts.add(`[${address.address.toLowerCase()}]`);
  }
if (
  url.protocol !== "http:" ||
  !localHosts.has(url.hostname.toLowerCase()) ||
  !url.port ||
  origin !== url.origin
) {
  throw new Error("--origin 必须是本机地址（含真实 IP）且带显式端口的 HTTP origin。");
}

const runDir = resolve(import.meta.dir, "../../.zcode-runtime/live-dev-acceptance", runId);
const output = resolve(runDir, `${zone}-${project}`);
await mkdir(runDir, { recursive: true });
await mkdir(output); // 不覆盖已有验收产物。

const browser = await chromium.launch({ headless: false });
const terminal = createInterface({ input: process.stdin, output: process.stdout });
try {
  const profile =
    project === "galaxy-s9-plus"
      ? devices["Galaxy S9+"]
      : { viewport: { width: 1440, height: 900 }, isMobile: false, hasTouch: false };
  const context = await browser.newContext({ ...profile, locale: "zh-CN" });
  const page = await context.newPage();
  await writeFile(
    resolve(output, "browser.json"),
    JSON.stringify(
      {
        origin,
        zone,
        project,
        runId,
        viewport: profile.viewport,
        chromium: browser.version(),
        startedAt: new Date().toISOString(),
      },
      null,
      2,
    ) + "\n",
  );
  await page.goto(new URL(zone === "yellow" ? "/chat" : "/", url).href);

  // 截图的同名 JSON 不能覆盖已写入的浏览器环境记录。
  const captured = new Set(["browser"]);
  for (;;) {
    const name = (await terminal.question("截图名称（小写字母、数字、连字符；空行退出）：")).trim();
    if (!name) break;
    if (!slug.test(name) || captured.has(name)) {
      console.error("截图名称无效、已经使用或为保留名 browser。");
      continue;
    }
    console.log("5 秒后截图。请回到 Chromium 并保持要取证的状态可见。");
    await Bun.sleep(5_000);
    const address = new URL(page.url());
    if (address.origin !== url.origin) {
      console.error("页面不在明确指定的 origin；未截图。");
      continue;
    }
    await page.screenshot({ path: resolve(output, `${name}.png`) });
    await writeFile(
      resolve(output, `${name}.json`),
      JSON.stringify(
        {
          page: address.href,
          capturedAt: new Date().toISOString(),
        },
        null,
        2,
      ) + "\n",
    );
    captured.add(name);
  }
} finally {
  terminal.close();
  await browser.close();
}
