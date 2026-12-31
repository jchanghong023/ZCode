import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { IZCodeAgentService, ServiceCollection } from "@zcode/services";
import { IAIReqService, type AIReqIdentity } from "@zcode/services/aireq";
import type { CommandAck, ConversationTopicWireCandidate } from "@zcode/shared/zcode-protocol-v4";
import { afterAll, beforeAll, expect, it } from "bun:test";
import { withAIReqIdentity } from "../../../packages/server/src/aireq/identity.js";
import { AIReqService, getConnectionServices } from "../../../packages/server/src/aireq/service.js";
import { sessionRef } from "../../../packages/server/src/aireq/session-refs.js";
import { readAIReqProjectWorkspace } from "../../../packages/server/src/aireq/workflow.js";
import { NativeZCodeAgentService } from "../../../packages/server/src/native/zcodeAgent.js";
import { SessionRuntime } from "../../../packages/server/src/native/runtime.js";
import { OmpEngine } from "../../../packages/server/src/production/omp.js";
import type { SdkModules } from "../../../packages/server/src/production/omp-sdk.js";
import { logicalFrames } from "../server-native/helpers.js";
import {
  createHarness,
  DEV,
  DEV_NUMBER,
  IR,
  PROJECT,
  TESTER,
  requirementGroup,
  storedRequirement,
  type Harness,
} from "../server-workflow/harness.js";
import { create, expectBusinessError, input, receipt, request, type Command } from "./helpers.js";

const unavailable = expectBusinessError("会话不存在或当前无法访问，请返回需求重新打开。");
const canonical = sessionRef(PROJECT, IR, "requirements");
const otherZone = sessionRef(PROJECT, IR, "solution");
const unbound = sessionRef(PROJECT, "IR900101", "requirements");
const seedable = sessionRef(PROJECT, "IR900102", "requirements");
const runtimeModel = {
  providerId: "configured-provider",
  modelId: "configured-model",
  reasoning: "low",
} as const;

interface Connection {
  bound: NativeZCodeAgentService;
  send(command: Command): Promise<CommandAck>;
}

interface AgentOwner {
  agent: NativeZCodeAgentService;
  member(identity: AIReqIdentity): Connection;
}

interface Fixture extends AgentOwner {
  open(): AgentOwner;
  workspace: { workspacePath: string; workspaceIdentity: string };
  foreignPath: string;
  store: Harness["store"];
  cleanup(): Promise<void>;
}

async function fixture(): Promise<Fixture> {
  const db = await createHarness({
    zone: "yellow",
    projectRoleMembers: [{ projectId: PROJECT, role: "development", employeeNumber: DEV_NUMBER }],
    requirements: [
      requirementGroup({ sessions: [{ ...canonical, runtimeModel }, otherZone] }),
      requirementGroup({ id: unbound.irId, sessions: [unbound] }),
      requirementGroup({ id: seedable.irId, sessions: [{ ...seedable, runtimeModel }] }),
    ],
  });
  const project = readAIReqProjectWorkspace(PROJECT);
  if (!project.path) throw new Error("Fixture project workspace is unavailable");
  const workspace = { workspacePath: project.path, workspaceIdentity: project.identity };
  const foreignPath = join(db.root, "another-workspace");
  await mkdir(foreignPath);

  function open(): AgentOwner {
    const business = new AIReqService({
      publish: async () => {
        throw new Error("Unexpected export");
      },
    });
    const sdk = new Proxy({} as SdkModules, {
      get() {
        throw new Error("Admission checks must not call the OMP SDK");
      },
    });
    const agent = new NativeZCodeAgentService(new SessionRuntime(), business, undefined, {
      store: db.store,
      engine: new OmpEngine(sdk, db.store),
      team: {
        runAsActor(actor, operation) {
          const separator = actor.indexOf(":");
          withAIReqIdentity({
            employeeId: actor.slice(0, separator),
            clientId: actor.slice(separator + 1),
          }, operation);
        },
        readSkills: () => [],
      },
    });
    const services = new ServiceCollection()
      .register(IZCodeAgentService, agent)
      .register(IAIReqService, business.remote);
    return {
      agent,
      member(identity: AIReqIdentity) {
        const bound = getConnectionServices(services, identity).get(
          IZCodeAgentService.channelName,
        ) as NativeZCodeAgentService;
        return {
          bound,
          // The actual facade can synchronously deny an identity before invoking the native method.
          send: async (command: Command) =>
            bound.sendConversationCommandV4(request(workspace, identity.clientId, command)),
        };
      },
    };
  }
  return { ...open(), open, workspace, foreignPath, store: db.store, cleanup: db.cleanup };
}

let f: Fixture;
beforeAll(async () => {
  f = await fixture();
});
afterAll(async () => {
  await f?.cleanup();
});

it("keeps provisional receipts and draft access with the creating employee and client across restore", async () => {
  const writer = f.member(DEV);
  const sessionId = "private-requirement-draft";
  const createDraft = create("create-private", sessionId, {
    config: {
      provider: "draft-provider",
      model: "draft-model",
      thought: "low",
      followupMode: "guide",
    },
  });
  const target = { ...f.workspace, sessionId };
  const created = await writer.send(createDraft);
  expect(created).toMatchObject({
    status: "accepted",
    result: { type: "createSession", sessionId, workspace: f.workspace },
  });
  const initial = await writer.bound.subscribeConversationV4(target);
  const help = input("private-session-info", sessionId, "/session info");
  const info = await writer.send(help);
  expect(info).toMatchObject({
    status: "rejected",
    reasonCode: "fault.command.unsupportedSlashCommand",
  });

  const restarted = f.open();
  const owner = restarted.member(DEV);
  const otherClient = { ...DEV, clientId: "same-employee-other-client" };
  for (const identity of [TESTER, otherClient]) {
    const other = restarted.member(identity);
    const duplicate = create("foreign-duplicate", sessionId, {
      firstInput: { text: "do not overwrite" },
    });
    await expect(other.send(duplicate)).rejects.toMatchObject(unavailable);
    // Exercise native owner selection as well as the connection's early draft guard.
    await expect(
      withAIReqIdentity(identity, () => restarted.agent.subscribeConversationV4(target)),
    ).rejects.toMatchObject(unavailable);
    await expect(
      withAIReqIdentity(identity, () =>
        restarted.agent.conversationRowsRangeV4({ ...target, limit: 10 }),
      ),
    ).rejects.toMatchObject(unavailable);
    await expect(other.send(help)).rejects.toMatchObject(unavailable);
    for (const command of [createDraft, duplicate, help]) {
      const check = receipt(f.workspace, command);
      await expect(other.bound.queryConversationCommandsV4(check.query)).resolves.toEqual(
        check.returns("unknown"),
      );
    }
  }
  const recovered = await owner.bound.subscribeConversationV4(target);
  expect(recovered.ack.logEpoch).toBe(initial.ack.logEpoch);
  await expect(
    owner.bound.conversationRowsRangeV4({ ...target, limit: 10 }),
  ).resolves.toMatchObject({ rows: [], atRevision: 0 });
  await expect(owner.send(createDraft)).resolves.toEqual(created);
  for (const [command, decision] of [
    [createDraft, created],
    [help, info],
  ] as const) {
    const check = receipt(f.workspace, command);
    await expect(owner.bound.queryConversationCommandsV4(check.query)).resolves.toEqual(
      check.returns(decision),
    );
  }
});

it("admits only bound canonical drafts at the workflow workspace and does not claim them for the first reader", async () => {
  const owner = f.member(DEV);
  const colleague = f.member(TESTER);
  const target = { ...f.workspace, sessionId: canonical.sessionId };
  const wrongTargets = [
    { ...target, workspacePath: f.foreignPath },
    { ...target, workspaceIdentity: "wrong-project-identity" },
  ];
  await expect(owner.bound.subscribeConversationV4({ ...target, sessionId: unbound.sessionId }))
    .rejects.toMatchObject(expectBusinessError("OMP 默认模型不可用，请检查服务端 OMP 配置后重试。"));
  for (const wrong of wrongTargets) {
    await expect(owner.bound.subscribeConversationV4(wrong)).rejects.toMatchObject(unavailable);
  }
  for (const sessionId of [canonical.sessionId, unbound.sessionId]) {
    await expect(
      owner.bound.conversationRowsRangeV4({
        ...f.workspace,
        sessionId,
        limit: 10,
        residency: "resident-only",
      }),
    ).rejects.toThrow("proto.sessionNotResident");
  }
  await expect(
    f.agent.subscribeConversationV4({ ...target, sessionId: otherZone.sessionId }),
  ).rejects.toMatchObject(expectBusinessError("该会话不属于当前部署区。"));

  // A canonical reference takes precedence even when the native record originated as a private draft.
  const draft = create("prepare-canonical", canonical.sessionId);
  const created = await owner.send(draft);
  expect(created).toMatchObject({
    status: "accepted",
    result: { type: "createSession", sessionId: canonical.sessionId },
  });
  const duplicate = create("overwrite-canonical-from-colleague", canonical.sessionId);
  await expect(colleague.send(duplicate)).rejects.toMatchObject(unavailable);
  const duplicateReceipt = receipt(f.workspace, duplicate);
  await expect(
    colleague.bound.queryConversationCommandsV4(duplicateReceipt.query),
  ).resolves.toEqual(duplicateReceipt.returns("unknown"));
  const frames: ConversationTopicWireCandidate[] = [];
  const events = f.agent.onDynamicConversationFrame(f.workspace)((frame) => frames.push(frame));
  try {
    const ownerSub = await owner.bound.subscribeConversationV4(target);
    const readerSub = await colleague.bound.subscribeConversationV4(target);
    expect(readerSub.ack.logEpoch).toBe(ownerSub.ack.logEpoch);
    const reader = logicalFrames(
      frames.filter((frame) => frame.subscriptionId === readerSub.ack.subscriptionId),
    );
    expect(reader).toMatchObject([
      {
        payload: {
          kind: "snapshot",
          snapshot: {
            sessionId: canonical.sessionId,
            rows: { totalCount: 0 },
            config: {
              modelSelection: {
                providerId: runtimeModel.providerId,
                modelId: runtimeModel.modelId,
              },
            },
          },
        },
      },
    ]);
  } finally {
    events.dispose();
  }
  const check = receipt(f.workspace, draft);
  await expect(colleague.bound.queryConversationCommandsV4(check.query)).resolves.toEqual(
    check.returns("unknown"),
  );
  await expect(owner.bound.queryConversationCommandsV4(check.query)).resolves.toEqual(
    check.returns(created),
  );
  // A different canonical binding can be provisioned by a read without any preceding create command.
  const lazyTarget = { ...f.workspace, sessionId: seedable.sessionId, limit: 10 };
  await expect(
    colleague.bound.conversationRowsRangeV4({ ...lazyTarget, residency: "resident-only" }),
  ).rejects.toThrow("proto.sessionNotResident");
  const seed = await colleague.bound.conversationRowsRangeV4(lazyTarget);
  expect(seed).toMatchObject({ rows: [], atRevision: 0 });
  await expect(
    owner.bound.conversationRowsRangeV4({ ...lazyTarget, residency: "resident-only" }),
  ).resolves.toEqual(seed);
  expect(storedRequirement(f.store, IR).sessions).toContainEqual({ ...canonical, runtimeModel });
});

it("records a definite first-input refusal but creates no session until a new command succeeds", async () => {
  const owner = f.member(DEV);
  const unlisted = f.member({ employeeId: "a00000031", clientId: "valid-unlisted-client" });
  const privateId = "candidate-without-published-requirement";
  const draft = create("retry-create", privateId);
  const target = { ...f.workspace, sessionId: privateId };
  const check = receipt(f.workspace, draft);
  await expect(unlisted.send(draft)).rejects.toMatchObject(
    expectBusinessError("当前账号未加入系统白名单。"),
  );
  const first = create("rejected-first-input", privateId, { firstInput: { text: "尚未关联需求" } });
  const denied = await owner.send(first);
  expect(denied).toMatchObject({
    status: "rejected", reasonCode: "guard.command.businessRule", message: "会话不属于当前 IR。",
  });
  const rejected = receipt(f.workspace, first);
  await expect(owner.bound.queryConversationCommandsV4(rejected.query)).resolves.toEqual(
    rejected.returns(denied),
  );
  await expect(owner.bound.subscribeConversationV4(target)).rejects.toMatchObject(unavailable);
  await expect(owner.bound.queryConversationCommandsV4(check.query)).resolves.toEqual(
    check.returns("unknown"),
  );
  const accepted = await owner.send(draft);
  expect(accepted).toMatchObject({
    status: "accepted",
    result: { type: "createSession", sessionId: privateId },
  });
  await expect(owner.bound.queryConversationCommandsV4(check.query)).resolves.toEqual(
    check.returns(accepted),
  );
  await expect(
    owner.bound.conversationRowsRangeV4({ ...target, limit: 10 }),
  ).resolves.toMatchObject({ rows: [], atRevision: 0 });
});

it("rejects Chat-only creation options in AIReq instead of persisting a partly configured draft", async () => {
  const member = f.member(DEV);
  for (const [id, options] of [
    ["chat-default", { config: { modelOverridden: false } }],
    ["chat-role-models", { config: { roleModels: { smol: "provider/model" } } }],
  ] as const) {
    const command = create(`create-${id}`, id, options);
    const denied = await member.send(command);
    expect(denied).toMatchObject({
      status: "rejected",
      reasonCode: "fault.command.capabilityUnsupported",
      revisionAtDecision: 0,
    });
    const check = receipt(f.workspace, command);
    await expect(member.bound.queryConversationCommandsV4(check.query)).resolves.toEqual(
      check.returns(denied),
    );
    await expect(
      member.bound.subscribeConversationV4({ ...f.workspace, sessionId: id }),
    ).rejects.toMatchObject(unavailable);
  }
});
