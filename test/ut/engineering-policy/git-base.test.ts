import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { rmSync } from "node:fs";
import path from "node:path";
import { describe, expect, test, vi } from "vitest";
import {
  changedFilesFromGit,
  git,
  gitCommitAll,
  gitInit,
  inTemp,
  put,
  resolveDiffBase,
} from "./harness.js";

vi.mock("node:child_process", async (load) => {
  const processes = await load<typeof import("node:child_process")>();
  return { ...processes, spawn: vi.fn(processes.spawn) };
});

const ZERO = "0".repeat(40);

async function repoWithCommits(cwd: string): Promise<{ first: string; second: string }> {
  gitInit(cwd);
  await put(cwd, "a.txt", "one\n");
  const first = gitCommitAll(cwd, "first");
  await put(cwd, "a.txt", "two\n");
  await put(cwd, "b.txt", "new\n");
  const second = gitCommitAll(cwd, "second");
  return { first, second };
}

describe("resolveDiffBase explicit and env bases", () => {
  test("explicit branch resolves to its merge-base with HEAD", async () => {
    await inTemp(async (cwd) => {
      const { first } = await repoWithCommits(cwd);
      git(cwd, "branch", "base-branch", first);
      const result = await resolveDiffBase(cwd, { explicit: "base-branch", env: {} });
      expect(result.base).toBe(first);
      expect(result.label).toBe("merge-base explicit base-branch");
    });
  });

  test("explicit HEAD resolves to the HEAD commit itself", async () => {
    await inTemp(async (cwd) => {
      const { second } = await repoWithCommits(cwd);
      const result = await resolveDiffBase(cwd, { explicit: "HEAD", env: {} });
      expect(result).toEqual({ base: second, label: "merge-base explicit HEAD" });
    });
  });

  test("explicit tags pointing at commits are accepted", async () => {
    await inTemp(async (cwd) => {
      const { first } = await repoWithCommits(cwd);
      git(cwd, "tag", "v1", first);
      const result = await resolveDiffBase(cwd, { explicit: "v1", env: {} });
      expect(result.base).toBe(first);
    });
  });

  test("unknown, zero and non-commit explicit bases throw", async () => {
    await inTemp(async (cwd) => {
      await repoWithCommits(cwd);
      await expect(resolveDiffBase(cwd, { explicit: "no-such-ref", env: {} })).rejects.toThrow(
        /显式 base 不存在或不是 commit: no-such-ref/,
      );
      await expect(resolveDiffBase(cwd, { explicit: ZERO, env: {} })).rejects.toThrow(
        /显式 base 不存在或不是 commit: 0000/,
      );
      const tree = git(cwd, "rev-parse", "HEAD^{tree}");
      await expect(resolveDiffBase(cwd, { explicit: tree, env: {} })).rejects.toThrow(/显式 base/);
    });
  });

  test("ARCHITECTURE_BASE env is honoured (trimmed) and beats CI variables", async () => {
    await inTemp(async (cwd) => {
      const { first, second } = await repoWithCommits(cwd);
      git(cwd, "branch", "env-base", first);
      const result = await resolveDiffBase(cwd, {
        env: {
          ARCHITECTURE_BASE: "  env-base  ",
          CI_MERGE_REQUEST_DIFF_BASE_SHA: second,
        },
      });
      expect(result).toEqual({ base: first, label: "merge-base explicit env-base" });

      await expect(resolveDiffBase(cwd, { env: { ARCHITECTURE_BASE: "nope" } })).rejects.toThrow(
        /显式 base 不存在或不是 commit: nope/,
      );
    });
  });

  test("an explicit argument overrides an invalid env base", async () => {
    await inTemp(async (cwd) => {
      const { second } = await repoWithCommits(cwd);
      const result = await resolveDiffBase(cwd, {
        explicit: "HEAD",
        env: { ARCHITECTURE_BASE: "no-such-ref" },
      });
      expect(result.base).toBe(second);
    });
  });

  test("blank ARCHITECTURE_BASE falls through to CI variables", async () => {
    await inTemp(async (cwd) => {
      const { first } = await repoWithCommits(cwd);
      const result = await resolveDiffBase(cwd, {
        env: { ARCHITECTURE_BASE: "   ", CI_COMMIT_BEFORE_SHA: first },
      });
      expect(result).toEqual({ base: first, label: `CI_COMMIT_BEFORE_SHA ${first}` });
    });
  });

  test("CI variables are tried in fixed precedence order, skipping invalid ones", async () => {
    await inTemp(async (cwd) => {
      const { first, second } = await repoWithCommits(cwd);
      const allValid = await resolveDiffBase(cwd, {
        env: {
          CI_COMMIT_BEFORE_SHA: first,
          CI_MERGE_REQUEST_TARGET_BRANCH_SHA: second,
          CI_MERGE_REQUEST_DIFF_BASE_SHA: first,
        },
      });
      expect(allValid.base).toBe(first);
      expect(allValid.label).toBe(`CI_MERGE_REQUEST_DIFF_BASE_SHA ${first}`);

      const secondValid = await resolveDiffBase(cwd, {
        env: {
          CI_MERGE_REQUEST_DIFF_BASE_SHA: ZERO,
          CI_MERGE_REQUEST_TARGET_BRANCH_SHA: "missing-ref",
          CI_COMMIT_BEFORE_SHA: second,
        },
      });
      expect(secondValid).toEqual({
        base: second,
        label: `CI_COMMIT_BEFORE_SHA ${second}`,
      });
    });
  });
});

describe("resolveDiffBase fallbacks", () => {
  test("the tracking upstream branch supplies the merge-base", async () => {
    await inTemp(async (cwd) => {
      const origin = path.join(cwd, "origin.git");
      const seed = path.join(cwd, "seed");
      execFileSync("git", ["init", "--quiet", "--template=", "--bare", origin], { stdio: "pipe" });
      execFileSync("git", ["init", "--quiet", "--template=", seed], { stdio: "pipe" });
      gitInit(seed);
      await put(seed, "a.txt", "one\n");
      const first = gitCommitAll(seed, "first");
      git(seed, "remote", "add", "origin", origin);
      git(seed, "push", "--quiet", "origin", "main");
      execFileSync("git", ["-C", origin, "symbolic-ref", "HEAD", "refs/heads/main"], {
        stdio: "pipe",
      });

      const clone = path.join(cwd, "clone");
      execFileSync("git", ["clone", "--quiet", "-b", "main", origin, clone], { stdio: "pipe" });
      git(clone, "config", "user.name", "Fixture");
      git(clone, "config", "user.email", "fixture@example.invalid");
      git(clone, "config", "commit.gpgsign", "false");
      await put(clone, "a.txt", "two\n");
      gitCommitAll(clone, "second");

      const result = await resolveDiffBase(clone, { env: {} });
      expect(result).toEqual({ base: first, label: "merge-base upstream origin/main" });
    });
  });

  test("origin/main supplies the merge-base when there is no upstream and no local main", async () => {
    await inTemp(async (cwd) => {
      const origin = path.join(cwd, "origin.git");
      execFileSync("git", ["init", "--quiet", "--template=", "--bare", origin], { stdio: "pipe" });
      gitInit(cwd);
      await put(cwd, "a.txt", "one\n");
      const first = gitCommitAll(cwd, "first");
      git(cwd, "remote", "add", "origin", origin);
      git(cwd, "push", "--quiet", "origin", "main");
      git(cwd, "fetch", "--quiet", "origin");
      git(cwd, "remote", "set-head", "origin", "main");
      // Drop local main (the local branch never had an upstream) so the
      // origin/main candidate is the first one that resolves.
      git(cwd, "checkout", "--quiet", "-b", "work");
      git(cwd, "branch", "-D", "main");
      await put(cwd, "a.txt", "two\n");
      gitCommitAll(cwd, "second");

      const result = await resolveDiffBase(cwd, { env: {} });
      expect(result.base).toBe(first);
      expect(result.label).toContain("origin/main");
    });
  });

  test("a bare repository with only a local main uses main as the fallback base", async () => {
    await inTemp(async (cwd) => {
      const { first } = await repoWithCommits(cwd);
      // Work on a side branch while main stays at the first commit, so the
      // merge-base with main is observably the first commit.
      git(cwd, "checkout", "--quiet", "-b", "work");
      git(cwd, "branch", "-f", "main", first);
      const result = await resolveDiffBase(cwd, { env: {} });
      expect(result.base).toBe(first);
      expect(result.label).toBe("merge-base main");
    });
  });

  test("no candidate refs at all falls back to HEAD with an explanatory label", async () => {
    await inTemp(async (cwd) => {
      gitInit(cwd);
      git(cwd, "symbolic-ref", "HEAD", "refs/heads/trunk");
      await put(cwd, "a.txt", "one\n");
      gitCommitAll(cwd, "first");
      const result = await resolveDiffBase(cwd, { env: {} });
      expect(result).toEqual({
        base: "HEAD",
        label: "HEAD (仅工作树差异；未找到远端基线)",
      });
    });
  });

  test("outside a git repository every probe fails and HEAD is the fallback; explicit refs throw", async () => {
    await inTemp(async (cwd) => {
      const result = await resolveDiffBase(cwd, { env: {} });
      expect(result.base).toBe("HEAD");
      await expect(resolveDiffBase(cwd, { explicit: "HEAD", env: {} })).rejects.toThrow(
        /显式 base 不存在或不是 commit: HEAD/,
      );
    });
  });
});

describe("changedFilesFromGit", () => {
  test("a clean tree reports nothing against HEAD", async () => {
    await inTemp(async (cwd) => {
      await repoWithCommits(cwd);
      await expect(changedFilesFromGit(cwd)).resolves.toEqual([]);
      await expect(changedFilesFromGit(cwd, { base: "HEAD" })).resolves.toEqual([]);
    });
  });

  test("modified, staged, deleted and untracked files are all reported", async () => {
    await inTemp(async (cwd) => {
      gitInit(cwd);
      await put(cwd, "tracked.txt", "x\n");
      await put(cwd, "deleted.txt", "x\n");
      gitCommitAll(cwd);
      await put(cwd, "tracked.txt", "changed\n");
      await put(cwd, "staged.txt", "staged\n");
      git(cwd, "add", "staged.txt");
      rmSync(path.join(cwd, "deleted.txt"));
      await put(cwd, "untracked.txt", "new\n");
      const changed = await changedFilesFromGit(cwd);
      expect([...changed].sort()).toEqual(
        ["deleted.txt", "staged.txt", "tracked.txt", "untracked.txt"].sort(),
      );
    });
  });

  test("renames surface as a deletion plus an addition", async () => {
    await inTemp(async (cwd) => {
      gitInit(cwd);
      await put(cwd, "old-name.txt", "x\n");
      gitCommitAll(cwd);
      git(cwd, "mv", "old-name.txt", "new-name.txt");
      const changed = await changedFilesFromGit(cwd);
      expect([...changed].sort()).toEqual(["new-name.txt", "old-name.txt"]);
    });
  });

  test("filenames with spaces and unicode survive NUL-delimited parsing", async () => {
    await inTemp(async (cwd) => {
      gitInit(cwd);
      await put(cwd, "seed.txt", "x\n");
      gitCommitAll(cwd);
      await put(cwd, "file with spaces.txt", "x\n");
      await put(cwd, "ünïcode-文件.txt", "x\n");
      const changed = await changedFilesFromGit(cwd);
      expect([...changed].sort()).toEqual(["file with spaces.txt", "ünïcode-文件.txt"].sort());
    });
  });

  test("a non-HEAD base diffs against that commit, including committed changes", async () => {
    await inTemp(async (cwd) => {
      const { first } = await repoWithCommits(cwd);
      const changed = await changedFilesFromGit(cwd, { base: first });
      expect([...changed].sort()).toEqual(["a.txt", "b.txt"]);
    });
  });

  test("ignored files are not reported as untracked", async () => {
    await inTemp(async (cwd) => {
      gitInit(cwd);
      await put(cwd, ".gitignore", "ignored.log\n");
      await put(cwd, "seed.txt", "x\n");
      gitCommitAll(cwd);
      await put(cwd, "ignored.log", "noisy\n");
      await expect(changedFilesFromGit(cwd)).resolves.toEqual([]);
    });
  });

  test("an invalid base rejects with the failing git command", async () => {
    await inTemp(async (cwd) => {
      await repoWithCommits(cwd);
      // diff 失败会让 Promise.all 提前拒绝。并行的 ls-files 仍占用 Windows 工作目录，
      // 必须等本次调用启动的所有真实进程关闭，再交给 inTemp 清理。
      const children = vi.mocked(spawn).mockClear();
      const changes = changedFilesFromGit(cwd, { base: "no-such-base" });
      const closed = children.mock.results.map(({ value }) => once(value, "close"));
      try {
        await expect(changes).rejects.toThrow(
          /git diff --no-renames --name-only -z no-such-base failed/,
        );
      } finally {
        await Promise.all(closed);
      }
    });
  });

  test("files changed in subdirectories are reported repo-relative", async () => {
    await inTemp(async (cwd) => {
      gitInit(cwd);
      await put(cwd, "deep/nested/file.ts", "v1\n");
      gitCommitAll(cwd);
      await put(cwd, "deep/nested/file.ts", "v2\n");
      await put(cwd, "deep/other.ts", "new\n");
      const changed = await changedFilesFromGit(cwd);
      expect([...changed].sort()).toEqual(["deep/nested/file.ts", "deep/other.ts"]);
    });
  });
});
