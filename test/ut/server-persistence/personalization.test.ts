import { USER_INSTRUCTIONS_MAX_BYTES } from "@zcode/shared";
import { afterAll, beforeAll, expect, it } from "bun:test";
import {
  readAgentPrompt,
  readAgentPrompts,
  saveAgentPrompts,
  type AgentPrompts,
} from "../../../packages/server/src/aireq/personalization.js";
import { createHarness, type Harness } from "../server-workflow/harness.js";

let harness: Harness;
let defaultRequirements = "";

beforeAll(async () => {
  harness = await createHarness({
    zone: "yellow",
    extraSeed: (store) =>
      store.set("prompts", { saved: { solution: "种子方案提示" }, revision: 7 }),
  });
  defaultRequirements = readAgentPrompts().saved["requirements"] ?? "";
});

afterAll(async () => {
  await harness.cleanup();
});

it("restores seeded saved prompts and revision from the production store on open", () => {
  expect(readAgentPrompts().revision).toBe(7);
  expect(readAgentPrompt("solution")).toBe("种子方案提示");
  expect(readAgentPrompt("requirements")).toBe(defaultRequirements);
  expect(defaultRequirements).toContain("需求调研与 Scan");
  expect(readAgentPrompt("requirements-review")).toContain("评审当前需求文档");
  expect(readAgentPrompt("solution-review")).toContain("所有代理通用规则");
  expect(readAgentPrompt("solution-review")).not.toBe(readAgentPrompt("requirements-review"));
  const all = readAgentPrompts().saved;
  expect(Object.keys(all).sort()).toEqual([
    "requirements",
    "requirements-review",
    "solution",
    "solution-review",
  ]);
  expect(all["solution"]).toBe("种子方案提示");
});

it("saving the current effective map (defaults included) is a no-op", () => {
  const before = readAgentPrompts();
  const storedBefore = harness.store.get("prompts");
  saveAgentPrompts({ ...before.saved }, before.revision);
  expect(readAgentPrompts()).toEqual(before);
  expect(harness.store.get("prompts")).toEqual(storedBefore);
});

it("persists only overrides, ignores identical saves, and restores default text on explicit revert", () => {
  const before = readAgentPrompts();
  saveAgentPrompts(
    { ...before.saved, requirements: "需求追加规则", "requirements-review": "评审追加规则" },
    before.revision,
  );
  const after = readAgentPrompts();
  expect(after.revision).toBe(before.revision + 1);
  expect(readAgentPrompt("requirements")).toBe("需求追加规则");
  expect(readAgentPrompt("requirements-review")).toBe("评审追加规则");
  // 种子 solution 与未触及的 solution-review 保持不变。
  expect(after.saved["solution"]).toBe("种子方案提示");
  expect(after.saved["solution-review"]).toBe(before.saved["solution-review"]);
  expect(harness.store.get("prompts")).toEqual({
    saved: {
      solution: "种子方案提示",
      requirements: "需求追加规则",
      "requirements-review": "评审追加规则",
    },
    revision: after.revision,
  });

  saveAgentPrompts({ ...after.saved }, after.revision);
  expect(readAgentPrompts()).toEqual(after);

  saveAgentPrompts({ ...after.saved, requirements: defaultRequirements }, after.revision);
  expect(readAgentPrompts().revision).toBe(after.revision + 1);
  expect(readAgentPrompt("requirements")).toBe(defaultRequirements);
  const stored = harness.store.get<{ saved: AgentPrompts; revision: number }>("prompts");
  expect(stored?.saved).toHaveProperty("requirements", defaultRequirements);
});

it("rejects stale revisions without changing saved prompts", () => {
  const before = readAgentPrompts();
  expect(() => saveAgentPrompts({ solution: "不应生效" }, before.revision - 1)).toThrow(
    "追加指令版本已变化，请重新读取。",
  );
  expect(() => saveAgentPrompts({ solution: "不应生效" }, before.revision + 1)).toThrow(
    "追加指令版本已变化",
  );
  expect(readAgentPrompts()).toEqual(before);
  expect(readAgentPrompt("solution")).toBe("种子方案提示");
});

it("rejects unknown roles and non-string values before any change", () => {
  const before = readAgentPrompts();
  expect(() => saveAgentPrompts({ "bogus-role": "x" }, before.revision)).toThrow(
    "无效 Agent 追加指令。",
  );
  expect(() => {
    // @ts-expect-error Exercise malformed data from an untyped caller.
    saveAgentPrompts({ requirements: 42 }, before.revision);
  }).toThrow("无效 Agent 追加指令。");
  expect(() => saveAgentPrompts({ "bogus-role": "x" }, before.revision - 1)).toThrow(
    "无效 Agent 追加指令。",
  );
  expect(readAgentPrompts()).toEqual(before);
});

it("rejects prompts over the UTF-8 byte limit atomically, accepts exactly at the limit", () => {
  const before = readAgentPrompts();
  const oversize = "界".repeat(Math.floor(USER_INSTRUCTIONS_MAX_BYTES / 3) + 1);
  expect(Buffer.byteLength(oversize, "utf8")).toBeGreaterThan(USER_INSTRUCTIONS_MAX_BYTES);
  expect(() =>
    saveAgentPrompts({ requirements: "不应生效", solution: oversize }, before.revision),
  ).toThrow(/solution 的追加指令超过 .* UTF-8 字节/);
  expect(readAgentPrompts()).toEqual(before);

  // ASCII 恰达上限：多字节字符的计数以字节为准，此处用单字节填充到上限。
  const exact = "x".repeat(USER_INSTRUCTIONS_MAX_BYTES);
  saveAgentPrompts({ ...before.saved, "solution-review": exact }, before.revision);
  expect(readAgentPrompt("solution-review")).toBe(exact);
  expect(readAgentPrompts().revision).toBe(before.revision + 1);
});

it("allows an empty-string override distinct from the default", () => {
  const before = readAgentPrompts();
  saveAgentPrompts({ ...before.saved, "solution-review": "" }, before.revision);
  expect(readAgentPrompt("solution-review")).toBe("");
  expect(readAgentPrompts().revision).toBe(before.revision + 1);
  const stored = harness.store.get<{ saved: AgentPrompts }>("prompts");
  expect(stored?.saved).toHaveProperty("solution-review", "");
});

it("returned prompts are a copy; mutating them does not leak into server state", () => {
  const snapshot = readAgentPrompts();
  snapshot.saved["requirements"] = "外部篡改";
  expect(readAgentPrompt("requirements")).not.toBe("外部篡改");
});
