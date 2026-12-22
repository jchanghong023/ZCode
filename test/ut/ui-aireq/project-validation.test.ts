import { describe, expect, it } from "bun:test";
import { materialName } from "../../../packages/ui/src/aireq/documents/materialName.js";
import { documentLinkCommand } from "../../../packages/ui/src/aireq/proposals/document-link-command.js";
import { validateRepository } from "../../../packages/ui/src/aireq/settings/projectValidation.js";

const repoError =
  "请输入含主机的 HTTP(S)、SSH、git URL 或 user@host:path 远程仓库地址；不支持本地路径。";
const branchError = "请输入有效的默认分支名称。";
const dirError = "请输入项目工作目录的绝对路径。";
const okRepo = "https://example.test/team/repo.git";
const okBranch = "main";
const okDir = "/srv/team/repo";

describe("validateRepository work directory", () => {
  it.each([
    ["relative/path", dirError],
    ["", dirError],
    ["   ", dirError],
    ["/", dirError],
    ["//", dirError],
    ["C:\\", dirError],
    ["C:/", dirError],
    ["C:", dirError],
    ["/srv/repo", dirError],
    ["/srv/repo\nnext", dirError],
  ])("rejects %j", (dir, message) => {
    expect(validateRepository(okRepo, okBranch, dir).workDirectory).toBe(message);
  });

  it.each(["/srv/repo", "C:\\team\\repo", "d:/team/repo", "  /srv/repo  ", "C:\\team\\repo\\"])(
    "accepts %j",
    (dir) => {
      expect(validateRepository(okRepo, okBranch, dir).workDirectory).toBeUndefined();
    },
  );

  it("work-directory-only mode still validates the directory", () => {
    expect(validateRepository("", "", "relative", false)).toEqual({ workDirectory: dirError });
    expect(validateRepository("garbage", "..bad..", okDir, false)).toEqual({});
  });
});

describe("validateRepository remote", () => {
  it.each([
    okRepo,
    "http://git.example.test/repo.git",
    "ssh://git@example.test/team/repo.git",
    "git://example.test/repo.git",
    "git@example.test:team/repo.git",
    "  https://example.test/repo.git  ",
  ])("accepts %j", (repo) => {
    expect(validateRepository(repo, okBranch, okDir).repository).toBeUndefined();
  });

  it.each([
    "",
    "   ",
    "/local/path/repo.git",
    "./relative/repo",
    "C:\\repos\\repo",
    "https://",
    "https://user:secret@example.test/repo.git",
    "ftp://example.test/repo.git",
    "example.test/repo.git",
    "@host:path",
    "user@host:",
    "user@:path",
    "user@host:path with space",
    "https://exa mple.test/repo.git",
  ])("rejects %j", (repo) => {
    expect(validateRepository(repo, okBranch, okDir).repository).toBe(repoError);
  });

  it("URL with username but no password is accepted, password rejected even encoded", () => {
    expect(validateRepository("https://token@example.test/r.git", okBranch, okDir)).toEqual({});
    expect(
      validateRepository("https://user:p%40ss@example.test/r.git", okBranch, okDir).repository,
    ).toBe(repoError);
  });
});

describe("validateRepository branch", () => {
  it.each(["main", "feature/login-v2", "release/2026.11", "  main  "])("accepts %j", (branch) => {
    expect(validateRepository(okRepo, branch, okDir).branch).toBeUndefined();
  });

  it.each([
    "",
    "   ",
    "-main",
    "/main",
    "main/",
    "main.",
    "feat..x",
    "feat@{x}",
    "feat lock",
    "feat~1",
    "feat^2",
    "feat:1",
    "feat?",
    "feat*",
    "feat[1]",
    "feat\\win",
    "main.lock",
    "release/main.lock",
    "a//b",
    "@",
    ".hidden/branch",
    "a/.hidden",
    "尾.lock ",
  ])("rejects %j", (branch) => {
    expect(validateRepository(okRepo, branch, okDir).branch).toBe(branchError);
  });

  it("collects all three errors at once", () => {
    expect(validateRepository("nope", "..bad", "relative")).toEqual({
      repository: repoError,
      branch: branchError,
      workDirectory: dirError,
    });
  });
});

describe("documentLinkCommand extended", () => {
  it("unix: strips repeated trailing slashes and quotes only when needed", () => {
    expect(documentLinkCommand("/srv/repo///")).toBe("ln -s /srv/repo/docs/areq ./docs/areq");
    expect(documentLinkCommand("/srv/my repo")).toBe("ln -s '/srv/my repo/docs/areq' ./docs/areq");
    expect(documentLinkCommand("/srv/repo$(rm -rf)")).toBe(
      "ln -s '/srv/repo$(rm -rf)/docs/areq' ./docs/areq",
    );
    expect(documentLinkCommand("/srv/repo`whoami`")).toBe(
      "ln -s '/srv/repo`whoami`/docs/areq' ./docs/areq",
    );
    expect(documentLinkCommand("/srv/team's $(name)/")).toBe(
      "ln -s '/srv/team'\\''s $(name)/docs/areq' ./docs/areq",
    );
  });

  it("unix: rejects relative and empty directories", () => {
    expect(documentLinkCommand("relative/repo")).toBeUndefined();
    expect(documentLinkCommand("./repo")).toBeUndefined();
    expect(documentLinkCommand("")).toBeUndefined();
    expect(documentLinkCommand(undefined)).toBeUndefined();
  });

  it("windows: normalizes slashes, strips trailing backslashes, doubles quotes", () => {
    expect(documentLinkCommand("C:\\team\\repo\\")).toBe(
      "New-Item -ItemType Junction -Path '.\\docs\\areq' -Target 'C:\\team\\repo\\docs\\areq' -ErrorAction Stop",
    );
    expect(documentLinkCommand("D:/team/repo//")).toBe(
      "New-Item -ItemType Junction -Path '.\\docs\\areq' -Target 'D:\\team\\repo\\docs\\areq' -ErrorAction Stop",
    );
    const directory = "C:/team's files/project/";
    expect(documentLinkCommand(directory)).toBe(
      "New-Item -ItemType Junction -Path '.\\docs\\areq' -Target 'C:\\team''s files\\project\\docs\\areq' -ErrorAction Stop",
    );
    expect(validateRepository(okRepo, okBranch, directory)).toEqual({});
    // drive-relative "C:team" is not an absolute windows path
    expect(documentLinkCommand("C:team/repo")).toBeUndefined();
  });
});

describe("materialName", () => {
  it("maps known files in english and falls back to the basename", () => {
    expect(materialName("docs/areq/IR1/requirements.md", false)).toBe("Business requirements");
    expect(materialName("docs/areq/IR1/sr-dependencies.json", false)).toBe("SR dependencies");
    expect(materialName("a/b/SR-001/proposal.md", false)).toBe("SR proposal");
    expect(materialName("a/b/SR-001/design.md", false)).toBe("Technical design");
    expect(materialName("a/b/SR-001/spec.md", false)).toBe("SR specification");
    expect(materialName("a/b/SR-001/tasks.md", false)).toBe("Development tasks");
    expect(materialName("a/b/SR-001/test-plan.md", false)).toBe("Test plan");
    expect(materialName("a/b/custom-notes.md", false)).toBe("custom-notes.md");
    expect(materialName("requirements.md", false)).toBe("Business requirements");
  });

  it("uses chinese names for known files and basename for unknown ones", () => {
    expect(materialName("docs/areq/IR1/requirements.md", true)).toBe("业务需求");
    expect(materialName("docs/areq/IR1/design.md", true)).toBe("技术方案");
    expect(materialName("docs/areq/IR1/spec.md", true)).toBe("SR 需求");
    expect(materialName("docs/areq/IR1/sr-dependencies.json", true)).toBe("SR 依赖");
    expect(materialName("docs/areq/IR1/custom.md", true)).toBe("custom.md");
    expect(materialName("", true)).toBe("");
    expect(materialName("", false)).toBe("");
    expect(materialName("trailing/", false)).toBe("");
  });
});
