// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "bun:test";
import type { IPlatformService } from "../../../packages/shared/src/platform.js";
import {
  ChatErrorBanner,
  isModelNotInRegistryError,
  resolveChatErrorBannerDisplayMessage,
  shouldSuppressChatErrorBanner,
} from "../../../packages/ui/src/ChatErrorBanner.js";
import { PlatformProvider } from "../../../packages/ui/src/hooks/usePlatform.js";
import {
  ZCodeIntlProvider,
  useZCodeIntl,
  type IntlInstance,
} from "../../../packages/ui/src/i18n/IntlProvider.js";
import type { ZCodeUiError } from "../../../packages/ui/src/lib/zcodeUiError.js";
import { render } from "../support/render.js";

function errorOf(patch: Partial<ZCodeUiError>): ZCodeUiError {
  return { code: "UNKNOWN", message: "something failed", ...patch };
}

function captureIntl(): IntlInstance {
  let captured: IntlInstance | undefined;
  function Probe() {
    captured = useZCodeIntl().intl;
    return null;
  }
  const view = render(
    <ZCodeIntlProvider>
      <Probe />
    </ZCodeIntlProvider>,
  );
  view.unmount();
  if (!captured) throw new Error("intl 未捕获");
  return captured;
}

function makePlatform(
  writeClipboardText: IPlatformService["writeClipboardText"],
): IPlatformService {
  const platform = {
    saveFile: vi.fn(async () => ({ status: "saved" })),
    downloadPublishedFile: vi.fn(async () => {}),
    writeClipboardText,
    changeInterfaceZoom: vi.fn(),
    openExternal: vi.fn(),
    reportTelemetryEvent: vi.fn(async () => {}),
    reportArmsCustomEvent: vi.fn(async () => {}),
  };
  return platform as unknown as IPlatformService;
}

function click(el: Element | null | undefined): void {
  if (!el) throw new Error("点击目标不存在");
  act(() => {
    (el as HTMLElement).click();
  });
}

async function flush(): Promise<void> {
  // 纯微任务即可：等复制的异步回调跑完；不用 act(async)，Radix 对话框的定时器会让它排不空。
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

function mountBanner(
  error: ZCodeUiError,
  options: {
    onDismiss?: () => void;
    onOpenModelSettings?: () => void;
    modelConfigTarget?: "local" | "remote";
    writeClipboardText?: IPlatformService["writeClipboardText"];
  } = {},
) {
  const writeClipboardText = options.writeClipboardText ?? vi.fn(async () => {});
  const view = render(
    <ZCodeIntlProvider>
      <PlatformProvider platform={makePlatform(writeClipboardText)}>
        <ChatErrorBanner
          error={error}
          onDismiss={options.onDismiss}
          onOpenModelSettings={options.onOpenModelSettings}
          modelConfigTarget={options.modelConfigTarget}
        />
      </PlatformProvider>
    </ZCodeIntlProvider>,
  );
  return { view, writeClipboardText };
}

function buttonByLabel(containerRoot: ParentNode, label: string): HTMLButtonElement {
  const found = [...containerRoot.querySelectorAll<HTMLButtonElement>("button")].find(
    (b) => b.getAttribute("aria-label") === label || b.textContent?.includes(label),
  );
  if (!found) throw new Error(`按钮不存在: ${label}`);
  return found;
}

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("isModelNotInRegistryError 与 shouldSuppressChatErrorBanner", () => {
  it("只有 provider_not_found / model_not_found 算模型不在注册表", () => {
    expect(isModelNotInRegistryError({ code: "provider_not_found" })).toBe(true);
    expect(isModelNotInRegistryError({ code: "model_not_found" })).toBe(true);
    expect(isModelNotInRegistryError({ code: "UNKNOWN" })).toBe(false);
    expect(isModelNotInRegistryError({ code: "" })).toBe(false);
  });

  it("只抑制历史恢复残留的模型不可用提示，当前报错仍要展示", () => {
    expect(
      shouldSuppressChatErrorBanner({
        code: "ZCODE_RUNTIME_MODEL_UNAVAILABLE",
        message: "历史任务使用的模型已不可用（task-9）",
      }),
    ).toBe(true);
    expect(
      shouldSuppressChatErrorBanner({
        code: "ZCODE_RUNTIME_MODEL_UNAVAILABLE",
        message: "The model used by this historical task is no longer available",
      }),
    ).toBe(true);
    expect(
      shouldSuppressChatErrorBanner({
        code: "ZCODE_RUNTIME_MODEL_UNAVAILABLE",
        message: "当前模型被管理员下架",
      }),
    ).toBe(false);
    expect(
      shouldSuppressChatErrorBanner({
        code: "OTHER",
        message: "历史任务使用的模型已不可用",
      }),
    ).toBe(false);
  });
});

describe("resolveChatErrorBannerDisplayMessage", () => {
  it("缺模型按 code 分本地/远程措辞", () => {
    const intl = captureIntl();
    const missing = errorOf({ code: "model_config_missing", message: "Model config is missing" });
    expect(resolveChatErrorBannerDisplayMessage(missing, intl)).toBe(
      "当前没有可用模型。请开通编程套餐或配置自定义模型。",
    );
    expect(resolveChatErrorBannerDisplayMessage(missing, intl, "remote")).toBe(
      "此远程设备尚无可用模型，请先在本机配置模型，保存后会自动同步到远程设备",
    );
    // 只有可读文案撞上、没有结构化 code 时不算缺模型
    const messageOnly = errorOf({ code: "UNKNOWN", message: "Model config is missing" });
    expect(resolveChatErrorBannerDisplayMessage(messageOnly, intl)).toBe(
      "操作未完成，请稍后重试。",
    );
  });

  it("Claude 未知命令按稳定 code 重新本地化，解析不了就回退通用失败", () => {
    const intl = captureIntl();
    expect(
      resolveChatErrorBannerDisplayMessage(
        errorOf({
          code: "CLAUDE_UNKNOWN_COMMAND",
          message: "Claude Code 未知命令 /deploy（参数：--env prod）。",
        }),
        intl,
      ),
    ).toBe(
      "Claude Code 未知命令 /deploy（参数：--env prod）。请确认命令名称，或切换到支持该命令的 Agent/技能后重试。",
    );
    expect(
      resolveChatErrorBannerDisplayMessage(
        errorOf({ code: "CLAUDE_UNKNOWN_COMMAND", message: "Claude Code 未知命令 /deploy。" }),
        intl,
      ),
    ).toBe("Claude Code 未知命令 /deploy。请确认命令名称，或切换到支持该命令的 Agent/技能后重试。");
    expect(
      resolveChatErrorBannerDisplayMessage(
        errorOf({ code: "CLAUDE_UNKNOWN_COMMAND", message: "无法解析的文案" }),
        intl,
      ),
    ).toBe("操作未完成，请稍后重试。");
  });

  it("服务商业务码、离峰票据与空结果分别走各自的用户文案", () => {
    const intl = captureIntl();
    expect(resolveChatErrorBannerDisplayMessage(errorOf({ code: "1005" }), intl)).toBe(
      "今日免费计划额度已用完。请切换到 Coding Plan 订阅、更换模型，或等待额度恢复。",
    );
    expect(
      resolveChatErrorBannerDisplayMessage(
        errorOf({
          code: "UNKNOWN",
          message:
            "Model returned no text, no tool calls, and no usage before completing the turn.",
        }),
        intl,
      ),
    ).toBe("模型未返回任何内容。");
    expect(
      resolveChatErrorBannerDisplayMessage(
        errorOf({
          code: "provider_not_found",
          message: "Provider Registry 中不存在 Provider: account:x",
        }),
        intl,
      ),
    ).toBe("当前使用的模型已不可用，请从当前模型列表中选择一个可用模型后继续。");
    expect(
      resolveChatErrorBannerDisplayMessage(
        errorOf({ code: "TASK_OWNED_BY_OTHER_HOST", message: "raw internal message" }),
        intl,
      ),
    ).toBe("该任务正在另一个已连接视图中运行。");
  });

  it("已知公开码展示公开文案，未知的内部异常与堆栈不外泄", () => {
    const intl = captureIntl();
    expect(
      resolveChatErrorBannerDisplayMessage(
        errorOf({ code: "SEND_FAILED", message: "wrapped" }),
        intl,
      ),
    ).toBe("发送失败，请稍后重试。");
    expect(
      resolveChatErrorBannerDisplayMessage(
        errorOf({
          code: "SOME_INTERNAL",
          message: "Error: boom at /secret/path.ts:1:1\n    at foo",
        }),
        intl,
      ),
    ).toBe("操作未完成，请稍后重试。");
  });
});

describe("ChatErrorBanner 组件", () => {
  it("展示本地化摘要与 error code，不展示原始内部文案", () => {
    const { view } = mountBanner(
      errorOf({
        code: "1005",
        message: "HTTP 200 business code 1005 raw-secret",
        traceId: "trace-1",
      }),
    );
    expect(view.container.textContent).toContain("今日免费计划额度已用完");
    expect(view.container.textContent).not.toContain("business code 1005 raw-secret");
  });

  it("历史残留的模型不可用错误整条不渲染", () => {
    const { view } = mountBanner(
      errorOf({
        code: "ZCODE_RUNTIME_MODEL_UNAVAILABLE",
        message: "历史任务使用的模型已不可用",
      }),
    );
    expect(view.container.textContent).toBe("");
  });

  it("缺模型时给配置入口且不给复制与详情，点配置回调打开模型设置", () => {
    const onOpenModelSettings = vi.fn();
    const { view } = mountBanner(
      errorOf({
        code: "MODEL_CONFIG_MISSING",
        message: "Model config is missing",
        detail: "会话暂不可用，请重新连接。",
      }),
      { onOpenModelSettings },
    );
    expect(view.container.textContent).toContain("当前没有可用模型");
    expect(view.container.textContent).not.toContain("展开详情");
    expect(
      [...view.container.querySelectorAll("button")].some(
        (b) => b.getAttribute("aria-label") === "复制",
      ),
    ).toBe(false);
    click(buttonByLabel(view.container, "配置"));
    expect(onOpenModelSettings).toHaveBeenCalledTimes(1);
  });

  it("远程缺模型展示远程措辞", () => {
    const { view } = mountBanner(errorOf({ code: "model_config_missing" }), {
      modelConfigTarget: "remote",
    });
    expect(view.container.textContent).toContain("此远程设备尚无可用模型");
    expect(view.container.textContent).not.toContain("当前没有可用模型");
  });

  it("复制包含摘要、合法 TraceID 与详情，成功后用户能得到已复制反馈的载荷", async () => {
    const writeClipboardText = vi.fn(async (_text: string) => {});
    const { view } = mountBanner(
      errorOf({
        code: "SEND_FAILED",
        message: "wrapped failure",
        detail: "会话暂不可用，请重新连接。",
        traceId: "trace_ABC-123",
      }),
      { writeClipboardText },
    );
    click(buttonByLabel(view.container, "复制"));
    await flush();
    expect(writeClipboardText).toHaveBeenCalledTimes(1);
    const copied = String(writeClipboardText.mock.calls[0]?.[0]);
    expect(copied).toContain("报错摘要");
    expect(copied).toContain("发送失败，请稍后重试。");
    expect(copied).toContain("TraceID: trace_ABC-123");
    expect(copied).toContain("报错详情");
    expect(copied).toContain("会话暂不可用，请重新连接。");
    expect(copied).not.toContain("wrapped failure");
  });

  it("TraceID 不合规时复制内容不带它", async () => {
    const writeClipboardText = vi.fn(async (_text: string) => {});
    const { view } = mountBanner(
      errorOf({ code: "SEND_FAILED", traceId: "bad trace/with slash" }),
      { writeClipboardText },
    );
    click(buttonByLabel(view.container, "复制"));
    await flush();
    const copied = String(writeClipboardText.mock.calls[0]?.[0]);
    expect(copied).not.toContain("TraceID:");
    expect(copied).not.toContain("bad trace");
  });

  it("复制被拒绝时不抛出，横幅仍在并保留可再次操作", async () => {
    const writeClipboardText = vi.fn(async (_text: string) => {
      throw new Error("Denied");
    });
    const { view } = mountBanner(errorOf({ code: "SEND_FAILED" }), { writeClipboardText });
    click(buttonByLabel(view.container, "复制"));
    await flush();
    expect(writeClipboardText).toHaveBeenCalledTimes(1);
    expect(view.container.textContent).toContain("发送失败");
    click(buttonByLabel(view.container, "复制"));
    await flush();
    expect(writeClipboardText).toHaveBeenCalledTimes(2);
  });

  it("内部堆栈既不提供详情入口，也不会进入用户复制的报错", async () => {
    const writeClipboardText = vi.fn(async (_text: string) => {});
    const { view } = mountBanner(
      errorOf({
        code: "UNKNOWN",
        message: "plain failure",
        detail: "    at secretFn (/private/internal.ts:10:3)\n Caused by: token=abc",
      }),
      { writeClipboardText },
    );
    expect(view.container.textContent).toContain("操作未完成");
    expect(view.container.textContent).not.toContain("secretFn");
    expect(view.container.textContent).not.toContain("token=abc");
    expect(view.container.textContent).not.toContain("展开详情");

    click(buttonByLabel(view.container, "复制"));
    await flush();
    expect(writeClipboardText.mock.lastCall?.[0]).toContain("操作未完成，请稍后重试。");
    expect(writeClipboardText.mock.lastCall?.[0]).not.toContain("/private/internal.ts");
    expect(writeClipboardText.mock.lastCall?.[0]).not.toContain("token=abc");
  });

  it("有可公开详情时展开详情在独立对话框中展示全文", async () => {
    const detail = "会话暂不可用，请重新连接。";
    const { view } = mountBanner(errorOf({ code: "UNKNOWN", message: "x", detail }));
    click(buttonByLabel(view.container, "展开详情"));
    await flush();
    // Radix Dialog 渲染到 portal
    expect(document.body.textContent).toContain(detail);
    expect(document.body.textContent).toContain("操作未完成，请稍后重试。");
    expect(view.container.textContent).toContain("展开详情");
  });

  it("详情与摘要相同或是空细节时不给展开入口", () => {
    const same = mountBanner(errorOf({ code: "SEND_FAILED", detail: "发送失败，请稍后重试。" }));
    expect(same.view.container.textContent).not.toContain("展开详情");
    const empty = mountBanner(errorOf({ code: "SEND_FAILED", detail: "" }));
    expect(empty.view.container.textContent).not.toContain("展开详情");
  });

  it("关闭按钮只在提供了 onDismiss 时出现并回调", () => {
    const onDismiss = vi.fn();
    const withDismiss = mountBanner(errorOf({ code: "SEND_FAILED" }), { onDismiss });
    click(buttonByLabel(withDismiss.view.container, "关闭错误提示"));
    expect(onDismiss).toHaveBeenCalledTimes(1);

    const without = mountBanner(errorOf({ code: "SEND_FAILED" }));
    expect(
      [...without.view.container.querySelectorAll("button")].some(
        (b) => b.getAttribute("aria-label") === "关闭错误提示",
      ),
    ).toBe(false);
  });

  it("hook 阻断错误使用锚点图标而不是信息图标", () => {
    const hooked = mountBanner(errorOf({ code: "fault.runtime.hookBlocked", message: "blocked" }));
    expect(
      hooked.view.container.querySelector('[data-testid="chat-error-hook-icon"]'),
    ).not.toBeNull();
    const plain = mountBanner(errorOf({ code: "SEND_FAILED" }));
    expect(plain.view.container.querySelector('[data-testid="chat-error-hook-icon"]')).toBeNull();
  });
});
