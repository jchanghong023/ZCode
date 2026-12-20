import type { Deployment } from "./options.js";
import { type HostProduct, type ProductRuntime, type ProductionOptions } from "./host.js";
import { loadOmpSdk } from "./load-sdk.js";
import { StartupDiagnostics } from "./startup-diagnostics.js";

interface LauncherPayload {
  deployment: Deployment;
  staticRoot?: string;
}

export async function runSourceEntry(
  start: (options: ProductionOptions) => Promise<ProductRuntime | undefined>,
  product?: HostProduct,
) {
  const startup = new StartupDiagnostics("source-api", undefined, { product });
  try {
    const args = process.argv.slice(2);
    let options: ProductionOptions = { sdk: loadOmpSdk, args, startup };
    if (
      args.length === 1 && args[0] === "--from-launcher" &&
      process.env["ZCODE_INTERNAL_WEB_PROXY_TOKEN"]
    ) {
      // 启动器已完成校验，不能在两个子进程启动之间重新读取可能被修改的文件。
      startup.stage = "config";
      const { deployment, staticRoot } = JSON.parse(await Bun.stdin.text()) as LauncherPayload;
      options = { sdk: loadOmpSdk, deployment, staticRoot, startup };
    }
    const runtime = await start(options);
    if (!runtime) return;
    const stop = () => {
      process.off("SIGINT", stop);
      process.off("SIGTERM", stop);
      void runtime.stop().then(
        () => process.exit(0),
        () => process.exit(1),
      );
    };
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
  } catch (error) {
    startup.failure(error);
    startup.printCliError(error);
    // 避免 SDK 已打开的句柄让启动失败的进程留在后台。
    process.exit(1);
  }
}
