import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { aireqMaterialPath, type AIReqMaterialView } from "@zcode/services/aireq";
import { afterAll, afterEach, beforeAll, expect, it } from "bun:test";
import {
  changedMaterials,
  readManagedMaterialDigests,
  restoreMaterial,
} from "../../../packages/server/src/aireq/document-restore.js";
import {
  createHarness,
  DEV,
  IR,
  PROJECT,
  REQUIREMENTS_PATH,
  requirementGroup,
  sha256,
  type Harness,
} from "../server-workflow/harness.js";

const deps = aireqMaterialPath(IR, "sr-dependencies.json");
const spec = aireqMaterialPath(IR, "spec.md", "SR1");
const newDesign = aireqMaterialPath(IR, "design.md", "SR2");
const irRoot = dirname(REQUIREMENTS_PATH);
const baselineId = crypto.randomUUID();
let harness: Harness;

beforeAll(async () => {
  harness = await createHarness({ zone: "red" });
});

afterEach(async () => {
  await rm(join(harness.workspace, irRoot), { recursive: true, force: true });
});

afterAll(async () => {
  await harness.cleanup();
});

async function write(path: string, content: string | Uint8Array) {
  await mkdir(dirname(join(harness.workspace, path)), { recursive: true });
  await writeFile(join(harness.workspace, path), content);
}

const digest = (path: string, content: string) => ({
  path,
  sha256: sha256(content),
  size: Buffer.byteLength(content),
});

function version(materials: AIReqMaterialView[]) {
  return {
    number: 1,
    confirmation: { employeeId: DEV.employeeId, confirmedAt: "2099-01-01T00:00:00Z" },
    materials,
    srs: [],
  };
}

function material(
  path: string,
  kind: AIReqMaterialView["kind"],
  content: string,
): AIReqMaterialView {
  return { ...digest(path, content), projectId: PROJECT, irId: IR, kind, content, valid: true };
}

it("ignores files unchanged this turn, files already at a confirmed digest, and new unconfirmed files", async () => {
  const group = requirementGroup({
    documentHistory: [
      version([
        material(deps, "solution", "[]\n"),
        material(spec, "sr", "# Confirmed specification\n"),
      ]),
    ],
  });
  await write(REQUIREMENTS_PATH, "# Yellow-zone source\n");
  await write(deps, '["before"]\n');
  await write(spec, "# Another draft\n");
  const before = readManagedMaterialDigests(group, "solution");
  expect(before).toEqual([digest(deps, '["before"]\n'), digest(spec, "# Another draft\n")]);

  await write(REQUIREMENTS_PATH, "# Updated yellow-zone source\n");
  await write(spec, "# Confirmed specification\n");
  await write(newDesign, "# Unconfirmed design\n");
  expect(changedMaterials(group, "solution", before ?? [])).toEqual([]);

  await write(deps, '["changed this turn"]\n');
  expect(changedMaterials(group, "solution", before ?? [])).toEqual([
    digest(deps, '["changed this turn"]\n'),
  ]);
  expect(changedMaterials(requirementGroup(), "solution", before ?? [])).toBeUndefined();
});

it("does not capture a partial baseline when a managed file or the IR directory is unreadable", async () => {
  const group = requirementGroup({
    documentHistory: [version([material(deps, "solution", "[]\n")])],
  });
  await write(deps, '["before"]\n');
  const before = [digest(deps, '["before"]\n')];
  await write(deps, '["after"]\n');
  await write(spec, Uint8Array.of(0xff, 0xfe));
  expect(changedMaterials(group, "solution", before)).toBeUndefined();

  await rm(join(harness.workspace, irRoot), { recursive: true });
  await write(irRoot, "occupied directory path");
  expect(readManagedMaterialDigests(group, "solution")).toBeUndefined();
  expect(() =>
    restoreMaterial(group, {
      baselineId,
      projectId: PROJECT,
      irId: IR,
      version: 1,
      path: deps,
      expected: sha256('["after"]\n'),
      operationId: "occupied",
    }),
  ).toThrow("不可访问或不是普通目录");
});

it("rejects unmanaged or foreign-zone targets and missing or unreadable historical bytes without consuming the baseline", async () => {
  const current = '["draft"]\n';
  const expected = sha256(current);
  await write(deps, current);
  await write(REQUIREMENTS_PATH, "# Imported requirement\n");
  await write(spec, Uint8Array.of(0xff));
  const historical = version([]);
  const group = requirementGroup({ documentHistory: [historical] });
  const baseline = {
    baselineId,
    sessionId: group.sessions.find((ref) => ref.phase === "solution")!.sessionId,
    capturedAt: "2099-01-02T00:00:00Z",
    files: [digest(deps, current)],
  };
  group.documentRestore = structuredClone(baseline);
  const input = {
    baselineId,
    projectId: PROJECT,
    irId: IR,
    version: 1,
    path: deps,
    expected,
    operationId: "restore",
  };

  for (const path of [REQUIREMENTS_PATH, spec, aireqMaterialPath(IR, "personal.md")]) {
    expect(() => restoreMaterial(group, { ...input, path })).toThrow("恢复目标不是本区负责的材料");
  }
  expect(() => restoreMaterial(group, { ...input, projectId: "missing-project" })).toThrow(
    "需求文档目录不可访问",
  );
  expect(() => restoreMaterial(group, input)).toThrow("所选历史版本没有该文件的可读正文");
  const old = material(deps, "solution", "[]\n");
  historical.materials = [{ ...old, valid: false }];
  expect(() => restoreMaterial(group, input)).toThrow("所选历史版本没有该文件的可读正文");
  historical.materials = [{ ...old, content: undefined }];
  expect(() => restoreMaterial(group, input)).toThrow("所选历史版本没有该文件的可读正文");
  expect(await readFile(join(harness.workspace, deps), "utf8")).toBe(current);
  expect(group.documentRestore).toEqual(baseline);
});

it("restores one baseline file at a time, without consuming another file or changing the confirmed history", async () => {
  const current = '["draft"]\n';
  const confirmed = "[]\n";
  const currentSpec = "# Draft\n";
  const confirmedSpec = "# Confirmed\n";
  await write(deps, current);
  await write(spec, currentSpec);
  const group = requirementGroup({
    documentHistory: [
      version([material(deps, "solution", confirmed), material(spec, "sr", confirmedSpec)]),
    ],
  });
  const history = structuredClone(group.documentHistory);
  const sessionId = group.sessions.find((ref) => ref.phase === "solution")!.sessionId;
  const files = [digest(deps, current), digest(spec, currentSpec)];
  group.documentRestore = {
    baselineId,
    sessionId: "different-session",
    directory: harness.workspace,
    directoryRevision: 1,
    capturedAt: "2099-01-02T00:00:00Z",
    files,
  };
  const input = {
    baselineId,
    projectId: PROJECT,
    irId: IR,
    version: 1,
    path: deps,
    expected: sha256(current),
    operationId: "restore-deps",
  };
  expect(() => restoreMaterial(group, input)).toThrow("没有本轮写入基线");
  group.documentRestore.sessionId = sessionId;
  restoreMaterial(group, input);
  expect(await readFile(join(harness.workspace, deps), "utf8")).toBe(confirmed);
  expect(await readFile(join(harness.workspace, spec), "utf8")).toBe(currentSpec);
  expect(group.documentRestore?.files).toEqual([digest(spec, currentSpec)]);
  expect(() => restoreMaterial(group, input)).toThrow("恢复基线已变化");

  restoreMaterial(group, {
    ...input,
    path: spec,
    expected: sha256(currentSpec),
    operationId: "restore-spec",
  });
  expect(await readFile(join(harness.workspace, spec), "utf8")).toBe(confirmedSpec);
  expect(group.documentRestore).toBeUndefined();
  expect(group.documentHistory).toEqual(history);
});
