// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "bun:test";
import { render } from "../support/render.js";
import { ServiceProvider } from "../../../packages/ui/src/hooks/useServices.js";
import { useSkills, type UseSkillsOptions } from "../../../packages/ui/src/hooks/useSkills.js";
import {
  useModelSelectionServiceView,
  useModelSelectionView,
  type ModelSelectionRead,
} from "../../../packages/ui/src/hooks/useModelSelectionView.js";
import { artifactViewsFromSummaries } from "../../../packages/ui/src/hooks/useWorkflowRunArtifacts.js";
import { registerBaseWorkspaceServices } from "../../../packages/ui/src/store/baseWorkspaceServices.js";
import type { IServiceAccessor, WebModelSelectionView } from "@zcode/services";
import type { WorkflowRunArtifactSummary } from "@zcode/shared/zcode-protocol-v4";
import { flushMicrotasks, makeServices } from "./harness.js";

function deferred<T>() {
  return Promise.withResolvers<T>();
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("useSkills", () => {
  interface SkillsShape {
    skills: Array<{ name: string }>;
    loading: boolean;
    error: string | null;
  }

  function mountSkills(services: IServiceAccessor, options: UseSkillsOptions) {
    const holder: { current: SkillsShape | null } = { current: null };
    function Probe({ opts }: { opts: UseSkillsOptions }) {
      holder.current = useSkills(opts);
      return null;
    }
    const view = render(
      <ServiceProvider services={services}>
        <Probe opts={options} />
      </ServiceProvider>,
    );
    return {
      view,
      holder,
      rerender: (opts: UseSkillsOptions) =>
        view.rerender(
          <ServiceProvider services={services}>
            <Probe opts={opts} />
          </ServiceProvider>,
        ),
    };
  }

  const baseOptions: UseSkillsOptions = {
    workspacePath: "/ws",
    sessionId: null,
    enabled: true,
  };

  it("enabled 时进入 loading，随后发布 catalog 并带正确参数（无 sessionId 时省略）", async () => {
    const gate = deferred<{ skills: Array<{ name: string }> }>();
    const getSkillReferenceCatalog = vi.fn(() => gate.promise);
    const services = makeServices({ zcodeAgentService: { getSkillReferenceCatalog } });
    const { holder, view } = mountSkills(services, baseOptions);
    expect(getSkillReferenceCatalog).toHaveBeenCalledWith({ workspacePath: "/ws" });
    expect(holder.current?.loading).toBe(true);
    await act(async () => {
      gate.resolve({ skills: [{ name: "alpha" }, { name: "beta" }] });
    });
    await flushMicrotasks();
    expect(holder.current).toEqual({
      skills: [{ name: "alpha" }, { name: "beta" }],
      loading: false,
      error: null,
    });
    view.unmount();
  });

  it("有 sessionId 与 workspaceIdentity 时参数完整透传", async () => {
    const getSkillReferenceCatalog = vi.fn(async () => ({ skills: [] }));
    const services = makeServices({ zcodeAgentService: { getSkillReferenceCatalog } });
    const { view } = mountSkills(services, {
      workspacePath: "/ws",
      workspaceIdentity: "ws-id",
      sessionId: "sess-1",
      enabled: true,
    });
    await flushMicrotasks();
    expect(getSkillReferenceCatalog).toHaveBeenCalledWith({
      workspacePath: "/ws",
      workspaceIdentity: "ws-id",
      sessionId: "sess-1",
    });
    view.unmount();
  });

  it("enabled=false 时不请求且返回空态", async () => {
    const getSkillReferenceCatalog = vi.fn(async () => ({ skills: [{ name: "x" }] }));
    const services = makeServices({ zcodeAgentService: { getSkillReferenceCatalog } });
    const { holder, view } = mountSkills(services, { ...baseOptions, enabled: false });
    await flushMicrotasks();
    expect(getSkillReferenceCatalog).not.toHaveBeenCalled();
    expect(holder.current).toEqual({ skills: [], loading: false, error: null });
    view.unmount();
  });

  it("workspacePath 为空时不请求", async () => {
    const getSkillReferenceCatalog = vi.fn(async () => ({ skills: [] }));
    const services = makeServices({ zcodeAgentService: { getSkillReferenceCatalog } });
    const { holder, view } = mountSkills(services, { ...baseOptions, workspacePath: "" });
    await flushMicrotasks();
    expect(getSkillReferenceCatalog).not.toHaveBeenCalled();
    expect(holder.current?.loading).toBe(false);
    view.unmount();
  });

  it("请求失败发布 error 文案，skills 清空，loading 关闭", async () => {
    const getSkillReferenceCatalog = vi.fn(async () => {
      throw new Error("catalog boom");
    });
    const services = makeServices({ zcodeAgentService: { getSkillReferenceCatalog } });
    const { holder, view } = mountSkills(services, baseOptions);
    await flushMicrotasks();
    await act(async () => {});
    expect(holder.current).toEqual({ skills: [], loading: false, error: "catalog boom" });
    view.unmount();
  });

  it("非 Error 失败用 String(error) 作错误文案", async () => {
    const getSkillReferenceCatalog = vi.fn(async () => {
      // eslint-disable-next-line no-throw-literal
      throw "plain string failure";
    });
    const services = makeServices({ zcodeAgentService: { getSkillReferenceCatalog } });
    const { holder, view } = mountSkills(services, baseOptions);
    await flushMicrotasks();
    await act(async () => {});
    expect(holder.current?.error).toBe("plain string failure");
    view.unmount();
  });

  it("session 切换后旧异步结果不回填到新 scope（渲染期即为空态）", async () => {
    const oldGate = deferred<{ skills: Array<{ name: string }> }>();
    const newGate = deferred<{ skills: Array<{ name: string }> }>();
    const getSkillReferenceCatalog = vi
      .fn()
      .mockReturnValueOnce(oldGate.promise)
      .mockReturnValueOnce(newGate.promise);
    const services = makeServices({ zcodeAgentService: { getSkillReferenceCatalog } });
    const { holder, view, rerender } = mountSkills(services, baseOptions);
    rerender({ ...baseOptions, sessionId: "sess-2" });
    // 切换后旧 scope 结果不可见：skills 已清空，新 scope 进入 loading。
    expect(holder.current?.skills).toEqual([]);
    expect(holder.current?.loading).toBe(true);
    await act(async () => {
      oldGate.resolve({ skills: [{ name: "stale" }] });
    });
    await flushMicrotasks();
    expect(holder.current?.skills).toEqual([]);
    await act(async () => {
      newGate.resolve({ skills: [{ name: "fresh" }] });
    });
    await flushMicrotasks();
    expect(holder.current?.skills).toEqual([{ name: "fresh" }]);
    view.unmount();
  });

  it("workspace 切换（identity 变化）使旧结果失效并重新请求", async () => {
    const getSkillReferenceCatalog = vi
      .fn()
      .mockResolvedValueOnce({ skills: [{ name: "one" }] })
      .mockResolvedValueOnce({ skills: [{ name: "two" }] });
    const services = makeServices({ zcodeAgentService: { getSkillReferenceCatalog } });
    const { holder, view, rerender } = mountSkills(services, {
      ...baseOptions,
      workspaceIdentity: "id-A",
    });
    await flushMicrotasks();
    await act(async () => {});
    expect(holder.current?.skills).toEqual([{ name: "one" }]);
    rerender({ ...baseOptions, workspaceIdentity: "id-B" });
    expect(holder.current?.skills).toEqual([]);
    await flushMicrotasks();
    await act(async () => {});
    expect(holder.current?.skills).toEqual([{ name: "two" }]);
    expect(getSkillReferenceCatalog).toHaveBeenLastCalledWith({
      workspacePath: "/ws",
      workspaceIdentity: "id-B",
    });
    view.unmount();
  });

  it("preferredRemoteSessionId 非空（远程未就绪）时不请求并返回空态", async () => {
    const getSkillReferenceCatalog = vi.fn(async () => ({ skills: [{ name: "x" }] }));
    const services = makeServices({ zcodeAgentService: { getSkillReferenceCatalog } });
    const { holder, view } = mountSkills(services, {
      ...baseOptions,
      preferredRemoteSessionId: "remote-1",
    });
    await flushMicrotasks();
    expect(getSkillReferenceCatalog).not.toHaveBeenCalled();
    expect(holder.current).toEqual({ skills: [], loading: false, error: null });
    view.unmount();
  });

  it("卸载后晚到的结果不更新状态", async () => {
    const gate = deferred<{ skills: Array<{ name: string }> }>();
    const getSkillReferenceCatalog = vi.fn(() => gate.promise);
    const services = makeServices({ zcodeAgentService: { getSkillReferenceCatalog } });
    const { holder, view } = mountSkills(services, baseOptions);
    view.unmount();
    await act(async () => {
      gate.resolve({ skills: [{ name: "late" }] });
    });
    expect(holder.current?.skills).toEqual([]);
  });

  it("enabled 由 false 切 true 后开始请求", async () => {
    const getSkillReferenceCatalog = vi.fn(async () => ({ skills: [{ name: "go" }] }));
    const services = makeServices({ zcodeAgentService: { getSkillReferenceCatalog } });
    const { holder, view, rerender } = mountSkills(services, { ...baseOptions, enabled: false });
    expect(getSkillReferenceCatalog).not.toHaveBeenCalled();
    rerender({ ...baseOptions, enabled: true });
    await flushMicrotasks();
    await act(async () => {});
    expect(getSkillReferenceCatalog).toHaveBeenCalledTimes(1);
    expect(holder.current?.skills).toEqual([{ name: "go" }]);
    view.unmount();
  });
});

function modelView(revision: number, providerId = "p1"): WebModelSelectionView {
  return {
    revision,
    providers: [
      {
        providerId,
        providerName: `Provider ${providerId}`,
        config: {},
        models: [],
      },
    ],
  } as unknown as WebModelSelectionView;
}

describe("useModelSelectionServiceView", () => {
  function mountServiceView(
    service: { getView: (input?: unknown) => Promise<WebModelSelectionView> } | null,
    options: {
      enabled?: boolean;
      reason?: "remote-waiting" | "missing-target";
      input?: unknown;
    } = {},
  ) {
    const holder: { current: ModelSelectionRead | null } = { current: null };
    function Probe({
      svc,
      enabled,
      reason,
      input,
    }: {
      svc: typeof service;
      enabled: boolean;
      reason: "remote-waiting" | "missing-target";
      input?: { selection: unknown };
    }) {
      holder.current = useModelSelectionServiceView(svc as never, enabled, reason, input as never);
      return null;
    }
    const view = render(
      <Probe
        svc={service}
        enabled={options.enabled ?? true}
        reason={options.reason ?? "remote-waiting"}
        input={options.input as { selection: unknown } | undefined}
      />,
    );
    return {
      view,
      holder,
      rerender: (next: {
        svc: typeof service;
        enabled: boolean;
        reason: "remote-waiting" | "missing-target";
        input?: { selection: unknown };
      }) => view.rerender(<Probe {...next} />),
    };
  }

  it("service 为 null 时 unavailable（remote-waiting）且不请求", async () => {
    const { holder, view } = mountServiceView(null);
    expect(holder.current?.state).toEqual({ status: "unavailable", reason: "remote-waiting" });
    view.unmount();
  });

  it("enabled=false 时 unavailable 且 reason 透传（missing-target）", () => {
    const getView = vi.fn(async () => modelView(1));
    const { holder, view } = mountServiceView(
      { getView },
      { enabled: false, reason: "missing-target" },
    );
    expect(holder.current?.state).toEqual({ status: "unavailable", reason: "missing-target" });
    expect(getView).not.toHaveBeenCalled();
    view.unmount();
  });

  it("enabled 时先 loading、成功后 ready 且 view 原样发布", async () => {
    const gate = deferred<WebModelSelectionView>();
    const getView = vi.fn(() => gate.promise);
    const { holder, view } = mountServiceView({ getView });
    expect(holder.current?.state.status).toBe("loading");
    const view1 = modelView(7);
    await act(async () => {
      gate.resolve(view1);
    });
    await flushMicrotasks();
    expect(holder.current?.state).toEqual({ status: "ready", view: view1 });
    view.unmount();
  });

  it("读取失败发布 error（Error 对象），非瞬时错误不重试", async () => {
    vi.useFakeTimers();
    try {
      const failure = new Error("permission denied");
      const getView = vi.fn(async () => {
        throw failure;
      });
      const { holder, view } = mountServiceView({ getView });
      await flushMicrotasks();
      await vi.waitFor(() => {
        expect(holder.current?.state.status).toBe("error");
      });
      const state = holder.current?.state;
      if (state?.status !== "error") throw new Error("期望 error 状态");
      expect(state.error).toBe(failure);
      await act(async () => {
        vi.advanceTimersByTime(5000);
      });
      expect(getView).toHaveBeenCalledTimes(1);
      view.unmount();
    } finally {
      vi.useRealTimers();
    }
  });

  it("瞬时错误（ECONNRESET）500ms 后重试一次，’1500ms 后再重试，最终成功", async () => {
    vi.useFakeTimers();
    try {
      const transient = Object.assign(new Error("reset"), { code: "ECONNRESET" });
      const getView = vi
        .fn()
        .mockRejectedValueOnce(transient)
        .mockRejectedValueOnce(transient)
        .mockResolvedValueOnce(modelView(3));
      const { holder, view } = mountServiceView({ getView });
      await flushMicrotasks();
      await vi.waitFor(() => {
        expect(holder.current?.state.status).toBe("error");
      });
      expect(getView).toHaveBeenCalledTimes(1);
      await act(async () => {
        vi.advanceTimersByTime(500);
      });
      await flushMicrotasks();
      expect(getView).toHaveBeenCalledTimes(2);
      await act(async () => {
        vi.advanceTimersByTime(1500);
      });
      await flushMicrotasks();
      expect(getView).toHaveBeenCalledTimes(3);
      await vi.waitFor(() => {
        expect(holder.current?.state).toEqual({ status: "ready", view: modelView(3) });
      });
      view.unmount();
    } finally {
      vi.useRealTimers();
    }
  });

  it("瞬时错误只重试两次，两次失败后停留在 error 不再重试", async () => {
    vi.useFakeTimers();
    try {
      const transient = Object.assign(new Error("reset"), { code: "ETIMEDOUT" });
      const getView = vi.fn(async () => {
        throw transient;
      });
      const { holder, view } = mountServiceView({ getView });
      await flushMicrotasks();
      await vi.waitFor(() => expect(holder.current?.state.status).toBe("error"));
      await act(async () => {
        vi.advanceTimersByTime(500);
      });
      await flushMicrotasks();
      await act(async () => {
        vi.advanceTimersByTime(1500);
      });
      await flushMicrotasks();
      expect(getView).toHaveBeenCalledTimes(3);
      await act(async () => {
        vi.advanceTimersByTime(10000);
      });
      expect(getView).toHaveBeenCalledTimes(3);
      expect(holder.current?.state.status).toBe("error");
      view.unmount();
    } finally {
      vi.useRealTimers();
    }
  });

  it("ConnectionClosed 断线错误也走瞬时重试（旧实现漏检的形态）", async () => {
    vi.useFakeTimers();
    try {
      const closed = Object.assign(new Error("RPC transport closed"), {
        name: "ConnectionClosed",
      });
      const getView = vi.fn().mockRejectedValueOnce(closed).mockResolvedValueOnce(modelView(5));
      const { holder, view } = mountServiceView({ getView });
      await flushMicrotasks();
      await vi.waitFor(() => expect(holder.current?.state.status).toBe("error"));
      await act(async () => {
        vi.advanceTimersByTime(500);
      });
      await flushMicrotasks();
      await vi.waitFor(() => expect(holder.current?.state.status).toBe("ready"));
      expect(getView).toHaveBeenCalledTimes(2);
      view.unmount();
    } finally {
      vi.useRealTimers();
    }
  });

  it("reload() 重新读取并发布新 view", async () => {
    const getView = vi.fn().mockResolvedValueOnce(modelView(1)).mockResolvedValueOnce(modelView(2));
    const { holder, view } = mountServiceView({ getView });
    await flushMicrotasks();
    await vi.waitFor(() => expect(holder.current?.state.status).toBe("ready"));
    await act(async () => {
      holder.current?.reload();
    });
    await flushMicrotasks();
    await vi.waitFor(() =>
      expect(holder.current?.state).toEqual({ status: "ready", view: modelView(2) }),
    );
    expect(getView).toHaveBeenCalledTimes(2);
    view.unmount();
  });

  it("reload 后失败发布 error，不保留旧 ready 冒充当前结果", async () => {
    const getView = vi
      .fn()
      .mockResolvedValueOnce(modelView(1))
      .mockRejectedValueOnce(new Error("second read failed"));
    const { holder, view } = mountServiceView({ getView });
    await flushMicrotasks();
    await vi.waitFor(() => expect(holder.current?.state.status).toBe("ready"));
    await act(async () => {
      holder.current?.reload();
    });
    await flushMicrotasks();
    await vi.waitFor(() => expect(holder.current?.state.status).toBe("error"));
    view.unmount();
  });

  it("service 切换同帧不暴露旧 Host 的 ready view，目录也不跨 Host 保留", async () => {
    const getOld = vi.fn(async () => modelView(1, "old-provider"));
    const getNew = vi.fn(async () => modelView(9, "new-provider"));
    const { holder, view, rerender } = mountServiceView({ getView: getOld });
    await flushMicrotasks();
    await vi.waitFor(() => expect(holder.current?.state.status).toBe("ready"));
    rerender({
      svc: { getView: getNew },
      enabled: true,
      reason: "remote-waiting",
      input: undefined,
    });
    const state = holder.current?.state;
    expect(state?.status).toBe("loading");
    if (state?.status === "loading") expect(state.catalog).toBeUndefined();
    await flushMicrotasks();
    await vi.waitFor(() => expect(holder.current?.state.status).toBe("ready"));
    view.unmount();
  });

  it("同 Host 只改 input（调档）时保留 catalog 供菜单不闪烁，但状态回到 loading", async () => {
    const gate = deferred<WebModelSelectionView>();
    const getView = vi.fn().mockResolvedValueOnce(modelView(4)).mockReturnValueOnce(gate.promise);
    const service = { getView };
    const { holder, view, rerender } = mountServiceView(service, {
      input: { selection: { providerId: "p1", modelId: "m1" } },
    });
    await flushMicrotasks();
    await vi.waitFor(() => expect(holder.current?.state.status).toBe("ready"));
    rerender({
      svc: service,
      enabled: true,
      reason: "remote-waiting",
      input: { selection: { providerId: "p1", modelId: "m2" } },
    });
    const state = holder.current?.state;
    expect(state?.status).toBe("loading");
    if (state?.status === "loading") {
      expect(state.catalog).toEqual({ revision: 4, providers: modelView(4).providers });
    }
    await act(async () => {
      gate.resolve(modelView(4));
    });
    await flushMicrotasks();
    expect(holder.current?.state.status).toBe("ready");
    view.unmount();
  });

  it("input 对象每次新建但内容相同不重复读取（按内容键控）", async () => {
    const getView = vi.fn(async () => modelView(1));
    const service = { getView };
    const { view, rerender } = mountServiceView(service, {
      input: { selection: { providerId: "p", modelId: "m" } },
    });
    await flushMicrotasks();
    await vi.waitFor(() => expect(getView).toHaveBeenCalledTimes(1));
    rerender({
      svc: service,
      enabled: true,
      reason: "remote-waiting",
      input: { selection: { providerId: "p", modelId: "m" } },
    });
    await flushMicrotasks();
    expect(getView).toHaveBeenCalledTimes(1);
    view.unmount();
  });

  it("input 变化时 getView 收到新 input 内容", async () => {
    const getView = vi.fn(async () => modelView(1));
    const service = { getView };
    const { view, rerender } = mountServiceView(service, {
      input: { selection: { providerId: "p", modelId: "m1" } },
    });
    await flushMicrotasks();
    await vi.waitFor(() => expect(getView).toHaveBeenCalledTimes(1));
    expect(getView).toHaveBeenLastCalledWith({ selection: { providerId: "p", modelId: "m1" } });
    rerender({
      svc: service,
      enabled: true,
      reason: "remote-waiting",
      input: { selection: { providerId: "p", modelId: "m2" } },
    });
    await flushMicrotasks();
    await vi.waitFor(() => expect(getView).toHaveBeenCalledTimes(2));
    expect(getView).toHaveBeenLastCalledWith({ selection: { providerId: "p", modelId: "m2" } });
    view.unmount();
  });

  it("卸载时清除待触发的重试定时器（不再请求）", async () => {
    vi.useFakeTimers();
    try {
      const transient = Object.assign(new Error("reset"), { code: "ECONNRESET" });
      const getView = vi.fn(async () => {
        throw transient;
      });
      const { view } = mountServiceView({ getView });
      await flushMicrotasks();
      await vi.waitFor(() => expect(getView).toHaveBeenCalledTimes(1));
      view.unmount();
      await act(async () => {
        vi.advanceTimersByTime(5000);
      });
      expect(getView).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("enabled false→true 后开始读取", async () => {
    const getView = vi.fn(async () => modelView(2));
    const service = { getView };
    const { holder, view, rerender } = mountServiceView(service, { enabled: false });
    expect(holder.current?.state.status).toBe("unavailable");
    rerender({ svc: service, enabled: true, reason: "remote-waiting", input: undefined });
    await flushMicrotasks();
    await vi.waitFor(() => expect(holder.current?.state.status).toBe("ready"));
    view.unmount();
  });

  it("非 Error 失败被包装为 Error 发布", async () => {
    const getView = vi.fn(async () => {
      // eslint-disable-next-line no-throw-literal
      throw "string failure";
    });
    const { holder, view } = mountServiceView({ getView });
    await flushMicrotasks();
    await vi.waitFor(() => expect(holder.current?.state.status).toBe("error"));
    const state = holder.current?.state;
    if (state?.status !== "error") throw new Error("期望 error");
    expect(state.error).toBeInstanceOf(Error);
    expect(state.error.message).toBe("string failure");
    view.unmount();
  });
});

describe("useModelSelectionView（工作区作用域）", () => {
  beforeEach(() => {
    registerBaseWorkspaceServices(makeServices({ marker: "base" }));
  });

  function mountWorkspaceView(
    services: IServiceAccessor,
    args: Parameters<typeof useModelSelectionView>,
  ) {
    const holder: { current: ModelSelectionRead | null } = { current: null };
    function Probe() {
      holder.current = useModelSelectionView(...args);
      return null;
    }
    const view = render(
      <ServiceProvider services={services}>
        <Probe />
      </ServiceProvider>,
    );
    return { view, holder };
  }

  it("无 workspacePath 也无 identity 时 missing-target 且不读模型服务", async () => {
    const getView = vi.fn(async () => modelView(1));
    const services = makeServices({ modelSelectionService: { getView } });
    const { holder, view } = mountWorkspaceView(services, [null]);
    expect(holder.current?.state).toEqual({ status: "unavailable", reason: "missing-target" });
    await flushMicrotasks();
    expect(getView).not.toHaveBeenCalled();
    view.unmount();
  });

  it("空白 workspacePath 视为无目标", () => {
    const getView = vi.fn(async () => modelView(1));
    const services = makeServices({ modelSelectionService: { getView } });
    const { holder, view } = mountWorkspaceView(services, ["   "]);
    expect(holder.current?.state).toEqual({ status: "unavailable", reason: "missing-target" });
    view.unmount();
  });

  it("远程 session 未就绪时 remote-waiting 且不回退到基础服务读取", async () => {
    const getView = vi.fn(async () => modelView(1));
    const services = makeServices({ modelSelectionService: { getView } });
    registerBaseWorkspaceServices(services);
    const { holder, view } = mountWorkspaceView(services, ["/ws", "remote-1"]);
    expect(holder.current?.state).toEqual({ status: "unavailable", reason: "remote-waiting" });
    await flushMicrotasks();
    expect(getView).not.toHaveBeenCalled();
    view.unmount();
  });

  it("有 workspacePath 时读取模型 view 并发布 ready", async () => {
    const getView = vi.fn(async () => modelView(6));
    const services = makeServices({ modelSelectionService: { getView } });
    registerBaseWorkspaceServices(services);
    const { holder, view } = mountWorkspaceView(services, ["/ws"]);
    await flushMicrotasks();
    await vi.waitFor(() => expect(holder.current?.state.status).toBe("ready"));
    expect(getView).toHaveBeenCalledTimes(1);
    view.unmount();
  });

  it("只有 workspaceIdentity 也算有目标", async () => {
    const getView = vi.fn(async () => modelView(6));
    const services = makeServices({ modelSelectionService: { getView } });
    registerBaseWorkspaceServices(services);
    const { holder, view } = mountWorkspaceView(services, [null, null, "identity-x"]);
    await flushMicrotasks();
    await vi.waitFor(() => expect(holder.current?.state.status).toBe("ready"));
    view.unmount();
  });
});

describe("artifactViewsFromSummaries", () => {
  function summary(
    overrides: Partial<WorkflowRunArtifactSummary> & { id: string },
  ): WorkflowRunArtifactSummary {
    return {
      kind: "file",
      version: 1,
      ...overrides,
    } as WorkflowRunArtifactSummary;
  }

  it("完整字段原样带出，itemCount 缺失按 0，primary 仅 true 时保留", () => {
    const views = artifactViewsFromSummaries([
      summary({
        id: "a1",
        kind: "markdown",
        title: "报告",
        contentType: "text/markdown",
        bytes: 2048,
        version: 3,
        // itemCount 缺失
        primary: true,
      }),
    ]);
    const first = views[0];
    if (!first) throw new Error("缺少视图");
    expect(first).toEqual({
      id: "a1",
      kind: "markdown",
      title: "报告",
      contentType: "text/markdown",
      bytes: 2048,
      version: 3,
      itemCount: 0,
      primary: true,
    });
  });

  it("缺省可选字段不出现在视图上（无 undefined 键污染）", () => {
    const views = artifactViewsFromSummaries([summary({ id: "b1", kind: "chart", version: 2 })]);
    const first = views[0];
    if (!first) throw new Error("缺少视图");
    expect(Object.keys(first).sort()).toEqual(["id", "itemCount", "kind", "version"]);
    expect(first.itemCount).toBe(0);
  });

  it("itemCount 有值时保留原值", () => {
    const views = artifactViewsFromSummaries([
      summary({ id: "c1", kind: "table", version: 1, itemCount: 42 }),
    ]);
    expect(views[0]?.itemCount).toBe(42);
  });

  it("primary=false 不标记为交付物", () => {
    const raw = {
      id: "d1",
      kind: "file",
      version: 1,
      primary: false,
    } as unknown as WorkflowRunArtifactSummary;
    const views = artifactViewsFromSummaries([raw]);
    const first = views[0];
    if (!first) throw new Error("缺少视图");
    expect("primary" in first).toBe(false);
  });

  it("primary 排最前，其余保持输入顺序", () => {
    const views = artifactViewsFromSummaries([
      summary({ id: "first", kind: "file", version: 1 }),
      summary({ id: "second", kind: "file", version: 1 }),
      summary({ id: "main", kind: "file", version: 1, primary: true }),
      summary({ id: "third", kind: "file", version: 1 }),
    ]);
    expect(views.map((view) => view.id)).toEqual(["main", "first", "second", "third"]);
  });

  it("多个 primary（异常输入）时只把第一个 flagged 提至最前，其余保持相对顺序", () => {
    const views = artifactViewsFromSummaries([
      summary({ id: "x", kind: "file", version: 1 }),
      summary({ id: "p1", kind: "file", version: 1, primary: true }),
      summary({ id: "y", kind: "file", version: 1 }),
      summary({ id: "p2", kind: "metrics", version: 1, primary: true }),
    ]);
    expect(views.map((view) => view.id)).toEqual(["p1", "x", "y", "p2"]);
  });

  it("bytes=0 与空标题等边界值按存在处理（0 不丢弃）", () => {
    const views = artifactViewsFromSummaries([
      summary({ id: "e1", kind: "file", version: 0, bytes: 0, title: "" }),
    ]);
    const first = views[0];
    if (!first) throw new Error("缺少视图");
    expect(first.bytes).toBe(0);
    expect(first.title).toBe("");
    expect(first.version).toBe(0);
  });

  it("不修改输入 summarizing 数组与元素（返回新数组）", () => {
    const input = [
      summary({ id: "z", kind: "file", version: 1 }),
      summary({ id: "p", kind: "file", version: 1, primary: true }),
    ];
    const views = artifactViewsFromSummaries(input);
    expect(input.map((entry) => entry.id)).toEqual(["z", "p"]);
    expect(views.map((view) => view.id)).toEqual(["p", "z"]);
    expect(views).not.toBe(input);
  });
});
