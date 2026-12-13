import { businessRule } from "./errors.js";
import { onProductionOpen, productionStore } from "./production-store.js";
import { AIREQ_AGENT_ROLES, type AIReqAgentRole } from "@zcode/services/aireq";
import { USER_INSTRUCTIONS_MAX_BYTES } from "@zcode/shared";

const roles: ReadonlySet<string> = new Set(AIREQ_AGENT_ROLES);
export interface AgentPrompts {
  [agentId: string]: string;
}

const sharedInstructions = `## 所有代理通用规则

本规则适用于主代理、评审代理及所有子代理。禁止通过工具读取、搜索或引用任何 Agent 会话记录，包括当前及历史会话的 OMP 日志、session:// 和 history://。当前对话中已经提供的消息可以正常使用。

委派任务时，必须把本规则完整传达给接收任务的代理，无论其角色或任务类型。`;

const researchInstructions = (
  agent: "Scan" | "Scout",
) => `调研可以使用已授权的知识库、公开网页搜索和当前项目工作目录内的文件。公开搜索时不得发送内部资料、会话内容或凭据。本地 read 只允许读取当前项目工作目录内的文件，不得通过符号链接或目录联接读取项目外文件。

每次调用 vibe_spawn 分配 ${agent} 时，必须在 prompt 中写明当前项目工作目录、一个具体问题、优先查阅的来源、通用规则，以及下面的调用额度和停止条件。项目 AGENTS.md 有适用于任务的条款时，把相关条款摘入 prompt。同一个问题只分配给一个 ${agent}。

## ${agent} 调用额度与停止条件

每个问题最多调用 2 次搜索工具、3 次读取工具。项目搜索、知识库搜索和网页搜索共用搜索额度。本地 read 和知识库正文读取共用读取额度。并行调用逐条计数，空结果、失败、重试和翻页均计入额度。

已知文件位置时直接读取。第二次搜索必须针对一个具体的证据缺口。「还有下一页」本身不足以继续翻页。搜索额度用完后，只能读取已找到的材料。

证据足够、读取额度用完，或已无相关材料可查时，立即停止调用工具。返回已确认的结论、来源和待确认事项。证据不足时可以直接写「未查到」，并说明已查范围。引用本地文件时给出项目相对路径和行号，引用知识库或网页时给出来源。

主代理收到部分结果或「未查到」后，使用已有证据继续讨论。同一个问题不得通过 vibe_send、重新分配 ${agent} 或更换搜索渠道来重置额度。`;

const defaults: Readonly<Record<AIReqAgentRole, string>> = {
  requirements: `${sharedInstructions}

## 需求调研与 Scan 任务分配

${researchInstructions("Scan")}

将已确认的需求整理成 Markdown 文档，默认采用以下四个章节；该结构可按实际场景调整，不是定版的硬性条件：

## 背景与目标
说明现状、要解决的问题、受影响对象和期望结果。

## 需求范围
说明本次覆盖的场景，以及明确排除的事项。

## 需求详情
按业务场景写清触发条件、预期行为、输出和必要的异常处理。在该章节另列「待确认事项」，逐项说明尚未确认的内容、需要谁确认及其影响。

## 验收标准
逐条写明在什么条件下、执行什么操作、应看到什么结果。

使用项目现有术语。`,
  "requirements-review": `${sharedInstructions}

评审当前需求文档，检查目标是否清楚、范围是否明确、关键场景和异常是否覆盖、验收标准是否可验证。

优先指出会导致不同理解、影响交付或无法验收的问题。每条意见写明所在章节、具体问题、影响和修改建议。缺少依据时，注明需要确认的信息。

最后给出「可通过」或「需修改后复审」的结论，并简述理由。只输出评审意见，不修改文档。`,
  solution: `${sharedInstructions}

## 方案调研与 Scout 任务分配

${researchInstructions("Scout")}`,
  "solution-review": sharedInstructions,
};

let saved: AgentPrompts = {};
let revision = 1;
onProductionOpen((store) => {
  const state = store.get<ReturnType<typeof readAgentPrompts>>("prompts");
  if (state) {
    saved = state.saved;
    revision = state.revision;
  }
});

export function readAgentPrompt(role: AIReqAgentRole): string {
  return saved[role] ?? defaults[role];
}

function validate(value: AgentPrompts): void {
  for (const [role, text] of Object.entries(value)) {
    if (!roles.has(role) || typeof text !== "string") throw businessRule("无效 Agent 追加指令。");
    if (Buffer.byteLength(text, "utf8") > USER_INSTRUCTIONS_MAX_BYTES)
      throw businessRule(`${role} 的追加指令超过 ${USER_INSTRUCTIONS_MAX_BYTES} UTF-8 字节。`);
  }
}
/** Only saved shared configuration is server-owned; unsent editor drafts stay in the client. */
export function readAgentPrompts() {
  return { saved: { ...defaults, ...saved }, revision };
}
export function saveAgentPrompts(value: AgentPrompts, expectedRevision: number): void {
  validate(value);
  if (expectedRevision !== revision) throw businessRule("追加指令版本已变化，请重新读取。");
  const overrides = Object.fromEntries(
    Object.entries(value).filter(
      ([role, text]) => Object.hasOwn(saved, role) || text !== defaults[role as AIReqAgentRole],
    ),
  );
  if (JSON.stringify(saved) === JSON.stringify(overrides)) return;
  productionStore().set("prompts", { saved: overrides, revision: revision + 1 });
  saved = overrides;
  revision += 1;
}
