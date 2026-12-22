// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "bun:test";
import { AIReqTopNavigation } from "@/aireq/shell/AIReqTopNavigation.js";
import type { AIReqWorkflowView } from "@/aireq/contract.js";
import {
  buttonByText,
  click,
  deferred,
  flush,
  initEmployee,
  makeSource,
  makeView,
  menuItemByText,
  mount,
  openWithKeyboard,
  pickItem,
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

function mountNav(
  source: FakeSource,
  props: { overviewReleaseId?: string; hasFreeDiscussion?: boolean } = {},
) {
  return mount(
    source,
    <AIReqTopNavigation
      overviewReleaseId={props.overviewReleaseId}
      hasFreeDiscussion={props.hasFreeDiscussion ?? true}
    />,
  );
}

function navButton(container: HTMLElement, label: string): HTMLButtonElement {
  return buttonByText(container, label);
}

describe("AIReqTopNavigation 工作台导航", () => {
  it("初始落在项目总览并标记当前页，进入共创带上预览版本", async () => {
    const source = makeSource();
    const { container, box } = mountNav(source, { overviewReleaseId: "release-1" });
    await flush();
    await flush();
    expect(box.current!.mainView).toBe("projectProgress");
    const overview = navButton(container, "项目总览");
    expect(overview.getAttribute("aria-current")).toBe("page");
    expect(overview.hasAttribute("data-aireq-nav-selected")).toBe(true);
    expect(container.textContent).toContain("AI 需求协作");
    expect(container.textContent).toContain("需求共创");
    expect(container.textContent).toContain("最近讨论");

    click(navButton(container, "需求共创"));
    await flush();
    expect(box.current!.mainView).toBe("proposals");
    expect(box.current!.selection.projectId).toBe("project-a");
    expect(box.current!.selection.releaseId).toBe("release-1");
    expect(navButton(container, "项目总览").getAttribute("aria-current")).toBeNull();
    expect(navButton(container, "需求共创").getAttribute("aria-current")).toBe("page");
  });

  it("从共创回到项目总览时丢弃当前版本筛选", async () => {
    const source = makeSource();
    const { container, box } = mountNav(source, { overviewReleaseId: "release-1" });
    await flush();
    await flush();
    click(navButton(container, "需求共创"));
    await flush();
    expect(box.current!.selection.releaseId).toBe("release-1");
    click(navButton(container, "项目总览"));
    await flush();
    expect(box.current!.mainView).toBe("projectProgress");
    expect(box.current!.selection.releaseId).toBeUndefined();
    expect(box.current!.selection.projectId).toBe("project-a");
  });

  it("聊天页把需求共创显示为所属分区选中但不标记 aria-current", async () => {
    const source = makeSource();
    const { container, box } = mountNav(source);
    await flush();
    await flush();
    box.current!.setMainView("chat");
    await flush();
    const coCreation = navButton(container, "需求共创");
    expect(box.current!.mainView).toBe("chat");
    expect(coCreation.hasAttribute("data-aireq-nav-selected")).toBe(true);
    expect(coCreation.getAttribute("aria-current")).toBeNull();
  });

  it("自由讨论入口随能力开关显隐，点击进入自由讨论并递增草稿键", async () => {
    const source = makeSource();
    const { container, box } = mountNav(source, { hasFreeDiscussion: true });
    await flush();
    await flush();
    const keyBefore = box.current!.freeDiscussionKey;
    click(navButton(container, "自由讨论"));
    await flush();
    expect(box.current!.mainView).toBe("freeDiscussion");
    expect(box.current!.freeDiscussionKey).toBe(keyBefore + 1);

    const source2 = makeSource();
    const second = mountNav(source2, { hasFreeDiscussion: false });
    await flush();
    expect(second.container.textContent).not.toContain("自由讨论");
  });

  it("无项目时需求共创禁用且点击不发生导航", async () => {
    const source = makeSource(
      makeView({ projects: [], requirements: [], releases: [], projectRoleMembers: [] }),
    );
    const { container, box } = mountNav(source);
    await flush();
    await flush();
    expect(navButton(container, "需求共创")).toBeDisabled();
    click(navButton(container, "需求共创"));
    await flush();
    expect(box.current!.mainView).toBe("projectProgress");
  });

  it("数据加载完成前需求共创禁用，就绪后可用", async () => {
    const gate = deferred<AIReqWorkflowView>();
    const source = makeSource();
    vi.mocked(source.readWorkflow).mockImplementation(() => gate.promise);
    const { container } = mountNav(source);
    await flush();
    expect(navButton(container, "需求共创")).toBeDisabled();
    gate.resolve(makeView());
    await flush();
    await flush();
    expect(navButton(container, "需求共创")).not.toBeDisabled();
  });
});

describe("AIReqTopNavigation 权限菜单", () => {
  it("非管理员菜单只有项目角色，进入后清除项目范围并标记菜单当前页", async () => {
    const source = makeSource();
    const { container, box } = mountNav(source);
    await flush();
    await flush();
    openWithKeyboard(buttonByText(container, "权限管理"));
    await flush();
    expect(menuItemByText(document.body, "项目角色")).toBeTruthy();
    expect(document.body.textContent).not.toContain("系统白名单");
    pickItem(menuItemByText(document.body, "项目角色"));
    await flush();
    await flush();
    expect(box.current!.mainView).toBe("roles");
    expect(box.current!.selection.projectId).toBeUndefined();
    const trigger = buttonByText(container, "权限管理");
    expect(trigger.getAttribute("aria-current")).toBe("page");
    expect(trigger.hasAttribute("data-aireq-nav-selected")).toBe(true);
  });

  it("管理员菜单包含系统白名单，点击进入白名单页", async () => {
    const source = makeSource(makeView({ roleAdministrator: true }));
    const { container, box } = mountNav(source);
    await flush();
    await flush();
    openWithKeyboard(buttonByText(container, "权限管理"));
    await flush();
    const item = menuItemByText(document.body, "系统白名单");
    pickItem(item);
    await flush();
    await flush();
    expect(box.current!.mainView).toBe("allowlist");
    expect(buttonByText(container, "权限管理").getAttribute("aria-current")).toBe("page");
  });

  it("从权限页点击需求共创时回落到第一个项目的需求列表", async () => {
    const source = makeSource(makeView({ roleAdministrator: true }));
    const { container, box } = mountNav(source);
    await flush();
    await flush();
    openWithKeyboard(buttonByText(container, "权限管理"));
    await flush();
    pickItem(menuItemByText(document.body, "项目角色"));
    await flush();
    await flush();
    expect(box.current!.mainView).toBe("roles");
    expect(box.current!.selection.projectId).toBeUndefined();
    click(navButton(container, "需求共创"));
    await flush();
    await flush();
    expect(box.current!.mainView).toBe("proposals");
    expect(box.current!.selection.projectId).toBe("project-a");
  });
});
