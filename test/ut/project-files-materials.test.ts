import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { aireqMaterialPath } from "@zcode/services/aireq";
import { readProjectDocuments } from "../../packages/server/src/aireq/project-files.js";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
function fixture() {
  const root = mkdtempSync(join(tmpdir(), "aireq-materials-"));
  roots.push(root);
  const documents = join(root, "docs", "areq");
  mkdirSync(documents, { recursive: true });
  return { documents };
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
