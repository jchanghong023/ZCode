// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "bun:test";
import type { ReturnedConversationInput } from "../../../packages/shared/src/zcode-protocol-v4/index.js";
import { useReturnedConversationInputs } from "../../../packages/ui/src/v4/useReturnedConversationInputs.js";

vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);

const roots: Root[] = [];
const containers: HTMLElement[] = [];

function Harness(props: {
  scope: string | undefined;
  inputs: readonly ReturnedConversationInput[] | undefined;
  apply: ((inputs: readonly ReturnedConversationInput[]) => boolean) | undefined;
  acknowledge?: (commandIds: string[]) => Promise<unknown>;
}) {
  useReturnedConversationInputs(props.scope, props.inputs, props.apply, props.acknowledge);
  return null;
}

function mount(props: Parameters<typeof Harness>[0]) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  containers.push(container);
  const root = createRoot(container);
  roots.push(root);
  act(() => root.render(createElement(Harness, props)));
  return {
    rerender(next: Parameters<typeof Harness>[0]) {
      act(() => root.render(createElement(Harness, next)));
    },
  };
}

afterEach(async () => {
  while (roots.length) {
    const root = roots.pop()!;
    await act(async () => root.unmount());
  }
  while (containers.length) containers.pop()!.remove();
});

const input = (id: string) => ({ sourceCommandId: id }) as ReturnedConversationInput;

describe("useReturnedConversationInputs", () => {
  it("新鲜输入 apply 一次并按 commandId 确认；同批已应用不再 apply", async () => {
    const apply = vi.fn<(inputs: readonly ReturnedConversationInput[]) => boolean>(() => true);
    const acknowledge = vi.fn(async () => {});
    const view = mount({
      scope: "scope-fresh",
      inputs: [input("c1"), input("c2")],
      apply,
      acknowledge,
    });
    expect(apply).toHaveBeenCalledTimes(1);
    expect(apply.mock.calls[0]?.[0]?.map((i) => i.sourceCommandId)).toEqual(["c1", "c2"]);
    expect(acknowledge).toHaveBeenCalledWith(["c1", "c2"]);

    await act(async () => {});
    // ack 已落定后以新数组重放同批：applied 集合使 apply 不重复（ack 在途去重另有专测）。
    view.rerender({ scope: "scope-fresh", inputs: [input("c1"), input("c2")], apply, acknowledge });
    expect(apply).toHaveBeenCalledTimes(1);
  });

  it("ack 在途时重放不重复确认", () => {
    const gate = Promise.withResolvers<void>();
    const release = gate.resolve;
    const acknowledge = vi.fn(() => gate.promise);
    const apply = vi.fn(() => true);
    const view = mount({ scope: "scope-inflight", inputs: [input("c1")], apply, acknowledge });
    expect(acknowledge).toHaveBeenCalledTimes(1);
    view.rerender({ scope: "scope-inflight", inputs: [input("c1")], apply, acknowledge });
    expect(acknowledge).toHaveBeenCalledTimes(1);
    release();
  });

  it("apply 拒绝（返回 false）时不确认、且下次仍视为新鲜", () => {
    const apply = vi.fn(() => false);
    const acknowledge = vi.fn(async () => {});
    const view = mount({ scope: "scope-reject", inputs: [input("c1")], apply, acknowledge });
    expect(acknowledge).not.toHaveBeenCalled();
    const retryApply = vi.fn(() => true);
    view.rerender({ scope: "scope-reject", inputs: [input("c1")], apply: retryApply, acknowledge });
    expect(retryApply).toHaveBeenCalledTimes(1);
    expect(acknowledge).toHaveBeenCalledWith(["c1"]);
  });

  it("空输入清空该 scope 已应用集合，后续同 id 再次视为新鲜", async () => {
    const apply = vi.fn(() => true);
    const acknowledge = vi.fn(async () => {});
    const view = mount({ scope: "scope-clear", inputs: [input("c1")], apply, acknowledge });
    await act(async () => {});
    expect(apply).toHaveBeenCalledTimes(1);
    view.rerender({ scope: "scope-clear", inputs: [], apply, acknowledge });
    view.rerender({ scope: "scope-clear", inputs: [input("c1")], apply, acknowledge });
    expect(apply).toHaveBeenCalledTimes(2);
  });

  it("scope/apply/acknowledge 缺席时完全无动作", () => {
    const apply = vi.fn(() => true);
    const acknowledge = vi.fn(async () => {});
    mount({ scope: undefined, inputs: [input("c1")], apply, acknowledge });
    mount({ scope: "scope-none-apply", inputs: [input("c1")], apply: undefined, acknowledge });
    mount({ scope: "scope-none-ack", inputs: [input("c1")], apply });
    expect(apply).not.toHaveBeenCalled();
    expect(acknowledge).not.toHaveBeenCalled();
  });

  it("ack 失败被吞掉（无未处理拒绝），在途标记最终释放", async () => {
    const apply = vi.fn(() => true);
    const acknowledge = vi
      .fn()
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValue(undefined);
    const view = mount({ scope: "scope-ack-fail", inputs: [input("c1")], apply, acknowledge });
    await act(async () => {});
    expect(acknowledge).toHaveBeenCalledTimes(1);
    // finally 已释放 inFlight：新数组重放将再次发起确认（apply 仍被 applied 集合挡住）。
    view.rerender({ scope: "scope-ack-fail", inputs: [input("c1")], apply, acknowledge });
    await act(async () => {});
    expect(apply).toHaveBeenCalledTimes(1);
    expect(acknowledge).toHaveBeenCalledTimes(2);
  });
});
