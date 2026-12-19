// @vitest-environment jsdom
import { act, type ComponentProps, type ComponentType, type ReactNode } from "react";
import type { IPlatformService } from "@zcode/shared";
import { ZCodeIntlProvider } from "../../../packages/ui/src/i18n/IntlProvider.js";
import { PlatformProvider } from "../../../packages/ui/src/hooks/usePlatform.js";
import { TooltipProvider } from "../../../packages/ui/src/components/ui/tooltip.js";
import { DEFAULT_CODE_PREVIEW_SETTINGS } from "../../../packages/ui/src/lib/codePreviewSettings.js";
import { ToolCallBlock } from "../../../packages/ui/src/ToolCallBlocks.js";
import type { TaskChatToolCall } from "../../../packages/ui/src/lib/taskChatMessageTypes.js";
import type { TaskChatToolCallTreeNode } from "../../../packages/ui/src/lib/toolCallTree.js";
import { render } from "../support/render.js";
import { buildToolDisplayModel } from "../../../packages/ui/src/lib/toolDisplay.js";
import { getToolCallErrorText } from "../../../packages/ui/src/lib/toolError.js";
import {
  readRawToolCallFileSummaries,
  type ToolCallBlockRenderContext,
} from "../../../packages/ui/src/ToolCallBlocks/shared.js";

let domInstalled = false;
/** jsdom 缺失的布局/媒体 API；只补无副作用的确定性替身，不改变被测组件逻辑。 */
export function installDomStubs(): void {
  if (domInstalled) return;
  domInstalled = true;
  const g = globalThis as unknown as Record<string, unknown>;
  if (typeof g.ResizeObserver === "undefined") {
    g.ResizeObserver = class {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    };
  }
  if (typeof window !== "undefined" && typeof window.matchMedia !== "function") {
    window.matchMedia = (query: string) =>
      ({
        matches: false,
        media: query,
        onchange: null,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
        addListener: () => undefined,
        removeListener: () => undefined,
        dispatchEvent: () => false,
      }) as MediaQueryList;
  }
  if (typeof Element !== "undefined" && typeof Element.prototype.scrollIntoView !== "function") {
    Element.prototype.scrollIntoView = () => undefined;
  }
}

export interface PlatformStub {
  service: IPlatformService;
  clipboard: string[];
  failClipboard: () => void;
  allowClipboard: () => void;
}

export function makePlatform(): PlatformStub {
  const clipboard: string[] = [];
  let shouldFail = false;
  const service: IPlatformService = {
    saveFile: async () => {
      throw new Error("Unexpected save request");
    },
    downloadPublishedFile: async () => {
      throw new Error("Unexpected download request");
    },
    writeClipboardText: async (value: string) => {
      if (shouldFail) throw new Error("clipboard denied");
      clipboard.push(value);
    },
    changeInterfaceZoom: () => undefined,
    openExternal: () => {
      throw new Error("Unexpected browser navigation");
    },
    reportTelemetryEvent: async () => undefined,
    reportArmsCustomEvent: async () => undefined,
  };
  return {
    service,
    clipboard,
    failClipboard: () => {
      shouldFail = true;
    },
    allowClipboard: () => {
      shouldFail = false;
    },
  };
}

export function wrap(node: ReactNode, platform?: IPlatformService): ReactNode {
  installDomStubs();
  return (
    <ZCodeIntlProvider>
      <PlatformProvider platform={platform ?? makePlatform().service}>
        <TooltipProvider>{node}</TooltipProvider>
      </PlatformProvider>
    </ZCodeIntlProvider>
  );
}

let seq = 0;
export function makeToolCall(patch: Partial<TaskChatToolCall> = {}): TaskChatToolCall {
  return {
    toolId: `tool-${++seq}`,
    kind: "",
    status: "completed",
    input: undefined,
    ...patch,
  };
}

export function makeNode(
  patch: Partial<TaskChatToolCall> = {},
  childToolCalls: TaskChatToolCallTreeNode[] = [],
): TaskChatToolCallTreeNode {
  return { toolCall: makeToolCall(patch), childToolCalls };
}

type ToolRenderProps = Partial<Omit<ComponentProps<typeof ToolCallBlock>, "toolCallNode">> & {
  platform?: IPlatformService;
};

/** 经真实 ToolCallBlock（身份分流 + renderContext 装配）渲染一棵工具树。 */
export function renderToolNode(node: TaskChatToolCallTreeNode, props: ToolRenderProps = {}) {
  const { platform = makePlatform().service, ...blockProps } = props;
  function view(
    toolCallNode: TaskChatToolCallTreeNode,
    overrides: Omit<ToolRenderProps, "platform"> = {},
  ) {
    return wrap(
      <ToolCallBlock
        toolCallNode={toolCallNode}
        workspacePath="/workspace"
        theme="light"
        disableSummaryContentAnimation
        codePreviewSettings={DEFAULT_CODE_PREVIEW_SETTINGS}
        {...blockProps}
        {...overrides}
      />,
      platform,
    );
  }
  const { container, rerender, unmount } = render(view(node));
  return {
    container,
    unmount,
    update: (next: TaskChatToolCallTreeNode, overrides?: Omit<ToolRenderProps, "platform">) =>
      rerender(view(next, overrides)),
  };
}

export async function click(element: Element): Promise<void> {
  await act(async () => {
    element.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  });
}

export async function dispatch(el: Element, event: Event): Promise<void> {
  await act(async () => {
    el.dispatchEvent(event);
  });
}

export function textOf(container: HTMLElement): string {
  return container.textContent ?? "";
}

export function toggleButton(container: HTMLElement, expanded = false): HTMLElement {
  const label = expanded ? "收起工具详情" : "展开工具详情";
  // 摘要行触发器是 div[role=button]（内部含文件芯片按钮，不能用整行 button 包裹）。
  const found = [...container.querySelectorAll("[aria-label]")].find(
    (b) => b.getAttribute("aria-label") === label,
  );
  if (!found) {
    throw new Error(
      `toggle ${label} not found; triggers: ${[...container.querySelectorAll("[aria-label]")].map((b) => b.getAttribute("aria-label")).join("|")}`,
    );
  }
  return found as HTMLElement;
}

export function buttonByLabel(container: HTMLElement, label: string): HTMLButtonElement {
  const found = [...container.querySelectorAll("button")].find(
    (b) => b.getAttribute("aria-label") === label || b.textContent?.trim() === label,
  );
  if (!found) throw new Error(`button not found: ${label}`);
  return found;
}

export function buttonsByLabel(container: HTMLElement, label: string): HTMLButtonElement[] {
  return [...container.querySelectorAll("button")].filter(
    (b) => b.getAttribute("aria-label") === label || b.textContent?.trim() === label,
  );
}

/**
 * 直连单个 renderer 时的手工 context：只填 renderer 真正读取的字段，
 * 其余经 ToolCallBlock 的路径已在 renderToolNode 用例覆盖。
 */
export function directContext(
  toolCall: TaskChatToolCall,
  patch: Partial<ToolCallBlockRenderContext> = {},
  workspacePath = "/workspace",
): ToolCallBlockRenderContext {
  const isRunning = toolCall.status === "in_progress" || toolCall.status === "pending";
  return {
    nestedToolRenderer: ToolCallBlock,
    toolCallNode: { toolCall, childToolCalls: [] },
    workspacePath,
    displayModel: buildToolDisplayModel(toolCall, workspacePath),
    viewerSource: null,
    rawFileSummaries: readRawToolCallFileSummaries(toolCall.raw, {
      toolName: toolCall.toolName,
      kind: toolCall.kind,
      title: toolCall.title,
      input: toolCall.input,
      output: toolCall.output,
      raw: toolCall.raw,
    }),
    isRunning,
    statusLabel: "完成",
    errorText: getToolCallErrorText(toolCall),
    childToolList: null,
    ...patch,
  };
}

export function renderDirect(
  Renderer: ComponentType<ToolCallBlockRenderContext>,
  toolCallPatch: Partial<TaskChatToolCall>,
  contextPatch: Partial<ToolCallBlockRenderContext> = {},
  platform?: IPlatformService,
) {
  const toolCall = makeToolCall(toolCallPatch);
  const context = directContext(toolCall, contextPatch);
  const node = <Renderer {...context} />;
  return { ...render(wrap(node, platform)), toolCall, context };
}

/** 展开 ToolLayout 详情（Radix Collapsible 触发器）。 */
export async function expand(container: HTMLElement): Promise<void> {
  await click(toggleButton(container));
}
