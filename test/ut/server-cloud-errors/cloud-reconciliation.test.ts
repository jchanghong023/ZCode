import {
  connectOfflineCloud,
  DOMAIN,
  field,
  fields,
  original,
  resetOfflineCloud,
  target,
} from "./offline-cloud.js";
import { createHarness, DEV, DEV_NUMBER, IR, type Harness } from "../server-workflow/harness.js";
import { afterAll, afterEach, beforeAll, expect, it } from "bun:test";
import {
  addCloudDragonComment,
  createCloudDragonRequirement,
  deleteCloudDragonRequirement,
  editCloudDragonRequirement,
  readCloudDragonComments,
  readCloudDragonEditableFields,
} from "../../../packages/server/src/aireq/clouddragon.js";
import { withAIReqIdentity } from "../../../packages/server/src/aireq/identity.js";

let harness: Harness;
beforeAll(async () => {
  harness = await createHarness({ zone: "yellow" });
});
afterEach(resetOfflineCloud);
afterAll(async () => {
  await harness.cleanup();
});

it("回读的旧列表晚于新增完成时，不会清除写入后启动的共享读取", async () => {
  const id = "0123456789abcdef0123456789abcdef";
  const comment = { id, body: "用户填写的补充说明" };
  const callbacks: ((data: unknown) => void)[] = [];
  connectOfflineCloud(({ operation, args, env, reply }) => {
    if (operation === "comment.list") {
      callbacks.push(reply);
    } else if (operation === "comment.add") {
      expect(env["ZCODE_CLOUDDRAGON_MOCK_ACTOR"]).toBe(DEV.employeeId);
      expect(args.at(-1)).toBe(comment.body);
      reply({ comment: { id } });
    } else throw new Error(operation);
  });

  const old = readCloudDragonComments(target);
  await expect(
    withAIReqIdentity(DEV, () => addCloudDragonComment(target, comment.body)),
  ).resolves.toEqual(comment);
  const fresh = readCloudDragonComments(target);
  callbacks[0]?.({ items: [] });
  await expect(old).resolves.toEqual([]);
  const following = readCloudDragonComments(target);
  // 如果旧请求失效了新读取，第三次请求会得到不同的目录结果。
  callbacks[2]?.({ items: [] });
  callbacks[1]?.({ items: [comment] });
  await expect(Promise.all([fresh, following])).resolves.toEqual([[comment], [comment]]);
});

it("不信任其他需求的写入回执，但以当前需求回读结果确认标签清空", async () => {
  const list = ["待处理"];
  connectOfflineCloud(({ operation, args, reply }) => {
    if (operation === "ir.fields") reply(fields(field("labels", list)));
    else if (operation === "ir.update") {
      expect(args).toContain("labels=[]");
      reply({
        ir: { ...original, businessNo: "IR900199", labels: [] },
        before: { labels: list },
        changed: { labels: [] },
      });
    } else if (operation === "ir.show") {
      expect(args).toEqual([IR, "--domain", DOMAIN]);
      reply({ ir: original });
    } else throw new Error(operation);
  });
  const result = await editCloudDragonRequirement(target, {
    field: "labels",
    expected: list,
    value: "[]",
    format: "json",
  });
  expect(result).toEqual({ ir: original, status: "confirmed", changes: undefined });
});

it("只读核对遇到其他需求时拒绝返回其详情，不会误写", async () => {
  connectOfflineCloud(({ operation, reply }) => {
    if (operation === "ir.fields") reply(fields(field("name", original.name)));
    else if (operation === "ir.show") reply({ ir: { ...original, businessNo: "IR900199" } });
    else throw new Error(`不应发出 ${operation}`);
  });
  await expect(
    editCloudDragonRequirement(target, {
      field: "name",
      expected: original.name ?? null,
      value: "原始标题",
      format: "text",
    }),
  ).rejects.toThrow("云龙返回的 IR 与当前需求不匹配。");
});

it("编辑预检拒绝其他域的表单，即使业务号没有变化", async () => {
  connectOfflineCloud(({ operation, reply }) => {
    expect(operation).toBe("ir.fields");
    reply({ ...fields(field("name", original.name)), domain: { id: "900002" } });
  });
  await expect(
    editCloudDragonRequirement(target, {
      field: "name",
      expected: original.name ?? null,
      value: "新标题",
      format: "text",
    }),
  ).rejects.toThrow("云龙返回的字段与当前需求不匹配。");
});

it("人员账号提交后按工号核对；变更回执只展示真正变动的门户字段", async () => {
  connectOfflineCloud(({ operation, args, reply }) => {
    if (operation === "ir.fields")
      reply(fields(field("owner", null, { portal_field: "responsible", label: "负责人" })));
    else if (operation === "ir.update") {
      expect(args).toContain(`owner=${DEV.employeeId}`);
      reply({
        ir: { ...original, owner: `开发甲 ${DEV_NUMBER}` },
        before: { responsible: null, same: "不变", copiedNote: "旧备注" },
        changed: {
          responsible: `开发甲 ${DEV_NUMBER}`,
          same: "不变",
          withoutPreviousValue: "忽略",
          copiedNote: "",
        },
      });
    } else throw new Error(operation);
  });
  await expect(
    editCloudDragonRequirement(target, {
      field: "owner",
      expected: null,
      value: DEV.employeeId,
      format: "text",
    }),
  ).resolves.toMatchObject({
    status: "confirmed",
    ir: { owner: `开发甲 ${DEV_NUMBER}` },
    changes: [
      { field: "responsible", label: "负责人", before: null, after: `开发甲 ${DEV_NUMBER}` },
      { field: "copiedNote", label: "copiedNote", before: "旧备注", after: null },
    ],
  });
});

it("清空日期时门户回读 null 仍确认；回执不可用且日期未清空时保持未确认", async () => {
  const before = "2099-01-01";
  for (const [observed, status] of [
    [null, "confirmed"],
    [before, "unconfirmed"],
  ] as const) {
    connectOfflineCloud(({ operation, reply, fail }) => {
      if (operation === "ir.fields")
        reply(fields(field("developEndTime", before, { label: "开发结束日期" })));
      else if (operation === "ir.update")
        fail(Object.assign(new Error("回执不可用"), { killed: true, signal: "SIGTERM" }));
      else if (operation === "ir.show") reply({ ir: { ...original, developEndTime: observed } });
      else throw new Error(operation);
    });
    await expect(
      editCloudDragonRequirement(target, {
        field: "developEndTime",
        expected: before,
        value: "",
        format: "text",
      }),
    ).resolves.toMatchObject({
      status,
      ir: { developEndTime: observed },
      changes: undefined,
    });
  }
});

it("保留文本列表中的历史关联人时仅校验新增人员，不把未知人员写进目录", async () => {
  const prior = "historical-account";
  let observed = prior;
  connectOfflineCloud(({ operation, args, reply }) => {
    if (operation === "ir.fields") reply(fields(field("relatedOwner", observed)));
    else if (operation === "ir.update") {
      const next = args.at(-1)?.split("=")[1];
      if (next === undefined) throw new Error("缺少关联人更新内容");
      const before = observed;
      observed = next;
      reply({
        ir: { ...original, relatedOwner: next },
        before: { relatedOwner: before },
        changed: { relatedOwner: next },
      });
    } else throw new Error(operation);
  });
  await expect(
    editCloudDragonRequirement(target, {
      field: "relatedOwner",
      expected: prior,
      value: `${prior};unknown-account`,
      format: "text",
    }),
  ).rejects.toThrow("该人员已不在系统白名单内，请重新选择。");
  expect(observed).toBe(prior);
  const value = `${prior};${DEV.employeeId}`;
  await expect(
    editCloudDragonRequirement(target, {
      field: "relatedOwner",
      expected: prior,
      value,
      format: "text",
    }),
  ).resolves.toMatchObject({ status: "confirmed", ir: { relatedOwner: value } });
});

it("换域时回执的实际旧值不符，返回新定位和冲突而非再请求失效的旧定位", async () => {
  const moved = { ...original, businessNo: "IR900105", domain: "900003" };
  connectOfflineCloud(({ operation, reply }) => {
    if (operation === "ir.fields") reply(fields(field("domain", DOMAIN, { label: "需求空间" })));
    else if (operation === "ir.update")
      reply({ ir: moved, before: { domain: "900002" }, changed: { domain: moved.domain } });
    else throw new Error(`不应再读旧位置: ${operation}`);
  });
  await expect(
    editCloudDragonRequirement(target, {
      field: "domain",
      expected: DOMAIN,
      value: moved.domain,
      format: "text",
    }),
  ).resolves.toEqual({
    status: "conflict",
    ir: moved,
    changes: [{ field: "domain", label: "需求空间", before: "900002", after: "900003" }],
  });
});

it("同一目录重复查询时，未分配发布的迭代留在未分配组选项", async () => {
  const catalogue = new Map([
    [IR, { ...original, iterateId: "legacy-iteration", iterateName: "未分配发布的迭代" }],
    [
      "IR900101",
      {
        ...original,
        businessNo: "IR900101",
        pi: "P1",
        piName: "首期",
        iterateId: "iteration-1",
        iterateName: "第一轮",
      },
    ],
    ["IR900102", { ...original, businessNo: "IR900102", pi: "P1" }],
  ]);
  let currentPi: string | null = null;
  connectOfflineCloud(({ reply }) =>
    reply(fields(field("pi", currentPi), field("iterateId", null))),
  );
  const first = await readCloudDragonEditableFields(target, catalogue);
  expect(first.map(({ options }) => options)).toEqual([
    [{ value: "P1", label: "首期" }],
    [{ value: "legacy-iteration", label: "未分配发布的迭代" }],
  ]);
  currentPi = "P1";
  const second = await readCloudDragonEditableFields(target, catalogue);
  expect(second.map(({ options }) => options)).toEqual([
    [{ value: "P1", label: "首期" }],
    [{ value: "iteration-1", label: "第一轮" }],
  ]);
});

it("创建即使报告参数错误，超时后也不能判定未写入；删除目录无法核对时仍待确认", async () => {
  connectOfflineCloud(({ operation, reply, fail }) => {
    if (operation === "ir.create") {
      fail(
        Object.assign(new Error("timeout"), { killed: true, code: 2, signal: "SIGTERM" }),
        "ArgumentError",
      );
    } else if (operation === "ir.delete") {
      reply({ id: original["id"], business_no: IR });
    } else if (operation === "ir.list") {
      fail(Object.assign(new Error("catalogue unavailable"), { code: 1 }), "ConnectionError");
    } else throw new Error(operation);
  });
  await expect(
    createCloudDragonRequirement({
      projectId: target.projectId,
      domainId: DOMAIN,
      title: "新需求",
    }),
  ).resolves.toEqual({ status: "pending" });
  await expect(deleteCloudDragonRequirement(target)).resolves.toEqual({
    status: "pending",
    irId: IR,
  });
});
