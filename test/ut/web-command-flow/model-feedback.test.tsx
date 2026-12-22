// @vitest-environment jsdom
import { act, useState } from "react";
import { expect, it } from "bun:test";
import type { ModelLevelsView } from "@zcode/client/aireq";
import { ChatLevelControl } from "../../../packages/web/src/chat/ChatLevelControl.js";
import { useChatInput } from "../../../packages/web/src/chat/useChatInput.js";
import { useConversation } from "../../../packages/web/src/chat/useConversation.js";
import { render } from "../support/render.js";
import { ackFor, headerRow, makeFakeConnection, snapshotFor } from "../ui-chat/support.js";
import { flush } from "../web/harness.js";

const target = { workspacePath: "/project", workspaceIdentity: "project:one", sessionId: "sess-1" };
const models: ModelLevelsView["models"] = [
  {
    providerId: "p",
    modelId: "base",
    roles: ["default"],
    thoughts: ["high"],
    defaultThought: "high",
  },
  {
    providerId: "p",
    modelId: "fast",
    roles: ["smol", "slow"],
    thoughts: ["default", "low"],
    defaultThought: "default",
  },
  {
    providerId: "p",
    modelId: "fast:low",
    roles: ["smol"],
    thoughts: ["high"],
    defaultThought: "high",
  },
];
const levels: ModelLevelsView = {
  revision: "initial",
  roles: ["default", "smol", "slow", "task"],
  models,
  levels: {
    default: { providerId: "p", modelId: "base", thought: "high" },
    smol: null,
    slow: null,
    task: null,
  },
  unavailable: { smol: "unconfigured", slow: "unconfigured", task: "unconfigured" },
};

function button(label: string) {
  const item = [...document.querySelectorAll<HTMLButtonElement>("button")].find(
    (node) => node.getAttribute("aria-label") === label || node.textContent?.trim() === label,
  );
  if (!item) throw new Error(`Missing button: ${label}`);
  return item;
}

function click(label: string) {
  act(() => button(label).click());
}

function prepareDialog() {
  // Presentational DOM APIs absent in jsdom; component cancel and state handling remain real.
  HTMLDialogElement.prototype.showModal ??= function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close ??= function () {
    this.open = false;
  };
  HTMLElement.prototype.scrollIntoView ??= function () {};
  HTMLElement.prototype.scrollTo ??= function () {};
}

it("未配置的草稿主模型显示不可用；完整含冒号的模型名优先于档位后缀", async () => {
  prepareDialog();
  const fake = makeFakeConnection({
    models: {
      getModelLevels: async () => levels,
      getSessionModelLevels: async () => levels,
    },
  });
  function DraftControls() {
    const input = useChatInput(fake.clientId, fake.connection, () => {});
    const conversation = useConversation(fake.connection, input.target);
    return (
      <>
        <button
          onClick={() => {
            input.setDraftModel({ providerId: "removed", modelId: "old" });
            input.setDraftRoleModels({ smol: "p/fast:low", slow: "p/fast:low" });
          }}
        >
          恢复草稿设置
        </button>
        <ChatLevelControl
          input={input}
          conversation={conversation}
          connection={fake.connection}
          disabled={false}
          setPending={() => {}}
        />
      </>
    );
  }
  render(<DraftControls />);
  click("恢复草稿设置");
  click("模型");
  await flush();
  expect(button("default").textContent).toContain("不可用");
  expect(button("smol").getAttribute("aria-description")).toContain("fast:low，p，高");
  expect(button("slow").getAttribute("aria-description")).toContain("fast，p，低");
  click("default");
  click("p/base");
  await flush();
  click("返回");
  expect(button("default").getAttribute("aria-description")).toContain("base，p，高");
  expect(fake.send).not.toHaveBeenCalled();
});

it("角色配置无说明地被拒时要求重新读取；重试以最新会话修订提交默认档位", async () => {
  prepareDialog();
  const applied: ModelLevelsView = {
    ...levels,
    levels: { ...levels.levels, smol: { providerId: "p", modelId: "fast", thought: "default" } },
  };
  let saved = false;
  const fake = makeFakeConnection({
    send: async (request) => {
      if (request.envelope.baseRevision === 5) return ackFor(request, { status: "rejected" });
      saved = true;
      return ackFor(request);
    },
    models: {
      getModelLevels: async () => levels,
      getSessionModelLevels: async () => (saved ? applied : levels),
    },
  });
  function SessionControls() {
    const input = useChatInput(fake.clientId, fake.connection, () => {});
    const conversation = useConversation(fake.connection, input.target);
    const [pending, setPending] = useState(false);
    return (
      <>
        <button onClick={() => input.select(target)}>打开已有会话</button>
        <output>{pending ? "会话配置正在保存" : "会话配置未占用"}</output>
        <ChatLevelControl
          input={input}
          conversation={conversation}
          connection={fake.connection}
          disabled={pending}
          setPending={setPending}
        />
      </>
    );
  }
  render(<SessionControls />);
  click("打开已有会话");
  await flush();
  fake.emit(fake.snapshotFrame(snapshotFor([headerRow()])));
  click("模型");
  await flush();
  click("smol");
  click("p/fast");
  await flush();
  expect(document.querySelector('[role="alert"]')?.textContent).toContain(
    "会话状态已变化，请重新读取。",
  );
  expect(button("p/fast").disabled).toBe(true);
  expect(document.querySelector("output")?.textContent).toBe("会话配置未占用");
  fake.emit(fake.snapshotFrame(snapshotFor([headerRow()], { revision: 6, seq: 2 })));
  click("重新读取");
  await flush();
  expect(document.querySelector('[role="alert"]')).toBeNull();
  click("p/fast");
  await flush();
  expect(fake.send.mock.calls.map(([request]) => request.envelope.baseRevision)).toEqual([5, 6]);
  expect(fake.send.mock.lastCall?.[0].envelope).toMatchObject({
    type: "switchRoleModels",
    sessionId: target.sessionId,
    payload: { roleModels: { smol: "p/fast" } },
  });
  click("返回");
  expect(button("smol").textContent).toContain("fast");
});
