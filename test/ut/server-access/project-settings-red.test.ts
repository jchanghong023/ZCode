import { existsSync } from "node:fs";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, parse } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "bun:test";
import type { AIReqRemoteRepositoryInput } from "../../../packages/services/src/aireq/index.js";
import { sharedPublicationPrefix } from "../../../packages/server/src/aireq/project-files.js";
import {
  configuredStorageDirectory,
  mapProjectSettings,
  readProjectSetting,
  readProjectSettings,
  saveProjectRepository,
  syncProjectNames,
} from "../../../packages/server/src/aireq/project-settings.js";
import {
  openProduction,
  productionStore,
  type ProductionStore,
} from "../../../packages/server/src/aireq/production-store.js";
import { expectBusinessError, expectBusinessReject } from "./helpers.js";

const projectA = "project-red-a";
const projectB = "project-red-b";

let root: string;
let base: string;
let store: ProductionStore;

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "aireq-project-red-"));
  base = await realpath(root);
  store = openProduction("red", join(root, "red-data"), join(root, "exchange"));
  syncProjectNames([
    { id: projectA, name: "红区甲项目" },
    { id: projectB, name: "红区乙项目" },
  ]);
});

afterAll(async () => {
  store.db.close();
  await rm(root, { recursive: true, force: true });
});

function inputFor(overrides: Partial<AIReqRemoteRepositoryInput> = {}): AIReqRemoteRepositoryInput {
  const current = readProjectSetting(overrides.projectId ?? projectA);
  return {
    projectId: projectA,
    repositoryUrl: "https://git.example.com/team/repo.git",
    defaultBranch: "main",
    workDirectory: join(base, "a-work"),
    expectedRevision: current?.revision ?? 0,
    operationId: "red-save",
    ...overrides,
  };
}

const noImports = () => [] as string[];
const writable = () => undefined;

describe("红区项目设置读取投影", () => {
  it("未配置项目使用默认分支 main、修订 0 与固定根路径，且无仓库字段", () => {
    expect(readProjectSetting(projectA)).toEqual({
      id: projectA,
      name: "红区甲项目",
      root: `/aireq/projects/${projectA}`,
      revision: 0,
      defaultBranch: "main",
    });
    expect(configuredStorageDirectory(projectA)).toBeUndefined();
    expect(readProjectSetting("不存在项目")).toBeUndefined();
    expect(readProjectSetting(undefined)).toBeUndefined();
    expect(readProjectSetting("")).toBeUndefined();
  });

  it("mapProjectSettings 按目录登记顺序逐项映射，readProjectSettings 返回同一投影", () => {
    expect(mapProjectSettings((p) => p.id)).toEqual([projectA, projectB]);
    expect(mapProjectSettings((p) => p.name)).toEqual(["红区甲项目", "红区乙项目"]);
    expect(readProjectSettings().projects).toEqual(mapProjectSettings((p) => p));
  });

  it("同步目录整体替换：名称消失的项目不再可读，但已存配置仍保留", async () => {
    const work = join(base, "vanish-work");
    await saveProjectRepository(inputFor({ workDirectory: work }), noImports, undefined, writable);
    syncProjectNames([{ id: projectB, name: "红区乙项目" }]);
    try {
      expect(readProjectSetting(projectA)).toBeUndefined();
      expect(readProjectSettings().projects.map((p) => p.id)).toEqual([projectB]);
      expect(configuredStorageDirectory(projectA)).toBe(work);
    } finally {
      syncProjectNames([
        { id: projectA, name: "红区甲项目" },
        { id: projectB, name: "红区乙项目" },
      ]);
    }
  });
});

describe("红区项目设置保存校验", () => {
  it("未知项目与过期修订被拒绝且不创建目录", async () => {
    const work = join(base, "never-created-1");
    await expectBusinessReject(
      saveProjectRepository(
        inputFor({ projectId: "ghost", workDirectory: work }),
        noImports,
        undefined,
        writable,
      ),
      "请选择云龙中已有的项目。",
    );
    await expectBusinessReject(
      saveProjectRepository(
        inputFor({ projectId: projectB, expectedRevision: 99, workDirectory: work }),
        noImports,
        undefined,
        writable,
      ),
      "项目配置已变化，请重新读取。",
    );
    expect(existsSync(work)).toBe(false);
  });

  it("相对路径、根路径与含控制字符路径被拒绝为绝对路径错误", async () => {
    const cases = [
      "relative/work",
      parse(base).root,
      `${join(base, "ctl")}${String.fromCharCode(1)}bad`,
    ];
    for (const workDirectory of cases) {
      await expectBusinessReject(
        saveProjectRepository(
          inputFor({ projectId: projectB, workDirectory }),
          noImports,
          undefined,
          writable,
        ),
        "请输入项目工作目录的绝对路径。",
      );
    }
  });

  it.each([
    "",
    "repo.git",
    "https://",
    "https://host/repo with space",
    "https://user:password@git.example.com/repo.git",
    "ftp://git.example.com/repo.git",
    "git@host",
    "https://git.exa mple.com/repo.git",
  ])("仓库地址 %j 不合法", async (repositoryUrl) => {
    const work = join(base, "never-created-repo");
    await expectBusinessReject(
      saveProjectRepository(
        inputFor({ projectId: projectB, repositoryUrl, workDirectory: work }),
        noImports,
        undefined,
        writable,
      ),
      "请输入 Git 远程仓库地址（HTTP(S)、SSH 或 git@host:path）。",
    );
    expect(existsSync(work)).toBe(false);
    expect(readProjectSetting(projectB)?.revision).toBe(0);
  });

  it.each([
    "",
    "  ",
    "-main",
    "/main",
    "main/",
    "main.",
    "main.lock",
    "a//b",
    "a..b",
    "a@{b}",
    "@",
    ".hidden/main",
    "a/.hidden",
    "a b",
    "a~b",
    "a^b",
    "a:b",
    "a?b",
    "a*b",
    "a[b",
    "a\\b",
  ])("默认分支 %j 不合法", async (defaultBranch) => {
    const work = join(base, "never-created-branch");
    await expectBusinessReject(
      saveProjectRepository(
        inputFor({ projectId: projectB, defaultBranch, workDirectory: work }),
        noImports,
        undefined,
        writable,
      ),
      "请输入有效的默认分支名称。",
    );
    expect(existsSync(work)).toBe(false);
    expect(readProjectSetting(projectB)?.revision).toBe(0);
  });

  it("分支中合法的斜杠、连字符、点与下划线可接受（经仓库地址校验后逐个保存）", async () => {
    const work = join(base, "b-work");
    const forms: [string, string][] = [
      ["git@git.example.com:team/repo.git", "release/2026-01"],
      ["https://git.example.com/team/repo.git", "feature_login.fix-1"],
      ["ssh://git@git.example.com/team/repo.git", "main"],
      ["git://git.example.com/team/repo.git", "v1.2.3"],
      ["http://git.example.com/repo.git", "a/b/c-d_e.1"],
    ];
    for (const [repositoryUrl, defaultBranch] of forms) {
      const before = readProjectSetting(projectB)!;
      const changed = await saveProjectRepository(
        inputFor({ projectId: projectB, repositoryUrl, defaultBranch, workDirectory: work }),
        noImports,
        undefined,
        writable,
      );
      // 首个条目把乙项目从未配置变为有配置，其余每次改地址或分支也均为变更。
      expect(changed).toBe(true);
      const after = readProjectSetting(projectB)!;
      expect(after.revision).toBe(before.revision + 1);
      expect(after.repositoryUrl).toBe(repositoryUrl);
      expect(after.defaultBranch).toBe(defaultBranch);
      expect(after.workDirectory).toBe(work);
    }
  });
});

describe("红区项目设置保存生效与持久化", () => {
  it("首次保存创建嵌套工作目录与材料根、持久化仓库记录并触发回执", async () => {
    const work = join(base, "nested", "deep", "a-work-2");
    const receipt = vi.fn();
    const changed = await saveProjectRepository(
      inputFor({ workDirectory: work }),
      noImports,
      receipt,
      writable,
    );
    expect(changed).toBe(true);
    expect(receipt).toHaveBeenCalledTimes(1);
    expect(existsSync(join(work, "docs", "areq"))).toBe(true);

    const saved = readProjectSetting(projectA)!;
    const storage = await realpath(work);
    expect(saved.revision).toBeGreaterThan(0);
    expect(saved.workDirectory).toBe(work);
    expect(saved.storageDirectory).toBe(storage);
    expect(configuredStorageDirectory(projectA)).toBe(storage);

    const persisted = productionStore().get<[string, Record<string, unknown>][]>("repositories");
    expect(persisted).toContainEqual([
      projectA,
      {
        repositoryUrl: "https://git.example.com/team/repo.git",
        defaultBranch: "main",
        workDirectory: work,
        storageDirectory: storage,
        revision: saved.revision,
      },
    ]);
  });

  it("无变化保存返回 false、仍触发回执且不递增修订（尾随分隔符等价）", async () => {
    const current = readProjectSetting(projectA)!;
    const receipt = vi.fn();
    const changed = await saveProjectRepository(
      inputFor({
        repositoryUrl: current.repositoryUrl,
        defaultBranch: current.defaultBranch,
        workDirectory: `${current.workDirectory!}/`,
      }),
      () => ["IR-SHOULD-NOT-QUEUE"],
      receipt,
      writable,
    );
    expect(changed).toBe(false);
    expect(receipt).toHaveBeenCalledTimes(1);
    expect(readProjectSetting(projectA)?.revision).toBe(current.revision);
  });

  it("并发保存串行执行：同修订的第二份保存因修订已变而失败", async () => {
    const revision = readProjectSetting(projectA)!.revision;
    const first = saveProjectRepository(
      inputFor({ defaultBranch: "concurrent-first", expectedRevision: revision }),
      noImports,
      undefined,
      writable,
    );
    const second = saveProjectRepository(
      inputFor({ defaultBranch: "concurrent-second", expectedRevision: revision }),
      noImports,
      undefined,
      writable,
    );
    const [r1, r2] = await Promise.allSettled([first, second]);
    expect(r1).toEqual({ status: "fulfilled", value: true });
    expect(r2.status).toBe("rejected");
    if (r2.status === "rejected") {
      expectBusinessError(r2.reason, "项目配置已变化，请重新读取。");
    }
    expect(readProjectSetting(projectA)?.defaultBranch).toBe("concurrent-first");
    expect(readProjectSetting(projectA)?.revision).toBe(revision + 1);
  });

  it("其他项目占用重叠目录（子目录、自身、父目录）时拒绝，独立目录可通过", async () => {
    const aWork = readProjectSetting(projectA)!.workDirectory!;
    for (const candidate of [join(aWork, "sub"), aWork, dirname(aWork)]) {
      await expectBusinessReject(
        saveProjectRepository(
          inputFor({ projectId: projectB, workDirectory: candidate }),
          noImports,
          undefined,
          writable,
        ),
        "该工作目录已由其他项目使用，请选择独立目录。",
      );
    }
    // 乙项目换回自己的既有目录仅改分支：不属于重叠。
    const bWork = readProjectSetting(projectB)!.workDirectory!;
    await expect(
      saveProjectRepository(
        inputFor({
          projectId: projectB,
          workDirectory: bWork,
          defaultBranch: "b-resaved",
        }),
        noImports,
        undefined,
        writable,
      ),
    ).resolves.toBe(true);
    // 甲项目以原目录改分支同样不触发自占用。
    await expect(
      saveProjectRepository(
        inputFor({ workDirectory: aWork, defaultBranch: "a-resaved" }),
        noImports,
        undefined,
        writable,
      ),
    ).resolves.toBe(true);
  });

  it("提交前权限复核失败时不落库、不递增修订且不触发回执，但目录已准备", async () => {
    const work = join(base, "assert-writable-work");
    const before = readProjectSetting(projectB)!;
    const persistedBefore = productionStore().get("repositories");
    const receipt = vi.fn();
    const failure = new Error("权限已失效");
    let caught: unknown;
    try {
      await saveProjectRepository(
        inputFor({ projectId: projectB, workDirectory: work, defaultBranch: "no-commit" }),
        noImports,
        receipt,
        () => {
          throw failure;
        },
      );
    } catch (error) {
      caught = error;
    }
    expect(caught).toBe(failure);
    expect(receipt).not.toHaveBeenCalled();
    expect(readProjectSetting(projectB)).toEqual(before);
    expect(productionStore().get("repositories")).toEqual(persistedBefore);
    expect(existsSync(join(work, "docs", "areq"))).toBe(true);
  });

  it("回执回调抛错时事务回滚：内存与数据库都不保留本次配置", async () => {
    const work = join(base, "receipt-fails-work");
    const before = readProjectSetting(projectB)!;
    const persistedBefore = productionStore().get("repositories");
    await expect(
      saveProjectRepository(
        inputFor({ projectId: projectB, workDirectory: work, defaultBranch: "receipt-boom" }),
        noImports,
        () => {
          throw new Error("receipt boom");
        },
        writable,
      ),
    ).rejects.toThrow("receipt boom");
    expect(readProjectSetting(projectB)).toEqual(before);
    expect(productionStore().get("repositories")).toEqual(persistedBefore);
  });

  it("工作目录位于普通文件之下时被拒绝准备且不落库", async () => {
    const file = join(base, "occupant.bin");
    await mkdir(base, { recursive: true });
    await writeFile(file, "occupied");
    const before = readProjectSetting(projectB)!;
    await expectBusinessReject(
      saveProjectRepository(
        inputFor({
          projectId: projectB,
          workDirectory: join(file, "sub"),
          defaultBranch: "under-file",
        }),
        noImports,
        undefined,
        writable,
      ),
      // Linux 在解析路径时即返回 ENOTDIR；Windows 到创建子目录时才失败。
      process.platform === "win32"
        ? "无法准备项目工作目录，请检查服务端路径和写入权限。"
        : "无法访问项目工作目录，请检查服务端路径及权限。",
    );
    expect(readProjectSetting(projectB)).toEqual(before);
  });

  it("红区首次登记新目录时为已导入需求登记共享投递，共同回执不重复登记", async () => {
    const work = join(base, "red-publish-work");
    const imported = vi.fn(() => ["IR-1001", "IR-1002"]);
    const changed = await saveProjectRepository(
      inputFor({ projectId: projectB, workDirectory: work, defaultBranch: "publish-1" }),
      imported,
      undefined,
      writable,
    );
    expect(changed).toBe(true);
    expect(imported).toHaveBeenCalledWith(projectB);
    const queued = store.entries(sharedPublicationPrefix);
    expect(queued.map(([key]) => key).sort()).toEqual([
      JSON.stringify([projectB, "IR-1001"]),
      JSON.stringify([projectB, "IR-1002"]),
    ]);
    expect(queued[0]?.[1]).toEqual({ projectId: projectB, irId: "IR-1001" });

    // 清空队列后仅改分支（目录不变）不再登记；改到新目录重新登记。
    store.db.query("DELETE FROM records WHERE name LIKE ?").run(`${sharedPublicationPrefix}%`);
    await saveProjectRepository(
      inputFor({ projectId: projectB, workDirectory: work, defaultBranch: "publish-2" }),
      imported,
      undefined,
      writable,
    );
    expect(store.entries(sharedPublicationPrefix)).toEqual([]);

    const work2 = join(base, "red-publish-work-2");
    await saveProjectRepository(
      inputFor({ projectId: projectB, workDirectory: work2, defaultBranch: "publish-2" }),
      imported,
      undefined,
      writable,
    );
    expect(store.entries(sharedPublicationPrefix)).toHaveLength(2);
  });
});
