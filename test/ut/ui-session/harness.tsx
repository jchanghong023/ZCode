import { act, useEffect, useMemo, useRef, type ReactNode } from "react";
import { ZCodeIntlProvider } from "../../../packages/ui/src/i18n/IntlProvider.js";
import { ServiceProvider } from "../../../packages/ui/src/hooks/useServices.js";
import { PlatformProvider } from "../../../packages/ui/src/hooks/usePlatform.js";
import { TooltipProvider } from "../../../packages/ui/src/components/ui/tooltip.js";
import { V4ConversationContext } from "../../../packages/ui/src/v4/V4ConversationContext.js";
import { SessionDataLayer } from "../../../packages/ui/src/v4/sessionDataLayer.js";
import type { FakeTransport } from "./fakeTransport.js";

/** 真实计时等待（keep-warm/超时窗），不用假计时以免冻结 store 的内部定时器。 */
export function delay(ms: number): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>();
  setTimeout(resolve, ms);
  return promise;
}

/**
 * 条件等待：轮询直到就绪条件成立（替代固定时长的等待）。
 * 条件由测试按可见状态/DOM 给出；超时以明确标签失败，不静默通过。
 */
export async function until(condition: () => boolean, label: string): Promise<void> {
  for (let i = 0; i < 300; i += 1) {
    if (condition()) return;
    await act(async () => {
      await delay(10);
    });
  }
  throw new Error(`等待超时：${label}`);
}

/** 在 act 内推进微任务与 0ms 定时器，让异步订阅/懒加载在受控边界内落定。 */
export async function flushAsync(rounds = 6): Promise<void> {
  for (let i = 0; i < rounds; i += 1) {
    await act(async () => {
      await delay(0);
    });
  }
}

/** 允许测试按需替换的 agent 读取面；缺省返回空名册/空行窗，不执行任何 Agent。 */
export interface FakeAgentService {
  listConversationSubagentsV4: (target: unknown) => Promise<never[]>;
  conversationSubagentRowsRangeV4: (params: unknown) => Promise<unknown>;
  [key: string]: unknown;
}

export function makeFakeAgent(over: Partial<FakeAgentService> = {}): FakeAgentService {
  return {
    listConversationSubagentsV4: async () => [],
    conversationSubagentRowsRangeV4: async () => null,
    ...over,
  };
}

export function makeFakeServices(options: { agent?: FakeAgentService } = {}) {
  const agent = options.agent ?? makeFakeAgent();
  const settings = { value: null as unknown };
  const services = {
    zcodeAgentService: agent,
    modelSelectionService: {
      // 模型目录读取面：与默认快照 config 对齐的一个 provider/model，避免门禁误判不可用。
      getView: async () => ({
        revision: 1,
        effectiveSelection: {
          providerId: "provider-1",
          modelId: "model-1",
          options: { reasoningLevel: "medium" },
        },
        preferredSelection: { providerId: "provider-1", modelId: "model-1" },
        providers: [
          {
            providerId: "provider-1",
            providerName: "Provider 1",
            config: {},
            models: [
              {
                modelId: "model-1",
                config: {
                  properties: { inputFormat: { supportsImage: false } },
                  optionSpecs: { reasoningLevel: { values: ["low", "medium", "high"] } },
                },
              },
            ],
          },
        ],
      }),
      subscribe: () => () => {},
      onDidChange: () => ({ dispose() {} }),
    },
    settingService: {
      get: async () => settings.value,
      onDidChange: () => ({ dispose() {} }),
      subscribe: () => () => {},
    },
    broadcastService: {
      onMessage: () => ({ dispose() {} }),
      send: () => {},
      broadcast: () => {},
    },
  };
  return services as unknown as Parameters<typeof ServiceProvider>[0]["services"];
}

export interface SessionHarnessProps {
  transport: FakeTransport;
  services?: ReturnType<typeof makeFakeServices>;
  agent?: FakeAgentService;
  /** 平台服务替身；缺省为全 no-op 代理，个别用例可注入 clipboard/reporter 记录面。 */
  platform?: Record<string, unknown>;
  /** 数据层保活窗；缺省拉长以免用例中途退订，退订用例显式传短值。 */
  keepWarmMs?: number;
  children: ReactNode;
}

export function makeFakePlatform(over: Record<string, unknown> = {}) {
  const noop = () => undefined;
  return new Proxy(
    { ...over },
    {
      get(target, prop) {
        if (prop === "then") return undefined;
        if (prop in target) return target[prop as keyof typeof target];
        return noop;
      },
    },
  );
}

/** 真实 SessionDataLayer + Intl + Services 的 SessionPane 宿主（传输由 FakeTransport 受控）。 */
export function SessionHarness({
  transport,
  services,
  agent,
  platform,
  keepWarmMs,
  children,
}: SessionHarnessProps) {
  const layerRef = useRef<SessionDataLayer | null>(null);
  if (!layerRef.current) {
    layerRef.current = new SessionDataLayer({
      transport: transport.asTransport(),
      keepWarmMs: keepWarmMs ?? 60_000,
    });
  }
  const layer = layerRef.current;
  useEffect(() => {
    return () => {
      layer.dispose();
    };
  }, [layer]);
  const value = useMemo(
    () => ({
      layer,
      sendCommand: (envelope: Parameters<FakeTransport["sendCommand"]>[0]) =>
        transport.sendCommand(envelope),
      attachmentPut: (params: never) => transport.attachmentPut(params),
      attachmentRead: (params: never) => transport.attachmentRead(params),
      attachmentReadRange: (params: never) => transport.attachmentReadRange(params),
      onConnectionReplaced: undefined,
    }),
    [layer, transport],
  );
  const resolvedServices = services ?? makeFakeServices({ agent });
  return (
    <ZCodeIntlProvider>
      <TooltipProvider>
        <PlatformProvider platform={makeFakePlatform(platform) as never}>
          <ServiceProvider services={resolvedServices}>
            <V4ConversationContext.Provider value={value as never}>
              {children}
            </V4ConversationContext.Provider>
          </ServiceProvider>
        </PlatformProvider>
      </TooltipProvider>
    </ZCodeIntlProvider>
  );
}
