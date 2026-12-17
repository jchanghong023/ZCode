import { chromium, expect, test, type Browser } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, writeFileSync } from "node:fs";
import { createServer, request } from "node:http";
import { connect, type Socket } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  downloadName,
  fileCallCompleted,
  publishPrompt,
} from "../../test/e2e/chat-download-browser.ts";
import { e2ePorts, e2eRoot, e2eWebOrigin } from "../../test/e2e/runtime.ts";

const appId = "com.zcode.chat.e2e";
const activity = `${appId}/com.zcode.chat.ChatActivity`;
const apk = fileURLToPath(new URL("../app/build/outputs/apk/e2e/app-e2e.apk", import.meta.url));
const filesRoute = "/api/v1/chat/files/";

// 远程选项在模拟器中连接本机转发，不访问外网。实际转发同一服务的 WebSocket 和下载 HTTP。
async function startRelay() {
  const origin = new URL(e2eWebOrigin("yellow"));
  const downloadRequests: string[] = [];
  let acceptChat = false;
  const sockets = new Set<Socket>();
  function track(socket: Socket) {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
  }
  const relay = createServer((incoming, outgoing) => {
    if (incoming.method === "GET" && incoming.url?.startsWith(filesRoute)) {
      downloadRequests.push(incoming.url);
    }
    const upstream = request(
      {
        hostname: origin.hostname,
        port: origin.port,
        path: incoming.url,
        method: incoming.method,
        headers: incoming.headers,
      },
      (response) => {
        outgoing.writeHead(response.statusCode!, response.headers);
        response.pipe(outgoing);
      },
    );
    upstream.on("error", () => outgoing.destroy());
    incoming.pipe(upstream);
  });
  relay.on("connection", track);
  relay.on("upgrade", (incoming, socket, head) => {
    if (!acceptChat) {
      socket.end("HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n");
      return;
    }
    const upstream = connect({ host: origin.hostname, port: Number(origin.port) });
    track(upstream);
    socket.on("error", () => upstream.destroy());
    upstream.on("error", () => socket.destroy());
    socket.on("close", () => upstream.destroy());
    upstream.on("close", () => socket.destroy());
    let headers = `${incoming.method} ${incoming.url} HTTP/${incoming.httpVersion}\r\n`;
    for (let i = 0; i < incoming.rawHeaders.length; i += 2) {
      headers += `${incoming.rawHeaders[i]}: ${incoming.rawHeaders[i + 1]}\r\n`;
    }
    upstream.write(headers + "\r\n");
    upstream.write(head);
    socket.pipe(upstream).pipe(socket);
  });
  const listening = Promise.withResolvers<void>();
  relay.once("error", listening.reject);
  relay.listen(0, "127.0.0.1", listening.resolve);
  await listening.promise;
  const address = relay.address();
  if (!address || typeof address === "string") throw new Error("未能启动本地测试转发。");
  return {
    port: address.port,
    downloadRequests,
    allowChat() {
      acceptChat = true;
    },
    close() {
      for (const socket of sockets) socket.destroy();
      relay.close();
    },
  };
}

test("安卓 APK：通过当前连接交付文件，保留聊天并提示无法打开", async () => {
  const serial = process.env.OMP_ANDROID_E2E_SERIAL;
  if (!serial || !/^emulator-\d+$/.test(serial)) {
    throw new Error("请设置 OMP_ANDROID_E2E_SERIAL 为测试模拟器的序列号（不使用真机）。");
  }
  if (!existsSync(apk)) throw new Error("请先在 android-chat 运行 :app:assembleE2e。");
  const adb = (...args: string[]) =>
    execFileSync("adb", ["-s", serial, ...args], { encoding: "utf8", timeout: 30_000 }).trim();
  const launch = ["shell", "am", "start", "-W", "--activity-single-top", "-n", activity];
  const address = `http://10.0.2.2:${e2ePorts("yellow").web}`;
  const view = ["-a", "android.intent.action.VIEW", "-d", `${address}${filesRoute}`];
  const queryBrowsers = ["shell", "cmd", "package", "query-activities", "--components", ...view];
  const chrome = "com.android.chrome";
  expect(
    new Set(adb(...queryBrowsers).split(/\r?\n/).map((component) => component.split("/")[0])),
    "请使用只有 Chrome 能打开 HTTP 链接，且已完成 Chrome 首次启动的专用模拟器。",
  ).toEqual(new Set([chrome]));
  const chromeState = adb("shell", "dumpsys", "package", chrome)
    .match(/User 0:[^\r\n]*\benabled=([01])\b/)?.[1];
  if (chromeState === undefined) throw new Error("无法读取测试模拟器的 Chrome 启用状态。");
  const filename = `安卓 下载 ${randomUUID()}.bin`;
  const source = join(e2eRoot(), filename);
  const downloadPath = `'/sdcard/Download/${filename}'`;
  const bytes = Buffer.from([0, 1, 2, 127, 128, 255, 10, 0]);
  writeFileSync(source, bytes);
  const relay = await startRelay();
  let browser: Browser | undefined;
  let debugPort: string | undefined;
  try {
    if (adb("shell", "pm", "list", "packages", appId).split(/\r?\n/).includes(`package:${appId}`)) {
      adb("uninstall", appId);
    }
    adb("install", "-g", apk);
    adb(...launch);
    const pid = adb("shell", "pidof", appId);
    debugPort = adb("forward", "tcp:0", `localabstract:webview_devtools_remote_${pid}`);
    browser = await chromium.connectOverCDP(`http://127.0.0.1:${debugPort}`, {
      noDefaults: true,
      timeout: 15_000,
    });
    const page = browser.contexts()[0]!.pages()[0]!;
    page.setDefaultTimeout(10_000);
    const chat = page.getByRole("main");
    const settings = page.getByRole("dialog", { name: /^(连接电脑|服务器设置)$/ });
    const serverAddress = settings.getByRole("textbox", { name: "服务器地址" });
    const save = settings.getByRole("button", { name: "连接并保存", exact: true });
    const composer = chat.getByRole("textbox", { name: "消息内容", exact: true });
    const send = chat.getByRole("button", { name: "发送消息", exact: true });
    const download = chat.getByRole("button", downloadName);
    const title = `安卓下载 ${filename}`;
    const chatHeading = chat.getByRole("heading", { name: title, exact: true });
    const remoteAddress = `http://10.0.2.2:${relay.port}`;
    const allSettings = page.getByRole("dialog", { name: "默认模型", exact: true });
    async function openServerSettings() {
      await chat.getByRole("button", { name: "设置", exact: true }).click();
      await allSettings.getByRole("button", { name: "服务器设置", exact: true }).click();
      await settings.getByRole("button", { name: "远程连接", exact: true }).click();
    }
    async function downloadInChrome(draft: string) {
      await expect(download).toHaveCount(1);
      await composer.fill(draft);
      await download.click();
      // 首次启动页必须由用户处理。保留下载失败断言，继续核对返回聊天、无浏览器和切换服务器。
      await expect
        .poll(() => adb("shell", "dumpsys", "activity", "activities"))
        .toMatch(/topResumedActivity=.*com\.android\.chrome\//);
      await expect
        .configure({ soft: true })
        .poll(() => adb("shell", `if [ -f ${downloadPath} ]; then base64 ${downloadPath}; fi`), {
          message: "核对下载字节；使用前请在专用模拟器完成 Chrome 首次启动",
          timeout: 20_000,
        })
        .toBe(bytes.toString("base64"));
      adb(...launch);
      await expect.poll(() => page.evaluate(() => document.visibilityState)).toBe("visible");
      await expect(chatHeading).toBeVisible();
      await expect(composer).toHaveText(draft);
    }

    async function assertNoBrowser(draft: string) {
      try {
        adb("shell", "pm", "disable-user", "--user", "0", chrome);
        expect(adb(...queryBrowsers)).toContain("No activities found");
        await download.click();
        await expect(page.getByText("无法打开下载，请重试。", { exact: true })).toBeVisible();
        await expect(chatHeading).toBeVisible();
        await expect(composer).toHaveText(draft);
      } finally {
        adb("shell", "pm", chromeState === "0" ? "default-state" : "enable", "--user", "0", chrome);
      }
    }

    await test.step("模拟器局域网：候选远程端可访问 HTTP，但聊天握手失败，下载仍来自原连接", async () => {
      // 扫描结束时手动入口可能被自动展开的输入框替换。
      const manual = settings.getByRole("button", { name: "手动填写地址" });
      await expect(settings.getByText("正在查找", { exact: false })).toBeHidden();
      await expect(manual.or(serverAddress).first()).toBeVisible();
      if (!(await serverAddress.isVisible())) await manual.click();
      await serverAddress.fill(address);
      await save.click();
      await expect(settings).toBeHidden();
      await composer.fill(publishPrompt(source));
      await send.click();
      await expect(chat.getByText(fileCallCompleted, { exact: true })).toBeVisible({
        timeout: 20_000,
      });
      await composer.fill(`/rename ${title}`);
      await send.click();
      await expect(chatHeading).toBeVisible();
      await openServerSettings();
      await serverAddress.fill(remoteAddress);
      await save.click();
      await expect(settings.getByRole("alert")).toContainText("服务器拒绝连接（HTTP 503）");
      await settings.getByRole("button", { name: "关闭设置", exact: true }).click();
      adb("shell", "input", "keyevent", "KEYCODE_BACK");
      await expect(allSettings).toBeHidden();
      const draft = "局域网草稿保留";
      await downloadInChrome(draft);
      await assertNoBrowser(draft);
      expect(relay.downloadRequests).toEqual([]);
      adb("shell", `rm -f ${downloadPath}`);
      writeFileSync(source, "源文件已改写");
    });

    await test.step("模拟器远程转发：切换成功，从历史重开，浏览器经新连接下载原字节", async () => {
      relay.allowChat();
      await openServerSettings();
      await serverAddress.fill(remoteAddress);
      await save.click();
      await expect(settings).toBeHidden();
      await chat.getByRole("button", { name: "打开会话列表", exact: true }).click();
      await page
        .getByRole("navigation", { name: "最近会话", exact: true })
        .getByRole("button", { name: title, exact: true })
        .click();
      const draft = "远程草稿保留";
      await downloadInChrome(draft);
      await assertNoBrowser(draft);
      expect(relay.downloadRequests).toEqual([
        expect.stringMatching(/^\/api\/v1\/chat\/files\/[0-9a-f-]{36}$/i),
      ]);
    });
  } finally {
    try {
      await browser?.close();
    } finally {
      relay.close();
      if (debugPort) adb("forward", "--remove", `tcp:${debugPort}`);
      adb("shell", `rm -f ${downloadPath}`);
      if (adb("shell", "pm", "list", "packages", appId).split(/\r?\n/).includes(`package:${appId}`)) {
        adb("uninstall", appId);
      }
    }
  }
});
