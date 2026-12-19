import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  loadDeployment,
  parseDeploymentArgs,
  physicalPath,
} from "../../../packages/server/src/production/options.js";

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "aireq-config-"));
});

afterEach(async () => {
  vi.restoreAllMocks();
  await rm(root, { recursive: true, force: true });
});

async function writeConfig(content: string | Buffer, name = "aireq.yaml"): Promise<string> {
  const path = join(root, name);
  await writeFile(path, content);
  return path;
}

async function load(content: string, mode: "dev" | "prod" | "offline" = "prod") {
  return loadDeployment(await writeConfig(content), mode, root);
}

it.each(["glm", "a", "a-b_c.d1", "console", "auxiliary", "a..b", "com10", "x".repeat(64)])(
  "接受合法 profile %j",
  async (profile) => {
    expect((await load(`profile: ${profile}\n`)).profile).toBe(profile);
  },
);

it.each([
  "CON",
  "con",
  "con.txt",
  "prn",
  "aux",
  "nul",
  "com0",
  "com1",
  "lpt9.log",
  "a.",
  ".abc",
  "-abc",
  "_abc",
  "Abc",
  "a b",
  "x".repeat(65),
])("拒绝非法或 Windows 保留名 profile %j", async (profile) => {
  await expect(load(`profile: "${profile}"\n`)).rejects.toMatchObject({
    reason: "invalid-configuration",
  });
});

it("文本字段先 trim：host 与 workspace 的首尾空格不保留", async () => {
  const deployment = await load('host: "  127.0.0.1  "\nworkspace: "  ./work dir  "\n');
  expect(deployment.host).toBe("127.0.0.1");
  expect(deployment.workspace).toBe(join(root, "work dir"));
});

it.each([
  ['host: "bad/host"', "host"],
  ["host: 'bad\\host'", "host"],
  ['host: "bad host"', "host"],
  ['workspace: "a\\nb"', "workspace"],
  ['dataDir: "a\\rb"', "dataDir"],
])("拒绝含路径分隔符或换行的配置文本 %s", async (yaml, field) => {
  await expect(load(`${yaml}\n`)).rejects.toThrow(field);
});

it("字段内嵌 Tab 不被 text 校验拒绝（仅禁 CR/LF/NUL）", async () => {
  const deployment = await load('workspace: "./a\\tb"\n');
  expect(deployment.workspace).toBe(join(root, "a\tb"));
});

it("YAML 标签、锚点、别名与非字符串键均被拒绝且不泄漏值", async () => {
  const secret = "profile-secret-marker";
  await expect(load(`profile: &a ${secret}\nworkspace: *a\n`)).rejects.toMatchObject({
    reason: "invalid-yaml",
  });
  await expect(load(`profile: !custom ${secret}\n`)).rejects.toMatchObject({
    reason: "invalid-yaml",
  });
  await expect(load(`1: ${secret}\n`)).rejects.toMatchObject({
    reason: "invalid-configuration",
  });
  await expect(load(`profile: ${secret}\nprofile: glm\n`)).rejects.not.toThrow(secret);
});

it("非 UTF-8 配置字节按 config-unreadable 拒绝", async () => {
  const path = await writeConfig(Buffer.from([0x7a, 0x3a, 0x20, 0xff, 0xfe, 0x0a]));
  await expect(loadDeployment(path, "prod", root)).rejects.toMatchObject({
    reason: "config-unreadable",
  });
});

it("带 BOM 的 UTF-8 配置可正常解析", async () => {
  const path = await writeConfig(
    Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from("zone: red\n")]),
  );
  expect((await loadDeployment(path, "prod", root)).zone).toBe("red");
});

it("开发模式逐项列出被忽略的生产字段，正常模式不提示", async () => {
  const write = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
  await load("profile: glm\ncomputer: true\ndataDir: ./data\nworkspace: ./work\n", "dev");
  const messages = write.mock.calls.map((call) => String(call[0]));
  expect(messages).toEqual([
    expect.stringContaining("开发模式忽略 profile, computer, dataDir, workspace。"),
  ]);

  write.mockClear();
  await load("workspace: ./work\n", "dev");
  expect(write.mock.calls.map((call) => String(call[0]))).toEqual([
    expect.stringContaining("开发模式忽略 workspace。"),
  ]);

  write.mockClear();
  await load("profile: glm\nworkspace: ./work\n", "prod");
  expect(write.mock.calls).toEqual([]);
});

it("离线模式 dataDir 恰为程序目录的父级时允许，指向程序目录自身时拒绝", async () => {
  const base = join(root, "program");
  await mkdir(base, { recursive: true });
  const atParent = join(base, "aireq.yaml");
  await writeFile(atParent, "workspace: ./work\ndataDir: ..\n");
  expect((await loadDeployment(atParent, "offline", base)).root).toBe(root);

  await writeFile(atParent, "workspace: ./work\ndataDir: ../program\n");
  await expect(loadDeployment(atParent, "offline", base)).rejects.toMatchObject({
    reason: "invalid-configuration",
  });
});

it("physicalPath 对不存在的深层路径逐级解析父级真实路径", async () => {
  const real = await realpath(root);
  await expect(physicalPath(join(root, "not-there", "deeper", "leaf.yaml"))).resolves.toBe(
    join(real, "not-there", "deeper", "leaf.yaml"),
  );
  const target = join(root, "real-anchor");
  await mkdir(target);
  const link = join(root, "link-anchor");
  await symlink(target, link, "junction");
  await expect(physicalPath(join(link, "missing", "leaf"))).resolves.toBe(
    join(await realpath(target), "missing", "leaf"),
  );
});

it("parseDeploymentArgs 的等号形式、-h 与帮助后参数行为", () => {
  expect(() => parseDeploymentArgs(["--config=aireq.yaml"])).toThrow("--config");
  expect(() => parseDeploymentArgs(["--zone=red"])).toThrow("zone");
  expect(() => parseDeploymentArgs(["--config", "-x"])).toThrow("--config");
  expect(parseDeploymentArgs(["-h"])).toEqual({ config: undefined, help: true });
  expect(() => parseDeploymentArgs(["--help", "--help"])).toThrow("--config");
  expect(parseDeploymentArgs(["--help", "--config", "a.yaml"])).toEqual({
    config: "a.yaml",
    help: true,
  });
  expect(parseDeploymentArgs(["--config", "a.yaml", "--help"])).toEqual({
    config: "a.yaml",
    help: true,
  });
});

it("配置文件内容不被 loadDeployment 改写", async () => {
  const path = await writeConfig("zone: red\nprofile: glm\n");
  const before = await readFile(path, "utf8");
  await loadDeployment(path, "prod", root);
  expect(await readFile(path, "utf8")).toBe(before);
});
