import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "bun:test";
import { IZCodeAgentService, ServiceCollection } from "@zcode/services";
import { AIREQ_ROLE_ADMINISTRATOR, IAIReqService, type AIReqCommand } from "@zcode/services/aireq";
import { withAIReqIdentity } from "../../../packages/server/src/aireq/identity.js";
import { applyProposalMutation } from "../../../packages/server/src/aireq/proposal-mutations.js";
import {
  openProduction,
  productionStore,
  type ProductionStore,
} from "../../../packages/server/src/aireq/production-store.js";
import { syncProjectNames } from "../../../packages/server/src/aireq/project-settings.js";
import { AIReqService, getConnectionServices } from "../../../packages/server/src/aireq/service.js";
import {
  configureAIReqAdministrators,
  importSystemAllowlist,
  readSystemAllowlist,
} from "../../../packages/server/src/aireq/system-allowlist.js";
import {
  applyWorkflowAction,
  canAccessSolution,
  importProjectRoleMembers,
  readWorkflowRevision,
  requireDevelopmentAccess,
  requireSolutionAccess,
} from "../../../packages/server/src/aireq/workflow.js";
import type { WorkflowState } from "../../../packages/server/src/aireq/workflow-state.js";
import { allowlistBytes, expectBusinessReject, expectBusinessThrow, memberRow } from "./helpers.js";

const projectA = "project-roles-a";
const projectB = "project-roles-b";
const projectC = "project-roles-c";

const adminId = { employeeId: AIREQ_ROLE_ADMINISTRATOR, clientId: "roles-admin" };
const dev1 = "a00000001";
const tester = "b00000002";
const plain = "c00000003";
const appendedAdmin = "g76543210";
const outsider = "z00000009";

const devRow = memberRow({ account: dev1, employeeNumber: "00000001", nameZh: "开发甲" });
const testerRow = memberRow({
  account: tester,
  employeeNumber: "00000002",
  nameZh: "测试乙",
});
const plainRow = memberRow({
  account: plain,
  employeeNumber: "00000003",
  nameZh: "普通丙",
});
const appendedAdminRow = memberRow({
  account: appendedAdmin,
  employeeNumber: "76543210",
  nameZh: "追加管理员",
});

let root: string;
let store: ProductionStore;
let service: AIReqService;

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "aireq-roles-"));
  store = openProduction("yellow", join(root, "yellow-data"), join(root, "exchange"));
  syncProjectNames([
    { id: projectA, name: "角色甲项目" },
    { id: projectB, name: "角色乙项目" },
    { id: projectC, name: "角色丙项目" },
  ]);
  service = new AIReqService({
    publish: async () => ({
      status: "confirmed",
      sequence: 1,
      projectCount: 0,
      count: 0,
      documentCount: 0,
    }),
  });
  await replaceAllowlist([devRow, testerRow, plainRow, appendedAdminRow]);
});

afterAll(async () => {
  configureAIReqAdministrators([]);
  store.db.close();
  await rm(root, { recursive: true, force: true });
});

async function replaceAllowlist(rows: readonly (readonly unknown[])[]) {
  const revision = withAIReqIdentity(adminId, () => readSystemAllowlist().revision);
  const bytes = await allowlistBytes(rows);
  return withAIReqIdentity(adminId, () => importSystemAllowlist(bytes, true, revision));
}

const as = <T>(employeeId: string, fn: () => T): T =>
  withAIReqIdentity({ employeeId, clientId: `roles-${employeeId}` }, fn);

describe("applyProposalMutation 纯变更", () => {
  it("添加成员只追加一条按工号记录，删除仅精确移除项目与角色组合", () => {
    const state: WorkflowState = {
      revision: 0,
      projects: [],
      requirements: [],
      projectRoleMembers: [],
    };
    const add = (role: "development" | "testing") =>
      applyProposalMutation(
        state,
        {
          type: "addProjectRoleMember",
          projectId: projectA,
          employeeId: dev1,
          role,
          operationId: "op",
        },
        projectA,
        "00000001",
      );
    add("development");
    add("testing");
    // 纯函数无条件追加：查重是调用方（工作流）职责，重复调用会再追加一条。
    add("development");
    expect(state.projectRoleMembers).toEqual([
      { projectId: projectA, employeeNumber: "00000001", role: "development" },
      { projectId: projectA, employeeNumber: "00000001", role: "testing" },
      { projectId: projectA, employeeNumber: "00000001", role: "development" },
    ]);

    applyProposalMutation(
      state,
      {
        type: "removeProjectRoleMember",
        projectId: projectA,
        employeeId: dev1,
        role: "development",
        operationId: "op",
      },
      projectA,
      "00000001",
    );
    expect(state.projectRoleMembers).toEqual([
      { projectId: projectA, employeeNumber: "00000001", role: "testing" },
    ]);

    applyProposalMutation(
      state,
      {
        type: "removeProjectRoleMember",
        projectId: projectB,
        employeeId: dev1,
        role: "testing",
        operationId: "op",
      },
      projectB,
      "00000001",
    );
    expect(state.projectRoleMembers).toHaveLength(1);
  });
});

describe("项目角色名单批量导入", () => {
  it("管理员按工号导入开发与测试成员，重复导入计 skipped 且不递增修订", async () => {
    const devBytes = await allowlistBytes([devRow]);
    await expect(
      as(AIREQ_ROLE_ADMINISTRATOR, () =>
        importProjectRoleMembers(projectA, "development", devBytes),
      ),
    ).resolves.toEqual({ added: 1, skipped: 0 });

    const testerBytes = await allowlistBytes([testerRow]);
    await expect(
      as(AIREQ_ROLE_ADMINISTRATOR, () =>
        importProjectRoleMembers(projectA, "testing", testerBytes),
      ),
    ).resolves.toEqual({ added: 1, skipped: 0 });

    const revision = readWorkflowRevision();
    await expect(
      as(AIREQ_ROLE_ADMINISTRATOR, () =>
        importProjectRoleMembers(projectA, "development", devBytes),
      ),
    ).resolves.toEqual({ added: 0, skipped: 1 });
    expect(readWorkflowRevision()).toBe(revision);

    const persisted = productionStore().get<WorkflowState>("workflow")!;
    expect(persisted.projectRoleMembers).toEqual(
      expect.arrayContaining([
        { projectId: projectA, employeeNumber: "00000001", role: "development" },
        { projectId: projectA, employeeNumber: "00000002", role: "testing" },
      ]),
    );
    for (const entry of persisted.projectRoleMembers) {
      expect(entry).not.toHaveProperty("employeeId");
    }
  });

  it("非管理员导入被拒绝且优先于项目存在性检查", async () => {
    const bytes = await allowlistBytes([plainRow]);
    await expectBusinessReject(
      as(plain, () => importProjectRoleMembers(projectA, "development", bytes)),
      "只有管理员可以修改项目角色名单。",
    );
    await expectBusinessReject(
      as(tester, () => importProjectRoleMembers("不存在项目", "development", bytes)),
      "只有管理员可以修改项目角色名单。",
    );
  });

  it("未知项目被拒绝", async () => {
    const bytes = await allowlistBytes([plainRow]);
    await expectBusinessReject(
      as(AIREQ_ROLE_ADMINISTRATOR, () =>
        importProjectRoleMembers("不存在项目", "development", bytes),
      ),
      "请选择已有项目。",
    );
  });

  it("账号与工号和白名单不匹配时整批拒绝、不产生部分添加", async () => {
    const mismatched = memberRow({
      account: "d00000004",
      employeeNumber: "00000002",
      nameZh: "错配",
    });
    const bytes = await allowlistBytes([plainRow, mismatched]);
    await expectBusinessReject(
      as(AIREQ_ROLE_ADMINISTRATOR, () => importProjectRoleMembers(projectB, "testing", bytes)),
      "第 1 个工作表第 3 行的账号和工号与系统白名单不匹配，请核对后重新导入。",
    );
    const persisted = productionStore().get<WorkflowState>("workflow")!;
    expect(persisted.projectRoleMembers.filter((e) => e.projectId === projectB)).toEqual([]);
  });

  it("部门为空的行在导入中被跳过且不计入 added/skipped", async () => {
    const bytes = await allowlistBytes([
      memberRow({ account: plain, employeeNumber: "00000003", department: "" }),
      plainRow,
    ]);
    await expect(
      as(AIREQ_ROLE_ADMINISTRATOR, () => importProjectRoleMembers(projectC, "development", bytes)),
    ).resolves.toEqual({ added: 1, skipped: 0 });
    as(plain, () => {
      expect(() => requireDevelopmentAccess(projectC)).not.toThrow();
    });
  });

  it("追加管理员本人已在名单中时以管理员规则拒绝写入项目名单", async () => {
    configureAIReqAdministrators([appendedAdmin]);
    try {
      const bytes = await allowlistBytes([appendedAdminRow]);
      await expectBusinessReject(
        as(AIREQ_ROLE_ADMINISTRATOR, () =>
          importProjectRoleMembers(projectB, "development", bytes),
        ),
        "第 1 个工作表第 2 行：管理员已拥有所有项目的开发和测试权限。",
      );
    } finally {
      configureAIReqAdministrators([]);
    }
  });
});

describe("项目角色权限矩阵", () => {
  it("开发成员仅对所属项目有开发权；测试成员仅可访问方案；普通与无身份成员无权", () => {
    as(dev1, () => {
      expect(() => requireDevelopmentAccess()).not.toThrow();
      expect(() => requireDevelopmentAccess(projectA)).not.toThrow();
      expectBusinessThrow(() => requireDevelopmentAccess(projectB), "只有开发成员可以执行此操作。");
      expect(canAccessSolution(projectA)).toBe(true);
      expect(canAccessSolution(projectB)).toBe(false);
      expect(() => requireSolutionAccess(projectA)).not.toThrow();
      expectBusinessThrow(
        () => requireSolutionAccess(projectB),
        "此操作需要当前项目的开发或测试角色。",
      );
    });
    as(tester, () => {
      expect(canAccessSolution(projectA)).toBe(true);
      expect(canAccessSolution(projectB)).toBe(false);
      expect(() => requireSolutionAccess(projectA)).not.toThrow();
      expectBusinessThrow(() => requireDevelopmentAccess(projectA), "只有开发成员可以执行此操作。");
      expectBusinessThrow(() => requireDevelopmentAccess(), "只有开发成员可以执行此操作。");
    });
    as(plain, () => {
      expect(canAccessSolution(projectA)).toBe(false);
      expectBusinessThrow(() => requireDevelopmentAccess(projectA), "只有开发成员可以执行此操作。");
      expectBusinessThrow(
        () => requireSolutionAccess(projectA),
        "此操作需要当前项目的开发或测试角色。",
      );
    });
    expect(canAccessSolution(projectA)).toBe(false);
    expectBusinessThrow(() => requireDevelopmentAccess(), "只有开发成员可以执行此操作。");
    expectBusinessThrow(
      () => requireSolutionAccess(projectA),
      "此操作需要当前项目的开发或测试角色。",
    );
  });

  it("内置与追加管理员拥有任意项目开发与方案访问权且无需名单记录", () => {
    configureAIReqAdministrators([appendedAdmin]);
    try {
      for (const employeeId of [AIREQ_ROLE_ADMINISTRATOR, appendedAdmin]) {
        as(employeeId, () => {
          expect(() => requireDevelopmentAccess("任意项目")).not.toThrow();
          expect(() => requireDevelopmentAccess()).not.toThrow();
          expect(canAccessSolution("任意项目")).toBe(true);
          expect(canAccessSolution("")).toBe(false);
          expect(() => requireSolutionAccess("任意项目")).not.toThrow();
        });
      }
    } finally {
      configureAIReqAdministrators([]);
    }
  });
});

function roleCommand(
  overrides: Partial<
    Extract<AIReqCommand, { type: "addProjectRoleMember" | "removeProjectRoleMember" }>
  > = {},
): Extract<AIReqCommand, { type: "addProjectRoleMember" | "removeProjectRoleMember" }> {
  return {
    type: "addProjectRoleMember",
    projectId: projectB,
    employeeId: plain,
    role: "development",
    operationId: "direct-op",
    ...overrides,
  };
}

describe("工作流命令增删单个项目成员", () => {
  it("添加成功回执记录操作者与新修订、权限立即生效且工作流落库", () => {
    const before = readWorkflowRevision();
    const receipt = vi.fn();
    const result = as(AIREQ_ROLE_ADMINISTRATOR, () =>
      applyWorkflowAction(roleCommand(), { projectId: projectB }, receipt),
    );
    expect(result.result.projectId).toBe(projectB);
    expect(result.result.receipt).toMatchObject({
      operationId: "direct-op",
      actorEmployeeId: AIREQ_ROLE_ADMINISTRATOR,
      type: "addProjectRoleMember",
      status: "completed",
      revision: before + 1,
    });
    expect(receipt).toHaveBeenCalledTimes(1);
    expect(receipt).toHaveBeenCalledWith(result.result);
    expect(readWorkflowRevision()).toBe(before + 1);
    as(plain, () => {
      expect(() => requireDevelopmentAccess(projectB)).not.toThrow();
      expectBusinessThrow(() => requireDevelopmentAccess(projectA), "只有开发成员可以执行此操作。");
    });
    const persisted = productionStore().get<WorkflowState>("workflow")!;
    expect(persisted.projectRoleMembers).toContainEqual({
      projectId: projectB,
      employeeNumber: "00000003",
      role: "development",
    });
  });

  it("重复添加、无效目标与越权目标均被拒绝且修订不变", () => {
    const before = readWorkflowRevision();
    const cases: [AIReqCommand, string][] = [
      [roleCommand({ operationId: "dup" }), "该工号已在当前角色名单中。"],
      [
        roleCommand({ operationId: "bad-project", projectId: "不存在项目" }),
        "请选择已有项目并输入有效工号。",
      ],
      [
        roleCommand({ operationId: "bad-format", employeeId: "bad" }),
        "请选择已有项目并输入有效工号。",
      ],
      [
        roleCommand({ operationId: "builtin", employeeId: AIREQ_ROLE_ADMINISTRATOR }),
        "管理员已拥有所有项目的开发和测试权限。",
      ],
      [
        roleCommand({ operationId: "outsider", employeeId: outsider }),
        "该人员已不在系统白名单内，请重新选择。",
      ],
      [
        roleCommand({
          operationId: "wrong-role-remove",
          type: "removeProjectRoleMember",
          role: "testing",
        }),
        "该工号已不在当前角色名单中，请重新读取。",
      ],
    ];
    for (const [action, message] of cases) {
      expectBusinessThrow(
        () =>
          as(AIREQ_ROLE_ADMINISTRATOR, () => applyWorkflowAction(action, { projectId: projectB })),
        message,
      );
    }
    as(plain, () =>
      expectBusinessThrow(
        () =>
          applyWorkflowAction(roleCommand({ operationId: "non-admin" }), { projectId: projectB }),
        "只有管理员可以修改项目角色名单。",
      ),
    );
    expect(readWorkflowRevision()).toBe(before);
  });

  it("追加管理员作为目标同样被拒绝", () => {
    configureAIReqAdministrators([appendedAdmin]);
    try {
      expectBusinessThrow(
        () =>
          as(AIREQ_ROLE_ADMINISTRATOR, () =>
            applyWorkflowAction(
              roleCommand({
                operationId: "appended-target",
                employeeId: appendedAdmin,
              }),
              { projectId: projectB },
            ),
          ),
        "管理员已拥有所有项目的开发和测试权限。",
      );
    } finally {
      configureAIReqAdministrators([]);
    }
  });

  it("移除成功后权限立即撤销，再次移除被拒绝", () => {
    as(AIREQ_ROLE_ADMINISTRATOR, () =>
      applyWorkflowAction(
        roleCommand({ type: "removeProjectRoleMember", operationId: "remove-plain" }),
        { projectId: projectB },
      ),
    );
    as(plain, () =>
      expectBusinessThrow(() => requireDevelopmentAccess(projectB), "只有开发成员可以执行此操作。"),
    );
    expectBusinessThrow(
      () =>
        as(AIREQ_ROLE_ADMINISTRATOR, () =>
          applyWorkflowAction(
            roleCommand({ type: "removeProjectRoleMember", operationId: "remove-again" }),
            { projectId: projectB },
          ),
        ),
      "该工号已不在当前角色名单中，请重新读取。",
    );
  });
});

describe("白名单变动后角色有效性按工号判定", () => {
  it("成员被移出白名单即失去角色，重新加入后恢复，且角色跟随工号而非账号", async () => {
    // 先去掉开发甲：角色记录仍在工作流中，但解析不到白名单账号。
    await replaceAllowlist([testerRow, plainRow, appendedAdminRow]);
    as(dev1, () => {
      expectBusinessThrow(() => requireDevelopmentAccess(projectA), "只有开发成员可以执行此操作。");
      expect(canAccessSolution(projectA)).toBe(false);
    });
    as(tester, () => {
      expect(canAccessSolution(projectA)).toBe(true);
    });

    // 同一工号换发新账号：角色转到新账号，旧账号无权。
    const reissuedRow = memberRow({
      account: "e00000001",
      employeeNumber: "00000001",
      nameZh: "开发甲（新账号）",
    });
    await replaceAllowlist([testerRow, plainRow, appendedAdminRow, reissuedRow]);
    as(dev1, () => {
      expectBusinessThrow(() => requireDevelopmentAccess(projectA), "只有开发成员可以执行此操作。");
    });
    as("e00000001", () => {
      expect(() => requireDevelopmentAccess(projectA)).not.toThrow();
    });

    // 恢复原名单，权限回到原账号。
    await replaceAllowlist([devRow, testerRow, plainRow, appendedAdminRow]);
    as(dev1, () => {
      expect(() => requireDevelopmentAccess(projectA)).not.toThrow();
    });
    as("e00000001", () => {
      expect(canAccessSolution(projectA)).toBe(false);
    });
  });
});

describe("项目角色导入期间项目被移除", () => {
  it("解析期间目录更新移除了目标项目时拒绝落库，恢复目录后可正常导入", async () => {
    const bytes = await allowlistBytes([plainRow]);
    const pending = as(AIREQ_ROLE_ADMINISTRATOR, () =>
      importProjectRoleMembers(projectC, "testing", bytes),
    );
    // 解析尚未完成时先更新目录：第二道项目存在性检查应拦下本次导入。
    syncProjectNames([
      { id: projectA, name: "角色甲项目" },
      { id: projectB, name: "角色乙项目" },
    ]);
    try {
      await expectBusinessReject(pending, "当前项目不存在，请重新选择。");
    } finally {
      syncProjectNames([
        { id: projectA, name: "角色甲项目" },
        { id: projectB, name: "角色乙项目" },
        { id: projectC, name: "角色丙项目" },
      ]);
    }
    const persisted = productionStore().get<WorkflowState>("workflow")!;
    expect(
      persisted.projectRoleMembers.filter((e) => e.projectId === projectC && e.role === "testing"),
    ).toEqual([]);
  });
});

describe("通过服务调用的权限闸门与命令回执", () => {
  it("白名单外身份在一切业务路径前被拒，白名单成员可搜索目录但不可读名单", async () => {
    await expectBusinessReject(
      service.call({ employeeId: outsider, clientId: "outsider-client" }, "allowlist.read", []),
      "当前账号未加入系统白名单。",
    );
    await expectBusinessReject(
      service.call({ employeeId: plain, clientId: "plain-client" }, "allowlist.read", []),
      "只有管理员可以管理系统白名单。",
    );
    const found = await service.call(
      { employeeId: plain, clientId: "plain-client" },
      "directory.searchPeople",
      ["开发甲"],
    );
    expect(found.map((p) => p.account)).toEqual([dev1]);
    const snapshot = await service.call(adminId, "allowlist.read", []);
    expect(snapshot.members.map((m) => m.account)).toContain(dev1);
  });

  it("账号换绑工号后，旧连接不能覆盖新工号的列表偏好", async () => {
    const identity = { employeeId: "a00000005", clientId: "reassigned-account" };
    const original = memberRow({ account: identity.employeeId, employeeNumber: "00000005" });
    const reassigned = memberRow({ account: identity.employeeId, employeeNumber: "00000006" });
    const otherMembers = [devRow, testerRow, plainRow, appendedAdminRow];
    const services = new ServiceCollection()
      .register(IAIReqService, service.remote)
      .register(IZCodeAgentService, {} as IZCodeAgentService);
    const connect = (clientId: string) => {
      const caller = { ...identity, clientId };
      const connection = getConnectionServices(services, caller).get(
        IAIReqService.channelName,
      ) as IAIReqService;
      return {
        read: () => connection.call(caller, "proposalTable.readPreferences", []),
        save: (column: "id" | "title" | "owner") =>
          connection.call(caller, "proposalTable.savePreferences", [
            { columns: [column], sort: { column, direction: "ascending" } },
            false,
          ]),
      };
    };

    await replaceAllowlist([...otherMembers, original]);
    try {
      const oldConnection = connect(identity.clientId);
      await oldConnection.save("id");
      expect(await oldConnection.read()).toMatchObject({ columns: ["id"] });

      await replaceAllowlist([...otherMembers, reassigned]);
      const newConnection = connect("reassigned-account-reconnected");
      expect(await newConnection.read()).toBeNull();
      await newConnection.save("title");

      const staleWrite = Promise.resolve().then(() => oldConnection.save("owner"));
      await staleWrite.catch(() => undefined);
      expect(await newConnection.read()).toMatchObject({ columns: ["title"] });
      await expectBusinessReject(staleWrite, "连接身份已变化，请重新进入工作区。");
    } finally {
      await replaceAllowlist(otherMembers);
    }
  });

  it("服务引导对白名单外与无效身份在读取目录前拒绝", async () => {
    await expectBusinessReject(
      service.bootstrap({ employeeId: outsider, clientId: "outsider-client" }),
      "当前账号未加入系统白名单。",
    );
    await expectBusinessReject(
      service.bootstrap({ employeeId: "bad", clientId: "bad-client" }),
      "请输入有效工号。",
    );
  });

  it("命令回执按连接身份与操作编号去重：重放原结果、换内容被拒、修订过期被拒", async () => {
    const action: AIReqCommand = {
      type: "addProjectRoleMember",
      projectId: projectB,
      employeeId: plain,
      role: "development",
      operationId: "svc-add-plain",
    };
    const first = await service.call(adminId, "command", [
      action,
      { projectId: projectB },
      readWorkflowRevision(),
    ]);
    as(plain, () => {
      expect(() => requireDevelopmentAccess(projectB)).not.toThrow();
    });

    // 同连接同编号同内容重放：即使当前修订已前进也返回原回执，不重复执行。
    const replay = await service.call(adminId, "command", [
      action,
      { projectId: projectB },
      readWorkflowRevision(),
    ]);
    expect(replay).toEqual(first);

    // 同编号不同内容（改角色）被拒。
    await expectBusinessReject(
      service.call(adminId, "command", [
        { ...action, role: "testing" },
        { projectId: projectB },
        readWorkflowRevision(),
      ]),
      "操作编号已被其他请求使用，请重新操作。",
    );

    // 新编号但修订过期被拒，且不产生变更。
    const revision = readWorkflowRevision();
    await expectBusinessReject(
      service.call(adminId, "command", [
        { ...action, operationId: "svc-stale", employeeId: tester },
        { projectId: projectB },
        revision + 9,
      ]),
      "需求版本已变化，请重新读取当前版本。",
    );
    expect(readWorkflowRevision()).toBe(revision);
    as(tester, () => {
      expect(canAccessSolution(projectB)).toBe(false);
    });
  });

  it("相同操作编号在另一连接下互不干扰，可执行相反的移除", async () => {
    const otherAdmin = { employeeId: AIREQ_ROLE_ADMINISTRATOR, clientId: "roles-admin-2" };
    const removed = await service.call(otherAdmin, "command", [
      {
        type: "removeProjectRoleMember",
        projectId: projectB,
        employeeId: plain,
        role: "development",
        operationId: "svc-add-plain",
      },
      { projectId: projectB },
      readWorkflowRevision(),
    ]);
    expect(removed.receipt.type).toBe("removeProjectRoleMember");
    as(plain, () =>
      expectBusinessThrow(() => requireDevelopmentAccess(projectB), "只有开发成员可以执行此操作。"),
    );
  });

  it("非管理员经服务发成员命令被拒；项目设置保存先查开发权再查页面目录", async () => {
    await expectBusinessReject(
      service.call({ employeeId: plain, clientId: "plain-client" }, "command", [
        {
          type: "addProjectRoleMember",
          projectId: projectB,
          employeeId: plain,
          role: "development",
          operationId: "svc-non-admin",
        },
        { projectId: projectB },
        readWorkflowRevision(),
      ]),
      "只有管理员可以修改项目角色名单。",
    );

    const saveInput = {
      projectId: projectA,
      repositoryUrl: "https://git.example.com/team/repo.git",
      defaultBranch: "main",
      workDirectory: join(root, "svc-work"),
      expectedRevision: 0,
      operationId: "svc-save-1",
    };
    // 测试成员只有测试角色：开发权检查先失败。
    await expectBusinessReject(
      service.call({ employeeId: tester, clientId: "tester-client" }, "projects.saveRepository", [
        saveInput,
      ]),
      "只有开发成员可以执行此操作。",
    );
    // 开发成员与管理员都通过开发权，但当前页面未加载目录时被拒。
    await expectBusinessReject(
      service.call({ employeeId: dev1, clientId: "dev-client" }, "projects.saveRepository", [
        { ...saveInput, projectId: projectA, operationId: "svc-save-2" },
      ]),
      "当前页面未加载该云龙项目，请刷新项目后重试。",
    );
    await expectBusinessReject(
      service.call(adminId, "projects.saveRepository", [
        { ...saveInput, operationId: "svc-save-3" },
      ]),
      "当前页面未加载该云龙项目，请刷新项目后重试。",
    );
    await expectBusinessReject(
      service.call(
        { employeeId: outsider, clientId: "outsider-client" },
        "projects.saveRepository",
        [{ ...saveInput, operationId: "svc-save-4" }],
      ),
      "当前账号未加入系统白名单。",
    );
  });
});
