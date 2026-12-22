// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "bun:test";
import { AIReqAllowlistPage } from "@/aireq/shell/AIReqAllowlistPage.js";
import type { AIReqAllowlist, AIReqAllowlistMember } from "@zcode/services/aireq";
import {
  buttonByText,
  click,
  deferred,
  flush,
  initEmployee,
  makeSource,
  makeView,
  mount,
  setFiles,
  setInputValue,
  submitForm,
  type FakeSource,
} from "./helpers.js";

beforeEach(() => {
  initEmployee();
  window.history.replaceState(null, "", "/");
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const member = (
  n: number,
  overrides: Partial<AIReqAllowlistMember> = {},
): AIReqAllowlistMember => ({
  account: `s${String(10000000 + n)}`,
  employeeNumber: String(10000000 + n),
  nameZh: `成员${n}`,
  nameEn: `Member${n}`,
  nickname: `昵称${n}`,
  department: n % 3 === 0 ? "大数据部" : "研发部",
  ...overrides,
});

const snapshot = (members: AIReqAllowlistMember[], revision = 3): AIReqAllowlist => ({
  revision,
  members,
});

function adminSource(members: AIReqAllowlistMember[] = [member(1)]) {
  const source = makeSource(makeView({ roleAdministrator: true }));
  vi.mocked(source.readSystemAllowlist).mockResolvedValue(snapshot(members));
  return source;
}

function mountPage(source: FakeSource, options?: Parameters<typeof mount>[2]) {
  return mount(source, <AIReqAllowlistPage />, options);
}

describe("AIReqAllowlistPage 权限", () => {
  it("非管理员只看到权限提示，不读取名单且无导入导出入口", async () => {
    const source = makeSource(makeView({ roleAdministrator: false }));
    const { container } = mountPage(source);
    await flush();
    expect(container.textContent).toContain("系统白名单");
    expect(container.textContent).toContain("只有管理员可以管理系统白名单。");
    expect(source.readSystemAllowlist).not.toHaveBeenCalled();
    expect(container.textContent).not.toContain("导入 XLSX");
    expect(container.textContent).not.toContain("导出 XLSX");
  });

  it("管理员未加载出快照前显示正在读取且导入导出禁用", async () => {
    const gate = deferred<AIReqAllowlist>();
    const source = adminSource();
    vi.mocked(source.readSystemAllowlist).mockImplementation(() => gate.promise);
    const { container } = mountPage(source);
    await flush();
    expect(container.textContent).toContain("正在读取名单…");
    expect(buttonByText(container, "导出 XLSX")).toBeDisabled();
    expect(buttonByText(container, "导入 XLSX")).toBeDisabled();
    gate.resolve(snapshot([member(1)]));
    await flush();
    expect(buttonByText(container, "导出 XLSX")).not.toBeDisabled();
    expect(buttonByText(container, "导入 XLSX")).not.toBeDisabled();
  });
});

describe("AIReqAllowlistPage 名单展示与搜索", () => {
  it("空字段显示占位横线且表头齐全", async () => {
    const source = adminSource([
      member(1, { nameZh: "", nameEn: "", nickname: "", department: "" }),
    ]);
    const { container } = mountPage(source);
    await flush();
    for (const header of ["工号", "中文名", "英文名", "昵称", "部门"]) {
      expect(container.textContent).toContain(header);
    }
    const row = container.querySelector("tbody tr")!;
    expect(row.textContent).toContain("10000001");
    expect(row.textContent).toContain("—");
    expect(container.textContent).toContain("1 人");
  });

  it("空名单给出仅管理员可进入提示", async () => {
    const source = adminSource([]);
    const { container } = mountPage(source);
    await flush();
    expect(container.textContent).toContain("名单为空，当前只有管理员可以进入工作台。");
    expect(container.textContent).toContain("0 人");
  });

  it("搜索跨工号/姓名/部门大小写不敏感过滤并计数，无匹配给出提示", async () => {
    const source = adminSource([
      member(1),
      member(2, { nameEn: "Alice", department: "Finance" }),
      member(3),
    ]);
    const { container } = mountPage(source);
    await flush();
    const search = container.querySelector<HTMLInputElement>("input[aria-label='搜索白名单']")!;
    setInputValue(search, "alice");
    await flush();
    expect(container.textContent).toContain("1 人");
    expect(container.textContent).toContain("Alice");
    expect(container.textContent).not.toContain("成员1");
    setInputValue(search, "10000003");
    await flush();
    expect(container.textContent).toContain("成员3");
    setInputValue(search, "没有这个人");
    await flush();
    expect(container.textContent).toContain("没有匹配人员。");
    expect(container.textContent).toContain("0 人");
  });

  it("超过 50 人分页：下一页/上一页与页码显示，搜索后回第一页", async () => {
    const members = Array.from({ length: 55 }, (_, i) => member(i + 1));
    const source = adminSource(members);
    const { container } = mountPage(source);
    await flush();
    const rows = () => container.querySelectorAll("tbody tr").length;
    expect(rows()).toBe(50);
    expect(container.textContent).toContain("55 人");
    expect(container.textContent).toContain("1 / 2");
    expect(buttonByText(container, "上一页")).toBeDisabled();
    click(buttonByText(container, "下一页"));
    await flush();
    expect(rows()).toBe(5);
    expect(container.textContent).toContain("2 / 2");
    expect(container.textContent).toContain("成员55");
    expect(buttonByText(container, "下一页")).toBeDisabled();
    click(buttonByText(container, "上一页"));
    await flush();
    expect(rows()).toBe(50);
    // go to page 2 then search -> back to page 1 of filtered results
    click(buttonByText(container, "下一页"));
    await flush();
    const search = container.querySelector<HTMLInputElement>("input[aria-label='搜索白名单']")!;
    setInputValue(search, "大数据部");
    await flush();
    expect(container.textContent).toContain("18 人");
    // single-page results hide the pagination bar entirely
    expect(container.querySelector("nav[aria-label='白名单分页']")).toBeNull();
  });
});

describe("AIReqAllowlistPage 读取失败与重试", () => {
  it("首次读取失败显示行内重试，点击重新读取成功后渲染名单", async () => {
    const source = adminSource();
    vi.mocked(source.readSystemAllowlist)
      .mockRejectedValueOnce(new Error("network"))
      .mockResolvedValue(snapshot([member(7)]));
    const { container } = mountPage(source);
    await flush();
    await flush();
    expect(container.querySelector("[role='alert']")?.textContent).toContain("名单读取失败。");
    click(buttonByText(container, "重新读取"));
    await flush();
    await flush();
    expect(container.querySelector("[role='alert']")).toBeNull();
    expect(container.textContent).toContain("成员7");
    expect(source.readSystemAllowlist).toHaveBeenCalledTimes(2);
  });
});

describe("AIReqAllowlistPage 导入", () => {
  async function openImport(container: HTMLElement) {
    click(buttonByText(container, "导入 XLSX"));
    await flush();
    return document.body.querySelector<HTMLElement>("[role='dialog']")!;
  }

  it("无效 XLSX（类型/大小）被前端拒绝且不调用导入", async () => {
    const source = adminSource();
    const { container } = mountPage(source);
    await flush();
    const dialog = await openImport(container);
    expect(dialog.textContent).toContain("部门为空的行会跳过");
    const input = dialog.querySelector<HTMLInputElement>("input[type='file']")!;
    setFiles(input, new File(["x"], "members.csv"));
    await flush();
    submitForm(dialog.querySelector("form")!);
    await flush();
    expect(dialog.textContent).toContain("请选择不超过 4 MiB 的 XLSX 文件。");
    expect(source.importSystemAllowlist).not.toHaveBeenCalled();
  });

  it("合并导入成功后关闭弹窗、更新名单并提示名单已导入", async () => {
    const source = adminSource([member(1)]);
    vi.mocked(source.importSystemAllowlist).mockResolvedValue(snapshot([member(9)], 4));
    const { container } = mountPage(source);
    await flush();
    const dialog = await openImport(container);
    setFiles(
      dialog.querySelector<HTMLInputElement>("input[type='file']")!,
      new File(["xlsx-content"], "members.xlsx"),
    );
    await flush();
    expect(buttonByText(dialog, "合并导入")).not.toBeDisabled();
    click(buttonByText(dialog, "合并导入"));
    await flush();
    await flush();
    expect(source.importSystemAllowlist).toHaveBeenCalledWith(expect.any(Uint8Array), false, 3);
    const bytes = vi.mocked(source.importSystemAllowlist).mock.calls[0]![0] as Uint8Array;
    expect(new TextDecoder().decode(bytes)).toBe("xlsx-content");
    expect(document.body.querySelector("[role='dialog']")).toBeNull();
    expect(container.textContent).toContain("名单已导入。");
    expect(container.textContent).toContain("成员9");
  });

  it("勾选替换整份名单后提交按钮与参数随之切换", async () => {
    const source = adminSource([member(1)]);
    vi.mocked(source.importSystemAllowlist).mockResolvedValue(snapshot([member(2)], 4));
    const { container } = mountPage(source);
    await flush();
    const dialog = await openImport(container);
    setFiles(
      dialog.querySelector<HTMLInputElement>("input[type='file']")!,
      new File(["x"], "members.xlsx"),
    );
    await flush();
    const checkbox = dialog.querySelector<HTMLElement>("[role='checkbox']")!;
    click(checkbox);
    await flush();
    expect(dialog.textContent).toContain("替换后，文件中没有的账号会失去工作台访问权限。");
    click(buttonByText(dialog, "确认替换"));
    await flush();
    await flush();
    expect(source.importSystemAllowlist).toHaveBeenCalledWith(expect.any(Uint8Array), true, 3);
  });

  it("导入进行中显示正在导入且取消不可用，完成后恢复", async () => {
    const source = adminSource([member(1)]);
    const gate = deferred<AIReqAllowlist>();
    vi.mocked(source.importSystemAllowlist).mockImplementation(() => gate.promise);
    const { container } = mountPage(source);
    await flush();
    const dialog = await openImport(container);
    setFiles(
      dialog.querySelector<HTMLInputElement>("input[type='file']")!,
      new File(["x"], "members.xlsx"),
    );
    await flush();
    click(buttonByText(dialog, "合并导入"));
    await flush();
    expect(buttonByText(dialog, "正在导入…")).toBeDisabled();
    expect(buttonByText(dialog, "取消")).toBeDisabled();
    gate.resolve(snapshot([member(5)], 4));
    await flush();
    await flush();
    expect(document.body.querySelector("[role='dialog']")).toBeNull();
    expect(container.textContent).toContain("成员5");
  });

  it("导入失败显示错误与重新读取名单，重读成功清除导入错误但保留文件与替换意图", async () => {
    const source = adminSource([member(1)]);
    vi.mocked(source.importSystemAllowlist).mockRejectedValue(new Error("conflict"));
    vi.mocked(source.readSystemAllowlist).mockResolvedValue(snapshot([member(1)], 5));
    const { container } = mountPage(source);
    await flush();
    const dialog = await openImport(container);
    setFiles(
      dialog.querySelector<HTMLInputElement>("input[type='file']")!,
      new File(["x"], "members.xlsx"),
    );
    await flush();
    const checkbox = dialog.querySelector<HTMLElement>("[role='checkbox']")!;
    click(checkbox);
    await flush();
    click(buttonByText(dialog, "确认替换"));
    await flush();
    await flush();
    expect(dialog.textContent).toContain("名单导入失败。");
    click(buttonByText(dialog, "重新读取名单"));
    await flush();
    await flush();
    expect(dialog.textContent).not.toContain("名单导入失败。");
    // replace intent preserved: submit still labelled 确认替换 and enabled (file kept)
    expect(buttonByText(dialog, "确认替换")).not.toBeDisabled();
    // revision baseline updated to 5 for the next attempt
    vi.mocked(source.importSystemAllowlist).mockResolvedValue(snapshot([member(8)], 6));
    click(buttonByText(dialog, "确认替换"));
    await flush();
    await flush();
    expect(source.importSystemAllowlist).toHaveBeenLastCalledWith(expect.any(Uint8Array), true, 5);
  });
});

describe("AIReqAllowlistPage 导出", () => {
  it("导出成功把字节交给平台保存并显示已交给浏览器下载", async () => {
    const source = adminSource([member(1)]);
    vi.mocked(source.exportSystemAllowlist).mockResolvedValue(new Uint8Array([1, 2, 3]));
    const { container, saveFile } = mountPage(source);
    await flush();
    click(buttonByText(container, "导出 XLSX"));
    await flush();
    await flush();
    expect(source.exportSystemAllowlist).toHaveBeenCalledTimes(1);
    expect(saveFile).toHaveBeenCalledWith({
      data: expect.any(ArrayBuffer),
      suggestedName: "system-allowlist.xlsx",
    });
    const data = saveFile.mock.calls[0]?.[0].data;
    expect(data && [...new Uint8Array(data)]).toEqual([1, 2, 3]);
    expect(container.textContent).toContain("名单已交给浏览器下载。");
  });

  it("用户取消浏览器保存时不报错也不提示成功", async () => {
    const source = adminSource([member(1)]);
    vi.mocked(source.exportSystemAllowlist).mockResolvedValue(new Uint8Array([9]));
    const { container } = mountPage(source, {
      platform: {
        saveFile: async () => ({ success: false, canceled: true }),
      },
    });
    await flush();
    click(buttonByText(container, "导出 XLSX"));
    await flush();
    await flush();
    expect(container.textContent).not.toContain("名单已交给浏览器下载。");
    expect(container.querySelector("[role='alert']")).toBeNull();
    expect(container.textContent).toContain("成员1");
  });

  it("导出失败显示导出失败提醒并可再次导出", async () => {
    const source = adminSource([member(1)]);
    vi.mocked(source.exportSystemAllowlist)
      .mockRejectedValueOnce(new Error("io"))
      .mockResolvedValue(new Uint8Array([1]));
    const { container } = mountPage(source);
    await flush();
    click(buttonByText(container, "导出 XLSX"));
    await flush();
    await flush();
    expect(container.querySelector("[role='alert']")?.textContent).toContain("名单导出失败。");
    click(buttonByText(container, "导出 XLSX"));
    await flush();
    await flush();
    expect(container.textContent).toContain("名单已交给浏览器下载。");
  });
});
