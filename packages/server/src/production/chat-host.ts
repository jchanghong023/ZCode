import { IZCodeAgentService } from "@zcode/services";
import type { NativeZCodeAgentService } from "../native/zcodeAgent.js";
import { createChatHttpServer } from "../chat/http.js";
import { createWebChatServices } from "../chat/service.js";
import { startChatDiscovery } from "./chat-discovery.js";
import { type HostDefinition, type ProductionOptions, runProduction } from "./host.js";
import { openPersonalStore } from "./instance-store.js";
import { OmpEngine } from "./omp.js";
import { publishedFilePreviewResponse, publishedFileResponse } from "./published-files.js";

export const chatHost: HostDefinition = {
  async assemble({ config, sdk, startup, http, webProxyToken, defer }) {
    startup.stage = "db";
    const store = openPersonalStore(config.root);
    defer(() => store.db.close());
    const engine = new OmpEngine(sdk, store);
    // 历史来自 SDK 原生日志，不需要等模型目录探测成功才能读取。
    const discovery = engine.models.discover(config.workspace);
    defer(async () => {
      await engine.stop();
      await discovery;
    });
    startup.stage = "services";
    const services = createWebChatServices(config.workspace, { engine, store });
    const native = services.get(IZCodeAgentService) as NativeZCodeAgentService;
    defer(() => native.stop());
    startup.stage = "listen";
    const server = createChatHttpServer(services, {
      ...http,
      downloadPublishedFile: (id) => publishedFileResponse(store, id),
      previewPublishedFile: (id) => publishedFilePreviewResponse(store, id),
    });
    defer(() => server.stop(true));
    startup.stage = "notify";
    const stopDiscovery = startChatDiscovery(config.host, webProxyToken ? config.webPort : server.port!, config.root);
    if (stopDiscovery) defer(stopDiscovery);
    return { port: server.port!, activeTasks: () => engine.getActiveTaskCount(native.activeTaskKeys()) };
  },
};

export function startChatProduction(options: ProductionOptions) {
  return runProduction(options, () => chatHost, "omp-chat");
}
