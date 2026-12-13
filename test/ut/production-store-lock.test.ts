import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { ProductionStore } from "../../packages/server/src/aireq/production-store.js";

it("reports which data directory a running instance is occupying", () => {
  const root = mkdtempSync(join(tmpdir(), "aireq-data-lock-"));
  const exchange = join(root, "outbox");
  try {
    const running = new ProductionStore("yellow", root, exchange);
    try {
      expect(() => new ProductionStore("yellow", root, exchange).db.close()).toThrow(
        `数据目录正在被占用：${root}。请停止占用它的实例，或用 ZCODE_DATA_DIR 指定其他目录。`,
      );
    } finally {
      running.db.close();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
