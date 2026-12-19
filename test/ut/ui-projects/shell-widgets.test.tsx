// @vitest-environment jsdom
import { act, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TID_TASK_SETTINGS_BUTTON, TID_THEME_TOGGLE } from "@zcode/shared/test-ids";
import type { WebBroadcastService } from "@zcode/services";
import { AIReqPersonPicker } from "@/aireq/shell/AIReqPersonPicker.js";
import { ScopedPageTitle } from "@/aireq/shell/ScopedPageTitle.js";
import { AIReqWorkspaceFooter } from "@/aireq/shell/AIReqWorkspaceFooter.js";
import { createZCodeStore } from "@/store/index.js";
import type { AIReqDirectoryPerson, AIReqWorkflowView } from "@/aireq/contract.js";
import {
  buttonByLabel,
  click,
  deferred,
  flush,
  initEmployee,
  makeRequirement,
  makeSource,
  makeView,
  menuItemByText,
  mount,
  openWithKeyboard,
  pickItem,
  setInputValue,
  wait,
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

function broadcast(): WebBroadcastService {
  return {
    onMessage: () => ({ dispose: () => {} }),
    send: vi.fn(async () => {}),
  } satisfies WebBroadcastService;
}

describe("AIReqWorkspaceFooter 工作台页脚", () => {
  function mountFooter(source: FakeSource) {
    const handlers = {
      onOpenSettings: vi.fn(),
      onLogout: vi.fn(),
      onHelp: vi.fn(),
    };
    const store = createZCodeStore(broadcast());
    const rendered = mount(source, <AIReqWorkspaceFooter {...handlers} />, { store });
    return { ...rendered, handlers, store };
  }

  it("展示工号与姓名、在线人数、帮助与设置入口，主题开关在两种主题间切换", async () => {
    const source = makeSource(
      makeView({
        employeeNumber: "12345678",
        employeeName: { zh: "张三", en: "Zhang San" },
      }),
    );
    source.presence = {
      read: async () => ({
        revision: 1,
        rows: [{ employeeId: "s12345678", ip: "10.0.0.1" }],
      }),
      subscribe: () => () => {},
    };
    const { container, handlers, store } = mountFooter(source);
    await flush();
    await flush();
    expect(container.textContent).toContain("张三");
    expect(container.textContent).toContain("12345678");
    expect(container.textContent).toContain("在线人数");
    expect(container.textContent).toContain("1 人");
    expect(container.textContent).toContain("帮助");

    const help = container.querySelector<HTMLButtonElement>(
      "[data-testid='aireq-workflow-help-open']",
    )!;
    click(help);
    expect(handlers.onHelp).toHaveBeenCalledWith(help);

    const settings = container.querySelector<HTMLButtonElement>(
      `[data-testid='${TID_TASK_SETTINGS_BUTTON}']`,
    )!;
    click(settings);
    expect(handlers.onOpenSettings).toHaveBeenCalledTimes(1);

    const toggle = container.querySelector<HTMLButtonElement>(
      `[data-testid='${TID_THEME_TOGGLE}']`,
    )!;
    const themeBefore = store.getState().theme;
    expect(toggle.getAttribute("aria-checked")).toBe(String(themeBefore === "zai-motion"));
    click(toggle);
    await flush();
    expect(store.getState().theme).not.toBe(themeBefore);
    expect(toggle.getAttribute("aria-checked")).toBe(
      String(store.getState().theme === "zai-motion"),
    );
    click(toggle);
    await flush();
    expect(store.getState().theme).toBe(themeBefore);
  });

  it("视图缺省工号资料时回退到当前登录工号派生展示", async () => {
    const source = makeSource(makeView());
    const { container } = mountFooter(source);
    await flush();
    await flush();
    const trigger = buttonByLabel(container, "工号与界面菜单，12345678");
    expect(trigger).toBeTruthy();
    expect(trigger.textContent).toContain("12345678");
  });

  it("账户菜单包含切换账号项，点击触发退出回调", async () => {
    const source = makeSource(
      makeView({ employeeNumber: "12345678", employeeName: { zh: "张三", en: "Zhang San" } }),
    );
    const { container, handlers } = mountFooter(source);
    await flush();
    await flush();
    const trigger = buttonByLabel(container, "工号与界面菜单，张三 12345678");
    openWithKeyboard(trigger);
    await flush();
    const item = menuItemByText(document.body, "切换账号");
    pickItem(item);
    await flush();
    await flush();
    expect(handlers.onLogout).toHaveBeenCalledTimes(1);
  });
});

describe("ScopedPageTitle 项目/版本范围标题", () => {
  function scopedView(overrides: Partial<AIReqWorkflowView> = {}) {
    return makeView({
      projects: [
        { id: "project-a", name: "项目A开发", revision: 0, defaultBranch: "main" },
        { id: "project-b", name: "项目B开发", revision: 0, defaultBranch: "main" },
      ],
      releases: [
        {
          id: "release-1",
          projectId: "project-a",
          title: "发布一",
          createdAt: "2026-11-01T00:00:00Z",
          requirementCount: 2,
          completedRequirementCount: 0,
          confirmedRequirementCount: 0,
        },
        {
          id: "release-2",
          projectId: "project-a",
          title: "发布二",
          createdAt: "2026-11-02T00:00:00Z",
          requirementCount: 1,
          completedRequirementCount: 0,
          confirmedRequirementCount: 0,
        },
        {
          id: "release-9",
          projectId: "project-b",
          title: "B发布",
          createdAt: "2026-11-02T00:00:00Z",
          requirementCount: 1,
          completedRequirementCount: 0,
          confirmedRequirementCount: 0,
        },
      ],
      requirements: [
        makeRequirement({ id: "IR001", releaseId: "release-1" }),
        makeRequirement({ id: "IR002", releaseId: "release-1" }),
        makeRequirement({ id: "IR003", releaseId: "release-2" }),
        makeRequirement({ id: "IR004", projectId: "project-b", releaseId: "release-9" }),
      ],
      ...overrides,
    });
  }

  it("无版本模式下标题即项目选择器，切换项目不改变当前分区", async () => {
    const source = makeSource(scopedView());
    const { container, box } = mount(source, <ScopedPageTitle />);
    await flush();
    await flush();
    const heading = container.querySelector("h1")!;
    expect(heading.getAttribute("aria-label")).toBe("项目A开发");
    const trigger = buttonByLabel(container, "项目");
    openWithKeyboard(trigger);
    await flush();
    pickItem(menuItemByText(document.body, "项目B开发"));
    await flush();
    await flush();
    expect(box.current!.selection.projectId).toBe("project-b");
    expect(box.current!.mainView).toBe("projectProgress");
    expect(container.querySelector("h1")!.getAttribute("aria-label")).toBe("项目B开发");
  });

  it("带版本模式按当前版本统计 IR 数，切换版本范围同步更新计数与选择", async () => {
    const source = makeSource(scopedView());
    const { container, box } = mount(
      source,
      <ScopedPageTitle title="需求共创" showCount withRelease />,
    );
    await flush();
    await flush();
    act(() => box.current!.setMainView("proposals"));
    await flush();
    act(() => box.current!.openProject("project-a", "release-1"));
    await flush();
    await flush();
    expect(container.textContent).toContain("需求共创");
    expect(container.textContent).toContain("2 条 IR");

    const releaseTrigger = buttonByLabel(container, "版本范围");
    expect(releaseTrigger.getAttribute("title")).toBe("发布一");
    openWithKeyboard(releaseTrigger);
    await flush();
    pickItem(menuItemByText(document.body, "全部需求"));
    await flush();
    await flush();
    expect(box.current!.selection.releaseId).toBeUndefined();
    expect(container.textContent).toContain("3 条 IR");

    openWithKeyboard(releaseTrigger);
    await flush();
    pickItem(menuItemByText(document.body, "发布二"));
    await flush();
    await flush();
    expect(box.current!.selection.releaseId).toBe("release-2");
    expect(container.textContent).toContain("1 条 IR");
  });

  it("版本统计读取失败的项目不展示计数", async () => {
    const source = makeSource(scopedView({ releaseReadFailures: ["project-a"] }));
    const { container } = mount(source, <ScopedPageTitle title="需求共创" showCount withRelease />);
    await flush();
    await flush();
    expect(container.textContent).not.toContain("条 IR");
  });

  it("数据未就绪时版本选择禁用，就绪后可用；无项目时项目选择禁用", async () => {
    const gate = deferred<AIReqWorkflowView>();
    const source = makeSource(scopedView());
    vi.mocked(source.readWorkflow).mockImplementation(() => gate.promise);
    const { container } = mount(source, <ScopedPageTitle title="需求共创" showCount withRelease />);
    await flush();
    expect(buttonByLabel(container, "项目")).toBeDisabled();
    gate.resolve(scopedView());
    await flush();
    await flush();
    expect(buttonByLabel(container, "项目")).not.toBeDisabled();
    expect(buttonByLabel(container, "版本范围")).not.toBeDisabled();

    const empty = makeSource(scopedView({ projects: [], requirements: [], releases: [] }));
    const second = mount(empty, <ScopedPageTitle title="需求共创" showCount withRelease />);
    await flush();
    await flush();
    expect(buttonByLabel(second.container, "项目")).toBeDisabled();
    expect(second.container.textContent).toContain("未选择项目");
  });
});

describe("AIReqPersonPicker 人员选择器", () => {
  const person = (n: number): AIReqDirectoryPerson => ({
    account: `s${10000000 + n}`,
    employeeNumber: String(10000000 + n),
    nameZh: `人员${n}`,
    nameEn: `Person${n}`,
    nickname: "",
  });

  function PickerHarness({
    onChange,
    initial = [] as string[],
    ...rest
  }: {
    onChange: (value: string[]) => void;
    initial?: string[];
    multiple?: boolean;
    clearable?: boolean;
    disabled?: boolean;
    preservedOptions?: Map<string, string>;
    irCandidates?: { value: string; label: string }[];
  }) {
    const [selected, setSelected] = useState(initial);
    return (
      <AIReqPersonPicker
        zh
        label="选择成员"
        selected={selected}
        onChange={(value) => {
          setSelected(value);
          onChange(value);
        }}
        {...rest}
      />
    );
  }

  async function openAndSearch(container: HTMLElement, query: string) {
    click(buttonByLabel(container, "选择成员"));
    await flush();
    const search = document.body.querySelector<HTMLInputElement>("input[aria-label='搜索人员']")!;
    setInputValue(search, query);
    await wait(220);
    return search;
  }

  function itemByText(text: string): HTMLElement {
    const el = [...document.body.querySelectorAll<HTMLElement>("[cmdk-item]")].find((e) =>
      e.textContent?.includes(text),
    );
    if (!el) throw new Error(`person item not found: ${text}`);
    return el;
  }

  it("单选选中后回填姓名与工号并关闭弹层，清除按钮清空", async () => {
    const source = makeSource();
    vi.mocked(source.searchDirectoryPeople).mockImplementation(async () => [person(1), person(2)]);
    const onChange = vi.fn();
    const { container } = mount(source, <PickerHarness onChange={onChange} />);
    await flush();
    await flush();
    await openAndSearch(container, "人员");
    click(itemByText("人员1"));
    await flush();
    expect(onChange).toHaveBeenLastCalledWith(["s10000001"]);
    expect(document.body.querySelector("input[aria-label='搜索人员']")).toBeNull();
    const trigger = buttonByLabel(container, "选择成员");
    expect(trigger.textContent).toContain("人员1");
    expect(trigger.textContent).toContain("10000001");
    click(buttonByLabel(container, "清除所选人员"));
    await flush();
    expect(onChange).toHaveBeenLastCalledWith([]);
    expect(buttonByLabel(container, "选择成员").textContent).toContain("选择人员");
  });

  it("多选可连续勾选与取消，弹层保持打开并标记已选", async () => {
    const source = makeSource();
    vi.mocked(source.searchDirectoryPeople).mockImplementation(async () => [person(1), person(2)]);
    const onChange = vi.fn();
    const { container } = mount(source, <PickerHarness onChange={onChange} multiple />);
    await flush();
    await flush();
    await openAndSearch(container, "人员");
    click(itemByText("人员1"));
    await flush();
    expect(onChange).toHaveBeenLastCalledWith(["s10000001"]);
    expect(document.body.querySelector("input[aria-label='搜索人员']")).not.toBeNull();
    click(itemByText("人员2"));
    await flush();
    expect(onChange).toHaveBeenLastCalledWith(["s10000001", "s10000002"]);
    expect(itemByText("人员1").querySelector("[aria-label='已选']")).not.toBeNull();
    click(itemByText("人员1"));
    await flush();
    expect(onChange).toHaveBeenLastCalledWith(["s10000002"]);
  });

  it("搜索无结果时显示没有匹配人员", async () => {
    const source = makeSource();
    vi.mocked(source.searchDirectoryPeople).mockImplementation(async () => []);
    const { container } = mount(source, <PickerHarness onChange={vi.fn()} />);
    await flush();
    await openAndSearch(container, "不存在");
    expect(document.body.textContent).toContain("没有匹配人员。");
  });

  it("云龙候选模式仅保留候选内人员并优先展示候选标签", async () => {
    const source = makeSource();
    vi.mocked(source.searchDirectoryPeople).mockImplementation(async () => [person(1), person(2)]);
    const onChange = vi.fn();
    const { container } = mount(
      source,
      <PickerHarness
        onChange={onChange}
        irCandidates={[{ value: "10000001", label: "云龙候选甲" }]}
      />,
    );
    await flush();
    await openAndSearch(container, "人员");
    expect(itemByText("云龙候选甲")).toBeTruthy();
    expect(document.body.textContent).not.toContain("人员2");
    click(itemByText("云龙候选甲"));
    await flush();
    expect(onChange).toHaveBeenLastCalledWith(["s10000001"]);
    expect(buttonByLabel(container, "选择成员").textContent).toContain("云龙候选甲");
  });

  it("空候选时显示完整工号搜索提示，候选无匹配时提示尝试完整工号", async () => {
    const source = makeSource();
    vi.mocked(source.searchDirectoryPeople).mockImplementation(async () => [person(9)]);
    const first = mount(source, <PickerHarness onChange={vi.fn()} irCandidates={[]} />);
    await flush();
    await openAndSearch(first.container, "10000009");
    expect(document.body.textContent).toContain("可用 8 位数字或 wx 加 7 位数字搜索工号。");
    first.unmount();

    const source2 = makeSource();
    vi.mocked(source2.searchDirectoryPeople).mockImplementation(async () => [person(9)]);
    const second = mount(
      source2,
      <PickerHarness
        onChange={vi.fn()}
        irCandidates={[{ value: "99999999", label: "不在结果中" }]}
      />,
    );
    await flush();
    await openAndSearch(second.container, "人员9");
    expect(document.body.textContent).toContain(
      "未找到在白名单中的云龙候选人员。请尝试输入完整工号。",
    );
  });

  it("保留选项可逐一移除且不可通过搜索结果恢复，禁用时触发与清除禁用", async () => {
    const source = makeSource();
    vi.mocked(source.searchDirectoryPeople).mockImplementation(async () => [person(2)]);
    const onChange = vi.fn();
    const preserved = new Map([["s10000001", "保留甲"]]);
    const { container } = mount(
      source,
      <PickerHarness
        onChange={onChange}
        multiple
        initial={["s10000001", "s10000002"]}
        preservedOptions={preserved}
      />,
    );
    await flush();
    await openAndSearch(container, "人员");
    const removeItem = [...document.body.querySelectorAll<HTMLElement>("[cmdk-item]")].find((e) =>
      e.textContent?.includes("保留甲"),
    )!;
    expect(removeItem).toBeTruthy();
    click(removeItem);
    await flush();
    expect(onChange).toHaveBeenLastCalledWith(["s10000002"]);

    const source2 = makeSource();
    const disabled = mount(
      source2,
      <PickerHarness onChange={vi.fn()} initial={["s10000001"]} disabled clearable={false} />,
    );
    await flush();
    expect(buttonByLabel(disabled.container, "选择成员")).toBeDisabled();
    expect(disabled.container.querySelector("[aria-label='清除所选人员']")).toBeNull();
  });
});
