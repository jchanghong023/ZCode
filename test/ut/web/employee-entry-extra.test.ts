import { afterEach, describe, expect, it, vi } from "bun:test";
import {
  createEmployeeEntry,
  EMPLOYEE_ENTRY_STORAGE_KEY,
} from "../../../packages/web/src/auth/employeeEntryController.js";

class MemoryStorage {
  private readonly data = new Map<string, string>();
  getItem(key: string): string | null {
    return this.data.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.data.set(key, String(value));
  }
  removeItem(key: string): void {
    this.data.delete(key);
  }
  keys(): string[] {
    return [...this.data.keys()];
  }
}

type StorageHandler = (event: StorageEvent) => void;

function openBrowser(saved: string | null = null) {
  const store = new MemoryStorage();
  if (saved !== null) store.setItem(EMPLOYEE_ENTRY_STORAGE_KEY, saved);
  let handler: StorageHandler | undefined;
  const fakeWindow = {
    addEventListener: (type: string, listener: StorageHandler) => {
      if (type === "storage") handler = listener;
    },
  };
  vi.stubGlobal("localStorage", store);
  vi.stubGlobal("window", fakeWindow);
  const fire = (newValue: string | null) => {
    // 跨标签写入先落存储，再投递事件，与真实 storage 语义一致。
    if (newValue === null) store.removeItem(EMPLOYEE_ENTRY_STORAGE_KEY);
    else store.setItem(EMPLOYEE_ENTRY_STORAGE_KEY, newValue);
    handler?.({
      key: EMPLOYEE_ENTRY_STORAGE_KEY,
      newValue,
      storageArea: store,
    } as unknown as StorageEvent);
  };
  return { store, fire };
}

afterEach(() => vi.unstubAllGlobals());

describe("createEmployeeEntry 旧凭据清理", () => {
  it("启动时只清旧登录键，保留账号键与无关键", () => {
    const browser = openBrowser("a12345678");
    for (const key of [
      "oauth:active_provider",
      "zcodejwttoken",
      "oauth_pending_logins",
      "oauth:browser_session",
      "oauth:browser_login_attempt",
      "oauth:browser_session_epoch",
      "oauth:zai:access_token",
      "oauth:zai:user_info",
      "oauth:zai_cn:access_token",
      "oauth:bigmodel:user_info",
    ]) {
      browser.store.setItem(key, "legacy");
    }
    browser.store.setItem("unrelated.preference", "keep");

    const entry = createEmployeeEntry();

    expect(entry.employeeNumber).toBe("a12345678");
    expect(browser.store.keys().sort()).toEqual(
      [EMPLOYEE_ENTRY_STORAGE_KEY, "unrelated.preference"].sort(),
    );
  });

  it("旧键清理整体失败时仍恢复账号且后续进入可用", () => {
    const browser = openBrowser("a12345678");
    const removeItem = browser.store.removeItem.bind(browser.store);
    const spy = vi.spyOn(browser.store, "removeItem").mockImplementation((key) => {
      if (key === EMPLOYEE_ENTRY_STORAGE_KEY) removeItem(key);
      else throw new Error("blocked");
    });

    const entry = createEmployeeEntry();
    expect(entry.employeeNumber).toBe("a12345678");

    spy.mockRestore();
    entry.enter("b12345678");
    expect(entry.employeeNumber).toBe("b12345678");
    expect(browser.store.getItem(EMPLOYEE_ENTRY_STORAGE_KEY)).toBe("b12345678");
  });
});

describe("createEmployeeEntry 输入校验", () => {
  it.each([
    "",
    "   ",
    "a1234567",
    "a123456789",
    "ab12345678",
    "12345678",
    "1234567890",
    "wx1234567",
    "a-wx1234567",
    "a1234 5678",
    "é12345678",
  ])("非法工号 %j 不改变当前身份、不写存储、不通知", (value) => {
    const browser = openBrowser();
    const entry = createEmployeeEntry();
    entry.enter("a12345678");
    const listener = vi.fn();
    entry.subscribe(listener);

    entry.enter(value);

    expect(entry.employeeNumber).toBe("a12345678");
    expect(browser.store.getItem(EMPLOYEE_ENTRY_STORAGE_KEY)).toBe("a12345678");
    expect(listener).not.toHaveBeenCalled();
  });

  it.each([
    ["A12345678", "a12345678"],
    [" Bwx1234567 ", "bwx1234567"],
    ["123456789", "123456789"],
    ["z99999999", "z99999999"],
  ])("合法工号 %j 规范化为 %j", (input, expected) => {
    const browser = openBrowser();
    const entry = createEmployeeEntry();
    entry.enter(input);
    expect(entry.employeeNumber).toBe(expected);
    expect(browser.store.getItem(EMPLOYEE_ENTRY_STORAGE_KEY)).toBe(expected);
  });

  it("空白缓存视为脏值并清除，不恢复为登录态", () => {
    const browser = openBrowser("   ");
    const entry = createEmployeeEntry();
    expect(entry.employeeNumber).toBeNull();
    expect(browser.store.getItem(EMPLOYEE_ENTRY_STORAGE_KEY)).toBeNull();
  });

  it("规范化回写失败时仍恢复内存账号且不留持久化错误", () => {
    const browser = openBrowser(" A12345678 ");
    vi.spyOn(browser.store, "setItem").mockImplementation(() => {
      throw new Error("readonly");
    });

    const entry = createEmployeeEntry();

    expect(entry.employeeNumber).toBe("a12345678");
    expect(entry.persistenceError).toBeNull();
  });
});

describe("createEmployeeEntry 订阅与跨标签投影", () => {
  it("取消订阅后不再收到通知，重复取消安全", () => {
    openBrowser();
    const entry = createEmployeeEntry();
    const first = vi.fn();
    const second = vi.fn();
    const unsubscribe = entry.subscribe(first);
    entry.subscribe(second);

    entry.enter("a12345678");
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(1);

    unsubscribe();
    unsubscribe();
    entry.leave();
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(2);
  });

  it("他标签写入大写或带空白的同账号不重复打断，异账号才投影", () => {
    const browser = openBrowser("a12345678");
    const entry = createEmployeeEntry();
    const listener = vi.fn();
    entry.subscribe(listener);

    browser.fire(" A12345678 ");
    expect(entry.employeeNumber).toBe("a12345678");
    expect(listener).not.toHaveBeenCalled();

    browser.fire("B12345678");
    expect(entry.employeeNumber).toBe("b12345678");
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("本标签仅有读取失败提示时，他标签的非法值撤下提示并通知一次", () => {
    const browser = openBrowser();
    vi.spyOn(browser.store, "getItem").mockImplementationOnce(() => {
      throw new Error("blocked");
    });
    const entry = createEmployeeEntry();
    expect(entry.persistenceError).not.toBeNull();
    const listener = vi.fn();
    entry.subscribe(listener);

    browser.fire("garbage");

    expect(entry.employeeNumber).toBeNull();
    expect(entry.persistenceError).toBeNull();
    expect(listener).toHaveBeenCalledTimes(1);

    browser.fire("also-garbage");
    expect(listener).toHaveBeenCalledTimes(1);
  });
});

describe("createEmployeeEntry 无存储环境", () => {
  it("window 缺失时仍可维护内存身份", () => {
    const browser = openBrowser();
    vi.stubGlobal("window", undefined);
    const entry = createEmployeeEntry();
    entry.enter("a12345678");
    expect(entry.employeeNumber).toBe("a12345678");
    entry.leave();
    expect(entry.employeeNumber).toBeNull();
    expect(browser.store.getItem(EMPLOYEE_ENTRY_STORAGE_KEY)).toBeNull();
  });

  it("localStorage 整体不可用时进入与退出仍更新内存状态并给出相应提示", () => {
    vi.stubGlobal("window", undefined);
    vi.stubGlobal("localStorage", undefined);
    const entry = createEmployeeEntry();
    expect(entry.employeeNumber).toBeNull();
    expect(entry.persistenceError).toBe("无法读取浏览器保存的账号，请手动输入账号。");

    entry.enter("a12345678");
    expect(entry.employeeNumber).toBe("a12345678");
    expect(entry.persistenceError).toBe("无法保存当前账号，刷新后可能需要重新输入。");

    entry.leave();
    expect(entry.employeeNumber).toBeNull();
    expect(entry.persistenceError).toBe(
      "无法清除浏览器保存的账号，请在浏览器设置中清除本站本地存储。",
    );
  });
});
