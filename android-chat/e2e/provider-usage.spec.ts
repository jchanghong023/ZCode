import { chromium, expect, test, type Locator } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expectTouchTarget } from "../../test/e2e/chat-browser.ts";
import { startQuotaChat } from "../../test/e2e/chat-provider-usage-fixture.ts";

const appId = "com.zcode.chat.e2e";
const apk = fileURLToPath(new URL("../app/build/outputs/apk/e2e/app-e2e.apk", import.meta.url));
const exact = true;

test("安卓额度触控及分层返回：切换服务器后不显示迟到的旧额度", async () => {
  test.setTimeout(75_000);
  const serial = process.env.OMP_ANDROID_E2E_SERIAL;
  if (!serial || !/^emulator-\d+$/.test(serial)) {
    throw new Error("请设置 OMP_ANDROID_E2E_SERIAL 为测试模拟器的序列号（不使用真机）。");
  }
  if (!existsSync(apk)) throw new Error("请先在 android-chat 运行 :app:assembleE2e。");
  const adb = (...args: string[]) => execFileSync("adb", ["-s", serial, ...args], {
    encoding: "utf8", timeout: 30_000,
  }).trim();
  const late = Promise.withResolvers<void>();
  const first = await startQuotaChat({
    accounts: [{ tokens: 37, requests: 9 }],
    holdReport: late.promise,
  });
  try {
    const second = await startQuotaChat({ accounts: [{ tokens: 82, requests: 2 }] });
    try {
      if (adb("shell", "pm", "list", "packages", appId).split(/\r?\n/).includes(`package:${appId}`)) {
        adb("uninstall", appId);
      }
      adb("install", "-g", apk);
      try {
        adb("shell", "am", "start", "-W", "-n", `${appId}/com.zcode.chat.ChatActivity`);
        const pid = adb("shell", "pidof", appId);
        const port = adb("forward", "tcp:0", `localabstract:webview_devtools_remote_${pid}`);
        try {
          const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`, {
            noDefaults: true, timeout: 15_000,
          });
          try {
            const context = browser.contexts()[0]!;
            const page = context.pages()[0]!;
            page.setDefaultTimeout(5_000);
            const cdp = await context.newCDPSession(page);
            async function tap(control: Locator) {
              const point = await expectTouchTarget(control, 48);
              await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [point] });
              await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
            }
            async function saveServer(name: string, port: number) {
              const connection = page.getByRole("dialog", { name, exact });
              // Discovery may remove the disabled manual option and expose the input instead.
              const manual = connection.getByRole("button", { name: "手动填写地址", exact })
                .and(page.locator("button:enabled"));
              const address = connection.getByRole("textbox", { name: "服务器地址", exact });
              await expect(address.or(manual)).toBeVisible({ timeout: 10_000 });
              if (!(await address.isVisible())) await manual.click();
              await address.fill(`10.0.2.2:${port}`);
              await connection.getByRole("button", { name: "连接并保存", exact }).click();
              await expect(connection).toBeHidden({ timeout: 12_000 });
            }

            const main = page.getByRole("main");
            const sidebar = page.getByRole("complementary", { name: "会话列表", exact });
            const openRecent = main.getByRole("button", { name: "打开会话列表", exact });
            const quota = sidebar.getByRole("button", { name: "提供商额度", exact });
            const panel = page.getByRole("dialog", { name: "提供商额度", exact });
            async function openQuota() {
              await tap(openRecent);
              await expect(sidebar.getByText("已连接", { exact })).toBeVisible();
              const appearance = sidebar.getByRole("combobox", { name: "聊天外观" });
              await expect(quota).toBeInViewport({ ratio: 1 });
              const themeBox = (await appearance.boundingBox())!;
              expect((await quota.boundingBox())!.y).toBeGreaterThanOrEqual(themeBox.y + themeBox.height);
              await tap(quota);
              await expect(panel).toBeVisible();
              await expectTouchTarget(panel.getByRole("button", { name: "关闭提供商额度", exact }), 48);
            }

            await test.step("连接第一台服务器，额度请求在途时分层返回", async () => {
              await saveServer("连接电脑", first.port);
              await openQuota();
              await expect(panel.getByRole("status")).toHaveText("正在读取额度…");
              await expect.poll(() => first.requests.length).toBe(1);
              await expectTouchTarget(panel.getByRole("button", { name: "刷新额度", exact }), 48);
              adb("shell", "input", "keyevent", "KEYCODE_BACK");
              await expect(panel).toBeHidden();
              await expect(sidebar).toBeVisible();
              adb("shell", "input", "keyevent", "KEYCODE_BACK");
              await expect(main).toBeVisible();
              await expect(sidebar).toBeHidden();
            });

            await test.step("切换到第二台服务器，旧请求完成后仍只显示本机额度", async () => {
              await tap(main.getByRole("button", { name: "设置", exact }));
              const defaults = page.getByRole("dialog", { name: "默认模型", exact });
              await expect(defaults.getByRole("button", { name: "default", exact })).toBeVisible();
              const servers = defaults.getByRole("button", { name: "服务器设置", exact });
              await servers.scrollIntoViewIfNeeded();
              await tap(servers);
              await saveServer("服务器设置", second.port);
              await openQuota();
              const newQuota = panel.getByText("剩余 82 tokens", { exact });
              await expect(newQuota).toBeVisible();
              late.resolve();
              await expect.poll(() => first.finished.length).toBe(1);
              await expect(newQuota).toBeVisible();
              await expect(panel.getByText("剩余 37 tokens", { exact })).toHaveCount(0);
              await tap(panel.getByRole("button", { name: "关闭提供商额度", exact }));
              await expect(panel).toBeHidden();
              await expect(sidebar).toBeVisible();
            });
          } finally {
            late.resolve();
            await browser.close();
          }
        } finally {
          adb("forward", "--remove", `tcp:${port}`);
        }
      } finally {
        adb("uninstall", appId);
      }
    } finally {
      await second.stop();
    }
  } finally {
    late.resolve();
    await first.stop();
  }
});
