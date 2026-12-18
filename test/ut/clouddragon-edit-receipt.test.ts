import { expect, it, vi } from "vitest";
import {
  addCloudDragonComment,
  editCloudDragonRequirement,
} from "../../packages/server/src/aireq/clouddragon.js";

const { execFile } = vi.hoisted(() => ({ execFile: vi.fn() }));
vi.mock("node:child_process", () => ({ execFile }));

const target = { projectId: "gmockedit", irId: "IR20990101000123", domain: "900001" };
const ir = {
  businessNo: target.irId,
  domain: target.domain,
  name: "需求",
  description: "正文",
  creator: "a00000001",
  submitter: "a00000001",
  createDate: "2099-01-01",
};

function cloudReplies(field: string, current: unknown, replies: Record<string, unknown>) {
  const portalField = field === "name" ? "title" : field;
  const fields = {
    business_no: target.irId,
    domain: { id: target.domain },
    fields: [{ field, portal_field: portalField, label: "字段", type: "", required: false, options: [], current }],
  };
  execFile.mockImplementation((_file, args: string[], _options, done) => {
    const command = args[args.indexOf("ir") + 1]!;
    const data = command === "fields" ? fields : replies[command];
    if (data === undefined) throw new Error(`意外命令 ${command}`);
    done(null, Buffer.from(JSON.stringify({ ok: true, data })), Buffer.alloc(0));
  });
}

it("旧值在预检后被外部清空时，即使草稿已写入也返回冲突并重新读取", async () => {
  cloudReplies("name", "需求", {
    update: { ir: { ...ir, name: "草稿" }, before: { title: null }, changed: { title: "草稿" } },
    show: { ir: { ...ir, name: "稍后更新" } },
  });

  await expect(editCloudDragonRequirement(target, {
    field: "name", value: "草稿", format: "text", expected: "需求",
  })).resolves.toMatchObject({
    status: "conflict",
    ir: { name: "稍后更新" },
    changes: [{ field: "title", before: null, after: "草稿" }],
  });
});

it("CLI 回执中的新值与回读不一致时，不确认写入", async () => {
  cloudReplies("name", "需求", {
    update: { ir, before: { name: "需求" }, changed: { name: "草稿" } },
  });

  await expect(editCloudDragonRequirement(target, {
    field: "name", value: "草稿", format: "text", expected: "需求",
  })).resolves.toMatchObject({ status: "unconfirmed", ir: { name: "需求" } });
});

it("门户按 ISO UTC 零点保存相同日期时，仍能确认编辑", async () => {
  const field = "expectedImplementationDate";
  cloudReplies(field, "2099-01-01T00:00:00.000Z", {
    update: {
      ir: { ...ir, [field]: "2099-03-01T00:00:00.000Z" },
      before: { [field]: "2099-01-01T00:00:00.000Z" },
      changed: { [field]: "2099-03-01T00:00:00.000Z" },
    },
  });

  await expect(editCloudDragonRequirement(target, {
    field, value: "2099-03-01", format: "text", expected: "2099-01-01T00:00:00.000Z",
  })).resolves.toMatchObject({ status: "confirmed", ir: { [field]: "2099-03-01T00:00:00.000Z" } });
});

it("按名称换域后，用云龙返回的域 ID 确认", async () => {
  cloudReplies("domain", "900001", {
    update: {
      ir: { ...ir, domain: "900002" },
      before: { domain: "900001" },
      changed: { domain: "900002" },
    },
  });

  await expect(
    editCloudDragonRequirement(
      target,
      { field: "domain", value: "目标需求域", format: "text", expected: "900001" },
      [{ id: "900002", name: "目标需求域" }],
    ),
  ).resolves.toMatchObject({ status: "confirmed", ir: { domain: "900002" } });
});

it.each([
  { code: "ENOENT", syscall: "spawn clouddragon", synchronous: false },
  { code: "EACCES", syscall: "spawn clouddragon", synchronous: false },
  { code: "EPERM", syscall: "spawn", synchronous: true },
])("CLI 未启动（$code）时，评论分条允许在回读之后补发", async ({ code, syscall, synchronous }) => {
  vi.stubEnv("ZCODE_CLOUDDRAGON_MODE", "real");
  try {
    const failure = Object.assign(new Error("spawn failure"), { code, syscall });
    execFile.mockImplementationOnce((_file, _args, _options, done) => {
      if (synchronous) throw failure;
      done(failure, Buffer.alloc(0), Buffer.alloc(0));
    });
    await expect(addCloudDragonComment(target, "正文")).rejects.toMatchObject({
      code: "BUSINESS_RULE_VIOLATION",
      retryable: true,
    });
  } finally {
    vi.unstubAllEnvs();
  }
});

it.each([
  { label: "超时", detail: { killed: true, signal: "SIGTERM" }, type: "ArgumentError" },
  { label: "终止权限失败", detail: { code: "EPERM", syscall: "kill" }, type: "ArgumentError" },
  { label: "鉴权错误名", detail: { code: 1 }, type: "AuthenticationError" },
  { label: "非离线 CLI 的回滚错误名", detail: { code: 1 }, type: "CommentNotWritten" },
])("$label 不足以允许补发评论原条", async ({ detail, type }) => {
  vi.stubEnv("ZCODE_CLOUDDRAGON_MODE", "real");
  try {
    execFile.mockImplementationOnce((_file, _args, _options, done) => {
      const stderr = Buffer.from(JSON.stringify({ ok: false, error: { type, message: "未写入" } }));
      done(Object.assign(new Error("write not confirmed"), detail), Buffer.alloc(0), stderr);
    });
    await expect(addCloudDragonComment(target, "正文")).rejects.not.toHaveProperty("retryable", true);
  } finally {
    vi.unstubAllEnvs();
  }
});

it("相同值无需写入，但回读期间被改动时仍返回冲突", async () => {
  cloudReplies("name", "需求", { show: { ir: { ...ir, name: "外部修改" } } });

  await expect(
    editCloudDragonRequirement(target, { field: "name", value: "需求", format: "text", expected: "需求" }),
  ).resolves.toMatchObject({ status: "conflict", ir: { name: "外部修改" } });
});
