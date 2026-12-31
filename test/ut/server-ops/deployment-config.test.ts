import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "bun:test";
import {
  loadDeployment,
  parseDeploymentArgs,
  physicalPath,
  resolveDeployment,
  saveDeploymentConfig,
  validateDeploymentConfig,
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
  expect(parseDeploymentArgs(["--root", "目录 with spaces", "--zone", "red", "--mode", "home"])).toMatchObject({
    root: "目录 with spaces", zone: "red", mode: "home",
  });
  expect(() => parseDeploymentArgs(["--root", "a", "--config", "b"])).toThrow("--root");
  expect(() => parseDeploymentArgs(["--product", "aireq"])).toThrow("无效");
  expect(() => parseDeploymentArgs(["--mode", "home", "--mode", "company"])).toThrow("--mode");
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

it("同一份配置校验与保存不改变已运行的投影，非法候选不覆盖旧值", async () => {
  const base = join(root, "program");
  const selected = join(root, "config and data");
  const args = ["--root", selected];
  const running = await resolveDeployment(args, "prod", base);
  const newConfig = "product: aireq\nzone: red\napiPort: 9541\ncomputer: false\nprofile: glm\n";
  expect(running.computer).toBe(process.platform === "win32");
  expect(await validateDeploymentConfig(args, "prod", base, newConfig)).toMatchObject({
    port: 9541, webPort: 9541, computer: false, profile: "glm",
  });
  expect((await resolveDeployment(args, "prod", base)).port).toBe(9336);
  await saveDeploymentConfig(args, "prod", base, newConfig);
  expect(running.port).toBe(9336);
  expect(await resolveDeployment(args, "prod", base)).toMatchObject({
    port: 9541, computer: false, profile: "glm", cloud: "disabled", appendAdmins: [],
  });
  await expect(saveDeploymentConfig(args, "prod", base, `${newConfig}useClouddragon: true\n`))
    .rejects.toThrow("useClouddragon");
  expect(await readFile(join(selected, "aireq.yaml"), "utf8")).toBe(newConfig);
});

it("保存拒绝家庭区端口冲突、外部交换目录及无效工作目录", async () => {
  const selected = join(root, "family");
  await mkdir(selected);
  await writeFile(join(selected, "not a directory"), "file");
  const base = join(root, "program");
  const args = ["--root", selected];
  const home = "product: aireq\nmode: home\n";
  await expect(saveDeploymentConfig(args, "prod", base, `${home}redApiPort: 9336\n`))
    .rejects.toThrow("redApiPort");
  await expect(saveDeploymentConfig(args, "prod", base, `${home}exchange: ../outside\n`))
    .rejects.toThrow("exchange");
  await expect(saveDeploymentConfig(args, "prod", base, `${home}redWorkspace: not a directory\n`))
    .rejects.toThrow("workspace");
  await expect(readFile(join(selected, "aireq.yaml"))).rejects.toMatchObject({ code: "ENOENT" });
});

it("保存拒绝通过目录链接指向外部的家庭交换目录，并保留原配置", async () => {
  const selected = join(root, "family");
  const external = join(root, "external");
  const original = "product: aireq\nmode: home\napiPort: 9340\n";
  const config = join(selected, "aireq.yaml");
  await mkdir(selected);
  await mkdir(external);
  await writeFile(config, original);
  await symlink(external, join(selected, "exchange-link"), "junction");

  await expect(saveDeploymentConfig(
    ["--root", selected], "prod", join(root, "program"), `${original}exchange: exchange-link\n`,
  )).rejects.toThrow("家庭 exchange 不能使用链接");
  expect(await readFile(config, "utf8")).toBe(original);
});

it("公司配置固定单向传输位置，拒绝工具与日志路径字段，不为云龙失败切换离线云龙", async () => {
  const productRoot = join(root, "company product");
  const args = ["--root", productRoot];
  const base = join(root, "program");
  // This case edits an existing company configuration, not the first-launch hard-link fixture.
  await mkdir(productRoot);
  await writeFile(join(productRoot, "aireq.yaml"), "product: aireq\nmode: company\nzone: yellow\n");
  const candidate = "product: aireq\nmode: company\nzone: yellow\n";
  const saved = await saveDeploymentConfig(args, "prod", base, candidate);
  expect(saved).toMatchObject({ cloud: "real" });
  // 公司传输固定使用 GreeneTransClient 标准安装位置，路径配置项不再是公开契约。
  await expect(saveDeploymentConfig(args, "prod", base, `${candidate}transferTool: ../tool/client\n`))
    .rejects.toThrow("transferTool");
  await expect(saveDeploymentConfig(args, "prod", base, `${candidate}transferLog: transfer/report.log\n`))
    .rejects.toThrow("transferLog");
  await saveDeploymentConfig(args, "prod", base, `${candidate}useClouddragon: false\n`);
  expect((await resolveDeployment(args, "prod", base)).cloud).toBe("disabled");
});

it.each([
  "workspace: yellow/files",
  "workspace: yellow/discussion/work",
  "workspace: yellow/logs",
  "exchange: backups/packages",
  "redWorkspace: red/cache/work",
  "redWorkspace: yellow/work",
  "redWorkspace: exchange/work",
  "workspace: ../team\nredWorkspace: ../team/sub",
  "exchange: .zcode-runtime/dev/exchange",
])("启动、校验及保存均拒绝家庭目录重叠：%s", async (settings) => {
  const base = join(root, "program");
  const args = ["--root", join(root, "family"), "--zone", "yellow"];
  const { configPath } = await resolveDeployment(args, "prod", base);
  const previous = await readFile(configPath, "utf8");
  const source = `product: aireq\nmode: home\n${settings}\n`;
  await expect(validateDeploymentConfig(args, "prod", base, source)).rejects.toThrow("重叠");
  await expect(saveDeploymentConfig(args, "prod", base, source)).rejects.toThrow("重叠");
  expect(await readFile(configPath, "utf8")).toBe(previous);
  await writeFile(configPath, source);
  await expect(resolveDeployment(args, "prod", base)).rejects.toThrow("重叠");
});

it("外部工作目录经链接落入日志目录时不允许保存", async () => {
  const base = join(root, "program");
  const args = ["--root", join(root, "company"), "--zone", "yellow"];
  const yellow = await resolveDeployment(args, "prod", base);
  const logs = join(yellow.root, "logs");
  await mkdir(logs, { recursive: true });
  await symlink(logs, join(root, "alias"), "junction");
  await expect(saveDeploymentConfig(args, "prod", base, "zone: yellow\nworkspace: ../alias/team\n"))
    .rejects.toThrow("日志目录");
});

it("显式开发根不读取或覆盖顶层旧配置，不复用家庭工作目录或交换目录", async () => {
  const base = join(root, "program");
  const args = ["--root", join(root, "family")];
  const family = await resolveDeployment([...args, "--mode", "home"], "prod", base);
  const original = "mode: home\napiPort: 9712\n";
  await writeFile(family.configPath, original);
  const dev = await resolveDeployment(args, "dev", base);
  const other = await resolveDeployment([...args, "--zone", "red"], "dev", base);
  expect(dev.configPath).not.toBe(family.configPath);
  expect(dev.port).not.toBe(9712);
  expect(dev.exchange).not.toBe(family.exchange);
  expect(dev.workspace).not.toBe(family.workspace);
  expect(dev.exchange).toBe(other.exchange);
  expect(dev.workspace).not.toBe(other.workspace);
  await saveDeploymentConfig(args, "dev", base, "mode: home\napiPort: 9713\n");
  expect((await resolveDeployment(args, "dev", base)).port).toBe(9713);
  expect(await readFile(family.configPath, "utf8")).toBe(original);
});

it.runIf(process.platform === "win32" || process.platform === "linux")(
  "离线启动参数不能掩盖文件中不适用的平台配置",
  async () => {
    const base = join(root, "program");
    const windows = process.platform === "win32";
    const args = ["--root", join(root, "managed"), "--mode", "company", "--zone", windows ? "yellow" : "red"];
    const { configPath } = await resolveDeployment(args, "offline", base);
    const original = await readFile(configPath, "utf8");
    const error = windows ? "Windows" : "Linux";
    for (const source of windows ? ["zone: red\n"] : ["zone: yellow\n", "mode: home\nzone: red\n"]) {
      await expect(validateDeploymentConfig(args, "offline", base, source)).rejects.toThrow(error);
      await expect(saveDeploymentConfig(args, "offline", base, source)).rejects.toThrow(error);
      expect(await readFile(configPath, "utf8")).toBe(original);
      await writeFile(configPath, source);
      await expect(resolveDeployment(args, "offline", base)).rejects.toThrow(error);
      await writeFile(configPath, original);
    }
    if (windows) {
      const home = "mode: home\nzone: yellow\nredApiPort: 9674\n";
      const selected = args.slice(0, 2);
      await saveDeploymentConfig(selected, "offline", base, home);
      expect(await resolveDeployment([...selected, "--zone", "red"], "offline", base))
        .toMatchObject({ zone: "red", mode: "home", port: 9674 });
    }
  },
);

it.runIf(process.platform === "linux")("Linux 离线只创建公司红区配置，默认不启用桌面工具", async () => {
  const base = join(root, "program");
  const args = ["--root", join(root, "Linux product")];
  await expect(resolveDeployment([...args, "--mode", "home"], "offline", base)).rejects.toThrow("Linux");
  expect(await resolveDeployment(args, "offline", base)).toMatchObject({
    product: "aireq", zone: "red", mode: "company", cloud: "disabled", computer: false, port: 9336,
  });
});

it("配置文件内容不被 loadDeployment 改写", async () => {
  const path = await writeConfig("zone: red\nprofile: glm\n");
  const before = await readFile(path, "utf8");
  await loadDeployment(path, "prod", root);
  expect(await readFile(path, "utf8")).toBe(before);
});
