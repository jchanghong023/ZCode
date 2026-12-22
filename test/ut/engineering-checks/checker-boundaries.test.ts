import { expect, test, vi } from "bun:test";
import {
  changedFilesFromGit,
  checkArchitecture,
  findMissingPolicyPaths,
  git,
  gitCommitAll,
  gitInit,
  inTemp,
  loadPolicy,
  put,
  resolveDiffBase,
} from "../engineering-policy/harness.js";

async function fromWorkspace<T>(cwd: string, run: () => Promise<T>) {
  const originalDirectory = process.cwd();
  process.chdir(cwd);
  try {
    return await run();
  } finally {
    process.chdir(originalDirectory);
  }
}

test("policy validation reports paths blocked by a file and globs matching only directories", async () => {
  await inTemp(async (cwd) => {
    await Promise.all([
      put(
        cwd,
        "architecture-policy.yaml",
        `version: 1
modules:
  - id: app
    roots: [app, app/index.ts/old]
    publicEntrypoints: [index.ts]
exceptions:
  - id: retired-generated-code
    rule: max-file-lines
    paths: ['app/generated/*.ts']
`,
      ),
      put(cwd, "app/index.ts", "export {}"),
      put(cwd, "app/generated/old.ts/README.md", "This name is now a directory."),
    ]);
    await fromWorkspace(cwd, async () => {
      const policy = await loadPolicy();
      const missing = await findMissingPolicyPaths(policy);
      expect(missing).toEqual([
        { owner: "app", kind: "root", path: "app/index.ts/old" },
        { owner: "retired-generated-code", kind: "exception", path: "app/generated/*.ts" },
      ]);
      expect(
        (await checkArchitecture()).map(({ rule, file, detail }) => ({ rule, file, detail })),
      ).toEqual(
        missing.map(({ owner, kind, path }) => ({
          rule: "missing-policy-path",
          file: "architecture-policy.yaml",
          detail: `${owner}:${kind}:${path}`,
        })),
      );
    });
  });
});

test("a legacy manifest uses policy requirements and converging import paths report a dependent once", async () => {
  await inTemp(async (cwd) => {
    await Promise.all(
      Object.entries({
        "architecture-policy.yaml": `version: 1
modules:
  - id: app
    roots: [app]
    managed: true
    requires: [shared]
  - id: shared
    roots: [shared]
  - id: labels
    roots: [labels]
global:
  maxFileLines: 3
`,
        "app/module.ts": "export const moduleId = 'app';\n",
        "app/CONTRACT.md": "# App\n",
        "app/empty.ts": "",
        "app/menu.ts": "export { current } from '../shared/current.js';\n",
        "app/toolbar.ts": "export { current } from '../shared/current.js';\n",
        "app/index.ts":
          "import './menu.js';\nimport './toolbar.js';\nexport { label } from '../labels/index.js';\n",
        "shared/current.ts": "export const current = 'open';\n",
        "labels/index.ts": "export const label = 'Open';\n",
      }).map(([file, content]) => put(cwd, file, content)),
    );
    const changed = await checkArchitecture({
      cwd,
      changedFiles: ["shared/current.ts", "app/empty.ts"],
    });
    expect(changed).toMatchObject([
      {
        rule: "module-dependency",
        file: "app/index.ts",
        module: "app",
        message: expect.stringContaining("labels"),
      },
    ]);
  });
});

test("a valid but unrelated primary branch cannot serve as the Git comparison base", async () => {
  await inTemp(async (cwd) => {
    gitInit(cwd);
    await put(cwd, "old-root.txt", "Independent history\n");
    gitCommitAll(cwd, "main history");
    git(cwd, "switch", "--quiet", "--orphan", "work");
    await put(cwd, "note.txt", "Common baseline\n");
    const common = gitCommitAll(cwd, "new history");
    git(cwd, "branch", "master", common);
    await put(cwd, "note.txt", "Current commit\n");
    const head = gitCommitAll(cwd, "new work");
    await put(cwd, "note.txt", "Worktree edit\n");
    await put(cwd, "draft.txt", "Untracked draft\n");

    await expect(resolveDiffBase(cwd, { explicit: "main", env: {} })).rejects.toThrow(/: main/);
    await expect(resolveDiffBase(cwd, { env: {} })).resolves.toEqual({
      base: common,
      label: "merge-base master",
    });
    await fromWorkspace(cwd, async () => {
      vi.stubEnv("ARCHITECTURE_BASE", "HEAD");
      try {
        await expect(resolveDiffBase()).resolves.toEqual({
          base: head,
          label: "merge-base explicit HEAD",
        });
        expect((await changedFilesFromGit()).sort()).toEqual(["draft.txt", "note.txt"]);
      } finally {
        vi.unstubAllEnvs();
      }
    });
  });
});
