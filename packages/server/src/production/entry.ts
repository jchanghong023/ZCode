import { createServiceLogger } from "@zcode/services/logger";
import { loadOmpSdk } from "./load-sdk.js";
import { startProduction } from "./server.js";

await startProduction({ sdk: loadOmpSdk }).catch((error) => {
  createServiceLogger("production").error(undefined, "Web 服务启动失败", {
    error: error instanceof Error ? error.message : String(error),
  });
  // 监听建立后若启动仍失败，仅置 exitCode 会让监听句柄维持事件循环，日志称失败但服务仍对外。
  process.exit(1);
});
