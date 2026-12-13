import { useSyncExternalStore, useEffect, useCallback } from "react";
import type { IServiceAccessor, WebAppSettings } from "@zcode/services";
import { useServices } from "./useServices.js";

type SettingsService = IServiceAccessor["settingService"];
type SharedSettings = {
  settings: WebAppSettings | null;
  inflight?: Promise<void>;
  listeners: Set<() => void>;
};

// 重连会替换设置服务。按服务隔离快照和在途请求，且不让缓存本身留住已离开的服务。
const settingsByService = new WeakMap<SettingsService, SharedSettings>();
const missingServiceSettings: SharedSettings = { settings: null, listeners: new Set() };

function resolveSharedSettings(settingService: SettingsService | undefined): SharedSettings {
  if (!settingService) return missingServiceSettings;
  const existing = settingsByService.get(settingService);
  if (existing) return existing;
  const created: SharedSettings = { settings: null, listeners: new Set() };
  settingsByService.set(settingService, created);
  return created;
}

/** 读取当前连接的应用设置，同一服务的消费者共用快照和在途请求。 */
export function useSettings() {
  const { settingService } = useServices();
  const store = resolveSharedSettings(settingService);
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
  const getSnapshot = useCallback(() => store.settings, [store]);
  const settings = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

  useEffect(() => {
    if (!settingService || store.inflight) return;
    store.inflight = settingService.get().then(
      (result) => {
        delete store.inflight;
        store.settings = result;
        for (const listener of store.listeners) listener();
      },
      () => {
        // 读取失败不抹掉仍可用于快捷键及会话的上一份设置。
        delete store.inflight;
      },
    );
  }, [settingService, store]);

  return { settings };
}
