import { describe, expect, it } from "vitest";
import {
  canExpandAgentBlock,
  getAgentPrompt,
} from "../../packages/ui/src/ToolCallBlocks/renderers/agentHelpers.js";

describe("agent card disclosure gate", () => {
  it("活动正文为空但有 prompt 或子工具调用时仍展开", () => {
    expect(canExpandAgentBlock(undefined, "检查版图差异", 0)).toBe(true);
    expect(canExpandAgentBlock("", undefined, 1)).toBe(true);
    expect(canExpandAgentBlock(undefined, undefined, 0)).toBe(false);
  });

  it("原有活动入口不受影响", () => {
    expect(canExpandAgentBlock("已收到子智能体回传", undefined, 0)).toBe(true);
  });

  it("实际 prompt 字段可直接作为可展开内容", () => {
    const prompt = getAgentPrompt({
      input: { prompt: "AIReq E2E prompt proof" },
    } as Parameters<typeof getAgentPrompt>[0]);
    expect(prompt).toBe("AIReq E2E prompt proof");
    expect(canExpandAgentBlock(undefined, prompt, 0)).toBe(true);
  });
});
