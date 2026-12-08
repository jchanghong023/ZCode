import type { Event } from "@zcode/rpc";

/** 工作流内部变更通知；由服务 owner 转发到已注册的连接。 */
export function createEventEmitter<T>() {
  const listeners = new Set<(value: T) => void>();
  const event: Event<T> = (listener) => {
    listeners.add(listener);
    return {
      dispose: () => {
        listeners.delete(listener);
      },
    };
  };
  return {
    event,
    fire(value: T) {
      for (const listener of listeners) listener(value);
    },
  };
}
