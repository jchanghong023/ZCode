import type { BundledTheme, ThemedToken } from "shiki";
import { createHighlighter } from "@/document-highlighting/bundle.js";
import {
  resolveDocumentLanguage,
  resolveDocumentTheme,
  type DocumentLanguage,
  type DocumentTheme,
} from "@/document-highlighting/index.js";
import { logger } from "@/logger.js";
import { uiMemoryDiagnosticsRegistry } from "@/lib/memoryDiagnostics.js";

export interface TokenizedCode {
  tokens: ThemedToken[][];
  fg: string;
  bg: string;
}

export function shouldUseSyntaxHighlighting(language: string): boolean {
  return resolveDocumentLanguage(language) !== "text";
}

const highlighterCache = new Map<string, ReturnType<typeof createHighlighter>>();
// 长时间浏览不同 diff 时，按最近使用顺序保留有限条目；正文字符预算限制大 diff 的留存。
const MAX_TOKEN_CACHE_ENTRIES = 64;
const MAX_TOKEN_CACHE_CHARS = 512 * 1024;
// 缓存键只覆盖语言/主题/长度/首尾片段，可能碰撞；条目另存完整正文，
// 命中时逐字核对，不能把可碰撞的键或 hash 单独当成内容相同的证据。
const tokensCache = new Map<string, { code: string; tokenized: TokenizedCode }>();
let tokenCacheChars = 0;

function cacheCodeTokens(key: string, code: string, tokenized: TokenizedCode): void {
  if (code.length > MAX_TOKEN_CACHE_CHARS) return;
  const previous = tokensCache.get(key);
  if (previous) {
    tokenCacheChars -= previous.code.length;
    tokensCache.delete(key);
  }
  tokensCache.set(key, { code, tokenized });
  tokenCacheChars += code.length;
  for (const [oldestKey, oldest] of tokensCache) {
    if (tokensCache.size <= MAX_TOKEN_CACHE_ENTRIES && tokenCacheChars <= MAX_TOKEN_CACHE_CHARS) {
      break;
    }
    tokensCache.delete(oldestKey);
    tokenCacheChars -= oldest.code.length;
  }
}

const subscribers = new Map<string, Set<(result: TokenizedCode) => void>>();
uiMemoryDiagnosticsRegistry.register("shiki", () => ({
  tokensCache: tokensCache.size,
  highlighters: highlighterCache.size,
}));

const getResolvedCodeTheme = (theme?: BundledTheme): DocumentTheme =>
  resolveDocumentTheme(
    theme,
    typeof document !== "undefined" && document.documentElement.classList.contains("dark")
      ? "dark"
      : "light",
  );

const getCodeTokensCacheKey = (code: string, language: DocumentLanguage, theme: DocumentTheme) => {
  const start = code.slice(0, 100);
  const end = code.length > 100 ? code.slice(-100) : "";
  return `${theme}:${language}:${code.length}:${start}:${end}`;
};
const getHighlighter = (
  language: DocumentLanguage,
  theme: DocumentTheme,
): ReturnType<typeof createHighlighter> => {
  const cacheKey = `${theme}:${language}`;
  const cached = highlighterCache.get(cacheKey);
  if (cached) {
    return cached;
  }

  const highlighterPromise = createHighlighter({
    langs: [language],
    themes: [theme],
  });

  highlighterCache.set(cacheKey, highlighterPromise);
  // WASM 初始化拒绝后若继续保留同一个已拒绝的 Promise，该语言/主题将永久无法高亮。
  // 只摘除自己这一枚：并发重试写入的新 Promise 不能被旧失败误删；不新增定时重试。
  void highlighterPromise.catch(() => {
    if (highlighterCache.get(cacheKey) === highlighterPromise) {
      highlighterCache.delete(cacheKey);
    }
  });
  return highlighterPromise;
};

export const createRawCodeTokens = (code: string): TokenizedCode => ({
  bg: "transparent",
  fg: "inherit",
  tokens: code.split("\n").map((line) =>
    line === ""
      ? []
      : [
          {
            color: "inherit",
            content: line,
          } as ThemedToken,
        ],
  ),
});

// 带缓存的异步高亮入口；React 组件只应在 effect 中调用。
export const highlightCode = (
  code: string,
  language: string,
  theme?: BundledTheme,
  // oxlint-disable-next-line eslint-plugin-promise(prefer-await-to-callbacks)
  callback?: (result: TokenizedCode) => void,
): TokenizedCode | null => {
  const resolvedLanguage = resolveDocumentLanguage(language);
  if (resolvedLanguage === "text") {
    // 文本/日志代码块没有语法高亮收益，却会在聊天流式渲染和历史恢复时进入
    // Shiki 的异步状态机。之前修掉了 render 阶段 setState，但这条纯文本路径仍可能把
    // CodeViewer 拖进 React #185；这里直接返回 raw tokens，避免启动高亮副作用。
    return createRawCodeTokens(code);
  }

  const resolvedTheme = getResolvedCodeTheme(theme);
  const tokensCacheKey = getCodeTokensCacheKey(code, resolvedLanguage, resolvedTheme);
  const cached = tokensCache.get(tokensCacheKey);
  if (cached && cached.code === code) {
    tokensCache.delete(tokensCacheKey);
    tokensCache.set(tokensCacheKey, cached);
    // 缓存命中时也需要通知 effect，但不能同步触发 setState。
    // 历史消息恢复时大量代码块会在同一次提交后挂载；同步 callback 会把 cache-hit 变成嵌套更新，
    // 和 Streamdown 的重渲染叠在一起时容易触发 React #185。推迟到微任务后再交给幂等 setter。
    if (callback) {
      queueMicrotask(() => callback(cached.tokenized));
    }
    return cached.tokenized;
  }

  // 订阅按完整正文区分：首尾和长度相同但中间不同的流式代码不能收到对方 token。
  const subscriberKey = `${tokensCacheKey}:${code}`;
  if (callback) {
    if (!subscribers.has(subscriberKey)) {
      subscribers.set(subscriberKey, new Set());
    }
    subscribers.get(subscriberKey)?.add(callback);
  }

  getHighlighter(resolvedLanguage, resolvedTheme)
    // oxlint-disable-next-line eslint-plugin-promise(prefer-await-to-then)
    .then((highlighter) => {
      const availableLangs = highlighter.getLoadedLanguages();
      const langToUse = availableLangs.includes(resolvedLanguage) ? resolvedLanguage : "text";

      const result = highlighter.codeToTokens(code, {
        lang: langToUse,
        theme: resolvedTheme,
      });

      const tokenized: TokenizedCode = {
        bg: "transparent",
        fg: result.fg ?? "inherit",
        tokens: result.tokens,
      };

      cacheCodeTokens(tokensCacheKey, code, tokenized);

      const subs = subscribers.get(subscriberKey);
      if (subs) {
        for (const sub of subs) {
          sub(tokenized);
        }
      }
      subscribers.delete(subscriberKey);
    })
    // oxlint-disable-next-line eslint-plugin-promise(prefer-await-to-then), eslint-plugin-promise(prefer-await-to-callbacks)
    .catch((error) => {
      // Shiki 加载或 tokenize 失败，组件会停留在无高亮的 rawTokens 状态。
      logger.error(
        `[ShikiHighlighter] 代码高亮失败: language=${resolvedLanguage}, theme=${resolvedTheme}`,
        error,
      );
      subscribers.delete(subscriberKey);
    });

  return null;
};
