import { setServiceLogWriter } from "@zcode/services/logger";
import { afterEach, beforeEach, describe, expect, it, vi } from "bun:test";
import { z } from "zod";
import {
  addCloudDragonComment,
  cloudDragonDeleteSupported,
  createCloudDragonRequirement,
  deleteCloudDragonComment,
  deleteCloudDragonRequirement,
  editCloudDragonRequirement,
  readCloudDragonComments,
} from "../../../packages/server/src/aireq/clouddragon.js";
import {
  cloudDragonReporter,
  parseJson,
  runCloudDragon,
  withCloudDragonDiagnostic,
} from "../../../packages/server/src/aireq/clouddragon-cli.js";

const { execFile } = vi.hoisted(() => ({ execFile: vi.fn() }));
vi.mock("node:child_process", () => ({ execFile }));

type Done = (error: unknown, stdout: Buffer, stderr: Buffer) => void;
const calls: string[][] = [];
const logs: { level: string; details: Record<string, unknown> }[] = [];
let handler: (args: string[], done: Done) => void = () => {
  throw new Error("未设置离线云龙回复");
};

const target = { projectId: "proj1", irId: "IR1001", domain: "900001" };
const ir = {
  businessNo: target.irId,
  domain: target.domain,
  name: "原名称",
  description: "说明",
  creator: "creator1",
  submitter: "submitter1",
  createDate: "2026-01-01",
};

function commandOf(args: string[]): string {
  const first = args.findIndex((arg) => arg === "project" || arg === "ir" || arg === "comment");
  return `${args[first]}.${args[first + 1]}`;
}
function reply(data: unknown): string {
  return JSON.stringify({ ok: true, data });
}
function cloud(
  fieldsCurrent: unknown,
  replies: Record<string, unknown>,
  field = "name",
  required = false,
) {
  const portalField = field === "name" ? "title" : field;
  handler = (args, done) => {
    const command = commandOf(args);
    const data =
      command === "ir.fields"
        ? {
            business_no: target.irId,
            domain: { id: target.domain },
            fields: [
              {
                field,
                portal_field: portalField,
                label: "字段",
                type: "",
                required,
                options: [],
                current: fieldsCurrent,
              },
            ],
          }
        : (replies[command] ?? replies[command.split(".")[1]!]);
    if (data === undefined) throw new Error(`意外命令 ${command}`);
    done(null, Buffer.from(typeof data === "string" ? data : reply(data)), Buffer.alloc(0));
  };
}
function updateCalls(): string[][] {
  return calls.filter((args) => commandOf(args) === "ir.update");
}

beforeEach(() => {
  calls.length = 0;
  logs.length = 0;
  handler = () => {
    throw new Error("未设置离线云龙回复");
  };
  vi.stubEnv("ZCODE_CLOUDDRAGON_MODE", "real");
  vi.stubEnv("ZCODE_EMBEDDED_CLOUDDRAGON", "0");
  execFile.mockImplementation((_file: unknown, args: string[], _options: unknown, done: Done) => {
    calls.push([...args]);
    handler([...args], done);
  });
  setServiceLogWriter((level, prefix, entry) => {
    const details = entry?.[1];
    if (prefix.includes("clouddragon") && details && typeof details === "object") {
      logs.push({ level, details: details as Record<string, unknown> });
    }
  });
});
afterEach(() => {
  setServiceLogWriter(undefined);
  vi.unstubAllEnvs();
  execFile.mockReset();
});

describe("字段编辑的写入前拒绝与冲突", () => {
  it("字段不可编辑或元数据当前值已变化时不发起更新", async () => {
    cloud("原名称", { show: { ir: { ...ir, name: "外部名称" } } });
    await expect(
      editCloudDragonRequirement(target, {
        field: "missing",
        value: "新值",
        format: "text",
        expected: "原名称",
      }),
    ).rejects.toThrow("未将该字段标为可编辑");
    await expect(
      editCloudDragonRequirement(target, {
        field: "name",
        value: "新值",
        format: "text",
        expected: "另一旧值",
      }),
    ).resolves.toMatchObject({ status: "conflict", ir: { name: "外部名称" } });
    expect(updateCalls()).toEqual([]);
  });

  it("无效 JSON 和必填字段空值在写入前拒绝", async () => {
    cloud("原名称", {});
    await expect(
      editCloudDragonRequirement(target, {
        field: "name",
        value: "{坏 JSON",
        format: "json",
        expected: "原名称",
      }),
    ).rejects.toThrow("请输入有效的 JSON 值");
    cloud("原名称", {}, "name", true);
    await expect(
      editCloudDragonRequirement(target, {
        field: "name",
        value: "   ",
        format: "text",
        expected: "原名称",
      }),
    ).rejects.toThrow("该字段为必填项");
    expect(updateCalls()).toEqual([]);
  });

  it("进展字段只接受固定阶段并改用专用参数更新", async () => {
    cloud(
      "分析",
      {
        update: {
          ir: { ...ir, process: "开发" },
          before: { process: "分析" },
          changed: { process: "开发" },
        },
      },
      "process",
    );
    await expect(
      editCloudDragonRequirement(target, {
        field: "process",
        value: "进行中",
        format: "text",
        expected: "分析",
      }),
    ).rejects.toThrow("请选择有效的需求进展");
    expect(updateCalls()).toEqual([]);
    await expect(
      editCloudDragonRequirement(target, {
        field: "process",
        value: "开发",
        format: "text",
        expected: "分析",
      }),
    ).resolves.toMatchObject({ status: "confirmed", ir: { process: "开发" } });
    expect(updateCalls()[0]).toEqual(expect.arrayContaining(["--process", "开发"]));
    expect(updateCalls()[0]).not.toContain("--field");
  });

  it("普通人员的新账号必须在白名单内才可进入更新，结构化协作人的原样保留不触发名录查询", async () => {
    cloud("creator1", {}, "owner");
    await expect(
      editCloudDragonRequirement(target, {
        field: "owner",
        value: "newperson1",
        format: "text",
        expected: "creator1",
      }),
    ).rejects.toThrow("已不在系统白名单内");
    expect(updateCalls()).toEqual([]);

    const prior = [
      { account: "keeper1", name: "保留甲" },
      { account: "keeper2", name: "保留乙" },
    ];
    const reordered = [prior[1], prior[0]];
    cloud(
      prior,
      {
        update: {
          ir: { ...ir, relatedOwner: reordered },
          before: { relatedOwner: prior },
          changed: { relatedOwner: reordered },
        },
      },
      "relatedOwner",
    );
    await expect(
      editCloudDragonRequirement(target, {
        field: "relatedOwner",
        value: JSON.stringify(reordered),
        format: "json",
        expected: prior,
      }),
    ).resolves.toMatchObject({ status: "confirmed" });
    expect(updateCalls()[0]).toContain(`relatedOwner=${JSON.stringify(reordered)}`);
  });
});

describe("评论文本投影与并发去重", () => {
  it("兼容多种返回字段名，无效编号归一为空，缺失正文以空串呈现", async () => {
    handler = (_args, done) => {
      done(
        null,
        Buffer.from(
          reply({
            project: target.projectId,
            items: [
              {
                id: "0123456789abcdef0123456789abcdef",
                detail: "第一",
                display_author: "甲",
                createDate: "2026-01-01",
              },
              { id: "bad", content: "第二", displayAuthor: "乙", createTime: "2026-01-02" },
              { body: "第三", author: "丙", created_at: "2026-01-03" },
              { text: "第四", createdAt: "2026-01-04" },
              {},
            ],
          }),
        ),
        Buffer.alloc(0),
      );
    };
    await expect(readCloudDragonComments(target)).resolves.toEqual([
      {
        id: "0123456789abcdef0123456789abcdef",
        body: "第一",
        author: "甲",
        createdAt: "2026-01-01",
      },
      { id: null, body: "第二", author: "乙", createdAt: "2026-01-02" },
      { id: null, body: "第三", author: "丙", createdAt: "2026-01-03" },
      { id: null, body: "第四", createdAt: "2026-01-04" },
      { id: null, body: "" },
    ]);
  });

  it("同一目标的并发读取共用一次调用，不同需求域互不干扰，完成后可重新读取", async () => {
    const pending: Done[] = [];
    execFile.mockImplementation((_file: unknown, args: string[], _options: unknown, done: Done) => {
      calls.push([...args]);
      pending.push(done);
    });
    const first = readCloudDragonComments(target);
    const second = readCloudDragonComments(target);
    const otherDomain = readCloudDragonComments({ ...target, domain: "900002" });
    expect(pending).toHaveLength(2);
    for (const done of pending.splice(0)) {
      done(null, Buffer.from(reply({ items: [] })), Buffer.alloc(0));
    }
    await expect(Promise.all([first, second, otherDomain])).resolves.toEqual([[], [], []]);
    const again = readCloudDragonComments(target);
    expect(pending).toHaveLength(1);
    pending[0]!(null, Buffer.from(reply({ items: [{ detail: "新评论" }] })), Buffer.alloc(0));
    await expect(again).resolves.toEqual([{ id: null, body: "新评论" }]);
  });

  it("新增评论以双横线传递正文、删除先校验编号，均通过离线回执定位", async () => {
    const body = "-以横线开头的\n多行正文";
    handler = (args, done) => {
      const command = commandOf(args);
      if (command === "comment.add") {
        done(null, Buffer.from(reply({ comment: { detail: "服务端正文" } })), Buffer.alloc(0));
      } else {
        done(null, Buffer.from(reply({ project: target.projectId })), Buffer.alloc(0));
      }
    };
    await expect(addCloudDragonComment(target, body)).resolves.toEqual({
      id: null,
      body: "服务端正文",
    });
    const addArgs = calls.find((args) => commandOf(args) === "comment.add")!;
    expect(addArgs).toEqual([
      "--project",
      "proj1",
      "comment",
      "add",
      "--domain",
      "900001",
      "--",
      "IR1001",
      body,
    ]);
    await expect(deleteCloudDragonComment(target, "not-an-id")).rejects.toThrow("评论 ID 无效");
    expect(calls.some((args) => commandOf(args) === "comment.delete")).toBe(false);
    const uuid = "123E4567-E89B-12D3-A456-426614174000";
    await expect(deleteCloudDragonComment(target, uuid)).resolves.toBeNull();
    expect(calls.find((args) => commandOf(args) === "comment.delete")).toEqual(
      expect.arrayContaining(["comment", "delete", "IR1001", uuid, "--domain", "900001"]),
    );
  });
});

function failWith(error: Record<string, unknown>, stderr?: unknown): void {
  handler = (_args, done) => {
    done(
      Object.assign(new Error("离线命令失败"), error),
      Buffer.alloc(0),
      stderr === undefined ? Buffer.alloc(0) : Buffer.from(JSON.stringify(stderr)),
    );
  };
}
const listWith = (items: unknown[]) => ({
  project: target.projectId,
  domains: [{ id: target.domain, name: "支付域", count: items.length, items }],
});

describe("创建与删除的待核对语义", () => {
  it("创建明确被参数拒绝时直接失败且不回查，未知失败或无业务号时保留待核对", async () => {
    failWith({ code: 2 }, { ok: false, error: { type: "ArgumentError", message: "参数错误" } });
    await expect(
      createCloudDragonRequirement({
        projectId: target.projectId,
        domainId: target.domain,
        title: "新需求",
      }),
    ).rejects.toThrow();
    expect(calls.map(commandOf)).toEqual(["ir.create"]);

    calls.length = 0;
    failWith({ code: 1 });
    await expect(
      createCloudDragonRequirement({
        projectId: target.projectId,
        domainId: target.domain,
        title: "新需求",
      }),
    ).resolves.toEqual({ status: "pending" });
    expect(calls.map(commandOf)).toEqual(["ir.create"]);

    calls.length = 0;
    cloud("x", {
      create: { id: "internal-1", business_no: null },
      list: listWith([{ ...ir, id: "internal-1" }]),
    });
    await expect(
      createCloudDragonRequirement({
        projectId: target.projectId,
        domainId: target.domain,
        title: "新需求",
      }),
    ).resolves.toEqual({ status: "confirmed", irId: "IR1001", id: "internal-1" });
    expect(calls.map(commandOf)).toEqual(["ir.create", "ir.list"]);

    calls.length = 0;
    cloud("x", { create: { id: "internal-2", business_no: null }, list: listWith([]) });
    await expect(
      createCloudDragonRequirement({
        projectId: target.projectId,
        domainId: target.domain,
        title: "新需求",
      }),
    ).resolves.toEqual({ status: "pending", id: "internal-2" });
  });

  it("创建回执直接给出业务号时确认，不再回查目录", async () => {
    cloud("x", { create: { id: "internal-3", business_no: "IR1009" } });
    await expect(
      createCloudDragonRequirement({
        projectId: target.projectId,
        domainId: target.domain,
        title: "新需求",
      }),
    ).resolves.toEqual({ status: "confirmed", irId: "IR1009", id: "internal-3" });
    expect(calls.map(commandOf)).toEqual(["ir.create"]);
  });

  it("创建回执的 domain 是对象时仍能确认", async () => {
    cloud("x", {
      create: {
        domain: { id: target.domain, name: "支付域" },
        id: "internal-4",
        business_no: "IR1010",
      },
    });
    await expect(
      createCloudDragonRequirement({
        projectId: target.projectId,
        domainId: target.domain,
        title: "新需求",
      }),
    ).resolves.toEqual({ status: "confirmed", irId: "IR1010", id: "internal-4" });
    expect(calls.map(commandOf)).toEqual(["ir.create"]);
  });

  it("删除仅离线模式可用，目录中消失才确认，仍在或回执不明均保留待核对", async () => {
    expect(cloudDragonDeleteSupported()).toBe(false);
    await expect(deleteCloudDragonRequirement(target)).rejects.toThrow("正式删除接口待正式确认");
    vi.stubEnv("ZCODE_CLOUDDRAGON_MODE", "disabled");
    await expect(deleteCloudDragonRequirement(target)).rejects.toThrow("红区通过交接文件读取需求");
    expect(calls).toEqual([]);
    vi.stubEnv("ZCODE_CLOUDDRAGON_MODE", "mock");
    expect(cloudDragonDeleteSupported()).toBe(true);

    cloud("x", { delete: { id: "internal-1", business_no: target.irId }, list: listWith([]) });
    await expect(deleteCloudDragonRequirement(target)).resolves.toEqual({
      status: "confirmed",
      irId: "IR1001",
    });

    calls.length = 0;
    cloud("x", {
      delete: { id: "internal-1", business_no: target.irId },
      list: listWith([ir]),
    });
    await expect(deleteCloudDragonRequirement(target)).resolves.toEqual({
      status: "pending",
      irId: "IR1001",
    });
    expect(calls.map(commandOf)).toEqual(["ir.delete", "ir.list"]);
  });

  it("删除回执不明但目录无目标时只确认目录事实，明确参数拒绝则不回查", async () => {
    vi.stubEnv("ZCODE_CLOUDDRAGON_MODE", "mock");
    handler = (args, done) => {
      if (commandOf(args) === "ir.delete") {
        done(Object.assign(new Error("退出"), { code: 1 }), Buffer.alloc(0), Buffer.alloc(0));
      } else {
        done(null, Buffer.from(reply(listWith([]))), Buffer.alloc(0));
      }
    };
    await expect(deleteCloudDragonRequirement(target)).resolves.toEqual({
      status: "absent",
      irId: "IR1001",
    });
    expect(calls.map(commandOf)).toEqual(["ir.delete", "ir.list"]);
    expect(logs).toContainEqual({
      level: "info",
      details: expect.objectContaining({
        operation: "ir.delete",
        stage: "readback",
        reason: "requirement-no-longer-listed",
        writeAcknowledged: false,
        outcome: "absent",
      }),
    });

    calls.length = 0;
    failWith({ code: 2 }, { ok: false, error: { type: "ArgumentError", message: "参数错误" } });
    await expect(deleteCloudDragonRequirement(target)).rejects.toThrow();
    expect(calls.map(commandOf)).toEqual(["ir.delete"]);
  });
});

describe("CLI 解析与诊断投影", () => {
  it("parseJson 只接受可解析的精简输出", () => {
    expect(parseJson(undefined)).toBeUndefined();
    expect(parseJson('  {"a":1}\n')).toEqual({ a: 1 });
    expect(parseJson("[1,2]")).toEqual([1, 2]);
    expect(parseJson("null")).toBeNull();
    expect(parseJson("{坏")).toBeUndefined();
    expect(parseJson("")).toBeUndefined();
  });

  it("禁用模式不启动外部命令，返回带失败类型的业务错误", async () => {
    vi.stubEnv("ZCODE_CLOUDDRAGON_MODE", "disabled");
    const schema = z.object({ project: z.string().optional(), value: z.number() });
    await expect(runCloudDragon(["ir", "list"], schema)).rejects.toMatchObject({
      code: "BUSINESS_RULE_VIOLATION",
      message: "红区通过交接文件读取需求，不连接云龙。",
      cloudDragonFailureType: "ZoneDisabled",
    });
    expect(execFile).not.toHaveBeenCalled();
  });

  it("无效 JSON、结构不符、项目错配和启动失败分别给出可辨识的业务提示", async () => {
    const schema = z.object({ project: z.string().optional(), value: z.number() });
    handler = (_args, done) => done(null, Buffer.from("不是 JSON"), Buffer.alloc(0));
    await expect(runCloudDragon(["ir", "list"], schema, "proj1")).rejects.toThrow(
      "云龙返回了无法读取的数据",
    );
    handler = (_args, done) =>
      done(null, Buffer.from(reply({ project: "proj1", value: "字符串" })), Buffer.alloc(0));
    await expect(runCloudDragon(["ir", "list"], schema, "proj1")).rejects.toThrow(
      "云龙返回了无法读取的数据",
    );
    handler = (_args, done) =>
      done(null, Buffer.from(reply({ project: "other", value: 1 })), Buffer.alloc(0));
    await expect(runCloudDragon(["ir", "list"], schema, "proj1")).rejects.toThrow(
      "云龙返回的项目与请求项目不匹配",
    );
    handler = (_args, done) =>
      done(
        Object.assign(new Error("spawn clouddragon ENOENT"), {
          code: "ENOENT",
          syscall: "spawn clouddragon",
        }),
        Buffer.alloc(0),
        Buffer.alloc(0),
      );
    await expect(runCloudDragon(["ir", "list"], schema, "proj1")).rejects.toThrow(
      "找不到 clouddragon",
    );
  });

  it("诊断上下文只保留合法来源和整数分条，共享调用不继承调用方身份", () => {
    withCloudDragonDiagnostic(
      { operationId: "opaque-op", batchId: "opaque-batch", part: 2, source: "manual" },
      () => {
        cloudDragonReporter("ir.list")("info", "stage", "reason");
        cloudDragonReporter(
          "ir.list",
          "ir.list",
          undefined,
          true,
        )("warn", "stage", "shared-reason");
      },
    );
    withCloudDragonDiagnostic({ part: 1.5, source: "evil" }, () => {
      cloudDragonReporter("ir.list")("info", "stage", "invalid-context");
    });
    const first = logs.find(({ details }) => details["reason"] === "reason");
    expect(first?.details).toMatchObject({ source: "manual", part: 2 });
    const shared = logs.find(({ details }) => details["reason"] === "shared-reason");
    expect(shared?.details).toMatchObject({ shared: true });
    expect(shared?.details).not.toHaveProperty("source");
    expect(shared?.details).not.toHaveProperty("operationId");
    const invalid = logs.find(({ details }) => details["reason"] === "invalid-context");
    expect(invalid?.details).not.toHaveProperty("source");
    expect(invalid?.details).not.toHaveProperty("part");
  });
});
