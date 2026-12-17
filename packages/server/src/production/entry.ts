import { createServiceLogger } from "@zcode/services/logger";
import { loadOmpSdk } from "./load-sdk.js";
import { startProduction } from "./server.js";

async function main() {
  const args = process.argv.slice(2);
  if (
    args.length === 1 &&
    args[0] === "--from-launcher" &&
    process.env["ZCODE_INTERNAL_WEB_PROXY_TOKEN"]
  ) {
    // 启动器已完成校验，不能在两个子进程启动之间重新读取可能被修改的文件。
    const deployment = JSON.parse(await Bun.stdin.text());
    return startProduction({ sdk: loadOmpSdk, deployment });
  }
  return startProduction({ sdk: loadOmpSdk, args });
}

await main().catch((error) => {
  createServiceLogger("production").error(undefined, "Web 服务启动失败", {
    error: error instanceof Error ? error.message : String(error),
  });
  // 监听建立后若启动仍失败，仅置 exitCode 会让监听句柄维持事件循环，日志称失败但服务仍对外。
  process.exit(1);
});
