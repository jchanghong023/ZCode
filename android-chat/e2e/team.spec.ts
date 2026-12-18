import { chromium, expect, test, type Browser } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { connect, createServer, type Socket } from "node:net";
import { fileURLToPath } from "node:url";
import { selectModel } from "../../test/e2e/chat-browser.ts";
import { e2ePorts } from "../../test/e2e/runtime.ts";

const appId = "com.zcode.chat.e2e";
const apk = fileURLToPath(new URL("../app/build/outputs/apk/e2e/app-e2e.apk", import.meta.url));

async function exposeRedServer() {
  // 模拟器的 10.0.2.2 只访问宿主机的 127.0.0.1；红区可能绑定另一回环地址。
  const red = e2ePorts("red");
  const sockets = new Set<Socket>();
  const relay = createServer((device) => {
    const upstream = connect(red.web, red.host);
    function close() {
      device.destroy();
      upstream.destroy();
      sockets.delete(device);
    }
    sockets.add(device);
    device.on("error", close).once("close", close);
    upstream.on("error", close).once("close", close);
    device.pipe(upstream).pipe(device);
  });
  const ready = Promise.withResolvers<void>();
  relay.once("error", ready.reject);
  relay.listen(0, "127.0.0.1", ready.resolve);
  await ready.promise;
  const address = relay.address();
  if (!address || typeof address === "string") throw new Error("无法获取安卓红区测试转发端口。");
  return {
    port: address.port,
    close() {
      for (const socket of sockets) socket.destroy();
      relay.close();
    },
  };
}

test("安卓团队模式：首发与续聊、返回取消、服务器隔离和息屏提醒", async () => {
  const serial = process.env.OMP_ANDROID_E2E_SERIAL;
  if (!serial || !/^emulator-\d+$/.test(serial)) {
    throw new Error("请设置 OMP_ANDROID_E2E_SERIAL 为测试模拟器的序列号（不使用真机）。");
  }
  if (!existsSync(apk)) throw new Error("请先在 android-chat 运行 :app:assembleE2e。");
  const adb = (...args: string[]) =>
    execFileSync("adb", ["-s", serial, ...args], { encoding: "utf8", timeout: 30_000 }).trim();
  const key = (name: string) => adb("shell", "input", "keyevent", `KEYCODE_${name}`);
  const notifications = () => adb("shell", "cmd", "notification", "list");
  const waiting = `|${appId}|41|`;
  const completed = `|${appId}|42|`;
  const originalMode = adb("shell", "dumpsys", "audio").match(
    /mode \(external\) = (NORMAL|SILENT|VIBRATE)/,
  )?.[1];
  if (!originalMode) throw new Error("无法读取模拟器铃声模式");
  async function whileAsleep(check: () => Promise<void>) {
    key("SLEEP");
    try {
      await expect.poll(() => adb("shell", "dumpsys", "power")).toContain("mWakefulness=Asleep");
      await check();
    } finally {
      key("WAKEUP");
      adb("shell", "wm", "dismiss-keyguard");
    }
  }

  const red = await exposeRedServer();
  const yellowPort = e2ePorts("yellow").web;
  let browser: Browser | undefined;
  let debugPort: string | undefined;
  try {
    if (adb("shell", "pm", "list", "packages", appId).split(/\r?\n/).includes(`package:${appId}`)) {
      adb("uninstall", appId);
    }
    adb("install", "-g", apk);
    adb("shell", "cmd", "audio", "set-ringer-mode", "SILENT");
    key("WAKEUP");
    adb("shell", "wm", "dismiss-keyguard");
    adb("shell", "am", "start", "-W", "-n", `${appId}/com.zcode.chat.ChatActivity`);
    const pid = adb("shell", "pidof", appId);
    debugPort = adb("forward", "tcp:0", `localabstract:webview_devtools_remote_${pid}`);
    browser = await chromium.connectOverCDP(`http://127.0.0.1:${debugPort}`, {
      noDefaults: true,
      timeout: 15_000,
    });
    const page = browser.contexts()[0]!.pages()[0]!;
    const chat = page.getByRole("main");
    const composer = chat.getByRole("textbox", { name: "消息内容", exact: true });
    const send = chat.getByRole("button", { name: "发送消息", exact: true });
    const stop = chat.getByRole("button", { name: "停止当前任务", exact: true });
    const team = chat.getByRole("status").filter({ hasText: /^团队模式$/ });
    const exit = page.getByRole("alertdialog", { name: "退出团队模式？", exact: true });
    const cancel = exit.getByRole("button", { name: "取消", exact: true });
    const recent = page.getByRole("navigation", { name: "最近会话", exact: true });
    const openRecent = chat.getByRole("button", { name: "打开会话列表", exact: true });
    const settings = page.getByRole("dialog", { name: /^(连接电脑|服务器设置)$/ });
    const title = "安卓团队模式端到端会话";
    const savedTeam = recent.getByRole("button", { name: title, exact: true });
    async function submit(text: string) {
      await composer.fill(text);
      await send.click();
    }
    async function connectTo(port: number) {
      await settings.getByRole("button", { name: "远程连接", exact: true }).click();
      await settings.getByRole("textbox", { name: "服务器地址" }).fill(`http://10.0.2.2:${port}`);
      await settings.getByRole("button", { name: "连接并保存", exact: true }).click();
      await expect(settings).toBeHidden();
      await expect(composer).toBeEditable();
    }
    async function switchTo(port: number) {
      await chat.getByRole("button", { name: "设置", exact: true }).click();
      await page.getByRole("button", { name: "服务器设置", exact: true }).click();
      await connectTo(port);
    }
    async function selectDefaultWorkspace() {
      await openRecent.click();
      await page.getByRole("button", { name: /^选择项目/ }).click();
      await page
        .getByRole("dialog", { name: "选择项目", exact: true })
        .getByRole("button", { name: "默认工作目录", exact: true })
        .click();
      await page.getByRole("button", { name: "返回聊天", exact: true }).click();
    }
    async function newChat() {
      await openRecent.click();
      await page.getByRole("button", { name: "新建会话", exact: true }).click();
      await selectDefaultWorkspace();
    }

    await connectTo(yellowPort);
    await test.step("裸命令仅切换模式，息屏没有等待或完成提醒", async () => {
      await selectDefaultWorkspace();
      await submit("/team");
      await expect(team).toBeVisible();
      await expect(stop).toBeHidden();
      await whileAsleep(async () => {
        const notices = notifications();
        expect(notices).not.toContain(waiting);
        expect(notices).not.toContain(completed);
      });
      await submit("/team");
      await expect(team).toBeHidden();
      await expect(exit).toBeHidden();
    });

    await test.step("带任务首发并继续同一个团队会话", async () => {
      await newChat();
      await selectModel(page, false, "zcode-agent");
      await submit("/team E2E verify Team first task.");
      await expect(team).toBeVisible();
      await expect(
        chat.getByText("VidaiMock Team first task delivered.", { exact: true }),
      ).toBeVisible({ timeout: 20_000 });
      await expect(stop).toBeHidden();
      await submit("E2E verify Team continuation.");
      await expect(
        chat.getByText("VidaiMock Team continued with one initial task.", { exact: true }),
      ).toBeVisible({ timeout: 20_000 });
      await expect(stop).toBeHidden();
      await submit(`/rename ${title}`);
      await expect(chat.getByRole("heading", { name: title, exact: true })).toBeVisible();
    });

    await test.step("带任务首发的真实回合完成时发出息屏通知", async () => {
      await newChat();
      await selectModel(page, false, "zcode-chat");
      await submit("/team Chat E2E controls slow turn");
      await expect(stop).toBeVisible();
      await expect(team).toBeVisible();
      expect(notifications()).not.toContain(completed);
      await whileAsleep(async () => {
        await expect.poll(notifications, { timeout: 30_000 }).toContain(completed);
      });
      await expect(chat.getByText("Chat controls terminal reply.", { exact: true })).toBeVisible();
      await expect(stop).toBeHidden();
    });

    await test.step("系统返回只取消退出，切换服务器不继承模式或确认", async () => {
      await openRecent.click();
      await savedTeam.click();
      await expect(team).toBeVisible();
      await submit("E2E start a Team worker.");
      await expect(
        chat.getByText("VidaiMock Team worker dispatched.", { exact: true }),
      ).toBeVisible({ timeout: 20_000 });
      await submit("/team");
      await expect(cancel).toBeFocused();
      // 等待弹窗接过焦点后的输入法收起动画，下一次系统返回才应取消弹窗。
      await expect
        .poll(() => page.evaluate(() => (visualViewport?.height ?? innerHeight) / innerHeight))
        .toBeGreaterThan(0.9);
      key("BACK");
      await expect(exit).toBeHidden();
      await expect(team).toBeVisible();
      // 能再次请求确认才证明第一次 Back 没有结束运行中的 worker。
      await submit("/team");
      await expect(exit).toBeVisible();
      await cancel.click();
      await expect(exit).toBeHidden();

      await switchTo(red.port);
      await expect(chat.getByRole("heading", { name: "新会话", exact: true })).toBeVisible();
      await expect(team).toBeHidden();
      await openRecent.click();
      await expect(recent.getByText("发送消息后，会话会显示在这里。")).toBeVisible();
      await expect(savedTeam).toHaveCount(0);
      await page.getByRole("button", { name: "返回聊天", exact: true }).click();
      await switchTo(yellowPort);
      await openRecent.click();
      await savedTeam.click();
      await expect(team).toBeVisible();
      await expect(exit).toBeHidden();
    });
  } finally {
    try {
      await browser?.close();
      if (debugPort) adb("forward", "--remove", `tcp:${debugPort}`);
    } finally {
      red.close();
      adb("shell", "cmd", "audio", "set-ringer-mode", originalMode);
      adb("uninstall", appId);
    }
  }
});
