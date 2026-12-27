// @vitest-environment jsdom
import { act } from "react";
import { beforeEach, expect, it, vi } from "bun:test";
import type { AIReqAllowlist } from "../../../packages/services/src/aireq/index.js";
import { AIReqAllowlistPage } from "../../../packages/ui/src/aireq/shell/AIReqAllowlistPage.js";
import {
  buttonByText,
  click,
  deferred,
  flush,
  makeSource,
  makeView,
  menuItemByText,
  mount,
  openWithKeyboard,
  pickItem,
  setFiles,
} from "../ui-projects/helpers.js";
import { initProjectFlow, mountShell, visibleDialog } from "../ui-project-flows/fixtures.js";

beforeEach(initProjectFlow);

function snapshot(revision: number, nameZh: string): AIReqAllowlist {
  return {
    revision,
    members: [
      {
        account: "s11111111",
        employeeNumber: "11111111",
        nameZh,
        nameEn: "Member",
        nickname: "",
        department: "研发部",
      },
    ],
  };
}

it("重复提交同一份名单只写入一次，未收到回执前保留原成员", async () => {
  const source = makeSource(makeView({ roleAdministrator: true }));
  vi.mocked(source.readSystemAllowlist).mockResolvedValue(snapshot(3, "已有成员"));
  const importResult = deferred<AIReqAllowlist>();
  vi.mocked(source.importSystemAllowlist).mockReturnValue(importResult.promise);
  const { container } = mount(source, <AIReqAllowlistPage />);
  await flush();
  click(buttonByText(container, "导入 XLSX"));
  const dialog = visibleDialog("导入 XLSX");
  setFiles(
    dialog.querySelector<HTMLInputElement>("input[type='file']")!,
    new File(["xlsx"], "members.xlsx"),
  );
  const form = dialog.querySelector("form")!;

  // Both submit events reach the form before React can commit the disabled button.
  act(() => {
    for (let attempt = 0; attempt < 2; attempt++) {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    }
  });
  await flush();
  const calls = vi.mocked(source.importSystemAllowlist).mock.calls;
  expect(calls).toHaveLength(1);
  const [bytes, replace, revision] = calls[0]!;
  expect(new TextDecoder().decode(bytes)).toBe("xlsx");
  expect(replace).toBe(false);
  expect(revision).toBe(3);
  expect(buttonByText(dialog, "正在导入…").disabled).toBe(true);
  expect(container.textContent).toContain("已有成员");
  expect(container.textContent).not.toContain("名单已导入。");

  importResult.resolve(snapshot(4, "导入后的成员"));
  await flush();
  expect(dialog.isConnected).toBe(false);
  expect(container.textContent).not.toContain("已有成员");
  expect(container.textContent).toContain("导入后的成员");
  expect(container.querySelector("[role='status']")?.textContent).toBe("名单已导入。");
  expect(buttonByText(container, "导出 XLSX").disabled).toBe(false);
});

async function openAllowlistWithRestoredPermissionPending() {
  const source = makeSource(makeView({ roleAdministrator: true }));
  const nextSnapshot = deferred<AIReqAllowlist>();
  vi.mocked(source.readSystemAllowlist)
    .mockResolvedValueOnce(snapshot(10, "旧权限成员"))
    .mockReturnValueOnce(nextSnapshot.promise);
  const listeners = new Set<() => void>();
  vi.mocked(source.subscribeWorkflow).mockImplementation((listener) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  });
  const { container } = mountShell(source);
  await flush();
  openWithKeyboard(buttonByText(container, "权限管理"));
  await flush();
  pickItem(menuItemByText(document.body, "系统白名单"));
  await flush();
  expect(container.textContent).toContain("旧权限成员");

  async function changeAdmin(roleAdministrator: boolean) {
    vi.mocked(source.readWorkflow).mockResolvedValue(makeView({ roleAdministrator }));
    act(() => {
      for (const listener of listeners) listener();
    });
    await flush();
  }
  return { container, source, nextSnapshot, changeAdmin };
}

it("管理员重新获授权时必须等待新名单，不能看到旧名单或基于旧版本发起导入", async () => {
  const { container, nextSnapshot, changeAdmin } =
    await openAllowlistWithRestoredPermissionPending();
  await changeAdmin(false);
  expect(container.textContent).toContain("只有管理员可以管理系统白名单。");
  expect(container.textContent).not.toContain("旧权限成员");

  await changeAdmin(true);
  expect(container.textContent).not.toContain("旧权限成员");
  expect(buttonByText(container, "导入 XLSX").disabled).toBe(true);
  expect(buttonByText(container, "导出 XLSX").disabled).toBe(true);
  nextSnapshot.resolve(snapshot(11, "重新授权后成员"));
  await flush();
  expect(container.textContent).toContain("重新授权后成员");
  expect(buttonByText(container, "导入 XLSX").disabled).toBe(false);
});

it("权限恢复后的新名单不被上一次授权的迟到导入回执覆盖", async () => {
  const { container, source, nextSnapshot, changeAdmin } =
    await openAllowlistWithRestoredPermissionPending();
  const oldImport = deferred<AIReqAllowlist>();
  vi.mocked(source.importSystemAllowlist).mockReturnValue(oldImport.promise);
  click(buttonByText(container, "导入 XLSX"));
  const dialog = visibleDialog("导入 XLSX");
  setFiles(
    dialog.querySelector<HTMLInputElement>("input[type='file']")!,
    new File(["xlsx"], "members.xlsx"),
  );
  click(buttonByText(dialog, "合并导入"));
  await flush();
  expect(source.importSystemAllowlist).toHaveBeenCalledWith(expect.any(Uint8Array), false, 10);

  await changeAdmin(false);
  await changeAdmin(true);
  nextSnapshot.resolve(snapshot(12, "重新授权后成员"));
  await flush();
  expect(container.textContent).toContain("重新授权后成员");

  oldImport.resolve(snapshot(11, "上轮导入成员"));
  await flush();
  expect(container.textContent).toContain("重新授权后成员");
  expect(container.textContent).not.toContain("上轮导入成员");
  expect(container.textContent).not.toContain("名单已导入。");
});

it("撤销管理权限会丢弃未提交的名单替换草稿，重新授权后不会自动打开", async () => {
  const { container, source, nextSnapshot, changeAdmin } =
    await openAllowlistWithRestoredPermissionPending();
  click(buttonByText(container, "导入 XLSX"));
  const dialog = visibleDialog("导入 XLSX");
  setFiles(
    dialog.querySelector<HTMLInputElement>("input[type='file']")!,
    new File(["replacement"], "replace.xlsx"),
  );
  click(dialog.querySelector("[role='checkbox']"));
  expect(buttonByText(dialog, "确认替换").disabled).toBe(false);

  await changeAdmin(false);
  expect(dialog.isConnected).toBe(false);
  await changeAdmin(true);
  nextSnapshot.resolve(snapshot(11, "重新授权后成员"));
  await flush();
  expect(document.body.querySelector("[role='dialog']")).toBeNull();

  click(buttonByText(container, "导入 XLSX"));
  const fresh = visibleDialog("导入 XLSX");
  expect(fresh.querySelector("[role='checkbox']")?.getAttribute("aria-checked")).toBe("false");
  expect(buttonByText(fresh, "合并导入").disabled).toBe(true);
  expect(source.importSystemAllowlist).not.toHaveBeenCalled();
});
