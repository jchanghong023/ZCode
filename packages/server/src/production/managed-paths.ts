import { join } from "node:path";
import { configError, isWithin } from "./product-config.js";

// 配置与维护共用同一份持久数据清单，避免工作目录被当作可替换、可清理的产品数据。
export const zoneFiles = [
  "aireq.sqlite", "aireq.sqlite-journal", "clouddragon.sqlite", "clouddragon.sqlite-journal",
  "aireq-transfer-accepted.json", "aireq-transfer-pending.json",
] as const;
export const zoneDirectories = [
  "files", "published-files", "discussion", "omp-sessions", "projects", "skills", "handoff-outgoing",
] as const;

export function overlaps(a: string, b: string) {
  return isWithin(a, b) || isWithin(b, a);
}

export function checkOwnership(
  productRoot: string, zone: "yellow" | "red", configPath: string, workspace: string, exchange: string,
) {
  const root = join(productRoot, zone);
  function protect(path: string, label: string) {
    if (overlaps(workspace, path)) configError(configPath, `workspace 工作目录与${label}重叠：${path}`);
    if (overlaps(exchange, path)) configError(configPath, `exchange 与${label}重叠：${path}`);
  }
  protect(join(productRoot, zone === "yellow" ? "red" : "yellow"), "另一区数据目录");
  protect(join(productRoot, "backups"), "已有备份目录");
  protect(join(productRoot, "diagnostics"), "诊断目录");
  protect(join(productRoot, ".zcode-runtime"), "开发沙箱");
  protect(join(root, "logs"), "日志目录");
  protect(join(root, "cache"), "缓存目录");
  protect(configPath, "配置文件");
  for (const name of zoneFiles) protect(join(root, name), "其他产品数据路径");
  for (const name of zoneDirectories) protect(join(root, name), "其他产品数据路径");
  for (const name of ["aireq.sqlite", "clouddragon.sqlite"]) {
    protect(join(root, `${name}-wal`), "数据库日志");
    protect(join(root, `${name}-shm`), "数据库共享内存");
  }
  if (overlaps(workspace, exchange)) configError(configPath, `workspace 工作目录与交接交换目录重叠：${exchange}`);
}
