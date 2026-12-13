/**
 * useSettingService —— 设置服务 hooks
 */
import { useSyncExternalStore, useEffect, useCallback } from "react";
import type { IServiceAccessor, WebAppSettings } from "@zcode/services";
import { useServices } from "./useServices.js";

type SettingsSnapshot = {
  settings: WebAppSettings | null;
  loading: boolean;
  error: unknown | null;
};

const INITIAL_SETTINGS_SNAPSHOT: SettingsSnapshot = {
  settings: null,
  loading: true,
  error: null,
};

type SharedSettings = {
  snapshot: SettingsSnapshot;
  inflight?: Promise<void>;
  listeners: Set<() => void>;
};

// 重连会替换设置服务。按服务隔离快照和在途请求，且不让缓存本身留住已离开的服务。
const settingsByService = new WeakMap<object, Map<string, SharedSettings>>();
const missingSettingService = {};

function resolveSharedSettings(cacheKey: string | undefined, settingService: object | undefined) {
  // 测试/SSR 的最小 ServiceAccessor 可能尚未提供设置服务。
  const serviceKey = settingService ?? missingSettingService;
  let scopes = settingsByService.get(serviceKey);
  if (!scopes) {
    scopes = new Map();
    settingsByService.set(serviceKey, scopes);
  }
  const scope = cacheKey?.trim() || "";
  const existing = scopes.get(scope);
  if (existing) return existing;
  const created: SharedSettings = { snapshot: INITIAL_SETTINGS_SNAPSHOT, listeners: new Set() };
  scopes.set(scope, created);
  return created;
}

function setSettingsSnapshot(store: SharedSettings, snapshot: SettingsSnapshot): void {
  store.snapshot = snapshot;
  for (const listener of store.listeners) {
    listener();
  }
}

async function refreshSharedSettings(
  store: SharedSettings,
  getSettings: () => Promise<WebAppSettings>,
) {
  if (store.inflight) {
    return store.inflight;
  }

  setSettingsSnapshot(store, {
    ...store.snapshot,
    loading: true,
    error: null,
  });

  const refreshPromise = (async () => {
    try {
      const result = await getSettings();
      setSettingsSnapshot(store, {
        settings: result,
        loading: false,
        error: null,
      });
    } catch (error) {
      setSettingsSnapshot(store, {
        // 修复原因：设置读取失败时保留旧快照，避免一次刷新错误把已可用的设置页降级为空状态。
        settings: store.snapshot.settings,
        loading: false,
        error,
      });
    }
  })().finally(() => {
    delete store.inflight;
  });
  store.inflight = refreshPromise;

  return refreshPromise;
}

/** 获取和更新应用设置 */
export function useSettings(options: { cacheKey?: string; services?: IServiceAccessor } = {}) {
  const contextualServices = useServices();
  // Bug 原因：SettingsPage 可在远端 workspace 的 ServiceProvider 下渲染；若继续隐式取当前
  // context，“记住 Source 选择”会写入远端 setting，Controller 本地快照随后把选择重置为本机。
  const settingsServices = options.services ?? contextualServices;
  const { settingService } = settingsServices;
  const store = resolveSharedSettings(options.cacheKey, settingService);
  const subscribe = useCallback(
    (listener: () => void) => {
      store.listeners.add(listener);
      return () => {
        store.listeners.delete(listener);
      };
    },
    [store],
  );
  // 渲染时读取当前服务的快照，不能等 effect 再替换上一次连接的设置。
  const getSnapshot = useCallback(() => store.snapshot, [store]);
  const snapshot = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

  const refresh = useCallback(async () => {
    await refreshSharedSettings(store, () => settingService.get());
  }, [store, settingService]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const update = useCallback(
    async (patch: Partial<WebAppSettings>) => {
      await settingService.update(patch);
      await refresh();
    },
    [refresh, settingService],
  );

  return {
    settings: snapshot.settings,
    loading: snapshot.loading,
    error: snapshot.error,
    update,
    refresh,
  };
}
