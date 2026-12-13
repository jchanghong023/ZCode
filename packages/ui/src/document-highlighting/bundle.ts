import { createBundledHighlighter, createSingletonShorthands } from "shiki/core";
import type { RegexEngine } from "shiki/core";
import { createOnigurumaEngine as createShikiOnigurumaEngine } from "shiki/engine/oniguruma";
import { prepareOnigurumaWasm } from "./oniguruma-wasm.js";

export * from "shiki/core";
export { createJavaScriptRegexEngine } from "shiki/engine/javascript";

// 保留 Shiki 的 createOnigurumaEngine 名称与参数。第一方与 @pierre/diffs 都经此共享入口：
// 先把同源带哈希 WASM 的 fetch/预编译做成可重试，再交给 Shiki 的一次性 loadWasm，
// 避免任一调用方先把永久缓存毒化为拒绝。
export async function createOnigurumaEngine(
  loadWasm?: Parameters<typeof createShikiOnigurumaEngine>[0],
): Promise<RegexEngine> {
  // 调用方自带 WASM loader 时直接交给 Shiki：预取同源资产的失败不应让自定义加载链整链拒绝，
  // 也不该在不用该资产时多编译一次。默认路径仍需先预编译，避免 Shiki 一次性缓存永久失败。
  if (loadWasm) {
    return createShikiOnigurumaEngine(loadWasm);
  }
  await prepareOnigurumaWasm();
  return createShikiOnigurumaEngine(import("shiki/wasm"));
}

// 第三方 diff 库也从 shiki 根入口读取注册表；构建统一指向此受限 bundle，
// 避免仅限制 UI 选项却仍把全部语法和主题打包。保留 WASM，不改回 JS 正则引擎。
export const bundledLanguages = {
  markdown: () => import("shiki/langs/markdown.mjs"),
  md: () => import("shiki/langs/markdown.mjs"),
  json: () => import("shiki/langs/json.mjs"),
  yaml: () => import("shiki/langs/yaml.mjs"),
  yml: () => import("shiki/langs/yaml.mjs"),
};
export const bundledLanguagesInfo = [
  { id: "markdown", name: "Markdown", aliases: ["md"], import: bundledLanguages.markdown },
  { id: "json", name: "JSON", aliases: [], import: bundledLanguages.json },
  { id: "yaml", name: "YAML", aliases: ["yml"], import: bundledLanguages.yaml },
];
export const bundledThemes = {
  "github-light": () => import("shiki/themes/github-light.mjs"),
  "github-dark": () => import("shiki/themes/github-dark.mjs"),
};

export const createHighlighter = createBundledHighlighter({
  langs: bundledLanguages,
  themes: bundledThemes,
  engine: () => createOnigurumaEngine(),
});

export const { codeToTokens, codeToHast, codeToHtml } =
  createSingletonShorthands(createHighlighter);
