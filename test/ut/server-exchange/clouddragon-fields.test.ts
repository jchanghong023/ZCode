import { afterEach, beforeEach, describe, expect, it, vi } from "bun:test";
import {
  cloudDragonProposalFields,
  cloudDragonRequirementDetails,
  cloudProjectSchema,
  cloudRequirementSchema,
  readCloudDragonEditableFields,
  readCloudDragonProjects,
  readCloudDragonRequirements,
  type CloudDragonRequirement,
} from "../../../packages/server/src/aireq/clouddragon.js";

const { execFile } = vi.hoisted(() => ({ execFile: vi.fn() }));
vi.mock("node:child_process", () => ({ execFile }));

const calls: string[][] = [];
let replies: Record<string, unknown> = {};

function requirement(overrides: Record<string, unknown> = {}): CloudDragonRequirement {
  return {
    businessNo: "IR1001",
    name: "示例需求",
    description: "示例说明",
    creator: "creator1",
    submitter: "submitter1",
    createDate: "2026-01-01 01:02:03",
    domain: "900001",
    ...overrides,
  } as CloudDragonRequirement;
}

beforeEach(() => {
  calls.length = 0;
  replies = {};
  vi.stubEnv("ZCODE_CLOUDDRAGON_MODE", "real");
  execFile.mockImplementation((_file: unknown, args: string[], _options: unknown, done: never) => {
    calls.push([...args]);
    const first = args.findIndex((arg) => arg === "project" || arg === "ir" || arg === "comment");
    const command = `${args[first]}.${args[first + 1]}`;
    const data = replies[command];
    if (data === undefined) throw new Error(`意外命令 ${command}`);
    const doneFn = done as (error: null, stdout: Buffer, stderr: Buffer) => void;
    doneFn(null, Buffer.from(JSON.stringify({ ok: true, data })), Buffer.alloc(0));
  });
});
afterEach(() => {
  vi.unstubAllEnvs();
  execFile.mockReset();
});

describe("云龙提案字段投影", () => {
  it("需求域优先使用目录给出的名称，空白和缺失值不生成字段", () => {
    expect(
      cloudDragonProposalFields(requirement({ domain: "900002" }), "  支付域  "),
    ).toMatchObject({
      domain: "  支付域  ",
    });
    expect(cloudDragonProposalFields(requirement({ domain: "900002" }))).toMatchObject({
      domain: "900002",
    });
    expect(cloudDragonProposalFields(requirement({ domain: "  " }), "   ")).not.toHaveProperty(
      "domain",
    );
    expect(
      cloudDragonProposalFields(
        requirement({ priorityLevel: "  ", health_degree: null, creator: "张三" }),
      ),
    ).toEqual({ domain: "900001", creator: "张三" });
  });

  it("标签对象优先名称、标签标题也可识别，空条目被跳过且整组为空时省略", () => {
    expect(
      cloudDragonProposalFields(
        requirement({
          labels: [{ name: " 重点 " }, { title: "紧急" }, null, "普通", 3],
          serviceName: [{ title: "不应作为标题" }],
          sumWorkloadManday: 4.5,
        }),
      ),
    ).toMatchObject({
      labels: [" 重点 ", "紧急", "普通", "3"],
      sumWorkloadManday: 4.5,
    });
    // 非标签列的对象不走 title 分支，整体按显示值序列化。
    const serviceField = cloudDragonProposalFields(
      requirement({ serviceName: [{ title: "对象服务" }] }),
    );
    expect(serviceField.serviceName).toEqual(['{\n  "title": "对象服务"\n}']);
    // null 条目被跳过；只有空白名称的对象没有可用的名称或标题，按整体显示值保留。
    expect(
      cloudDragonProposalFields(requirement({ labels: [null, { name: " " }] })).labels,
    ).toEqual(['{\n  "name": " "\n}']);
    expect(cloudDragonProposalFields(requirement({ labels: [null] }))).not.toHaveProperty("labels");
    expect(cloudDragonProposalFields(requirement({ labels: [] }))).not.toHaveProperty("labels");
  });

  it("非数组对象以可读 JSON 展示，数字和布尔值保持原类型", () => {
    const fields = cloudDragonProposalFields(
      requirement({
        needDevelop: true,
        estimatedWorkloadManday: 0,
        serviceName: { code: "svc", owner: "甲" },
      }),
    );
    expect(fields.needDevelop).toBe(true);
    expect(fields.estimatedWorkloadManday).toBe(0);
    expect(fields.serviceName).toBe('{\n  "code": "svc",\n  "owner": "甲"\n}');
  });
});

describe("云龙详情投影与模式", () => {
  it("详情剔除评论，保留其余字段并把复合值序列化，未定义字段不出条目", () => {
    const details = cloudDragonRequirementDetails(
      requirement({
        description: "正文说明",
        comments: [{ id: "c1" }],
        labels: ["a", "b"],
        customNested: { x: 1 },
        pi: undefined,
      }),
    );
    expect(details.description).toBe("正文说明");
    expect(details.fields).toContainEqual({ name: "businessNo", value: "IR1001" });
    expect(details.fields).toContainEqual({ name: "labels", value: '[\n  "a",\n  "b"\n]' });
    expect(details.fields).toContainEqual({ name: "customNested", value: '{\n  "x": 1\n}' });
    expect(details.fields.some(({ name }) => name === "comments" || name === "pi")).toBe(false);
  });

  it("需求模式接受空标题和可空人员、拒绝错误业务号与数字域，并保留附加 JSON 字段", () => {
    const parsed = cloudRequirementSchema.parse({
      businessNo: "IR42",
      name: null,
      description: "",
      creator: "a",
      submitter: "b",
      delivererOwner: "  owner1 ",
      owner: null,
      createDate: "2026-01-01",
      domain: "900001",
      extraCount: 12,
      extraList: [true, null],
    });
    expect(parsed.delivererOwner).toBe("owner1");
    expect(parsed).toMatchObject({ extraCount: 12, extraList: [true, null] });
    expect(() =>
      cloudRequirementSchema.parse({
        businessNo: "REQ42",
        description: "x",
        creator: "a",
        submitter: "b",
        createDate: "2026-01-01",
        domain: "900001",
      }),
    ).toThrow();
    expect(() =>
      cloudRequirementSchema.parse({
        businessNo: "IR42",
        description: "x",
        creator: "a",
        submitter: "b",
        createDate: "2026-01-01",
        domain: "900a",
      }),
    ).toThrow();
    expect(() =>
      cloudRequirementSchema.parse({
        businessNo: "IR42",
        creator: "a",
        submitter: "b",
        createDate: "2026-01-01",
        domain: "900001",
      }),
    ).toThrow();
  });

  it("项目模式只接受字母开头的稳定编号", () => {
    expect(cloudProjectSchema.parse({ id: "proj-1_a", name: "项目" })).toEqual({
      id: "proj-1_a",
      name: "项目",
    });
    expect(() => cloudProjectSchema.parse({ id: "-proj", name: "项目" })).toThrow();
    expect(() => cloudProjectSchema.parse({ id: "proj/name", name: "项目" })).toThrow();
  });
});

describe("离线云龙项目与需求目录", () => {
  it("项目列表只保留名称含开发且有编号的项目，并以固定过滤参数调用", async () => {
    replies["project.list"] = {
      project: "gmock",
      items: [
        { id: "p1", name: "开发一线" },
        { id: null, name: "开发无编号" },
        { id: "p2", name: "测试项目" },
        { id: "p3", name: "二线开发" },
      ],
    };
    await expect(readCloudDragonProjects()).resolves.toEqual([
      { id: "p1", name: "开发一线" },
      { id: "p3", name: "二线开发" },
    ]);
    expect(calls[0]).toEqual(
      expect.arrayContaining(["project", "list", "--name", "开发", "--compact"]),
    );
    expect(calls[0]).not.toContain("--project");
  });

  it("需求目录跨域展平、修剪域名，空域仍保留空名称映射", async () => {
    const first = requirement();
    const second = requirement({ businessNo: "IR1002", domain: "900002" });
    replies["ir.list"] = {
      project: "proj1",
      domains: [
        { id: "900001", name: "  支付域 ", count: 1, items: [first] },
        { id: "900002", name: "   ", count: 1, items: [second] },
        { id: "900003", name: null, count: 0, items: [] },
      ],
    };
    const result = await readCloudDragonRequirements("proj1");
    expect(result.items.map(({ businessNo }) => businessNo)).toEqual(["IR1001", "IR1002"]);
    expect([...result.domainNames.entries()]).toEqual([
      ["900001", "支付域"],
      ["900002", undefined],
      ["900003", undefined],
    ]);
    expect(calls[0]).toEqual(expect.arrayContaining(["--project", "proj1", "ir", "list", "--all"]));
  });

  it.each([
    {
      label: "重复需求域",
      domains: [
        { id: "900001", name: "甲", count: 0, items: [] },
        { id: "900001", name: "乙", count: 0, items: [] },
      ],
      message: "重复的需求域",
    },
    {
      label: "域条数不一致",
      domains: [{ id: "900001", name: "甲", count: 2, items: [requirement()] }],
      message: "条数不一致",
    },
    {
      label: "条目域不匹配",
      domains: [{ id: "900001", name: "甲", count: 1, items: [requirement({ domain: "900009" })] }],
      message: "与项目需求域不匹配",
    },
    {
      label: "跨域重复业务号",
      domains: [
        { id: "900001", name: "甲", count: 1, items: [requirement()] },
        { id: "900002", name: "乙", count: 1, items: [requirement({ domain: "900002" })] },
      ],
      message: "重复的 IR 业务号",
    },
  ])("$label 时整批拒绝", async ({ domains, message }) => {
    replies["ir.list"] = { project: "proj1", domains };
    await expect(readCloudDragonRequirements("proj1")).rejects.toThrow(message);
  });
});

const target = { projectId: "proj1", irId: "IR1001", domain: "900001" };
function fieldRow(overrides: Record<string, unknown>) {
  return {
    field: "name",
    label: "名称",
    type: "text",
    required: false,
    options: [],
    current: "示例需求",
    ...overrides,
  };
}
function fieldsReply(rows: Record<string, unknown>[], extra: Record<string, unknown> = {}) {
  return {
    business_no: target.irId,
    domain: { id: target.domain, name: "支付域" },
    fields: rows,
    ...extra,
  };
}

describe("可编辑字段目录", () => {
  it("跳过自定义字段、规范别名、修剪空标签，并把多种选项形态统一为值标签对", async () => {
    replies["ir.fields"] = fieldsReply([
      fieldRow({ field: "title", label: "  ", type: "  ", current: "示例需求" }),
      fieldRow({ field: "deil", label: "描述", current: "说明" }),
      fieldRow({ field: "mkscustfield12", label: "自定义" }),
      fieldRow({ field: "hidden", source: "CUSTOM", label: "隐藏" }),
      fieldRow({
        field: "priorityLevel",
        label: "优先级",
        current: "P1",
        options: [
          "P1",
          { value: "P2", label: "二级" },
          { id: 3, name: "三级" },
          { key: "P4", title: "四级" },
          { value: "P5" },
          { value: "", label: "空" },
          9,
          null,
        ],
      }),
    ]);
    const fields = await readCloudDragonEditableFields(target);
    expect(fields.map(({ field }) => field)).toEqual(["name", "description", "priorityLevel"]);
    expect(fields[0]).toMatchObject({ label: "name", type: null });
    expect(fields[2]?.options).toEqual([
      { value: "P1", label: "P1" },
      { value: "P2", label: "二级" },
      { value: "3", label: "三级" },
      { value: "P4", label: "四级" },
      { value: "P5", label: "P5" },
    ]);
  });

  it("需求域当前值按域名称回填选项，健康度无选项时补默认三档，已有选项不被覆盖", async () => {
    replies["ir.fields"] = fieldsReply(
      [
        fieldRow({
          field: "domain",
          label: "需求域",
          current: "900001",
          options: ["支付域", "其他域"],
        }),
        fieldRow({ field: "health_degree", label: "健康度", current: null, options: [] }),
        fieldRow({
          field: "health_degree",
          label: "健康度重复行",
          current: "风险",
          options: [{ value: "risk", label: "已有风险" }],
        }),
      ],
      { domain: { id: "900001", name: "支付域" } },
    );
    // 重复行按字段名后写覆盖前写；最终健康度行自带选项，不应再被默认三档替换。
    const fields = await readCloudDragonEditableFields(target);
    const domain = fields.find(({ field }) => field === "domain");
    expect(domain).toMatchObject({ currentLabel: "支付域" });
    expect(domain?.options).toEqual([
      { value: "其他域", label: "其他域" },
      { value: "900001", label: "支付域" },
    ]);
    expect(fields.find(({ field }) => field === "health_degree")?.options).toEqual([
      { value: "risk", label: "已有风险" },
    ]);

    replies["ir.fields"] = fieldsReply([
      fieldRow({ field: "health_degree", label: "健康度", current: null, options: [] }),
    ]);
    const defaults = await readCloudDragonEditableFields(target);
    expect(defaults[0]?.options).toEqual([
      { value: "正常", label: "正常" },
      { value: "风险", label: "风险" },
      { value: "阻塞", label: "阻塞" },
    ]);
  });

  it("发布与迭代选项合并同步目录中观察到的值，字段目录选项补齐未被使用的配置", async () => {
    const catalogue = new Map([
      [
        "IR2001",
        requirement({
          businessNo: "IR2001",
          pi: "P1",
          piName: "发布一",
          iterateId: "I1",
          iterateName: "迭代一",
        }),
      ],
      [
        "IR2002",
        requirement({
          businessNo: "IR2002",
          pi: "P2",
          piName: " ",
          iterateId: 77,
          iterateName: " ",
        }),
      ],
    ]);
    replies["ir.fields"] = fieldsReply([
      fieldRow({
        field: "pi",
        label: "发布",
        current: "P1",
        options: [
          { value: "P9", label: "发布九" },
          { value: "P1", label: "发布一（目录）" },
        ],
      }),
      fieldRow({
        field: "iterateId",
        label: "迭代",
        current: "I1",
        options: [{ value: "I9", label: "迭代九" }],
      }),
    ]);
    const fields = await readCloudDragonEditableFields(target, catalogue);
    expect(fields.find(({ field }) => field === "pi")?.options).toEqual([
      { value: "P1", label: "发布一（目录）" },
      { value: "P2", label: "P2" },
      { value: "P9", label: "发布九" },
    ]);
    expect(fields.find(({ field }) => field === "iterateId")?.options).toEqual([
      { value: "I1", label: "迭代一" },
      { value: "I9", label: "迭代九" },
    ]);
  });

  it("未声明的布尔字段按字段定义补齐类型，显式类型保持不变", async () => {
    replies["ir.fields"] = fieldsReply([
      fieldRow({ field: "isRelatedDoc", label: "是否需要关联文档", type: "", current: null }),
      fieldRow({ field: "isRelatedArc", label: "是否需要关联架构元素", type: "boolean", current: true }),
      fieldRow({ field: "name", label: "名称", type: "", current: "示例需求" }),
    ]);
    const fields = await readCloudDragonEditableFields(target);
    expect(fields.find(({ field }) => field === "isRelatedDoc")?.type).toBe("boolean");
    expect(fields.find(({ field }) => field === "isRelatedArc")?.type).toBe("boolean");
    expect(fields.find(({ field }) => field === "name")?.type).toBeNull();
  });

  it("字段回执指向别的业务号或需求域时拒绝，不进入后续编辑", async () => {
    replies["ir.fields"] = { ...fieldsReply([fieldRow({})]), business_no: "IR9999" };
    await expect(readCloudDragonEditableFields(target)).rejects.toThrow("字段与当前需求不匹配");
    replies["ir.fields"] = fieldsReply([fieldRow({})], {
      domain: { id: "900002", name: "其他" },
    });
    await expect(readCloudDragonEditableFields(target)).rejects.toThrow("字段与当前需求不匹配");
    expect(calls.every((args) => args.includes("fields"))).toBe(true);
  });
});
