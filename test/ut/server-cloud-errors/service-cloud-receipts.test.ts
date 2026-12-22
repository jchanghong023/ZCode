import {
  connectOfflineCloud,
  DOMAIN,
  field,
  fields,
  original,
  resetOfflineCloud,
} from "./offline-cloud.js";
import { rename } from "node:fs/promises";
import { dirname, join } from "node:path";
import { setImmediate } from "node:timers/promises";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "bun:test";
import { AIReqService } from "../../../packages/server/src/aireq/service.js";
import {
  invalidateCloudCatalogueAfterEdit,
  readWorkflowRevision,
} from "../../../packages/server/src/aireq/workflow.js";
import {
  createHarness,
  DEV,
  DEV_NUMBER,
  IR,
  PROJECT,
  PROJECT_NAME,
  REQUIREMENTS_PATH,
  type Harness,
} from "../server-workflow/harness.js";

const target = { projectId: PROJECT, irId: IR };
const movedProject = "project-target";
const moved = { ...original, businessNo: "IR900105", domain: "900002" };
const domainEdit = {
  field: "domain",
  format: "text" as const,
  expected: DOMAIN,
  value: moved.domain,
};
const titleEdit = {
  field: "name",
  format: "text" as const,
  expected: original.name,
  value: "修改后的需求",
};
const catalogue = (
  project: string | undefined,
  domains: { id: string; name?: string; items: (typeof original)[] }[],
) => ({
  project,
  domains: domains.map((domain) => ({ ...domain, count: domain.items.length })),
});
const domain1 = { id: DOMAIN, name: "需求域甲", items: [original] };
const domain2 = { id: moved.domain, items: [] };
const projects = [
  { id: PROJECT, name: `开发：${PROJECT_NAME}` },
  { id: movedProject, name: "开发：目标项目" },
];
const detailTitle = (detail: { fields: { name: string; value: string }[] }) =>
  detail.fields.find(({ name }) => name === "name")?.value;

let harness: Harness;
let service: AIReqService;
beforeAll(async () => {
  harness = await createHarness({
    zone: "yellow",
    files: { [REQUIREMENTS_PATH]: "# 已确认的需求正文\n" },
    projectRoleMembers: [{ projectId: PROJECT, role: "development", employeeNumber: DEV_NUMBER }],
  });
});
beforeEach(() => {
  service = new AIReqService({
    publish: async () => {
      throw new Error("测试不应启动交接发布");
    },
  });
});
afterEach(async () => {
  await invalidateCloudCatalogueAfterEdit();
  resetOfflineCloud();
});
afterAll(async () => {
  await harness.cleanup();
});

it("跨项目换域只认内部 ID 匹配的目标；无名称空域也能从目录选择", async () => {
  let written = false;
  connectOfflineCloud(({ operation, project, reply }) => {
    if (operation === "project.list") reply({ project: PROJECT, items: projects });
    else if (operation === "ir.list") {
      if (project === PROJECT) {
        // 相同新业务号也出现在原项目，但内部 ID 不同，不能将历史记到这个重名需求。
        reply(
          catalogue(
            project,
            written ? [{ ...domain2, items: [{ ...moved, id: "internal-other" }] }] : [domain1],
          ),
        );
      } else reply(catalogue(project, [{ ...domain2, items: written ? [moved] : [] }]));
    } else if (operation === "ir.fields")
      reply(fields(field("domain", DOMAIN, { label: "需求空间" })));
    else if (operation === "ir.update") {
      written = true;
      reply({ ir: moved, before: { domain: DOMAIN }, changed: { domain: moved.domain } });
    } else throw new Error(operation);
  });
  const page = {};
  await expect(
    service.call(DEV, "projects.refreshSnapshot", [target], page),
  ).resolves.toMatchObject({
    view: {
      projects: expect.arrayContaining([
        expect.objectContaining({ id: movedProject, domains: [{ id: moved.domain }] }),
      ]),
    },
  });
  const receipt = await service.call(DEV, "requirements.editField", [target, domainEdit], page);
  expect(receipt).toMatchObject({
    status: "confirmed",
    target: { projectId: movedProject, irId: moved.businessNo },
  });
  expect(receipt.detail.operationHistory).toEqual([
    expect.objectContaining({
      changes: [{ field: "domain", label: "需求空间", before: DOMAIN, after: moved.domain }],
    }),
  ]);
  const similar = await service.call(
    DEV,
    "readRequirementDetails",
    [{ projectId: PROJECT, irId: moved.businessNo }],
    page,
  );
  expect(similar.operationHistory).toEqual([]);
});

it("换域后目录出错且域归属不唯一时，保留旧定位的审计记录", async () => {
  let written = false;
  connectOfflineCloud(({ operation, project, reply, fail }) => {
    if (operation === "project.list") {
      if (written)
        fail(Object.assign(new Error("offline catalogue lost"), { code: 1 }), "ConnectionError");
      else reply({ project: PROJECT, items: projects });
    } else if (operation === "ir.list")
      reply(catalogue(project, project === PROJECT ? [domain1, domain2] : [domain2]));
    else if (operation === "ir.fields")
      reply(fields(field("domain", DOMAIN, { label: "需求空间" })));
    else if (operation === "ir.update") {
      written = true;
      reply({ ir: moved, before: { domain: DOMAIN }, changed: { domain: moved.domain } });
    } else throw new Error(operation);
  });
  const page = {};
  await service.bootstrap(DEV, page);
  await expect(
    service.call(DEV, "requirements.editField", [target, domainEdit], page),
  ).rejects.toThrow("云龙已更新需求空间，项目目录未能回读，请刷新项目核对。");
  const retained = await service.call(DEV, "readRequirementDetails", [target], page);
  expect(detailTitle(retained)).toBe<unknown>(original.name);
  expect(retained.operationHistory).toEqual([
    expect.objectContaining({
      changes: [{ field: "domain", label: "需求空间", before: DOMAIN, after: moved.domain }],
    }),
  ]);
});

it("写入等待较早的目录刷新结束，不让该目录成为新页面的最新快照", async () => {
  const staleCatalogue = Promise.withResolvers<void>();
  const reading = Promise.withResolvers<void>();
  const written = Promise.withResolvers<void>();
  let hold = false;
  let current = original;
  connectOfflineCloud(({ operation, project, reply }) => {
    if (operation === "project.list") reply({ project: PROJECT, items: projects.slice(0, 1) });
    else if (operation === "ir.list") {
      const snapshot = catalogue(project, [{ ...domain1, items: [current] }]);
      if (hold) {
        hold = false;
        reading.resolve();
        void staleCatalogue.promise.then(() => reply(snapshot));
      } else reply(snapshot);
    } else if (operation === "ir.fields") reply(fields(field("name", current.name)));
    else if (operation === "ir.update") {
      const before = current.name;
      current = { ...current, name: titleEdit.value };
      reply({ ir: current, before: { name: before }, changed: { name: current.name } });
      written.resolve();
    } else throw new Error(operation);
  });
  const page = {};
  await service.bootstrap(DEV, page);
  hold = true;
  const refresh = service.call(DEV, "projects.refreshSnapshot", [target], page);
  await reading.promise;
  const edit = service.call(DEV, "requirements.editField", [target, titleEdit], page);
  await written.promise;
  const published = Promise.race([edit.then(() => "编辑已经返回"), setImmediate("仍在等待旧目录")]);
  try {
    await expect(published).resolves.toBe("仍在等待旧目录");
  } finally {
    staleCatalogue.resolve();
  }
  await expect(refresh).resolves.toMatchObject({
    view: { requirements: [{ title: original.name }] },
  });
  await expect(edit).resolves.toMatchObject({
    status: "confirmed",
    detail: { fields: expect.arrayContaining([{ name: "name", value: titleEdit.value }]) },
  });
  const currentPage = await service.call(DEV, "readRequirementDetails", [target], page);
  const fresh = await service.call(DEV, "readRequirementDetails", [target], {});
  expect([detailTitle(currentPage), detailTitle(fresh)]).toEqual([
    titleEdit.value,
    titleEdit.value,
  ]);
});

it("同一页面的一个连接关闭时，另一个连接仍保有旧快照", async () => {
  let current = original;
  connectOfflineCloud(({ operation, project, reply }) => {
    if (operation === "project.list") reply({ project: PROJECT, items: projects.slice(0, 1) });
    else if (operation === "ir.list") reply(catalogue(project, [{ ...domain1, items: [current] }]));
    else throw new Error(operation);
  });
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const close: (() => void)[] = [];
  const onClose = (callback: () => void) => {
    close.push(callback);
  };
  try {
    const page1 = service.bindCataloguePage(DEV, "two-live-connections", onClose);
    service.bindCataloguePage(DEV, "two-live-connections", onClose);
    await service.bootstrap(DEV, page1);
    close[0]?.();
    current = { ...original, name: "云龙外部修改" };
    await invalidateCloudCatalogueAfterEdit();
    await vi.advanceTimersByTimeAsync(31 * 60_000);
    const page3 = service.bindCataloguePage(DEV, "two-live-connections", onClose);
    const latest = service.bindCataloguePage(DEV, "another-tab", onClose);
    expect(detailTitle(await service.call(DEV, "readRequirementDetails", [target], latest))).toBe<unknown>(
      current.name,
    );
    expect(detailTitle(await service.call(DEV, "readRequirementDetails", [target], page3))).toBe<unknown>(
      original.name,
    );
  } finally {
    vi.useRealTimers();
  }
});

it("删除无明确回执时同编号可在断线后核对，不重发；在途删除阻止另一编号写入", async () => {
  const invoked = Promise.withResolvers<void>();
  const disconnect = Promise.withResolvers<void>();
  let deleted = false;
  let deletions = 0;
  connectOfflineCloud(({ operation, project, reply, fail }) => {
    if (operation === "project.list") reply({ project: PROJECT, items: projects.slice(0, 1) });
    else if (operation === "ir.list") {
      if (deleted)
        fail(Object.assign(new Error("read unavailable"), { code: 1 }), "ConnectionError");
      else reply(catalogue(project, [domain1]));
    } else if (operation === "ir.delete") {
      deletions++;
      invoked.resolve();
      void disconnect.promise.then(() => {
        deleted = true;
        fail(
          Object.assign(new Error("lost write acknowledgement"), { code: 1 }),
          "ConnectionError",
        );
      });
    } else throw new Error(operation);
  });
  const page = {};
  const input = { ...target, operationId: "delete-after-disconnect" };
  const remove = (value = input, currentPage = page) =>
    service.call(DEV, "requirements.delete", [value], currentPage);
  await expect(remove()).rejects.toThrow("请先加载当前项目后再操作。");
  await service.bootstrap(DEV, page);
  const pending = remove();
  await invoked.promise;
  try {
    await expect(remove(input, {})).resolves.toEqual<unknown>({ status: "pending" });
    await expect(remove({ ...input, operationId: "different-number" })).rejects.toThrow(
      "该需求正在处理，请稍后操作。",
    );
    await expect(
      service.call(DEV, "requirements.editField", [target, titleEdit], page),
    ).rejects.toThrow("此需求正在保存");
  } finally {
    disconnect.resolve();
  }
  await expect(pending).resolves.toEqual({ status: "pending", irId: IR });
  await expect(remove(input, {})).resolves.toEqual({ status: "pending", irId: IR });
  expect(deletions).toBe(1);
});

it("评审批次遇到材料目录不可读时拒绝受理，不生成回执或评审记录", async () => {
  connectOfflineCloud(({ operation, project, reply }) => {
    if (operation === "project.list") reply({ project: PROJECT, items: projects.slice(0, 1) });
    else if (operation === "ir.list") reply(catalogue(project, [domain1]));
    else throw new Error(operation);
  });
  const page = {};
  await service.bootstrap(DEV, page);
  const action = {
    ...target,
    type: "reviewDocuments" as const,
    operationId: "review-unreadable-directory",
    agent: "requirements" as const,
  };
  const revision = readWorkflowRevision();
  const documents = dirname(dirname(join(harness.workspace, REQUIREMENTS_PATH)));
  const unavailable = join(harness.root, "moved-documents");
  await rename(documents, unavailable);
  try {
    await expect(service.call(DEV, "command", [action, target, revision], page)).rejects.toThrow(
      "无法读取目录",
    );
    expect(readWorkflowRevision()).toBe(revision);
    const result = await service.call(DEV, "projects.refreshSnapshot", [target], page);
    expect(result.view.requirements).toEqual([
      expect.objectContaining({ id: IR, documentReviews: [] }),
    ]);
  } finally {
    await rename(unavailable, documents);
  }
});
