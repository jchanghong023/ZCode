import { type ProductionOptions, runProduction } from "./host.js";

// 源码与测试按部署选择宿主；发布入口只导入对应产品的宿主文件。
export function startProduction(options: ProductionOptions) {
  return runProduction(options, async (product) => product === "omp-chat"
    ? (await import("./chat-host.js")).chatHost
    : (await import("./aireq-host.js")).aireqHost,
  );
}
