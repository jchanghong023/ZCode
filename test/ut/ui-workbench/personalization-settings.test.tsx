// @vitest-environment jsdom
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "bun:test";
import { USER_INSTRUCTIONS_MAX_BYTES } from "@zcode/shared";
import { render } from "../support/render.js";
import { AIReqPersonalizationSettings } from "../../../packages/ui/src/aireq/settings/AIReqPersonalizationSettings.js";
import type { AIReqSettingsDraftActions } from "../../../packages/ui/src/aireq/contract.js";
import {
  Providers,
  buttonByLabel,
  click,
  flush,
  initEmployee,
  makeSource,
  openSelect,
  polyfillDom,
  selectOption,
  setControlValue,
} from "./helpers.js";

polyfillDom();
initEmployee();

afterEach(() => {
  vi.restoreAllMocks();
});

function setup(
  saved: Record<string, string> = { requirements: "旧需求指令", solution: "旧方案指令" },
) {
  const source = makeSource(undefined, { promptState: { saved, revision: 3 } });
  const actionsSeen: (AIReqSettingsDraftActions | null)[] = [];
  const onDraftActionsChange = vi.fn((a: AIReqSettingsDraftActions | null) => {
    actionsSeen.push(a);
  });
  const view = render(
    <Providers source={source}>
      <AIReqPersonalizationSettings onDraftActionsChange={onDraftActionsChange} />
    </Providers>,
  );
  return { ...view, source, actionsSeen };
}

function editor(): HTMLTextAreaElement {
  const el = document.querySelector<HTMLTextAreaElement>("#agent-system-prompt-append");
  if (!el) throw new Error("prompt editor not found");
  return el;
}

async function switchAgent(label: string) {
  openSelect(document.querySelector("#personalization-agent") as Element);
  await flush(2);
  selectOption(document.body, label);
  await flush(3);
}

describe("AIReqPersonalizationSettings", () => {
  it("shows an alert instead of the editor when the prompts service is unavailable", async () => {
    const source = makeSource();
    source.prompts = undefined;
    render(
      <Providers source={source}>
        <AIReqPersonalizationSettings />
      </Providers>,
    );
    await flush(1);
    expect(document.querySelector("[role='alert']")?.textContent).toContain(
      "Agent 指令服务不可用，请检查连接后重新进入设置。",
    );
    expect(document.querySelector("#agent-system-prompt-append")).toBeNull();
  });

  it("loads saved instructions per agent, keeps drafts across switches, and tracks dirty agents", async () => {
    setup();
    await flush(2);
    expect(editor().value).toBe("旧需求指令");
    expect(document.body.textContent).toContain("需求 Agent");
    expect(document.body.textContent).toContain("在需求澄清会话中整理业务目标");

    setControlValue(editor(), "新需求指令");
    await flush(1);
    expect(document.body.textContent).toContain("未保存：需求 Agent。保存适用于全部草稿。");

    await switchAgent("方案 Agent");
    expect(editor().value).toBe("旧方案指令");
    setControlValue(editor(), "新方案指令");
    await flush(1);
    expect(document.body.textContent).toContain("需求 Agent、方案 Agent");

    await switchAgent("需求 Agent");
    expect(editor().value).toBe("新需求指令");
    // The select marks unsaved agents.
    openSelect(document.querySelector("#personalization-agent") as Element);
    await flush(2);
    const options = [...document.querySelectorAll("[role='option']")].map((o) => o.textContent);
    expect(options.join("|")).toContain("需求 Agent · 未保存");
    expect(options.join("|")).toContain("方案 Agent · 未保存");
  });

  it("saving persists all drafts at the loaded revision and clears draft actions", async () => {
    const { source, actionsSeen } = setup();
    await flush(2);
    setControlValue(editor(), "新需求指令");
    await switchAgent("方案 Agent");
    setControlValue(editor(), "新方案指令");
    await flush(1);
    expect(actionsSeen.at(-1)?.canSave).toBe(true);

    await click(buttonByLabel(document.body, "保存"));
    await flush(4);
    expect(source.prompts!.save).toHaveBeenCalledWith(
      expect.objectContaining({ requirements: "新需求指令", solution: "新方案指令" }),
      3,
    );
    expect(document.body.textContent).toContain("追加指令已保存。");
    expect(document.body.textContent).not.toContain("未保存：");
    expect(actionsSeen.at(-1)).toBeNull();
    expect(buttonByLabel(document.body, "保存").disabled).toBe(true);
  });

  it("a generic save failure keeps edits, demands a reread before retrying, and reread preserves drafts", async () => {
    const { source } = setup();
    await flush(2);
    vi.mocked(source.prompts!.save).mockRejectedValue(new Error("network down"));
    setControlValue(editor(), "我的草稿");
    await flush(1);
    await click(buttonByLabel(document.body, "保存"));
    await flush(4);
    expect(document.querySelector("[role='alert']")?.textContent).toContain(
      "保存失败：指令保存失败，请重试。",
    );
    expect(document.body.textContent).toContain("已保存指令可能与当前基线不同，请先重读再保存。");
    expect(buttonByLabel(document.body, "保存").disabled).toBe(true);
    expect(editor().value).toBe("我的草稿");

    // Server meanwhile changed the solution instructions.
    source.promptState.saved = { requirements: "旧需求指令", solution: "服务端方案" };
    source.promptState.revision = 5;
    vi.mocked(source.prompts!.save).mockResolvedValue(undefined);
    await click(buttonByLabel(document.body, "重读已保存指令"));
    await flush(4);
    expect(source.refreshIdentity).toHaveBeenCalled();
    expect(document.body.textContent).toContain("已重读已保存指令；未保存修改仍保留。");
    expect(editor().value).toBe("我的草稿");
    expect(buttonByLabel(document.body, "保存").disabled).toBe(false);

    await switchAgent("方案 Agent");
    expect(editor().value).toBe("服务端方案");

    await switchAgent("需求 Agent");
    await click(buttonByLabel(document.body, "保存"));
    await flush(4);
    expect(source.prompts!.save).toHaveBeenLastCalledWith(
      expect.objectContaining({ requirements: "我的草稿", solution: "服务端方案" }),
      5,
    );
  });

  it("reread failure leaves baseline and drafts untouched and keeps the reread entry", async () => {
    const { source } = setup();
    await flush(2);
    vi.mocked(source.prompts!.save).mockRejectedValue(new Error("network down"));
    vi.mocked(source.refreshIdentity!).mockRejectedValue(new Error("identity down"));
    setControlValue(editor(), "草稿x");
    await flush(1);
    await click(buttonByLabel(document.body, "保存"));
    await flush(3);
    await click(buttonByLabel(document.body, "重读已保存指令"));
    await flush(4);
    expect(document.body.textContent).toContain("重新读取失败，请重试。");
    expect(document.body.textContent).toContain("已保存指令可能与当前基线不同");
    expect(editor().value).toBe("草稿x");
    expect(buttonByLabel(document.body, "保存").disabled).toBe(true);
  });

  it("version conflict auto-rereads the saved baseline while keeping the edit for retry", async () => {
    const { source } = setup();
    await flush(2);
    const conflict = Object.assign(new Error("追加指令版本已变化，请重新读取。"), {
      code: "BUSINESS_RULE_VIOLATION",
    });
    vi.mocked(source.prompts!.save).mockRejectedValue(conflict);
    source.promptState.saved = { requirements: "服务端需求", solution: "旧方案指令" };
    source.promptState.revision = 6;
    setControlValue(editor(), "冲突草稿");
    await flush(1);
    await click(buttonByLabel(document.body, "保存"));
    await flush(5);
    expect(source.refreshIdentity).toHaveBeenCalled();
    expect(document.body.textContent).toContain(
      "追加指令版本已变化，已重读已保存内容；本次修改仍保留，请重试保存。",
    );
    expect(editor().value).toBe("冲突草稿");
    expect(buttonByLabel(document.body, "保存").disabled).toBe(false);

    vi.mocked(source.prompts!.save).mockClear();
    await click(buttonByLabel(document.body, "保存"));
    await flush(4);
    expect(source.prompts!.save).toHaveBeenCalledWith(
      expect.objectContaining({ requirements: "冲突草稿" }),
      6,
    );
  });

  it("oversized instructions block saving with a per-agent reason and a jump-to-editor action", async () => {
    const { actionsSeen } = setup();
    await flush(2);
    const oversized = "x".repeat(USER_INSTRUCTIONS_MAX_BYTES + 1);
    setControlValue(editor(), oversized);
    await flush(2);
    expect(document.body.textContent).toContain("超出 1 字节");
    expect(document.body.textContent).toContain("请缩短指令后再保存：需求 Agent（超出 1 字节）。");
    expect(buttonByLabel(document.body, "保存").disabled).toBe(true);
    expect(actionsSeen.at(-1)?.saveBlockedReason).toContain("需求 Agent（超出 1 字节）");
    expect(editor().getAttribute("aria-invalid")).toBe("true");

    // Move to another agent; the jump action returns to the oversized editor.
    await switchAgent("方案 Agent");
    expect(editor().value).toBe("旧方案指令");
    await click(buttonByLabel(document.body, "编辑超限指令"));
    await flush(3);
    expect(editor().value).toBe(oversized);

    setControlValue(editor(), "合规长度");
    await flush(1);
    expect(buttonByLabel(document.body, "保存").disabled).toBe(false);
    expect(document.body.textContent).not.toContain("请缩短指令");
  });

  it("discard flow restores saved text after confirmation", async () => {
    setup();
    await flush(2);
    setControlValue(editor(), "要丢弃的草稿");
    await flush(1);
    await click(buttonByLabel(document.body, "放弃全部草稿"));
    await flush(2);
    const dialog = document.querySelector<HTMLElement>("[role='alertdialog']")!;
    expect(dialog.textContent).toContain("需求 Agent");
    expect(dialog.textContent).toContain("其余指令不变");
    // Keep editing cancels the discard.
    await click(buttonByLabel(dialog, "继续编辑"));
    await flush(2);
    expect(editor().value).toBe("要丢弃的草稿");

    await click(buttonByLabel(document.body, "放弃全部草稿"));
    await flush(2);
    const dialog2 = document.querySelector<HTMLElement>("[role='alertdialog']")!;
    await click(buttonByLabel(dialog2, "放弃全部草稿"));
    await flush(3);
    expect(editor().value).toBe("旧需求指令");
    expect(document.body.textContent).not.toContain("未保存：");
    expect(document.querySelector("[role='alertdialog']")).toBeNull();
  });

  it("draft actions discard restores every agent draft at once", async () => {
    const { actionsSeen } = setup();
    await flush(2);
    setControlValue(editor(), "需求草稿");
    await switchAgent("方案 Agent");
    setControlValue(editor(), "方案草稿");
    await flush(1);
    await act(async () => {
      actionsSeen.at(-1)!.discard();
    });
    await flush(2);
    expect(editor().value).toBe("旧方案指令");
    await switchAgent("需求 Agent");
    expect(editor().value).toBe("旧需求指令");
    expect(actionsSeen.at(-1)).toBeNull();
  });
});
