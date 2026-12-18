import type { SessionUsageState } from "@zcode/shared/zcode-protocol-v4";
import type { OmpSessionManager, Session } from "./omp-sdk.js";

export interface OmpTokenStatistics {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

function tokenCount(value: number | null | undefined): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

export function liveOmpMode(session: Session): string | undefined {
  if (session.getPlanModeState()?.enabled) return "plan";
  if (session.getPrewalkState()) return "prewalk";
  const goal = session.getGoalModeState();
  if (goal?.enabled || goal?.goal?.status === "paused") return "goal";
  const vibe = session.getVibeModeState();
  return vibe?.enabled ? (vibe.workModeId ?? "vibe") : undefined;
}

export function liveOmpTeamEnabled(session: Session): boolean {
  const vibe = session.getVibeModeState();
  return vibe?.enabled === true && vibe.workModeId === "team";
}

export function savedOmpTeam(manager: OmpSessionManager): { enabled: boolean; entryId?: string } {
  let latest: string | undefined;
  const branch = manager.getBranchView();
  for (let index = branch.length - 1; index >= 0; index--) {
    const change = branch[index];
    if (change?.type !== "mode_change") continue;
    if (change.mode === "vibe" && change.data?.workModeId === "team")
      return { enabled: latest === undefined, entryId: latest ?? change.id };
    latest ??= change.id;
  }
  return { enabled: false };
}

export function savedOmpMode(manager: OmpSessionManager): string | undefined {
  const branch = manager.getBranchView();
  for (let index = branch.length - 1; index >= 0; index--) {
    const change = branch[index];
    if (change?.type !== "mode_change") continue;
    switch (change.mode) {
      case "plan":
      case "prewalk":
        return change.mode;
      case "goal":
      case "goal_paused":
        return "goal";
      case "vibe":
        return typeof change.data?.workModeId === "string" ? change.data.workModeId : "vibe";
      default:
        return undefined;
    }
  }
}

export function projectOmpUsage(
  manager: OmpSessionManager,
  facts: {
    activeModel?: SessionUsageState["activeModel"];
    activeMode?: string;
    effectiveThinkingLevel?: string;
    context?: ReturnType<Session["getContextUsage"]>;
    tokensPerSecond?: number;
  },
): SessionUsageState {
  const { activeModel, activeMode, effectiveThinkingLevel, context, tokensPerSecond } = facts;
  // The fork's default footer uses the journal index, including model_usage and Task usage.
  const stats = manager.getUsageStatistics();
  const input = tokenCount(stats.input);
  const output = tokenCount(stats.output);
  const cacheRead = tokenCount(stats.cacheRead);
  const cacheWrite = tokenCount(stats.cacheWrite);
  const usedTokens = tokenCount(context?.tokens);
  const maxTokens = tokenCount(context?.contextWindow) || null;
  const cache =
    input !== null &&
    cacheRead !== null &&
    cacheWrite !== null &&
    input + cacheRead + cacheWrite > 0
      ? {
          inputTokens: input,
          cacheReadTokens: cacheRead,
          cacheWriteTokens: cacheWrite,
          hitRate: cacheRead / (input + cacheRead + cacheWrite),
        }
      : undefined;
  return {
    contextWindow:
      usedTokens !== null || maxTokens !== null || cache
        ? { usedTokens, maxTokens, autoCompactThresholdTokens: null, ...(cache && { cache }) }
        : null,
    cumulative: {
      inputTokens: input ?? 0,
      outputTokens: output ?? 0,
      cacheReadTokens: cacheRead ?? 0,
      cacheWriteTokens: cacheWrite ?? 0,
    },
    ...(activeModel && { activeModel }),
    ...(activeMode && { activeMode }),
    ...(effectiveThinkingLevel && { effectiveThinkingLevel }),
    ...(tokensPerSecond !== undefined && { tokensPerSecond }),
  };
}

export function sameOmpUsage(prior: SessionUsageState, next: SessionUsageState): boolean {
  const a = prior.contextWindow;
  const b = next.contextWindow;
  return (
    a?.usedTokens === b?.usedTokens &&
    a?.maxTokens === b?.maxTokens &&
    a?.autoCompactThresholdTokens === b?.autoCompactThresholdTokens &&
    a?.cache?.hitRate === b?.cache?.hitRate &&
    prior.cumulative.inputTokens === next.cumulative.inputTokens &&
    prior.cumulative.outputTokens === next.cumulative.outputTokens &&
    prior.cumulative.cacheReadTokens === next.cumulative.cacheReadTokens &&
    prior.cumulative.cacheWriteTokens === next.cumulative.cacheWriteTokens &&
    prior.activeModel?.providerId === next.activeModel?.providerId &&
    prior.activeModel?.modelId === next.activeModel?.modelId &&
    prior.activeModel?.name === next.activeModel?.name &&
    prior.activeMode === next.activeMode &&
    prior.effectiveThinkingLevel === next.effectiveThinkingLevel &&
    prior.tokensPerSecond === next.tokensPerSecond
  );
}
