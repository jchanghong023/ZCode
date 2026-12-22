// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "bun:test";
import type { ConversationSnapshot } from "@zcode/shared/zcode-protocol-v4";
import { render } from "../support/render.js";
import { makeSnapshot, userRow } from "../ui-session/fakeTransport.js";
import { AIReqClearDiscussionButton } from "../../../packages/ui/src/aireq/conversation/AIReqClearDiscussionButton.js";
import {
  Providers,
  bodyText,
  buttonByLabel,
  click,
  deferred,
  flush,
  initEmployee,
  makeSource,
  polyfillDom,
} from "./helpers.js";

polyfillDom();
initEmployee();

afterEach(() => {
  vi.restoreAllMocks();
});

function snapshot(overrides: { logEpoch?: string; seq?: number; totalCount?: number } = {}) {
  return makeSnapshot(
    "sess-1",
    Array.from({ length: overrides.totalCount ?? 3 }, (_, i) => userRow({ rowId: i + 1 })),
    { logEpoch: overrides.logEpoch ?? "epoch-1", seq: overrides.seq ?? 10 },
  );
}

function setup(
  options: {
    snap?: ConversationSnapshot;
    disabled?: boolean;
    onClear?: (logEpoch: string, seq: number) => Promise<void>;
  } = {},
) {
  const onClear = options.onClear ?? vi.fn(async () => undefined);
  const source = makeSource();
  const tree = (snap = snapshot(), disabled = false) => (
    <Providers source={source}>
      <AIReqClearDiscussionButton snapshot={snap} disabled={disabled} onClear={onClear} />
    </Providers>
  );
  const view = render(tree(options.snap ?? snapshot(), options.disabled ?? false));
  return {
    ...view,
    onClear,
    rerenderSnap: (snap: ConversationSnapshot) => view.rerender(tree(snap)),
  };
}

function dialogConfirm(): HTMLButtonElement {
  const dialog = document.querySelector<HTMLElement>("[role='alertdialog']");
  if (!dialog) throw new Error("alertdialog not rendered");
  return buttonByLabel(dialog, "清空聊天记录");
}

describe("AIReqClearDiscussionButton", () => {
  it("confirming submits the epoch/seq captured when the dialog opened, then closes", async () => {
    const { onClear } = setup();
    await click(buttonByLabel(document.body, "清空聊天记录"));
    await flush(2);
    expect(document.querySelector("[role='alertdialog']")).not.toBeNull();
    expect(bodyText()).toContain("所有参与者都会回到讨论的初始页面");
    await click(dialogConfirm());
    await flush(2);
    expect(onClear).toHaveBeenCalledTimes(1);
    expect(onClear).toHaveBeenCalledWith("epoch-1", 10);
    expect(document.querySelector("[role='alertdialog']")).toBeNull();
  });

  it("double-confirm while pending runs onClear once and blocks dismissal", async () => {
    const gate = deferred<void>();
    const onClear = vi.fn(() => gate.promise);
    setup({ onClear });
    await click(buttonByLabel(document.body, "清空聊天记录"));
    await flush(2);
    const confirm = dialogConfirm();
    await click(confirm);
    await flush(1);
    expect(bodyText()).toContain("正在清空…");
    await click(confirm);
    // Cancel is disabled while pending; trying to dismiss must not close the dialog.
    const cancel = [...document.querySelectorAll("button")].find(
      (b) => b.textContent?.trim() === "取消",
    );
    expect(cancel).toBeTruthy();
    expect((cancel as HTMLButtonElement).disabled).toBe(true);
    await click(cancel as HTMLButtonElement);
    await flush(1);
    expect(onClear).toHaveBeenCalledTimes(1);
    expect(document.querySelector("[role='alertdialog']")).not.toBeNull();
    gate.resolve();
    await flush(3);
    expect(document.querySelector("[role='alertdialog']")).toBeNull();
    expect(onClear).toHaveBeenCalledTimes(1);
  });

  it("a snapshot change after opening invalidates the captured watermark instead of retargeting it", async () => {
    const { onClear, rerenderSnap } = setup();
    await click(buttonByLabel(document.body, "清空聊天记录"));
    await flush(2);
    rerenderSnap(snapshot({ seq: 11 }));
    await flush(2);
    expect(bodyText()).toContain("讨论记录已更新，请返回查看记录后重新确认。");
    expect(dialogConfirm().disabled).toBe(true);
    const back = [...document.querySelectorAll("button")].find(
      (b) => b.textContent?.trim() === "返回讨论",
    ) as HTMLButtonElement;
    expect(back).toBeTruthy();
    await click(back);
    await flush(2);
    expect(onClear).not.toHaveBeenCalled();
    expect(document.querySelector("[role='alertdialog']")).toBeNull();

    // Reopening captures the new watermark.
    await click(buttonByLabel(document.body, "清空聊天记录"));
    await flush(2);
    await click(dialogConfirm());
    await flush(2);
    expect(onClear).toHaveBeenCalledWith("epoch-1", 11);
  });

  it("a rejected clear keeps the dialog open with an alert and blocks resubmission", async () => {
    const onClear = vi.fn(async () => {
      throw new Error("rpc down");
    });
    setup({ onClear });
    await click(buttonByLabel(document.body, "清空聊天记录"));
    await flush(2);
    await click(dialogConfirm());
    await flush(3);
    expect(document.querySelector("[role='alertdialog']")).not.toBeNull();
    expect(bodyText()).toContain("未能确认清空，请返回查看当前讨论。");
    expect(dialogConfirm().disabled).toBe(true);
    expect(
      [...document.querySelectorAll("button")].some((b) => b.textContent?.trim() === "返回讨论"),
    ).toBe(true);
    await click(dialogConfirm());
    expect(onClear).toHaveBeenCalledTimes(1);
  });

  it("does not open when disabled or when the discussion has no rows", async () => {
    const first = setup({ disabled: true });
    await flush(1);
    const trigger = buttonByLabel(document.body, "清空聊天记录");
    expect(trigger.getAttribute("aria-disabled")).toBe("true");
    await click(trigger);
    await flush(2);
    expect(document.querySelector("[role='alertdialog']")).toBeNull();
    first.unmount();

    setup({ snap: snapshot({ totalCount: 0 }) });
    await flush(1);
    await click(buttonByLabel(document.body, "清空聊天记录"));
    await flush(2);
    expect(document.querySelector("[role='alertdialog']")).toBeNull();
  });
});
