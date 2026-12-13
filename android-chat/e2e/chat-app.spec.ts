import { chromium, expect, test, type Browser } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, realpathSync } from "node:fs";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { e2ePaths, e2ePorts } from "../../test/e2e/runtime.ts";
import { selectModel } from "../../test/e2e/chat-browser.ts";

const appId = "com.zcode.chat.e2e";
const apk = fileURLToPath(new URL("../app/build/outputs/apk/e2e/app-e2e.apk", import.meta.url));

test("安卓 APK：首次连接、分层返回、项目确认、待办和系统复制", async () => {
  const serial = process.env.OMP_ANDROID_E2E_SERIAL;
  if (!serial || !/^emulator-\d+$/.test(serial)) {
    throw new Error("请设置 OMP_ANDROID_E2E_SERIAL 为测试模拟器的序列号（不使用真机）。");
  }
  if (!existsSync(apk)) throw new Error("请先在 android-chat 运行 :app:assembleE2e。");

  function adb(...args: string[]) {
    try {
      return execFileSync("adb", ["-s", serial!, ...args], {
        encoding: "utf8",
        timeout: 30_000,
      }).trim();
    } catch (error) {
      const output = (error as { stdout?: string }).stdout?.trim();
      throw new Error(`adb ${args.join(" ")}: ${String(error)}${output ? "\n" + output : ""}`, {
        cause: error,
      });
    }
  }

  let port: string | undefined;
  let browser: Browser | undefined;
  const keyboardSetting = "show_ime_with_hard_keyboard";
  const originalKeyboardSetting = adb("shell", "settings", "get", "secure", keyboardSetting);
  const originalIme = adb("shell", "settings", "get", "secure", "default_input_method");
  const latinIme = adb("shell", "ime", "list", "-s")
    .split(/\r?\n/)
    .find((ime) => ime.endsWith(".LatinIME"));
  // 只操作专用包名；上次中断留下的测试设置不可污染此次首次启动验收。
  if (adb("shell", "pm", "list", "packages", appId).split(/\r?\n/).includes(`package:${appId}`)) {
    adb("uninstall", appId);
  }
  const hasCompletion = () => adb("shell", "cmd", "notification", "list").includes(`|${appId}|42|`);
  function stopReminder() {
    const tree = adb("exec-out", "uiautomator", "dump", "/dev/tty");
    const bounds = tree.match(/text="停止提醒"[^>]*bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/);
    if (!bounds) throw new Error("没有找到停止提醒按钮");
    const [, left, top, right, bottom] = bounds.map(Number);
    adb("shell", "input", "tap", String((left! + right!) >> 1), String((top! + bottom!) >> 1));
  }
  const ringerMode = () =>
    adb("shell", "dumpsys", "audio").match(/mode \(external\) = (NORMAL|SILENT|VIBRATE)/)?.[1];
  const originalMode = ringerMode();
  if (!originalMode) throw new Error("无法读取模拟器铃声模式");
  const setMode = (mode: string) => adb("shell", "cmd", "audio", "set-ringer-mode", mode);
  adb("install", "-g", apk);
  try {
    // 切换输入法会重新绑定窗口。先选好键盘再启动 WebView，否则首个显示请求会被系统拒绝。
    adb("shell", "settings", "put", "secure", keyboardSetting, "1");
    if (latinIme && latinIme !== originalIme) adb("shell", "ime", "set", latinIme);
    // 仅本次启动使用 NO_HISTORY，退到桌面时由 Android 销毁页面。
    adb(
      "shell",
      "am",
      "start",
      "-W",
      "--activity-no-history",
      "-n",
      `${appId}/com.zcode.chat.ChatActivity`,
    );
    const pid = adb("shell", "pidof", appId);
    const ringing = () =>
      adb("shell", "dumpsys", "audio")
        .split("\n")
        .some(
          (line) =>
            line.includes("AudioPlaybackConfiguration") &&
            line.includes(`/${pid} state:started`) &&
            line.includes("USAGE_NOTIFICATION_RINGTONE"),
        );
    setMode("NORMAL");
    port = adb("forward", "tcp:0", `localabstract:webview_devtools_remote_${pid}`);
    browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`, {
      noDefaults: true,
      timeout: 15_000,
    });
    const page = browser.contexts()[0]!.pages()[0]!;
    const chat = page.getByRole("main");
    const composer = chat.getByRole("textbox", { name: "消息内容", exact: true });
    const send = chat.getByRole("button", { name: "发送消息", exact: true });
    const settings = page.getByRole("dialog", { name: "连接电脑" });
    const back = () => adb("shell", "input", "keyevent", "KEYCODE_BACK");

    await test.step("首次退出设置有恢复入口，输入法和连接错误不关闭设置", async () => {
      await settings.getByRole("button", { name: "关闭设置" }).click();
      await expect(settings).toBeHidden();
      await chat.getByRole("button", { name: "打开会话列表", exact: true }).click();
      const sidebar = page.getByRole("complementary", { name: "会话列表", exact: true });
      await expect(sidebar.getByRole("navigation", { name: "最近会话" })).toBeVisible();
      await expect(sidebar.getByText("正在读取会话…", { exact: true })).toHaveCount(0);
      await expect(sidebar.getByRole("button", { name: "连接电脑", exact: true })).toBeVisible();
      await sidebar.getByRole("button", { name: "返回聊天", exact: true }).click();
      await chat.getByRole("button", { name: "连接电脑", exact: true }).click();
      const address = settings.getByRole("textbox", { name: "服务器地址" });
      const save = settings.getByRole("button", { name: "连接并保存" });
      await expect(settings.getByText("局域网电脑", { exact: true })).toBeVisible();
      await expect(settings.getByText(/没找到电脑|发现不可用|没有可直连/)).toBeVisible();
      await expect(address).toHaveValue("");
      await settings.getByRole("button", { name: "重新查找" }).click();
      await expect(address).toBeHidden();
      await expect(save).toBeDisabled();
      await settings.getByRole("button", { name: "手动填写地址" }).click();
      await expect(address).toBeVisible();
      await address.fill("192.0.2.1:9335");
      const relay = settings.getByRole("button", { name: "远程连接", exact: true });
      await relay.click();
      await expect(address).toHaveValue("http://8.137.101.112:443");
      await address.fill("https://relay.example.invalid");
      await expect(save).toHaveText("连接并保存");
      await settings.getByRole("button", { name: "局域网", exact: true }).click();
      await expect(address).toHaveValue("192.0.2.1:9335");
      await relay.click();
      await expect(address).toHaveValue("https://relay.example.invalid");
      await settings.getByRole("button", { name: "关闭设置" }).click();
      await chat.getByRole("button", { name: "连接电脑", exact: true }).click();
      await expect(address).toHaveValue("");
      await expect(address).toHaveAccessibleDescription(/同一 Wi-Fi.*含端口/);

      const fullViewportHeight = await page.evaluate(() => visualViewport!.height);
      // Android WebView 的无障碍树并不总是公开网页输入框；由浏览器按实际布局点击。
      await address.click();
      await expect(address).toBeFocused();
      const viewportHeight = () => page.evaluate(() => visualViewport!.height);
      await expect.poll(viewportHeight).toBeLessThan(fullViewportHeight - 100);
      back();
      await expect.poll(viewportHeight).toBeGreaterThan(fullViewportHeight - 100);
      await expect(settings).toBeVisible();

      await address.fill("http://invalid:abc/chat");
      await save.click();
      await expect(address).toHaveAttribute("aria-invalid", "true");
      await expect(settings.getByRole("alert")).toContainText("请输入 Chat 网页地址");
      for (const local of ["localhost:9335", "http://127.0.0.1/chat", "[::1]:9335", "0.0.0.0"]) {
        await address.fill(local);
        await save.click();
        await expect(address).toHaveAttribute("aria-invalid", "true");
        await expect(settings.getByRole("alert")).toContainText("电脑的局域网 IP");
      }
      await address.fill("10.0.2.2:1/chat");
      await save.click();
      await expect(settings.getByRole("alert")).toContainText(/无法连接服务器.*Chat 已启动.*端口/);
      await expect(address).not.toHaveAttribute("aria-invalid", "true");
      await address.fill(`10.0.2.2:${e2ePorts("yellow").web}`);
      await save.click();
      await expect(page.getByRole("dialog")).toBeHidden();
      await chat.getByRole("button", { name: "服务器设置" }).click();
      const saved = page.getByRole("dialog", { name: "服务器设置" });
      await expect(saved.getByRole("textbox", { name: "服务器地址" })).toHaveValue(
        "http://10.0.2.2:" + e2ePorts("yellow").web + "/chat",
      );
      await saved.getByRole("button", { name: "关闭设置" }).click();
      await expect(chat.getByRole("button", { name: "连接电脑", exact: true })).toBeHidden();
    });
    await selectModel(page, false, "zcode-chat");

    await test.step("系统返回键逐层关闭模型菜单和角色模型弹窗", async () => {
      const configure = chat.getByRole("button", { name: "配置角色模型", exact: true });
      await configure.click();
      const roles = page.getByRole("dialog", { name: "配置角色模型" });
      await roles.getByRole("button", { name: "批量选择", exact: true }).click();
      const menu = page.getByRole("menu");
      const provider = menu.getByRole("menuitem", { name: /^供应商:/ });
      await provider.click();
      const providerPageBack = menu.getByTestId("composer-provider-back");
      await expect(providerPageBack).toBeVisible();
      const providerItem = menu.getByRole("menuitemradio", { name: "vidaimock-e2e", exact: true });
      await expect(providerItem).toBeVisible();
      expect((await providerItem.boundingBox())!.height).toBeGreaterThanOrEqual(48);
      back();
      await expect(providerPageBack).toBeHidden();
      await expect(provider).toBeVisible();
      back();
      await expect(menu).toBeHidden();
      await expect(roles).toBeVisible();
      back();
      await expect(roles).toBeHidden();
      await expect(configure).toBeVisible();
    });

    await test.step("从最近会话按系统返回，仍在聊天且保留草稿", async () => {
      const fullHeight = await page.evaluate(() => visualViewport!.height);
      const draft = "Android E2E keeps the draft";
      await composer.fill(draft);
      const recent = page.getByRole("navigation", { name: "最近会话", exact: true });
      await chat.getByRole("button", { name: "打开会话列表", exact: true }).click();
      await expect(recent).toBeVisible();
      const folder = realpathSync(
        mkdtempSync(join(e2ePaths("yellow").workspace, "android-project-")),
      );
      await page.getByRole("button", { name: "选择项目", exact: true }).click();
      const project = page.getByRole("dialog", { name: "选择项目", exact: true });
      await project.getByRole("button", { name: "选择其他目录…", exact: true }).click();
      await project.getByRole("textbox", { name: "工作目录路径", exact: true }).fill(folder);
      await project.getByRole("button", { name: "应用", exact: true }).click();
      await expect(project).toBeHidden();
      await expect(
        page.getByRole("button", { name: `选择项目：${folder}`, exact: true }),
      ).toBeFocused();
      // 项目弹层消失不代表输入法已收起；系统返回会优先处理键盘，先核对可见区域恢复。
      await expect.poll(() => page.evaluate(() => visualViewport!.height)).toBe(fullHeight);
      back();
      await expect(recent).toBeHidden();
      await expect(composer).toHaveText(draft);
      const directory = chat.getByRole("button", { name: "查看工作目录" });
      await expect(directory).toHaveText(basename(folder));
      await directory.click();
      const details = page.getByRole("dialog", { name: "当前工作目录" });
      await expect(details).toHaveText(folder);
      back();
      await expect(details).toBeHidden();
      await expect(composer).toHaveText(draft);
    });

    await test.step("前台解锁完成仅发通知，复制回复并由 Android 系统粘贴", async () => {
      const reply = "VidaiMock E2E response.";
      const timeline = chat.getByTestId("v4-timeline");
      await composer.fill("Chat E2E restore anonymous conversation 01");
      await send.click();
      await expect(timeline.getByText(reply, { exact: true })).toBeVisible({ timeout: 30_000 });
      await expect.poll(hasCompletion).toBe(true);
      expect(ringerMode()).toBe("NORMAL");
      expect(ringing()).toBe(false);
      expect(adb("shell", "cmd", "notification", "list")).not.toContain(`|${appId}|41|`);
      // 这次完成已通知，之后息屏不能把静默通知升级为响铃。
      adb("shell", "input", "keyevent", "KEYCODE_SLEEP");
      try {
        await expect.poll(() => adb("shell", "dumpsys", "power")).toContain("mWakefulness=Asleep");
        expect(hasCompletion()).toBe(true);
        expect(ringing()).toBe(false);
      } finally {
        adb("shell", "input", "keyevent", "KEYCODE_WAKEUP");
        adb("shell", "wm", "dismiss-keyguard");
      }
      adb("shell", "cmd", "statusbar", "expand-notifications");
      try {
        await expect
          .poll(() => adb("exec-out", "uiautomator", "dump", "/dev/tty"))
          .toContain('text="会话已完成"');
        // 保留系统通知栏实际渲染的气泡；只看通知是否存在无法检出不透明圆底。
        await test.info().attach("安卓系统完成通知图标", {
          body: execFileSync("adb", ["-s", serial, "exec-out", "screencap", "-p"], {
            timeout: 30_000,
          }),
          contentType: "image/png",
        });
      } finally {
        adb("shell", "cmd", "statusbar", "collapse");
      }
      stopReminder();
      await expect.poll(hasCompletion).toBe(false);
      const copy = timeline.getByRole("button", { name: "复制", exact: true }).last();
      expect((await copy.boundingBox())!.width).toBeGreaterThanOrEqual(48);
      await copy.click();
      await expect(timeline.getByRole("status").filter({ hasText: "已复制" })).toHaveText("已复制");
      await composer.click();
      adb("shell", "input", "keycombination", "KEYCODE_CTRL_LEFT", "KEYCODE_V");
      await expect(composer).toHaveText(reply);
    });

    await test.step("安卓会话列表显示运行中，停止后移除标记", async () => {
      const title = "安卓端会话运行标记检查：这是一个很长的会话名称，状态不应被标题遮挡";
      await composer.fill(`/rename ${title}`);
      await send.click();
      await expect(chat.getByRole("heading", { name: title, exact: true })).toBeVisible();
      await composer.fill("Chat E2E controls slow turn");
      await send.click();

      const stop = chat.getByRole("button", { name: "停止当前任务", exact: true });
      const openRecent = chat.getByRole("button", { name: "打开会话列表", exact: true });
      const recent = page.getByRole("navigation", { name: "最近会话", exact: true });
      const session = recent.getByRole("button", { name: title, exact: true });
      const running = session.getByText("运行中", { exact: true });
      await expect(chat.getByText(/^Chat controls(?:\s|$)/)).toBeVisible();
      await expect(stop).toBeEnabled();
      await openRecent.click();
      await expect(running).toBeVisible();
      await expect(session).toHaveAccessibleDescription("运行中");
      expect((await session.boundingBox())!.height).toBeGreaterThanOrEqual(48);
      await test.info().attach("安卓最近会话运行标记", {
        body: await recent.screenshot(),
        contentType: "image/png",
      });

      await session.click();
      await stop.click();
      await expect(stop).toBeHidden();
      await openRecent.click();
      await expect(session).toBeVisible();
      await expect(running).toHaveCount(0);
      expect(hasCompletion()).toBe(false);
      back();
    });

    await test.step("息屏完成响铃，解锁回到应用继续响，切换静音才停声", async () => {
      await composer.fill("Chat E2E controls slow turn");
      await send.click();
      await expect(chat.getByRole("button", { name: "停止当前任务", exact: true })).toBeVisible();
      adb("shell", "input", "keyevent", "KEYCODE_SLEEP");
      try {
        await expect.poll(hasCompletion, { timeout: 30_000 }).toBe(true);
        await expect.poll(ringing).toBe(true);
      } finally {
        adb("shell", "input", "keyevent", "KEYCODE_WAKEUP");
        adb("shell", "wm", "dismiss-keyguard");
      }
      await expect(chat).toBeVisible();
      expect(ringing()).toBe(true);
      setMode("SILENT");
      await expect.poll(ringerMode).toBe("SILENT");
      await expect.poll(ringing).toBe(false);
      stopReminder();
      await expect.poll(hasCompletion).toBe(false);
    });

    await test.step("Android 返回收起待办，不退出聊天", async () => {
      await composer.fill("Chat E2E native Todo updates");
      await send.click();
      await expect(chat.getByText("Chat Todo verification finished.", { exact: true })).toBeVisible(
        { timeout: 30_000 },
      );
      await expect.poll(hasCompletion).toBe(true);
      expect(ringing()).toBe(false);
      stopReminder();
      setMode("NORMAL");
      await expect.poll(hasCompletion).toBe(false);
      const summary = chat.getByTestId("chat-summary-panel");
      const expand = summary.getByRole("button", { name: "展开状态", exact: true });
      const collapse = summary.getByRole("button", { name: "收起为胶囊", exact: true });
      expect((await expand.boundingBox())!.height).toBeGreaterThanOrEqual(48);
      await expand.click();
      await expect(collapse).toBeVisible();
      expect((await collapse.boundingBox())!.height).toBeGreaterThanOrEqual(48);
      back();
      await expect(expand).toBeVisible();
      await expect(chat).toBeVisible();
    });
    await test.step("父回复结束不提前提醒，切到后台后等子代理交付再通知", async () => {
      const openRecent = chat.getByRole("button", { name: "打开会话列表", exact: true });
      await openRecent.click();
      await page.getByRole("button", { name: "新建会话", exact: true }).click();
      await openRecent.click();
      await page.getByRole("button", { name: /^选择项目/ }).click();
      const project = page.getByRole("dialog", { name: "选择项目", exact: true });
      await project.getByRole("button", { name: "选择其他目录…", exact: true }).click();
      await project
        .getByRole("textbox", { name: "工作目录路径", exact: true })
        .fill(join(e2ePaths("yellow").workspace, "background-task"));
      await project.getByRole("button", { name: "应用", exact: true }).click();
      await expect(project).toBeHidden();
      back();
      await composer.fill("E2E delegate to background child.");
      await send.click();
      await expect(
        chat.getByText("VidaiMock E2E background Task dispatched.", { exact: true }),
      ).toBeVisible({ timeout: 20_000 });
      await expect(chat.getByRole("button", { name: "停止当前任务", exact: true })).toBeHidden();
      expect(hasCompletion()).toBe(false);
      adb("shell", "input", "keyevent", "KEYCODE_HOME");
      await expect.poll(() => page.isClosed()).toBe(true);
      try {
        adb("shell", "svc", "wifi", "disable");
        try {
          await expect
            .poll(() => adb("shell", "cmd", "wifi", "status"))
            .toContain("Wifi is disabled");
          await expect
            .poll(() =>
              /PARTIAL_WAKE_LOCK\s+'omp:chat-turn'/.test(adb("shell", "dumpsys", "power")),
            )
            .toBe(false);
          expect(adb("shell", "cmd", "notification", "list")).toContain(`|${appId}|41|`);
        } finally {
          adb("shell", "svc", "wifi", "enable");
        }
        // 开启 Wi-Fi 开关不等于网络已恢复；模拟器在深度休眠时可能直到亮屏才扫描接入点。
        await expect
          .poll(() => adb("shell", "cmd", "wifi", "status").includes("Wifi is connected"), {
            timeout: 20_000,
          })
          .toBe(true);
        expect(hasCompletion()).toBe(false);
        adb("shell", "input", "keyevent", "KEYCODE_SLEEP");
        adb("shell", "dumpsys", "battery", "unplug");
        adb("shell", "cmd", "deviceidle", "force-idle");
        expect(adb("shell", "cmd", "deviceidle", "get", "deep")).toBe("IDLE");
        await expect.poll(hasCompletion, { timeout: 30_000 }).toBe(true);
        await expect.poll(ringing).toBe(true);
      } finally {
        adb("shell", "cmd", "deviceidle", "unforce");
        adb("shell", "dumpsys", "battery", "reset");
        adb("shell", "input", "keyevent", "KEYCODE_WAKEUP");
        adb("shell", "wm", "dismiss-keyguard");
      }
      adb("shell", "am", "start", "-W", "-n", `${appId}/com.zcode.chat.ChatActivity`);
      expect(ringing()).toBe(true);
      stopReminder();
      await expect.poll(hasCompletion).toBe(false);
      await expect.poll(ringing).toBe(false);
    });
  } finally {
    try {
      await browser?.close();
      if (port) adb("forward", "--remove", `tcp:${port}`);
    } finally {
      if (latinIme && latinIme !== originalIme && originalIme !== "null") {
        adb("shell", "ime", "set", originalIme);
      }
      if (originalKeyboardSetting === "null")
        adb("shell", "settings", "delete", "secure", keyboardSetting);
      else adb("shell", "settings", "put", "secure", keyboardSetting, originalKeyboardSetting);
      setMode(originalMode);
      adb("uninstall", appId);
    }
  }
});
