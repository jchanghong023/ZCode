import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig, loadEnv, normalizePath, type ConfigEnv, type UserConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { thirdPartyNoticesVitePlugin } from "../../scripts/third-party-notices.mjs";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const REPO_ROOT = resolve(HERE, "../..");
export type WebProduct = "aireq" | "omp-chat";

const { productVersions } = JSON.parse(
  readFileSync(resolve(REPO_ROOT, "package.json"), "utf-8"),
) as { productVersions: Record<WebProduct, string> };

function resolveZCodeEnv(value: string | undefined): "test" | "production" {
  return value?.trim().toLowerCase() === "production" ? "production" : "test";
}

export function createProductWebConfig({ mode }: ConfigEnv, product: WebProduct): UserConfig {
  const productRoot = resolve(HERE, product);
  const version = productVersions[product];
  const chat = product === "omp-chat";
  const entry = chat ? "/src/chat/main.tsx" : "/src/main.tsx";
  const webProxyToken = process.env.ZCODE_INTERNAL_WEB_PROXY_TOKEN;
  // 源码启动只接受启动器传入的监听与代理值；独立构建仍可读取构建环境。
  const env = {
    ...loadEnv(mode, REPO_ROOT, webProxyToken ? "VITE_AIREQ_EMPLOYEE_AVATAR_URL_TEMPLATE" : ""),
    ...process.env,
  };
  const zcodeEnv = resolveZCodeEnv(env.ZCODE_ENV);
  const backendPort = Number(process.env.ZCODE_INTERNAL_WEB_API_PORT ?? (chat ? 9534 : 9334));
  const bindAddress = process.env.ZCODE_INTERNAL_WEB_HOST ?? "0.0.0.0";
  // 指定网卡时后端不监听回环；Vite 必须代理到同一监听地址。
  const proxyAddress =
    bindAddress === "0.0.0.0" ? "127.0.0.1" : bindAddress === "::" ? "::1" : bindAddress;
  const backendAuthority = `${proxyAddress.includes(":") ? `[${proxyAddress}]` : proxyAddress}:${backendPort}`;
  const webPort = Number(process.env.ZCODE_INTERNAL_WEB_PORT ?? (chat ? 9532 : 9332));
  const wsPath = chat ? "/ws/chat" : "/ws";

  return {
    root: productRoot,
    // 单一 HTML 根目录且不做 SPA 兜底，旧路径和另一产品的页面不会被改写到首页。
    appType: "mpa",
    ...(webProxyToken && { envDir: false as const }),
    cacheDir: resolve(HERE, "node_modules", `.vite-${webPort}`),
    plugins: [
      react(),
      tailwindcss(),
      {
        name: "web-product-version",
        transformIndexHtml() {
          return [{ tag: "meta", attrs: { name: "application-version", content: version } }];
        },
      },
      {
        name: "katex-woff2-only",
        enforce: "pre",
        transform(source, id) {
          if (!id.endsWith(".css")) return;
          // Tailwind 先展开 KaTeX 的 @import；只移除旧字体格式，保留原样式和 WOFF2。
          // 在 Vite 收集字体 URL 前裁剪，避免构建后删文件留下失效引用。
          const code = source.replace(
            /,\s*url\([^)]*KaTeX_[^)]*\.(?:woff|ttf)["']?\)\s*format\(["'](?:woff|truetype)["']\)/g,
            "",
          );
          return code === source ? undefined : { code, map: null };
        },
      },
      thirdPartyNoticesVitePlugin(),
    ],
    resolve: {
      alias: [
        { find: entry, replacement: normalizePath(resolve(HERE, `.${entry}`)) },
        // 需求管理只分发文档语法；同时收口第三方 diff 库及 worker 的 Shiki 根入口。
        {
          find: /^shiki$/,
          replacement: resolve(__dirname, "../ui/src/document-highlighting/bundle.ts"),
        },
        // 主线程和 diff worker 共用 WASM 资源 URL，不再把二进制内联进 JavaScript。
        {
          find: /^shiki\/wasm$/,
          replacement: resolve(__dirname, "../ui/src/document-highlighting/oniguruma-wasm.ts"),
        },
        // 修复 UI 组件库中的 @ 别名解析失败。
        // 问题原因：packages/ui 的源码直接被 web 应用交给 Vite 打包，但 web 自己没声明 @ -> packages/ui/src，
        // 所以像 "@/components/lib/utils" 这类导入会在运行时构建阶段报找不到模块。
        // 这里把别名补到消费方 Vite 配置里，保持现有组件源码不动，影响面最小。
        { find: "@", replacement: resolve(__dirname, "../ui/src") },
        // Recharts 依赖 d3-shape@3.x，后者需要 d3-path 的 Path 导出。
        // hoisted node_modules 可能把 d3-shape 旁边的旧 d3-path@1.x 暴露给 Vite 预构建，
        // 导致桌面/Web dev 都在依赖优化阶段失败；显式指向根部 3.x 入口以固定解析边界。
        {
          find: "d3-path",
          replacement: resolve(__dirname, "../../node_modules/d3-path/src/index.js"),
        },
      ],
    },
    // 局域网机器必须能直接通过 HTTP IP 访问，不能只绑定 loopback。
    server: {
      host: bindAddress,
      allowedHosts: true,
      port: webPort,
      strictPort: true,
      proxy: {
        [`^${wsPath}(?:\\?|$)`]: {
          target: `ws://${backendAuthority}`,
          ws: true,
          configure(proxy) {
            proxy.on("proxyReqWs", (outgoing, request) => {
              // 后端看到的是 Vite 的地址，必须转发 Vite 从套接字取得的对端。
              outgoing.removeHeader("x-zcode-proxy-peer");
              outgoing.removeHeader("x-zcode-proxy-token");
              const peer = request.socket.remoteAddress;
              if (webProxyToken && peer) {
                outgoing.setHeader("x-zcode-proxy-peer", peer);
                outgoing.setHeader("x-zcode-proxy-token", webProxyToken);
              }
            });
          },
        },
        "/api": { target: `http://${backendAuthority}` },
      },
    },
    optimizeDeps: {
      // 修复：在依赖预构建阶段显式加入 react 相关入口，避免 rolldown 解析 `react/jsx-runtime`
      // / `react/jsx-dev-runtime` 时返回无后缀路径导致的加载失败（UNLOADABLE_DEPENDENCY）。
      include: ["react", "react-dom", "react/jsx-runtime", "react/jsx-dev-runtime"],
    },
    worker: {
      rollupOptions: {
        // @pierre/diffs 的 worker 入口依赖 import 后注册 message 监听。
        // 它的 package sideEffects 漏声明会让生产 worker 子构建被摇成 0B；
        // 只关闭 worker 构建的摇树，避免影响主包。
        treeshake: false,
      },
    },
    define: {
      __ZCODE_VERSION__: JSON.stringify(version),
      __ZCODE_MIN_COMPATIBLE_VERSION__: JSON.stringify(version),
      __ZCODE_COMMIT__: JSON.stringify(env.ZCODE_COMMIT || "unknown"),
      __ZCODE_ENV__: JSON.stringify(zcodeEnv),
      ...(!chat && {
        "import.meta.env.VITE_AIREQ_EMPLOYEE_AVATAR_URL_TEMPLATE": JSON.stringify(
          env.VITE_AIREQ_EMPLOYEE_AVATAR_URL_TEMPLATE?.trim() ?? "",
        ),
      }),
    },
    build: {
      outDir: resolve(HERE, "dist", product),
      emptyOutDir: true,
      rolldownOptions: {
        input: resolve(productRoot, "index.html"),
        output: {
          // 按入口可达性和功能拆包，避免把仅异步使用的模块合进首屏。
          // 不递归吸收依赖，让公共模块保持独立；跨 chunk 仍按导入顺序执行。
          strictExecutionOrder: true,
          codeSplitting: {
            includeDependenciesRecursively: false,
            minSize: 24_000,
            maxSize: 360_000,
            groups: [
              {
                name: "react-runtime",
                test: /[\\/]node_modules[\\/](?:react|react-dom|scheduler)[\\/]/,
              },
              {
                name: "motion",
                test: /[\\/]node_modules[\\/](?:motion|framer-motion|motion-dom|motion-utils)[\\/]/,
              },
              { name: "editor", test: /[\\/]node_modules[\\/](?:lexical|@lexical)[\\/]/ },
              { name: "diffs", test: /[\\/]node_modules[\\/]@pierre[\\/]diffs[\\/]/ },
              { name: "highlighting", test: /[\\/]node_modules[\\/](?:shiki|@shikijs)[\\/]/ },
              {
                name: "markdown",
                test: /[\\/]node_modules[\\/](?:streamdown|@streamdown|@uiw|katex)[\\/]/,
              },
              {
                name: "ui-primitives",
                test: /[\\/]node_modules[\\/](?:lucide-react|radix-ui|@radix-ui)[\\/]/,
              },
              { name: "aireq-graph", test: /[\\/]node_modules[\\/](?:@xyflow|@dnd-kit)[\\/]/ },
              { name: "pinyin", test: /[\\/]node_modules[\\/]pinyin-pro[\\/]/ },
              { name: "aireq", test: /[\\/]packages[\\/]ui[\\/]src[\\/]aireq[\\/]/ },
              {
                name: "conversation",
                test: /[\\/]packages[\\/]ui[\\/]src[\\/](?:v4|ToolCallBlocks|prompt-editor)[\\/]/,
              },
              { name: "shared-ui", test: /[\\/]packages[\\/]ui[\\/]src[\\/]/ },
            ].map((group) => ({ ...group, entriesAware: true })),
          },
        },
      },
      // hidden 仍会产出可公开下载的源码映射；生产不生成，开发调试继续保留。
      sourcemap: mode !== "production",
    },
  };
}

export default defineConfig((env) => {
  const product = process.env.ZCODE_INTERNAL_PRODUCT ?? "aireq";
  if (product !== "aireq" && product !== "omp-chat") {
    throw new Error(`未知 Web 产品：${product}。`);
  }
  return createProductWebConfig(env, product);
});
