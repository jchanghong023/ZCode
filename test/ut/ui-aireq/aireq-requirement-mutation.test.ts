import { expect, it, vi } from "bun:test";
import { RequirementMutations } from "../../../packages/ui/src/aireq/proposals/requirement-mutation.js";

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

it("显式放弃待核对回执后重新提交使用新的操作号", async () => {
  const mutations = new RequirementMutations();
  const submitted: string[] = [];
  const submit = async (operationId: string) => {
    submitted.push(operationId);
    return { status: "pending" as const, irId: "IR-001" };
  };
  const refresh = async () => {};
  await expect(mutations.run("IR-001", submit, refresh)).resolves.toBe("pending");
  await expect(mutations.run("IR-001", submit, refresh)).resolves.toBe("pending");
  expect(submitted).toHaveLength(1);
  expect(mutations.discard("IR-001")).toBe(true);
  await expect(mutations.run("IR-001", submit, refresh)).resolves.toBe("pending");
  expect(submitted).toHaveLength(2);
  expect(submitted[1]).not.toBe(submitted[0]);
});

it("已确认写入但刷新失败时不能放弃核对，只能刷新到确认", async () => {
  const mutations = new RequirementMutations();
  const submit = vi.fn(async () => ({ status: "confirmed" as const, irId: "IR-001" }));
  const refresh = vi.fn(async () => {}).mockRejectedValueOnce(new Error("目录读取失败"));
  await expect(mutations.run("IR-001", submit, refresh)).resolves.toBe("refreshFailed");
  expect(mutations.discard("IR-001")).toBe(false);
  await expect(mutations.run("IR-001", submit, refresh)).resolves.toBe("confirmed");
  expect(submit).toHaveBeenCalledTimes(1);
  expect(mutations.get("IR-001")).toBeUndefined();
});

it("只核实目录已无需求后，列表刷新失败也不能放弃核对或再执行删除", async () => {
  const mutations = new RequirementMutations();
  const submit = vi.fn(async () => ({ status: "absent" as const, irId: "IR-001" }));
  const refresh = vi.fn(async () => {}).mockRejectedValueOnce(new Error("列表刷新失败"));
  await expect(mutations.run("IR-001", submit, refresh)).resolves.toBe("refreshFailed");
  expect(mutations.discard("IR-001")).toBe(false);
  await expect(mutations.run("IR-001", submit, refresh)).resolves.toBe("absent");
  expect(submit).toHaveBeenCalledTimes(1);
});

it("未收到回执时放弃核对，下次提交使用新的操作号", async () => {
  const mutations = new RequirementMutations();
  const submitted: string[] = [];
  const submit = async (operationId: string) => {
    submitted.push(operationId);
    if (submitted.length === 1) throw new Error("断网");
    return { status: "pending" as const, id: "cloud-id" };
  };
  const refresh = async () => {};
  await expect(mutations.run("create", submit, refresh)).resolves.toBe("submitFailed");
  expect(mutations.discard("create")).toBe(true);
  await expect(mutations.run("create", submit, refresh)).resolves.toBe("pending");
  expect(submitted).toHaveLength(2);
  expect(submitted[1]).not.toBe(submitted[0]);
});
