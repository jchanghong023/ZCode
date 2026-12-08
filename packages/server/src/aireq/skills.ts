import type { SkillSummary } from "@zcode/shared";
import { productionStore } from "./production-store.js";
import { readPublishedSkills } from "./published-skills.js";

export function readSkills(workspacePath?: string): SkillSummary[] {
  return readPublishedSkills(productionStore(), workspacePath);
}
