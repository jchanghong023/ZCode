import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { parseEnv } from "node:util";
import { compile } from "@tailwindcss/node";
import { Scanner } from "@tailwindcss/oxide";
import type { BunPlugin } from "bun";
import manifest from "../../package.json" with { type: "json" };

export const webRoot = import.meta.dir;
export const repoRoot = resolve(webRoot, "../..");
const uiRoot = resolve(webRoot, "../ui/src");
const tailwindEntries = new Set([
  resolve(webRoot, "src/styles.css"),
  resolve(webRoot, "src/chat/styles.css"),
]);
const entryHTML = resolve(webRoot, "aireq/index.html");

function loadWebEnv(mode: string) {
  const env: Record<string, string | undefined> = {};
  for (const name of [".env", ".env.local", `.env.${mode}`, `.env.${mode}.local`]) {
    try {
      Object.assign(env, parseEnv(readFileSync(resolve(repoRoot, name), "utf8")));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  const resolveValue = (name: string, seen = new Set<string>()): string | undefined => {
    if (process.env[name] !== undefined) return process.env[name];
    if (seen.has(name)) return undefined;
    seen.add(name);
    try {
      return env[name]?.replace(/\\\$|\$\{(\w+)(?:(:?[-+])([^}]*))?\}|\$(\w+)/g, (match, braced, operator, fallback, bare) => {
        if (match === "\\$") return "$";
        const value = resolveValue(braced ?? bare, seen);
        const set = value !== undefined && (!operator?.startsWith(":") || value !== "");
        if (operator?.endsWith("+")) return set ? fallback : "";
        return set ? value : fallback ?? "";
      });
    } finally {
      seen.delete(name);
    }
  };
  // 源码启动只接受启动器传入的环境和端口；头像模板仍可来自根环境文件。
  const value = (name: string) => process.env.ZCODE_INTERNAL_WEB_PROXY_TOKEN &&
    name !== "VITE_AIREQ_EMPLOYEE_AVATAR_URL_TEMPLATE" ? process.env[name] : resolveValue(name);
  return {
    __ZCODE_VERSION__: manifest.version,
    __ZCODE_MIN_COMPATIBLE_VERSION__: manifest.version,
    __ZCODE_COMMIT__: value("ZCODE_COMMIT") || "unknown",
    __ZCODE_ENV__: value("ZCODE_ENV")?.trim().toLowerCase() === "production" ? "production" : "test",
    __AIREQ_EMPLOYEE_AVATAR_URL_TEMPLATE__: value("VITE_AIREQ_EMPLOYEE_AVATAR_URL_TEMPLATE")?.trim() ?? "",
  };
}

export function webBundle(mode: string): BunPlugin {
  const env = loadWebEnv(mode);
  // The external HTML script must execute before its bundled module imports evaluate.
  const globals = JSON.stringify(env).replaceAll("<", "\\u003c");
  return {
    name: "aireq-web",
    setup({ onLoad, onResolve }) {
      onResolve({ filter: /^shiki$|^shiki\/wasm$|^@\/|^d3-path$/ }, ({ path }) => {
        if (path === "shiki") return { path: resolve(uiRoot, "document-highlighting/bundle.ts") };
        if (path === "shiki/wasm") return { path: resolve(uiRoot, "document-highlighting/oniguruma-wasm.ts") };
        if (path === "d3-path") return { path: resolve(repoRoot, "node_modules/d3-path/src/index.js") };
        return { path: Bun.resolveSync(resolve(uiRoot, path.slice(2)), uiRoot) };
      });
      onLoad({ filter: /[/\\]index\.html$/ }, async ({ path }) => {
        if (path !== entryHTML) return;
        const html = await Bun.file(path).text();
        return {
          contents: html.replace("</head>", `  <meta name="application-version" content="${manifest.version}">\n    <script>Object.assign(globalThis, ${globals});</script>\n  </head>`),
          loader: "html",
        };
      });
      onLoad({ filter: /[/\\]styles\.css$/ }, async ({ path }) => {
        if (!tailwindEntries.has(path)) return;
        const base = dirname(path);
        const css = await compile(await Bun.file(path).text(), {
          base,
          from: path,
          onDependency() {},
          shouldRewriteUrls: true,
        });
        const root = css.root === "none" ? [] : [{ ...(css.root ?? { base, pattern: "**/*" }), negated: false }];
        const candidates = new Scanner({ sources: [...root, ...css.sources] }).scan();
        return {
          contents: css.build(candidates).replace(
            /,\s*url\([^)]*KaTeX_[^)]*\.(?:woff|ttf)["']?\)\s*format\(["'](?:woff|truetype)["']\)/g,
            "",
          ),
          loader: "css",
        };
      });
    },
  };
}
