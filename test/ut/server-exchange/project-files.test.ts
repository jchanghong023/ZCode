import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "bun:test";
import { aireqMaterialPath } from "@zcode/services/aireq";
import {
  isProjectPathSegment,
  prepareProjectDocuments,
  projectFileDiagnostic,
  publishImportedRequirement,
  queueSharedDocument,
  readProjectDocuments,
  resolveProjectDirectory,
  restoreManagedMaterial,
  sharedPublicationPrefix,
} from "../../../packages/server/src/aireq/project-files.js";
import { ProductionStore } from "../../../packages/server/src/aireq/production-store.js";

const roots: string[] = [];
const stores: ProductionStore[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) {
    try {
      store.db.close();
    } catch {
      // 清理失败不替代测试结论。
    }
  }
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
function fixture() {
  const root = mkdtempSync(join(tmpdir(), "aireq-project-files-"));
  roots.push(root);
  const documents = join(root, "docs", "areq");
  mkdirSync(documents, { recursive: true });
  return { root, documents };
}
const sha256 = (content: string | Buffer) => createHash("sha256").update(content).digest("hex");

describe("项目路径片段与共享投递登记", () => {
  it("拒绝空、点、路径分隔和控制字符片段，接受普通业务编号", () => {
    for (const value of ["", ".", "..", "a/b", "a\\b", "a\u0000b", "a\nb", "\u001f"]) {
      expect(isProjectPathSegment(value), JSON.stringify(value)).toBe(false);
    }
    for (const value of ["IR1001", "SR-001", "sr_1.2", "项目一"]) {
      expect(isProjectPathSegment(value), value).toBe(true);
    }
  });

  it("共享投递按项目与 IR 登记，诊断信息保留结构化原因", () => {
    const { root } = fixture();
    const store = new ProductionStore("red", join(root, "data"), join(root, "exchange"));
    stores.push(store);
    queueSharedDocument(store, "p1", "IR1001", 4);
    queueSharedDocument(store, "p1", "IR1002");
    expect(store.get(sharedPublicationPrefix + JSON.stringify(["p1", "IR1001"]))).toEqual({
      projectId: "p1",
      irId: "IR1001",
      sequence: 4,
    });
    expect(store.entries(sharedPublicationPrefix)).toHaveLength(2);

    let caught: unknown;
    try {
      publishImportedRequirement(join(root, "docs", "areq"), "../evil", "# 正文");
    } catch (error) {
      caught = error;
    }
    expect(projectFileDiagnostic(caught)).toMatchObject({ reason: "invalid-requirement-path" });
  });
});

describe("红区需求正文发布", () => {
  it("未提供正文时不创建目录，提供后原子写入且重复发布不留暂存目录", () => {
    const { documents } = fixture();
    publishImportedRequirement(documents, "IR1001", undefined);
    expect(existsSync(join(documents, "IR1001"))).toBe(false);

    publishImportedRequirement(documents, "IR1001", "# 第一版");
    const output = join(documents, "IR1001", "requirements.md");
    expect(readFileSync(output, "utf8")).toBe("# 第一版");
    publishImportedRequirement(documents, "IR1001", "# 第一版");
    expect(readFileSync(output, "utf8")).toBe("# 第一版");
    publishImportedRequirement(documents, "IR1001", "# 第二版");
    expect(readFileSync(output, "utf8")).toBe("# 第二版");
    expect(readdirSync(join(documents, "IR1001"))).toEqual(["requirements.md"]);
  });

  it("IR 路径或正文路径被占用时拒绝发布，不覆盖占用方", () => {
    const { documents } = fixture();
    writeFileSync(join(documents, "IR-FILE"), "占用");
    expect(() => publishImportedRequirement(documents, "IR-FILE", "# 正文")).toThrow(
      "目录已被占用",
    );
    mkdirSync(join(documents, "IR-DIR", "requirements.md"), { recursive: true });
    expect(() => publishImportedRequirement(documents, "IR-DIR", "# 正文")).toThrow(
      "正文路径已被占用",
    );
    expect(() => publishImportedRequirement(documents, "bad/id", "# 正文")).toThrow(
      "需求文档路径无效",
    );
  });
});

describe("受管材料定向恢复", () => {
  function managedFixture() {
    const { documents } = fixture();
    const srDir = join(documents, "IR1001", "SR-001");
    mkdirSync(srDir, { recursive: true });
    writeFileSync(join(srDir, "spec.md"), "# 旧规格");
    writeFileSync(join(documents, "IR1001", "sr-dependencies.json"), "{}");
    return { documents, srDir };
  }

  it("摘要相符时替换 SR 材料与 IR 根依赖清单，相同内容幂等且不留暂存", () => {
    const { documents, srDir } = managedFixture();
    const specPath = aireqMaterialPath("IR1001", "spec.md", "SR-001");
    restoreManagedMaterial(documents, "IR1001", specPath, sha256("# 旧规格"), "# 新规格");
    expect(readFileSync(join(srDir, "spec.md"), "utf8")).toBe("# 新规格");
    restoreManagedMaterial(documents, "IR1001", specPath, sha256("# 新规格"), "# 新规格");
    expect(readdirSync(srDir)).toEqual(["spec.md"]);

    const depsPath = aireqMaterialPath("IR1001", "sr-dependencies.json");
    restoreManagedMaterial(documents, "IR1001", depsPath, sha256("{}"), '{"a":1}');
    expect(readFileSync(join(documents, "IR1001", "sr-dependencies.json"), "utf8")).toBe('{"a":1}');
  });

  it("摘要过期时不覆盖已被修改的文件", () => {
    const { documents } = managedFixture();
    const specPath = aireqMaterialPath("IR1001", "spec.md", "SR-001");
    expect(() =>
      restoreManagedMaterial(
        documents,
        "IR1001",
        specPath,
        sha256("# 过期"),
        "# 第三方之外的新内容",
      ),
    ).toThrow("目标在核对期间已被修改");
    expect(readFileSync(join(documents, "IR1001", "SR-001", "spec.md"), "utf8")).toBe("# 旧规格");
  });

  it("越界路径、未知文件、过深路径和缺失目标都在写入前被拒绝", () => {
    const { documents } = managedFixture();
    const digest = sha256("# 旧规格");
    const invalid = [
      aireqMaterialPath("IR1002", "spec.md", "SR-001"),
      "docs/areq/IR1001/SR-001/notes.txt",
      "docs/areq/IR1001/SR-001/sub/spec.md",
      "docs/areq/IR1001/../spec.md",
    ];
    for (const path of invalid) {
      expect(() => restoreManagedMaterial(documents, "IR1001", path, digest, "# 新"), path).toThrow(
        "恢复目标路径无效",
      );
    }
    // docs/areq/IR1001/spec.md 是合法形状但文件不存在，应进入存在性检查而非路径检查。
    expect(() =>
      restoreManagedMaterial(documents, "IR1001", "docs/areq/IR1001/spec.md", digest, "# 新"),
    ).toThrow("目标文件不存在或不是普通文件");
    expect(() =>
      restoreManagedMaterial(
        documents,
        "IR1001",
        aireqMaterialPath("IR1001", "design.md", "SR-001"),
        digest,
        "# 新",
      ),
    ).toThrow("目标文件不存在或不是普通文件");
    expect(() =>
      restoreManagedMaterial(
        documents,
        "bad/id",
        aireqMaterialPath("IR1001", "spec.md", "SR-001"),
        digest,
        "# 新",
      ),
    ).toThrow();
  });
});

describe("项目材料目录准备与解析", () => {
  it("解析不存在的嵌套叶子时逐级回到最近的真实祖先", async () => {
    const { root } = fixture();
    const existing = join(root, "a");
    mkdirSync(existing);
    await expect(resolveProjectDirectory(existing)).resolves.toBe(realpathSync(existing));
    await expect(resolveProjectDirectory(join(existing, "b", "c"))).resolves.toBe(
      join(realpathSync(existing), "b", "c"),
    );
  });

  it("工作目录与存储目录一致时创建 docs/areq，不一致时拒绝", async () => {
    const { root, documents } = fixture();
    rmSync(join(root, "docs"), { recursive: true, force: true });
    await prepareProjectDocuments(root, root);
    expect(existsSync(documents)).toBe(true);
    expect(statSync(documents).isDirectory()).toBe(true);
    await expect(prepareProjectDocuments(root, join(root, "other-storage"))).rejects.toThrow(
      "工作目录已变化",
    );
  });

  it("新建嵌套存储目录时完整创建且材料根被文件占用时拒绝", async () => {
    const { root } = fixture();
    const nested = join(root, "deep", "work");
    await prepareProjectDocuments(nested, nested);
    expect(existsSync(join(nested, "docs", "areq"))).toBe(true);

    const blocked = join(root, "blocked");
    mkdirSync(join(blocked, "docs"), { recursive: true });
    writeFileSync(join(blocked, "docs", "areq"), "占用");
    await expect(prepareProjectDocuments(blocked, blocked)).rejects.toThrow(
      "项目目录已被文件或软链接占用",
    );
  });
});

describe("项目文档读取的分区与 SR 标题", () => {
  it("黄区只读需求正文并记录更新时间，红区另读依赖与全部方案材料", () => {
    const { documents } = fixture();
    const ir = "IR1001";
    const root = join(documents, ir);
    mkdirSync(join(root, "SR-001"), { recursive: true });
    writeFileSync(join(root, "requirements.md"), "# 需求");
    writeFileSync(join(root, "sr-dependencies.json"), "{}");
    writeFileSync(join(root, "SR-001", "spec.md"), "# 规格");

    const yellow = readProjectDocuments(documents, "p1", ir, "yellow");
    expect(yellow.materials.map(({ path }) => path)).toEqual([
      aireqMaterialPath(ir, "requirements.md"),
    ]);
    expect(yellow.requirementUpdatedAt).toBe(
      statSync(join(root, "requirements.md")).mtime.toISOString(),
    );
    expect(yellow.srs).toEqual([]);

    const red = readProjectDocuments(documents, "p1", ir, "red");
    expect(red.materials.map(({ kind }) => kind)).toEqual(["ir", "solution", "sr"]);
    expect(red.srs).toHaveLength(1);
  });

  it("SR 按目录序读取五种方案文件，标题依次取规格、提案或编号本身", () => {
    const { documents } = fixture();
    const ir = "IR1001";
    const root = join(documents, ir);
    const files: Record<string, Record<string, string>> = {
      "SR-A": {
        "spec.md": "\uFEFF  # 规格标题 ##\n正文",
        "proposal.md": "# 提案标题",
        "design.md": "# 设计",
        "tasks.md": "# 任务",
        "test-plan.md": "# 测试",
      },
      "SR-B": { "proposal.md": "  # 提案标题\n正文" },
      "SR-C": { "design.md": "# 设计标题" },
      "SR-D": { "spec.md": "# SR-D\n正文", "proposal.md": "无标题正文" },
      "SR-E": { "other.md": "# 不应成为 SR" },
    };
    for (const [srId, contents] of Object.entries(files)) {
      mkdirSync(join(root, srId), { recursive: true });
      for (const [name, content] of Object.entries(contents)) {
        writeFileSync(join(root, srId, name), content);
      }
    }
    writeFileSync(join(root, "not-a-directory"), "忽略");
    const snapshot = readProjectDocuments(documents, "p1", ir, "red");
    expect(snapshot.srs.map(({ id, title }) => [id, title])).toEqual([
      ["SR-A", "规格标题"],
      ["SR-B", "提案标题"],
      ["SR-C", "SR-C"],
      ["SR-D", "SR-D"],
    ]);
    expect(
      snapshot.materials
        .filter(({ srId }) => srId === "SR-A")
        .map(({ path, kind }) => [path.split("/").at(-1), kind]),
    ).toEqual([
      ["proposal.md", "sr"],
      ["design.md", "solution"],
      ["tasks.md", "plan"],
      ["test-plan.md", "test-plan"],
      ["spec.md", "sr"],
    ]);
  });

  it("单个 SR 材料坏 UTF-8 时其余 SR 与标题仍可读，坏条目带摘要和大小", () => {
    const { documents } = fixture();
    const ir = "IR1001";
    const root = join(documents, ir);
    mkdirSync(join(root, "SR-A"), { recursive: true });
    mkdirSync(join(root, "SR-B"), { recursive: true });
    const bad = Buffer.from([0xff, 0x80, 0x61]);
    writeFileSync(join(root, "SR-A", "design.md"), bad);
    writeFileSync(join(root, "SR-A", "spec.md"), "# 甲规格");
    writeFileSync(join(root, "SR-B", "spec.md"), "# 乙规格");
    const snapshot = readProjectDocuments(documents, "p1", ir, "red");
    const badMaterial = snapshot.materials.find(({ path }) => path.endsWith("SR-A/design.md"));
    expect(badMaterial).toMatchObject({
      valid: false,
      sha256: sha256(bad),
      size: bad.byteLength,
    });
    expect(badMaterial?.error).toContain("UTF-8");
    expect(snapshot.srs.map(({ id, title }) => [id, title])).toEqual([
      ["SR-A", "甲规格"],
      ["SR-B", "乙规格"],
    ]);
  });

  it("空 IR 目录不是错误，合并读取的摘要与文件时间只来自真实存在的文件", () => {
    const { documents } = fixture();
    mkdirSync(join(documents, "IR-EMPTY"));
    expect(readProjectDocuments(documents, "p1", "IR-EMPTY", "red")).toEqual({
      materials: [],
      srs: [],
      directoryIssues: [],
    });
    expect(readProjectDocuments(documents, "p1", "IR-EMPTY", "yellow")).toEqual({
      materials: [],
      srs: [],
      directoryIssues: [],
    });
  });
});
