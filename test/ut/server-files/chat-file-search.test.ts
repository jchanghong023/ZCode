import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, expect, it } from "bun:test";
import { searchChatWorkspaceFiles } from "../../../packages/server/src/native/file-search.js";

let root: string;

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "chat-file-search-"));
  const files = [
    "src/mention-scan-source.txt",
    ".github/mention-scan-hidden.txt",
    ".github/node_modules/mention-scan-nested.txt",
    "node_modules/mention-scan-dependency.txt",
    "node_modules_extra/mention-scan-similar.txt",
    ".git/mention-scan-git.txt",
    ".cache/mention-scan-cache.txt",
    "__pycache__/mention-scan-pycache.txt",
  ];
  for (const file of files) {
    const path = join(root, file);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, "mention scan fixture");
  }
  // 与依赖目录同名的普通文件仍然参与搜索。
  await writeFile(join(root, "src", "node_modules"), "regular file");
});

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

it("skips exact version-control, dependency and cache directories but keeps similar names", async () => {
  const results = await searchChatWorkspaceFiles(root, "mention-scan", 100);
  expect(results.map((entry) => entry.relativePath).sort()).toEqual([
    ".github/mention-scan-hidden.txt",
    "node_modules_extra/mention-scan-similar.txt",
    "src/mention-scan-source.txt",
  ]);
  expect(await searchChatWorkspaceFiles(root, "mention-scan-nested", 100)).toEqual([]);
  expect(
    (await searchChatWorkspaceFiles(root, "src/node_modules", 100)).map((entry) => entry.path),
  ).toEqual(["src/node_modules"]);
});

it("keeps the result limit and still rejects a missing root directory", async () => {
  expect(await searchChatWorkspaceFiles(root, "mention-scan", 2)).toHaveLength(2);
  await expect(searchChatWorkspaceFiles(join(root, "missing"), "x", 10)).rejects.toMatchObject({
    code: "ENOENT",
  });
});
