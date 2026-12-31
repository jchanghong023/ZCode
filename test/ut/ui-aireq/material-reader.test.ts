import { describe, expect, it } from "bun:test";
import {
  readSrDependencies,
  type AIReqDocumentSnapshot,
  type AIReqMaterialView,
} from "../../../packages/services/src/aireq/index.js";
import {
  readMaterialDependencies,
  readMaterialSelection,
} from "../../../packages/ui/src/aireq/proposals/material-reader.js";

const projectId = "project-a";
const irId = "ir-a";
const irRoot = `docs/areq/${irId}`;
const documentPath = `${irRoot}/requirements.md`;
const dependencyPath = `${irRoot}/sr-dependencies.json`;
const sr = {
  id: "SR-001",
  title: "导出记录",
  documentPath: `${irRoot}/SR-001/spec.md`,
  projectId,
  irId,
};
const group = { id: irId, projectId, documentPath, documentHistory: [] };
function file(path: string, content: string, hash: string): AIReqMaterialView {
  return {
    projectId,
    irId,
    path,
    content,
    sha256: hash,
    size: new TextEncoder().encode(content).length,
    valid: true,
    kind: "ir",
  };
}
function snapshot(
  materials: AIReqMaterialView[],
  srs: AIReqDocumentSnapshot["srs"],
): AIReqDocumentSnapshot {
  return {
    number: 1,
    confirmation: { employeeId: "s00000003", confirmedAt: "2026-11-17T00:00:00Z" },
    materials,
    srs,
  };
}

const firstIr = file(documentPath, "# 业务需求\n\n现有业务正文", "ir-before");
const currentIr = file(documentPath, "# 修订业务需求\n\n修订正文", "ir-after");
const firstSr = file(sr.documentPath, "# 导出规格\n\n现有规格", "sr-before");
const currentSr = file(sr.documentPath, "# 修订导出规格\n\n修订正文", "sr-after");

describe("material reader", () => {
  it("defaults to the latest material and keeps the user's file choice across updates", () => {
    const choice = { path: sr.documentPath };
    const target = { ...group, documentHistory: [snapshot([firstIr, firstSr], [sr])] };
    expect(readMaterialSelection(target, [currentIr, currentSr], [sr], {}).material).toBe(
      currentIr,
    );
    expect(readMaterialSelection(target, [firstIr, firstSr], [sr], choice).material).toBe(firstSr);
    expect(readMaterialSelection(target, [currentIr, currentSr], [sr], choice).material).toBe(
      currentSr,
    );
    expect(readMaterialSelection(target, [currentIr], [], choice).material).toBe(currentIr);
  });

  it("opens technical design in the solution workspace and preserves explicit file choices", () => {
    const design = {
      ...file(`${irRoot}/${sr.id}/design.md`, "# 技术方案", "design"),
      srId: sr.id,
    };
    const otherDesign = {
      ...file(`${irRoot}/SR-002/design.md`, "# 其他技术方案", "other-design"),
      srId: "SR-002",
    };
    const srFile = { ...firstSr, srId: sr.id };
    const list = [srFile, firstIr, otherDesign, design];
    const options = { srId: sr.id, preferDesign: true };
    expect(
      readMaterialSelection(group, list, [sr], { ...options, path: documentPath }).material,
    ).toBe(firstIr);
    expect(readMaterialSelection(group, list, [sr], options).material).toBe(design);
    const tasks = { ...file(`${irRoot}/${sr.id}/tasks.md`, "# 开发任务", "tasks"), srId: sr.id };
    const partial = [otherDesign, firstIr, tasks];
    expect(readMaterialSelection(group, partial, [sr], options).material).toBe(tasks);
    expect(readMaterialSelection(group, partial, [sr], { srId: sr.id }).material).toBe(tasks);
    expect(
      readMaterialSelection(group, [firstIr, srFile], [sr], { preferDesign: true }).material,
    ).toBe(srFile);
    expect(readMaterialSelection(group, [firstIr], [], { preferDesign: true }).material).toBe(
      firstIr,
    );
    expect(readMaterialSelection(group, list, [sr], {}).material).toBe(firstIr);
  });

  it("keeps the historical version's files, confirmation and original SR names and dependencies", () => {
    const prerequisite = { ...sr, id: "SR-002", title: "历史前置校验" };
    const raw = JSON.stringify({ [sr.id]: [prerequisite.id], [prerequisite.id]: [] });
    const history = snapshot(
      [firstIr, file(dependencyPath, raw, "dependency-before")],
      [sr, prerequisite],
    );
    const activeRows = [{ ...sr, title: "现行导出名称" }];
    const currentFiles = [
      currentIr,
      currentSr,
      file(dependencyPath, '{"SR-001":[]}', "dependency-after"),
    ];
    const target = { ...group, documentHistory: [history] };
    const display = readMaterialSelection(target, currentFiles, activeRows, {
      version: 1,
      path: dependencyPath,
    });
    expect(display.historical?.confirmation).toEqual(history.confirmation);
    expect(display.materials).toEqual(history.materials);
    expect(readMaterialDependencies(display.material!, display.rows)).toEqual({
      rows: [
        { srId: sr.id, title: sr.title, prerequisites: [prerequisite.id] },
        { srId: prerequisite.id, title: prerequisite.title, prerequisites: [] },
      ],
    });
    expect(
      readMaterialSelection(target, currentFiles, activeRows, { version: 3 }).material,
    ).toBeUndefined();
  });

  it("excludes material from another project or requirement even if paths match", () => {
    const others = [
      { ...currentIr, projectId: "project-b", content: "其他项目" },
      { ...currentSr, irId: "ir-b", content: "其他需求" },
    ];
    const display = readMaterialSelection(group, [...others, currentIr], [sr], {
      path: currentSr.path,
    });
    expect(display.materials).toEqual([currentIr]);
    expect(display.material).toEqual(currentIr);
  });

  it("shows the dependency file's raw bytes when the historical SR has no name", () => {
    const raw = ` {"${sr.id}":[]}\n`;
    const material = file(dependencyPath, raw, "old-dependency");
    expect(readMaterialDependencies(material, [{ ...sr, title: "" }])).toEqual({
      raw,
      issue: expect.stringContaining("节点名称"),
    });
  });
});

describe("SR dependency files", () => {
  const target = { id: irId, srIds: ["SR-001", "SR-002", "SR-003"] };
  const document = { "SR-001": [], "SR-002": ["SR-001"], "SR-003": ["SR-002"] };
  const parse = (contents: unknown) =>
    readSrDependencies(
      target,
      file(dependencyPath, JSON.stringify(contents), "dependency-content"),
    );

  it("returns direct prerequisites without adding transitive dependencies", () => {
    expect(parse(document)).toEqual({ document });
  });

  it("rejects a cycle or self-dependency in the current IR", () => {
    expect(parse({ ...document, "SR-001": ["SR-003"] })).toMatchObject({
      issue: expect.stringContaining("循环"),
    });
    expect(parse({ ...document, "SR-002": ["SR-002"] })).toMatchObject({
      issue: expect.stringContaining("自依赖"),
    });
  });

  it("rejects a prerequisite not registered under the current IR", () => {
    const foreign = "SR-004";
    expect(
      readSrDependencies(
        { id: "ir-b", srIds: [foreign] },
        {
          ...file(`docs/areq/ir-b/sr-dependencies.json`, '{"SR-004":[]}', "foreign"),
          irId: "ir-b",
        },
      ),
    ).toEqual({ document: { [foreign]: [] } });
    expect(parse({ ...document, "SR-003": [foreign] })).toMatchObject({
      issue: expect.stringContaining("不属于本 IR"),
    });
  });
});
