import { connectWebChatAgent } from "@zcode/client/agent";
import { ChannelServer, Emitter, Event, ProxyChannel, SocketProtocol, VSBuffer } from "@zcode/rpc";
import { V4_WIRE_PROTOCOL_VERSION } from "@zcode/shared/zcode-protocol-v4";
import { chromium, expect, test, type Browser, type Locator } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { e2ePaths, e2ePorts, e2eWebOrigin } from "../../test/e2e/runtime.ts";

const appId = "com.zcode.chat.e2e";
const apk = fileURLToPath(new URL("../app/build/outputs/apk/e2e/app-e2e.apk", import.meta.url));

// 使用真实 RPC 二进制握手，仅返回另一个协议版本，不提供聊天执行能力。
function startIncompatibleHandshake() {
  type Peer = {
    receive?: (bytes: Uint8Array) => void;
    dispose?: () => void;
  };
  return Bun.serve<Peer>({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request, server) {
      if (new URL(request.url).pathname === "/ws/chat" && server.upgrade(request, { data: {} })) {
        return;
      }
      return new Response(null, { status: 404 });
    },
    websocket: {
      open(socket) {
        const data = new Emitter<VSBuffer>();
        const protocol = new SocketProtocol({
          onData: data.event,
          onClose: Event.None,
          onEnd: Event.None,
          write: (bytes) => { socket.send(bytes.buffer); },
          async drain() {},
          end: () => socket.close(),
          dispose: () => data.dispose(),
        });
        const channel = new ChannelServer(protocol, "android-protocol-test");
        channel.registerChannel("zcode-agent", ProxyChannel.fromService({
          async helloConversationV4() {
            return { kind: "hello", protocolVersion: V4_WIRE_PROTOCOL_VERSION + 1, capabilities: {} };
          },
        }));
        socket.data.receive = (bytes) => data.fire(VSBuffer.wrap(bytes));
        socket.data.dispose = () => {
          channel.dispose();
          protocol.dispose();
        };
      },
      message(socket, frame) {
        if (typeof frame !== "string") socket.data.receive?.(frame);
      },
      close(socket) {
        socket.data.dispose?.();
      },
    },
  });
}

test("安卓 APK：首次连接、分层返回、项目确认、待办和系统复制", async () => {
  // 整机流程额外等待多次后台生成、真实 15 秒响铃上限和浮条消失；每步独立限时。
  test.setTimeout(330_000);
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
    const gear = chat.getByRole("button", { name: "设置", exact: true });
    const allSettings = page.getByRole("dialog", { name: "默认模型", exact: true });
    const chatModelButton = chat.getByRole("button", { name: "模型", exact: true });
    const chatModels = page.getByRole("dialog", { name: "会话模型", exact: true });
    const modelRow = (dialog: Locator, role: string) =>
      dialog.getByRole("button", { name: role, exact: true });
    const picker = (role: string) => page.getByRole("dialog", { name: `${role}模型`, exact: true });
    const pickedModel = (dialog: Locator, id: string) =>
      dialog.getByRole("button", { name: id, exact: true }).first();
    const modified = (row: Locator) => row.getByRole("img", { name: "本次会话已修改" });
    const closePicker = (dialog: Locator) =>
      dialog.getByRole("button", { name: "返回", exact: true }).click();
    const androidModelSession = "安卓四级模型验收会话";

    async function swipe(area: Locator, direction: "left" | "right" | "up") {
      await expect(area).toBeVisible();
      const box = (await area.boundingBox())!;
      const cdp = await page.context().newCDPSession(page);
      try {
        for (let step = 0; step <= 6; step++) {
          const fraction = direction === "right" ? 0.2 + step / 10 : 0.8 - step / 10;
          const x = box.x + box.width * (direction === "up" ? 0.5 : fraction);
          const y = box.y + box.height * (direction === "up" ? fraction : 0.5);
          await cdp.send("Input.dispatchTouchEvent", {
            type: step ? "touchMove" : "touchStart",
            touchPoints: [{ x, y }],
          });
        }
        await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      } finally {
        await cdp.detach();
      }
    }

    function swipeModels(dialog: Locator, direction: "left" | "right") {
      return swipe(dialog.locator(".level-results"), direction);
    }

    async function assertTouchTarget(target: Locator) {
      await expect(target).toBeVisible();
      const box = (await target.boundingBox())!;
      expect(box.width).toBeGreaterThanOrEqual(48);
      expect(box.height).toBeGreaterThanOrEqual(48);
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(await page.evaluate(() => innerWidth + 1));
    }

    async function tapTwice(target: Locator) {
      await assertTouchTarget(target);
      const box = (await target.boundingBox())!;
      const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
      const cdp = await page.context().newCDPSession(page);
      try {
        for (let tap = 0; tap < 2; tap++) {
          await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [point] });
          await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
        }
      } finally {
        await cdp.detach();
      }
    }

    async function attachAndroidScreenshot(label: string) {
      await test.info().attach(label, {
        body: execFileSync("adb", ["-s", serial!, "exec-out", "screencap", "-p"], {
          timeout: 30_000,
        }),
        contentType: "image/png",
      });
    }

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

      await address.fill("http://invalid:abc/");
      await save.click();
      await expect(address).toHaveAttribute("aria-invalid", "true");
      await expect(settings.getByRole("alert")).toContainText("请输入 OMP Chat 的根地址");
      for (const path of ["/chat", "/chat/"]) {
        await address.fill(`http://10.0.2.2:${e2ePorts("chat").web}${path}`);
        await save.click();
        await expect(address).toHaveAttribute("aria-invalid", "true");
        await expect(settings.getByRole("alert")).toContainText("请输入 OMP Chat 的根地址");
      }
      for (const local of ["localhost:9335", "http://127.0.0.1/", "[::1]:9335", "0.0.0.0"]) {
        await address.fill(local);
        await save.click();
        await expect(address).toHaveAttribute("aria-invalid", "true");
        await expect(settings.getByRole("alert")).toContainText("电脑的局域网 IP");
      }
      await address.fill("10.0.2.2:1");
      await save.click();
      await expect(settings.getByRole("alert")).toContainText(/无法连接服务器.*Chat 已启动.*端口/);
      await expect(address).not.toHaveAttribute("aria-invalid", "true");
      await address.fill(`10.0.2.2:${e2ePorts("chat").web}`);
      await save.click();
      // 首次连接的原生校验允许 10 秒；提前超时会把仍在握手误判为连接失败。
      await expect(settings).toBeHidden({ timeout: 12_000 });
      await gear.click();
      await expect(allSettings).toBeVisible();
      await allSettings.getByRole("button", { name: "服务器设置", exact: true }).click();
      const saved = page.getByRole("dialog", { name: "服务器设置", exact: true });
      await expect(saved.getByRole("textbox", { name: "服务器地址" })).toHaveValue(
        `http://10.0.2.2:${e2ePorts("chat").web}/`,
      );
      await saved.getByRole("button", { name: "关闭设置" }).click();
      await expect(allSettings).toBeVisible();
      back();
      await expect(allSettings).toBeHidden();
      await expect(chat.getByRole("button", { name: "连接电脑", exact: true })).toBeHidden();
    });

    await test.step("齿轮显示 OMP 默认角色，筛选不写入，点选型号和档位立即生效", async () => {
      await gear.click();
      const core = allSettings.getByRole("button", { name: /^(default|smol|slow|task)$/ });
      const expected = [
        ["default", "zcode-chat"],
        ["smol", "zcode-child"],
        ["slow", "zcode-requirements"],
        ["task", "zcode-child"],
      ] as const;
      for (const [index, [role, model]] of expected.entries()) {
        const row = core.nth(index);
        await expect(row).toHaveAccessibleName(role);
        await assertTouchTarget(row);
        await expect(row).toContainText(model);
        await expect(row).toContainText("vidaimock-e2e");
        await expect(row).toContainText(/无思考|关闭|自动|默认|最低|低|中|高/);
        await expect(modified(row)).toHaveCount(0);
      }
      await expect(modelRow(allSettings, "image")).toBeAttached();
      const custom = modelRow(allSettings, "summarize");
      await expect(custom).toContainText("zcode-child");
      await expect(custom).toContainText("高");
      await attachAndroidScreenshot("安卓设置：OMP 默认模型");

      const execution = modelRow(allSettings, "task");
      const models = picker("task");
      const provider = models.getByRole("button", { name: "供应商 vidaimock-e2e", exact: true });
      await execution.click();
      await assertTouchTarget(provider);
      const all = models.getByRole("button", { name: "全部供应商" });
      const first = models.getByRole("group", { name: "供应商筛选" }).getByRole("button").nth(1);
      await swipeModels(models, "right");
      await expect(all).toHaveAttribute("aria-pressed", "true");
      await swipeModels(models, "left");
      await expect(first).toHaveAttribute("aria-pressed", "true");
      await swipeModels(models, "right");
      await expect(all).toHaveAttribute("aria-pressed", "true");
      await provider.click();
      back();
      await expect(models).toBeHidden();
      await expect(execution).toContainText("zcode-child");

      await execution.click();
      await provider.click();
      const search = models.getByRole("searchbox");
      await search.fill("zcode-tools");
      const tools = pickedModel(models, "vidaimock-e2e/zcode-tools");
      await expect(pickedModel(models, "vidaimock-e2e-alternate/zcode-tools")).toHaveCount(0);
      await expect(pickedModel(models, "vidaimock-e2e/zcode-child")).toHaveCount(0);
      await tapTwice(tools);
      await expect(tools).toHaveAttribute("aria-pressed", "true");
      const high = models.getByRole("button", { name: "高", exact: true });
      await tapTwice(high);
      await expect(high).toHaveAttribute("aria-pressed", "true");
      await expect(high).toBeEnabled();
      await expect(models.getByRole("alert")).toHaveCount(0);
      await expect(models.getByRole("button", { name: /恢复默认模型|^保存$/ })).toHaveCount(0);
      await closePicker(models);
      await expect(execution).toContainText("zcode-tools");
      await expect(execution).toContainText("高");
      back();
      await expect(allSettings).toBeHidden();
      await gear.click();
      await expect(execution).toContainText("zcode-tools");
      await expect(execution).toContainText("高");
      await execution.click();
      await expect(models.getByText("最近使用", { exact: true })).toBeVisible();
      await closePicker(models);
      back();
      await expect(allSettings).toBeHidden();
    });

    await test.step("角色选型时断网禁写，恢复连接只读取、不重放", async () => {
      await gear.click();
      const task = modelRow(allSettings, "task");
      await expect(task).toContainText("zcode-tools");
      await task.click();
      const models = picker("task");
      const child = pickedModel(models, "vidaimock-e2e/zcode-child");
      await expect(child).toBeEnabled();
      adb("shell", "svc", "wifi", "disable");
      try {
        await expect(child).toBeDisabled();
        await expect(models.getByText("连接暂不可用，重连后将读取最新配置。")).toBeVisible();
        await expect(child).toHaveAttribute("aria-pressed", "false");
      } finally {
        adb("shell", "svc", "wifi", "enable");
      }
      await expect(child).toBeEnabled({ timeout: 20_000 });
      await expect(child).toHaveAttribute("aria-pressed", "false");
      await expect(pickedModel(models, "vidaimock-e2e/zcode-tools")).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      back();
      await expect(task).toContainText("zcode-tools");
      await expect(task).toContainText("高");
      back();
      await expect(allSettings).toBeHidden();
    });

    await test.step("单一会话入口显示继承；长选择器、临时覆盖、恢复及系统返回", async () => {
      await chat.getByRole("button", { name: "打开会话列表", exact: true }).click();
      await page.getByRole("button", { name: "新建会话", exact: true }).click();
      await assertTouchTarget(chatModelButton);
      await expect(chatModelButton).toContainText("zcode-chat");
      await expect(chatModelButton).toHaveCount(1);
      await expect(chat.getByRole("button", { name: "配置角色模型", exact: true })).toHaveCount(0);
      await chatModelButton.click();
      // 触发器已显示真实模型，预读已完成。不能用自动重试掩盖刷新时先清空、再重建列表的闪烁。
      const availableRows = await chatModels.evaluate(async (dialog) => {
        const count = () => dialog.querySelectorAll("button.level-row:enabled").length;
        const first = count();
        await new Promise(requestAnimationFrame);
        await new Promise(requestAnimationFrame);
        return [first, count()];
      });
      expect(availableRows).toEqual([4, 4]);
      const rows = chatModels.getByRole("button", { name: /^(default|smol|slow|task)$/ });
      await expect(rows).toHaveCount(4);
      for (const [index, role] of ["default", "smol", "slow", "task"].entries()) {
        await expect(rows.nth(index)).toHaveAccessibleName(role);
      }
      const execution = modelRow(chatModels, "task");
      await expect(execution).toContainText("zcode-tools");
      await expect(execution).toContainText("vidaimock-e2e");
      await expect(execution).toContainText("高");
      await expect(modified(execution)).toHaveCount(0);

      const primary = modelRow(chatModels, "default");
      await primary.click();
      const mainModels = picker("default");
      await mainModels.getByRole("searchbox").fill("vidaimock-e2e-alternate");
      await swipeModels(mainModels, "left");
      await expect(mainModels.getByRole("button", { name: "全部供应商" })).toHaveAttribute(
        "aria-pressed",
        "false",
      );
      await swipeModels(mainModels, "right");
      await expect(mainModels.getByRole("searchbox")).toHaveValue("vidaimock-e2e-alternate");
      const longModel = pickedModel(mainModels, "vidaimock-e2e-alternate/zcode-tools");
      await assertTouchTarget(longModel);
      await expect(pickedModel(mainModels, "vidaimock-e2e/zcode-tools")).toHaveCount(0);
      await longModel.click();
      await expect(longModel).toHaveAttribute("aria-pressed", "true");
      await attachAndroidScreenshot("安卓型号选择：长供应商与型号");
      await closePicker(mainModels);
      await assertTouchTarget(primary);
      await expect(primary).toContainText("vidaimock-e2e-alternate");
      await expect(modified(primary)).toBeVisible();
      back();
      await expect(chatModels).toBeHidden();
      await expect(chatModelButton).toContainText("zcode-tools");
      await assertTouchTarget(chatModelButton);
      await chatModelButton.click();
      await primary.click();
      const restore = mainModels.getByRole("button", { name: /恢复默认/ });
      await expect(restore).toContainText("zcode-chat");
      await restore.click();
      await expect(restore).toBeHidden();
      await closePicker(mainModels);
      await expect(primary).toContainText("zcode-chat");
      await expect(modified(primary)).toHaveCount(0);

      await execution.click();
      const models = picker("task");
      await pickedModel(models, "vidaimock-e2e/zcode-agent").click();
      const high = models.getByRole("button", { name: "高", exact: true });
      await high.click();
      await expect(high).toHaveAttribute("aria-pressed", "true");
      back();
      await expect(models).toBeHidden();
      await expect(execution).toContainText("zcode-agent");
      await expect(execution).toContainText("高");
      await expect(modified(execution)).toBeVisible();
      await attachAndroidScreenshot("安卓当前会话：四级模型及单行覆盖");
      back();
      await expect(chatModels).toBeHidden();
      await expect(chatModelButton).toContainText("zcode-chat");
    });

    await test.step("电脑更新默认值后拒绝手机上的过期编辑，重新读取最新结果", async () => {
      const lifetime = new AbortController();
      const address = new URL("/ws/chat", e2eWebOrigin("chat"));
      address.protocol = "ws:";
      address.searchParams.set("clientId", crypto.randomUUID());
      try {
        const { models } = await connectWebChatAgent(address.toString(), {
          signal: lifetime.signal,
        });
        await gear.click();
        const review = modelRow(allSettings, "slow");
        await expect(review).toContainText("zcode-requirements");
        await review.click();
        const reviewModels = picker("slow");
        await expect(reviewModels.getByRole("searchbox")).toBeVisible();
        const before = await models.getModelLevels();
        const original = before.levels.slow;
        if (!original) throw new Error("隔离 OMP 测试配置未提供审查默认模型");
        const concurrent = { providerId: "vidaimock-e2e", modelId: "zcode-tools", thought: "high" };
        try {
          await models.setModelLevel({
            revision: before.revision,
            role: "slow",
            selection: concurrent,
          });
          await pickedModel(reviewModels, "vidaimock-e2e/zcode-agent").click();
          await expect(reviewModels.getByRole("alert")).toContainText(/变化|修改|失败|重新/);
          await expect(pickedModel(reviewModels, "vidaimock-e2e/zcode-agent")).not.toHaveAttribute(
            "aria-pressed",
            "true",
          );
          expect((await models.getModelLevels()).levels.slow).toEqual(concurrent);
          await attachAndroidScreenshot("安卓设置：过期写入错误");
          await reviewModels.getByRole("button", { name: "重新读取", exact: true }).click();
          await expect(reviewModels.getByRole("alert")).toBeHidden();
          await expect(pickedModel(reviewModels, "vidaimock-e2e/zcode-tools")).toHaveAttribute(
            "aria-pressed",
            "true",
          );
          back();
          await expect(reviewModels).toBeHidden();
          await expect(review).toContainText("zcode-tools");
          await expect(review).toContainText("高");
          back();
          await expect(allSettings).toBeHidden();
        } finally {
          const latest = await models.getModelLevels();
          await models.setModelLevel({
            revision: latest.revision,
            role: "slow",
            selection: original,
          });
        }
      } finally {
        lifetime.abort();
      }
    });

    await test.step("普通左滑不返回，系统返回在聊天和项目栏间往返并保留草稿", async () => {
      const fullHeight = await page.evaluate(() => visualViewport!.height);
      const draft = "Android E2E keeps the draft";
      await composer.fill(draft);
      const recent = page.getByRole("navigation", { name: "最近会话", exact: true });
      await composer.blur();
      await expect.poll(() => page.evaluate(() => visualViewport!.height)).toBe(fullHeight);
      const history = chat.locator("[data-v4-timeline-scroll]");
      await swipe(composer, "right");
      await expect(recent).toBeHidden();
      await swipe(history, "left");
      await expect(recent).toBeHidden();
      await swipe(history, "up");
      await expect(recent).toBeHidden();
      await swipe(history, "right");
      await expect(recent).toBeVisible();
      await swipe(page.locator("#chat-sessions"), "left");
      await expect(recent).toBeVisible();
      back();
      await expect(recent).toBeHidden();
      await expect(composer).toHaveText(draft);
      back();
      await expect(recent).toBeVisible();
      back();
      await expect(recent).toBeHidden();
      await expect(composer).toHaveText(draft);
      if (adb("shell", "settings", "get", "secure", "navigation_mode") === "2") {
        const [width, height] = await page.evaluate(() => [
          Math.round(screen.width * devicePixelRatio),
          Math.round(screen.height * devicePixelRatio),
        ] as const);
        const y = String(Math.floor(height / 2));
        const gesture = () =>
          adb("shell", "input", "swipe", String(width - 2), y, String(Math.floor(width / 2)), y, "300");
        gesture();
        await expect(recent).toBeVisible();
        gesture();
        await expect(recent).toBeHidden();
        await expect(composer).toHaveText(draft);
      }
      await test.step("手机横屏保持单栏，项目入口留在侧栏", async () => {
        const rotation = adb("shell", "wm", "user-rotation").split(/\s+/);
        try {
          adb("shell", "wm", "user-rotation", "lock", "1");
          await expect.poll(() => page.evaluate(() => innerWidth)).toBeGreaterThanOrEqual(768);
          await expect(recent).toBeHidden();
          await expect(chat.getByRole("button", { name: "选择项目" })).toHaveCount(0);
          await assertTouchTarget(send);
          await expect(send).toBeInViewport({ ratio: 1 });
          await attachAndroidScreenshot("横屏草稿与工具栏");
          await chat.getByRole("button", { name: "打开会话列表" }).click();
          await expect(recent).toBeVisible();
          await expect(page.getByRole("button", { name: "选择项目", exact: true })).toBeVisible();
          back();
          await expect(composer).toHaveText(draft);
        } finally {
          adb("shell", "wm", "user-rotation", ...rotation);
        }
        await expect.poll(() => page.evaluate(() => visualViewport!.height)).toBe(fullHeight);
      });
      await chat.getByRole("button", { name: "打开会话列表", exact: true }).click();
      await expect(recent).toBeVisible();
      const folder = realpathSync(
        mkdtempSync(join(e2ePaths("chat").workspace, "android-project-")),
      );
      const omp = join(folder, ".omp");
      mkdirSync(omp);
      writeFileSync(
        join(omp, "config.yml"),
        JSON.stringify({ modelRoles: { slow: "vidaimock-e2e/nonexistent-model" } }),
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
      await chatModelButton.click();
      const slow = modelRow(chatModels, "slow");
      await expect(slow).toContainText("不可用");
      await expect(slow).not.toContainText("zcode-chat");
      await expect(modified(slow)).toHaveCount(0);
      back();
      await expect(chatModels).toBeHidden();
      await expect(composer).toHaveText(draft);
    });

    await test.step("真实握手版本不匹配时保留候选输入、已保存地址和未发送草稿", async () => {
      const incompatible = startIncompatibleHandshake();
      const draft = "版本不匹配不能丢失这条草稿，也不能发送它。";
      const dialog = page.getByRole("dialog", { name: "服务器设置", exact: true });
      const address = dialog.getByRole("textbox", { name: "服务器地址" });
      const candidate = `http://10.0.2.2:${incompatible.port}/`;
      try {
        await composer.fill(draft);
        await gear.click();
        await allSettings.getByRole("button", { name: "服务器设置", exact: true }).click();
        await dialog.getByRole("button", { name: "远程连接", exact: true }).click();
        await address.fill(candidate);
        await dialog.getByRole("button", { name: "连接并保存" }).click();
        const alert = dialog.getByRole("alert");
        await expect(alert).toContainText("请安装与电脑端 OMP Chat 配套的版本");
        await expect(alert).toContainText("原连接设置已保留");
        await expect(address).toHaveValue(candidate);
        await dialog.getByRole("button", { name: "局域网", exact: true }).click();
        await expect(address).toHaveValue(`http://10.0.2.2:${e2ePorts("chat").web}/`);
        await dialog.getByRole("button", { name: "关闭设置" }).click();
        await expect(allSettings).toBeVisible();
        back();
        await expect(composer).toBeEditable();
        await expect(composer).toHaveText(draft);
        // 空会话的输入框也在时间线滚动区内，只检查消息层，避免把保留的草稿误判为已发送。
        const messages = chat.locator("[data-v4-timeline-message-layer]");
        await expect(messages.getByText(draft, { exact: true })).toHaveCount(0);
      } finally {
        incompatible.stop(true);
      }
    });

    await test.step("前台解锁完成不发通知或响铃，复制回复并由 Android 系统粘贴", async () => {
      const reply = "VidaiMock E2E response.";
      const timeline = chat.getByTestId("v4-timeline");
      await composer.fill("Chat E2E restore anonymous conversation 01");
      await send.click();
      await expect(timeline.getByText(reply, { exact: true })).toBeVisible({ timeout: 30_000 });
      await expect(chat.getByRole("button", { name: "停止当前任务", exact: true })).toBeHidden();
      expect(hasCompletion()).toBe(false);
      expect(ringerMode()).toBe("NORMAL");
      expect(ringing()).toBe(false);
      expect(adb("shell", "cmd", "notification", "list")).not.toContain(`|${appId}|41|`);
      await swipe(timeline.getByText(reply, { exact: true }), "right");
      const recent = page.getByRole("navigation", { name: "最近会话", exact: true });
      await expect(recent).toBeVisible();
      back();
      await expect(recent).toBeHidden();
      await expect(timeline.getByText(reply, { exact: true })).toBeVisible();
      // 前台已结清，息屏不能补发通知或补响。
      adb("shell", "input", "keyevent", "KEYCODE_SLEEP");
      try {
        await expect.poll(() => adb("shell", "dumpsys", "power")).toContain("mWakefulness=Asleep");
        expect(hasCompletion()).toBe(false);
        expect(ringing()).toBe(false);
      } finally {
        adb("shell", "input", "keyevent", "KEYCODE_WAKEUP");
        adb("shell", "wm", "dismiss-keyguard");
      }
      const copy = timeline.getByRole("button", { name: "复制", exact: true }).last();
      expect((await copy.boundingBox())!.width).toBeGreaterThanOrEqual(48);
      await copy.click();
      await expect(timeline.getByRole("status").filter({ hasText: "已复制" })).toHaveText("已复制");
      await composer.click();
      adb("shell", "input", "keycombination", "KEYCODE_CTRL_LEFT", "KEYCODE_V");
      await expect(composer).toHaveText(reply);
    });

    await test.step("首发后的会话重开保留覆盖，编辑和恢复只影响单行", async () => {
      await composer.fill(`/rename ${androidModelSession}`);
      await send.click();
      const title = chat.getByRole("heading", { name: androidModelSession, exact: true });
      await expect(title).toBeVisible();
      const openRecent = chat.getByRole("button", { name: "打开会话列表", exact: true });
      const recent = page.getByRole("navigation", { name: "最近会话", exact: true });
      const savedSession = recent.getByRole("button", { name: androidModelSession, exact: true });
      const execution = modelRow(chatModels, "task");
      const primary = modelRow(chatModels, "default");
      const mainModels = picker("default");

      async function switchToNewChat() {
        await openRecent.click();
        await page.getByRole("button", { name: "新建会话", exact: true }).click();
        await expect(chat.getByRole("heading", { name: "新会话", exact: true })).toBeVisible();
      }

      await switchToNewChat();
      await chatModelButton.click();
      await expect(execution).toContainText("zcode-tools");
      await expect(execution).toContainText("高");
      await expect(modified(execution)).toHaveCount(0);
      back();
      await expect(chatModels).toBeHidden();

      await openRecent.click();
      await savedSession.click();
      await expect(title).toBeVisible();
      await chatModelButton.click();
      await expect(execution).toContainText("zcode-agent");
      await expect(execution).toContainText("高");
      await expect(modified(execution)).toBeVisible();
      await execution.click();
      const models = picker("task");
      await pickedModel(models, "vidaimock-e2e/zcode-tools").click();
      const medium = models.getByRole("button", { name: "中", exact: true });
      await medium.click();
      await expect(medium).toHaveAttribute("aria-pressed", "true");
      await closePicker(models);
      await expect(execution).toContainText("zcode-tools");
      await expect(execution).toContainText("中");
      await expect(modified(execution)).toBeVisible();
      await primary.click();
      await pickedModel(mainModels, "vidaimock-e2e/zcode-tools").click();
      const mainHigh = mainModels.getByRole("button", { name: "高", exact: true });
      await mainHigh.click();
      await expect(mainHigh).toHaveAttribute("aria-pressed", "true");
      await closePicker(mainModels);
      await expect(primary).toContainText("zcode-tools");
      await expect(primary).toContainText("高");
      await expect(modified(primary)).toBeVisible();
      back();
      await expect(chatModels).toBeHidden();
      await expect(chatModelButton).toContainText("zcode-tools");
      await expect(chatModelButton).toContainText("高");

      await switchToNewChat();
      await expect(chatModelButton).toContainText("zcode-chat");
      await openRecent.click();
      await savedSession.click();
      await expect(title).toBeVisible();
      await chatModelButton.click();
      await expect(primary).toContainText("zcode-tools");
      await expect(primary).toContainText("高");
      await expect(modified(primary)).toBeVisible();
      await test.step("删除后不刷新，沿用主模型、思考档位和执行覆盖再次首发", async () => {
        back();
        await expect(chatModels).toBeHidden();
        await chat.getByRole("button", { name: "删除会话", exact: true }).click();
        await page.getByRole("button", { name: "确认删除" }).click();
        await expect(chat.getByRole("heading", { name: "新会话", exact: true })).toBeVisible();
        await expect(chatModelButton).toContainText("zcode-tools");
        await expect(chatModelButton).toContainText("高");
        await chatModelButton.click();
        await expect(modified(primary)).toBeVisible();
        await expect(execution).toContainText("中");
        await expect(modified(execution)).toBeVisible();
        back();
        await expect(chatModels).toBeHidden();
        await composer.fill("Chat E2E controls selected model");
        await send.click();
        await expect(
          chat.getByText("Chat controls selected model: zcode-tools.", { exact: true }),
        ).toBeVisible({ timeout: 30_000 });
        await chatModelButton.click();
        await expect(primary).toContainText("高");
        await expect(modified(primary)).toBeVisible();
        await expect(execution).toContainText("中");
        await expect(modified(execution)).toBeVisible();
      });
      await primary.click();
      const restoreMain = mainModels.getByRole("button", { name: /恢复默认/ });
      await expect(restoreMain).toContainText("zcode-chat");
      await restoreMain.click();
      await expect(restoreMain).toBeHidden();
      await closePicker(mainModels);
      await expect(primary).toContainText("zcode-chat");
      await expect(modified(primary)).toHaveCount(0);
      await expect(execution).toContainText("中");
      await expect(modified(execution)).toBeVisible();
      await execution.click();
      const restore = models.getByRole("button", { name: /恢复默认/ });
      await expect(restore).toContainText("zcode-tools");
      await expect(restore).toContainText("高");
      await restore.click();
      await expect(restore).toBeHidden();
      await closePicker(models);
      await expect(execution).toContainText("高");
      await expect(modified(execution)).toHaveCount(0);
      back();
      await expect(chatModels).toBeHidden();
      await expect(chatModelButton).toContainText("zcode-chat");

      await gear.click();
      const defaultExecution = modelRow(allSettings, "task");
      await expect(defaultExecution).toContainText("zcode-tools");
      await expect(defaultExecution).toContainText("高");
      await defaultExecution.click();
      const originalModel = pickedModel(models, "vidaimock-e2e/zcode-child");
      await originalModel.click();
      await expect(originalModel).toHaveAttribute("aria-pressed", "true");
      await closePicker(models);
      await expect(defaultExecution).toContainText("zcode-child");
      back();
      await expect(allSettings).toBeHidden();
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
      await attachAndroidScreenshot("运行中停止按钮");
      await chatModelButton.click();
      const main = picker("default");
      await modelRow(chatModels, "default").click();
      const tools = pickedModel(main, "vidaimock-e2e/zcode-tools");
      await tools.click();
      await expect(tools).toHaveAttribute("aria-pressed", "true");
      await closePicker(main);
      const task = modelRow(chatModels, "task");
      await task.click();
      const agent = pickedModel(picker("task"), "vidaimock-e2e/zcode-agent");
      await agent.click();
      await expect(agent).toHaveAttribute("aria-pressed", "true");
      await closePicker(picker("task"));
      await expect(modified(task)).toBeVisible();
      back();
      await expect(chatModelButton).toContainText("zcode-tools");
      await expect(stop).toBeEnabled();
      expect(adb("shell", "cmd", "notification", "list")).not.toContain(`|${appId}|41|`);
      await openRecent.click();
      await expect(running).toBeVisible();
      await expect(session.locator("time")).toHaveCount(0);
      await expect(session).toHaveAccessibleDescription("运行中");
      expect((await session.boundingBox())!.height).toBeGreaterThanOrEqual(48);
      await test.info().attach("安卓最近会话运行标记", {
        body: await recent.screenshot(),
        contentType: "image/png",
      });

      await session.click();
      await stop.click();
      await expect(stop).toBeHidden();
      await expect(chatModelButton).toContainText("zcode-tools");
      await chatModelButton.click();
      await modelRow(chatModels, "default").click();
      const restore = main.getByRole("button", { name: /恢复默认/ });
      await restore.click();
      await expect(restore).toBeHidden();
      await closePicker(main);
      back();
      await expect(chatModelButton).toContainText("zcode-chat");
      await openRecent.click();
      await expect(session).toBeVisible();
      await expect(running).toHaveCount(0);
      const updated = session.locator("time");
      await expect(updated).toBeVisible();
      const expectedTime = await updated.evaluate((element) => {
        const date = new Date(element.getAttribute("datetime")!);
        return date.toTimeString().slice(0, 5);
      });
      await expect(updated).toHaveText(expectedTime);
      await expect(updated).toBeInViewport({ ratio: 1 });
      await attachAndroidScreenshot("最近会话最后更新时间");
      const portraitHeight = (await session.boundingBox())!.height;
      const portraitWidth = await page.evaluate(() => innerWidth);
      const rotation = adb("shell", "wm", "user-rotation").split(/\s+/);
      try {
        adb("shell", "wm", "user-rotation", "lock", "1");
        await expect.poll(() => page.evaluate(() => innerWidth)).toBeGreaterThanOrEqual(768);
        await expect(updated).toHaveText(expectedTime);
        await expect(updated).toBeInViewport({ ratio: 1 });
        await expect(running).toHaveCount(0);
        await assertTouchTarget(session);
        expect((await session.boundingBox())!.height).toBe(portraitHeight);
        await attachAndroidScreenshot("横屏最近会话最后更新时间");
      } finally {
        adb("shell", "wm", "user-rotation", ...rotation);
      }
      await expect.poll(() => page.evaluate(() => innerWidth)).toBe(portraitWidth);
      expect(hasCompletion()).toBe(false);
      back();
    });

    const reminderPanel = page.getByRole("dialog", { name: "完成提醒", exact: true });
    const automatic = reminderPanel.getByLabel("回到应用自动停铃");
    const duration = reminderPanel.getByLabel("最长响铃时长");
    const method = reminderPanel.getByLabel("提醒方式");
    const banner = page.getByTestId("android-completion-reminder");
    async function openReminders() {
      await gear.click();
      await allSettings.getByRole("button", { name: "完成提醒", exact: true }).click();
      await expect(reminderPanel).toBeVisible();
    }
    async function closeReminders() {
      back();
      await expect(reminderPanel).toBeHidden();
      await expect(allSettings).toBeVisible();
      back();
      await expect(allSettings).toBeHidden();
    }
    await test.step("完成提醒默认值、保存与手动停铃设置", async () => {
      await openReminders();
      await expect(automatic).toBeChecked();
      await expect(duration).toHaveValue("60");
      await expect(method).toHaveValue("ring");
      await attachAndroidScreenshot("安卓完成提醒设置");
      await duration.selectOption("15");
      await automatic.uncheck();
      await method.selectOption("notification");
      await closeReminders();
      await openReminders();
      await expect(method).toHaveValue("notification");
      await closeReminders();
      await composer.fill("Chat E2E controls finite stream");
      await send.click();
      adb("shell", "input", "keyevent", "KEYCODE_SLEEP");
      try {
        await expect.poll(hasCompletion, { timeout: 30_000 }).toBe(true);
        expect(ringing()).toBe(false);
      } finally {
        adb("shell", "input", "keyevent", "KEYCODE_WAKEUP");
        adb("shell", "wm", "dismiss-keyguard");
      }
      await expect.poll(hasCompletion).toBe(false);
      await expect(banner).toBeHidden();
      await openReminders();
      await method.selectOption("ring");
      await expect(duration).toHaveValue("15");
      await expect(automatic).not.toBeChecked();
      await closeReminders();
    });

    await test.step("限时响铃结束后不再显示停止操作", async () => {
      await composer.fill("Chat E2E controls finite stream");
      await send.click();
      adb("shell", "input", "keyevent", "KEYCODE_SLEEP");
      try {
        await expect.poll(ringing, { timeout: 30_000 }).toBe(true);
        const started = Date.now();
        await expect.poll(ringing, { timeout: 19_000 }).toBe(false);
        expect(Date.now() - started).toBeGreaterThan(12_000);
      } finally {
        adb("shell", "input", "keyevent", "KEYCODE_WAKEUP");
        adb("shell", "wm", "dismiss-keyguard");
      }
      await expect.poll(hasCompletion).toBe(false);
      await expect(banner).toBeHidden();
      await openReminders();
      await duration.selectOption("60");
      await closeReminders();
    });

    await test.step("息屏完成后手动停铃不挤压布局，切换静音立即停声", async () => {
      await composer.fill("Chat E2E controls finite stream");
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
      const stopSound = banner.getByRole("button", { name: "停止响铃", exact: true });
      await expect(stopSound).toBeInViewport({ ratio: 1 });
      await expect(banner).toContainText("任务已完成");
      const before = await composer.boundingBox();
      expect((await banner.boundingBox())!.y).toBeLessThan(before!.y);
      await attachAndroidScreenshot("输入框上方手动停铃");
      adb("shell", "cmd", "statusbar", "expand-notifications");
      try {
        await expect
          .poll(() => adb("exec-out", "uiautomator", "dump", "/dev/tty"))
          .toContain('text="任务已完成"');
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
      setMode("SILENT");
      await expect.poll(ringerMode).toBe("SILENT");
      await expect.poll(ringing).toBe(false);
      await expect(banner).toBeHidden();
      expect(await composer.boundingBox()).toEqual(before);
      await openReminders();
      await automatic.check();
      await closeReminders();
    });

    await test.step("Android 返回收起待办，不退出聊天", async () => {
      await composer.fill("Chat E2E native Todo updates");
      await send.click();
      await expect(chat.getByText("Chat Todo verification finished.", { exact: true })).toBeVisible(
        { timeout: 30_000 },
      );
      await expect(chat.getByRole("button", { name: "停止当前任务", exact: true })).toBeHidden();
      expect(hasCompletion()).toBe(false);
      expect(ringing()).toBe(false);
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
        .fill(join(e2ePaths("chat").workspace, "background-task"));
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
      // 仅解锁仍在桌面；重新进入应用才自动停铃。
      expect(ringing()).toBe(true);
      adb("shell", "am", "start", "-W", "-n", `${appId}/com.zcode.chat.ChatActivity`);
      await expect.poll(hasCompletion).toBe(false);
      await expect.poll(ringing).toBe(false);
    });

    const context = browser.contexts()[0]!;
    await expect.poll(() => context.pages().length).toBe(1);
    const active = context.pages()[0]!;
    const activeChat = active.getByRole("main");
    async function finishInSettings(replyCount: number) {
      await activeChat
        .getByRole("textbox", { name: "消息内容", exact: true })
        .fill("Chat E2E controls finite stream");

      const debuggerSession = await context.newCDPSession(active);
      await debuggerSession.send("Debugger.enable");
      let paused = false;
      debuggerSession.once("Debugger.paused", () => {
        paused = true;
      });
      const button = activeChat.getByRole("button", { name: "发送消息", exact: true });
      await expect(button).toBeEnabled();
      // 点击后冻结网页；系统提醒必须在网页尚未处理发送回执和回复时到达。
      const click = button.evaluate((element) => {
        (element as HTMLButtonElement).click();
        // oxlint-disable-next-line eslint(no-debugger) -- 要在发送和处理回执之间冻结真实 WebView。
        debugger;
      });
      try {
        await expect.poll(() => paused).toBe(true);
        adb("shell", "am", "start", "-W", "-a", "android.settings.SETTINGS");
        await expect
          .poll(() => adb("shell", "dumpsys", "activity", "activities"))
          .toMatch(/topResumedActivity=.*com\.android\.settings/);
        expect(hasCompletion()).toBe(false);
        await expect.poll(hasCompletion, { timeout: 30_000 }).toBe(true);
        await expect.poll(ringing).toBe(true);
      } finally {
        if (paused) await debuggerSession.send("Debugger.resume");
        await click;
        await debuggerSession.detach();
      }
      adb("shell", "am", "start", "-W", "-n", `${appId}/com.zcode.chat.ChatActivity`);
      await expect(
        activeChat.getByText("Chat controls terminal reply.", { exact: true }),
      ).toHaveCount(replyCount);
      await expect.poll(hasCompletion).toBe(false);
      await expect.poll(ringing).toBe(false);
      await expect(active.getByTestId("android-completion-reminder")).toBeHidden();
    }

    await test.step("首条消息发出后立即切到系统设置，网页未处理回执也会提醒", async () => {
      await activeChat.getByRole("button", { name: "打开会话列表", exact: true }).click();
      await active.getByRole("button", { name: "新建会话", exact: true }).click();
      await finishInSettings(1);
    });

    await test.step("在同一会话连续续聊，每次发送后立即切到其他 App 仍会响铃", async () => {
      await finishInSettings(2);
      await finishInSettings(3);
    });

    await test.step("后台完成后可以直接从系统通知停止响铃", async () => {
      await activeChat.getByRole("textbox", { name: "消息内容" }).fill("Chat E2E controls finite stream");
      await activeChat.getByRole("button", { name: "发送消息" }).click();
      adb("shell", "input", "keyevent", "KEYCODE_HOME");
      await expect.poll(ringing, { timeout: 30_000 }).toBe(true);
      adb("shell", "cmd", "statusbar", "expand-notifications");
      try {
        const action = /text="停止响铃"[^>]*bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/;
        let tree = "";
        const title = /text="任务已完成"[^>]*bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/;
        await expect.poll(() => {
          tree = adb("exec-out", "uiautomator", "dump", "/dev/tty");
          return title.test(tree);
        }).toBe(true);
        if (!action.test(tree)) {
          // 系统会折叠静默通知，沿目标标题下拉展开该条通知。
          const [, x1, y1, x2, y2] = tree.match(title)!.map(Number);
          const x = String((x1! + x2!) >> 1);
          const y = (y1! + y2!) >> 1;
          adb("shell", "input", "swipe", x, String(y), x, String(y + 5 * (y2! - y1!)), "400");
          await expect.poll(() => {
            tree = adb("exec-out", "uiautomator", "dump", "/dev/tty");
            return tree;
          }).toMatch(action);
        }
        const [, left, top, right, bottom] = tree.match(action)!.map(Number);
        adb("shell", "input", "tap", String((left! + right!) >> 1), String((top! + bottom!) >> 1));
        await expect.poll(ringing).toBe(false);
        await expect.poll(hasCompletion).toBe(false);
      } finally {
        adb("shell", "cmd", "statusbar", "collapse");
        adb("shell", "am", "start", "-W", "-n", `${appId}/com.zcode.chat.ChatActivity`);
      }
    });

    await test.step("关闭自动停铃后切换会话，手动停铃并查看原回复", async () => {
      await activeChat.getByRole("button", { name: "设置", exact: true }).click();
      await active.getByRole("button", { name: "完成提醒", exact: true }).click();
      const panel = active.getByRole("dialog", { name: "完成提醒", exact: true });
      await panel.getByLabel("回到应用自动停铃").uncheck();
      back();
      await expect(panel).toBeHidden();
      back();
      await activeChat.getByRole("textbox", { name: "消息内容" }).fill("Chat E2E controls finite stream");
      await activeChat.getByRole("button", { name: "发送消息" }).click();
      adb("shell", "input", "keyevent", "KEYCODE_HOME");
      await expect.poll(ringing, { timeout: 30_000 }).toBe(true);
      adb("shell", "am", "start", "-W", "-n", `${appId}/com.zcode.chat.ChatActivity`);
      const notice = active.getByTestId("android-completion-reminder");
      await expect(notice).toContainText("停止响铃");
      await activeChat.getByRole("button", { name: "打开会话列表" }).click();
      await active.getByRole("button", { name: "新建会话", exact: true }).click();
      const replies = activeChat.getByText("Chat controls terminal reply.", { exact: true });
      await expect(replies).toHaveCount(0);
      await notice.getByRole("button", { name: "停止响铃" }).click();
      await notice.getByRole("button", { name: "查看", exact: true }).click();
      await expect(replies).toHaveCount(5);
      await expect(notice).toBeHidden();
      await expect.poll(ringing).toBe(false);
      await expect.poll(hasCompletion).toBe(false);
    });

    await test.step("仅振动不响铃，其他会话的查看提示三秒后自动收起", async () => {
      await activeChat.getByRole("button", { name: "设置", exact: true }).click();
      await active.getByRole("button", { name: "完成提醒", exact: true }).click();
      const panel = active.getByRole("dialog", { name: "完成提醒", exact: true });
      await panel.getByLabel("提醒方式").selectOption("vibrate");
      back();
      await expect(panel).toBeHidden();
      back();
      await activeChat.getByRole("textbox", { name: "消息内容" }).fill("Chat E2E controls finite stream");
      await activeChat.getByRole("button", { name: "发送消息" }).click();
      adb("shell", "input", "keyevent", "KEYCODE_HOME");
      await expect.poll(hasCompletion, { timeout: 30_000 }).toBe(true);
      expect(ringing()).toBe(false);
      adb("shell", "am", "start", "-W", "-n", `${appId}/com.zcode.chat.ChatActivity`);
      const notice = active.getByTestId("android-completion-reminder");
      await activeChat.getByRole("button", { name: "打开会话列表" }).click();
      await active.getByRole("button", { name: "新建会话", exact: true }).click();
      await notice.getByRole("button", { name: "停止响铃" }).click();
      await expect(notice).toContainText("查看");
      const shown = Date.now();
      await expect(notice).toBeHidden({ timeout: 4_500 });
      expect(Date.now() - shown).toBeGreaterThan(2_500);
    });

    await test.step("安卓手机宽表操作区与深色会话日期", async () => {
      const open = activeChat.getByRole("button", { name: "打开会话列表" });
      await open.click();
      await active.getByRole("button", { name: "新建会话", exact: true }).click();
      await activeChat
        .getByRole("textbox", { name: "消息内容" })
        .fill("Chat E2E Markdown wide table and large diagram");
      await activeChat.getByRole("button", { name: "发送消息" }).click();
      const table = activeChat.getByRole("region", { name: "表格滚动区" });
      await expect(table).toBeVisible({ timeout: 20_000 });
      await expect(activeChat.getByRole("button", { name: "停止当前任务" })).toBeHidden();
      await table.scrollIntoViewIfNeeded();
      await expect(table).toBeInViewport();
      await attachAndroidScreenshot("安卓宽表和输入区");
      await open.click();
      const recent = active.getByRole("navigation", { name: "最近会话" });
      const time = recent.locator('button[aria-current="true"] time');
      await expect(time).toBeVisible();
      await expect(recent.getByRole("listitem").last().getByRole("button")).toHaveAttribute(
        "aria-current",
        "true",
      );
      await expect(time).toBeInViewport({ ratio: 1 });
      await active.getByLabel("聊天外观").selectOption("dark");
      // 仅推进测试 WebView 的本地日历，服务端排序与日志时间不变。
      const dates = await time.evaluate((element) => {
        const date = new Date(element.getAttribute("datetime")!);
        const year = date.getFullYear();
        const month = date.getMonth();
        const day = date.getDate();
        const md = [month + 1, day].map((n) => String(n).padStart(2, "0")).join("/");
        return [
          { now: +new Date(year, month, day + 1, 12), label: "昨天" },
          { now: +new Date(year, 11, 31, 12), label: md },
          { now: +new Date(year + 1, 0, 3, 12), label: year + "/" + md },
        ].filter((entry, index, all) => index !== 1 || entry.now > all[0]!.now);
      });
      for (const { now, label } of dates) {
        await active.getByRole("button", { name: "返回聊天" }).click();
        await active.clock.setFixedTime(new Date(now));
        await open.click();
        await expect(time).toHaveText(label);
        await expect(time).toBeInViewport({ ratio: 1 });
      }
      await attachAndroidScreenshot("深色侧栏跨年日期");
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
