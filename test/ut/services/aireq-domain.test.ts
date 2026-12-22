import { describe, expect, it } from "bun:test";
import {
  AIREQ_ROLE_ADMINISTRATOR,
  fileVersions,
  hasDevelopmentAccess,
  hasDevelopmentOrTestingRole,
  hasProjectRole,
  MATERIAL_KIND_LABELS,
  requirementMaterialName,
} from "../../../packages/services/src/aireq/domain.js";
import {
  AIREQ_DOCUMENT_PATHS,
  AIREQ_MATERIAL_ROOT,
  aireqIrRoot,
  aireqMaterialPath,
} from "../../../packages/services/src/aireq/document-paths.js";
import {
  confirmedDocumentContent,
  documentCommentParts,
} from "../../../packages/services/src/aireq/document-comment-parts.js";
import { readSrDependencies } from "../../../packages/services/src/aireq/sr-dependencies.js";
import {
  AIREQ_REQUIREMENT_COMMENT_MAX_LENGTH,
  type AIReqMaterialView,
  type AIReqRequirementGroup,
  type AIReqWorkflowView,
} from "../../../packages/services/src/aireq/types.js";

const ADMIN = AIREQ_ROLE_ADMINISTRATOR;

function viewWith(
  members: AIReqWorkflowView["projectRoleMembers"],
  extra: Partial<AIReqWorkflowView> = {},
) {
  return {
    projectRoleMembers: members,
    revision: 1,
    projects: [],
    releases: [],
    requirements: [],
    srs: [],
    materials: [],
    ...extra,
  } satisfies AIReqWorkflowView;
}

describe("hasProjectRole / hasDevelopmentOrTestingRole", () => {
  const view = viewWith([
    { projectId: "p1", employeeId: "e-dev", role: "development" },
    { projectId: "p1", employeeId: "e-test", role: "testing" },
  ]);

  it("超级管理员与 roleAdministrator 在有 projectId 时对任意角色放行", () => {
    expect(hasProjectRole(undefined, "p1", ADMIN, "testing")).toBe(true);
    expect(
      hasProjectRole(viewWith([], { roleAdministrator: true }), "any", "whoever", "development"),
    ).toBe(true);
    // 无 projectId 时管理员通道不成立（成员表也无法命中未定义的项目）
    expect(hasProjectRole(undefined, undefined, ADMIN, "testing")).toBe(false);
    expect(
      hasProjectRole(viewWith([], { roleAdministrator: true }), undefined, "whoever", "testing"),
    ).toBe(false);
  });

  it("成员匹配必须项目、工号、角色三者全等", () => {
    expect(hasProjectRole(view, "p1", "e-dev", "development")).toBe(true);
    expect(hasProjectRole(view, "p1", "e-dev", "testing")).toBe(false);
    expect(hasProjectRole(view, "p2", "e-dev", "development")).toBe(false);
    expect(hasProjectRole(view, "p1", "e-other", "development")).toBe(false);
    expect(hasProjectRole(undefined, "p1", "e-dev", "development")).toBe(false);
    expect(hasProjectRole(viewWith([]), "p1", "e-dev", "development")).toBe(false);
  });

  it("hasDevelopmentOrTestingRole 任一命中即可", () => {
    expect(hasDevelopmentOrTestingRole(view, "p1", "e-dev")).toBe(true);
    expect(hasDevelopmentOrTestingRole(view, "p1", "e-test")).toBe(true);
    expect(hasDevelopmentOrTestingRole(view, "p1", "nobody")).toBe(false);
    expect(hasDevelopmentOrTestingRole(view, "p2", "e-dev")).toBe(false);
    expect(hasDevelopmentOrTestingRole(undefined, "p1", ADMIN)).toBe(true);
  });
});

describe("hasDevelopmentAccess（不限定单个项目）", () => {
  it("管理员工号 / roleAdministrator 立即放行，不看项目", () => {
    expect(hasDevelopmentAccess(undefined, ADMIN)).toBe(true);
    expect(hasDevelopmentAccess(undefined, ADMIN, "p9")).toBe(true);
    expect(hasDevelopmentAccess(viewWith([], { roleAdministrator: true }), "anyone", "p9")).toBe(
      true,
    );
  });

  it("development 成员在未限定项目时任意项目命中，限定项目时只命中本项目；testing 不算开发权限", () => {
    const view = viewWith([
      { projectId: "p1", employeeId: "e-dev", role: "development" },
      { projectId: "p2", employeeId: "e-test", role: "testing" },
    ]);
    expect(hasDevelopmentAccess(view, "e-dev")).toBe(true);
    expect(hasDevelopmentAccess(view, "e-dev", "p1")).toBe(true);
    expect(hasDevelopmentAccess(view, "e-dev", "p2")).toBe(false);
    expect(hasDevelopmentAccess(view, "e-test")).toBe(false);
    expect(hasDevelopmentAccess(view, "e-test", "p2")).toBe(false);
    expect(hasDevelopmentAccess(undefined, "e-dev")).toBe(false);
  });
});

describe("requirementMaterialName 与 MATERIAL_KIND_LABELS", () => {
  it("固定后缀映射到业务名，未知或伪后缀返回 undefined", () => {
    expect(requirementMaterialName("docs/areq/ir1/design.md")).toBe("技术方案");
    expect(requirementMaterialName("docs/areq/ir1/sr-dependencies.json")).toBe("SR 依赖");
    expect(requirementMaterialName("docs/areq/ir1/requirements.md")).toBe("业务需求");
    expect(requirementMaterialName("docs/areq/ir1/sr1/proposal.md")).toBe("SR 提案");
    expect(requirementMaterialName("docs/areq/ir1/tasks.md")).toBe("开发任务");
    expect(requirementMaterialName("docs/areq/ir1/test-plan.md")).toBe("测试方案");
    expect(requirementMaterialName("docs/areq/ir1/readme.md")).toBeUndefined();
    expect(requirementMaterialName("docs/areq/ir1/design.md.bak")).toBeUndefined();
    expect(requirementMaterialName("design.md")).toBeUndefined();
  });

  it("spec.md 命中 SR 时带 SR 标题，未找到用兜底名（含空 srs 默认参数）", () => {
    const srs = [
      {
        id: "sr1",
        projectId: "p1",
        irId: "ir1",
        title: "登录改造",
        documentPath: "docs/areq/ir1/sr1/spec.md",
      },
    ];
    expect(requirementMaterialName("docs/areq/ir1/sr1/spec.md", srs)).toBe("SR 需求 · 登录改造");
    expect(requirementMaterialName("docs/areq/ir1/sr9/spec.md", srs)).toBe("SR 需求");
    expect(requirementMaterialName("docs/areq/ir1/sr9/spec.md")).toBe("SR 需求");
  });

  it("MATERIAL_KIND_LABELS 覆盖五种材料类型且非空", () => {
    expect(Object.keys(MATERIAL_KIND_LABELS).sort()).toEqual(
      ["ir", "plan", "solution", "sr", "test-plan"].sort(),
    );
    expect(Object.values(MATERIAL_KIND_LABELS).every((v) => v.length > 0)).toBe(true);
  });
});

describe("fileVersions", () => {
  it("只投影 path/sha256/size 并按 path 排序，结果与输入顺序无关", () => {
    const a = { path: "b.md", sha256: "hb", size: 2, projectId: "p-secret", valid: true };
    const b = { path: "a.md", sha256: "ha", size: 1, irId: "x" };
    const forward = fileVersions([a, b]);
    expect(fileVersions([b, a])).toBe(forward);
    expect(JSON.parse(forward)).toEqual([
      { path: "a.md", sha256: "ha", size: 1 },
      { path: "b.md", sha256: "hb", size: 2 },
    ]);
    expect(forward).not.toContain("p-secret");
    expect(fileVersions([])).toBe("[]");
  });
});

describe("document paths", () => {
  it("IR 材料路径与 SR 材料路径拼接符合根目录约定", () => {
    expect(AIREQ_MATERIAL_ROOT).toBe("docs/areq");
    expect(aireqIrRoot("ir9")).toBe("docs/areq/ir9");
    expect(aireqMaterialPath("ir9", "requirements.md")).toBe("docs/areq/ir9/requirements.md");
    expect(aireqMaterialPath("ir9", "spec.md", "sr2")).toBe("docs/areq/ir9/sr2/spec.md");
  });

  it("AIREQ_DOCUMENT_PATHS 与拼接函数一致", () => {
    expect(AIREQ_DOCUMENT_PATHS["requirements.md"]).toBe(
      aireqMaterialPath("<ir-id>", "requirements.md"),
    );
    expect(AIREQ_DOCUMENT_PATHS["proposal.md"]).toBe(
      aireqMaterialPath("<ir-id>", "proposal.md", "<sr-id>"),
    );
    expect(AIREQ_DOCUMENT_PATHS["spec.md"]).toBe(
      aireqMaterialPath("<ir-id>", "spec.md", "<sr-id>"),
    );
    expect(Object.keys(AIREQ_DOCUMENT_PATHS)).toHaveLength(6);
  });
});

function material(over: Partial<AIReqMaterialView> = {}): AIReqMaterialView {
  return {
    projectId: "p1",
    irId: "ir1",
    path: "docs/areq/ir1/requirements.md",
    sha256: "h",
    size: 3,
    kind: "ir",
    valid: true,
    content: "正文",
    ...over,
  };
}

function headerFor(irId: string, version: number, part: number, total: number, batch: string) {
  return `【${irId} · V${version} · 已确认 · 第${part}条／共${total}条 · ${batch}】\n\n`;
}

function stripHeader(part: string) {
  const idx = part.indexOf("\n\n");
  return idx < 0 ? part : part.slice(idx + 2);
}

describe("documentCommentParts 分条", () => {
  const limit = AIREQ_REQUIREMENT_COMMENT_MAX_LENGTH;

  it("短正文单条返回，头部计数 1/1 且含 IR/版本/批次", () => {
    const parts = documentCommentParts("IR1", 2, "hello", "batch-1");
    expect(parts).toEqual([headerFor("IR1", 2, 1, 1, "batch-1") + "hello"]);
  });

  it("恰好装满一条时仍为单条（边界）", () => {
    const room = limit - headerFor("IR1", 1, 1, 1, "B").length;
    const content = "x".repeat(room);
    expect(documentCommentParts("IR1", 1, content, "B")).toHaveLength(1);
    expect(documentCommentParts("IR1", 1, content + "y", "B")).toHaveLength(2);
  });

  it("长正文多条：每条不超上限、序号与总数头一致、去头拼接还原原文", () => {
    const content = "段落<alpha>。\n\n".repeat(1500);
    const parts = documentCommentParts("IR1", 3, content, "b7");
    expect(parts.length).toBeGreaterThan(1);
    for (const part of parts) expect(part.length).toBeLessThanOrEqual(limit);
    parts.forEach((part, i) => {
      expect(part.startsWith(headerFor("IR1", 3, i + 1, parts.length, "b7"))).toBe(true);
    });
    expect(parts.map(stripHeader).join("")).toBe(content);
  });

  it("切分优先落在段落双换行处而不是硬切段落中部（LF 与 CRLF）", () => {
    const lf = ("甲".repeat(3000) + "\n\n").repeat(10);
    const lfParts = documentCommentParts("IR1", 1, lf, "B");
    expect(lfParts.length).toBeGreaterThan(1);
    expect(stripHeader(lfParts[0]!)).toMatch(/\n\n$/);

    const crlf = ("乙".repeat(3000) + "\r\n\r\n").repeat(10);
    const crlfParts = documentCommentParts("IR1", 1, crlf, "B");
    expect(crlfParts.length).toBeGreaterThan(1);
    expect(stripHeader(crlfParts[0]!)).toMatch(/\r\n\r\n$/);
  });

  it("不把代理对与 CRLF 从中间拆开：无孤代理、无以单 \\r 结尾的分条", () => {
    const headerLen = headerFor("IR1", 1, 100000, 100000, "B").length;
    const available = limit - headerLen;
    const loneSurrogate = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

    const emojiContent = "a".repeat(available - 1) + "😀" + "b".repeat(5000);
    // 确保 emoji 首码元恰在第一条预留边界前（高位代理在 end-1）
    const ep = documentCommentParts("IR1", 1, emojiContent, "B");
    expect(ep.map(stripHeader).join("")).toBe(emojiContent);
    for (const p of ep) {
      expect(stripHeader(p)).not.toMatch(loneSurrogate);
      expect(stripHeader(p).endsWith("\r")).toBe(false);
    }

    const crlfContent = "a".repeat(available - 1) + "\r\n" + "b".repeat(5000);
    const cp = documentCommentParts("IR1", 1, crlfContent, "B");
    expect(cp.map(stripHeader).join("")).toBe(crlfContent);
    for (const p of cp) expect(stripHeader(p).endsWith("\r")).toBe(false);
  });

  it("编号加批次过长导致可用宽度小于 2 时抛错", () => {
    expect(() => documentCommentParts("I".repeat(limit), 1, "x".repeat(limit * 2), "B")).toThrow(
      "无法生成云龙评论",
    );
  });
});

describe("confirmedDocumentContent 定版正文选择", () => {
  const target = { projectId: "p1", irId: "ir1" };
  const docPath = "docs/areq/ir1/requirements.md";

  function group(over: Partial<AIReqRequirementGroup> = {}): AIReqRequirementGroup {
    return {
      id: "ir1",
      projectId: "p1",
      releaseId: "r1",
      title: "t",
      originalText: "",
      submittedBy: "e1",
      documentPath: docPath,
      createdAt: "2026-01-01T00:00:00Z",
      revision: 1,
      srIds: [],
      sessions: [],
      documentHistory: [],
      documentReviews: [],
      ...over,
    } as AIReqRequirementGroup;
  }

  function view(req: AIReqRequirementGroup, materials: AIReqMaterialView[] = []) {
    return viewWith([], { requirements: [req], materials });
  }

  it("当前版本已确认且当前文件可读时取当前文件与当前版本号", () => {
    const req = group({
      documentVersion: {
        number: 3,
        confirmation: { employeeId: "e1", confirmedAt: "2026-01-02T00:00:00Z" },
      },
    });
    expect(
      confirmedDocumentContent(view(req, [material({ content: "当前正文" })]), target),
    ).toEqual({
      version: 3,
      content: "当前正文",
    });
  });

  it("当前版本已确认但文件无效/空白/含 NUL/有 error 时返回 undefined，不回退历史", () => {
    const confirmed3 = {
      number: 3,
      confirmation: { employeeId: "e1", confirmedAt: "t" },
    };
    const historyReq = group({
      documentVersion: confirmed3,
      documentHistory: [
        {
          number: 2,
          confirmation: { employeeId: "e1", confirmedAt: "t0" },
          materials: [material({ content: "历史正文" })],
          srs: [],
        },
      ] as AIReqRequirementGroup["documentHistory"],
    });
    for (const bad of [
      material({ valid: false, content: "当前正文" }),
      material({ error: "读取失败", content: "当前正文" }),
      material({ content: "   " }),
      material({ content: "含\0空字节" }),
      material({ content: undefined }),
    ]) {
      expect(confirmedDocumentContent(view(historyReq, [bad]), target)).toBeUndefined();
    }
    // 无匹配文件同样不回退
    expect(confirmedDocumentContent(view(historyReq, []), target)).toBeUndefined();
  });

  it("当前未确认时只认历史最后一版确认快照；最后一版未确认则不回退更早版本", () => {
    const unconfirmedCurrent = group({ documentVersion: { number: 4 } });
    const withConfirmedLast = group({
      documentVersion: { number: 4 },
      documentHistory: [
        {
          number: 1,
          confirmation: { employeeId: "e1", confirmedAt: "t0" },
          materials: [material({ content: "旧版正文" })],
          srs: [],
        },
        {
          number: 2,
          confirmation: { employeeId: "e2", confirmedAt: "t1" },
          materials: [material({ content: "最新确认正文" })],
          srs: [],
        },
      ] as AIReqRequirementGroup["documentHistory"],
    });
    expect(
      confirmedDocumentContent(
        view(withConfirmedLast, [material({ content: "草稿正文" })]),
        target,
      ),
    ).toEqual({
      version: 2,
      content: "最新确认正文",
    });

    const lastUnconfirmed = group({
      documentHistory: [
        {
          number: 1,
          confirmation: { employeeId: "e1", confirmedAt: "t0" },
          materials: [material({ content: "旧版正文" })],
          srs: [],
        },
        { number: 2, materials: [material({ content: "未确认版" })], srs: [] },
      ] as unknown as AIReqRequirementGroup["documentHistory"],
    });
    expect(confirmedDocumentContent(view(lastUnconfirmed, []), target)).toBeUndefined();
    expect(
      confirmedDocumentContent(view(unconfirmedCurrent, [material()]), target),
    ).toBeUndefined();
  });

  it("需求未找到、项目不符都返回 undefined；SR 材料与异路径材料不冒充 IR 正文", () => {
    const req = group({
      documentVersion: { number: 1, confirmation: { employeeId: "e1", confirmedAt: "t" } },
    });
    expect(
      confirmedDocumentContent(view(req, [material()]), { projectId: "pX", irId: "ir1" }),
    ).toBeUndefined();
    expect(
      confirmedDocumentContent(view(req, [material()]), { projectId: "p1", irId: "irX" }),
    ).toBeUndefined();
    expect(
      confirmedDocumentContent(view(req, [material({ srId: "sr1", path: docPath })]), target),
    ).toBeUndefined();
    expect(
      confirmedDocumentContent(view(req, [material({ path: "docs/areq/ir1/other.md" })]), target),
    ).toBeUndefined();
    expect(
      confirmedDocumentContent(view(req, [material({ kind: "sr", content: "冒充" })]), target),
    ).toBeUndefined();
  });
});

describe("readSrDependencies", () => {
  const group = { id: "ir1", srIds: ["sr1", "sr2", "sr3"] };
  const path = aireqMaterialPath("ir1", "sr-dependencies.json");

  function depMaterial(content: string, over: Partial<AIReqMaterialView> = {}) {
    return {
      projectId: "p1",
      irId: "ir1",
      path,
      sha256: "h",
      size: content.length,
      kind: "ir" as const,
      valid: true,
      content,
      ...over,
    } satisfies AIReqMaterialView;
  }

  it("合法菱形依赖返回文档映射", () => {
    const doc = { sr1: [], sr2: ["sr1"], sr3: ["sr1", "sr2"] };
    expect(readSrDependencies(group, depMaterial(JSON.stringify(doc)))).toEqual({ document: doc });
    expect(readSrDependencies({ id: "ir1", srIds: [] }, depMaterial("{}", { path }))).toEqual({
      document: {},
    });
  });

  it("材料缺失/错属/无效/不可读统一为缺失类问题", () => {
    const missing = { issue: "sr-dependencies.json 缺失、无效或不可读取。" };
    expect(readSrDependencies(group, undefined)).toEqual(missing);
    expect(readSrDependencies(group, depMaterial("{}", { irId: "other" }))).toEqual(missing);
    expect(readSrDependencies(group, depMaterial("{}", { srId: "sr1" }))).toEqual(missing);
    expect(
      readSrDependencies(group, depMaterial("{}", { path: "docs/areq/ir1/other.json" })),
    ).toEqual(missing);
    expect(readSrDependencies(group, depMaterial("{}", { valid: false }))).toEqual(missing);
    expect(readSrDependencies(group, depMaterial("{}", { error: "boom" }))).toEqual(missing);
    expect(readSrDependencies(group, depMaterial(""))).toEqual(missing);
  });

  it("非 JSON 与非对象映射分别报错", () => {
    expect(readSrDependencies(group, depMaterial("{not json"))).toEqual({
      issue: "sr-dependencies.json 不是有效 JSON。",
    });
    for (const content of ["[]", "null", '"text"', "42"]) {
      expect(readSrDependencies(group, depMaterial(content))).toMatchObject({
        issue: expect.stringContaining("映射"),
      });
    }
  });

  it("必须恰好覆盖全部 SR：缺项、多项、重复 srIds 都拒绝", () => {
    expect(
      readSrDependencies(group, depMaterial(JSON.stringify({ sr1: [], sr2: [] }))),
    ).toMatchObject({
      issue: expect.stringContaining("恰好覆盖"),
    });
    expect(
      readSrDependencies(
        group,
        depMaterial(JSON.stringify({ sr1: [], sr2: [], sr3: [], srX: [] })),
      ),
    ).toMatchObject({ issue: expect.stringContaining("恰好覆盖") });
    expect(
      readSrDependencies(
        { id: "ir1", srIds: ["sr1", "sr1"] },
        depMaterial(JSON.stringify({ sr1: [] })),
      ),
    ).toMatchObject({ issue: expect.stringContaining("恰好覆盖") });
  });

  it("前置必须为数组、引用存在、非自依赖、不可重复", () => {
    const full = (doc: unknown) => depMaterial(JSON.stringify(doc));
    expect(readSrDependencies(group, full({ sr1: "sr2", sr2: [], sr3: [] }))).toEqual({
      issue: "sr1 的前置 SR 必须写成数组；无依赖时使用 []。",
    });
    expect(readSrDependencies(group, full({ sr1: ["srX"], sr2: [], sr3: [] }))).toEqual({
      issue: "sr1 引用了不存在或不属于本 IR 的前置 SR。",
    });
    expect(readSrDependencies(group, full({ sr1: [42], sr2: [], sr3: [] }))).toMatchObject({
      issue: expect.stringContaining("不存在"),
    });
    expect(readSrDependencies(group, full({ sr1: ["sr1"], sr2: [], sr3: [] }))).toEqual({
      issue: "sr1 存在自依赖。",
    });
    expect(readSrDependencies(group, full({ sr1: [], sr2: ["sr1", "sr1"], sr3: [] }))).toEqual({
      issue: "sr2 重复引用前置 SR sr1。",
    });
  });

  it("直接环与长环都被检出，已完成子图不误报", () => {
    expect(
      readSrDependencies(
        group,
        depMaterial(JSON.stringify({ sr1: ["sr2"], sr2: ["sr1"], sr3: [] })),
      ),
    ).toEqual({ issue: "SR 依赖存在循环，请修正 sr-dependencies.json。" });
    expect(
      readSrDependencies(
        { id: "ir1", srIds: ["a", "b", "c", "d"] },
        depMaterial(JSON.stringify({ a: ["b"], b: ["c"], c: ["a"], d: ["a"] }), { path }),
      ),
    ).toMatchObject({ issue: expect.stringContaining("循环") });
  });
});
