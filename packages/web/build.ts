import { rm } from "node:fs/promises";
import { basename, resolve } from "node:path";
import { webNotices } from "../../scripts/third-party-notices.mjs";
import { repoRoot, webBundle, webRoot } from "./bundle.js";

export async function buildWeb({ mode = "production", write = true } = {}) {
  const result = await Bun.build({
    entrypoints: [resolve(webRoot, "aireq/index.html")],
    target: "browser",
    splitting: true,
    minify: true,
    sourcemap: mode === "production" ? "none" : "linked",
    define: { "process.env.NODE_ENV": '"production"' },
    // 修复原因：网页只从 `/` 进入，构建产物中的图片由脚本里的 URL 字符串按文档地址解析；
    // 默认相对路径会把 `/assets/x.png` 解析成 `/x.png`，命中 SPA 回退的 index.html，图标因此不显示。
    publicPath: "/",
    naming: { chunk: "assets/[name]-[hash].[ext]", asset: "assets/[name]-[hash].[ext]" },
    plugins: [webBundle(mode)],
  });
  if (write) {
    const outdir = resolve(webRoot, "dist/aireq");
    const { fileName: noticesFileName, bytes: notices, link } = await webNotices(repoRoot);
    await rm(outdir, { recursive: true, force: true });
    await Promise.all([
      Bun.write(resolve(outdir, noticesFileName), notices),
      ...result.outputs.map(async (output) => {
        const path = resolve(outdir, output.path);
        if (basename(path) === "index.html") {
          const html = await output.text();
          return Bun.write(path, html.replace("</head>", `${link}</head>`));
        }
        return Bun.write(path, output);
      }),
    ]);
  }
  return result.outputs;
}

if (import.meta.main) {
  const mode = Bun.argv.slice(2).find((arg) => arg.startsWith("--mode="))?.slice(7)
    ?? (Bun.argv.includes("--mode") ? Bun.argv[Bun.argv.indexOf("--mode") + 1] : undefined);
  await buildWeb({ mode });
}
