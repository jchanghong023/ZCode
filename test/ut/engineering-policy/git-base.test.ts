import * as childProcess from "node:child_process";
import { once } from "node:events";
import { rmSync } from "node:fs";
import path from "node:path";
import { describe, expect, test, vi } from "bun:test";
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
  const processes = await load<typeof childProcess>();
  return { ...processes, spawn: vi.fn(processes.spawn) };
});

const ZERO = "0".repeat(40);

async function repoWithCommits(cwd: string, branch = "main") {
  gitInit(cwd, branch);
  await put(cwd, "a.txt", "one\n");
  const first = gitCommitAll(cwd, "first");
  await put(cwd, "a.txt", "two\n");
  await put(cwd, "b.txt", "new\n");
  const second = gitCommitAll(cwd, "second");
  return { first, second };
}

describe("resolveDiffBase", () => {
  test("explicit refs accept branch, HEAD and tag, but reject missing refs and non-commits", async () => {
    await inTemp(async (cwd) => {
      const { first, second } = await repoWithCommits(cwd);
      git(cwd, "branch", "base-branch", first);
      git(cwd, "tag", "v1", first);
      const tree = git(cwd, "rev-parse", "HEAD^{tree}");

      for (const [explicit, base] of [
        ["base-branch", first],
        ["HEAD", second],
        ["v1", first],
      ] as const) {
        await expect(resolveDiffBase(cwd, { explicit, env: {} })).resolves.toEqual({
          base,
          label: `merge-base explicit ${explicit}`,
        });
      }
      for (const explicit of ["no-such-ref", ZERO, tree]) {
        await expect(resolveDiffBase(cwd, { explicit, env: {} })).rejects.toThrow(
          `显式 base 不存在或不是 commit: ${explicit}`,
        );
      }
    });
  });

  test("explicit arguments beat ARCHITECTURE_BASE, which is trimmed and takes priority over CI", async () => {
    await inTemp(async (cwd) => {
      const { first, second } = await repoWithCommits(cwd);
      git(cwd, "branch", "env-base", first);
      await expect(
        resolveDiffBase(cwd, {
          env: { ARCHITECTURE_BASE: "  env-base  ", CI_MERGE_REQUEST_DIFF_BASE_SHA: second },
        }),
      ).resolves.toEqual({ base: first, label: "merge-base explicit env-base" });
      await expect(resolveDiffBase(cwd, { env: { ARCHITECTURE_BASE: "nope" } })).rejects.toThrow(
        /显式 base 不存在或不是 commit: nope/,
      );
      await expect(
        resolveDiffBase(cwd, { explicit: "HEAD", env: { ARCHITECTURE_BASE: "no-such-ref" } }),
      ).resolves.toEqual({ base: second, label: "merge-base explicit HEAD" });
    });
  });

  test("CI variables are tried in fixed order, skipping blank and invalid bases", async () => {
    await inTemp(async (cwd) => {
      const { first, second } = await repoWithCommits(cwd);
      const env = {
        ARCHITECTURE_BASE: "   ",
        CI_MERGE_REQUEST_DIFF_BASE_SHA: first,
        CI_MERGE_REQUEST_TARGET_BRANCH_SHA: second,
        CI_COMMIT_BEFORE_SHA: first,
      };
      await expect(resolveDiffBase(cwd, { env })).resolves.toEqual({
        base: first,
        label: `CI_MERGE_REQUEST_DIFF_BASE_SHA ${first}`,
      });
      env.CI_MERGE_REQUEST_DIFF_BASE_SHA = ZERO;
      await expect(resolveDiffBase(cwd, { env })).resolves.toEqual({
        base: second,
        label: `CI_MERGE_REQUEST_TARGET_BRANCH_SHA ${second}`,
      });
      env.CI_MERGE_REQUEST_TARGET_BRANCH_SHA = "missing-ref";
      await expect(resolveDiffBase(cwd, { env })).resolves.toEqual({
        base: first,
        label: `CI_COMMIT_BEFORE_SHA ${first}`,
      });
    });
  });

  test("the tracking upstream wins over origin/HEAD, origin/main and local main", async () => {
    await inTemp(async (cwd) => {
      const { first, second } = await repoWithCommits(cwd, "work");
      const resolve = () => resolveDiffBase(cwd, { env: {} });
      git(cwd, "branch", "main", first);
      await expect(resolve()).resolves.toEqual({ base: first, label: "merge-base main" });

      // Populate local tracking refs directly: finding a base never contacts the remote.
      git(cwd, "remote", "add", "origin", ".");
      git(cwd, "update-ref", "refs/remotes/origin/main", first);
      await expect(resolve()).resolves.toEqual({ base: first, label: "merge-base origin/main" });
      git(cwd, "update-ref", "refs/remotes/origin/trunk", second);
      git(cwd, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/trunk");
      await expect(resolve()).resolves.toEqual({ base: second, label: "merge-base origin/trunk" });
      git(cwd, "branch", "--set-upstream-to=origin/main");
      await expect(resolve()).resolves.toEqual({
        base: first,
        label: "merge-base upstream origin/main",
      });
    });
  });

  test("when no candidate resolves, HEAD is the fallback both inside and outside a repository", async () => {
    await inTemp(async (cwd) => {
      const fallback = { base: "HEAD", label: "HEAD (仅工作树差异；未找到远端基线)" };
      await expect(resolveDiffBase(cwd, { env: {} })).resolves.toEqual(fallback);
      await expect(resolveDiffBase(cwd, { explicit: "HEAD", env: {} })).rejects.toThrow(
        /显式 base 不存在或不是 commit: HEAD/,
      );
      gitInit(cwd, "trunk");
      await put(cwd, "a.txt", "one\n");
      gitCommitAll(cwd);
      await expect(resolveDiffBase(cwd, { env: {} })).resolves.toEqual(fallback);
    });
  });
});

describe("changedFilesFromGit", () => {
  test("reports staged, unstaged, renamed and untracked paths without including ignored files", async () => {
    await inTemp(async (cwd) => {
      gitInit(cwd);
      await put(cwd, ".gitignore", "ignored.log\n");
      await put(cwd, "deleted.txt", "x\n");
      await put(cwd, "old-name.txt", "x\n");
      await put(cwd, "deep/nested/file.ts", "v1\n");
      gitCommitAll(cwd);
      await put(cwd, "ignored.log", "noisy\n");
      await expect(changedFilesFromGit(cwd)).resolves.toEqual([]);

      await put(cwd, "deep/nested/file.ts", "v2\n");
      await put(cwd, "staged.txt", "staged\n");
      git(cwd, "add", "staged.txt");
      git(cwd, "mv", "old-name.txt", "new-name.txt");
      rmSync(path.join(cwd, "deleted.txt"));
      await put(cwd, "deep/other.ts", "new\n");
      await put(cwd, "file with spaces.txt", "x\n");
      await put(cwd, "ünïcode-文件.txt", "x\n");
      expect((await changedFilesFromGit(cwd)).sort()).toEqual([
        "deep/nested/file.ts",
        "deep/other.ts",
        "deleted.txt",
        "file with spaces.txt",
        "new-name.txt",
        "old-name.txt",
        "staged.txt",
        "ünïcode-文件.txt",
      ]);
    });
  });

  test("a valid non-HEAD base includes committed changes; an invalid base reports the failing command", async () => {
    await inTemp(async (cwd) => {
      const { first } = await repoWithCommits(cwd);
      expect((await changedFilesFromGit(cwd, { base: first })).sort()).toEqual(["a.txt", "b.txt"]);

      // diff 失败会让 Promise.all 提前拒绝。并行的 ls-files 仍占用 Windows 工作目录，
      // 必须等本次调用启动的所有真实进程关闭，再交给 inTemp 清理。
      const children = vi.mocked(childProcess.spawn).mockClear();
      const changes = changedFilesFromGit(cwd, { base: "no-such-base" });
      const closed = children.mock.results.map((result) => {
        if (result.type !== "return") throw result.value;
        return once(result.value, "close");
      });
      try {
        await expect(changes).rejects.toThrow(
          /git diff --no-renames --name-only -z no-such-base failed/,
        );
      } finally {
        await Promise.all(closed);
      }
    });
  });
});
