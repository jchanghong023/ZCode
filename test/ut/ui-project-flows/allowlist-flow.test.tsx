// @vitest-environment jsdom
import { act } from "react";
import { beforeEach, expect, it, vi } from "bun:test";
import { AIReqAllowlistPage } from "../../../packages/ui/src/aireq/shell/AIReqAllowlistPage.js";
import type { AIReqAllowlist } from "../../../packages/services/src/aireq/index.js";
import {
  buttonByText,
  click,
  deferred,
  flush,
  makeSource,
  makeView,
  mount,
  setFiles,
} from "../ui-projects/helpers.js";
import { initProjectFlow, pressEscape, visibleDialog } from "./fixtures.js";

beforeEach(initProjectFlow);

function snapshot(revision: number, nameZh: string): AIReqAllowlist {
  return {
    revision,
    members: [
      {
        account: "s12345678",
        employeeNumber: "12345678",
        nameZh,
        nameEn: "",
        nickname: "",
        department: "研发部",
      },
    ],
  };
}

function adminSource() {
  const source = makeSource(makeView({ roleAdministrator: true }));
  vi.mocked(source.readSystemAllowlist).mockResolvedValue(snapshot(3, "原名单成员"));
  return source;
}

function openImport(container: HTMLElement) {
  click(buttonByText(container, "导入 XLSX"));
  const dialog = visibleDialog("导入 XLSX");
  setFiles(
    dialog.querySelector<HTMLInputElement>("input[type='file']")!,
    new File(["xlsx-data"], "members.xlsx"),
  );
  return dialog;
}

it("冲突后重新读取失败仍保留文件和替换意图，恢复后不自动重放导入", async () => {
  const source = adminSource();
  vi.mocked(source.readSystemAllowlist)
    .mockResolvedValueOnce(snapshot(3, "原名单成员"))
    .mockRejectedValueOnce(new Error("read failed"))
    .mockResolvedValueOnce(snapshot(4, "他人修改的成员"));
  vi.mocked(source.importSystemAllowlist)
    .mockRejectedValueOnce(new Error("conflict"))
    .mockResolvedValueOnce(snapshot(5, "新成员"));
  const { container } = mount(source, <AIReqAllowlistPage />);
  await flush();
  const dialog = openImport(container);
  click(dialog.querySelector("[role='checkbox']"));
  click(buttonByText(dialog, "确认替换"));
  await flush();
  expect(dialog.querySelector("[role='alert']")?.textContent).toBe("名单导入失败。");
  click(buttonByText(dialog, "重新读取名单"));
  await flush();
  expect(dialog.querySelector("[role='alert']")?.textContent).toBe("名单读取失败。");
  expect(container.textContent).toContain("原名单成员");
  expect(buttonByText(dialog, "确认替换")).not.toBeDisabled();

  click(buttonByText(dialog, "重新读取名单"));
  await flush();
  expect(dialog.querySelector("[role='alert']")).toBeNull();
  expect(container.textContent).toContain("他人修改的成员");
  expect(source.importSystemAllowlist).toHaveBeenCalledTimes(1);
  click(buttonByText(dialog, "确认替换"));
  await flush();
  expect(source.importSystemAllowlist).toHaveBeenLastCalledWith(expect.any(Uint8Array), true, 4);
  expect(container.textContent).toContain("新成员");
  expect(dialog.isConnected).toBe(false);
});

it("弹窗打开后后台读到新名单不能改变已选文件的替换基线", async () => {
  const source = adminSource();
  const refresh = deferred<AIReqAllowlist>();
  vi.mocked(source.readSystemAllowlist)
    .mockResolvedValueOnce(snapshot(3, "原名单成员"))
    .mockReturnValueOnce(refresh.promise);
  vi.mocked(source.importSystemAllowlist).mockImplementation(async (_bytes, _replace, revision) => {
    if (revision !== 4) throw new Error("conflict");
    return snapshot(5, "替换后的成员");
  });
  const { container } = mount(source, <AIReqAllowlistPage />, {
    platform: { saveFile: async () => ({ success: false, canceled: false }) },
  });
  await flush();
  click(buttonByText(container, "导出 XLSX"));
  await flush();
  click(buttonByText(container, "重新读取"));
  const dialog = openImport(container);
  click(dialog.querySelector("[role='checkbox']"));
  refresh.resolve(snapshot(4, "其他管理员新增的成员"));
  await flush();
  expect(container.textContent).toContain("其他管理员新增的成员");
  click(buttonByText(dialog, "确认替换"));
  await flush();
  expect(dialog.querySelector("[role='alert']")?.textContent).toBe("名单导入失败。");
  expect(container.textContent).toContain("其他管理员新增的成员");
  expect(dialog.querySelector("[role='checkbox']")?.getAttribute("aria-checked")).toBe("true");
});

it("浏览器拒绝下载时保留名单，随后较旧的后台重读不能覆盖已成功导入的名单", async () => {
  const source = adminSource();
  const stale = deferred<AIReqAllowlist>();
  vi.mocked(source.readSystemAllowlist)
    .mockResolvedValueOnce(snapshot(3, "原名单成员"))
    .mockReturnValueOnce(stale.promise);
  vi.mocked(source.importSystemAllowlist).mockResolvedValue(snapshot(5, "导入后的成员"));
  const { container } = mount(source, <AIReqAllowlistPage />, {
    platform: { saveFile: async () => ({ success: false, canceled: false }) },
  });
  await flush();
  click(buttonByText(container, "导出 XLSX"));
  await flush();
  expect(container.querySelector("[role='alert']")?.textContent).toBe("名单导出失败。");
  expect(container.textContent).toContain("原名单成员");
  expect(container.textContent).not.toContain("名单已交给浏览器下载。");
  click(buttonByText(container, "重新读取"));
  const dialog = openImport(container);
  click(buttonByText(dialog, "合并导入"));
  await flush();
  expect(container.textContent).toContain("导入后的成员");
  stale.resolve(snapshot(4, "过期名单成员"));
  await flush();
  expect(container.textContent).toContain("导入后的成员");
  expect(container.textContent).not.toContain("过期名单成员");
  expect(container.querySelector("[role='alert']")).toBeNull();
});

it("重新读取期间 Escape 不丢弃待导入文件，取消后打开的是全新草稿", async () => {
  const source = adminSource();
  const reload = deferred<AIReqAllowlist>();
  vi.mocked(source.readSystemAllowlist)
    .mockResolvedValueOnce(snapshot(3, "原名单成员"))
    .mockReturnValueOnce(reload.promise);
  vi.mocked(source.importSystemAllowlist).mockRejectedValueOnce(new Error("conflict"));
  const { container } = mount(source, <AIReqAllowlistPage />);
  await flush();
  const dialog = openImport(container);
  click(dialog.querySelector("[role='checkbox']"));
  click(buttonByText(dialog, "确认替换"));
  await flush();
  click(buttonByText(dialog, "重新读取名单"));
  pressEscape(dialog);
  expect(dialog.isConnected).toBe(true);
  expect(buttonByText(dialog, "取消")).toBeDisabled();
  expect(buttonByText(dialog, "确认替换")).toBeDisabled();
  await act(async () => {
    reload.resolve(snapshot(4, "最新名单成员"));
  });
  click(buttonByText(dialog, "取消"));
  expect(dialog.isConnected).toBe(false);
  expect(container.textContent).toContain("最新名单成员");
  click(buttonByText(container, "导入 XLSX"));
  const newDialog = visibleDialog("导入 XLSX");
  expect(newDialog.querySelector("[role='checkbox']")?.getAttribute("aria-checked")).toBe("false");
  expect(buttonByText(newDialog, "合并导入")).toBeDisabled();
  expect(source.importSystemAllowlist).toHaveBeenCalledTimes(1);
});

it("管理员权限撤销会使未完成读取失效，重新授权后不显示之前的名单或错误", async () => {
  const source = adminSource();
  const old = deferred<AIReqAllowlist>();
  const resumed = deferred<AIReqAllowlist>();
  vi.mocked(source.readSystemAllowlist)
    .mockReturnValueOnce(old.promise)
    .mockReturnValueOnce(resumed.promise);
  let workflowChanged: () => void = () => {
    throw new Error("Workflow not subscribed");
  };
  vi.mocked(source.subscribeWorkflow).mockImplementation((listener) => {
    workflowChanged = listener;
    return () => {};
  });
  const { container } = mount(source, <AIReqAllowlistPage />);
  await flush();
  expect(container.textContent).toContain("正在读取名单…");

  vi.mocked(source.readWorkflow).mockResolvedValue(makeView({ roleAdministrator: false }));
  act(workflowChanged);
  await flush();
  expect(container.textContent).toContain("只有管理员可以管理系统白名单。");
  expect(container.textContent).not.toContain("导出 XLSX");

  vi.mocked(source.readWorkflow).mockResolvedValue(makeView({ roleAdministrator: true }));
  act(workflowChanged);
  await flush();
  expect(container.textContent).toContain("正在读取名单…");
  old.reject(new Error("expired permission"));
  await flush();
  expect(container.querySelector("[role='alert']")).toBeNull();
  expect(container.textContent).toContain("正在读取名单…");
  resumed.resolve(snapshot(4, "恢复后的成员"));
  await flush();
  expect(container.textContent).toContain("恢复后的成员");
  expect(container.querySelector("[role='alert']")).toBeNull();
});
