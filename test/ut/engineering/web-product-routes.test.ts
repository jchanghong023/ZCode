import { build, createServer } from "vite";
import { expect, it, onTestFinished } from "vitest";
import manifest from "../../../package.json" with { type: "json" };
import { createProductWebConfig } from "../../../packages/web/vite.config.js";

const { productVersions } = manifest;

const products = [
  { product: "aireq", name: "AIReq", entry: "/src/main.tsx" },
  { product: "omp-chat", name: "OMP Chat", entry: "/src/chat/main.tsx" },
] as const;

it.each(products)("$name 在根路径提供自己的版本，不提供旧地址或另一产品页面", async (scenario) => {
  const config = createProductWebConfig(
    { command: "serve", mode: "development" },
    scenario.product,
  );
  const vite = await createServer({
    ...config,
    configFile: false,
    logLevel: "silent",
    optimizeDeps: { noDiscovery: true, include: [] },
    server: { host: "127.0.0.1", port: 0, watch: null, ws: false },
  });
  onTestFinished(() => vite.close());
  await vite.listen();
  const listener = vite.httpServer?.address();
  if (!listener || typeof listener === "string") throw new Error("Vite 未监听 TCP 端口。");
  const origin = `http://127.0.0.1:${listener.port}`;
  const home = await fetch(`${origin}/`, { headers: { accept: "text/html" } });
  expect(home.status).toBe(200);
  const html = await home.text();
  expect(html).toContain(`<title>${scenario.name}</title>`);
  expect(html).toContain(`name="application-version" content="${productVersions[scenario.product]}"`);
  const entry = await fetch(origin + scenario.entry);
  expect(entry.headers.get("content-type")).toContain("javascript");
  await entry.body?.cancel();

  const other = products.find(({ product }) => product !== scenario.product)!;
  const pages = [
    "/chat", "/chat/", "/chat?session=old", "/chat/index.html", "/aireq/", "/omp-chat/", other.entry,
  ];
  const responses = await Promise.all(
    pages.map((path) =>
      fetch(origin + path, { headers: { accept: "text/html" }, redirect: "manual" }),
    ),
  );
  expect(responses.map((response) => response.status)).toEqual(pages.map(() => 404));
});

it.each(products)("$name 的 Vite 构建只输出一个带本产品版本的首页", async (scenario) => {
  const config = createProductWebConfig({ command: "build", mode: "production" }, scenario.product);
  const result = await build({
    ...config,
    configFile: false,
    logLevel: "silent",
    build: {
      ...config.build,
      write: false,
      // 只构建真实 HTML 和启动模块；聊天与工作台的功能回归由页面测试覆盖。
      rolldownOptions: {
        ...config.build?.rolldownOptions,
        external: (_id, importer) => importer?.endsWith(".tsx") ?? false,
      },
    },
  });
  if (Array.isArray(result) || !("output" in result)) throw new Error("未取得单次构建产物。");
  const pages = result.output.filter((output) => output.fileName.endsWith(".html"));
  expect(pages.map((page) => page.fileName)).toEqual(["index.html"]);
  const page = pages[0];
  if (page?.type !== "asset") throw new Error("缺少根 HTML。");
  expect(String(page.source)).toContain(`<title>${scenario.name}</title>`);
  expect(String(page.source)).toContain(
    `name="application-version" content="${productVersions[scenario.product]}"`,
  );
});
