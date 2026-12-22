import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "bun:test";
import { aireqIrRoot, aireqMaterialPath } from "@zcode/services/aireq";
import {
  inspectProjectDocumentDirectory,
  prepareNativeIrDirectory,
  projectDocumentDirectory,
  readProjectDocuments,
} from "../../../packages/server/src/aireq/project-files.js";

// Windows 和 root 无法靠 chmod 稳定拒绝列目录。只让指定目录的枚举失败，文件读写仍走磁盘。
let unreadable: string | undefined;
vi.mock("node:fs", async (importOriginal) => {
  const fs: typeof import("node:fs") = await importOriginal();
  return {
    ...fs,
    readdirSync(...args: Parameters<typeof fs.readdirSync>) {
      if (args[0] === unreadable)
        throw Object.assign(new Error("Permission denied"), { code: "EACCES" });
      return fs.readdirSync(...args);
    },
  };
});

const roots: string[] = [];
afterEach(() => {
  unreadable = undefined;
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
function fixture() {
  const root = mkdtempSync(join(tmpdir(), "aireq-materials-"));
  roots.push(root);
  const documents = join(root, "docs", "areq");
  mkdirSync(documents, { recursive: true });
  return { root, documents };
}

describe("单份材料读取失败", () => {
  it("坏 UTF-8 正文按路径报错且同批 SR 材料仍可读", () => {
    const { documents } = fixture();
    const irId = "IR-UTF8";
    const srId = "SR-001";
    const irRoot = join(documents, irId);
    mkdirSync(join(irRoot, srId), { recursive: true });
    writeFileSync(join(irRoot, "requirements.md"), Buffer.from([0xff, 0xfe, 0xfd, 0x80]));
    writeFileSync(join(irRoot, srId, "spec.md"), "# 规格\n\n正文\n");

    const snapshot = readProjectDocuments(documents, "project-a", irId, "red");
    const ir = snapshot.materials.find(
      ({ path }) => path === aireqMaterialPath(irId, "requirements.md"),
    );
    expect(ir).toMatchObject({ valid: false });
    expect(ir?.error).toContain("UTF-8");
    expect(ir?.content).toBeUndefined();
    const spec = snapshot.materials.find(
      ({ path }) => path === aireqMaterialPath(irId, "spec.md", srId),
    );
    expect(spec).toMatchObject({ valid: true, content: "# 规格\n\n正文\n" });
    expect(snapshot.srs.map(({ id }) => id)).toContain(srId);
  });

  it("非普通文件按路径报错且同批 SR 材料仍可读", () => {
    const { documents } = fixture();
    const irId = "IR-DIR";
    const srId = "SR-001";
    const irRoot = join(documents, irId);
    mkdirSync(join(irRoot, "requirements.md"), { recursive: true });
    mkdirSync(join(irRoot, srId), { recursive: true });
    writeFileSync(join(irRoot, srId, "design.md"), "# 设计\n");

    const snapshot = readProjectDocuments(documents, "project-a", irId, "red");
    const ir = snapshot.materials.find(
      ({ path }) => path === aireqMaterialPath(irId, "requirements.md"),
    );
    expect(ir).toMatchObject({ valid: false });
    expect(ir?.error).toContain("不是普通文件");
    const design = snapshot.materials.find(
      ({ path }) => path === aireqMaterialPath(irId, "design.md", srId),
    );
    expect(design).toMatchObject({ valid: true, content: "# 设计\n" });
  });
});

describe("材料目录读取故障", () => {
  it("工作目录消失、改指或材料根目录被占用时报告路径，严格入口仍拒绝", () => {
    const { root, documents } = fixture();
    const other = fixture();
    const missing = join(root, "not-found");
    for (const [workDirectory, reason] of [
      [missing, "不可访问"],
      [other.root, "已变化"],
    ] as const) {
      expect(inspectProjectDocumentDirectory(root, workDirectory)).toEqual({
        issue: expect.objectContaining({
          path: "docs/areq",
          reason: expect.stringContaining(reason),
        }),
      });
      expect(() => projectDocumentDirectory(root, workDirectory)).toThrow(reason);
    }

    rmSync(documents, { recursive: true });
    writeFileSync(documents, "not a directory");
    expect(inspectProjectDocumentDirectory(root)).toEqual({
      issue: expect.objectContaining({
        path: "docs/areq",
        reason: expect.stringContaining("普通目录"),
      }),
    });
    expect(() => projectDocumentDirectory(root)).toThrow("docs/areq");
    expect(inspectProjectDocumentDirectory(other.root)).toEqual({ path: other.documents });
  });

  it("IR 目录被占用与真正缺失分开报告，且相邻 IR 仍可读取", () => {
    const { documents } = fixture();
    const blocked = "IR-BLOCKED";
    const healthy = "IR-HEALTHY";
    writeFileSync(join(documents, blocked), "not a directory");
    mkdirSync(join(documents, healthy));
    writeFileSync(join(documents, healthy, "requirements.md"), "# 健康正文");

    const failure = readProjectDocuments(documents, "project-a", blocked, "yellow");
    expect(failure.materials).toEqual([]);
    expect(failure.directoryIssues).toEqual([
      expect.objectContaining({
        path: aireqIrRoot(blocked),
        reason: expect.stringContaining("普通目录"),
      }),
    ]);
    expect(() => prepareNativeIrDirectory(documents, blocked)).toThrow("目录已被占用");
    const missing = readProjectDocuments(documents, "project-a", "IR-MISSING", "yellow");
    expect(missing).toEqual({ materials: [], srs: [], directoryIssues: [] });
    expect(readProjectDocuments(documents, "project-a", healthy, "yellow").materials).toEqual([
      expect.objectContaining({ content: "# 健康正文", valid: true }),
    ]);
  });

  it("红区无法枚举 IR 时仍取得已读的正文与依赖文件", () => {
    const { documents } = fixture();
    const irId = "IR-NO-LIST";
    const path = join(documents, irId);
    mkdirSync(path);
    writeFileSync(join(path, "requirements.md"), "# 需求");
    writeFileSync(join(path, "sr-dependencies.json"), "{}");
    unreadable = path;
    const red = readProjectDocuments(documents, "project-a", irId, "red");
    expect(red.directoryIssues).toEqual([
      expect.objectContaining({ path: aireqIrRoot(irId), reason: expect.stringContaining("枚举") }),
    ]);
    expect(red.materials.map(({ content, valid }) => [content, valid])).toEqual([
      ["# 需求", true],
      ["{}", true],
    ]);
    const yellow = readProjectDocuments(documents, "project-a", irId, "yellow");
    expect(yellow.directoryIssues).toEqual([]);
    expect(yellow.materials[0]).toMatchObject({ content: "# 需求", valid: true });
  });

  it("单个红区 SR 无法枚举时继续读取同 IR 的其他 SR", () => {
    const { documents } = fixture();
    const irId = "IR-SR-LIST";
    const blocked = "SR-A";
    const healthy = "SR-B";
    const path = join(documents, irId, blocked);
    mkdirSync(path, { recursive: true });
    mkdirSync(join(documents, irId, healthy));
    writeFileSync(join(documents, irId, healthy, "spec.md"), "# 有效规格");
    unreadable = path;
    const snapshot = readProjectDocuments(documents, "project-a", irId, "red");
    expect(snapshot.directoryIssues).toEqual([
      expect.objectContaining({ path: `${aireqIrRoot(irId)}/${blocked}`, srId: blocked }),
    ]);
    expect(snapshot.srs.map(({ id }) => id)).toEqual([healthy]);
    expect(snapshot.materials).toEqual([
      expect.objectContaining({
        path: aireqMaterialPath(irId, "spec.md", healthy),
        content: "# 有效规格",
      }),
    ]);
  });
});
