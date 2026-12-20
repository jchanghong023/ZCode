import { createRequire } from "node:module";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig, mergeConfig } from "vite";
import { createProductWebConfig } from "../../packages/web/vite.config.ts";

const root = fileURLToPath(new URL(".", import.meta.url));
// 独立 APK 工程不加入 pnpm workspace；从 Web 包的公开 exports 解析共享入口。
const webRequire = createRequire(resolve(root, "../../packages/web/package.json"));
export default defineConfig((env) => {
  const shared = createProductWebConfig(env, "omp-chat");
  return mergeConfig(
    {
      ...shared,
      root,
      base: "./",
      cacheDir: resolve(root, "../build/vite-cache"),
      server: undefined,
      build: {
        ...shared.build,
        outDir: resolve(root, "../build/web"),
        emptyOutDir: true,
        rolldownOptions: {
          ...shared.build?.rolldownOptions,
          input: resolve(root, "index.html"),
        },
      },
    },
    { resolve: { alias: { "@zcode/web/chat": webRequire.resolve("@zcode/web/chat") } } },
  );
});
