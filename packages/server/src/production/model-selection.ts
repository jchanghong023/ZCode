import type { SessionModelService } from "@zcode/services";
import { z } from "zod";
import type { NativeZCodeAgentService } from "../native/zcodeAgent.js";
import type { OmpEngine } from "./omp.js";

const sessionTarget = z.strictObject({
  workspacePath: z.string().min(1),
  workspaceIdentity: z.string().optional(),
  sessionId: z.string().min(1),
});

export const draftModelTarget = sessionTarget.partial({ sessionId: true }).extend({
  historyProjectSessionId: z.string().min(1).optional(),
});

export function sessionModelService(
  engine: OmpEngine,
  agent: NativeZCodeAgentService,
): SessionModelService {
  return {
    getView: engine.models.getView,
    async getSessionModelLevels(...args) {
      if (args.length !== 1) throw new Error("模型查询只接收一个会话引用。");
      return agent.getSessionModelLevels(sessionTarget.parse(args[0]));
    },
  };
}
