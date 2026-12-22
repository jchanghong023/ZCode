import { existsSync } from "node:fs";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "bun:test";
import type { AIReqRemoteRepositoryInput } from "../../../packages/services/src/aireq/index.js";
import { sharedPublicationPrefix } from "../../../packages/server/src/aireq/project-files.js";
import {
  configuredStorageDirectory,
  readProjectSetting,
  saveProjectRepository,
  syncProjectNames,
} from "../../../packages/server/src/aireq/project-settings.js";
import {
  openProduction,
  ProductionStore,
  productionStore,
} from "../../../packages/server/src/aireq/production-store.js";
import { expectBusinessReject } from "./helpers.js";

const projectSeeded = "project-yellow-seeded";
const projectPlain = "project-yellow-plain";

let root: string;
let base: string;
let store: ProductionStore;
let seededWork: string;

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "aireq-project-yellow-"));
  base = await realpath(root);
  seededWork = join(base, "seeded-work");

  // 先以独立实例写入既有仓库配置，正式打开时应由各模块的恢复入口读回。
  const seed = new ProductionStore("yellow", join(root, "yellow-data"), join(root, "exchange"));
  try {
    seed.set("repositories", [
      [
        projectSeeded,
        {
          revision: 3,
          repositoryUrl: "git@git.example.com:team/seeded.git",
          defaultBranch: "release-1",
          workDirectory: seededWork,
          storageDirectory: seededWork,
        },
      ],
    ]);
  } finally {
    seed.db.close();
  }

  store = openProduction("yellow", join(root, "yellow-data"), join(root, "exchange"));
  syncProjectNames([
    { id: projectSeeded, name: "已配置项目" },
    { id: projectPlain, name: "未配置项目" },
  ]);
});

afterAll(async () => {
  store.db.close();
  await rm(root, { recursive: true, force: true });
});

function inputFor(overrides: Partial<AIReqRemoteRepositoryInput> = {}): AIReqRemoteRepositoryInput {
  const current = readProjectSetting(overrides.projectId ?? projectSeeded);
  return {
    projectId: projectSeeded,
    repositoryUrl: "",
    defaultBranch: "",
    workDirectory: join(base, "seeded-new-work"),
    expectedRevision: current?.revision ?? 0,
    operationId: "yellow-save",
    ...overrides,
  };
}

const noImports = () => [] as string[];
const writable = () => undefined;

describe("黄区打开时恢复的项目配置", () => {
  it("读取到种子写入的仓库配置、修订与存储目录", () => {
    expect(readProjectSetting(projectSeeded)).toEqual({
      id: projectSeeded,
      name: "已配置项目",
      root: `/aireq/projects/${projectSeeded}`,
      revision: 3,
      repositoryUrl: "git@git.example.com:team/seeded.git",
      defaultBranch: "release-1",
      workDirectory: seededWork,
      storageDirectory: seededWork,
    });
    expect(configuredStorageDirectory(projectSeeded)).toBe(seededWork);
    expect(readProjectSetting(projectPlain)).toEqual({
      id: projectPlain,
      name: "未配置项目",
      root: `/aireq/projects/${projectPlain}`,
      revision: 0,
      defaultBranch: "main",
    });
  });

  it("工作目录未变化时空仓库字段直接走无变化回执，不触碰磁盘", async () => {
    const receipt = vi.fn();
    const changed = await saveProjectRepository(
      inputFor({ workDirectory: seededWork }),
      noImports,
      receipt,
      writable,
    );
    expect(changed).toBe(false);
    expect(receipt).toHaveBeenCalledTimes(1);
    expect(readProjectSetting(projectSeeded)?.revision).toBe(3);
    expect(existsSync(seededWork)).toBe(false);
  });
});

describe("黄区仅允许修改工作目录", () => {
  it("提交非空仓库地址、默认分支或两者均被拒绝且既有配置不变", async () => {
    const cases: Partial<AIReqRemoteRepositoryInput>[] = [
      { repositoryUrl: "https://git.example.com/team/repo.git" },
      { defaultBranch: "main" },
      { repositoryUrl: "git@git.example.com:team/repo.git", defaultBranch: "main" },
    ];
    for (const fields of cases) {
      const before = readProjectSetting(projectSeeded);
      await expectBusinessReject(
        saveProjectRepository(inputFor(fields), noImports, undefined, writable),
        "黄区只能修改工作目录，不能提交仓库地址或默认分支。",
      );
      expect(readProjectSetting(projectSeeded)).toEqual(before);
    }
  });

  it("黄区拒绝优先于绝对路径校验：相对路径加仓库地址仍报黄区规则", async () => {
    await expectBusinessReject(
      saveProjectRepository(
        inputFor({ repositoryUrl: "https://git.example.com/x.git", workDirectory: "rel/path" }),
        noImports,
        undefined,
        writable,
      ),
      "黄区只能修改工作目录，不能提交仓库地址或默认分支。",
    );
  });

  it("未知项目与修订过期同样先于黄区规则被拒绝", async () => {
    await expectBusinessReject(
      saveProjectRepository(
        inputFor({ projectId: "ghost", repositoryUrl: "https://git.example.com/x.git" }),
        noImports,
        undefined,
        writable,
      ),
      "请选择云龙中已有的项目。",
    );
    await expectBusinessReject(
      saveProjectRepository(
        inputFor({ repositoryUrl: "https://git.example.com/x.git", expectedRevision: 99 }),
        noImports,
        undefined,
        writable,
      ),
      "项目配置已变化，请重新读取。",
    );
  });

  it("空白仓库字段经裁剪视为空，准予仅修改工作目录并保留既有仓库配置", async () => {
    const work = join(base, "seeded-new-work-2");
    const changed = await saveProjectRepository(
      inputFor({ repositoryUrl: "  ", defaultBranch: "\t", workDirectory: work }),
      () => ["IR-NOT-PUBLISHED"],
      undefined,
      writable,
    );
    expect(changed).toBe(true);
    const saved = readProjectSetting(projectSeeded)!;
    expect(saved.revision).toBe(4);
    expect(saved.repositoryUrl).toBe("git@git.example.com:team/seeded.git");
    expect(saved.defaultBranch).toBe("release-1");
    expect(saved.workDirectory).toBe(work);
    expect(existsSync(join(work, "docs", "areq"))).toBe(true);
    // 黄区永不登记跨区共享投递。
    expect(productionStore().entries(sharedPublicationPrefix)).toEqual([]);
  });

  it("未配置项目的黄区保存只留下工作目录，仓库字段保持缺省", async () => {
    const work = join(base, "plain-work");
    const changed = await saveProjectRepository(
      inputFor({ projectId: projectPlain, workDirectory: work }),
      noImports,
      undefined,
      writable,
    );
    expect(changed).toBe(true);
    const saved = readProjectSetting(projectPlain)!;
    expect(saved.revision).toBe(1);
    expect(saved.repositoryUrl).toBeUndefined();
    expect(saved.defaultBranch).toBe("main");
    expect(saved.workDirectory).toBe(work);
    expect(saved.storageDirectory).toBe(await realpath(work));

    const persisted = productionStore().get<[string, Record<string, unknown>][]>("repositories");
    expect(persisted).toContainEqual([
      projectPlain,
      {
        repositoryUrl: undefined,
        defaultBranch: "main",
        workDirectory: work,
        storageDirectory: await realpath(work),
        revision: 1,
      },
    ]);
  });

  it("相对路径在黄区同样被拒绝（仓库字段为空时）", async () => {
    await expectBusinessReject(
      saveProjectRepository(
        inputFor({ projectId: projectPlain, workDirectory: "relative/path" }),
        noImports,
        undefined,
        writable,
      ),
      "请输入项目工作目录的绝对路径。",
    );
  });

  it("黄区改到其他项目正在使用目录的子目录时拒绝", async () => {
    const plainWork = readProjectSetting(projectPlain)!.workDirectory!;
    await expectBusinessReject(
      saveProjectRepository(
        inputFor({
          projectId: projectSeeded,
          workDirectory: join(plainWork, "inner"),
        }),
        noImports,
        undefined,
        writable,
      ),
      "该工作目录已由其他项目使用，请选择独立目录。",
    );
  });
});
