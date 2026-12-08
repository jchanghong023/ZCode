/** OMP research worker names: requirements mode uses "scan", solution mode keeps "scout". */
export type ResearchAgentName = "scan" | "scout";

export function isResearchAgent(value: unknown): value is ResearchAgentName {
  return value === "scan" || value === "scout";
}

/** Saved assignments created before "scan" existed always referred to "scout". */
export const DEFAULT_RESEARCH_AGENT: ResearchAgentName = "scout";
