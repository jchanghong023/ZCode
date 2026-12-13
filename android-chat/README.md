# omp 安卓版

独立的 Android Gradle 工程。只打包个人 `/chat` 前端，不包含 AIReq；页面与现有网页共用源码，服务器地址和连接适配留在本目录。

WebView 不提供二进制消息接口时，App 使用兼容文本桥接，服务端协议不变。

## 完成提醒

正常铃声模式下，任务完成时如果 App 在前台、屏幕亮起且已解锁，只发通知，不响铃。之后切到后台或锁屏不会补响。任务在后台、锁屏或息屏时完成，仍按系统设置提醒。已响起的铃声不会因回到 App 而停止，可在通知栏或 App 内点「停止提醒」。振动、静音、勿扰和通知权限仍以系统设置为准。

## 打包

使用仓库固定版本 Bun、已安装仓库前端依赖、JDK 17 或更高版本，以及 Android SDK 36。在本目录执行：

```powershell
.\gradlew.bat :app:assembleDebug
```

在 Linux / macOS 执行 `sh ./gradlew :app:assembleDebug`。Gradle 构建本地网页资源并打入 APK；可安装的调试包位于 `build/omp.apk`，安装后显示为「omp」。

## 局域网接入

从手机或模拟器打开 App，在页头小齿轮的「局域网」项填入电脑的 Chat 地址。例如，源码生产入口默认端口为 9335，可填 `192.168.1.20`；使用自定义前端端口时请填写 `IP:端口` 或完整 `/chat` URL。手机或模拟器和电脑之间必须可通过该地址通信；不要把电脑的 `localhost` 填进手机。需要源码服务启动参数时参见[仓库 README](../README.md#开发与产品入口)。

打开「局域网」设置也会自动查找同网段的新版黄区服务。选中电脑并连接保存后，电脑 IP 变化时 App 会重新查找同一实例。发现需要允许局域网 UDP 39635；找不到时仍可手动填写。手机端发现和聊天都使用非 VPN 的 Wi-Fi 或以太网。

「Relay」项保存转发原有 Chat WebSocket 的 HTTP(S) 地址，不另启用中继协议。正式支持可信局域网。远程使用可选由外部设施验证身份的转发；Chat 自身不检查身份或来源网络，所有能连通的人都能读写该运行账号的共享会话。

## 模拟器端到端测试

先在 `android-chat/` 运行 `./gradlew :app:assembleE2e`（Windows 用 `.\gradlew.bat :app:assembleE2e`），并启动 Android SDK 模拟器。在仓库根目录运行（示例为 PowerShell，序列号以 `adb devices` 为准）：

```powershell
$env:OMP_ANDROID_E2E_SERIAL = 'emulator-5554'
bun run test:e2e -- --config android-chat/e2e/playwright.config.ts
```

测试 APK 与 `omp.apk` 复用原生代码和打包资源，独立包名不影响正常安装。测试通过隔离黄区连接真实 OMP SDK 与本地 VidaiMock，覆盖首次局域网配置、输入法和弹层的系统返回、发送前确认目录、待办和系统剪贴板。共用的聊天行为同时由仓库浏览器 E2E 覆盖，不连接 Relay。
