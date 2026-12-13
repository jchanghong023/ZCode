import { readdir } from "node:fs/promises";
import { relative, resolve, sep } from "node:path";
import type { WebWorkspaceFileEntry } from "@zcode/services";

// 子目录在扫描中消失、被替换或不可读时的 errno；这类子树可以跳过，其他 I/O 异常必须上抛。
const UNAVAILABLE_SUBTREE_CODES = new Set(["ENOENT", "EACCES", "EPERM", "ENOTDIR", "ELOOP"]);

// 个人 Chat 的文件候选默认跳过版本控制、依赖和缓存目录，避免海量无关文件占满结果。
// 只按精确目录名跳过：`.github` 这类普通隐藏目录、`node_modules_backup` 这类相似目录
// 以及恰好同名的普通文件仍需参与搜索。
const SKIPPED_DIRECTORY_NAMES = new Set([".git", "node_modules", ".cache", "__pycache__"]);

function isSkippedDirectoryName(name: string): boolean {
  return SKIPPED_DIRECTORY_NAMES.has(name);
}

export function isUnavailableSubtreeError(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  return typeof code === "string" && UNAVAILABLE_SUBTREE_CODES.has(code);
}

/**
 * 在 directory 下按相对路径子串匹配文件，只投影 `/` 分隔的相对路径，结果受 limit 约束。
 * 版本控制、依赖和缓存目录（见 SKIPPED_DIRECTORY_NAMES）不参与递归，其余目录照常检索；
 * 子目录在扫描中消失或不可读时跳过该子树，此前这类错误会中断整次提及搜索。
 * 根目录读取失败或其他异常仍然向上抛出，不伪装成空结果。
 */
export async function searchChatWorkspaceFiles(
  directory: string,
  query: string,
  limit: number,
): Promise<WebWorkspaceFileEntry[]> {
  const needle = query.trim().toLowerCase();
  const results: WebWorkspaceFileEntry[] = [];
  if (limit <= 0) return results;

  async function visit(folder: string, isRoot: boolean): Promise<void> {
    let entries;
    try {
      entries = await readdir(folder, { withFileTypes: true });
    } catch (error) {
      if (isRoot || !isUnavailableSubtreeError(error)) throw error;
      return;
    }
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (isSkippedDirectoryName(entry.name)) continue;
        await visit(resolve(folder, entry.name), false);
      } else if (entry.isFile()) {
        const file = resolve(folder, entry.name);
        const relativePath = relative(directory, file).split(sep).join("/");
        if (relativePath.toLowerCase().includes(needle))
          results.push({ path: relativePath, relativePath });
      }
      if (results.length >= limit) return;
    }
  }

  await visit(directory, true);
  return results;
}
