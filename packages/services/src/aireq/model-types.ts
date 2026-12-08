export const AIREQ_AGENT_ROLES = [
  "requirements",
  "requirements-review",
  "solution",
  "solution-review",
] as const;

export type AIReqAgentRole = (typeof AIREQ_AGENT_ROLES)[number];

export const AIREQ_AGENT_DETAILS: Record<
  AIReqAgentRole,
  { name: string; nameEn: string; description: string; descriptionEn: string }
> = {
  requirements: {
    name: "需求 Agent",
    nameEn: "Requirements Agent",
    description: "在需求澄清会话中整理业务目标、范围和验收条件，生成 IR 需求文档。",
    descriptionEn:
      "Clarify business goals, scope and acceptance criteria, and prepare the IR requirements document.",
  },
  "requirements-review": {
    name: "需求评审 Agent",
    nameEn: "Requirements Review Agent",
    description: "按需评审当前 IR 需求文档并将意见返回会话。",
    descriptionEn:
      "Review the current IR requirements document on request and return feedback to the discussion.",
  },
  solution: {
    name: "方案 Agent",
    nameEn: "Solution Agent",
    description: "在方案会话中与人拆分 SR，生成 SR 规格、设计、任务、测试方案及 IR 共享材料。",
    descriptionEn:
      "Split SRs with participants and prepare their specifications, designs, tasks, test plans and shared IR materials.",
  },
  "solution-review": {
    name: "方案评审 Agent",
    nameEn: "Solution Review Agent",
    description: "按需审查当前方案覆盖、技术设计与测试材料。",
    descriptionEn:
      "Review current solution coverage, technical design, and testing materials on request.",
  },
};
