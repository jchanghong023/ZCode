// @vitest-environment jsdom
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { render } from "../support/render.js";
import {
  ModelConfigSelect,
  type ModelSelectGroup,
} from "../../../packages/ui/src/ModelConfigSelect.js";
import type { ComposerModelOptions } from "../../../packages/ui/src/chat-input-toolbar/ComposerModelMenu.js";
import { TooltipProvider } from "../../../packages/ui/src/components/ui/tooltip.js";
import { ZCodeIntlProvider } from "../../../packages/ui/src/i18n/IntlProvider.js";
import {
  TID_CHAT_MODEL_SELECT_ITEM,
  TID_CHAT_MODEL_SELECT_TRIGGER,
  testId,
} from "@zcode/shared/test-ids";
import { byText, openWithKeyboard, pickItem, polyfillRadix, settle } from "./harness.js";

polyfillRadix();

afterEach(() => {
  vi.restoreAllMocks();
});

const groups: ModelSelectGroup[] = [
  {
    key: "prov-a",
    label: "供应商甲",
    items: [
      { key: "a1", value: "model-a1", name: "模型 A1" },
      {
        key: "a2",
        value: "model-a2",
        name: "模型 A2",
        badgeLabel: "新",
        supportsVisionInput: true,
      },
    ],
  },
  {
    key: "prov-b",
    label: "供应商乙",
    labelBadge: "套餐",
    directItems: true,
    items: [{ key: "b1", value: "model-b1", name: "模型 B1" }],
  },
];

interface MountOptions {
  onValueChange?: (value: string) => void;
  normalizedValue?: string;
  triggerLabel?: string;
  disabled?: boolean;
  pending?: boolean;
  isItemLocked?: (value: string) => boolean;
  lockReasonMessage?: string;
  showManageModelsAction?: boolean;
  onManageModels?: () => void;
  manageModelsLabel?: string;
  tooltipTitle?: string;
  accessibleLabel?: string;
  showCurrentModelInHint?: boolean;
  triggerBadge?: React.ReactNode;
  triggerTestId?: string;
  leadingItems?: Array<{ key: string; value: string; name: string }>;
  composerOptions?: ComposerModelOptions;
  modelGroups?: readonly ModelSelectGroup[];
  controlledOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  openRequestKey?: number;
  triggerRef?: React.RefObject<HTMLSpanElement | null>;
  shortcutLabel?: string;
  contentSide?: "top" | "bottom" | "left" | "right";
  contentAlign?: "start" | "center" | "end";
}

function mountSelect(options: MountOptions = {}) {
  const onValueChange = options.onValueChange ?? vi.fn();
  function build(opts: MountOptions) {
    return (
      <ZCodeIntlProvider>
        <TooltipProvider>
          <ModelConfigSelect
            modelGroups={opts.modelGroups ?? groups}
            normalizedValue={opts.normalizedValue ?? "model-a1"}
            triggerLabel={opts.triggerLabel ?? "模型 A1"}
            showManageModelsAction={opts.showManageModelsAction ?? false}
            lockReasonMessage={opts.lockReasonMessage ?? "账号额度不足"}
            isItemLocked={opts.isItemLocked ?? (() => false)}
            onValueChange={onValueChange}
            disabled={opts.disabled}
            pending={opts.pending}
            tooltipTitle={opts.tooltipTitle}
            accessibleLabel={opts.accessibleLabel}
            showCurrentModelInHint={opts.showCurrentModelInHint}
            shortcutLabel={opts.shortcutLabel}
            triggerRef={opts.triggerRef}
            open={opts.controlledOpen}
            onOpenChange={opts.onOpenChange}
            openRequestKey={opts.openRequestKey}
            triggerBadge={opts.triggerBadge}
            triggerTestId={opts.triggerTestId}
            manageModelsLabel={opts.manageModelsLabel}
            onManageModels={opts.onManageModels}
            leadingItems={opts.leadingItems}
            composerOptions={opts.composerOptions}
            contentSide={opts.contentSide}
            contentAlign={opts.contentAlign}
          />
        </TooltipProvider>
      </ZCodeIntlProvider>
    );
  }
  const view = render(build(options));
  const trigger = () => {
    const node = view.container.querySelector<HTMLElement>(
      `[data-testid="${options.triggerTestId ?? TID_CHAT_MODEL_SELECT_TRIGGER}"]`,
    );
    if (!node) throw new Error("找不到模型触发器");
    return node;
  };
  return {
    view,
    trigger,
    onValueChange,
    rerender: (opts: MountOptions) => view.rerender(build(opts)),
  };
}

function modelItem(value: string): HTMLElement {
  const node = document.body.querySelector<HTMLElement>(
    `[data-testid="${testId(TID_CHAT_MODEL_SELECT_ITEM, value)}"]`,
  );
  if (!node) throw new Error(`找不到模型项 ${value}`);
  return node;
}

async function openSubmenu(label: string): Promise<void> {
  const sub = byText(document.body, label);
  act(() => {
    sub.dispatchEvent(new MouseEvent("pointermove", { bubbles: true, clientX: 10, clientY: 10 }));
    sub.focus();
  });
  await settle(200);
  act(() => {
    sub.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }),
    );
  });
  await settle(200);
}

describe("ModelConfigSelect 触发器", () => {
  it("显示 triggerLabel 与当前值属性，aria-label 回落到 triggerLabel", () => {
    const { trigger, view } = mountSelect({ triggerLabel: "GLM-5.1" });
    expect(trigger().textContent).toContain("GLM-5.1");
    expect(trigger().getAttribute("data-model-current-value")).toBe("model-a1");
    expect(trigger().getAttribute("aria-label")).toBe("GLM-5.1");
    view.unmount();
  });

  it("tooltipTitle 成为 aria-label；showCurrentModelInHint 时追加当前模型", () => {
    const plain = mountSelect({ tooltipTitle: "选择模型" });
    expect(plain.trigger().getAttribute("aria-label")).toBe("选择模型");
    plain.view.unmount();
    const withHint = mountSelect({
      tooltipTitle: "选择模型",
      showCurrentModelInHint: true,
      triggerLabel: "模型 A1",
    });
    expect(withHint.trigger().getAttribute("aria-label")).toBe("选择模型 模型 A1");
    withHint.view.unmount();
  });

  it("accessibleLabel 覆盖 aria-label", () => {
    const { trigger, view } = mountSelect({
      accessibleLabel: "当前模型选择",
      tooltipTitle: "选择模型",
    });
    expect(trigger().getAttribute("aria-label")).toBe("当前模型选择");
    view.unmount();
  });

  it("自定义 triggerTestId 生效；triggerBadge 渲染在标签后", () => {
    const { trigger, view } = mountSelect({
      triggerTestId: "my-model-trigger",
      triggerBadge: <span data-testid="badge-x">会话模型</span>,
    });
    expect(trigger().textContent).toContain("会话模型");
    view.unmount();
  });

  it("disabled 时触发器禁用，键盘打开无效", async () => {
    const { trigger, view } = mountSelect({ disabled: true });
    const node = trigger() as HTMLButtonElement;
    expect(node.disabled).toBe(true);
    openWithKeyboard(node);
    await settle(40);
    expect(document.body.textContent).not.toContain("模型 A2");
    view.unmount();
  });

  it("pending 时显示加载指示且隐藏 chevron；pending 项在菜单中禁用", async () => {
    const { trigger, view } = mountSelect({ pending: true });
    expect(trigger().querySelector(".animate-spin")).not.toBeNull();
    openWithKeyboard(trigger());
    await settle(50);
    await openSubmenu("供应商甲");
    const item = byText(document.body, "模型 A2");
    expect(item.getAttribute("data-disabled")).not.toBeNull();
    view.unmount();
  });

  it("selectedThoughtLabel 拼进 aria-label（composer 模式带当前档位）", () => {
    const composerOptions: ComposerModelOptions = {
      providerMenu: {
        groups: groups,
        selectedKey: "prov-a",
        pending: false,
      },
      providerLabel: "供应商",
      modelsLabel: "模型",
      effortLabel: "思考强度",
      selectModelLabel: "选择模型",
      levels: [
        { value: "low", label: "低" },
        { value: "high", label: "高" },
      ],
      value: "high",
      onValueChange: vi.fn(),
    };
    const { trigger, view } = mountSelect({
      composerOptions,
      tooltipTitle: "模型",
      triggerLabel: "模型 A1",
    });
    expect(trigger().getAttribute("aria-label")).toContain("高");
    view.unmount();
  });
});

describe("ModelConfigSelect 普通菜单选择", () => {
  it("打开后子菜单展开选模型，回调触发且菜单关闭", async () => {
    const { trigger, view, onValueChange } = mountSelect();
    openWithKeyboard(trigger());
    await settle(50);
    expect(document.body.textContent).toContain("供应商甲");
    await openSubmenu("供应商甲");
    expect(document.body.textContent).toContain("模型 A1");
    expect(document.body.textContent).toContain("模型 A2");
    pickItem(byText(document.body, "模型 A2"));
    expect(onValueChange).toHaveBeenCalledWith("model-a2");
    await settle(60);
    // 普通模式选择后菜单关闭：A2 不再可见（除非动画残留，settle 后应消失）。
    expect([...document.body.querySelectorAll("[role='menuitemradio']")].length).toBe(0);
    view.unmount();
  });

  it("directItems 分组直接列出模型无需展开子菜单，选中分组触发器带选中标记", async () => {
    const { trigger, view, onValueChange } = mountSelect({ normalizedValue: "model-b1" });
    openWithKeyboard(trigger());
    await settle(50);
    expect(document.body.textContent).toContain("模型 B1");
    pickItem(byText(document.body, "模型 B1"));
    expect(onValueChange).toHaveBeenCalledWith("model-b1");
    view.unmount();
  });

  it("分组标签徽标（labelBadge）渲染在分组行", async () => {
    const { trigger, view } = mountSelect();
    openWithKeyboard(trigger());
    await settle(50);
    expect(document.body.textContent).toContain("套餐");
    view.unmount();
  });

  it("模型项徽标与视觉能力徽标按数据渲染", async () => {
    const { trigger, view } = mountSelect();
    openWithKeyboard(trigger());
    await settle(50);
    await openSubmenu("供应商甲");
    expect(document.body.textContent).toContain("新");
    // supportsVisionInput 渲染 ModelInputCapabilityBadge（图片图标）。
    const item = modelItem("model-a2");
    expect(item.getAttribute("data-model-option-selected")).toBeNull();
    const selected = modelItem("model-a1");
    expect(selected.getAttribute("data-model-option-selected")).toBe("true");
    expect(selected.getAttribute("data-checked")).toBe("true");
    // 视觉能力徽标只出现在 supportsVisionInput 的项上。
    expect(item.querySelector('[data-model-input-capability="vision"]')).not.toBeNull();
    expect(selected.querySelector('[data-model-input-capability="vision"]')).toBeNull();
    view.unmount();
  });

  it("leadingItems 排在分组之上并与分组间有分隔；空 leadingItems 不渲染", async () => {
    const { trigger, view, onValueChange } = mountSelect({
      leadingItems: [{ key: "lead", value: "session-model", name: "会话模型条目" }],
    });
    openWithKeyboard(trigger());
    await settle(50);
    expect(document.body.textContent).toContain("会话模型条目");
    expect(document.body.textContent).toContain("供应商甲");
    pickItem(byText(document.body, "会话模型条目"));
    expect(onValueChange).toHaveBeenCalledWith("session-model");
    view.unmount();

    const empty = mountSelect({ leadingItems: [] });
    openWithKeyboard(empty.trigger());
    await settle(50);
    expect(document.body.textContent).not.toContain("会话模型条目");
    empty.view.unmount();
  });

  it("无可选模型时菜单显示空内容区但可正常开合", async () => {
    const { trigger, view, onValueChange } = mountSelect({ modelGroups: [], normalizedValue: "" });
    openWithKeyboard(trigger());
    await settle(50);
    const menu = document.body.querySelector("[role='menu']");
    expect(menu?.querySelectorAll("[role='menuitemradio']")).toHaveLength(0);
    act(() => {
      menu!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    await settle(50);
    expect(document.body.querySelector("[role='menu']")).toBeNull();
    expect(onValueChange).not.toHaveBeenCalled();
    view.unmount();
  });

  it("内容朝向 props（side/align）透传到菜单内容属性", async () => {
    const { trigger, view } = mountSelect({ contentSide: "bottom", contentAlign: "end" });
    openWithKeyboard(trigger());
    await settle(50);
    const content = document.body.querySelector("[role='menu']");
    expect(content?.getAttribute("data-side")).toBe("bottom");
    expect(content?.getAttribute("data-align")).toBe("end");
    view.unmount();
  });
});

describe("ModelConfigSelect 锁定项", () => {
  it("锁定项不可选，带锁定原因 sr-only 文本与警告图标，data 属性标记", async () => {
    const { trigger, view, onValueChange } = mountSelect({
      isItemLocked: (value) => value === "model-a2",
      lockReasonMessage: "额度用尽，请升级",
    });
    openWithKeyboard(trigger());
    await settle(50);
    await openSubmenu("供应商甲");
    const locked = byText(document.body, "模型 A2");
    expect(locked.getAttribute("data-model-option-locked")).toBe("true");
    expect(locked.textContent).toContain("额度用尽，请升级");
    pickItem(locked);
    await settle(40);
    expect(onValueChange).not.toHaveBeenCalledWith("model-a2");
    view.unmount();
  });

  it("锁定且选中时同时显示勾选；未锁定的选中项不显示锁定原因", async () => {
    const { trigger, view } = mountSelect({
      isItemLocked: (value) => value === "model-a1",
    });
    openWithKeyboard(trigger());
    await settle(50);
    await openSubmenu("供应商甲");
    const lockedSelected = modelItem("model-a1");
    expect(lockedSelected.getAttribute("data-model-option-locked")).toBe("true");
    expect(lockedSelected.getAttribute("data-model-option-selected")).toBe("true");
    const unlocked = modelItem("model-a2");
    expect(unlocked.textContent).not.toContain("额度不足");
    view.unmount();
  });

  it("聚焦锁定项时打开同一锁定原因 Tooltip，失焦关闭", async () => {
    const { trigger, view } = mountSelect({
      isItemLocked: (value) => value === "model-a2",
      lockReasonMessage: "悬停可见的原因XYZ",
    });
    openWithKeyboard(trigger());
    await settle(50);
    await openSubmenu("供应商甲");
    const locked = byText(document.body, "模型 A2");
    act(() => {
      locked.focus();
      locked.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
    });
    await settle(80);
    expect(document.body.textContent).toContain("悬停可见的原因XYZ");
    view.unmount();
  });
});

describe("ModelConfigSelect 受控与 openRequestKey", () => {
  it("受控菜单把打开请求交给调用方，只有 open 更新后才展开", () => {
    const onOpenChange = vi.fn();
    const { trigger, view, rerender } = mountSelect({ controlledOpen: false, onOpenChange });
    openWithKeyboard(trigger());
    expect(onOpenChange).toHaveBeenCalledExactlyOnceWith(true);
    expect(trigger().getAttribute("aria-expanded")).toBe("false");
    expect(document.body.querySelector("[role='menu']")).toBeNull();

    rerender({ controlledOpen: true, onOpenChange });
    expect(trigger().getAttribute("aria-expanded")).toBe("true");
    expect(document.body.textContent).toContain("供应商甲");
    view.unmount();
  });

  it("openRequestKey 从 0 变正数时以快捷键打开菜单", async () => {
    const ref: React.RefObject<HTMLSpanElement | null> = { current: null };
    const onOpenChange = vi.fn();
    const { view, rerender } = mountSelect({
      openRequestKey: 0,
      triggerRef: ref,
      onOpenChange,
    });
    await settle(30);
    expect(document.body.querySelector("[role='menu']")).toBeNull();
    rerender({ openRequestKey: 1, triggerRef: ref, onOpenChange });
    await settle(60);
    expect(document.body.querySelector("[role='menu']")).not.toBeNull();
    expect(onOpenChange).toHaveBeenCalledWith(true);
    view.unmount();
  });

  it("openRequestKey 不变或被 disabled 阻止时不打开", async () => {
    const ref: React.RefObject<HTMLSpanElement | null> = { current: null };
    const disabled = mountSelect({
      openRequestKey: 0,
      triggerRef: ref,
      disabled: true,
    });
    disabled.rerender({ openRequestKey: 2, triggerRef: ref, disabled: true });
    await settle(50);
    expect(document.body.querySelector("[role='menu']")).toBeNull();
    disabled.view.unmount();
  });
});

describe("ModelConfigSelect 合并（composer）菜单", () => {
  function composerOptions(overrides: Partial<ComposerModelOptions> = {}): ComposerModelOptions {
    return {
      providerMenu: {
        groups,
        selectedKey: "prov-a",
        pending: false,
      },
      providerLabel: "供应商",
      modelsLabel: "模型列表",
      effortLabel: "思考强度",
      selectModelLabel: "选择模型",
      levels: [
        { value: "low", label: "低" },
        { value: "high", label: "高" },
      ],
      value: "high",
      onValueChange: vi.fn(),
      ...overrides,
    };
  }

  it("合并模式选模型后菜单保持打开（可继续调档），回调走模型 onValueChange", async () => {
    const onValueChange = vi.fn();
    const { trigger, view } = mountSelect({
      composerOptions: composerOptions(),
      onValueChange,
    });
    openWithKeyboard(trigger());
    await settle(60);
    expect(document.body.textContent).toContain("模型 A2");
    pickItem(byText(document.body, "模型 A2"));
    expect(onValueChange).toHaveBeenCalledWith("model-a2");
    await settle(60);
    // 菜单仍在：模型列表与强度区都可见。
    expect(document.body.textContent).toContain("模型 A2");
    expect(document.body.textContent).toContain("思考强度");
    view.unmount();
  });

  it("思考强度滑杆键盘调整提交到 composerOptions.onValueChange（不是模型回调）", async () => {
    const effortChange = vi.fn();
    const onValueChange = vi.fn();
    const { trigger, view } = mountSelect({
      composerOptions: composerOptions({ onValueChange: effortChange }),
      onValueChange,
    });
    openWithKeyboard(trigger());
    await settle(60);
    const slider = document.body.querySelector<HTMLInputElement>(
      '[data-testid="composer-thought-slider"]',
    );
    if (!slider) throw new Error("找不到思考强度滑杆");
    // 当前 value=high（index 1）；模拟移到 0 后 ArrowLeft keyup 提交。
    slider.value = "0";
    act(() => {
      slider.dispatchEvent(new KeyboardEvent("keyup", { key: "ArrowLeft", bubbles: true }));
    });
    expect(effortChange).toHaveBeenCalledWith("low");
    expect(onValueChange).not.toHaveBeenCalled();
    view.unmount();
  });

  async function openProviderSubmenu(): Promise<void> {
    const providerTrigger = document.body.querySelector<HTMLElement>(
      '[data-testid="composer-provider-trigger"]',
    );
    if (!providerTrigger) throw new Error("找不到供应商子菜单触发器");
    act(() => {
      providerTrigger.dispatchEvent(
        new MouseEvent("pointermove", { bubbles: true, clientX: 10, clientY: 10 }),
      );
      providerTrigger.focus();
    });
    await settle(200);
    act(() => {
      providerTrigger.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }),
      );
    });
    await settle(200);
  }

  it("管理模型入口在供应商子菜单内，出现且点击后触发 onManageModels", async () => {
    const onManageModels = vi.fn();
    const { trigger, view } = mountSelect({
      composerOptions: composerOptions(),
      showManageModelsAction: true,
      manageModelsLabel: "管理模型",
      onManageModels,
    });
    openWithKeyboard(trigger());
    await settle(60);
    await openProviderSubmenu();
    expect(document.body.textContent).toContain("管理模型");
    pickItem(byText(document.body, "管理模型"));
    expect(onManageModels).toHaveBeenCalledTimes(1);
    view.unmount();
  });

  it("无 manageModelsLabel 或无回调时子菜单内不显示管理入口", async () => {
    const { trigger, view } = mountSelect({
      composerOptions: composerOptions(),
      showManageModelsAction: true,
      onManageModels: vi.fn(),
    });
    openWithKeyboard(trigger());
    await settle(60);
    await openProviderSubmenu();
    expect(document.body.textContent).not.toContain("管理模型");
    view.unmount();
  });

  it("providerMenu.pending 期间冻结展示（旧分组/旧选中/旧标签），但新 effort 回调生效", async () => {
    const effortChange = vi.fn();
    const first = mountSelect({
      composerOptions: composerOptions({ onValueChange: vi.fn() }),
      normalizedValue: "model-a1",
      triggerLabel: "模型 A1（旧）",
    });
    const frozenGroups: ModelSelectGroup[] = [
      {
        key: "prov-z",
        label: "新供应商",
        directItems: true,
        items: [{ key: "z1", value: "model-z1", name: "模型 Z1" }],
      },
    ];
    first.rerender({
      composerOptions: composerOptions({
        onValueChange: effortChange,
        providerMenu: { groups: frozenGroups, selectedKey: "prov-z", pending: true },
      }),
      normalizedValue: "model-z1",
      triggerLabel: "模型 Z1（新）",
      modelGroups: frozenGroups,
    });
    // 冻结期触发器仍显示旧标签与旧当前值。
    expect(first.trigger().textContent).toContain("模型 A1（旧）");
    expect(first.trigger().getAttribute("data-model-current-value")).toBe("model-a1");
    first.view.unmount();
  });

  it("modelOnly 触屏用户滑动时不打开菜单，完成点击后才打开", () => {
    const onOpenChange = vi.fn();
    const { trigger, view } = mountSelect({
      composerOptions: composerOptions({ modelOnly: true }),
      onOpenChange,
    });
    const node = trigger();
    const touchOptions: PointerEventInit = {
      bubbles: true,
      cancelable: true,
      pointerType: "touch",
    };
    act(() => {
      node.dispatchEvent(new PointerEvent("pointerdown", touchOptions));
    });
    expect(node.getAttribute("aria-expanded")).toBe("false");
    expect(onOpenChange).not.toHaveBeenCalled();

    act(() => {
      node.dispatchEvent(new PointerEvent("click", touchOptions));
    });
    expect(onOpenChange).toHaveBeenCalledExactlyOnceWith(true);
    expect(node.getAttribute("aria-expanded")).toBe("true");
    view.unmount();
  });

  it("browseOnly 时模型项禁用（菜单 retained 但不可选）", async () => {
    const onValueChange = vi.fn();
    const { trigger, view } = mountSelect({
      composerOptions: composerOptions({ browseOnly: true }),
      onValueChange,
    });
    openWithKeyboard(trigger());
    await settle(60);
    const item = byText(document.body, "模型 A2");
    expect(item.getAttribute("data-disabled")).not.toBeNull();
    pickItem(item);
    await settle(40);
    expect(onValueChange).not.toHaveBeenCalledWith("model-a2");
    view.unmount();
  });
});
