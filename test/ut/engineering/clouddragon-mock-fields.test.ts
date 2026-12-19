import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, test } from "vitest";

const cli = fileURLToPath(new URL("../../../scripts/mock-clouddragon/cli.mjs", import.meta.url));
const ir = "IR20990101000001";
let directory: string;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "zcode-clouddragon-fields-"));
});

afterEach(() => {
  rmSync(directory, { recursive: true, force: true });
});

function invoke(...args: string[]) {
  const result = spawnSync(process.execPath, [cli, "--compact", ...args], {
    encoding: "utf8",
    env: { ...process.env, ZCODE_CLOUDDRAGON_MOCK_DB: join(directory, "clouddragon.sqlite") },
  });
  if (result.error) throw result.error;
  return result;
}

function command(action: string, ...args: string[]) {
  return invoke("ir", action, ir, ...args);
}

function readCommand(...args: string[]) {
  const result = invoke(...args);
  expect(result.status, result.stderr).toBe(0);
  return JSON.parse(result.stdout).data;
}

function read(action: string, ...args: string[]) {
  return readCommand("ir", action, ir, ...args);
}

function expectError(status: number, type: string, action: string, ...args: string[]) {
  const result = command(action, ...args);
  expect(result.status, result.stderr).toBe(status);
  const failure = JSON.parse(result.stderr);
  expect(failure).toMatchObject({ ok: false, error: { type } });
  return failure.error.message;
}

test("字段目录与通用更新从不同进程回读同一 IR", () => {
  const original = read("show").ir;
  const labels = [{ id: "900001", title: "需求", category: "domain" }];
  const board = { family: "演示芯片", revision: 2 };
  const updated = read(
    "update",
    "--domain",
    "协作平台开发",
    "--field",
    "title=离线更新",
    "--field",
    "deil=描述=内容",
    "--field",
    "needBreak=true",
    "--field-json",
    'mkscustfield1=["选项一","选项二"]',
    "--field-json",
    "estimatedWorkloadManday=2.5",
    "--field-json",
    `board=${JSON.stringify(board)}`,
    "--field-json",
    `labels=${JSON.stringify(labels)}`,
    "--field-json",
    'serviceName="前一次"',
    "--field",
    "serviceName=最终值",
  );
  expect(updated).toMatchObject({
    business_no: original.businessNo,
    item_id: original.id,
    before: { name: original.name, labels: original.labels },
  });
  expect(updated.changed).toEqual({
    name: "离线更新",
    description: "描述=内容",
    needBreak: true,
    mkscustfield1: "选项一;选项二",
    estimatedWorkloadManday: 2.5,
    board,
    labels,
    serviceName: "最终值",
  });
  const persisted = read("show").ir;
  expect(persisted).toMatchObject({
    ...updated.changed,
    modifiedDate: expect.any(String),
    customProps: [...original.customProps, { name: "mkscustfield1", value: "选项一;选项二" }],
  });
  const fields = read("fields", "--domain", "900001");
  expect(fields).toMatchObject({
    business_no: ir,
    item_id: original.id,
    domain: { id: "900001", name: "协作平台开发" },
    count: fields.fields.length,
    read_only_count: fields.read_only.length,
  });
  expect(fields.fields).toEqual(
    expect.arrayContaining([
      {
        field: "name",
        portal_field: "title",
        label: "标题",
        source: "SYSTEM",
        type: "",
        required: true,
        options: [],
        current: "离线更新",
      },
      expect.objectContaining({ field: "priorityLevel", options: ["高", "中", "低"] }),
      {
        field: "mkscustfield1",
        portal_field: "mkscustfield1",
        label: "mkscustfield1",
        source: "CUSTOM",
        type: "3",
        required: false,
        options: ["选项一", "选项二"],
        current: "选项一;选项二",
      },
    ]),
  );
  expect(fields.read_only).toEqual(
    expect.arrayContaining([
      { field: "id", value: original.id },
      { field: "sumWorkloadManday", value: original.sumWorkloadManday },
    ]),
  );
  expect(
    read(
      "update",
      "--field-json",
      `labels=${JSON.stringify(labels)}`,
      "--field",
      "mkscustfield1=选项一;选项二",
    ),
  ).toEqual({
    business_no: ir,
    item_id: original.id,
    changed: {},
    before: {},
    ir: persisted,
  });
});

test("只读键、无效 JSON、混合进展更新均在写入前拒绝", () => {
  const original = read("show").ir;
  for (const field of [
    "id",
    "businessNo",
    "creator",
    "modifiedDate",
    "baseline",
    "sumWorkloadManday",
  ]) {
    expect(
      expectError(
        1,
        "CloudDragonError",
        "update",
        "--field",
        "title=不会写入",
        "--field",
        `${field}=改值`,
      ),
    ).toBe(`Cannot edit read-only IR field(s): ${field}.`);
  }
  expectError(2, "ArgumentError", "update", "--field", "unknown=值");
  expectError(2, "ArgumentError", "update", "--field-json", "labels=[");
  expect(
    expectError(
      2,
      "ArgumentError",
      "update",
      "--field",
      "process=测试",
      "--description",
      "混合提交",
    ),
  ).toBe("--process and IR details must be updated in separate commands");
  expect(expectError(2, "ArgumentError", "update", "--field", "process=进行中")).toBe(
    "invalid process '进行中'; choose from 初始, 分析, 开发, 测试, 完成",
  );
  expectError(2, "ArgumentError", "update", "--process", "测试", "--field", "title=混合提交");
  expect(read("show").ir).toEqual(original);

  const next = read("update", "--field", "process=测试");
  expect(next.changed).toEqual({ process: "测试" });
  expect(read("show").ir).toMatchObject({ process: "测试", turnTestTime: next.ir.modifiedDate });
  expect(read("update", "--process", "完成").changed).toEqual({ process: "完成" });
});

test("只差首尾空白的更新返回空回执并保留已存 IR", () => {
  const stored = read("update", "--field", "title=  虚构需求标题  ").ir;
  expect(stored.name).toBe("  虚构需求标题  ");
  const receipt = read("update", "--field", "title=虚构需求标题");
  expect(receipt).toMatchObject({ ir: stored });
  expect(receipt.changed).toEqual({});
  expect(receipt.before).toEqual({});
  expect(read("show").ir).toEqual(stored);
});

test("日期写入以 ISO UTC 零点回读，同日保持不变", () => {
  const dates = ["developEndTime", "testingEndTime", "expectedImplementationDate"];
  read("update", ...dates.flatMap((field) => ["--field", `${field}=2099-03-01T00:00:00.000Z`]));
  const update = read("update", ...dates.flatMap((field) => ["--field", `${field}=2099-03-02`]));
  const storedDates = Object.fromEntries(dates.map((field) => [field, "2099-03-02T00:00:00.000Z"]));
  expect(update.changed).toEqual(storedDates);
  const stored = read("show").ir;
  expect(stored).toMatchObject(storedDates);
  expect(update.ir).toEqual(stored);

  const receipt = read("update", ...dates.flatMap((field) => ["--field", `${field}=2099-03-02`]));
  expect(receipt.changed).toEqual({});
  expect(receipt.before).toEqual({});
  expect(receipt.ir).toEqual(stored);
});

test("IR 和字段目录缺少 labels 时仍可通过 CLI 设置和清空标签", () => {
  const { business_no: created } = readCommand(
    "ir",
    "create",
    "--domain",
    "900001",
    "--name",
    "虚构标签需求",
  );
  const query = (action: string, ...args: string[]) => readCommand("ir", action, created, ...args);
  const initial = query("show").ir;
  const metadata = query("fields");
  expect(initial).not.toHaveProperty("labels");
  expect([...metadata.fields, ...metadata.read_only].map(({ field }) => field)).not.toContain(
    "labels",
  );

  const clearMissing = query("update", "--field-json", "labels=[]");
  expect(clearMissing.changed).toEqual({});
  expect(clearMissing.before).toEqual({});
  expect(clearMissing.ir).toEqual(initial);

  const labels = [{ id: "990099", title: "虚构标签", category: "domain" }];
  expect(query("update", "--field-json", `labels=${JSON.stringify(labels)}`).changed).toEqual({
    labels,
  });
  expect(query("show").ir.labels).toEqual(labels);
  expect(query("fields").fields).toContainEqual(
    expect.objectContaining({ field: "labels", current: labels }),
  );
  expect(query("update", "--field-json", "labels=[]").changed).toEqual({ labels: [] });
  const empty = query("show").ir;
  expect(empty.labels).toEqual([]);
  const clearEmpty = query("update", "--field-json", "labels=[]");
  expect(clearEmpty.changed).toEqual({});
  expect(clearEmpty.before).toEqual({});
  expect(clearEmpty.ir).toEqual(empty);
});

test("忽略的字段报告未确认，同批可写字段仍持久化", () => {
  const original = read("show").ir;
  const ignored = {
    businessCode: "被忽略",
    correspondingCategory: "软件",
    trustCategory: "被忽略",
    verificationPolicy: "被忽略",
    implTracingState: "开发进行中",
    pmsRRNumber: "被忽略",
    industry: "被忽略",
  };
  expect(
    expectError(
      1,
      "UpdateUnconfirmedError",
      "update",
      "--field",
      "serviceName=已写入",
      ...Object.entries(ignored).flatMap(([field, value]) => ["--field", `${field}=${value}`]),
    ),
  ).toContain(`CloudDragon accepted the update for '${ir}', but the read-back did not confirm:`);
  const current = read("show").ir;
  expect(current.serviceName).toBe("已写入");
  for (const field of Object.keys(ignored)) expect(current[field]).toEqual(original[field]);
});

test("换域通过原域定位，通过目标域回读", () => {
  const original = read("show").ir;
  const updated = read("update", "--domain", "900001", "--field", "domain=时序分析");
  expect(updated).toMatchObject({ ir: { domain: "900003" }, changed: { domain: "900003" } });
  expectError(1, "NotFoundError", "show", "--domain", "900001");
  expect(read("show", "--domain", "900003").ir).toMatchObject({
    id: original.id,
    businessNo: original.businessNo,
    domain: "900003",
  });
});

test("人员快捷参数可创建或更新 IR，开发责任人联动在独立进程回读", () => {
  const result = invoke(
    "ir",
    "create",
    "--domain",
    "900001",
    "--name",
    "演示需求",
    "--owner",
    "a00000001",
    "--current-owner",
    "a00000002",
    "--developer",
    "a00000003",
    "--designer",
    "a00000004",
    "--tester",
    "a00000005",
  );
  expect(result.status, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout).data.ir).toMatchObject({
    owner: "a00000001",
    delivererOwner: "a00000002",
    de: "a00000003",
    seId: "a00000004",
    te: "a00000005",
  });

  const updated = read("update", "--developer", "a00000007", "--tester", "a00000008");
  expect(updated.changed).toEqual({ de: "a00000007", te: "a00000008" });
  expect(read("show").ir).toMatchObject({ de: "a00000007", delivererOwner: "a00000007" });

  const explicit = read("update", "--developer", "a00000009", "--current-owner", "a00000006");
  expect(explicit.ir).toMatchObject({ de: "a00000009", delivererOwner: "a00000006" });
});

test("分页缺少总数时继续到空页，按页读取与全量一致", () => {
  const list = (domain: string, ...args: string[]) => {
    const result = invoke("ir", "list", "--domain", domain, "--page-size", "1", ...args);
    expect(result.status, result.stderr).toBe(0);
    return JSON.parse(result.stdout).data.domains[0];
  };
  const reported = list("900001");
  expect(reported).toMatchObject({ total: expect.any(Number), next_page: 2, count: 1 });
  const all = list("900003", "--all");
  expect(all).toMatchObject({ total: null, next_page: null, page: null });
  expect(all.count).toBeGreaterThan(0);
  const paged = [];
  let page = 1;
  for (; page <= all.count; page += 1) {
    const result = list("900003", "--page", String(page));
    expect(result).toMatchObject({ total: null, next_page: page + 1, count: 1 });
    paged.push(...result.items);
  }
  expect(list("900003", "--page", String(page))).toMatchObject({
    total: null,
    next_page: null,
    count: 0,
  });
  expect(paged).toEqual(all.items);
});
