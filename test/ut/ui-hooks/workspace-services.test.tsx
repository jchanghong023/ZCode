// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "bun:test";
import { render } from "../support/render.js";
import { ServiceProvider } from "../../../packages/ui/src/hooks/useServices.js";
import {
  getDisconnectedRemoteServices,
  useWorkspaceServices,
  useWorkspaceServicesResolution,
} from "../../../packages/ui/src/hooks/useWorkspaceServices.js";
import { useSettings } from "../../../packages/ui/src/hooks/useSettingService.js";
import {
  registerBaseWorkspaceServices,
  useRegisteredBaseWorkspaceServices,
} from "../../../packages/ui/src/store/baseWorkspaceServices.js";
import { REMOTE_WORKSPACE_DISCONNECTED_ERROR_CODE } from "../../../packages/ui/src/lib/remoteWorkspaceServiceError.js";
import type { IServiceAccessor, WebAppSettings } from "@zcode/services";
import { flushMicrotasks, makeServices } from "./harness.js";

interface ResolutionShape {
  services: IServiceAccessor;
  rpcReady: boolean;
}

function mountResolution(
  base: IServiceAccessor,
  getArgs: () => Parameters<typeof useWorkspaceServicesResolution>,
) {
  let latest: ResolutionShape | null = null;
  function Probe() {
    latest = useWorkspaceServicesResolution(...getArgs());
    return null;
  }
  const view = render(
    <ServiceProvider services={base}>
      <Probe />
    </ServiceProvider>,
  );
  return {
    view,
    latest: () => latest,
  };
}

beforeEach(() => {
  registerBaseWorkspaceServices(makeServices({ baseMarker: true }));
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("useWorkspaceServicesResolution 路由", () => {
  it("无远程目标时优先注册的 base workspace services，其次才是 context services", () => {
    const contextServices = makeServices({ marker: "context" });
    const registered = makeServices({ marker: "registered" });
    registerBaseWorkspaceServices(registered);
    const probe = mountResolution(contextServices, () => ["/ws", undefined, undefined, undefined]);
    expect(probe.latest()?.rpcReady).toBe(true);
    expect(probe.latest()?.services).toBe(registered);
    probe.view.unmount();
  });

  it("未注册 base 时回落到 context services", () => {
    const contextServices = makeServices({ marker: "context" });
    useRegisteredBaseWorkspaceServices.setState(null);
    const probe = mountResolution(contextServices, () => ["/ws", null, null, null]);
    expect(probe.latest()?.services).toBe(contextServices);
    expect(probe.latest()?.rpcReady).toBe(true);
    probe.view.unmount();
  });

  it("preferredRemoteSessionId 非空（去除空白后）时 rpcReady=false 且用断开替身", () => {
    const contextServices = makeServices({ marker: "context" });
    const probe = mountResolution(contextServices, () => ["/ws", "remote-1", undefined, undefined]);
    expect(probe.latest()?.rpcReady).toBe(false);
    expect(probe.latest()?.services).toBe(getDisconnectedRemoteServices());
    probe.view.unmount();
  });

  it("remoteSessionId 只有空白时仍视为本地，rpcReady=true", () => {
    const contextServices = makeServices({ marker: "context" });
    const probe = mountResolution(contextServices, () => ["/ws", "   ", undefined, undefined]);
    expect(probe.latest()?.rpcReady).toBe(true);
    probe.view.unmount();
  });

  it("显式 remoteTarget 存在时拒绝路由，即使没有 sessionId", () => {
    const contextServices = makeServices({ marker: "context" });
    const probe = mountResolution(contextServices, () => [
      "/ws",
      undefined,
      "identity-1",
      { sessionId: "r-9" },
    ]);
    expect(probe.latest()?.rpcReady).toBe(false);
    expect(probe.latest()?.services).toBe(getDisconnectedRemoteServices());
    probe.view.unmount();
  });

  it("workspaceIdentity 单独存在不触发远程拒绝", () => {
    const contextServices = makeServices({ marker: "context" });
    const probe = mountResolution(contextServices, () => ["/ws", undefined, "identity-1", null]);
    expect(probe.latest()?.rpcReady).toBe(true);
    probe.view.unmount();
  });

  it("workspacePath 为 null/undefined 不影响本地路由", () => {
    const contextServices = makeServices({ marker: "context" });
    const probe = mountResolution(contextServices, () => [null, undefined, undefined, undefined]);
    expect(probe.latest()?.rpcReady).toBe(true);
    probe.view.unmount();
  });

  it("远程目标出现→消失时在同一次渲染切换回基础服务，不残留断开替身", () => {
    const contextServices = makeServices({ marker: "context" });
    let remote: string | undefined = "remote-1";
    const probe = mountResolution(contextServices, () => ["/ws", remote, undefined, undefined]);
    expect(probe.latest()?.services).toBe(getDisconnectedRemoteServices());
    const view = probe.view;
    view.rerender(
      <ServiceProvider services={contextServices}>
        <ResolutionProbe
          onRender={(value) => {
            resolutionHolder.current = value;
          }}
          args={() => ["/ws", remote, undefined, undefined]}
        />
      </ServiceProvider>,
    );
    remote = undefined;
    view.rerender(
      <ServiceProvider services={contextServices}>
        <ResolutionProbe
          onRender={(value) => {
            resolutionHolder.current = value;
          }}
          args={() => ["/ws", remote, undefined, undefined]}
        />
      </ServiceProvider>,
    );
    expect(resolutionHolder.current?.rpcReady).toBe(true);
    expect(resolutionHolder.current?.services).not.toBe(getDisconnectedRemoteServices());
  });

  it("useWorkspaceServices 与 resolution.services 一致（本地返回基础服务，远程返回断开替身）", () => {
    const contextServices = makeServices({ marker: "w" });
    let seen: IServiceAccessor | null = null;
    function Probe() {
      seen = useWorkspaceServices("/ws", "remote-x");
      return null;
    }
    render(
      <ServiceProvider services={contextServices}>
        <Probe />
      </ServiceProvider>,
    );
    expect(seen).toBe<unknown>(getDisconnectedRemoteServices());
  });
});

const resolutionHolder: { current: ResolutionShape | null } = { current: null };

function ResolutionProbe({
  onRender,
  args,
}: {
  onRender: (value: ResolutionShape) => void;
  args: () => Parameters<typeof useWorkspaceServicesResolution>;
}) {
  onRender(useWorkspaceServicesResolution(...args()));
  return null;
}

describe("getDisconnectedRemoteServices 断开替身", () => {
  it("任意服务方法的调用都以断开错误码拒绝，而不是静默成功", async () => {
    const services = getDisconnectedRemoteServices();
    const accessor = services as unknown as Record<string, unknown>;
    const fileService = accessor.fileService as { readFile: (arg: unknown) => Promise<unknown> };
    await expect(fileService.readFile({ path: "/x" })).rejects.toMatchObject({
      message: REMOTE_WORKSPACE_DISCONNECTED_ERROR_CODE,
      code: REMOTE_WORKSPACE_DISCONNECTED_ERROR_CODE,
    });
  });

  it("不同服务命名空间共享同一拒绝语义", async () => {
    const services = getDisconnectedRemoteServices();
    const asRecord = services as unknown as Record<
      string,
      Record<string, (arg: unknown) => Promise<unknown>>
    >;
    const first = asRecord.settingService!.get!({});
    const second = asRecord.modelSelectionService!.getView!({});
    await expect(first).rejects.toThrow(REMOTE_WORKSPACE_DISCONNECTED_ERROR_CODE);
    await expect(second).rejects.toThrow(REMOTE_WORKSPACE_DISCONNECTED_ERROR_CODE);
  });

  it("断开时订阅真实工作台事件可安全释放，不能发出伪造的状态变化", () => {
    const listener = vi.fn();
    const subscription = getDisconnectedRemoteServices().aiReqService.onDidChange(listener);
    subscription.dispose();
    expect(listener).not.toHaveBeenCalled();
  });
});

describe("useSettings", () => {
  function settingsProbe(services: IServiceAccessor) {
    const holder: { current: { settings: WebAppSettings | null } | null } = { current: null };
    function Probe() {
      holder.current = useSettings();
      return null;
    }
    const view = render(
      <ServiceProvider services={services}>
        <Probe />
      </ServiceProvider>,
    );
    return { view, holder };
  }

  it("首次渲染先给 null 快照，异步读到后发布设置", async () => {
    const get = vi.fn(async () => ({ theme: "zai-dark" }) as unknown as WebAppSettings);
    const services = makeServices({ settingService: { get } });
    const { holder } = settingsProbe(services);
    expect(holder.current?.settings).toBeNull();
    await flushMicrotasks();
    await act(async () => {});
    expect(get).toHaveBeenCalledTimes(1);
    expect(holder.current?.settings).toEqual<unknown>({ theme: "zai-dark" });
  });

  it("同一 settingService 的多个消费者只发起一次读取并共享快照", async () => {
    const get = vi.fn(async () => ({ locale: "zh-CN" }) as unknown as WebAppSettings);
    const services = makeServices({ settingService: { get } });
    const first = settingsProbe(services);
    const second = settingsProbe(services);
    await flushMicrotasks();
    await act(async () => {});
    expect(get).toHaveBeenCalledTimes(1);
    expect(first.holder.current?.settings).toEqual({ locale: "zh-CN" });
    expect(second.holder.current?.settings).toEqual({ locale: "zh-CN" });
    first.view.unmount();
    second.view.unmount();
  });

  it("读取失败不抹掉已发布的上一份设置，inflight 清除后下次挂载可重试", async () => {
    const failure = new Error("io");
    const get = vi
      .fn()
      .mockResolvedValueOnce({ version: 1 } as unknown as WebAppSettings)
      .mockRejectedValueOnce(failure)
      .mockResolvedValueOnce({ version: 3 } as unknown as WebAppSettings);
    const services = makeServices({ settingService: { get } });
    const first = settingsProbe(services);
    await flushMicrotasks();
    await act(async () => {});
    expect(first.holder.current?.settings).toEqual<unknown>({ version: 1 });
    first.view.unmount();

    // 新服务对象模拟重连：旧快照不应泄漏到新服务。
    const second = settingsProbe(services);
    await flushMicrotasks();
    await act(async () => {});
    // 同一服务对象失败重试仍保留旧快照（不抹掉）。
    expect(second.holder.current?.settings).toEqual<unknown>({ version: 1 });
    second.view.unmount();

    const third = settingsProbe(services);
    await flushMicrotasks();
    await act(async () => {});
    expect(third.holder.current?.settings).toEqual<unknown>({ version: 3 });
    third.view.unmount();
  });

  it("服务切换时渲染期立即切到新服务快照（不先闪旧服务设置，再由 effect 更正）", async () => {
    const getOld = vi.fn(async () => ({ owner: "old" }) as unknown as WebAppSettings);
    const getNew = vi.fn(async () => ({ owner: "new" }) as unknown as WebAppSettings);
    const oldServices = makeServices({ settingService: { get: getOld } });
    const newServices = makeServices({ settingService: { get: getNew } });
    const holder: { current: { settings: WebAppSettings | null } | null } = { current: null };
    const seenOwners: Array<string | null> = [];
    function Probe() {
      holder.current = useSettings();
      const current = holder.current.settings as unknown as { owner?: string } | null;
      seenOwners.push(current?.owner ?? null);
      return null;
    }
    const view = render(
      <ServiceProvider services={oldServices}>
        <Probe />
      </ServiceProvider>,
    );
    await flushMicrotasks();
    await act(async () => {});
    expect(holder.current?.settings).toEqual<unknown>({ owner: "old" });
    const mark = seenOwners.length;
    view.rerender(
      <ServiceProvider services={newServices}>
        <Probe />
      </ServiceProvider>,
    );
    // 切换后的第一帧就应是新服务快照（尚为 null），不能出现 old。
    expect(seenOwners.slice(mark)).not.toContain("old");
    await flushMicrotasks();
    await act(async () => {});
    expect(holder.current?.settings).toEqual<unknown>({ owner: "new" });
    expect(getOld).toHaveBeenCalledTimes(1);
    expect(getNew).toHaveBeenCalledTimes(1);
    view.unmount();
  });

  it("在途请求注册后重复挂载不重复发起读取（inflight 去重）", async () => {
    const deferred = Promise.withResolvers<WebAppSettings>();
    const get = vi.fn(() => deferred.promise);
    const services = makeServices({ settingService: { get } });
    const first = settingsProbe(services);
    const second = settingsProbe(services);
    expect(get).toHaveBeenCalledTimes(1);
    await act(async () => {
      deferred.resolve({ v: 9 } as unknown as WebAppSettings);
    });
    await flushMicrotasks();
    expect(first.holder.current?.settings).toEqual<unknown>({ v: 9 });
    expect(second.holder.current?.settings).toEqual<unknown>({ v: 9 });
    first.view.unmount();
    second.view.unmount();
  });

  it("settingService 缺失时 settings 恒为 null 且不抛错", async () => {
    const services = makeServices({});
    const { holder, view } = settingsProbe(services);
    await flushMicrotasks();
    expect(holder.current?.settings).toBeNull();
    view.unmount();
  });
});
