import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

const ir = "IR20990101000001";
const project = "gmockdev01";
const source = "900001";
const target = "900003";
let directory: string;
let database: string;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "zcode-cloud-unit-"));
  database = join(directory, "catalogue.sqlite");
  vi.stubEnv("ZCODE_CLOUDDRAGON_MOCK_DB", database);
  vi.stubEnv("ZCODE_CLOUDDRAGON_MOCK_ACTOR", undefined);
  vi.stubEnv("ZCODE_CLOUDDRAGON_MOCK_DEFER_BUSINESS_NO", undefined);
  vi.stubEnv("ZCODE_CLOUDDRAGON_MOCK_DELETE_UNCONFIRMED", undefined);
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(directory, { recursive: true, force: true });
});

async function invoke(...args: string[]) {
  const argv = process.argv;
  const exitCode = process.exitCode;
  let stdout = "";
  let stderr = "";
  const output = vi.spyOn(process.stdout, "write").mockImplementation((value) => {
    stdout += String(value);
    return true;
  });
  const errors = vi.spyOn(process.stderr, "write").mockImplementation((value) => {
    stderr += String(value);
    return true;
  });
  try {
    process.argv = [...argv.slice(0, 2), ...args];
    process.exitCode = 0;
    // The CLI runs on import, so load it only after argv and output have been isolated.
    vi.resetModules();
    await import("../../../scripts/mock-clouddragon/cli.mjs");
    return { stdout, stderr, status: process.exitCode };
  } finally {
    process.argv = argv;
    process.exitCode = exitCode ?? 0;
    output.mockRestore();
    errors.mockRestore();
  }
}

async function read<T>(...args: string[]): Promise<T> {
  const result = await invoke("--compact", ...args);
  expect(result.status, result.stderr).toBe(0);
  expect(result.stderr).toBe("");
  const envelope: { ok: boolean; data: T } = JSON.parse(result.stdout);
  expect(envelope.ok).toBe(true);
  return envelope.data;
}

async function reject(status: number, type: string, message: string, ...args: string[]) {
  const result = await invoke(...args);
  expect(result.stdout).toBe("");
  expect(result.status).toBe(status);
  expect(JSON.parse(result.stderr)).toEqual({ ok: false, error: { type, message } });
}

type RecordData = Record<string, unknown> & { id: string; businessNo: string };
type Update = {
  business_no: string;
  item_id: string;
  changed: object;
  before: object;
  ir: RecordData;
};
type Domain = { id: string; name: string };
type DomainPage = Domain & {
  count: number;
  page: number | null;
  total: number | null;
  next_page: number | null;
  items: RecordData[];
};
type Comment = { id: string; detail: string; type?: string; display_author?: string };

const show = async (number = ir, ...args: string[]) =>
  (await read<{ ir: RecordData }>("ir", "show", number, ...args)).ir;
const update = (...args: string[]) => read<Update>("ir", "update", ir, ...args);
const list = (...args: string[]) =>
  read<{ project: string; domains: DomainPage[] }>("ir", "list", ...args);
const comments = (...args: string[]) =>
  read<{ project: string; domain: string; business_no: string; items: Comment[] }>(
    "comment",
    "list",
    ir,
    ...args,
  );

function databaseSql(sql: string) {
  using db = new Database(database);
  db.exec(sql);
}

test("帮助区分全局、资源与动作，版本输出不依赖目录", async () => {
  const global = await invoke("-h");
  expect(global).toMatchObject({ status: 0, stderr: "" });
  expect(global.stdout.split("\n")).toEqual(
    expect.arrayContaining([
      "clouddragon <资源> <动作> [选项]",
      "domain list",
      "ir list [--domain VALUE] [--process VALUE] [--page VALUE] [--page-size VALUE] [--all]",
      "comment delete <IR> <评论ID> [--domain VALUE] [--type VALUE]",
      "全局选项  --project ID或URL  --timeout SECONDS  --compact  --debug  --help  --version",
    ]),
  );

  const scoped = await invoke("comment", "--help");
  expect(scoped).toMatchObject({ status: 0, stderr: "" });
  expect(scoped.stdout.split("\n").slice(1, -2)).toEqual([
    "comment list <IR> [--domain VALUE]",
    "comment add <IR> <正文> [--domain VALUE]",
    "comment delete <IR> <评论ID> [--domain VALUE] [--type VALUE]",
  ]);
  const action = await invoke("comment", "add", "--help");
  expect(action).toMatchObject({ status: 0, stderr: "" });
  expect(action.stdout.split("\n").slice(1, -2)).toEqual([
    "comment add <IR> <正文> [--domain VALUE]",
  ]);
  await reject(2, "ArgumentError", "未知命令。", "domain", "show", "--help");
  expect(await invoke("--version")).toEqual({
    status: 0,
    stderr: "",
    stdout: "clouddragon (offline mock) 1.0\n",
  });
});

test.each<{ args: string[]; message: string }>([
  { args: ["ir"], message: "未知或缺少命令。使用 --help 查看用法。" },
  { args: ["ir", "show"], message: "ir show 需要 1 个位置参数。" },
  { args: ["ir", "show", ir, "--all"], message: "ir show 不接受 --all。" },
  {
    args: ["ir", "show", ir, "--domain", source, "--domain", target],
    message: "此命令只能指定一个需求域。",
  },
  {
    args: ["ir", "list", "--process", "进行中"],
    message: "invalid process '进行中'; choose from 初始, 分析, 开发, 测试, 完成",
  },
  { args: ["ir", "update", ir, "--priority", "紧急"], message: "未知优先级。" },
  { args: ["ir", "update", ir, "--name", " \t "], message: "IR 名称不能为空。" },
  {
    args: ["ir", "update", ir, "--expected-date", "2099-4-01"],
    message: "日期格式应为 YYYY-MM-DD。",
  },
  {
    args: ["ir", "update", ir, "--expected-date", "2099-13-01"],
    message: "日期格式应为 YYYY-MM-DD。",
  },
  { args: ["ir", "create", "--domain", target], message: "创建 IR 需要 --name 和 --domain。" },
  { args: ["ir", "create", "--name", "未归域需求"], message: "创建 IR 需要 --name 和 --domain。" },
  { args: ["ir", "list", "--all", "--page", "1"], message: "--all 与 --page 互斥。" },
  { args: ["ir", "list", "--page", "1.5"], message: "--page 需要正整数。" },
  { args: ["ir", "list", "--page-size", "9007199254740992"], message: "--page-size 需要正整数。" },
  { args: ["ir", "list", "--page", "0"], message: "--page 需要正整数。" },
  { args: ["ir", "delete", "IR-1", "--domain", source], message: "IR 业务号无效。" },
  { args: ["comment", "add", ir, " \n "], message: "评论正文不能为空。" },
  { args: ["domain", "list", "--project", "https://[invalid"], message: "项目 URL 无效。" },
  {
    args: ["domain", "list", "--project", "https://portal.invalid/groups/projects/gmockdev01"],
    message: "URL 缺少有效项目组 ID。",
  },
  { args: ["domain", "list", "--project", "../gmockdev01"], message: "项目组 ID 无效。" },
  { args: ["domain", "list", "--timeout", "Infinity"], message: "--timeout 需要正数。" },
  { args: ["domain", "list", "--timeout", "0"], message: "--timeout 需要正数。" },
])("参数无效时拒绝命令：$message（$args）", async ({ args, message }) => {
  await reject(2, "ArgumentError", message, ...args);
});

test("项目列表可发现项目；需求域只来自选定项目，默认输出可供人阅读", async () => {
  const projects = await read<{ project: string; items: { id: string; current: boolean }[] }>(
    "project",
    "list",
  );
  expect(projects.project).toBe(project);
  expect(projects.items.filter(({ current }) => current)).toEqual([
    { id: project, name: "协作平台开发", current: true },
  ]);
  expect(projects.items).toContainEqual({ id: "gmocksailor", name: "Sailor开发", current: false });
  const other = await invoke("domain", "list", "--project", "gmockdev02", "--timeout", "0.5");
  const portalDomains = [
    { id: "900002", name: "工作台开发" },
    { id: "900004", name: "物理验证" },
  ];
  expect(other).toEqual({
    status: 0,
    stderr: "",
    stdout:
      JSON.stringify({ ok: true, data: { project: "gmockdev02", items: portalDomains } }, null, 2) +
      "\n",
  });
  await reject(
    1,
    "NotFoundError",
    "找不到项目 gmissing。",
    "domain",
    "list",
    "--project",
    "gmissing",
  );
  await reject(1, "NotFoundError", "找不到需求域 物理验证。", "ir", "list", "--domain", "物理验证");
});

test("换域后原域进展列表不再包含需求，目标域过滤、字段目录和评论都以新归属回读", async () => {
  const original = await show();
  const originalComments = (await comments("--domain", source)).items;
  expect(originalComments[0]?.detail).toContain("需求澄清记录");
  const args = ["--process", "开发", "--all"];
  const before = await list(...args);
  expect(
    before.domains.map(({ id, items }) => [id, items.map(({ businessNo }) => businessNo)]),
  ).toEqual([
    [source, [ir]],
    [target, []],
  ]);
  const moved = await update("--domain", source, "--field", "domain=时序分析");
  expect(moved).toMatchObject({
    item_id: original.id,
    before: { domain: source },
    changed: { domain: target },
  });
  const after = await list(...args);
  expect(
    after.domains.map(({ id, items, count }) => [
      id,
      items.map(({ businessNo }) => businessNo),
      count,
    ]),
  ).toEqual([
    [source, [], 0],
    [target, [ir], 1],
  ]);
  await reject(
    1,
    "NotFoundError",
    `当前项目和需求域中找不到 ${ir}。`,
    "comment",
    "list",
    ir,
    "--domain",
    source,
  );
  expect(await comments("--domain", target)).toEqual({
    project,
    domain: target,
    business_no: ir,
    items: originalComments,
  });
  const metadata = await read<{ domain: Domain; fields: object[] }>(
    "ir",
    "fields",
    ir,
    "--domain",
    target,
  );
  expect(metadata.domain).toEqual({ id: target, name: "时序分析" });
  expect(metadata.fields).toContainEqual(
    expect.objectContaining({
      field: "domain",
      current: target,
      options: ["协作平台开发", "时序分析"],
    }),
  );
});

test("进展回退到初始不增加阶段时间，后续里程碑时间保留并与进展筛选一致", async () => {
  const original = await show();
  const restarted = await update("--process", "初始");
  expect(restarted.before).toEqual({ process: "开发" });
  expect(restarted.changed).toEqual({ process: "初始" });
  expect(restarted.ir).not.toHaveProperty("turnAnalysisTime");
  expect(restarted.ir).not.toHaveProperty("completedDate");
  expect(restarted.ir.completedAnalysisTime).toEqual(original.completedAnalysisTime);

  const analyzed = await update("--field", "process=分析");
  expect(analyzed.ir.modifiedDate).toEqual(expect.any(String));
  expect(analyzed.ir.turnAnalysisTime).toBe(analyzed.ir.modifiedDate);
  expect(analyzed.ir.completedAnalysisTime).toEqual(original.completedAnalysisTime);
  const developed = await update("--process", "开发");
  expect(developed.before).toEqual({ process: "分析" });
  expect(developed.ir.completedAnalysisTime).toBe(developed.ir.modifiedDate);
  expect(developed.ir.turnAnalysisTime).toBe(analyzed.ir.turnAnalysisTime);
  expect(await show()).toEqual(developed.ir);

  const analysis = await list("--domain", source, "--process", "分析", "--page-size", "1");
  expect(analysis.domains[0]).toMatchObject({
    total: 1,
    next_page: null,
    items: [{ businessNo: "IR20990101000003", process: "分析" }],
  });
  const development = await list("--domain", source, "--process", "开发", "--page-size", "1");
  expect(development.domains[0]).toMatchObject({
    total: 1,
    next_page: null,
    items: [developed.ir],
  });
});

test("评论写入保留正文与作者，删除同时匹配归属和类型且兼容旧评论", async () => {
  const existing = (await comments()).items;
  expect(existing[0]?.detail).toContain("需求澄清记录");
  expect(existing[0]).not.toHaveProperty("type");
  const legacyId = existing[0]?.id;
  if (!legacyId) throw new Error("缺少旧目录评论");
  vi.stubEnv("ZCODE_CLOUDDRAGON_MOCK_ACTOR", "a00000987");
  const text = "补充验收清单\n\n请保留此换行。";
  const added = await read<{ comment: Comment }>("comment", "add", ir, text, "--domain", source);
  expect(added).toMatchObject({
    project,
    domain: source,
    business_no: ir,
    comment: {
      type: "comment",
      detail: text,
      display_author: "a00000987",
      createDate: expect.any(String),
    },
  });
  expect((await comments()).items).toEqual([...existing, added.comment]);

  await reject(
    1,
    "NotFoundError",
    "该 IR 下找不到目标评论。",
    "comment",
    "delete",
    "IR20990101000002",
    added.comment.id,
  );
  await reject(
    1,
    "NotFoundError",
    "该 IR 下找不到目标评论。",
    "comment",
    "delete",
    ir,
    added.comment.id,
    "--type",
    "reply",
  );
  expect((await comments()).items).toEqual([...existing, added.comment]);
  expect(await read("comment", "delete", ir, legacyId, "--type", "comment")).toEqual({
    project,
    domain: source,
    business_no: ir,
    id: legacyId,
  });
  await read("comment", "delete", ir, added.comment.id);
  expect((await comments()).items).toEqual(existing.slice(1));
});

test("持久层禁止写入时评论报告未写入，更新报告执行失败，两者回读不残留改动", async () => {
  const original = await show();
  const priorComments = await comments();
  // 用 SQLite 的写入约束复现可读取但不可保存的目录，不替换 CLI 或 DB API。
  databaseSql(`
    CREATE TRIGGER catalogue_readonly BEFORE INSERT ON catalogue
    BEGIN SELECT RAISE(ABORT, 'catalogue writes are disabled'); END;
  `);
  await reject(
    1,
    "CommentNotWritten",
    "catalogue writes are disabled",
    "comment",
    "add",
    ir,
    "未能保存的正文",
  );
  await reject(
    1,
    "ExecutionError",
    "catalogue writes are disabled",
    "ir",
    "update",
    ir,
    "--name",
    "未能保存的改名",
    "--field",
    "domain=时序分析",
  );
  expect(await show(ir, "--domain", source)).toEqual(original);
  expect(await comments()).toEqual(priorComments);
  await reject(
    1,
    "NotFoundError",
    `当前项目和需求域中找不到 ${ir}。`,
    "ir",
    "show",
    ir,
    "--domain",
    target,
  );

  databaseSql("DROP TRIGGER catalogue_readonly");
  const receipt = await update("--name", "恢复写入后的改名");
  expect(receipt.before).toEqual({ name: original.name });
  expect(await show()).toMatchObject({ name: "恢复写入后的改名", domain: source });
});

test("带调试的失败在错误信封后输出诊断，普通语法错误不输出调用栈", async () => {
  const debug = await invoke("--debug", "domain", "list", "--project", "gmissing");
  expect(debug).toMatchObject({ status: 1, stdout: "" });
  const [first, ...stack] = debug.stderr.split("\n");
  expect(JSON.parse(first ?? "{}")).toEqual({
    ok: false,
    error: { type: "NotFoundError", message: "找不到项目 gmissing。" },
  });
  expect(stack.join("\n")).toMatch(/^NotFoundError: 找不到项目 gmissing。\r?\n\s+at /);
  const invalidFlag = await invoke("ir", "list", "--page-size");
  expect(invalidFlag).toMatchObject({ status: 2, stdout: "" });
  expect(JSON.parse(invalidFlag.stderr)).toMatchObject({
    ok: false,
    error: {
      type: "ArgumentError",
      message: expect.stringContaining("--page-size"),
    },
  });
});

test("新需求按指定域和快捷字段保存，延迟回执可按内部 ID 定位且不会污染正文", async () => {
  const name = "延迟编号的验收需求";
  vi.stubEnv("ZCODE_CLOUDDRAGON_MOCK_DEFER_BUSINESS_NO", "1");
  const receipt = await read<{ id: string; business_no: null; ir: RecordData }>(
    "ir",
    "create",
    "--domain",
    "时序分析",
    "--name",
    name,
    "--priority",
    "高",
    "--description",
    "验证跨域分页",
    "--expected-date",
    "2099-03-01",
  );
  expect(receipt).toMatchObject({
    project,
    domain: target,
    business_no: null,
    ir: {
      name,
      warning: expect.stringContaining("回查"),
    },
  });
  const { domains } = await list("--domain", target, "--process", "初始", "--all");
  const found = domains[0]?.items.find(({ id }) => id === receipt.id);
  expect(found).toMatchObject({
    businessNo: expect.stringMatching(/^IR\d+$/),
    name,
    description: "验证跨域分页",
    priorityLevel: "高",
    expectedImplementationDate: "2099-03-01",
    owner: "a00000001",
    creator: "a00000001",
    submitter: "a00000001",
    pi: null,
    piName: null,
  });
  if (!found) throw new Error("无法通过内部 ID 定位新需求");
  expect(found).not.toHaveProperty("warning");
  expect(await show(found.businessNo, "--domain", target)).toEqual(found);

  vi.stubEnv("ZCODE_CLOUDDRAGON_MOCK_DELETE_UNCONFIRMED", "1");
  const deletion = ["ir", "delete", found.businessNo, "--domain", target];
  const accepted = { business_no: found.businessNo, id: found.id, project, domain: target };
  expect(await read(...deletion)).toEqual(accepted);
  expect(await show(found.businessNo)).toEqual(found);
  vi.stubEnv("ZCODE_CLOUDDRAGON_MOCK_DELETE_UNCONFIRMED", undefined);
  expect(await read(...deletion)).toEqual(accepted);
  expect(
    (await list("--domain", target, "--process", "初始", "--all")).domains[0]?.items,
  ).not.toContainEqual(found);
  await reject(
    1,
    "NotFoundError",
    `当前项目和需求域中找不到 ${found.businessNo}。`,
    "ir",
    "show",
    found.businessNo,
  );
});

test("清空负责人不会覆盖当前负责人，未知 PI 不借用其他项目的显示名", async () => {
  const original = await show("IR20990101000002");
  const receipt = await read<Update>(
    "ir",
    "update",
    original.businessNo,
    "--field-json",
    "de=null",
    "--field",
    "pi=201",
  );
  expect(receipt.before).toEqual({ de: "a00000006", pi: "101" });
  expect(receipt.changed).toEqual({ de: null, pi: "201" });
  expect(receipt.ir).toMatchObject({
    de: null,
    delivererOwner: "a00000002",
    pi: "201",
    piName: null,
  });
  expect(await show(original.businessNo)).toEqual(receipt.ir);
  expect(await show("IR20990101000004", "--project", "gmockdev02")).toMatchObject({
    pi: "201",
    piName: "工作台导航",
  });
});

test("通用更新在快捷参数后应用，保存显式时间与 nullable 字段，不为等价清空再次写入", async () => {
  const baseline = await update(
    "--expected-date",
    "2099-03-01",
    "--field",
    "developEndTime=2099-03-01T00:00:00.000Z",
    "--field",
    "testingEndTime=2099-03-01T00:00:00.000Z",
    "--field-json",
    "labels=null",
  );
  expect(baseline.changed).toMatchObject({
    expectedImplementationDate: "2099-03-01",
    labels: null,
  });
  const changed = await update(
    "--name",
    "快捷参数标题",
    "--field",
    "title=最终比较报告",
    "--expected-date",
    "2099-03-02",
    "--field",
    "developEndTime=2099-03-02T10:00:00.000Z",
    "--field-json",
    "testingEndTime=null",
  );
  expect(changed.before).toEqual({
    name: baseline.ir.name,
    expectedImplementationDate: "2099-03-01",
    developEndTime: "2099-03-01T00:00:00.000Z",
    testingEndTime: "2099-03-01T00:00:00.000Z",
  });
  expect(changed.changed).toEqual({
    name: "最终比较报告",
    expectedImplementationDate: "2099-03-02",
    developEndTime: "2099-03-02T10:00:00.000Z",
    testingEndTime: null,
  });

  databaseSql(`
    CREATE TRIGGER catalogue_noop BEFORE INSERT ON catalogue
    BEGIN SELECT RAISE(ABORT, 'unexpected write'); END;
  `);
  const noop = await update(
    "--field-json",
    "labels=[]",
    "--field-json",
    "testingEndTime=null",
    "--name",
    "最终比较报告",
  );
  expect(noop).toEqual({
    business_no: ir,
    item_id: changed.ir.id,
    before: {},
    changed: {},
    ir: changed.ir,
  });
  expect(await show()).toMatchObject({ name: "最终比较报告", labels: null, testingEndTime: null });
});

test("目录升级只给符合当前进展的历史发布需求补阶段时间，其他项目不受迁移影响", async () => {
  const release = "gmocklander";
  const releaseDomain = "900007";
  const records = [
    { id: "9000000101", businessNo: ir, domain: releaseDomain, pi: "301", process: "开发" },
    {
      id: "9000000102",
      businessNo: "IR20990101000002",
      domain: releaseDomain,
      pi: "301",
      process: "完成",
    },
    {
      id: "9000000103",
      businessNo: "IR20990101000003",
      domain: source,
      pi: "301",
      process: "完成",
    },
  ];
  {
    using db = new Database(database, { create: true });
    db.exec("CREATE TABLE catalogue (id INTEGER PRIMARY KEY, data TEXT NOT NULL)");
    db.query("INSERT INTO catalogue (id, data) VALUES (1, ?)").run(
      JSON.stringify({
        projects: [
          {
            id: release,
            name: "Lander开发",
            domains: [{ id: releaseDomain, name: "Lander 版本交付" }],
          },
          { id: project, name: "协作平台开发", domains: [{ id: source, name: "协作平台开发" }] },
        ],
        nextSequence: 4,
        issues: records.map((record) => ({
          record: { ...record, name: "旧目录验收任务", createDate: "2026-11-01 09:00:00" },
          projectId: record.domain === releaseDomain ? release : project,
          comments: [],
        })),
      }),
    );
  }

  const migrated = await list("--project", release, "--all");
  expect(migrated.domains[0]?.items).toMatchObject([
    { businessNo: ir, process: "开发", createDate: "2025-01-31 09:00:00" },
    {
      businessNo: "IR20990101000002",
      process: "完成",
      createDate: "2025-06-30 09:00:00",
      completedDate: "2025-06-30 15:00:00",
    },
  ]);
  expect(migrated.domains[0]?.items[0]).not.toHaveProperty("completedDate");
  const unaffected = await show("IR20990101000003");
  expect(unaffected.createDate).toBe("2026-11-01 09:00:00");
  expect(unaffected).not.toHaveProperty("completedDate");

  const sailor = await list(
    "--project",
    "gmocksailor",
    "--process",
    "完成",
    "--page-size",
    "10",
    "--page",
    "3",
  );
  expect(sailor.domains[0]).toMatchObject({ count: 4, total: 24, page: 3, next_page: null });
  expect(sailor.domains[0]?.items.map(({ process: stage }) => stage)).toEqual([
    "完成",
    "完成",
    "完成",
    "完成",
  ]);
  expect(await list("--project", release, "--all")).toEqual(migrated);
});

test("字段目录把旧门户专属属性列为只读，同批字段校验失败时完整保留旧记录", async () => {
  const legacy = await show();
  {
    using db = new Database(database);
    const row = db.query<{ data: string }, []>("SELECT data FROM catalogue WHERE id = 1").get();
    if (!row) throw new Error("缺少已创建的目录");
    const catalogue: { issues: { record: RecordData }[] } = JSON.parse(row.data);
    const record = catalogue.issues.find(({ record }) => record.businessNo === ir)?.record;
    if (!record) throw new Error("缺少旧目录需求");
    record.portalSyncRevision = "rev428";
    db.query("UPDATE catalogue SET data = ? WHERE id = 1").run(JSON.stringify(catalogue));
  }

  const fields = await read<{ read_only: object[] }>("ir", "fields", ir);
  expect(fields.read_only).toEqual(
    expect.arrayContaining([
      { field: "portalSyncRevision", value: "rev428" },
      { field: "id", value: legacy.id },
    ]),
  );
  const args = [
    "ir",
    "update",
    ir,
    "--field",
    "title=不得提交",
    "--field",
    "mkscustfield48=不得创建",
  ];
  await reject(
    1,
    "CloudDragonError",
    "Cannot edit read-only IR field(s): portalSyncRevision, id.",
    ...args,
    "--field",
    "portalSyncRevision=rev429",
    "--field",
    "id=42",
    "--field",
    "id=43",
  );
  await reject(
    2,
    "ArgumentError",
    "未知字段 serviceNam。",
    ...args,
    "--field",
    "serviceNam=拼错名称",
  );
  await reject(
    2,
    "ArgumentError",
    "字段 relatedOwner 的 JSON 无效。",
    ...args,
    "--field-json",
    "relatedOwner=[",
  );
  await reject(
    2,
    "ArgumentError",
    "--process and IR details must be updated in separate commands",
    ...args,
    "--process",
    "完成",
  );
  expect(await show()).toEqual({ ...legacy, portalSyncRevision: "rev428" });
});

test("新目录记录可追加自定义字段并清空，字段目录和镜像在重新打开后保持一致", async () => {
  const created = await read<{ business_no: string; ir: RecordData }>(
    "ir",
    "create",
    "--domain",
    source,
    "--name",
    "采集验收维度",
  );
  expect(created.business_no).toMatch(/^IR\d+$/);
  expect(created.ir).toMatchObject({ domain: source, process: "初始", priorityLevel: "中" });
  expect(created.ir).not.toHaveProperty("customProps");
  const written = await read<Update>(
    "ir",
    "update",
    created.business_no,
    "--field-json",
    'mkscustfield48=["功能","回归"]',
  );
  expect(written.before).toEqual({ mkscustfield48: null });
  expect(written.changed).toEqual({ mkscustfield48: "功能;回归" });
  expect(await show(created.business_no)).toMatchObject({
    mkscustfield48: "功能;回归",
    customProps: [{ name: "mkscustfield48", value: "功能;回归" }],
  });

  const cleared = await read<Update>(
    "ir",
    "update",
    created.business_no,
    "--field-json",
    "mkscustfield48=[]",
  );
  expect(cleared.before).toEqual({ mkscustfield48: "功能;回归" });
  expect(cleared.changed).toEqual({ mkscustfield48: "" });
  const metadata = await read<{ fields: object[] }>("ir", "fields", created.business_no);
  expect(metadata.fields).toContainEqual(
    expect.objectContaining({
      field: "mkscustfield48",
      source: "CUSTOM",
      current: "",
    }),
  );
  expect(await show(created.business_no)).toMatchObject({
    mkscustfield48: "",
    customProps: [{ name: "mkscustfield48", value: "" }],
  });
});

test("回读未确认区别实际未更新字段、值已相同的字段和成功保存字段", async () => {
  const original = await show();
  // 该离线门户忽略业务编码并已有一个未配置的行业字段。后者提交 null 应视为已确认。
  await reject(
    1,
    "UpdateUnconfirmedError",
    `CloudDragon accepted the update for '${ir}', but the read-back did not confirm: businessCode.`,
    "ir",
    "update",
    ir,
    "--field-json",
    "industry=null",
    "--field",
    "title=回读验收",
    "--field",
    "businessCode=NEW",
  );
  const persisted = await show();
  expect(persisted).toMatchObject({ name: "回读验收", modifiedDate: expect.any(String) });
  expect(persisted.businessCode).toBe(original.businessCode);
  expect(persisted.industry).toBe(original.industry);
  expect(await update("--field-json", "industry=null")).toEqual({
    business_no: ir,
    item_id: original.id,
    changed: {},
    before: {},
    ir: persisted,
  });
});
