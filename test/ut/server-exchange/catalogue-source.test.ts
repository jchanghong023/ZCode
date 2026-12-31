import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import type { AIReqMaterialView } from "@zcode/services/aireq";
import {
  cloudDragonProposalFields,
  type CloudDragonRequirement,
} from "../../../packages/server/src/aireq/clouddragon.js";
import {
  buildRequirementList,
  installCloudRequirement,
  mergeCatalogue,
  mergeRedSnapshot,
  mergeSourceRequirement,
  projectionForRed,
  type AIReqCatalogue,
} from "../../../packages/server/src/aireq/catalogue-source.js";
import { digestValue } from "../../../packages/server/src/aireq/content-digest.js";
import {
  ProductionStore,
  openProduction,
} from "../../../packages/server/src/aireq/production-store.js";
import { syncProjectNames } from "../../../packages/server/src/aireq/project-settings.js";
import type { TransferPackage } from "../../../packages/server/src/aireq/file-exchange.js";
import type {
  RequirementGroup,
  WorkflowState,
} from "../../../packages/server/src/aireq/workflow-state.js";

let root: string;
let store: ProductionStore;

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "aireq-catalogue-"));
  // 先以独立实例写入仓库设置，再打开单例生产库，验证投影能合并本地配置。
  const seed = new ProductionStore("yellow", join(root, "data"), join(root, "exchange"));
  seed.set("repositories", [
    [
      "p1",
      {
        revision: 3,
        repositoryUrl: "git@example.test:p1.git",
        defaultBranch: "develop",
        workDirectory: join(root, "work-p1"),
        storageDirectory: join(root, "storage-p1"),
      },
    ],
  ]);
  seed.db.close();
  store = openProduction("yellow", join(root, "data"), join(root, "exchange"));
});
afterAll(() => {
  try {
    store.db.close();
  } catch {
    // 单例无法在此文件中重启，关闭只为释放临时目录。
  }
  rmSync(root, { recursive: true, force: true });
});

function source(overrides: Record<string, unknown> = {}): CloudDragonRequirement {
  return {
    businessNo: "IR1001",
    name: "示例需求",
    description: "示例说明",
    creator: "creator1",
    submitter: "submitter1",
    createDate: "2026-01-01 01:02:03",
    domain: "900001",
    ...overrides,
  } as CloudDragonRequirement;
}
function stateWith(requirements: RequirementGroup[] = []): WorkflowState {
  return { revision: 1, projects: [], projectRoleMembers: [], requirements };
}

describe("云龙来源需求合并", () => {
  it("新建条目剥离 HTML 标签后解码实体，提交人、人员、发布和日期按来源规则归一", () => {
    const created = mergeSourceRequirement(
      "p1",
      source({
        name: "  导出功能  ",
        description: "<p>第一行<br/>第二行 &lt;名称&gt;&amp;&nbsp;结束</p><div>尾行</div>",
        submitter: "  ",
        creator: "creator9",
        delivererOwner: "",
        owner: "owner1",
        seId: null,
        de: "de1",
        process: "",
        pi: "P1",
        piName: "  ",
      }),
      "支付域",
      undefined,
    );
    expect(created).toMatchObject({
      id: "IR1001",
      projectId: "p1",
      title: "导出功能",
      originalText: "第一行\n第二行 <名称>& 结束\n尾行",
      submittedBy: "creator9",
      owner: "owner1",
      de: "de1",
      releaseId: "P1",
      createdAt: "2026-01-01T01:02:03+08:00",
      documentPath: "docs/areq/IR1001/requirements.md",
      revision: 1,
    });
    expect(created.delivererOwner).toBeUndefined();
    expect(created.seId).toBeUndefined();
    expect(created.process).toBeUndefined();
    expect(created.releaseName).toBeUndefined();
    expect(created.sessions).toEqual([
      {
        projectId: "p1",
        irId: "IR1001",
        sessionId: "p1-IR1001-ir-requirements",
        phase: "requirements",
      },
    ]);
  });

  it("说明剥离后为空时回退标题，发布编号为空时不保留发布名称，其他日期格式原样保留", () => {
    const created = mergeSourceRequirement(
      "p1",
      source({
        name: "回退标题",
        description: "<p>&nbsp;</p>",
        pi: "  ",
        piName: "不应保留",
        createDate: "2026/01/01",
      }),
      "支付域",
      undefined,
    );
    expect(created.originalText).toBe("回退标题");
    expect(created.releaseId).toBe("");
    expect(created.releaseName).toBeUndefined();
    expect(created.createdAt).toBe("2026/01/01");
  });

  it("来源未变化时沿用已有条目对象，变化时保留会话与历史并递增修订", () => {
    const first = mergeSourceRequirement("p1", source(), "支付域", undefined);
    const same = mergeSourceRequirement("p1", source(), "支付域", first);
    expect(same).toBe(first);
    const changed = mergeSourceRequirement(
      "p1",
      source({ name: "新标题", domain: "900002" }),
      "支付域",
      first,
    );
    expect(changed).not.toBe(first);
    expect(changed).toMatchObject({ title: "新标题", revision: 2 });
    expect(changed.sessions).toBe(first.sessions);
    expect(changed.documentHistory).toBe(first.documentHistory);
    expect(changed.srIds).toBe(first.srIds);
  });
});

describe("红区目录投影与单条安装", () => {
  const received = {
    sequence: 4,
    digest: "a".repeat(64),
    projects: [
      {
        id: "p1",
        name: "来源项目名",
        requirements: [
          { source: source(), domainName: "支付域" },
          { source: source({ businessNo: "IR1002" }), domainName: undefined },
        ],
      },
      { id: "p2", name: "空项目", requirements: [] },
    ],
  };
  function catalogue(rows: RequirementGroup[]): AIReqCatalogue {
    const details = new Map([
      [
        "p1",
        new Map([
          ["IR1001", source()],
          ["IR1002", source({ businessNo: "IR1002" })],
        ]),
      ],
      ["p2", new Map()],
    ]);
    return { projects: [], requirements: rows, details, failures: [] };
  }

  it("投影只保留来源目录已知的需求，并合并本地仓库设置与来源名称", () => {
    const known = mergeSourceRequirement("p1", source(), "支付域", undefined);
    const unknownIr = { ...known, id: "IR9999" } as RequirementGroup;
    const unknownProject = { ...known, projectId: "p9" } as RequirementGroup;
    const projection = projectionForRed(received, stateWith([unknownProject, known, unknownIr]));
    expect(projection.requirements).toEqual([known]);
    expect(projection.details.get("p1")?.get("IR1002")?.businessNo).toBe("IR1002");
    expect(projection.projects[0]).toMatchObject({
      id: "p1",
      name: "来源项目名",
      revision: 3,
      repositoryUrl: "git@example.test:p1.git",
      defaultBranch: "develop",
    });
    expect(projection.projects[1]).toMatchObject({ id: "p2", revision: 0, defaultBranch: "main" });
    expect(projectionForRed(undefined, stateWith([known])).requirements).toEqual([]);
  });

  it("安装未知条目保持目录对象不变，已知条目才生成新详情与合并行", () => {
    const row = mergeSourceRequirement("p1", source(), "支付域", undefined);
    const base = catalogue([row]);
    expect(installCloudRequirement(base, "p1", source({ businessNo: "IR9999" }))).toBe(base);
    expect(installCloudRequirement(base, "p9", source())).toBe(base);
    const updatedItem = source({ name: "安装后标题" });
    const installed = installCloudRequirement(base, "p1", updatedItem);
    expect(installed).not.toBe(base);
    expect(installed.synchronizedDetails).toBe(base.details);
    expect(installed.details.get("p1")?.get("IR1001")).toBe(updatedItem);
    expect(installed.requirements[0]).toMatchObject({ title: "安装后标题", revision: 2 });
    expect(installed.requirements[0]?.sessions).toBe(row.sessions);
  });

  it("与实时工作流合并时保留本地修订、会话、历史和 SR 集合，项目名称取来源目录", () => {
    const catalogueRow = {
      ...mergeSourceRequirement("p1", source(), "支付域", undefined),
      title: "目录标题",
    } as RequirementGroup;
    const liveRow: RequirementGroup = {
      ...catalogueRow,
      title: "实时标题",
      revision: 9,
      srIds: ["SR-1"],
      documentHistory: [
        {
          number: 1,
          confirmation: { employeeId: "creator1", confirmedAt: "2026-01-01T00:00:00Z" },
          materials: [],
          srs: [],
        },
      ],
    };
    const state = stateWith([liveRow]);
    state.projects = [
      {
        id: "p1",
        name: "旧名称",
        root: "/aireq/projects/p1",
        revision: 3,
        defaultBranch: "develop",
      },
    ];
    const cat: AIReqCatalogue = {
      projects: [
        {
          id: "p1",
          name: "来源项目名",
          root: "/aireq/projects/p1",
          revision: 0,
          defaultBranch: "main",
        },
      ],
      requirements: [catalogueRow],
      details: new Map(),
      failures: [],
    };
    syncProjectNames(cat.projects);
    const merged = mergeCatalogue(cat, state);
    // 标题取目录条目，修订与历史等本地流程字段取实时状态。
    expect(merged.requirements[0]).toMatchObject({
      title: "目录标题",
      revision: 9,
      srIds: ["SR-1"],
    });
    expect(merged.requirements[0]?.documentHistory).toBe(liveRow.documentHistory);
    expect(merged.projects[0]?.name).toBe("来源项目名");
    expect(mergeCatalogue(cat, state)).toBe(merged);
  });
});

function transferPacket(
  item: Record<string, unknown>,
  format: 1 | 2 = 2,
  sequence = 1,
): TransferPackage {
  const data: TransferPackage["data"] = {
    format,
    sequence,
    projects: [
      {
        id: "p1",
        name: "来源项目名",
        requirements: [{ source: source(), domainName: "支付域", ...item }],
      },
    ],
  };
  return { data, digest: digestValue(data) };
}
const v1 = { version: 1, lastConfirmedVersion: 1, updatedAt: "2026-01-01T00:00:00Z" };
const v2 = { version: 2, lastConfirmedVersion: 2, updatedAt: "2026-01-02T00:00:00Z" };

describe("红区快照合并的定版门槛", () => {
  it("格式一与只含目录的包没有正式依据，定版正文才进入投递", () => {
    const legacy = mergeRedSnapshot(
      stateWith(),
      transferPacket({ markdown: "# 旧包", irDocument: v1 }, 1),
    );
    expect(legacy.changedDocuments).toEqual([]);
    expect(legacy.next.requirements[0]?.redBasis).toBeUndefined();

    const directory = mergeRedSnapshot(stateWith(), transferPacket({}));
    expect(directory.changedDocuments).toEqual([]);
    expect(directory.next.requirements[0]?.redBasis).toBeUndefined();

    const confirmed = mergeRedSnapshot(
      stateWith(),
      transferPacket({ markdown: "# 定版", irDocument: v1 }),
    );
    expect(confirmed.changedDocuments).toHaveLength(1);
    expect(confirmed.next.requirements[0]).toMatchObject({
      irDocument: v1,
      redBasis: { version: 1, active: true, requiresAcknowledgement: false },
    });
  });

  it("同正文的新定版号生成独立依据，并为新依据重新排队投递", () => {
    const first = mergeRedSnapshot(stateWith(), transferPacket({ markdown: "# 定版", irDocument: v1 }));
    const firstBasis = first.next.requirements[0]!.redBasis!;
    firstBasis.landed = { basisId: firstBasis.id, directory: "/project" };
    const second = mergeRedSnapshot(first.next, transferPacket({ markdown: "# 定版", irDocument: v2 }, 2, 2));
    expect(second.changedDocuments).toHaveLength(1);
    expect(second.next.requirements[0]).toMatchObject({
      irDocument: v2,
      redBasis: { version: 2, requiresAcknowledgement: true, landed: firstBasis.landed },
    });
    expect(second.next.requirements[0]?.redBasis?.id).not.toBe(firstBasis.id);
  });

  it("高编号包里回退的正式正文不覆盖已有依据和核对，合法的空全量包只移出列表", () => {
    const first = mergeRedSnapshot(stateWith(), transferPacket({ markdown: "# 二版", irDocument: v2 }));
    const basis = first.next.requirements[0]!.redBasis!;
    basis.acknowledgement = { basisId: basis.id, employeeId: "dev", at: 100 };
    const retained = mergeRedSnapshot(
      first.next,
      transferPacket({ markdown: "# 一版回退", irDocument: v1 }, 2, 2),
    );
    expect(retained.basisConflicts).toMatchObject([{ irId: "IR1001", acceptedVersion: 2, incomingVersion: 1 }]);
    expect(retained.next.requirements[0]?.irDocument).toEqual(v2);
    expect(retained.next.requirements[0]?.redBasis?.acknowledgement).toEqual({
      basisId: basis.id, employeeId: "dev", at: 100,
    });

    const emptyNext: TransferPackage = {
      data: { format: 2, sequence: 3, projects: [] },
      digest: digestValue({ format: 2, sequence: 3, projects: [] }),
    };
    const removed = mergeRedSnapshot(first.next, emptyNext);
    expect(removed.next.projects).toEqual([]);
    expect(removed.next.requirements[0]).toMatchObject({ id: "IR1001", redBasis: { version: 2, active: false } });
  });
});

function material(
  partial: Partial<AIReqMaterialView> & Pick<AIReqMaterialView, "path" | "kind" | "content">,
): AIReqMaterialView {
  return {
    projectId: "p1",
    irId: "IR1001",
    valid: true,
    sha256: "x".repeat(64),
    size: partial.content!.length,
    ...partial,
  } as AIReqMaterialView;
}
function confirmedRow() {
  const row = mergeSourceRequirement("p1", source(), "支付域", undefined);
  row.cloudFields = cloudDragonProposalFields(source(), "支付域");
  row.documentHistory = [
    {
      number: 1,
      confirmation: { employeeId: "creator1", confirmedAt: "2026-01-01T00:00:00Z" },
      materials: [material({ path: row.documentPath, kind: "ir", content: "# 第一版定版" })],
      srs: [],
    },
    {
      number: 2,
      confirmation: { employeeId: "creator1", confirmedAt: "2026-01-02T00:00:00Z" },
      materials: [material({ path: row.documentPath, kind: "ir", content: "# 第二版定版" })],
      srs: [],
    },
  ];
  return row;
}

describe("需求清单快照构建", () => {
  function listCatalogue(overrides: Partial<AIReqCatalogue> = {}): AIReqCatalogue {
    const detail = source();
    return {
      projects: [{ id: "p1", name: "来源项目名", root: "r", revision: 0, defaultBranch: "main" }],
      requirements: [],
      details: new Map([["p1", new Map([["IR1001", detail]])]]),
      failures: [],
      ...overrides,
    };
  }

  it("只交接最近一次确有正文的定版快照，域名取条目云字段且来源保持原对象", () => {
    const row = confirmedRow();
    const catalogueRow = { ...row, cloudFields: { domain: "支付域" } } as RequirementGroup;
    const catalogue = listCatalogue({ requirements: [catalogueRow] });
    const snapshot = buildRequirementList(catalogue, [row]);
    const entry = snapshot.projects[0]!.requirements[0]!;
    expect(entry.source).toBe<unknown>(catalogue.details.get("p1")!.get("IR1001"));
    expect(entry).toMatchObject({
      domainName: "支付域",
      requirementsMarkdown: "# 第二版定版",
      irDocument: {
        version: 2,
        lastConfirmedVersion: 2,
        updatedAt: "2026-01-02T00:00:00Z",
      },
    });
  });

  it("最新定版缺少正文时拒绝整包，没有定版历史才只发目录", () => {
    const row = confirmedRow();
    row.documentHistory[1] = {
      number: 2,
      confirmation: { employeeId: "creator1", confirmedAt: "2026-01-02T00:00:00Z" },
      materials: [
        material({
          path: "docs/areq/IR1001/SR-1/spec.md",
          kind: "sr",
          srId: "SR-1",
          content: "# 规格",
        }),
      ],
      srs: [],
    };
    const catalogue = listCatalogue({ requirements: [row] });
    expect(() => buildRequirementList(catalogue, [row])).toThrow(
      `无法读取定版材料 ${row.documentPath}`,
    );

    row.documentHistory = [];
    expect(buildRequirementList(catalogue, [row]).projects[0]!.requirements).toEqual<unknown>([{
      source: catalogue.details.get("p1")!.get("IR1001"),
      domainName: row.cloudFields?.domain,
    }]);
  });

  it("定版材料带错误时整批拒绝，部分项目失败时拒绝同步", () => {
    const row = confirmedRow();
    row.documentHistory[1]!.materials[0] = {
      ...row.documentHistory[1]!.materials[0]!,
      valid: false,
      content: undefined,
      error: "定版材料损坏",
    };
    expect(() => buildRequirementList(listCatalogue({ requirements: [row] }), [row])).toThrow(
      "定版材料损坏",
    );
    expect(() => buildRequirementList(listCatalogue({ failures: ["p2"] }), [row])).toThrow(
      "部分云龙项目读取失败",
    );
  });

  it("项目明细未被完整收录、缺少来源详情或无法读取定版历史时拒绝整包", () => {
    const row = confirmedRow();
    const orphan = { ...row, projectId: "p9", id: "IR1001" } as RequirementGroup;
    const catalogue = listCatalogue({ requirements: [orphan] });
    expect(() => buildRequirementList(catalogue, [row])).toThrow("交接目录不完整");

    const missingDetail: AIReqCatalogue = {
      ...listCatalogue({ requirements: [row] }),
      details: new Map([["p1", new Map()]]),
    };
    expect(() => buildRequirementList(missingDetail, [row])).toThrow(
      "交接缺少与 IR 业务号相符的云龙原始记录",
    );
    expect(() => buildRequirementList(listCatalogue({ requirements: [row] }), [])).toThrow(
      "无法读取交接目录中需求的定版历史",
    );
  });
});
