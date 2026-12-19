import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

const ir = "IR20990101000001";
let directory: string;
let database: string;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "zcode-field-unit-"));
  database = join(directory, "catalogue.sqlite");
  vi.stubEnv("ZCODE_CLOUDDRAGON_MOCK_DB", database);
  vi.stubEnv("ZCODE_CLOUDDRAGON_MOCK_ACTOR", "a00000999");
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
    process.argv = [...argv.slice(0, 2), "--compact", ...args];
    process.exitCode = 0;
    // A static import would run once, before argv and output have been isolated.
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
  const result = await invoke(...args);
  expect(result.status, result.stderr).toBe(0);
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

type RecordData = Record<string, unknown>;
type Receipt = { ir: RecordData; changed: RecordData; before: RecordData };
type FieldCatalogue = { fields: { field: string; current: unknown }[] };
type DomainList = {
  project: string;
  domains: {
    id: string;
    count: number;
    page: number | null;
    total: number | null;
    next_page: number | null;
    items: { businessNo: string }[];
  }[];
};

const show = async (...args: string[]) =>
  (await read<{ ir: RecordData }>("ir", "show", ir, ...args)).ir;
const update = (...args: string[]) => read<Receipt>("ir", "update", ir, ...args);

function seed(catalogue: object) {
  using db = new Database(database, { create: true });
  db.exec("CREATE TABLE catalogue (id INTEGER PRIMARY KEY, data TEXT NOT NULL)");
  db.query("INSERT INTO catalogue (id, data) VALUES (1, ?)").run(JSON.stringify(catalogue));
}

test("字段文本转换后保留假值，并可清空可选数值与关联人", async () => {
  const numberAndPeople = await update(
    "--field",
    "pmsWorkloadKloc= 1.25 ",
    "--field",
    "relatedOwner= a00000101 ; ; a00000102; ",
    "--field",
    "needBreak=是",
  );
  expect(numberAndPeople.changed).toEqual({
    pmsWorkloadKloc: 1.25,
    relatedOwner: ["a00000101", "a00000102"],
    needBreak: true,
  });
  expect(await show()).toEqual(numberAndPeople.ir);

  const falseAndZero = await update("--field", "needBreak=0", "--field", "pmsWorkloadKloc=0");
  expect(falseAndZero.before).toEqual({ needBreak: true, pmsWorkloadKloc: 1.25 });
  expect(falseAndZero.changed).toEqual({ needBreak: false, pmsWorkloadKloc: 0 });

  const cleared = await update("--field", "pmsWorkloadKloc= ", "--field", "relatedOwner=; ");
  expect(cleared.before).toEqual({ pmsWorkloadKloc: 0, relatedOwner: ["a00000101", "a00000102"] });
  expect(cleared.changed).toEqual({ pmsWorkloadKloc: null, relatedOwner: [] });
  expect(await show()).toMatchObject({ pmsWorkloadKloc: null, relatedOwner: [], needBreak: false });
});

test("自定义字段从旧属性目录读取多选值，写入时修复较旧的镜像", async () => {
  const project = { id: "gmockdev01", name: "协作", domains: [{ id: "900001", name: "协作" }] };
  seed({
    projects: [project],
    nextSequence: 2,
    issues: [
      {
        projectId: project.id,
        record: {
          id: "9000000101",
          businessNo: ir,
          name: "旧需求",
          domain: "900001",
          mkscustfield77: "正式值",
          customProps: [
            { name: "mkscustfield77", value: "过期值" },
            { name: "mkscustfield92", value: ["蓝", "绿"] },
            { name: "来源", value: "保留" },
          ],
        },
        comments: [],
      },
    ],
  });
  const before = await read<FieldCatalogue>("ir", "fields", ir);
  expect(before.fields.filter(({ field }) => field === "mkscustfield77")).toMatchObject([
    { source: "CUSTOM", current: "正式值" },
  ]);
  expect(before.fields).toContainEqual(
    expect.objectContaining({ field: "mkscustfield92", current: "蓝;绿" }),
  );

  const receipt = await update(
    "--field",
    "mkscustfield77=正式值",
    "--field-json",
    'mkscustfield92=["绿"]',
  );
  expect(receipt.before).toEqual({ mkscustfield77: "正式值", mkscustfield92: ["蓝", "绿"] });
  expect(receipt.changed).toEqual({ mkscustfield77: "正式值", mkscustfield92: "绿" });
  expect(await show()).toMatchObject({
    mkscustfield77: "正式值",
    mkscustfield92: "绿",
    customProps: [
      { name: "mkscustfield77", value: "正式值" },
      { name: "mkscustfield92", value: "绿" },
      { name: "来源", value: "保留" },
    ],
  });
});

test.each([
  ["缺少值分隔符", "--field", "needBreak", "--field 需要 KEY=VALUE。"],
  ["必填标题只有空白", "--field", "title=  ", "字段 title 的值无效（string）。"],
  ["详情不可置空", "--field-json", "deil=null", "字段 deil 的值无效（string）。"],
  [
    "健康状态不在候选项",
    "--field",
    "health_degree=未知",
    "字段 health_degree 的值无效（string）。",
  ],
  [
    "工时超出有限数范围",
    "--field",
    "estimatedWorkloadManday=1e999",
    "字段 estimatedWorkloadManday 的值无效（number）。",
  ],
  [
    "人选必须以数组提交",
    "--field-json",
    'relatedOwner="某人"',
    "字段 relatedOwner 的值无效（array）。",
  ],
  ["布尔字段不接受任意文本", "--field", "needBreak=也许", "字段 needBreak 的值无效（boolean）。"],
  [
    "自定义多选拒绝非字符串选项",
    "--field-json",
    'mkscustfield1=["选项一",2]',
    "字段 mkscustfield1 的多选值需要 JSON 字符串数组。",
  ],
])("%s，拒绝时不写入同批合法字段", async (_case, flag, assignment, message) => {
  const before = await show();
  await reject(
    2,
    "ArgumentError",
    message,
    "ir",
    "update",
    ir,
    "--field",
    "serviceName=不应写入",
    flag,
    assignment,
  );
  expect(await show()).toEqual(before);
});

test("无更新项、非法目标域和不存在的日历日期均不修改原需求", async () => {
  const before = await show();
  await reject(2, "ArgumentError", "至少需要一个更新字段。", "ir", "update", ir);
  await reject(
    1,
    "NotFoundError",
    "找不到需求域 物理验证。",
    "ir",
    "update",
    ir,
    "--field",
    "domain=物理验证",
    "--field",
    "serviceName=不应写入",
  );
  await reject(
    2,
    "ArgumentError",
    "日期格式应为 YYYY-MM-DD。",
    "ir",
    "update",
    ir,
    "--expected-date",
    "2099-02-29",
  );
  expect(await show()).toEqual(before);
});

test("PI 更改可关联同项目其他域的显示名，并在解除关联时清除显示名", async () => {
  const assigned = await update("--field", "pi=102");
  expect(assigned.before).toEqual({ pi: "101" });
  expect(assigned.changed).toEqual({ pi: "102" });
  expect(assigned.ir).toMatchObject({ pi: "102", piName: "时序签核" });
  expect(await show()).toEqual(assigned.ir);

  const removed = await update("--field-json", "pi=null");
  expect(removed.before).toEqual({ pi: "102" });
  expect(removed.changed).toEqual({ pi: null });
  expect(await show()).toMatchObject({ pi: null, piName: null });
});

test("项目 URL、重复域别名及进展筛选先于分页，空域仍原位返回", async () => {
  const args = [
    "ir",
    "list",
    "--project",
    "https://portal.invalid/groups/project/gmockdev01/irs",
    "--domain",
    "时序分析",
    "--domain",
    "900001",
    "--domain",
    "900003",
    "--process",
    "测试",
    "--page-size",
    "1",
  ];
  const first = await read<DomainList>(...args);
  expect(first).toMatchObject({
    project: "gmockdev01",
    domains: [
      { id: "900001", count: 0, page: 1, total: 0, next_page: null, items: [] },
      {
        id: "900003",
        count: 1,
        page: 1,
        total: null,
        next_page: 2,
        items: [{ businessNo: "IR20990101000006", process: "测试" }],
      },
    ],
  });
  const second = await read<DomainList>(...args, "--page", "2");
  expect(second.domains[1]).toMatchObject({
    count: 1,
    page: 2,
    total: null,
    items: [{ businessNo: "IR20990101000007", process: "测试" }],
  });
});

test("旧目录补齐发布项目和样例创建日期，不覆盖自定义日期或已保存的阶段时间", async () => {
  const project = {
    id: "gmocklander",
    name: "Lander开发",
    domains: [{ id: "900007", name: "Lander 版本交付" }],
  };
  const existing = {
    name: "旧验收需求",
    domain: "900007",
    process: "完成",
    pi: "301",
    piName: "20250630",
  };
  seed({
    projects: [project],
    nextSequence: 3,
    issues: [
      {
        projectId: project.id,
        comments: [],
        record: {
          ...existing,
          id: "9000000101",
          businessNo: ir,
          createDate: "2026-11-01 09:00:00",
          completedDate: "2026-12-12 18:42:00",
        },
      },
      {
        projectId: project.id,
        comments: [],
        record: {
          ...existing,
          id: "9000000102",
          businessNo: "IR20990101000002",
          createDate: "2024-01-12 11:00:00",
        },
      },
    ],
  });
  const projects = await read<{ items: { id: string; current: boolean }[] }>(
    "project",
    "list",
    "--name",
    "SAILOR",
    "--project",
    "gmocklander",
  );
  expect(projects.items).toEqual([{ id: "gmocksailor", name: "Sailor开发", current: false }]);

  const lander = await read<DomainList>(
    "ir",
    "list",
    "--project",
    project.id,
    "--process",
    "完成",
    "--all",
  );
  expect(lander.domains).toMatchObject([
    {
      count: 2,
      items: [
        { businessNo: ir, createDate: "2025-01-31 09:00:00", completedDate: "2026-12-12 18:42:00" },
        { businessNo: "IR20990101000002", createDate: "2024-01-12 11:00:00" },
      ],
    },
  ]);
  expect(lander.domains[0]?.items[1]).not.toHaveProperty("completedDate");

  const sailorArgs = ["ir", "list", "--project", "gmocksailor", "--all"];
  const sailor = await read<DomainList>(...sailorArgs);
  expect(sailor.domains[0]?.items).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ piName: "2026.Q4", process: "初始" }),
      expect.objectContaining({
        piName: "2026.Q4",
        process: "测试",
        turnTestTime: expect.any(String),
      }),
      expect.objectContaining({
        piName: "2026.Q3",
        process: "完成",
        completedDate: "2026-08-21 15:00:00",
      }),
    ]),
  );
  const identities = sailor.domains.flatMap(({ items }) =>
    items.map(({ businessNo }) => businessNo),
  );
  expect(identities).not.toContain(ir);
  expect(identities).not.toContain("IR20990101000002");
  expect(new Set(identities).size).toBe(identities.length);
  expect(await read<DomainList>(...sailorArgs)).toEqual(sailor);
});
