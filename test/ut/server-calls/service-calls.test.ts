import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { AIREQ_FULL_SYNC_INTERVAL_MINUTES, type AIReqCommand } from "@zcode/services/aireq";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "bun:test";
import { setOmpDefaultModel } from "../../../packages/server/src/aireq/agent-models.js";
import type * as CloudDragonModule from "../../../packages/server/src/aireq/clouddragon.js";
import type { readCloudDragonImage } from "../../../packages/server/src/aireq/clouddragon-images.js";
import { readRequirementEdits } from "../../../packages/server/src/aireq/requirement-operations.js";
import { AIReqService } from "../../../packages/server/src/aireq/service.js";
import { businessRule } from "../../../packages/server/src/aireq/errors.js";
import { sessionRef } from "../../../packages/server/src/aireq/session-refs.js";
import type { RequirementGroup } from "../../../packages/server/src/aireq/workflow-state.js";
import type { RequirementListSnapshot } from "../../../packages/server/src/aireq/requirement-list-transfer.js";
import {
  invalidateCloudCatalogueAfterEdit,
  readWorkflowRevision,
} from "../../../packages/server/src/aireq/workflow.js";
import {
  createHarness,
  DEV,
  DEV_NUMBER,
  IR,
  OUTSIDER,
  PROJECT,
  PROJECT_NAME,
  REQUIREMENTS_PATH,
  requirementGroup,
  sha256,
  storedRequirement,
  storedWorkflow,
  type Harness,
} from "../server-workflow/harness.js";

const cloud = vi.hoisted(() => ({
  readCloudDragonProjects: vi.fn<typeof CloudDragonModule.readCloudDragonProjects>(),
  readCloudDragonRequirements: vi.fn<typeof CloudDragonModule.readCloudDragonRequirements>(),
  readCloudDragonEditableFields: vi.fn<typeof CloudDragonModule.readCloudDragonEditableFields>(),
  readCloudDragonComments: vi.fn<typeof CloudDragonModule.readCloudDragonComments>(),
  addCloudDragonComment: vi.fn<typeof CloudDragonModule.addCloudDragonComment>(),
  deleteCloudDragonComment: vi.fn<typeof CloudDragonModule.deleteCloudDragonComment>(),
  deleteCloudDragonRequirement: vi.fn<typeof CloudDragonModule.deleteCloudDragonRequirement>(),
  editCloudDragonRequirement: vi.fn<typeof CloudDragonModule.editCloudDragonRequirement>(),
}));
const images = vi.hoisted(() => ({ readCloudDragonImage: vi.fn<typeof readCloudDragonImage>() }));

// 只替换云龙端口；页面目录、回执与工作流均为真实实现。
vi.mock("../../../packages/server/src/aireq/clouddragon.js", async (importOriginal) => {
  const actual = await importOriginal<typeof CloudDragonModule>();
  return { ...actual, ...cloud };
});
vi.mock("../../../packages/server/src/aireq/clouddragon-images.js", () => images);

const CONTENT = "# 需求\n\n已定版正文。\n";
const DOMAIN = "900001";
const cloudIr: CloudDragonModule.CloudDragonRequirement = {
  businessNo: IR,
  domain: DOMAIN,
  name: "云龙需求",
  description: "原文含图描述",
  creator: "a00000001",
  submitter: "a00000001",
  createDate: "2099-01-01",
};

const completed = { status: "confirmed" as const, sequence: 1, projectCount: 1, count: 1, documentCount: 0 };
const publish = vi.fn(async (_snapshot: RequirementListSnapshot) => completed);
const UNAVAILABLE_PROJECT = "project-unavailable";
const completeRequirements = {
  items: [cloudIr],
  domainNames: new Map([
    [DOMAIN, "需求域一"],
    ["900002", "需求域二"],
  ]),
};

function confirmedGroup(): RequirementGroup {
  return requirementGroup({
    sessions: [sessionRef(PROJECT, IR, "requirements"), sessionRef(PROJECT, IR, "solution")],
    documentHistory: [
      {
        number: 1,
        confirmation: { employeeId: DEV.employeeId, confirmedAt: "2099-01-01T00:00:00Z" },
        materials: [
          {
            projectId: PROJECT,
            irId: IR,
            path: REQUIREMENTS_PATH,
            kind: "ir",
            valid: true,
            content: CONTENT,
            sha256: sha256(CONTENT),
            size: Buffer.byteLength(CONTENT),
          },
        ],
        srs: [],
      },
    ],
  });
}

let harness: Harness;
let service: AIReqService;

beforeAll(async () => {
  harness = await createHarness({
    zone: "yellow",
    files: { [REQUIREMENTS_PATH]: CONTENT },
    requirements: [confirmedGroup()],
    projectRoleMembers: [{ projectId: PROJECT, role: "development", employeeNumber: DEV_NUMBER }],
  });
  service = new AIReqService({ publish });
});

beforeEach(async () => {
  await invalidateCloudCatalogueAfterEdit();
  for (const fn of [...Object.values(cloud), images.readCloudDragonImage, publish]) fn.mockReset();
  publish.mockResolvedValue(completed);
  cloud.readCloudDragonProjects.mockResolvedValue([{ id: PROJECT, name: PROJECT_NAME }]);
  cloud.readCloudDragonRequirements.mockResolvedValue(completeRequirements);
});

afterAll(async () => {
  await service.stopHandoff(true);
  await harness.cleanup();
});

async function loadPage() {
  const page = {};
  await service.bootstrap(DEV, page);
  return page;
}

const target = { projectId: PROJECT, irId: IR };

it("bootstrap 黄区能力、remote 委托与未知路径/参数拒绝", async () => {
  vi.stubEnv("ZCODE_CLOUDDRAGON_MODE", undefined);
  try {
    const boot = await service.remote.bootstrap(DEV);
    expect(boot.capabilities).toEqual({
      workflowCommands: [
        "addProjectRoleMember",
        "removeProjectRoleMember",
        "reviewDocuments",
        "confirmDocumentVersion",
      ],
      canSendToRedZone: true,
      canAccessCloudComments: true,
      canEditCloudRequirements: true,
      canDeleteCloudRequirements: false,
      canConfigureProjectRepository: false,
    });
    expect(boot.projects.workspaces[PROJECT]).toMatchObject({
      path: `/aireq/projects/${PROJECT}`,
      kind: "proposal",
    });

    vi.stubEnv("ZCODE_CLOUDDRAGON_MODE", "mock");
    expect((await service.remote.bootstrap(DEV)).capabilities.canDeleteCloudRequirements).toBe(
      true,
    );
  } finally {
    vi.unstubAllEnvs();
  }
  await expect(service.remote.call(DEV, "readPresence", [])).resolves.toEqual({
    revision: expect.any(Number),
    rows: [],
  });

  await expect(
    service.call({ employeeId: "z99999999", clientId: "not-allowed" }, "readPresence", []),
  ).rejects.toThrow("当前账号未加入系统白名单。");
  // @ts-expect-error 验证运行时拒绝老客户端发来的未知 RPC 路径。
  await expect(service.call(DEV, "不存在的路径", [])).rejects.toMatchObject({
    code: "UNKNOWN_PATH",
    message: "此操作不可用，请刷新页面后重试。",
  });
  // @ts-expect-error 验证解码后的非法 RPC 参数。
  await expect(service.call(DEV, "readRequirementDetails", [])).rejects.toThrow(
    "操作参数无效，请检查输入并重试。",
  );
});

it("readRequirementDetails 返回目录字段与操作历史，缺失需求被拒", async () => {
  const page = await loadPage();
  const detail = await service.call(DEV, "readRequirementDetails", [target], page);
  expect(detail.fields).toContainEqual({ name: "businessNo", value: IR });
  expect(detail.fields).toContainEqual({ name: "name", value: "云龙需求" });
  expect(detail.description).toBe("原文含图描述");
  expect(detail.operationHistory).toContainEqual(
    expect.objectContaining({
      type: "confirmRequirements",
      version: 1,
      employeeNumber: DEV_NUMBER,
    }),
  );
  await expect(
    service.call(DEV, "readRequirementDetails", [{ projectId: PROJECT, irId: "IR404404" }], page),
  ).rejects.toThrow("当前项目不存在该需求。");
});

it("requirements.editableFields 带目录域调用云龙，无方案角色与缺失需求被拒", async () => {
  const page = await loadPage();
  const fields = [
    { field: "name", label: "标题", type: "text", required: true, value: "云龙需求", options: [] },
  ];
  cloud.readCloudDragonEditableFields.mockResolvedValue(fields);
  await expect(service.call(DEV, "requirements.editableFields", [target], page)).resolves.toEqual(
    fields,
  );
  expect(cloud.readCloudDragonEditableFields).toHaveBeenCalledWith(
    { projectId: PROJECT, irId: IR, domain: DOMAIN },
    new Map([[IR, cloudIr]]),
  );

  cloud.readCloudDragonEditableFields.mockClear();
  await expect(
    service.call(OUTSIDER, "requirements.editableFields", [target], page),
  ).rejects.toThrow("此操作需要当前项目的开发或测试角色。");
  await expect(
    service.call(
      DEV,
      "requirements.editableFields",
      [{ projectId: PROJECT, irId: "IR404404" }],
      page,
    ),
  ).rejects.toThrow("当前项目不存在该需求。");
  expect(cloud.readCloudDragonEditableFields).not.toHaveBeenCalled();
});

it("readRequirementImage 按目录原文读取云龙图片，缺失需求被拒", async () => {
  const page = await loadPage();
  const source = "https://example.com/images/shot.png";
  const bytes = Uint8Array.of(137, 80, 78, 71);
  images.readCloudDragonImage.mockResolvedValue(["image/png", "png", bytes]);
  await expect(service.call(DEV, "readRequirementImage", [target, source], page)).resolves.toEqual([
    "image/png",
    "png",
    bytes,
  ]);
  expect(images.readCloudDragonImage).toHaveBeenCalledWith("原文含图描述", source);
  await expect(
    service.call(
      DEV,
      "readRequirementImage",
      [{ projectId: PROJECT, irId: "IR404404" }, source],
      page,
    ),
  ).rejects.toThrow("当前项目不存在该需求。");
});

it("需求评论列表/新增/删除走云龙端口并携带目录域", async () => {
  const page = await loadPage();
  const scope = { projectId: PROJECT, irId: IR, domain: DOMAIN };
  cloud.readCloudDragonComments.mockResolvedValue([{ id: "c1", body: "已有评论" }]);
  await expect(service.call(DEV, "requirementComments.list", [target], page)).resolves.toEqual([
    { id: "c1", body: "已有评论" },
  ]);
  expect(cloud.readCloudDragonComments).toHaveBeenCalledWith(scope);

  cloud.addCloudDragonComment.mockResolvedValue({ id: "c2", body: "新增评论" });
  await expect(
    service.call(DEV, "requirementComments.add", [target, "新增评论"], page),
  ).resolves.toEqual({ id: "c2", body: "新增评论" });
  expect(cloud.addCloudDragonComment).toHaveBeenCalledWith(scope, "新增评论");

  cloud.deleteCloudDragonComment.mockResolvedValue(null);
  await expect(
    service.call(DEV, "requirementComments.delete", [target, "c2"], page),
  ).resolves.toBeNull();
  expect(cloud.deleteCloudDragonComment).toHaveBeenCalledWith(scope, "c2");

  await expect(
    service.call(DEV, "requirementComments.list", [{ projectId: PROJECT, irId: "IR404404" }], page),
  ).rejects.toThrow("当前项目不存在该需求。");
});

it("addDocumentPart 只按定版快照生成分条正文，批次重放与越序被拒", async () => {
  const page = await loadPage();
  cloud.addCloudDragonComment.mockImplementation(async (_scope: unknown, body: string) => ({
    id: "part-comment",
    body,
  }));
  const part = { version: 1, batchId: "batch-1", part: 1 };
  const sent = await service.call(DEV, "requirementComments.addDocumentPart", [target, part], page);
  expect(sent.id).toBe("part-comment");
  expect(cloud.addCloudDragonComment).toHaveBeenCalledWith(
    { projectId: PROJECT, irId: IR, domain: DOMAIN },
    expect.stringContaining(`【${IR} · V1 · 已确认 · 第1条／共1条 · batch-1】`),
  );
  expect(cloud.addCloudDragonComment.mock.calls[0]?.[1]).toContain(CONTENT);

  // 同批次同分条可补发，后续分条超出本批次条数被拒，新批次必须从第一条开始。
  await expect(
    service.call(DEV, "requirementComments.addDocumentPart", [target, part], page),
  ).resolves.toMatchObject({ id: "part-comment" });
  await expect(
    service.call(
      DEV,
      "requirementComments.addDocumentPart",
      [target, { version: 1, batchId: "batch-1", part: 2 }],
      page,
    ),
  ).rejects.toThrow("分条序号超出本次发送范围。");
  await expect(
    service.call(
      DEV,
      "requirementComments.addDocumentPart",
      [target, { version: 1, batchId: "batch-2", part: 2 }],
      page,
    ),
  ).rejects.toThrow("请从第一条开始发送。");
  await expect(
    service.call(
      OUTSIDER,
      "requirementComments.addDocumentPart",
      [target, { version: 1, batchId: "batch-3", part: 1 }],
      page,
    ),
  ).rejects.toThrow("只有开发成员可以执行此操作。");
});

it("分条调用前业务拒绝可核对补发，进入云龙后的未知错误不能补发", async () => {
  const page = await loadPage();
  const part = { version: 1, batchId: "batch-retry", part: 1 };
  await expect(service.call(OUTSIDER, "requirementComments.addDocumentPart", [target, part], page))
    .rejects.toMatchObject({ code: "BUSINESS_RULE_VIOLATION", retryable: true });
  expect(cloud.addCloudDragonComment).not.toHaveBeenCalled();
  const unknown = businessRule("云龙评论写入结果未知。");
  cloud.addCloudDragonComment.mockRejectedValueOnce(unknown);
  await expect(service.call(DEV, "requirementComments.addDocumentPart", [target, part], page))
    .rejects.toBe(unknown);
  expect(unknown).not.toHaveProperty("retryable");
});

it("editField 换域回读无匹配时记史并明确失败，回读命中新业务号时返回新目标", async () => {
  const page = await loadPage();
  const edit = { field: "name", value: "新标题", format: "text" as const, expected: "云龙需求" };
  const changes = [{ field: "name", label: "标题", before: null, after: "新标题" }];

  // 回读目录中找不到移域后的需求：操作历史留在新业务号下，不静默当作成功。
  const lostIr = "IR900102";
  cloud.readCloudDragonRequirements.mockResolvedValueOnce({ ...completeRequirements, items: [] });
  cloud.editCloudDragonRequirement.mockResolvedValueOnce({
    ir: { ...cloudIr, businessNo: lostIr, domain: "900002", name: "新标题" },
    status: "confirmed",
    changes,
  });
  await expect(service.call(DEV, "requirements.editField", [target, edit], page)).rejects.toThrow(
    "当前云龙目录未找到移域后的需求，请刷新项目核对。",
  );
  expect(readRequirementEdits({ projectId: PROJECT, irId: lostIr })).toHaveLength(1);
  expect(readRequirementEdits(target)).toEqual([]);

  // 回读命中：结果指向新业务号，历史随之搬移。
  await invalidateCloudCatalogueAfterEdit();
  const page2 = await loadPage();
  const movedIr = "IR900101";
  const movedSource = { ...cloudIr, businessNo: movedIr, domain: "900002", name: "新标题" };
  cloud.readCloudDragonRequirements.mockResolvedValueOnce({
    ...completeRequirements,
    items: [movedSource],
  });
  cloud.editCloudDragonRequirement.mockResolvedValueOnce({
    ir: movedSource,
    status: "confirmed",
    changes,
  });
  const moved = await service.call(DEV, "requirements.editField", [target, edit], page2);
  expect(moved.status).toBe("confirmed");
  expect(moved.target).toEqual({ projectId: PROJECT, irId: movedIr });
  expect(readRequirementEdits({ projectId: PROJECT, irId: movedIr })).toHaveLength(1);
});

it("同一需求编辑进行中第二次被拒，完成后可再次编辑", async () => {
  const page = await loadPage();
  const edit = { field: "name", value: "并发标题", format: "text" as const, expected: "云龙需求" };
  const result = { ir: cloudIr, status: "confirmed" as const };
  const gate = Promise.withResolvers<typeof result>();
  cloud.editCloudDragonRequirement.mockImplementationOnce(() => gate.promise);
  const first = service.call(DEV, "requirements.editField", [target, edit], page);
  try {
    await expect(service.call(DEV, "requirements.editField", [target, edit], page)).rejects.toThrow(
      "此需求正在保存，请稍后操作。",
    );
  } finally {
    gate.resolve(result);
  }
  await expect(first).resolves.toMatchObject({ status: "confirmed", target });

  cloud.editCloudDragonRequirement.mockResolvedValueOnce({
    ir: cloudIr,
    status: "confirmed",
    changes: [],
  });
  await expect(
    service.call(DEV, "requirements.editField", [target, edit], page),
  ).resolves.toMatchObject({
    status: "confirmed",
  });
});

it("proposals.syncToRedZone 页面未加载/无角色被拒，加载后真发布且并发去重", async () => {
  await expect(service.call(DEV, "proposals.syncToRedZone", [], {})).rejects.toThrow(
    "当前页面尚未加载云龙目录，请刷新项目后重试全量同步。",
  );
  const page = await loadPage();
  await expect(service.call(OUTSIDER, "proposals.syncToRedZone", [], page)).rejects.toThrow(
    "只有开发成员可以执行此操作。",
  );

  const gate = Promise.withResolvers<typeof completed>();
  publish.mockImplementationOnce(() => gate.promise);
  const first = service.call(DEV, "proposals.syncToRedZone", [], page);
  const second = service.call(DEV, "proposals.syncToRedZone", [], page);
  gate.resolve(completed);
  await expect(Promise.all([first, second])).resolves.toEqual([completed, completed]);
  expect(publish).toHaveBeenCalledTimes(1);
  expect(publish.mock.calls[0]?.[0]).toMatchObject({
    projects: [
      {
        projectId: PROJECT,
        requirements: [{ source: { businessNo: IR }, requirementsMarkdown: CONTENT }],
      },
    ],
  });

  // 发布失败不残留“同步中”标记，同页重试可以再次发布。
  publish.mockRejectedValueOnce(new Error("传输通道不可用"));
  await expect(service.call(DEV, "proposals.syncToRedZone", [], page)).rejects.toThrow(
    "传输通道不可用",
  );
  await expect(service.call(DEV, "proposals.syncToRedZone", [], page)).resolves.toEqual(completed);
  expect(publish).toHaveBeenCalledTimes(3);
});

it("手动交接在云龙预读时只计一个任务，排空后仍完成已接纳的发送", async () => {
  const isolated = new AIReqService({ publish });
  const page = {};
  const started = Promise.withResolvers<void>();
  const probe = Promise.withResolvers<typeof completeRequirements>();
  try {
    await isolated.bootstrap(DEV, page);
    cloud.readCloudDragonRequirements.mockImplementationOnce(() => {
      started.resolve();
      return probe.promise;
    });
    const sync = isolated.call(DEV, "proposals.syncToRedZone", [], page);
    await started.promise;
    isolated.pauseHandoff();
    expect(isolated.activeHandoffCount() + isolated.activeBusinessCallCount()).toBe(1);
    probe.resolve(completeRequirements);
    await expect(sync).resolves.toEqual(completed);
    expect(publish).toHaveBeenCalledTimes(1);
    expect(isolated.activeHandoffCount()).toBe(0);
  } finally {
    probe.resolve(completeRequirements);
    await isolated.stopHandoff(true);
  }
});

it("proposals.syncToRedZone 快照准备失败不发布，目录恢复后可重试", async () => {
  cloud.readCloudDragonRequirements.mockRejectedValueOnce(new Error("需求目录读取失败"));
  const page = await loadPage();
  await expect(service.call(DEV, "proposals.syncToRedZone", [], page)).rejects.toThrow(
    "部分云龙项目读取失败，请刷新项目后重试全量同步。",
  );
  expect(publish).not.toHaveBeenCalled();
  await service.call(DEV, "projects.refreshSnapshot", [{ projectId: PROJECT }], page);
  await expect(service.call(DEV, "proposals.syncToRedZone", [], page)).resolves.toEqual(completed);
  expect(publish).toHaveBeenCalledTimes(1);
});

it("较新目录已交接后，旧页面不能交接已移除的 IR，即使条数没变", async () => {
  const oldPage = await loadPage();
  const replacement = "IR900101";
  cloud.readCloudDragonRequirements.mockResolvedValue({
    ...completeRequirements,
    items: [{ ...cloudIr, businessNo: replacement }],
  });
  const currentPage = {};
  await service.call(DEV, "projects.refreshSnapshot", [{ projectId: PROJECT }], currentPage);
  await service.call(DEV, "proposals.syncToRedZone", [], currentPage);

  await expect(service.call(DEV, "proposals.syncToRedZone", [], oldPage)).rejects.toThrow(
    "较新的完整目录已交接，请刷新项目后重试全量同步。",
  );
  expect(publish.mock.calls.map(([snapshot]) =>
    snapshot.projects.flatMap((project) => project.requirements.map(({ source }) => source.businessNo)),
  )).toEqual([[replacement]]);
});

it("定版回执写入失败时，已确认的历史与待确认的正文均保留", async () => {
  const page = await loadPage();
  const file = join(harness.workspace, REQUIREMENTS_PATH);
  const draft = "# 需求\n\n待定版的第二版正文。\n";
  await writeFile(file, draft);
  try {
    const before = await service.call(DEV, "validateDocumentVersion", [target], page);
    expect(before).toMatchObject({ version: 2, issues: [] });
    const action: AIReqCommand = {
      ...target,
      type: "confirmDocumentVersion",
      operationId: "confirm-interrupted",
      snapshot: before.snapshot,
    };
    harness.store.db.exec(`CREATE TEMP TRIGGER fail_confirmation_receipt BEFORE INSERT ON records
      WHEN NEW.name LIKE 'command-receipt:%' BEGIN SELECT RAISE(ABORT, 'confirmation receipt unavailable'); END`);
    try {
      await expect(service.call(DEV, "command", [action, target, readWorkflowRevision()], page))
        .rejects.toThrow("confirmation receipt unavailable");
    } finally {
      harness.store.db.exec("DROP TRIGGER fail_confirmation_receipt");
    }

    expect(storedRequirement(harness.store, IR).documentHistory.map(({ number, materials }) =>
      [number, materials[0]?.content],
    )).toEqual([[1, CONTENT]]);
    await expect(service.call(DEV, "validateDocumentVersion", [target], page)).resolves.toEqual(before);
    expect(await readFile(file, "utf8")).toBe(draft);
  } finally {
    await writeFile(file, CONTENT);
  }
});

it("readWorkflow 返回会话与版本，目录部分失败时刷新被拒且失败项目不投影", async () => {
  const page = await loadPage();
  const view = await service.call(
    DEV,
    "readWorkflow",
    [{ projectId: PROJECT, irId: IR, discussionPhase: "requirements" }],
    page,
  );
  expect(view.view.revision).toBe(readWorkflowRevision());
  expect(view.view.projects[0]?.id).toBe(PROJECT);
  expect(view.session?.sessionId).toBe(sessionRef(PROJECT, IR, "requirements").sessionId);

  cloud.readCloudDragonProjects.mockResolvedValue([
    { id: PROJECT, name: PROJECT_NAME },
    { id: UNAVAILABLE_PROJECT, name: "目录暂不可用" },
  ]);
  cloud.readCloudDragonRequirements.mockImplementation(async (projectId: string) => {
    if (projectId === UNAVAILABLE_PROJECT) throw new Error("需求目录读取失败");
    return completeRequirements;
  });
  await expect(
    service.call(DEV, "projects.refreshSnapshot", [{ projectId: PROJECT }], page),
  ).rejects.toThrow("部分云龙项目读取失败，请重试刷新项目。");

  const page2 = await loadPage();
  await expect(
    service.call(DEV, "readWorkflow", [{ projectId: UNAVAILABLE_PROJECT }], page2),
  ).rejects.toThrow("当前项目的云龙需求暂未读取，请刷新项目后重试。");
  await expect(
    service.call(DEV, "readWorkflow", [{ projectId: PROJECT }], page2),
  ).resolves.toMatchObject({ view: { releaseReadFailures: [UNAVAILABLE_PROJECT] } });

  cloud.readCloudDragonProjects.mockResolvedValue([{ id: PROJECT, name: PROJECT_NAME }]);
  await expect(
    service.call(DEV, "projects.refreshSnapshot", [{ projectId: PROJECT }], page2),
  ).resolves.toMatchObject({ view: { projects: [{ id: PROJECT }] } });
});

it("同页重连接续自己的目录，其他页与宽限期后的连接读取新目录", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const closers: (() => void)[] = [];
  const onClose = (listener: () => void) => {
    closers.push(listener);
  };
  try {
    const first = service.bindCataloguePage(DEV, "workbench-a", onClose);
    await service.bootstrap(DEV, first);
    const readTitle = async (page: typeof first) => {
      const detail = await service.call(DEV, "readRequirementDetails", [target], page);
      return detail.fields.find(({ name }) => name === "name")?.value;
    };

    closers[0]!();
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    cloud.readCloudDragonRequirements.mockResolvedValue({
      ...completeRequirements,
      items: [{ ...cloudIr, name: "目录已更新" }],
    });
    await invalidateCloudCatalogueAfterEdit();

    const reconnected = service.bindCataloguePage(DEV, "workbench-a", onClose);
    const secondPage = service.bindCataloguePage(DEV, "workbench-b", onClose);
    const reusedAccount = service.bindCataloguePage(DEV, "workbench-a", onClose, "90000009");
    expect(await readTitle(reconnected)).toBe("云龙需求");
    expect(await readTitle(secondPage)).toBe("目录已更新");
    expect(await readTitle(reusedAccount)).toBe("目录已更新");

    closers[1]!();
    await vi.advanceTimersByTimeAsync(31 * 60_000);
    const expired = service.bindCataloguePage(DEV, "workbench-a", onClose);
    expect(await readTitle(expired)).toBe("目录已更新");
  } finally {
    vi.useRealTimers();
  }
});

it("retrySession 匹配的已发布会话通过，切换后的会话被拒", async () => {
  const page = await loadPage();
  const selection = { projectId: PROJECT, irId: IR, discussionPhase: "requirements" as const };
  const sessionId = sessionRef(PROJECT, IR, "requirements").sessionId;
  setOmpDefaultModel(undefined);
  await service.call(DEV, "readWorkflow", [selection], page);
  await expect(service.call(DEV, "retrySession", [selection, sessionId], page))
    .rejects.toThrow("OMP 默认模型不可用，请检查服务端 OMP 配置后重试。");
  setOmpDefaultModel({ providerId: "test-provider", modelId: "test-model", reasoning: "off" });
  try {
    await expect(service.call(DEV, "retrySession", [selection, sessionId], page))
      .rejects.toThrow("会话不存在或当前无法访问");
    await service.call(DEV, "readWorkflow", [selection], page);
    await expect(
      service.call(DEV, "retrySession", [selection, sessionId], page),
    ).resolves.toBeNull();
  } finally {
    setOmpDefaultModel(undefined);
  }
  await expect(
    service.call(DEV, "retrySession", [selection, "other-session"], page),
  ).rejects.toThrow("会话已切换或不存在。");
});

it("clearDiscussionHistory 未装配原生运行时明确失败，装配后转发且会话须匹配", async () => {
  const isolated = new AIReqService({ publish });
  const page = {};
  await isolated.bootstrap(DEV, page);
  const selection = { projectId: PROJECT, irId: IR, discussionPhase: "requirements" as const };
  const sessionId = sessionRef(PROJECT, IR, "requirements").sessionId;
  await expect(
    isolated.call(DEV, "clearDiscussionHistory", [selection, sessionId, "epoch-1", 3], page),
  ).rejects.toThrow("讨论原生运行时未装配。");

  const clear = vi.fn();
  isolated.bindDiscussionHistoryRuntime(clear);
  expect(() => isolated.bindDiscussionHistoryRuntime(clear)).toThrow("讨论原生运行时已装配。");
  await expect(
    isolated.call(DEV, "clearDiscussionHistory", [selection, sessionId, "epoch-9", 7], page),
  ).resolves.toBeNull();
  expect(clear).toHaveBeenCalledWith(sessionId, "epoch-9", 7);
  await expect(
    isolated.call(DEV, "clearDiscussionHistory", [selection, "other-session", "epoch-9", 7], page),
  ).rejects.toThrow("会话已切换或不存在。");
  await expect(
    isolated.call(
      DEV,
      "clearDiscussionHistory",
      [{ projectId: PROJECT, irId: IR }, sessionId, "epoch-9", 7],
      page,
    ),
  ).rejects.toThrow("会话已切换或不存在。");
  expect(clear).toHaveBeenCalledTimes(1);
});

it("prompts.save 落库并广播，过期版本与无效角色被拒", async () => {
  const page = await loadPage();
  const boot = await service.bootstrap(DEV, page);
  const events: string[] = [];
  const sub = service.onDidChange((event) => events.push(event.type));
  try {
    const saved = { ...boot.prompts.saved, requirements: "追加：先核对验收标准。" };
    await expect(
      service.call(DEV, "prompts.save", [saved, boot.prompts.revision], page),
    ).resolves.toBeNull();
    expect(events).toContain("prompts");
    const after = await service.bootstrap(DEV, page);
    expect(after.prompts.saved.requirements).toBe("追加：先核对验收标准。");
    expect(after.prompts.revision).toBe(boot.prompts.revision + 1);
    await expect(
      service.call(DEV, "prompts.save", [saved, boot.prompts.revision], page),
    ).rejects.toThrow("追加指令版本已变化，请重新读取。");
    await expect(
      service.call(DEV, "prompts.save", [{ bogusRole: "x" }, after.prompts.revision], page),
    ).rejects.toThrow("无效 Agent 追加指令。");
  } finally {
    sub.dispose();
  }
});

it("自动全量同步失败后定时重试，且不重复发送在途快照", async () => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  const gate = Promise.withResolvers<typeof completed>();
  const background = new AIReqService({ publish });
  try {
    const period = AIREQ_FULL_SYNC_INTERVAL_MINUTES * 60_000;
    cloud.readCloudDragonProjects.mockRejectedValueOnce(new Error("项目列表暂不可读"));
    await vi.advanceTimersByTimeAsync(period);
    expect(publish).not.toHaveBeenCalled();

    // 显式刷新清除失败快照，下一轮定时传输使用已恢复的目录。
    await background.call(DEV, "projects.refreshSnapshot", [{ projectId: PROJECT }]);
    publish.mockImplementationOnce(() => gate.promise);
    await vi.advanceTimersByTimeAsync(period * 2);
    expect(publish).toHaveBeenCalledTimes(1);
    gate.resolve(completed);
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(period);
    expect(publish).toHaveBeenCalledTimes(2);
    expect(publish.mock.calls[1]?.[0]).toMatchObject({
      projects: [{ projectId: PROJECT, requirements: [{ requirementsMarkdown: CONTENT }] }],
    });
  } finally {
    gate.resolve(completed);
    await background.stopHandoff(true);
    vi.useRealTimers();
  }
});

it("validateDocumentVersion 经服务返回用于签字的正文版本与文件摘要", async () => {
  const page = await loadPage();
  await expect(service.call(DEV, "validateDocumentVersion", [target], page)).resolves.toMatchObject(
    {
      scope: "requirements",
      version: 1,
      fileCount: 1,
      issues: [],
      files: [
        { path: REQUIREMENTS_PATH, sha256: sha256(CONTENT), size: Buffer.byteLength(CONTENT) },
      ],
    },
  );
});

it("评审已受理但执行端未装配时显示失败报告，同编号重放不追加失败记录", async () => {
  const page = await loadPage();
  const action: AIReqCommand = {
    ...target,
    type: "reviewDocuments",
    agent: "requirements",
    operationId: "review-without-runtime",
  };
  const accepted = await service.call(
    DEV,
    "command",
    [action, target, readWorkflowRevision()],
    page,
  );
  expect(accepted.receipt).toMatchObject({
    operationId: action.operationId,
    actorEmployeeId: DEV.employeeId,
    status: "completed",
  });
  await expect(
    service.call(DEV, "command", [action, target, readWorkflowRevision()], page),
  ).resolves.toEqual(accepted);
  const review = await service.call(DEV, "readWorkflow", [target], page);
  expect(review.view.requirements[0]?.documentReviews).toEqual([
    expect.objectContaining({
      agent: "requirements",
      status: "failed",
      report: "需求评审未能开始，请重新发起。",
      version: 1,
    }),
  ]);
});

it("云龙核实已移除后无需再刷新即可拦截旧页；待核对不等于已删除", async () => {
  const page = await loadPage();
  const another = await loadPage();
  cloud.deleteCloudDragonRequirement.mockResolvedValueOnce({ status: "pending", irId: IR })
    .mockResolvedValueOnce({ status: "absent", irId: IR });
  await service.call(DEV, "requirements.delete", [{ ...target, operationId: "delete-pending" }], another);
  await expect(service.call(DEV, "validateDocumentVersion", [target], page)).resolves.toMatchObject({ version: 1 });
  await service.call(DEV, "requirements.delete", [{ ...target, operationId: "delete-absent" }], another);
  await expect(service.call(DEV, "validateDocumentVersion", [target], page))
    .rejects.toThrow("当前项目不存在该需求");
});

it("另一页刷新移除 IR 后旧标签不能再预检、定版或评审，已接纳的回执仍可重读", async () => {
  const page = await loadPage();
  const { snapshot } = await service.call(DEV, "validateDocumentVersion", [target], page);
  const review = {
    ...target, type: "reviewDocuments", agent: "requirements", operationId: "review-before-delete",
  } as const;
  const submit = (action: AIReqCommand) =>
    service.call(DEV, "command", [action, target, readWorkflowRevision()], page);
  const accepted = await submit(review);
  cloud.readCloudDragonRequirements.mockResolvedValue({ ...completeRequirements, items: [] });
  await service.call(DEV, "projects.refreshSnapshot", [{ projectId: PROJECT }], {});
  await expect(submit(review)).resolves.toEqual(accepted);
  await expect(service.call(DEV, "validateDocumentVersion", [target], page))
    .rejects.toThrow("当前项目不存在该需求");
  await expect(submit({ ...review, operationId: "review-after-delete" }))
    .rejects.toThrow("当前项目不存在该需求");
  await expect(submit({ ...target, type: "confirmDocumentVersion", operationId: "confirm-after-delete", snapshot }))
    .rejects.toThrow("当前项目不存在该需求");

  cloud.readCloudDragonRequirements.mockRejectedValueOnce(new Error("项目读取失败"));
  await expect(service.call(DEV, "projects.refreshSnapshot", [{ projectId: PROJECT }], {}))
    .rejects.toThrow("部分云龙项目读取失败");
  await expect(submit(review)).resolves.toEqual(accepted);
  await expect(submit({ ...target, type: "confirmDocumentVersion", operationId: "confirm-after-outage", snapshot }))
    .rejects.toThrow("当前项目不存在该需求");
  await expect(service.call(DEV, "validateDocumentVersion", [target], page))
    .rejects.toThrow("当前项目不存在该需求");
});

it("projects.saveRepository 回执去重、并发合并、失败释放编号并真实落库", async () => {
  const page = await loadPage();
  const receiptKey = (operationId: string) =>
    `repository-receipt:${JSON.stringify([DEV.employeeId, DEV.clientId, operationId])}`;
  const storedRepository = () =>
    new Map(harness.store.get<[string, Record<string, unknown>][]>("repositories"));

  // 操作编号空白或过长在触达项目设置前被拒。
  const base = {
    projectId: PROJECT,
    repositoryUrl: "",
    defaultBranch: "",
    workDirectory: harness.workspace,
    expectedRevision: 1,
    operationId: "save-same-1",
  };
  await expect(
    service.call(DEV, "projects.saveRepository", [{ ...base, operationId: "   " }], page),
  ).rejects.toThrow("操作身份无效，请重新进入工作区。");
  await expect(
    service.call(DEV, "projects.saveRepository", [{ ...base, operationId: "x".repeat(201) }], page),
  ).rejects.toThrow("操作身份无效，请重新进入工作区。");

  // 内容未变的保存只写回执不推进版本；同编号重放不依赖页面目录，换内容被拒。
  await expect(service.call(DEV, "projects.saveRepository", [base], page)).resolves.toBeNull();
  expect(typeof harness.store.get<string>(receiptKey("save-same-1"))).toBe("string");
  expect(storedRepository().get(PROJECT)?.["revision"]).toBe(1);
  await expect(service.call(DEV, "projects.saveRepository", [base], {})).resolves.toBeNull();
  await expect(
    service.call(
      DEV,
      "projects.saveRepository",
      [{ ...base, workDirectory: join(harness.root, "elsewhere") }],
      page,
    ),
  ).rejects.toThrow("操作编号不能复用于不同输入，请重新操作。");

  // 真变更：目录落盘、版本推进且工作流项目随设置刷新。
  const changedDir = join(harness.root, "work-change");
  await expect(
    service.call(
      DEV,
      "projects.saveRepository",
      [{ ...base, operationId: "save-change-1", workDirectory: changedDir }],
      page,
    ),
  ).resolves.toBeNull();
  expect(storedRepository().get(PROJECT)).toMatchObject({ revision: 2, workDirectory: changedDir });
  expect(storedWorkflow(harness.store).projects.map(({ id }) => id)).toContain(PROJECT);

  // 并发同编号同输入合并为一次保存；同编号换输入在在途时即被拒。
  const concurrentDir = join(harness.root, "work-concurrent");
  const concurrent = {
    ...base,
    operationId: "save-concurrent-1",
    workDirectory: concurrentDir,
    expectedRevision: 2,
  };
  const first = service.call(DEV, "projects.saveRepository", [concurrent], page);
  const second = service.call(DEV, "projects.saveRepository", [concurrent], page);
  await expect(
    service.call(
      DEV,
      "projects.saveRepository",
      [{ ...concurrent, workDirectory: changedDir }],
      page,
    ),
  ).rejects.toThrow("操作编号不能复用于不同输入，请重新操作。");
  await expect(first).resolves.toBeNull();
  await expect(second).resolves.toBeNull();
  expect(storedRepository().get(PROJECT)?.["revision"]).toBe(3);

  // 明确失败后在途记录的结果被清除：同编号修正预期版本（不改变指纹）可以重试成功。
  const retryInput = {
    ...concurrent,
    operationId: "save-retry-1",
    expectedRevision: 999,
  };
  await expect(service.call(DEV, "projects.saveRepository", [retryInput], page)).rejects.toThrow(
    "项目配置已变化，请重新读取。",
  );
  await expect(
    service.call(DEV, "projects.saveRepository", [{ ...retryInput, expectedRevision: 3 }], page),
  ).resolves.toBeNull();
  expect(typeof harness.store.get<string>(receiptKey("save-retry-1"))).toBe("string");
  expect(storedRepository().get(PROJECT)?.["revision"]).toBe(3);
});
