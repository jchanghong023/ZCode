import { expect, it, vi } from "vitest";
import { RequirementMutations } from "../../packages/ui/src/aireq/proposals/requirement-mutation.js";

it("已知云龙写入成功时，目录重读失败不重发写入", async () => {
  const mutations = new RequirementMutations();
  const submit = vi.fn(async () => ({ status: "confirmed" as const, irId: "IR-001" }));
  const refresh = vi.fn(async () => {}).mockRejectedValueOnce(new Error("目录读取失败"));
  await expect(mutations.run("IR", submit, refresh)).resolves.toBe("refreshFailed");
  await expect(mutations.run("IR", submit, refresh)).resolves.toBe("confirmed");
  expect(submit).toHaveBeenCalledTimes(1);
});

it("未收到回执的显式重试复用同一操作号，待核对回执只允许重读", async () => {
  const mutations = new RequirementMutations();
  const submitted = new Set<string>();
  const submit = vi.fn(async (operationId: string) => {
    if (!submitted.has(operationId)) {
      submitted.add(operationId);
      throw new Error("回执丢失");
    }
    return { status: "pending" as const, id: "cloud-id" };
  });
  const refresh = async () => {};
  await expect(mutations.run("IR", submit, refresh)).resolves.toBe("submitFailed");
  await expect(mutations.run("IR", submit, refresh)).resolves.toBe("pending");
  await expect(mutations.run("IR", submit, refresh)).resolves.toBe("pending");
  expect(submit).toHaveBeenCalledTimes(2);
});
