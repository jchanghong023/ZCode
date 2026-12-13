// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vitest";
import { WorkflowAgentFace } from "@/components/workflow-timeline/WorkflowAgentFace.js";

test("the same running avatar shows happy eyes and a badge when its agent finishes", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  const root = createRoot(container);
  const identity = { avatarIndex: 1, name: "Task" };
  try {
    act(() => root.render(createElement(WorkflowAgentFace, { ...identity, status: "running" })));
    const avatar = container.querySelector("svg")!;
    expect(avatar.dataset.expression).toBe("pill");
    act(() => {
      root.render(
        createElement(WorkflowAgentFace, { ...identity, status: "done", showCompletionMark: true }),
      );
    });
    expect(avatar.dataset.expression).toBe("happy");
    expect(avatar.querySelector("[data-subagent-completion-badge]")).not.toBeNull();
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});
