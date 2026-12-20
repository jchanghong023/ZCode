import { readFile, stat } from "node:fs/promises";
import { extname, resolve } from "node:path";
import { promisify } from "node:util";
import { brotliCompress, constants as zlibConstants, gzip } from "node:zlib";
import type { Env, Hono } from "hono";
import { isInsideDirectory } from "./web-file-contract.js";

export interface StaticAssetOptions {
  /** 生产模式：托管 packages/web 构建产物并开启 SPA fallback。 */
  staticRoot?: string | ReadonlyMap<string, string>;
  spaFallback?: boolean;
}

function isServicePath(pathname: string): boolean {
  return (
    pathname === "/ws" ||
    pathname.startsWith("/ws/") ||
    pathname === "/api" ||
    pathname.startsWith("/api/")
  );
}

const staticMimeTypes: Record<string, string> = {
  ".css": "text/css; charset=utf-8",
  ".gif": "image/gif",
  ".html": "text/html; charset=utf-8",
  ".ico": "image/x-icon",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".txt": "text/plain; charset=utf-8",
  ".wasm": "application/wasm",
  ".webp": "image/webp",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
};

// 盘符路径（"Z:/x"、"Z:\x"、"Z:x"）在 Windows 的 path.resolve 下会被当作绝对/盘符相对
// 路径解析到另一块盘（含 subst 虚拟盘与映射的网络盘），一律拒绝，不做静态资源解析。
const DRIVE_QUALIFIED_PATH_PATTERN = /^[a-zA-Z]:/;

function isPathDriveQualified(pathname: string): boolean {
  return DRIVE_QUALIFIED_PATH_PATTERN.test(pathname);
}

async function resolveStaticFile(
  staticRoot: string | ReadonlyMap<string, string>,
  pathname: string,
  spaFallback: boolean,
): Promise<string | null> {
  if (isServicePath(pathname)) return null;

  const normalizedPathname = pathname === "/" ? "/index.html" : pathname;
  let relativePath: string;
  try {
    relativePath = decodeURIComponent(normalizedPathname).replace(/^\/+/, "");
  } catch (error) {
    // 畸形百分号或 UTF-8 转义不是服务异常，也不能误命中 SPA 首页。
    if (error instanceof URIError) return null;
    throw error;
  }
  // 旧个人入口不能被 SPA 回退或发布目录中的旧页面接管。
  if (relativePath === "chat" || relativePath.startsWith("chat/") ||
      isServicePath("/" + relativePath)) return null;
  // 发布目录可能残留开发产物；不能通过静态入口公开源码映射。
  if (relativePath.toLowerCase().endsWith(".map")) return null;
  // 盘符路径必须在 resolve 之前拦截（含 %3A 解码后的形式），否则 Windows 上会解析到
  // 静态根所在盘之外的路径；直接 404，也不进入 SPA fallback。
  if (isPathDriveQualified(relativePath)) {
    return null;
  }
  if (typeof staticRoot !== "string") {
    // 内嵌包只按 Web 清单查找，绝不把请求路径交给文件系统。
    if (relativePath.includes("\\") || relativePath.split("/").includes("..")) return null;
    const key = relativePath.replace(/\/+$/, "");
    if (staticRoot.has(key)) return key;
    const index = key + "/index.html";
    if (staticRoot.has(index)) return index;
    return spaFallback && staticRoot.has("index.html") ? "index.html" : null;
  }
  const root = resolve(staticRoot);
  let candidate = resolve(root, relativePath);
  if (!isInsideDirectory(root, candidate)) {
    return null;
  }

  try {
    const candidateStat = await stat(candidate);
    if (candidateStat.isDirectory()) {
      candidate = resolve(candidate, "index.html");
      if (!isInsideDirectory(root, candidate)) {
        return null;
      }
      const indexStat = await stat(candidate);
      return indexStat.isFile() ? candidate : null;
    }
    if (candidateStat.isFile()) {
      return candidate;
    }
  } catch {
    // 未命中静态文件时进入 SPA fallback。
  }
  if (!spaFallback) {
    return null;
  }
  try {
    const indexStat = await stat(resolve(root, "index.html"));
    return indexStat.isFile() ? resolve(root, "index.html") : null;
  } catch {
    return null;
  }
}

function staticContentType(filePath: string): string {
  return staticMimeTypes[extname(filePath).toLowerCase()] ?? "application/octet-stream";
}

const compressBrotli = promisify(brotliCompress);
const compressGzip = promisify(gzip);

function negotiateStaticEncoding(
  acceptEncoding: string | undefined,
): "br" | "gzip" | "identity" | null {
  const qualities = new Map<string, number>();
  for (const entry of acceptEncoding?.split(",") ?? []) {
    const match =
      /^\s*(br|gzip|identity|\*)\s*(?:;\s*q\s*=\s*(0(?:\.\d{0,3})?|1(?:\.0{0,3})?))?\s*$/i.exec(
        entry,
      );
    if (match) {
      qualities.set(match[1]!.toLowerCase(), match[2] === undefined ? 1 : Number(match[2]));
    }
  }

  // 原处理器始终返回原文；必须按权重协商，且显式 q=0 不能被通配符覆盖。
  let selected: "br" | "gzip" | "identity" | null = null;
  let bestQuality = 0;
  for (const encoding of ["br", "gzip"] as const) {
    const quality = qualities.get(encoding) ?? qualities.get("*") ?? 0;
    if (quality > bestQuality) {
      selected = encoding;
      bestQuality = quality;
    }
  }
  const identityQuality = qualities.get("identity");
  if (identityQuality !== undefined && identityQuality > bestQuality) {
    return "identity";
  }
  if (selected) {
    return selected;
  }
  return (identityQuality ?? (qualities.get("*") === 0 ? 0 : 1)) > 0 ? "identity" : null;
}

export function registerStaticAssets<E extends Env>(app: Hono<E>, options: StaticAssetOptions): void {
  const staticRoot =
    typeof options.staticRoot === "string" ? options.staticRoot.trim() : options.staticRoot;
  if (!staticRoot) return;

  app.get("*", async (c) => {
    const pathname = new URL(c.req.url).pathname;
    const filePath = await resolveStaticFile(staticRoot, pathname, options.spaFallback ?? true);
    if (!filePath) {
      return c.notFound();
    }
    c.header("Vary", "Accept-Encoding");
    const encoding = negotiateStaticEncoding(c.req.header("Accept-Encoding"));
    if (!encoding) {
      return c.text("Not Acceptable", 406);
    }
    c.header(
      "Cache-Control",
      filePath.endsWith("index.html")
        ? "no-cache"
        : /(?:^|[/\\])assets[/\\][^/\\]+-[A-Za-z0-9_-]{8,}\.[^/\\]+$/.test(filePath)
          ? "public, max-age=31536000, immutable"
          : "public, max-age=0, must-revalidate",
    );
    c.header("Content-Type", staticContentType(filePath));
    if (encoding !== "identity") {
      c.header("Content-Encoding", encoding);
    }
    if (c.req.method === "HEAD") {
      return c.body(null);
    }
    const content = await readFile(
      typeof staticRoot === "string" ? filePath : staticRoot.get(filePath)!,
    );
    const body =
      encoding === "br"
        ? await compressBrotli(content, {
            params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 4 },
          })
        : encoding === "gzip"
          ? await compressGzip(content)
          : content;
    return c.body(body);
  });
}
