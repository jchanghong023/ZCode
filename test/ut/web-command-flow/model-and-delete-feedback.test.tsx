// @vitest-environment jsdom
import { act, useState } from "react";
import { expect, it } from "vitest";
import type { ModelLevelsView } from "@zcode/client/agent";
import type { CommandAck } from "@zcode/shared/zcode-protocol-v4";
import { DeleteChatButton } from "../../../packages/web/src/chat/ChatComposer.js";
import { ChatLevelControl } from "../../../packages/web/src/chat/ChatLevelControl.js";
import { useChatInput } from "../../../packages/web/src/chat/useChatInput.js";
import { useConversation } from "../../../packages/web/src/chat/useConversation.js";
import { render } from "../support/render.js";
import { ackFor, headerRow, makeFakeConnection, snapshotFor } from "../ui-chat/support.js";
import { deferred, flush } from "../web/harness.js";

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
      getProviderUsage: async () => ({ accounts: [] }),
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
          compact={false}
          showDefaults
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
      getProviderUsage: async () => ({ accounts: [] }),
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
          compact={false}
          showDefaults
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

it("删除没有说明的拒绝显示错误并保留会话；再打开确认可重试删除", async () => {
  const retry = deferred<CommandAck>();
  const fake = makeFakeConnection({ send: () => retry.promise });
  fake.send.mockImplementationOnce(async (request) => ackFor(request, { status: "rejected" }));
  function DeleteControls() {
    const [error, setError] = useState("");
    const [deleted, setDeleted] = useState(false);
    return deleted ? (
      <p>当前会话已删除</p>
    ) : (
      <>
        <h1>发布计划</h1>
        {error && <p role="alert">{error}</p>}
        <DeleteChatButton
          connection={fake.connection}
          target={target}
          revision={5}
          disabled={false}
          setError={setError}
          onDeleted={() => setDeleted(true)}
        />
      </>
    );
  }
  render(<DeleteControls />);
  click("删除会话");
  click("确认删除");
  await flush();
  expect(document.querySelector('[role="alert"]')?.textContent).toBe("无法删除会话。");
  expect(document.querySelector("h1")?.textContent).toBe("发布计划");
  click("删除会话");
  click("确认删除");
  expect(document.querySelector('[role="alert"]')).toBeNull();
  expect(button("删除中…").disabled).toBe(true);
  act(() =>
    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    ),
  );
  expect(document.querySelector('[role="alertdialog"]')?.textContent).toContain("删除当前会话？");
  const request = fake.send.mock.lastCall?.[0];
  if (!request) throw new Error("Delete command missing");
  await act(async () => retry.resolve(ackFor(request)));
  expect(document.querySelector('[role="alertdialog"]')).toBeNull();
  expect(document.body.textContent).toContain("当前会话已删除");
});
