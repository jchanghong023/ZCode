import type { Deployment } from "./options.js";
import type { ProductRuntime, ProductionOptions } from "./host.js";
import { loadOmpSdk } from "./load-sdk.js";
import { StartupDiagnostics } from "./startup-diagnostics.js";

interface LauncherPayload {
  deployment?: Deployment;
  args?: string[];
  staticRoot?: string;
}

export async function runSourceEntry(
  start: (options: ProductionOptions) => Promise<ProductRuntime | undefined>,
) {
  const startup = new StartupDiagnostics("source-api");
  try {
    const args = process.argv.slice(2);
    let options: ProductionOptions = { sdk: loadOmpSdk, args, startup };
    if (
      args.length === 1 && args[0] === "--from-launcher" &&
      process.env["ZCODE_INTERNAL_WEB_PROXY_TOKEN"]
    ) {
      startup.stage = "config";
      const payload = JSON.parse(await Bun.stdin.text()) as LauncherPayload;
      options = { sdk: loadOmpSdk, deployment: payload.deployment, args: payload.args, staticRoot: payload.staticRoot, startup };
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
