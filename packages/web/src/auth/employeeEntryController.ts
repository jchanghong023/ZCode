import { AIREQ_EMPLOYEE_ACCOUNT_PATTERN } from "@zcode/shared/employee-account";
import { logger } from "@zcode/ui";
import type { EmployeeEntryContract } from "./contract.js";

/**
 * 同源跨标签共享的自报账号键。只存账号本身：目录、草稿、附件、阅读位置和回执
 * 都是各标签的私有状态，不随账号一起广播。
 */
export const EMPLOYEE_ENTRY_STORAGE_KEY = "zcode:employee-number";

/** 旧登录凭据与账号缓存不属于当前会话身份，进入工作台前只清理这些键。 */
const LEGACY_STORAGE_KEYS = [
  "oauth:active_provider",
  "zcodejwttoken",
  "oauth_pending_logins",
  "oauth:browser_session",
  "oauth:browser_login_attempt",
  "oauth:browser_session_epoch",
  ...["zai", "zai_cn", "bigmodel"].flatMap((provider) => [
    `oauth:${provider}:access_token`,
    `oauth:${provider}:user_info`,
  ]),
];

/**
 * 每个标签页持有一个 controller：localStorage 是唯一持久化来源，`storage` 事件只
 * 在其他标签触发，当前标签由 enter/leave 直接 publish。连接生命周期的唯一 owner
 * 仍是 main.tsx bootstrap，这里只投影账号变化。
 */
export function createEmployeeEntry(): EmployeeEntryContract {
  let employeeNumber: string | null = null;
  let persistenceError: string | null = null;
  const listeners = new Set<() => void>();

  const clearSavedAccount = () => {
    try {
      localStorage.removeItem(EMPLOYEE_ENTRY_STORAGE_KEY);
      persistenceError = null;
    } catch {
      persistenceError = "无法清除浏览器保存的账号，请在浏览器设置中清除本站本地存储。";
    }
  };

  try {
    const raw = localStorage.getItem(EMPLOYEE_ENTRY_STORAGE_KEY);
    const cached = raw?.trim().toLowerCase();
    // 缓存与新输入必须使用同一格式规则，旧的脏值不能绕过登录门禁。
    if (cached !== undefined && cached !== null) {
      if (AIREQ_EMPLOYEE_ACCOUNT_PATTERN.test(cached)) {
        employeeNumber = cached;
        // 恢复同样要规范化落盘，避免其他标签继续读到未规范的旧值。
        if (raw !== cached) {
          try {
            localStorage.setItem(EMPLOYEE_ENTRY_STORAGE_KEY, cached);
          } catch (cause) {
            logger.warn("[web] Failed to normalize saved employee number", cause);
          }
        }
      } else clearSavedAccount();
    }
  } catch {
    persistenceError = "无法读取浏览器保存的账号，请手动输入账号。";
  }

  // 旧产品的 localStorage 清理失败不影响当前标签页账号的恢复、保存或清除。
  try {
    for (const key of LEGACY_STORAGE_KEYS) localStorage.removeItem(key);
  } catch (cause) {
    logger.warn("[web] Failed to clear legacy login storage", cause);
  }

  const publish = () => listeners.forEach((listener) => listener());

  if (typeof window !== "undefined") {
    window.addEventListener("storage", (event) => {
      if (event.storageArea !== localStorage || event.key !== EMPLOYEE_ENTRY_STORAGE_KEY) return;
      const value = event.newValue;
      const next = typeof value === "string" ? value.trim().toLowerCase() : null;
      // 退出、换号或外部非法值都投影为未登录；旧连接由 main.tsx 的订阅代次撤销。
      if (next === null || !AIREQ_EMPLOYEE_ACCOUNT_PATTERN.test(next)) {
        // 他标签退出后存储已清除，本标签残留的保存失败提示不再成立，须与换号分支一致撤下。
        if (employeeNumber !== null || persistenceError !== null) {
          employeeNumber = null;
          persistenceError = null;
          publish();
        }
        return;
      }
      if (employeeNumber !== next) {
        employeeNumber = next;
        persistenceError = null;
        publish();
      }
    });
  }

  return {
    get employeeNumber() {
      return employeeNumber;
    },
    get persistenceError() {
      return persistenceError;
    },
    enter(value) {
      const next = value.trim().toLowerCase();
      if (!AIREQ_EMPLOYEE_ACCOUNT_PATTERN.test(next)) return;
      try {
        localStorage.setItem(EMPLOYEE_ENTRY_STORAGE_KEY, next);
        // 存储恢复后应撤下上次失败的提示，避免将已保存账号误报为未保存。
        persistenceError = null;
      } catch {
        persistenceError = "无法保存当前账号，刷新后可能需要重新输入。";
      }
      employeeNumber = next;
      publish();
    },
    leave() {
      clearSavedAccount();
      employeeNumber = null;
      publish();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
