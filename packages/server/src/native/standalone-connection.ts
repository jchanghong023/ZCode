import { AsyncLocalStorage } from "node:async_hooks";

export interface ChatConnection {
  clientId: string;
  discussion?: { employeeId: string; directory: string };
}

const browser = new AsyncLocalStorage<ChatConnection>();

export function currentChatConnection(): ChatConnection | undefined {
  return browser.getStore();
}

export function bindWebChatConnection<T extends object>(service: T, connection: ChatConnection): T {
  return new Proxy(service, {
    get(target, key) {
      const value = Reflect.get(target, key, target);
      if (typeof value !== "function") return value;
      return (...args: unknown[]) =>
        browser.run(connection, () => {
          if (
            key === "sendConversationCommandV4" &&
            (args[0] as { envelope?: { clientId?: string } } | undefined)?.envelope?.clientId !==
              connection.clientId
          )
            throw new Error("聊天连接身份已变化，请刷新页面。");
          return Reflect.apply(value, target, args);
        });
    },
  });
}
