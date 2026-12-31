import { expect, it } from "bun:test";
import { sessionRef } from "../../../packages/server/src/aireq/session-refs.js";
import { AIReqService } from "../../../packages/server/src/aireq/service.js";
import { createHarness, IR, OUTSIDER, PROJECT } from "./harness.js";

it("retrySession 对已有正式依据但未绑定的预留会话明确拒绝", async () => {
  const harness = await createHarness({ zone: "red", redRequirement: "# 正式需求\n" });
  try {
    const service = new AIReqService({
      publish: async () => ({ status: "confirmed", sequence: 1, projectCount: 0, count: 0, documentCount: 0 }),
    });
    const session = sessionRef(PROJECT, IR, "solution");
    await expect(
      service.call(OUTSIDER, "retrySession", [{ projectId: PROJECT, irId: IR }, session.sessionId]),
    ).rejects.toThrow("OMP 默认模型不可用，请检查服务端 OMP 配置后重试。");
  } finally {
    await harness.cleanup();
  }
});
