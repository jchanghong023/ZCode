import type { ModelLevelsView, SessionModelService } from "@zcode/services";
import { expect, it, vi } from "vitest";
import { ZodError } from "zod";
import { sessionModelService } from "../../../packages/server/src/production/model-selection.js";
import type { OmpEngine } from "../../../packages/server/src/production/omp.js";

function makeService() {
  const getView = vi.fn<SessionModelService["getView"]>().mockResolvedValue({
    revision: 1,
    providers: [],
  });
  const view: ModelLevelsView = {
    revision: "fixture-revision",
    roles: ["default"],
    levels: { default: { providerId: "p", modelId: "m", thought: "off" } },
    models: [
      {
        providerId: "p",
        modelId: "m",
        roles: ["default"],
        thoughts: ["off"],
        defaultThought: "off",
      },
    ],
  };
  const getSessionModelLevels = vi
    .fn<SessionModelService["getSessionModelLevels"]>()
    .mockResolvedValue(view);
  const engine = { models: { getView } } as unknown as OmpEngine;
  const agent = { getSessionModelLevels } as unknown as Parameters<typeof sessionModelService>[1];
  const service = sessionModelService(engine, agent);
  return { service, getSessionModelLevels, view };
}

it("getSessionModelLevels 校验后转发单个会话引用", async () => {
  const { service, getSessionModelLevels, view } = makeService();
  const target = { workspacePath: "/work", workspaceIdentity: "ws-1", sessionId: "sess-1" };
  await expect(service.getSessionModelLevels(target)).resolves.toEqual(view);
  expect(getSessionModelLevels).toHaveBeenCalledWith(target);
});

it("参数个数不是 1 时拒绝且不调用 agent", async () => {
  const { service, getSessionModelLevels } = makeService();
  // 模拟不受 TypeScript 约束的 RPC 调用参数。
  for (const args of [[], [{ workspacePath: "/w", sessionId: "s" }, "extra"]]) {
    await expect(Reflect.apply(service.getSessionModelLevels, service, args)).rejects.toThrow(
      "模型查询只接收一个会话引用。",
    );
  }
  expect(getSessionModelLevels).not.toHaveBeenCalled();
});

it("严格校验会话引用：空路径、缺 sessionId、未知字段（含 historyProjectSessionId）拒绝", async () => {
  const { service, getSessionModelLevels } = makeService();
  for (const target of [
    { workspacePath: "", sessionId: "s" },
    { workspacePath: "/w" },
    { workspacePath: "/w", sessionId: "s", historyProjectSessionId: "h-1" },
    { workspacePath: "/w", sessionId: "s", extra: true },
  ]) {
    await expect(
      Reflect.apply(service.getSessionModelLevels, service, [target]),
    ).rejects.toBeInstanceOf(ZodError);
  }
  expect(getSessionModelLevels).not.toHaveBeenCalled();
});
