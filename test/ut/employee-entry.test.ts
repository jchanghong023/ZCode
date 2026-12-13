import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createEmployeeEntry,
  EMPLOYEE_ENTRY_STORAGE_KEY,
} from "../../packages/web/src/auth/employeeEntryController.js";

class MemoryStorage {
  private readonly data = new Map<string, string>();

  getItem(key: string): string | null {
    return this.data.has(key) ? this.data.get(key)! : null;
  }
  setItem(key: string, value: string): void {
    this.data.set(key, String(value));
  }
  removeItem(key: string): void {
    this.data.delete(key);
  }
  clear(): void {
    this.data.clear();
  }
  keys(): string[] {
    return [...this.data.keys()];
  }
}

/** 同源标签共享一个 MemoryStorage；storage 事件只投递给已注册的其他标签监听。 */
function openBrowser(saved: string | null = null) {
  const store = new MemoryStorage();
  if (saved !== null) store.setItem(EMPLOYEE_ENTRY_STORAGE_KEY, saved);
  const listeners = new Set<(event: StorageEvent) => void>();
  const window = {
    addEventListener(type: string, listener: (event: StorageEvent) => void) {
      if (type === "storage") listeners.add(listener);
    },
    removeEventListener(type: string, listener: (event: StorageEvent) => void) {
      if (type === "storage") listeners.delete(listener);
    },
  };
  vi.stubGlobal("localStorage", store);
  vi.stubGlobal("window", window);

  const fire = (
    key: string,
    newValue: string | null,
    storageArea: Storage = store as unknown as Storage,
  ) => {
    const event = { key, newValue, oldValue: null, storageArea } as unknown as StorageEvent;
    for (const listener of listeners) listener(event);
  };
  const otherTab = {
    enter(value: string) {
      const oldValue = store.getItem(EMPLOYEE_ENTRY_STORAGE_KEY);
      store.setItem(EMPLOYEE_ENTRY_STORAGE_KEY, value);
      fire(EMPLOYEE_ENTRY_STORAGE_KEY, value);
      return oldValue;
    },
    leave() {
      store.removeItem(EMPLOYEE_ENTRY_STORAGE_KEY);
      fire(EMPLOYEE_ENTRY_STORAGE_KEY, null);
    },
  };
  return { store, fire, otherTab };
}

afterEach(() => vi.unstubAllGlobals());

describe("工作台自报账号跨标签生命周期", () => {
  it("从同源存储恢复并规范化账号，非法缓存直接清除", () => {
    const browser = openBrowser("  A00000001  ");
    const entry = createEmployeeEntry();
    expect(entry.employeeNumber).toBe("a00000001");
    expect(browser.store.getItem(EMPLOYEE_ENTRY_STORAGE_KEY)).toBe("a00000001");

    const invalid = openBrowser("not-an-account");
    const rejected = createEmployeeEntry();
    expect(rejected.employeeNumber).toBeNull();
    expect(invalid.store.getItem(EMPLOYEE_ENTRY_STORAGE_KEY)).toBeNull();
  });

  it("账号键只保存身份，不广播目录、草稿或回执", () => {
    const browser = openBrowser();
    const entry = createEmployeeEntry();
    entry.enter(" A00000001 ");
    expect(browser.store.getItem(EMPLOYEE_ENTRY_STORAGE_KEY)).toBe("a00000001");
    expect(browser.store.keys()).toEqual([EMPLOYEE_ENTRY_STORAGE_KEY]);
  });

  it("进入与退出通知本标签订阅者并同步清除存储", () => {
    const browser = openBrowser();
    const entry = createEmployeeEntry();
    const listener = vi.fn();
    entry.subscribe(listener);

    entry.enter("a00000001");
    expect(entry.employeeNumber).toBe("a00000001");
    expect(listener).toHaveBeenCalledTimes(1);
    entry.leave();
    expect(entry.employeeNumber).toBeNull();
    expect(browser.store.getItem(EMPLOYEE_ENTRY_STORAGE_KEY)).toBeNull();
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it("其他标签换号和退出同步本标签，相同账号不重复打断连接", () => {
    const browser = openBrowser("a00000001");
    const entry = createEmployeeEntry();
    const listener = vi.fn();
    entry.subscribe(listener);

    browser.otherTab.enter("b00000002");
    expect(entry.employeeNumber).toBe("b00000002");
    expect(listener).toHaveBeenCalledTimes(1);
    browser.otherTab.enter("b00000002");
    expect(listener).toHaveBeenCalledTimes(1);

    browser.otherTab.leave();
    expect(entry.employeeNumber).toBeNull();
    expect(listener).toHaveBeenCalledTimes(2);
    browser.otherTab.leave();
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it("其他存储键、其他存储区域和非法值不沿用旧身份", () => {
    const browser = openBrowser("a00000001");
    const entry = createEmployeeEntry();
    const listener = vi.fn();
    entry.subscribe(listener);

    browser.fire("another-key", "b00000002");
    browser.fire(EMPLOYEE_ENTRY_STORAGE_KEY, "b00000002", {} as Storage);
    expect(entry.employeeNumber).toBe("a00000001");
    expect(listener).toHaveBeenCalledTimes(0);

    browser.fire(EMPLOYEE_ENTRY_STORAGE_KEY, "malformed");
    expect(entry.employeeNumber).toBeNull();
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("读取、保存和清除失败不阻断进入，后续成功撤下提示", () => {
    const unreadable = openBrowser();
    vi.spyOn(unreadable.store, "getItem").mockImplementationOnce(() => {
      throw new DOMException("blocked", "SecurityError");
    });
    const unread = createEmployeeEntry();
    expect(unread.employeeNumber).toBeNull();
    expect(unread.persistenceError).toBe("无法读取浏览器保存的账号，请手动输入账号。");

    const browser = openBrowser();
    const entry = createEmployeeEntry();
    vi.spyOn(browser.store, "setItem").mockImplementationOnce(() => {
      throw new DOMException("full", "QuotaExceededError");
    });
    entry.enter("a00000001");
    expect(entry.employeeNumber).toBe("a00000001");
    expect(entry.persistenceError).toBe("无法保存当前账号，刷新后可能需要重新输入。");
    entry.enter("b00000002");
    expect(entry.persistenceError).toBeNull();

    // 他标签已退出并清除存储，本标签的保存失败提示必须随未登录状态一起撤下。
    vi.spyOn(browser.store, "setItem").mockImplementationOnce(() => {
      throw new DOMException("full", "QuotaExceededError");
    });
    entry.enter("c00000003");
    expect(entry.persistenceError).toBe("无法保存当前账号，刷新后可能需要重新输入。");
    browser.otherTab.leave();
    expect(entry.employeeNumber).toBeNull();
    expect(entry.persistenceError).toBeNull();

    const uncleared = openBrowser("a00000001");
    const removeItem = uncleared.store.removeItem.bind(uncleared.store);
    vi.spyOn(uncleared.store, "removeItem").mockImplementation((key) => {
      if (key === EMPLOYEE_ENTRY_STORAGE_KEY)
        throw new DOMException("blocked", "SecurityError");
      removeItem(key);
    });
    const leaving = createEmployeeEntry();
    leaving.leave();
    expect(leaving.employeeNumber).toBeNull();
    expect(leaving.persistenceError).toContain("无法清除浏览器保存的账号");
  });
});
