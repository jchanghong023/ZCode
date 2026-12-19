import { loadOmpSdk } from "./load-sdk.js";
import { startProduction } from "./server.js";
import { StartupDiagnostics } from "./startup-diagnostics.js";

const startup = new StartupDiagnostics("source-api");

async function main() {
  const args = process.argv.slice(2);
  if (
    args.length === 1 &&
    args[0] === "--from-launcher" &&
    process.env["ZCODE_INTERNAL_WEB_PROXY_TOKEN"]
  ) {
    // 启动器已完成校验，不能在两个子进程启动之间重新读取可能被修改的文件。
    startup.stage = "config";
    const deployment = JSON.parse(await Bun.stdin.text());
    return startProduction({ sdk: loadOmpSdk, deployment, startup });
  }
  return startProduction({ sdk: loadOmpSdk, args, startup });
}

await main().catch((error) => {
  startup.failure(error);
  startup.printCliError(error);
  // 监听建立后若启动仍失败，仅置 exitCode 会让监听句柄维持事件循环，日志称失败但服务仍对外。
  process.exit(1);
});
