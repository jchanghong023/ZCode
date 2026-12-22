import { describe, expect, it } from "bun:test";
import type { AIReqMaterialView } from "../../../packages/services/src/aireq/index.js";
import {
  readMaterialDependencies,
  readMaterialSelection,
} from "../../../packages/ui/src/aireq/proposals/material-reader.js";

const projectId = "project-a";
const irId = "IR001";
const root = `docs/areq/${irId}`;
const documentPath = `${root}/requirements.md`;
const group = { id: irId, projectId, documentPath, documentHistory: [] };

function file(
  path: string,
  content: string,
  extra: Partial<AIReqMaterialView> = {},
): AIReqMaterialView {
  return {
    projectId,
    irId,
    path,
    kind: path.endsWith("requirements.md") ? "ir" : "sr",
    valid: true,
    content,
    sha256: path,
    size: content.length,
    ...extra,
  };
}

const irFile = file(documentPath, "# 需求");
const srRow = {
  id: "SR-001",
  title: "导出",
  documentPath: `${root}/SR-001/spec.md`,
  projectId,
  irId,
};
const srFile = file(srRow.documentPath, "# 规格", { srId: "SR-001" });
const designFile = file(`${root}/SR-002/design.md`, "# 方案", { srId: "SR-002", kind: "solution" });

describe("readMaterialSelection fallbacks", () => {
  it("unknown historical version yields no materials, rows, or selection", () => {
    const result = readMaterialSelection(group, [irFile, srFile], [srRow], { version: 9 });
    expect(result.historical).toBeUndefined();
    expect(result.materials).toEqual([]);
    expect(result.rows).toEqual([]);
    expect(result.selected).toBeUndefined();
    expect(result.material).toBeUndefined();
  });

  it("without preferDesign, the SR document beats the IR document; explicit path beats both", () => {
    const list = [irFile, srFile, designFile];
    expect(readMaterialSelection(group, list, [srRow], { srId: "SR-001" }).material).toBe(srFile);
    expect(
      readMaterialSelection(group, list, [srRow], { srId: "SR-001", path: designFile.path })
        .material,
    ).toBe(designFile);
    // unknown srId: falls back to IR document
    expect(readMaterialSelection(group, list, [srRow], { srId: "SR-404" }).material).toBe(irFile);
  });

  it("preferDesign falls back through any design, then any SR material, then the IR document", () => {
    // SR-001 document exists but has no design of its own -> its spec wins
    // over another SR's design (srDocument precedes the any-design fallback)
    expect(
      readMaterialSelection(group, [irFile, srFile, designFile], [srRow], {
        srId: "SR-001",
        preferDesign: true,
      }).material,
    ).toBe(srFile);
    // unknown SR: no own design and no document -> any design in the IR
    expect(
      readMaterialSelection(group, [irFile, srFile, designFile], [srRow], {
        srId: "SR-404",
        preferDesign: true,
      }).material,
    ).toBe(designFile);
    // no design at all -> SR document for the requested SR
    expect(
      readMaterialSelection(group, [irFile, srFile], [srRow], {
        srId: "SR-001",
        preferDesign: true,
      }).material,
    ).toBe(srFile);
    // requested SR has no file and no design -> first SR-tagged material
    expect(
      readMaterialSelection(group, [irFile, srFile], [srRow], {
        srId: "SR-404",
        preferDesign: true,
      }).material,
    ).toBe(srFile);
    // nothing SR-tagged -> IR document
    expect(
      readMaterialSelection(group, [irFile], [], { srId: "SR-404", preferDesign: true }).material,
    ).toBe(irFile);
  });

  it("falls back to first non-SR ir material when documentPath file is absent", () => {
    const otherIr = file(`${root}/extra.md`, "# 附录", { kind: "ir" });
    expect(readMaterialSelection(group, [srFile, otherIr], [srRow], {}).material).toBe(otherIr);
    expect(readMaterialSelection(group, [], [], {}).material).toBeUndefined();
  });

  it("historical rows/materials are scoped even when current lists are empty", () => {
    const historical = {
      number: 1,
      confirmation: { employeeId: "s00000001", confirmedAt: "2026-01-01" },
      materials: [irFile, { ...srFile, content: "# 历史规格" }],
      srs: [srRow],
    };
    const result = readMaterialSelection({ ...group, documentHistory: [historical] }, [], [], {
      version: 1,
      srId: "SR-001",
    });
    expect(result.material?.content).toBe("# 历史规格");
    expect(result.rows).toEqual([srRow]);
  });
});

describe("readMaterialDependencies error shapes", () => {
  const depPath = `${root}/sr-dependencies.json`;

  it("invalid JSON returns the raw content with an issue", () => {
    const material = file(depPath, "{oops");
    const result = readMaterialDependencies(material, [srRow]);
    expect(result).toMatchObject({ raw: "{oops" });
    if (!("issue" in result) || !result.issue) throw new Error("expected an issue result");
    expect(result.issue.length).toBeGreaterThan(0);
  });

  it("missing content returns empty raw with an issue", () => {
    const material = { ...file(depPath, ""), content: undefined };
    const result = readMaterialDependencies(material, [srRow]);
    expect(result).toMatchObject({ raw: "" });
    if (!("issue" in result) || !result.issue) throw new Error("expected an issue result");
    expect(result.issue.length).toBeGreaterThan(0);
  });

  it("whitespace-only SR title blocks the graph before parsing", () => {
    const material = file(depPath, '{"SR-001":[]}');
    expect(readMaterialDependencies(material, [{ ...srRow, title: "  " }])).toEqual({
      issue: "SR 清单缺少节点名称，无法绘制依赖图。",
      raw: '{"SR-001":[]}',
    });
  });

  it("valid empty dependency graph maps every row to no prerequisites", () => {
    const material = file(depPath, '{"SR-001":[],"SR-002":["SR-001"]}');
    const rows = [srRow, { ...srRow, id: "SR-002", title: "导入" }];
    expect(readMaterialDependencies(material, rows)).toEqual({
      rows: [
        { srId: "SR-001", title: "导出", prerequisites: [] },
        { srId: "SR-002", title: "导入", prerequisites: ["SR-001"] },
      ],
    });
  });
});
